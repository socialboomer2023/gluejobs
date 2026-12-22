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
        for col, ddl in (("suspended_reason", "TEXT"), ("suspended_kind", "TEXT"), ("daily_loss_limit", "INTEGER"), ("pending_loss_limit", "INTEGER"),
                         ("pending_loss_limit_at", "TEXT"), ("email", "TEXT")):          # databases from earlier versions
            if col not in cols:
                conn.execute(f"ALTER TABLE players ADD COLUMN {col} {ddl}")
        ccols = {r[1] for r in conn.execute("PRAGMA table_info(aml_cases)").fetchall()}
        for col in ("ref_id", "reported_by"):
            if col not in ccols:
                conn.execute(f"ALTER TABLE aml_cases ADD COLUMN {col} TEXT")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_players_dob ON players (dob)")
        self.one_account_per_person = False      # set by Platform from Config

    # ---- registration + KYC -------------------------------------------------
    def register(self, name: str, dob: str, country: str, jurisdiction: str) -> dict:
        if jurisdiction not in self.jur:
            raise ComplianceError("unknown_jurisdiction")
        cfg = self.jur[jurisdiction]
        player_id = str(uuid.uuid4())
        now = self.clock.now()
        self._assert_new_person(name, date.fromisoformat(dob).isoformat())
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

    def _assert_new_person(self, name: str, dob: str) -> None:
        """An exclusion or a suspension belongs to the person, not to the account (audit FM3-005). The answer is the same in every
        case, so it cannot be used to find out whether somebody excluded themselves."""
        from .identity import accounts_of
        for a in accounts_of(self.conn, name, dob):
            if self.is_excluded(a) or a["suspended_reason"] or self.one_account_per_person:
                raise ComplianceError("account_not_available", "we cannot open this account. If you already have one, sign in to it; "
                                      "otherwise contact support")

    def is_excluded(self, p: dict) -> bool:
        return bool(p["self_excluded_until"]) and datetime.fromisoformat(p["self_excluded_until"]) > self.clock.now()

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
        p = self._apply_pending_limit(dict(row))
        p["daily_deposit_limit"] = min(p["daily_deposit_limit"], self.max_limit(p))        # also for limits set before the maximum existed
        return p

    def max_limit(self, p: dict) -> int:
        """The most a player may pay in per day, whatever they ask for (audit FM3-057)."""
        cfg = self.jur[p["jurisdiction"]]
        return cfg.get("max_daily_deposit_limit", cfg["default_daily_deposit_limit"])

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
        if self.is_excluded(player):
            raise ComplianceError("self_excluded")

    # ---- responsible gaming ------------------------------------------------
    def set_deposit_limit(self, player_id: str, new_limit: int) -> dict:
        p = self.get(player_id)
        now = self.clock.now()
        if new_limit > self.max_limit(p):
            raise ComplianceError("limit_too_high", f"the highest daily limit is {self.max_limit(p) / 100:,.2f}")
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
        if p["pending_loss_limit_at"] and datetime.fromisoformat(p["pending_loss_limit_at"]) <= self.clock.now():
            self.conn.execute("UPDATE players SET daily_loss_limit=pending_loss_limit, pending_loss_limit=NULL, pending_loss_limit_at=NULL "
                              "WHERE player_id=?", (p["player_id"],))
            p["daily_loss_limit"], p["pending_loss_limit"], p["pending_loss_limit_at"] = p["pending_loss_limit"], None, None
        return p

    def set_loss_limit(self, player_id: str, new_limit: int | None) -> dict:
        """The most a player can lose per day (money or Sweeps Coins; Gold Coins have no value). A lower limit applies at once; a
        higher one, or none at all, waits like a raised purchase limit (audit FM3-037)."""
        p = self.get(player_id)
        old = p["daily_loss_limit"]
        if new_limit is not None and (old is None or new_limit <= old):
            self.conn.execute("UPDATE players SET daily_loss_limit=?, pending_loss_limit=NULL, pending_loss_limit_at=NULL WHERE player_id=?",
                              (new_limit, player_id))
        elif old is not None:
            at = self.clock.now() + timedelta(hours=self.jur[p["jurisdiction"]]["limit_increase_cooling_off_hours"])
            self.conn.execute("UPDATE players SET pending_loss_limit=?, pending_loss_limit_at=? WHERE player_id=?",
                              (new_limit, at.isoformat(), player_id))
        return self.get(player_id)

    def assert_loss_limit(self, p: dict, coin: str, stake: int) -> None:
        """Refuse a stake that could take today's net loss above the player's own limit."""
        limit = p.get("daily_loss_limit")
        if limit is None or coin == "GC":
            return
        day = self.clock.now().date().isoformat()
        lost = self.conn.execute("SELECT COALESCE(SUM(stake-payout),0) FROM game_rounds WHERE player_id=? AND coin=? AND created_at>=?",
                                 (p["player_id"], coin, day)).fetchone()[0]
        still_open = self.conn.execute("SELECT COALESCE(SUM(stake),0) FROM open_rounds WHERE player_id=? AND coin=?",
                                       (p["player_id"], coin)).fetchone()[0]
        if lost + still_open + stake > limit:
            raise ComplianceError("loss_limit", f"this could take you past your daily loss limit of {limit / 100:,.2f}")

    def self_exclude(self, player_id: str, days: int) -> dict:
        from .identity import accounts_of
        p = self.get(player_id)
        others = [a["player_id"] for a in accounts_of(self.conn, p["name"], p["dob"]) if a["player_id"] != player_id]
        for pid in others:                       # the exclusion covers every account of the same person (audit FM3-005)
            self._exclude_account(pid, days)
        return self._exclude_account(player_id, days)

    def _exclude_account(self, player_id: str, days: int) -> dict:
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
    def set_suspended(self, player_id: str, reason: str | None, kind: str = "compliance") -> dict:
        """`kind` says who may lift it again: 'general' ones the support team, 'compliance' ones (fraud, disputes, everything the system
        does by itself) only finance or an admin (audit FM3-084). An existing compliance suspension is never weakened."""
        p = self.get(player_id)
        if p.get("suspended_reason") and p.get("suspended_kind") != "general":
            kind = "compliance"
        self.conn.execute("UPDATE players SET suspended_reason=?, suspended_kind=? WHERE player_id=?", (reason, kind if reason else None, player_id))
        self.emit("rg.suspension", {"player_id": player_id, "jurisdiction": p["jurisdiction"],
                                           "suspended": bool(reason)})
        return self.get(player_id)

    # ---- AML case management ----------------------------------------------
    def open_case(self, player_id: str, rule: str, detail: str, ref_id: str | None = None) -> str:
        case_id = str(uuid.uuid4())
        p = self.get(player_id)
        self.conn.execute(
            "INSERT INTO aml_cases (case_id, player_id, rule, detail, status, opened_at, ref_id) VALUES (?,?,?,?,?,?,?)",
            (case_id, player_id, rule, detail, "open", self.clock.now().isoformat(), ref_id),
        )
        self.emit("aml.case_opened", {
            "case_id": case_id, "player_id": player_id, "jurisdiction": p["jurisdiction"], "rule": rule, "detail": detail,
        })
        return case_id

    def open_cases(self, player_id: str) -> list[dict]:
        # 'escalated' and 'reported' cases still block: neither step releases the player's funds (audit FM-007, FM3-023)
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM aml_cases WHERE player_id=? AND (status IN ('open','escalated') OR status LIKE 'reported%')", (player_id,)
        ).fetchall()]

    def get_case(self, case_id: str) -> dict:
        r = self.conn.execute("SELECT * FROM aml_cases WHERE case_id=?", (case_id,)).fetchone()
        if not r:
            raise ComplianceError("not_found", "no such AML case")
        return dict(r)

    def resolve_case(self, case_id: str, staff: str, outcome: str, two_person: bool = False) -> dict:
        """The ONLY way a case leaves 'open'. Decided per case by an admin (the API enforces the role), never as a side
        effect of approving or rejecting a payment.
          open / escalated -> cleared (nothing found) | escalated | reported (a report was filed: the player stays blocked)
          reported         -> released, a separate decision and by somebody else than the reporter (audit FM3-023)"""
        c = self.get_case(case_id)
        if outcome not in ("cleared", "reported", "escalated", "released"):
            raise ComplianceError("invalid_params", "outcome must be 'cleared', 'escalated', 'reported' or 'released'")
        reported = c["status"].startswith("reported")
        if (outcome == "released") != reported or (not reported and c["status"] not in ("open", "escalated")):
            raise ComplianceError("not_open", f"case is {c['status']}")
        if outcome == "escalated":
            self.conn.execute("UPDATE aml_cases SET status='escalated' WHERE case_id=?", (case_id,))
            return self.get_case(case_id)
        if outcome == "reported":
            self.conn.execute("UPDATE aml_cases SET status=?, reported_by=? WHERE case_id=?", (f"reported_by_{staff}", staff, case_id))
            return self.get_case(case_id)
        reporter = c["reported_by"] or c["status"][len("reported_by_"):]
        if reported and two_person and reporter == staff:
            raise ComplianceError("same_person", "you reported this case; another admin must decide to release the player's money")
        self.close_case(case_id, f"{outcome}_by_{staff}")
        return self.get_case(case_id)

    def close_case(self, case_id: str, outcome: str) -> None:
        self.conn.execute(
            "UPDATE aml_cases SET status=?, closed_at=? WHERE case_id=?",
            (outcome, self.clock.now().isoformat(), case_id),
        )
