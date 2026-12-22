"""Player accounts plus the compliance services: KYC, geolocation, responsible gaming (RG) and AML.

The vendors (KYC provider, sanctions screening, geolocation) are mocks with deterministic rules
so tests are repeatable. Production swaps each mock for a vendor adapter behind the same method.
"""
from __future__ import annotations

import sqlite3
import uuid
from datetime import date, datetime, timedelta

from .infra import Clock, EventBus

SCHEMA = """
CREATE TABLE IF NOT EXISTS players (
    player_id            TEXT PRIMARY KEY,
    name                 TEXT NOT NULL,
    dob                  TEXT NOT NULL,
    country              TEXT NOT NULL,
    jurisdiction         TEXT NOT NULL,
    currency             TEXT NOT NULL,
    kyc_status           TEXT NOT NULL,
    kyc_reason           TEXT,
    daily_deposit_limit  INTEGER NOT NULL,
    pending_limit        INTEGER,
    pending_limit_at     TEXT,
    self_excluded_until  TEXT,
    created_at           TEXT NOT NULL,
    suspended_reason     TEXT
);
CREATE TABLE IF NOT EXISTS aml_cases (
    case_id    TEXT PRIMARY KEY,
    player_id  TEXT NOT NULL,
    rule       TEXT NOT NULL,
    detail     TEXT,
    status     TEXT NOT NULL,
    opened_at  TEXT NOT NULL,
    closed_at  TEXT
);
"""

# Mock sanctions / PEP list. Production: a screening vendor (e.g. ComplyAdvantage, Refinitiv).
SANCTIONS_LIST = {"ivan sanctioned", "olga blocked"}


def _name_key(name: str) -> str:
    """Comparison form of a name: accents removed, case-folded, punctuation and repeated spaces dropped, so 'IVAN  Sanctioned',
    'Iván Sanctioned' or 'Ivan-Sanctioned' cannot slip past an exact-match list (audit FM2-031). Still a mock list: a real
    screening vendor (with fuzzy matching, aliases and transliteration) is required before real money."""
    import re
    import unicodedata
    base = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^a-z0-9]+", " ", base.casefold()).split())


_SANCTIONS_KEYS = {_name_key(n) for n in SANCTIONS_LIST} | {" ".join(sorted(_name_key(n).split())) for n in SANCTIONS_LIST}


class ComplianceError(Exception):
    """Raised when a compliance rule blocks an action. `code` is machine-readable."""

    def __init__(self, code: str, message: str = ""):
        super().__init__(f"{code}: {message}" if message else code)
        self.code = code


def _age_on(dob: date, today: date) -> int:
    return today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))


class PlayerService:
    def __init__(self, conn: sqlite3.Connection, bus: EventBus, clock: Clock, jurisdictions: dict, emit=None):
        self.conn, self.bus, self.clock, self.jur = conn, bus, clock, jurisdictions
        # Compliance events (registration, limits, exclusion, suspension, AML cases) go through the wallet's outbox so that
        # inside a business transaction they commit with the data and are never published for work that rolled back (FM-046).
        self.emit = emit or bus.publish
        self.gates: list = []        # extra checks (e.g. the sweepstakes blocked-state list); each takes the player dict
        conn.executescript(SCHEMA)
        cols = {r[1] for r in conn.execute("PRAGMA table_info(players)").fetchall()}
        if "suspended_reason" not in cols:      # database from before suspension existed
            conn.execute("ALTER TABLE players ADD COLUMN suspended_reason TEXT")

    # ---- registration + KYC -------------------------------------------------
    def register(self, name: str, dob: str, country: str, jurisdiction: str) -> dict:
        if jurisdiction not in self.jur:
            raise ComplianceError("unknown_jurisdiction")
        cfg = self.jur[jurisdiction]
        player_id = str(uuid.uuid4())
        now = self.clock.now()
        status, reason = self._kyc_check(name, date.fromisoformat(dob), cfg, now.date())
        self.conn.execute(
            "INSERT INTO players (player_id, name, dob, country, jurisdiction, currency, kyc_status, kyc_reason, "
            "daily_deposit_limit, pending_limit, pending_limit_at, self_excluded_until, created_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (player_id, name, dob, country, jurisdiction, cfg["currency"], status, reason,
             cfg["default_daily_deposit_limit"], None, None, None, now.isoformat()),
        )
        # PII (name, dob) stays in the operational store; events carry only what analytics needs.
        self.emit("player.registered", {
            "player_id": player_id, "jurisdiction": jurisdiction, "country": country,
            "currency": cfg["currency"], "birth_year": int(dob[:4]),
        })
        self.emit("player.kyc_result", {
            "player_id": player_id, "jurisdiction": jurisdiction, "status": status, "reason": reason,
        })
        return self.get(player_id)

    @staticmethod
    def _kyc_check(name: str, dob: date, cfg: dict, today: date) -> tuple[str, str | None]:
        if _age_on(dob, today) < cfg["min_age"]:
            return "rejected", "underage"
        key = _name_key(name)
        if key in _SANCTIONS_KEYS or " ".join(sorted(key.split())) in _SANCTIONS_KEYS:       # also catches reordered names
            return "rejected", "sanctions_match"
        return "verified", None

    def get(self, player_id: str) -> dict:
        row = self.conn.execute("SELECT * FROM players WHERE player_id=?", (player_id,)).fetchone()
        if not row:
            raise ComplianceError("player_not_found")
        return self._apply_pending_limit(dict(row))

    # ---- geolocation ------------------------------------------------------
    def check_geo(self, player: dict, country: str) -> None:
        if country not in self.jur[player["jurisdiction"]]["allowed_countries"]:
            raise ComplianceError("geo_blocked", f"{country} not permitted for {player['jurisdiction']}")

    # ---- gate used by payments and games ------------------------------------
    def assert_can_play(self, player: dict, country: str, finishing_round: bool = False) -> None:
        """`finishing_round=True` is for settling a round that was ALREADY open: KYC, suspension and location still apply, but a
        player who has since self-excluded (or whose state became blocked) may still finish it instead of forfeiting the stake
        (audit FM2-033). Starting anything new is still refused."""
        if player["kyc_status"] != "verified":
            raise ComplianceError("kyc_not_verified")
        if player.get("suspended_reason"):
            raise ComplianceError("account_suspended", "your account is suspended; contact support")
        self.check_geo(player, country)
        if finishing_round:
            return
        for gate in self.gates:
            gate(player)
        if player["self_excluded_until"] and datetime.fromisoformat(player["self_excluded_until"]) > self.clock.now():
            raise ComplianceError("self_excluded")

    # ---- responsible gaming ------------------------------------------------
    def set_deposit_limit(self, player_id: str, new_limit: int) -> dict:
        p = self.get(player_id)
        now = self.clock.now()
        if new_limit <= p["daily_deposit_limit"]:
            # Decreases apply immediately.
            self.conn.execute(
                "UPDATE players SET daily_deposit_limit=?, pending_limit=NULL, pending_limit_at=NULL WHERE player_id=?",
                (new_limit, player_id),
            )
            effective_at = now
        else:
            # Increases wait out the jurisdiction's cooling-off period.
            hours = self.jur[p["jurisdiction"]]["limit_increase_cooling_off_hours"]
            effective_at = now + timedelta(hours=hours)
            self.conn.execute(
                "UPDATE players SET pending_limit=?, pending_limit_at=? WHERE player_id=?",
                (new_limit, effective_at.isoformat(), player_id),
            )
        self.emit("rg.limit_changed", {
            "player_id": player_id, "jurisdiction": p["jurisdiction"], "old_limit": p["daily_deposit_limit"],
            "new_limit": new_limit, "direction": "decrease" if new_limit <= p["daily_deposit_limit"] else "increase",
            "effective_at": effective_at.isoformat(),
        })
        return self.get(player_id)

    def _apply_pending_limit(self, p: dict) -> dict:
        if p["pending_limit"] and datetime.fromisoformat(p["pending_limit_at"]) <= self.clock.now():
            self.conn.execute(
                "UPDATE players SET daily_deposit_limit=pending_limit, pending_limit=NULL, pending_limit_at=NULL WHERE player_id=?",
                (p["player_id"],),
            )
            p["daily_deposit_limit"], p["pending_limit"], p["pending_limit_at"] = p["pending_limit"], None, None
        return p

    def self_exclude(self, player_id: str, days: int) -> dict:
        p = self.get(player_id)
        until = self.clock.now() + timedelta(days=days)
        # Extend-only (audit FM-008): a player who is already excluded can lengthen the exclusion but can never shorten or
        # cancel it by calling this again. Lifting an exclusion is not possible through this service.
        if p["self_excluded_until"]:
            current = datetime.fromisoformat(p["self_excluded_until"])
            if current > until:
                until = current
        self.conn.execute("UPDATE players SET self_excluded_until=? WHERE player_id=?", (until.isoformat(), player_id))
        self.emit("rg.self_excluded", {
            "player_id": player_id, "jurisdiction": p["jurisdiction"], "days": days, "until": until.isoformat(),
        })
        return self.get(player_id)

    # ---- staff controls ----------------------------------------------------
    def set_suspended(self, player_id: str, reason: str | None) -> dict:
        p = self.get(player_id)
        self.conn.execute("UPDATE players SET suspended_reason=? WHERE player_id=?", (reason, player_id))
        self.emit("rg.suspension", {"player_id": player_id, "jurisdiction": p["jurisdiction"],
                                           "suspended": bool(reason)})
        return self.get(player_id)

    # ---- AML case management ----------------------------------------------
    def open_case(self, player_id: str, rule: str, detail: str) -> str:
        case_id = str(uuid.uuid4())
        p = self.get(player_id)
        self.conn.execute(
            "INSERT INTO aml_cases VALUES (?,?,?,?,?,?,?)",
            (case_id, player_id, rule, detail, "open", self.clock.now().isoformat(), None),
        )
        self.emit("aml.case_opened", {
            "case_id": case_id, "player_id": player_id, "jurisdiction": p["jurisdiction"], "rule": rule, "detail": detail,
        })
        return case_id

    def open_cases(self, player_id: str) -> list[dict]:
        # 'escalated' cases still block: escalating a case never releases the player's funds (audit FM-007)
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM aml_cases WHERE player_id=? AND status IN ('open','escalated')", (player_id,)
        ).fetchall()]

    def get_case(self, case_id: str) -> dict:
        r = self.conn.execute("SELECT * FROM aml_cases WHERE case_id=?", (case_id,)).fetchone()
        if not r:
            raise ComplianceError("not_found", "no such AML case")
        return dict(r)

    def resolve_case(self, case_id: str, staff: str, outcome: str) -> dict:
        """The ONLY way a case leaves 'open'. Decided per case by an admin (the API enforces the role), never as a side
        effect of approving or rejecting a payment."""
        c = self.get_case(case_id)
        if c["status"] not in ("open", "escalated"):
            raise ComplianceError("not_open", f"case is already {c['status']}")
        if outcome not in ("cleared", "reported"):
            raise ComplianceError("invalid_params", "outcome must be 'cleared' or 'reported'")
        self.close_case(case_id, f"{outcome}_by_{staff}")
        return self.get_case(case_id)

    def close_case(self, case_id: str, outcome: str) -> None:
        self.conn.execute(
            "UPDATE aml_cases SET status=?, closed_at=? WHERE case_id=?",
            (outcome, self.clock.now().isoformat(), case_id),
        )
