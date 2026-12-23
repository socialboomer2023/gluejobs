"""Sweepstakes model: coin store, free entry (AMOE), rewards, VIP, referrals and prize redemptions.

Every number a lawyer or an operator might want to change is a setting (see DEFAULTS) that staff edit in the back office,
so nothing here is hard-wired. The defaults follow common industry practice and the figures the operator gave:
  * 1x play-through on Sweeps Coins before redemption, 1 SC = $1, no minimum redemption
  * redemption limits $3,000 a day / x5 a week, +$2,000 a day per VIP tier
  * the sign-up bonus SC is playable but can never itself be redeemed (winnings from it can)
  * referral reward only after the friend has bought $1,000 and played
Gold Coins can be bought; Sweeps Coins can NOT be bought. They arrive free with a package, by mail-in request, or as rewards.
"""
from __future__ import annotations

import copy
import json
import sqlite3
import re
import secrets
import uuid
from datetime import date, datetime, timedelta

from . import aml as aml_mod
from .coins import CoinBook, acct
from .compliance import ComplianceError
from .wallet import IdempotencyConflict

US_STATES = set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK "
                "OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split())
# Opening list: the two states the operator chose, plus the states that banned sweepstakes casinos by statute or existing
# law (gambling.com tracker, retrieved 19 Dec 2026). The law moves quickly: have counsel confirm before real launch.
BANNED_BY_LAW = ["CA", "CT", "IN", "LA", "ME", "MT", "NJ", "NY", "TN", "ID", "MI", "NV", "WA", "OK"]
USD, SC_UNIT = 100, 100            # minor units per dollar / per coin

VIP_TIERS = [
    # name,      SC played,  level-up GC, SC,   weekly GC, SC,   monthly GC, SC,   birthday GC, SC
    ("Iron",            0,           0,      0,         0,   0,          0,    0,          0,   0),
    ("Bronze",    1_000_00,   25_000_00,      0,   10_000_00,   0,    50_000_00,    0,    25_000_00,   0),
    ("Silver",    5_000_00,   50_000_00,     50,   25_000_00,   0,   100_000_00,  100,    50_000_00,   0),
    ("Gold",     25_000_00,  100_000_00,    100,   50_000_00,  50,   250_000_00,  200,   100_000_00, 100),
    ("Platinum", 100_000_00, 250_000_00,    200,  100_000_00, 100,   500_000_00,  500,   250_000_00, 200),
    ("Emerald",  250_000_00, 500_000_00,    500,  200_000_00, 200, 1_000_000_00, 1000,   500_000_00, 500),
    ("Ruby",     500_000_00, 1_000_000_00, 1000,  400_000_00, 400, 2_000_000_00, 2000, 1_000_000_00, 1000),
    ("Diamond", 1_000_000_00, 2_500_000_00, 2500, 1_000_000_00, 1000, 5_000_000_00, 5000, 2_500_000_00, 2500),
]
KEYS = ("name", "sc_played", "level_gc", "level_sc", "weekly_gc", "weekly_sc", "monthly_gc", "monthly_sc", "birthday_gc", "birthday_sc")

DEFAULTS = {
    "blocked_states": sorted(set(["AZ", "OR"] + BANNED_BY_LAW)),
    "signup_bonus": {"gc": 150_000_00, "sc": 2_00, "sc_locked": True},
    # SC are never sold: each package sells Gold Coins and carries free SC. Prices in cents, coins in minor units.
    "packages": [
        {"id": "p199", "price": 199, "gc": 25_000_00, "sc": 0},
        {"id": "p499", "price": 499, "gc": 60_000_00, "sc": 5_00},
        {"id": "p999", "price": 999, "gc": 125_000_00, "sc": 10_00},
        {"id": "p1999", "price": 1999, "gc": 260_000_00, "sc": 20_00},
        {"id": "p4999", "price": 4999, "gc": 700_000_00, "sc": 50_00},
        {"id": "p9999", "price": 9999, "gc": 1_500_000_00, "sc": 100_00},
    ],
    "playthrough_x": 1,
    # a payout costs the operator a fee and staff time, so tiny and endless requests are refused (audit FM3-042)
    "redemption": {"min_sc": 10_00, "max_open": 5, "daily_base_usd": 3000_00, "tier_step_usd": 2000_00, "weekly_multiplier": 5,
                   "manual_review": True, "fee_pct": 0},
    "amoe": {"sc": 5_00, "per_day": 1, "card": "4 x 6 inch card, handwritten, one request per #10 envelope",
             "address": "SET THE MAILING ADDRESS IN BACK OFFICE > SWEEPSTAKES SETTINGS", "code_valid_days": 14,
             # one person can credit cards worth this much in 24 hours; more needs a second person. An alert comes above alert_daily_sc.
             "staff_daily_sc": 250_00, "alert_daily_sc": 1_000_00},
    "wheel": [{"gc": 1_000_00, "sc": 0, "w": 40}, {"gc": 2_500_00, "sc": 0, "w": 25}, {"gc": 5_000_00, "sc": 0, "w": 15},
              {"gc": 10_000_00, "sc": 0, "w": 8}, {"gc": 0, "sc": 10, "w": 8}, {"gc": 0, "sc": 25, "w": 3}, {"gc": 0, "sc": 100, "w": 1}],
    "streak": {"gc_per_day": 2_000_00, "max_days_scaling": 7, "sc_every_7_days": 50},
    "tasks": [
        {"id": "play10", "title": "Play 10 rounds", "metric": "rounds", "target": 10, "gc": 5_000_00, "sc": 0},
        {"id": "play100", "title": "Play 100 rounds", "metric": "rounds", "target": 100, "gc": 25_000_00, "sc": 25},
        {"id": "first_buy", "title": "Make your first purchase", "metric": "purchases", "target": 1, "gc": 10_000_00, "sc": 0},
    ],
    "referral": {"min_friend_purchases_usd": 1000_00, "reward_sc": 25_00},
    "vip": [dict(zip(KEYS, t)) for t in VIP_TIERS],
    "age_min": 18,
    "aml": dict(aml_mod.DEFAULTS),
    # Prizes already won by players who may no longer play. Counsel decides these per state (audit FM3-004).
    "tax": {"report_from_usd": 60000},        # prizes per person and year that go on the tax list; the tax adviser confirms the figure
    "wind_down": {"excluded_can_redeem": True, "blocked_state_can_redeem": True, "waive_playthrough": False},
}
AMOE_PLACEHOLDER = DEFAULTS["amoe"]["address"]
AMOE_LATE_DAYS = 90            # staff can still book a card that arrived in time for this long after its code ran out


# Hard ceilings on any single free grant (audit FM-005): an approved-but-mistyped or malicious setting cannot mint more
# than this per claim. Minor units. Purchased packages are priced separately and are not covered.
MAX_SC_GRANT = 100_00
# Above the best return of any game and bet here (blackjack with perfect play, about 99.7%). A package whose SC are worth more than
# its price after being staked once at this return hands money to anyone who buys it (audit FM3-001).
BEST_RETURN_BP = 9980


def package_loses_money(pk: dict) -> bool:
    return pk["sc"] * BEST_RETURN_BP > pk["price"] * 10_000


MAX_GC_GRANT = 1_000_000_00
MAX_VIP_GC_GRANT = 10_000_000_00          # one VIP reward in Gold Coins, which cannot be redeemed


class SweepsService:
    def __init__(self, conn, bus, clock, wallet, players, psp, coins: CoinBook, jurisdictions: dict):
        self.conn, self.bus, self.clock, self.wallet, self.players, self.psp, self.coins, self.jur = (
            conn, bus, clock, wallet, players, psp, coins, jurisdictions)
        conn.executescript("""
CREATE TABLE IF NOT EXISTS sweeps_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sweeps_players (
    player_id TEXT PRIMARY KEY, us_state TEXT NOT NULL, referral_code TEXT UNIQUE NOT NULL, referred_by TEXT,
    streak_len INTEGER NOT NULL DEFAULT 0, streak_day TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sweeps_claims (
    player_id TEXT NOT NULL, kind TEXT NOT NULL, period TEXT NOT NULL, gc INTEGER NOT NULL, sc INTEGER NOT NULL,
    detail TEXT, created_at TEXT NOT NULL, PRIMARY KEY (player_id, kind, period));
CREATE TABLE IF NOT EXISTS sweeps_purchases (
    purchase_id TEXT PRIMARY KEY, player_id TEXT NOT NULL, package_id TEXT NOT NULL, price INTEGER NOT NULL,
    gc INTEGER NOT NULL, sc INTEGER NOT NULL, status TEXT NOT NULL, psp_reference TEXT, created_at TEXT NOT NULL,
    idempotency_key TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS sweeps_redemptions (
    redemption_id TEXT PRIMARY KEY, player_id TEXT NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL,
    hold_reason TEXT, psp_reference TEXT, created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT,
    idempotency_key TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS sweeps_amoe (
    request_id TEXT PRIMARY KEY, player_id TEXT NOT NULL, code TEXT UNIQUE NOT NULL, status TEXT NOT NULL,
    sc INTEGER NOT NULL, created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT, note TEXT);
""")
        for table, cols in (("sweeps_purchases", (("source_ref", "TEXT"), ("refunded", "INTEGER NOT NULL DEFAULT 0"))),
                            ("sweeps_redemptions", tuple((c, "TEXT") for c in ("paying_at", "hold_until", "dest_kind", "dest_ref", "dest_label", "group_id"))
                             + (("fee_pct", "INTEGER"), ("usd_amount", "INTEGER"))),
                            ("sweeps_amoe", (("received_on", "TEXT"),))):          # databases from earlier versions
            have = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
            for col, ddl in cols:
                if col not in have:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")
        self.rules = aml_mod.CoinRules(conn, clock, players, self.settings)
        self.require_amoe = False       # set by Platform: real payments need a working free-entry address (audit FM3-018)
        self.is_closed = lambda player_id: False              # set by Platform: did the player close the account
        self.payouts = self.disputes = self.payments = None                          # set by Platform
        players.gates.append(self._gate)
        coins.playthrough_x = lambda: self.settings()["playthrough_x"]
        coins.multiply_old_requirements()
        self.version = 0                # changes with every saved setting: lets /api/config know when its cached answer is old

    # ---- settings -------------------------------------------------------------------------------
    def settings(self) -> dict:
        cfg = copy.deepcopy(DEFAULTS)
        for r in self.conn.execute("SELECT key, value FROM sweeps_settings").fetchall():
            if r["key"] in cfg:
                v, default = json.loads(r["value"]), cfg[r["key"]]
                # a value saved by an earlier version may lack fields that exist now
                cfg[r["key"]] = {**default, **v} if isinstance(v, dict) and isinstance(default, dict) else v
        return cfg

    def set_setting(self, key: str, value) -> dict:
        if key not in DEFAULTS:
            raise ComplianceError("invalid_params", f"unknown setting {key}")
        value = self._validate(key, value)
        self._bs_cache = None
        self.version += 1
        self.conn.execute("INSERT INTO sweeps_settings (key, value) VALUES (?,?) "
                          "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, json.dumps(value)))
        return {key: value}

    def _validate(self, key, v):
        def bad(msg):
            raise ComplianceError("invalid_params", f"{key}: {msg}")
        nn = lambda x: isinstance(x, int) and not isinstance(x, bool) and x >= 0
        if key == "blocked_states":
            if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
                bad("must be a list of two-letter state codes")
            v = sorted({x.strip().upper() for x in v})
            if any(x not in US_STATES for x in v):
                bad("unknown state code")
        elif key == "packages":
            if not isinstance(v, list) or not v:
                bad("needs at least one package")
            seen = set()
            for pk in v:
                if not (isinstance(pk, dict) and isinstance(pk.get("id"), str) and nn(pk.get("price")) and pk["price"] > 0
                        and nn(pk.get("gc")) and nn(pk.get("sc")) and pk["gc"] > 0) or pk["id"] in seen:
                    bad("each package needs a unique id, price > 0, gc > 0 and sc >= 0 (integers, minor units)")
                if package_loses_money(pk):
                    bad(f"package {pk['id']}: {pk['sc'] / 100:.2f} SC can be turned into more than its price of ${pk['price'] / 100:.2f}")
                seen.add(pk["id"])
        elif key == "vip":
            if not isinstance(v, list) or not v or not all(isinstance(t, dict) for t in v):
                bad("must be a list of tiers, each an object")
            if v[0].get("sc_played") != 0:
                bad("the first tier must start at 0")
            last = -1
            for t in v:
                if not all(k in t for k in KEYS) or not all(nn(t[k]) for k in KEYS[1:]) or t["sc_played"] <= last:
                    bad("tiers need every field and rising sc_played thresholds")
                if not isinstance(t["name"], str) or not t["name"].strip():
                    bad("every tier needs a name")
                if any(t[k] > MAX_SC_GRANT for k in KEYS if k.endswith("_sc")) or any(t[k] > MAX_VIP_GC_GRANT for k in KEYS if k.endswith("_gc")):
                    bad(f"a single reward may not exceed {MAX_SC_GRANT / 100:.2f} SC or {MAX_VIP_GC_GRANT / 100:.2f} GC")
                last = t["sc_played"]
        elif key in ("redemption", "amoe", "streak", "referral", "signup_bonus", "aml", "wind_down", "tax"):
            if not isinstance(v, dict):
                bad("must be an object")
            base = DEFAULTS[key]
            if set(v) - set(base):
                bad("unknown field " + ", ".join(sorted(set(v) - set(base))))
            v = {**self.settings()[key], **v}                  # fields left out keep their CURRENT value, not the default (audit FM3-072)
            if key == "redemption" and not (isinstance(v.get("fee_pct"), int) and 0 <= v["fee_pct"] <= 50):
                bad("fee_pct must be a whole number from 0 to 50")
            if key == "redemption" and not (nn(v["max_open"]) and v["max_open"] >= 1):
                bad("max_open must be at least 1")
            if key == "amoe" and not (all(nn(v[k]) and v[k] >= 1 for k in ("sc", "per_day", "code_valid_days")) and str(v["address"]).strip()):
                # without a working free entry, packages with free Sweeps Coins would be a paid lottery (audit FM3-018)
                bad("free entry cannot be switched off: sc, per_day and code_valid_days must be at least 1 and the address must be filled in")
            for k, d in base.items():
                if isinstance(d, bool):
                    if not isinstance(v[k], bool):
                        bad(f"{k} must be true or false")
                elif isinstance(d, int) and not nn(v[k]):
                    bad(f"{k} must be a whole number >= 0")
                elif isinstance(d, str) and not isinstance(v[k], str):
                    bad(f"{k} must be text")
        elif key in ("wheel", "tasks"):
            if not isinstance(v, list) or not v:
                bad("must be a non-empty list")
            for e in v:
                if not isinstance(e, dict) or not nn(e.get("gc")) or not nn(e.get("sc")):
                    bad("entries need gc and sc as whole numbers")
                if e["sc"] > MAX_SC_GRANT or e["gc"] > MAX_GC_GRANT:
                    bad(f"a single grant may not exceed {MAX_SC_GRANT / 100:.2f} SC or {MAX_GC_GRANT / 100:.2f} GC")
                if key == "wheel" and (not nn(e.get("w")) or e["w"] < 1):
                    bad("wheel entries need a weight w >= 1")
                if key == "tasks" and not (isinstance(e.get("id"), str) and e.get("metric") in ("rounds", "purchases") and nn(e.get("target"))):
                    bad("tasks need id, metric (rounds or purchases) and target")
                if key == "tasks" and not (e["id"].strip() and isinstance(e.get("title"), str) and e["title"].strip()):
                    bad("tasks need an id and a title")
            if key == "tasks" and len({e["id"] for e in v}) != len(v):
                bad("every task needs its own id")
        if key in ("streak", "referral", "signup_bonus", "amoe"):
            caps = {"sc": MAX_SC_GRANT, "sc_every_7_days": MAX_SC_GRANT, "reward_sc": MAX_SC_GRANT,
                    "gc": MAX_GC_GRANT, "gc_per_day": MAX_GC_GRANT}
            for k, cap in caps.items():
                if k in v and v[k] > cap:
                    bad(f"{k} may not exceed {cap}")
        if key in ("playthrough_x", "age_min"):
            if not nn(v):
                bad("must be a whole number")
        return v

    # ---- registration, state gate ---------------------------------------------------------------
    def is_sweeps(self, player: dict) -> bool:
        return self.jur[player["jurisdiction"]].get("model") == "sweepstakes"

    def _blocked_states(self) -> list:
        """Blocked-state list for the per-round gate. Reading it used to deep-copy and JSON-decode EVERY setting on each round
        (about a quarter of the time per shot); a 2-second cache is plenty because changes need a second admin anyway."""
        import time as _t
        now = _t.monotonic()
        cached = getattr(self, "_bs_cache", None)
        if cached and now - cached[0] < 2.0:
            return cached[1]
        value = self.settings()["blocked_states"]
        self._bs_cache = (now, value)
        return value

    def _gate(self, player: dict) -> None:
        row = self.conn.execute("SELECT us_state FROM sweeps_players WHERE player_id=?", (player["player_id"],)).fetchone()
        if row and row["us_state"] in self._blocked_states():
            raise ComplianceError("region_blocked", f"play is not available in {row['us_state']}")

    def check_state(self, state: str | None) -> str:
        st = (state or "").strip().upper()
        if st not in US_STATES:
            raise ComplianceError("invalid_state", "choose the US state you live in")
        if st in self.settings()["blocked_states"]:
            raise ComplianceError("region_blocked", f"sorry, we are not available in {st}")
        return st

    def enroll(self, player: dict, state: str, ref: str | None) -> None:
        pid = player["player_id"]
        code = None
        for _ in range(8):
            code = "GD" + secrets.token_hex(3).upper()
            if not self.conn.execute("SELECT 1 FROM sweeps_players WHERE referral_code=?", (code,)).fetchone():
                break
        referrer = None
        if ref:
            r = self.conn.execute("SELECT player_id FROM sweeps_players WHERE referral_code=?", (ref.strip().upper(),)).fetchone()
            referrer = r["player_id"] if r and r["player_id"] != pid else None
        with self.wallet.atomic():
            self.coins.open_accounts(pid)
            self.conn.execute("INSERT INTO sweeps_players (player_id, us_state, referral_code, referred_by, created_at) VALUES (?,?,?,?,?)",
                              (pid, state, code, referrer, self.clock.now().isoformat()))
            b = self.settings()["signup_bonus"] if player["kyc_status"] == "verified" else {"gc": 0, "sc": 0}       # nothing for refused people (FM4-056)
            if b["gc"]:
                self.coins.issue(pid, "GC", b["gc"], key=f"signup:gc:{pid}", txn_type="signup_bonus", jurisdiction=player["jurisdiction"])
            if b["sc"]:
                self.coins.issue(pid, "SC", b["sc"], key=f"signup:sc:{pid}", txn_type="signup_bonus", locked=b["sc_locked"],
                                 jurisdiction=player["jurisdiction"])
            self.wallet.emit("sweeps.signup", {"player_id": pid, "state": state, "referred": bool(referrer)})

    # ---- VIP ----------------------------------------------------------------------------------------
    def vip(self, player_id: str) -> dict:
        tiers = self.settings()["vip"]
        played = self.coins.state(player_id)["sc_wagered"]
        idx = max(i for i, t in enumerate(tiers) if played >= t["sc_played"])
        nxt = tiers[idx + 1] if idx + 1 < len(tiers) else None
        return {"index": idx, "name": tiers[idx]["name"], "sc_played": played, "next": nxt["name"] if nxt else None,
                "next_at": nxt["sc_played"] if nxt else None, "tier": tiers[idx]}

    def limits(self, player_id: str) -> dict:
        cfg = self.settings()["redemption"]
        idx = self.vip(player_id)["index"]
        daily = cfg["daily_base_usd"] + cfg["tier_step_usd"] * idx
        weekly = daily * cfg["weekly_multiplier"]
        now = self.clock.now()
        used = lambda since: int(self.conn.execute(
            "SELECT COALESCE(SUM(amount),0) FROM sweeps_redemptions WHERE player_id=? AND created_at>=? "
            "AND status IN ('pending_review','held','approved','paying','paid')", (player_id, since.isoformat())).fetchone()[0])
        day_start = datetime(now.year, now.month, now.day, tzinfo=now.tzinfo)
        return {"daily": daily, "weekly": weekly, "used_daily": used(day_start), "used_weekly": used(now - timedelta(days=7))}

    # ---- overview for the player -----------------------------------------------------------------------
    def overview(self, player_id: str) -> dict:
        cs = self.coins.state(player_id)
        cfg = self.settings()
        need = cs["sc_required"]                 # each grant times the rule of its day (audit FM3-086)
        row = self.conn.execute("SELECT * FROM sweeps_players WHERE player_id=?", (player_id,)).fetchone()
        v = self.vip(player_id)
        refs = self.conn.execute("SELECT COUNT(*) FROM sweeps_players WHERE referred_by=?", (player_id,)).fetchone()[0]
        rewarded = self.conn.execute("SELECT COUNT(*) FROM sweeps_claims WHERE player_id=? AND kind='referral'", (player_id,)).fetchone()[0]
        return {
            "balances": self.coins.balances(player_id),
            "playthrough": {"required": need, "played": cs["sc_wagered"], "remaining": max(0, need - cs["sc_wagered"]),
                            "met": cs["sc_wagered"] >= need},
            "vip": {k: v[k] for k in ("index", "name", "sc_played", "next", "next_at")},
            "limits": self.limits(player_id),
            "state": row["us_state"] if row else None,
            "referral": {"code": row["referral_code"] if row else None, "friends": refs, "rewarded": rewarded,
                         "reward_sc": cfg["referral"]["reward_sc"], "friend_min": cfg["referral"]["min_friend_purchases_usd"]},
            "redemption": {"min_sc": cfg["redemption"]["min_sc"], "max_open": cfg["redemption"]["max_open"]},
        }

    # ---- store ---------------------------------------------------------------------------------------------
    def packages(self) -> list[dict]:
        """Packages on sale. One saved by an earlier version that costs less than its SC are worth is held back."""
        return [pk for pk in self.settings()["packages"] if not package_loses_money(pk)]

    def store_problem(self) -> str | None:
        """Why packages cannot be sold now, if so. With real payments a mailing address for free entry must exist first."""
        if self.require_amoe and self.settings()["amoe"]["address"].strip() == AMOE_PLACEHOLDER:
            return "set the real mailing address for free entry first (Sweepstakes settings > amoe)"
        return None

    def get_purchase(self, purchase_id: str) -> dict:
        r = self.conn.execute("SELECT * FROM sweeps_purchases WHERE purchase_id=?", (purchase_id,)).fetchone()
        if not r:
            raise ComplianceError("not_found", "no such purchase")
        return dict(r)

    def purchase(self, player_id: str, package_id: str, token: str, country: str, key: str) -> dict:
        k = f"{player_id}:{key}"

        def earlier():
            r = self.conn.execute("SELECT * FROM sweeps_purchases WHERE idempotency_key=?", (k,)).fetchone()
            if r and r["package_id"] != package_id:
                raise IdempotencyConflict(f"idempotency key {key!r} was already used for another package")
            return dict(r) if r else None
        prior = earlier()
        if prior:
            return prior
        p = self.players.get(player_id)
        self.players.assert_can_play(p, country)
        pk = next((x for x in self.packages() if x["id"] == package_id), None)
        if not pk:
            raise ComplianceError("invalid_params", "unknown package")
        if self.store_problem():
            raise ComplianceError("store_closed", "the store is closed at the moment")
        day = self.clock.now().date().isoformat()
        pid_ = str(uuid.uuid4())
        with self.wallet.atomic():          # limit check (completed + in-flight purchases) and the pending row: one transaction
            prior = earlier()
            if prior:
                return prior
            today = int(self.conn.execute(
                "SELECT COALESCE(SUM(price),0) FROM sweeps_purchases WHERE player_id=? AND status<>'failed' "
                "AND substr(created_at,1,10)=?", (player_id, day)).fetchone()[0])
            over_limit = today + pk["price"] > p["daily_deposit_limit"]
            if not over_limit:
                self.conn.execute("INSERT INTO sweeps_purchases (purchase_id, player_id, package_id, price, gc, sc, status, created_at, "
                                  "idempotency_key, source_ref) VALUES (?,?,?,?,?,?,?,?,?,?)",
                                  (pid_, player_id, pk["id"], pk["price"], pk["gc"], pk["sc"], "pending", self.clock.now().isoformat(), k, token))
        if over_limit:                      # outside the transaction, so the event is kept: a marker for problem gambling (audit FM3-050)
            self.wallet.emit("payment.blocked", {"player_id": player_id, "jurisdiction": p["jurisdiction"], "direction": "deposit",
                                                 "amount": pk["price"], "reason": "deposit_limit"})
            raise ComplianceError("deposit_limit_exceeded")
        try:
            ref = self.psp.charge(token, pk["price"], "USD", pid_)
        except ComplianceError as e:
            self.conn.execute("DELETE FROM sweeps_purchases WHERE purchase_id=?", (pid_,))
            from .payments import record_attempt
            record_attempt(self.conn, self.clock, player_id, "purchase", pk["price"], "USD", "declined", getattr(e, "code", str(e))[:100], pid_)
            self.rules.after_decline(player_id)
            raise
        except Exception as e:
            # outcome unknown: the card may or may not have been charged. Leave the row 'pending' for resolve_stuck_purchase().
            from .payments import record_attempt
            record_attempt(self.conn, self.clock, player_id, "purchase", pk["price"], "USD", "unconfirmed", type(e).__name__, pid_)
            raise ComplianceError("payment_unconfirmed", "we could not confirm this payment; it is queued for review") from e
        row = dict(self.conn.execute("SELECT * FROM sweeps_purchases WHERE purchase_id=?", (pid_,)).fetchone())
        self._complete_purchase(row, p, ref)
        return dict(self.conn.execute("SELECT * FROM sweeps_purchases WHERE purchase_id=?", (pid_,)).fetchone())

    def _complete_purchase(self, row: dict, p: dict, ref: str) -> None:
        """Book a charged purchase: ledger sale, coins, status, events. Shared by the normal path and the stuck-purchase resolver,
        with the same idempotency keys, so it can never be applied twice."""
        pid_, player_id = row["purchase_id"], row["player_id"]
        with self.wallet.atomic():
            cur = self.conn.execute("UPDATE sweeps_purchases SET status='completed', psp_reference=? WHERE purchase_id=? AND status='pending'",
                                    (ref, pid_))
            if cur.rowcount != 1:
                raise ComplianceError("not_stuck", "this purchase is no longer pending")
            self.coins.open_accounts(player_id)
            self.wallet.post(idempotency_key=f"buy:{pid_}", txn_type="purchase", currency="USD", ref_id=pid_,
                             player_id=player_id, jurisdiction=p["jurisdiction"],
                             legs=[("house:psp_clearing:USD", -row["price"]), ("house:sales:USD", row["price"])])
            self.coins.issue(player_id, "GC", row["gc"], key=f"buy-gc:{pid_}", txn_type="purchase_gc", ref_id=pid_,
                             jurisdiction=p["jurisdiction"])
            if row["sc"]:
                self.coins.issue(player_id, "SC", row["sc"], key=f"buy-sc:{pid_}", txn_type="purchase_sc_bonus", ref_id=pid_,
                                 jurisdiction=p["jurisdiction"])
            self.wallet.emit("payment.deposit", {"payment_id": pid_, "player_id": player_id, "jurisdiction": p["jurisdiction"],
                                                 "direction": "deposit", "amount": row["price"], "currency": "USD",
                                                 "status": "completed", "psp_reference": ref})      # feeds PSP reconciliation, AML and regulatory reports
            self.wallet.emit("sweeps.purchase", {"purchase_id": pid_, "player_id": player_id, "package_id": row["package_id"],
                                                 "price": row["price"], "gc": row["gc"], "sc": row["sc"]})
            # part of the same transaction: a stop right after the booking must not skip the checks (audit TS4-015)
            if row["price"] >= self.jur[p["jurisdiction"]]["aml_large_deposit_threshold"]:
                self.players.open_case(player_id, "large_purchase", f"amount={row['price']}", ref_id=pid_)
            self.rules.after_purchase(player_id)
            self.check_referral(player_id)
        if self.disputes:
            self.disputes.retry_waiting()          # a message about this purchase may have come first

    def stuck_purchases(self, older_than_minutes: int = 10) -> list[dict]:
        cutoff = (self.clock.now() - timedelta(minutes=older_than_minutes)).isoformat()
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM sweeps_purchases WHERE status='pending' AND created_at <= ? ORDER BY created_at", (cutoff,)).fetchall()]

    def resolve_stuck_purchase(self, purchase_id: str) -> dict:
        """PSP charged -> give the coins; PSP has no charge (after the grace period and a PSP-side cancel) -> mark failed (FM2-009)."""
        row = self.conn.execute("SELECT * FROM sweeps_purchases WHERE purchase_id=?", (purchase_id,)).fetchone()
        if not row:
            raise ComplianceError("not_found", "no such purchase")
        row = dict(row)
        if row["status"] != "pending":
            raise ComplianceError("not_stuck", f"purchase is {row['status']}")
        p = self.players.get(row["player_id"])
        rec = self.payments.settle_with_provider(purchase_id, "deposit", row["price"], "USD", row["created_at"])
        if rec:
            self._complete_purchase(row, p, rec["psp_reference"])
        else:
            self.conn.execute("UPDATE sweeps_purchases SET status='failed' WHERE purchase_id=? AND status='pending'", (purchase_id,))
        return dict(self.conn.execute("SELECT * FROM sweeps_purchases WHERE purchase_id=?", (purchase_id,)).fetchone())

    # ---- rewards --------------------------------------------------------------------------------------------------
    def _home(self, p: dict) -> str:
        return self.jur[p["jurisdiction"]]["allowed_countries"][0]

    def _claim(self, player_id: str, kind: str, period: str, gc: int, sc: int, detail: str = "", locked: bool = False) -> dict:
        p = self.players.get(player_id)
        self.players.assert_can_play(p, self._home(p))
        with self.wallet.atomic():
            try:
                self.conn.execute("INSERT INTO sweeps_claims VALUES (?,?,?,?,?,?,?)",
                                  (player_id, kind, period, gc, sc, detail, self.clock.now().isoformat()))
            except sqlite3.IntegrityError:      # only the primary-key clash means "already claimed"; other faults must surface (FM-053)
                raise ComplianceError("already_claimed", "you already claimed this")
            key = f"claim:{player_id}:{kind}:{period}"
            if gc:
                self.coins.issue(player_id, "GC", gc, key=key + ":gc", txn_type="reward", jurisdiction=p["jurisdiction"])
            if sc:
                self.coins.issue(player_id, "SC", sc, key=key + ":sc", txn_type="reward", locked=locked,
                                 jurisdiction=p["jurisdiction"])
        return {"kind": kind, "gc": gc, "sc": sc, "detail": detail}

    def _today(self) -> str:
        return self.clock.now().date().isoformat()

    def rewards(self, player_id: str) -> dict:
        cfg = self.settings()
        p = self.players.get(player_id)
        today = self._today()
        now = self.clock.now()
        claimed = lambda kind, period: bool(self.conn.execute(
            "SELECT 1 FROM sweeps_claims WHERE player_id=? AND kind=? AND period=?", (player_id, kind, period)).fetchone())
        sp = self.conn.execute("SELECT * FROM sweeps_players WHERE player_id=?", (player_id,)).fetchone()
        cs = self.coins.state(player_id)
        purchases = self.conn.execute("SELECT COUNT(*) FROM sweeps_purchases WHERE player_id=? AND status='completed'", (player_id,)).fetchone()[0]
        prog = {"rounds": cs["rounds"], "purchases": purchases}
        v = self.vip(player_id)
        t = v["tier"]
        iso = now.isocalendar()
        week, month = f"{iso[0]}-W{iso[1]:02d}", now.strftime("%Y-%m")
        dob = date.fromisoformat(p["dob"])
        bday = (dob.month, dob.day) == (now.month, now.day)
        streak_len = sp["streak_len"] if sp else 0
        if sp and sp["streak_day"] and sp["streak_day"] not in (today, (now.date() - timedelta(days=1)).isoformat()):
            streak_len = 0
        levels = []
        for i, tier in enumerate(cfg["vip"]):
            if i and (tier["level_gc"] or tier["level_sc"]):
                levels.append({"index": i, "name": tier["name"], "gc": tier["level_gc"], "sc": tier["level_sc"],
                               "reached": i <= v["index"], "claimed": claimed("level", str(i))})
        return {
            "wheel": {"available": not claimed("wheel", today), "prizes": [{"gc": w["gc"], "sc": w["sc"]} for w in cfg["wheel"]]},
            "streak": {"available": not claimed("streak", today), "length": streak_len,
                       "next_gc": cfg["streak"]["gc_per_day"] * min(streak_len + 1, cfg["streak"]["max_days_scaling"]),
                       "next_sc": cfg["streak"]["sc_every_7_days"] if (streak_len + 1) % 7 == 0 else 0},
            "tasks": [{**{k: tk[k] for k in ("id", "title", "target", "gc", "sc")}, "progress": min(prog.get(tk["metric"], 0), tk["target"]),
                       "done": prog.get(tk["metric"], 0) >= tk["target"], "claimed": claimed("task", tk["id"])} for tk in cfg["tasks"]],
            "weekly": {"available": not claimed("weekly", week) and bool(t["weekly_gc"] or t["weekly_sc"]), "gc": t["weekly_gc"], "sc": t["weekly_sc"]},
            "monthly": {"available": not claimed("monthly", month) and bool(t["monthly_gc"] or t["monthly_sc"]), "gc": t["monthly_gc"], "sc": t["monthly_sc"]},
            "birthday": {"available": bday and not claimed("birthday", str(now.year)) and bool(t["birthday_gc"] or t["birthday_sc"]),
                         "gc": t["birthday_gc"], "sc": t["birthday_sc"]},
            "levels": levels,
            "vip_tiers": [{k: x[k] for k in KEYS} for x in cfg["vip"]],
        }

    def claim(self, player_id: str, kind: str, country: str | None = None) -> dict:
        if country:                    # where the player really is, not where the account belongs (audit FM3-032)
            self.players.check_geo(self.players.get(player_id), country)
        cfg = self.settings()
        today, now = self._today(), self.clock.now()
        if kind == "wheel":
            total = sum(w["w"] for w in cfg["wheel"])
            pick = secrets.randbelow(total)
            for w in cfg["wheel"]:
                if pick < w["w"]:
                    return self._claim(player_id, "wheel", today, w["gc"], w["sc"])
                pick -= w["w"]
        if kind == "streak":
            sp = self.conn.execute("SELECT * FROM sweeps_players WHERE player_id=?", (player_id,)).fetchone()
            yesterday = (now.date() - timedelta(days=1)).isoformat()
            n = (sp["streak_len"] + 1) if sp and sp["streak_day"] == yesterday else 1
            gc = cfg["streak"]["gc_per_day"] * min(n, cfg["streak"]["max_days_scaling"])
            sc = cfg["streak"]["sc_every_7_days"] if n % 7 == 0 else 0
            out = self._claim(player_id, "streak", today, gc, sc, f"day {n}")
            self.conn.execute("UPDATE sweeps_players SET streak_len=?, streak_day=? WHERE player_id=?", (n, today, player_id))
            return out
        t = self.vip(player_id)["tier"]
        iso = now.isocalendar()
        if kind == "weekly" and (t["weekly_gc"] or t["weekly_sc"]):
            return self._claim(player_id, "weekly", f"{iso[0]}-W{iso[1]:02d}", t["weekly_gc"], t["weekly_sc"])
        if kind == "monthly" and (t["monthly_gc"] or t["monthly_sc"]):
            return self._claim(player_id, "monthly", now.strftime("%Y-%m"), t["monthly_gc"], t["monthly_sc"])
        if kind == "birthday" and (t["birthday_gc"] or t["birthday_sc"]):
            dob = date.fromisoformat(self.players.get(player_id)["dob"])
            if (dob.month, dob.day) != (now.month, now.day):
                raise ComplianceError("not_available", "your birthday bonus opens on your birthday")
            return self._claim(player_id, "birthday", str(now.year), t["birthday_gc"], t["birthday_sc"])
        if kind.startswith("level:"):
            try:
                i = int(kind.split(":", 1)[1])
            except ValueError:
                raise ComplianceError("invalid_params", "unknown VIP level")
            tiers = cfg["vip"]
            if not 0 < i < len(tiers) or i > self.vip(player_id)["index"]:
                raise ComplianceError("not_available", "you have not reached that VIP level yet")
            return self._claim(player_id, "level", str(i), tiers[i]["level_gc"], tiers[i]["level_sc"], tiers[i]["name"])
        if kind.startswith("task:"):
            tid = kind.split(":", 1)[1]
            tk = next((x for x in cfg["tasks"] if x["id"] == tid), None)
            if not tk:
                raise ComplianceError("invalid_params", "unknown task")
            cs = self.coins.state(player_id)
            prog = {"rounds": cs["rounds"], "purchases": self.conn.execute(
                "SELECT COUNT(*) FROM sweeps_purchases WHERE player_id=? AND status='completed'", (player_id,)).fetchone()[0]}
            if prog[tk["metric"]] < tk["target"]:
                raise ComplianceError("not_available", "finish the task first")
            return self._claim(player_id, "task", tid, tk["gc"], tk["sc"], tk["title"])
        raise ComplianceError("not_available", "nothing to claim right now")

    # ---- referrals ---------------------------------------------------------------------------------------------------------
    def check_referral(self, referee_id: str) -> None:
        row = self.conn.execute("SELECT referred_by FROM sweeps_players WHERE player_id=?", (referee_id,)).fetchone()
        if not row or not row["referred_by"]:
            return
        if self.conn.execute("SELECT 1 FROM sweeps_claims WHERE player_id=? AND kind='referral' AND period=?",
                             (row["referred_by"], referee_id)).fetchone():
            return
        cfg = self.settings()["referral"]
        bought = int(self.conn.execute("SELECT COALESCE(SUM(price-refunded),0) FROM sweeps_purchases WHERE player_id=? AND status='completed'",
                                       (referee_id,)).fetchone()[0])
        if bought >= cfg["min_friend_purchases_usd"] and self.coins.state(referee_id)["rounds"] >= 1 and cfg["reward_sc"]:
            try:
                self._claim(row["referred_by"], "referral", referee_id, 0, cfg["reward_sc"], "friend qualified")
            except ComplianceError:
                pass        # the referrer is suspended or blocked: the reward stays unpaid until staff look at it

    def retry_referrals(self, referrer_id: str) -> None:
        """Rewards that came due while the referrer was suspended or excluded are paid now (audit TS4-030)."""
        for r in self.conn.execute("SELECT player_id FROM sweeps_players WHERE referred_by=?", (referrer_id,)).fetchall():
            self.check_referral(r["player_id"])

    def undo_referral(self, referee_id: str) -> None:
        """The friend's purchases were refunded or charged back for good and no longer reach the condition: the reward goes back (audit EV4-015).
        It can be earned only once."""
        row = self.conn.execute("SELECT c.player_id, c.sc FROM sweeps_claims c WHERE c.kind='referral' AND c.period=? AND c.detail='friend qualified'", (referee_id,)).fetchone()
        if not row:
            return
        kept = int(self.conn.execute("SELECT COALESCE(SUM(price-refunded),0) FROM sweeps_purchases WHERE player_id=? AND status IN ('completed','disputed')",
                                     (referee_id,)).fetchone()[0])
        if kept >= self.settings()["referral"]["min_friend_purchases_usd"]:
            return
        pid, sc = row["player_id"], row["sc"]
        with self.wallet.atomic():
            self.conn.execute("UPDATE sweeps_claims SET detail='taken back: purchases refunded' WHERE player_id=? AND kind='referral' AND period=?", (pid, referee_id))
            have = min(sc, max(0, self.coins.balances(pid)["sc_redeemable"]))
            if have:
                self.coins.take(pid, "SC", have, key=f"referral-back:{pid}:{referee_id}", txn_type="reward_reversal", ref_id=referee_id,
                                jurisdiction=self.players.get(pid)["jurisdiction"])
            if sc - have:
                self.conn.execute("INSERT INTO sweeps_reversals (reversal_id, kind, target_id, player_id, amount, sc, sc_short, status, reason, created_at) "
                                  "VALUES (?,'referral_undone',?,?,0,?,?,'open','the friend was refunded',?)",
                                  (str(uuid.uuid4()), referee_id, pid, have, sc - have, self.clock.now().isoformat()))

    # ---- mail-in free entry (AMOE) ---------------------------------------------------------------------------------------------
    def amoe_request(self, player_id: str, country: str | None = None) -> dict:
        cfg = self.settings()["amoe"]
        p = self.players.get(player_id)
        self.players.assert_can_play(p, country or self._home(p))
        day = self._today()
        n = self.conn.execute("SELECT COUNT(*) FROM sweeps_amoe WHERE player_id=? AND substr(created_at,1,10)=?", (player_id, day)).fetchone()[0]
        if n >= cfg["per_day"]:
            raise ComplianceError("amoe_limit", f"you can request {cfg['per_day']} free-entry code(s) per day")
        rid, code = str(uuid.uuid4()), "AMOE-" + secrets.token_hex(4).upper()
        self.conn.execute("INSERT INTO sweeps_amoe (request_id, player_id, code, status, sc, created_at) VALUES (?,?,?,?,?,?)",
                          (rid, player_id, code, "issued", cfg["sc"], self.clock.now().isoformat()))
        return self.amoe_view(rid)

    def amoe_view(self, rid: str) -> dict:
        r = dict(self.conn.execute("SELECT * FROM sweeps_amoe WHERE request_id=?", (rid,)).fetchone())
        cfg = self.settings()["amoe"]
        r["instructions"] = {"address": cfg["address"], "card": cfg["card"], "valid_days": cfg["code_valid_days"]}
        return r

    def amoe_list(self, player_id: str) -> list[dict]:
        return [self.amoe_view(r["request_id"]) for r in self.conn.execute(
            "SELECT request_id FROM sweeps_amoe WHERE player_id=? ORDER BY created_at DESC LIMIT 20", (player_id,)).fetchall()]

    def amoe_check(self, request_id: str, approve: bool, received_on: str | None = None) -> tuple[dict, date]:
        """Can this request be decided that way? Returns it and the day the card arrived."""
        r = self.conn.execute("SELECT * FROM sweeps_amoe WHERE request_id=?", (request_id,)).fetchone()
        if not r:
            raise ComplianceError("not_found", "no such request")
        if r["status"] != "issued":
            raise ComplianceError("not_pending", "already decided")
        valid = self.settings()["amoe"]["code_valid_days"]
        issued, today = datetime.fromisoformat(r["created_at"]).date(), self.clock.now().date()
        try:
            arrived = date.fromisoformat(received_on) if received_on else today
        except ValueError:
            raise ComplianceError("invalid_params", "the date must be YYYY-MM-DD")
        if not issued <= arrived <= today:
            raise ComplianceError("invalid_params", "the card cannot have arrived before the code was issued or after today")
        if approve and arrived > issued + timedelta(days=valid):
            raise ComplianceError("code_expired", f"this code expired after {valid} days; reject it or ask the player to request a new one")
        p = self.players.get(r["player_id"])
        if approve and p.get("suspended_reason"):
            raise ComplianceError("account_suspended", "the player is suspended; reinstate them before crediting")
        if approve and self.is_closed(p["player_id"]):
            raise ComplianceError("account_closed", "the player closed this account; reject the request")
        if approve and self.players.is_excluded(p):              # new coins would invite them back (audit EV4-014)
            raise ComplianceError("self_excluded", f"the player excluded themselves until {p['self_excluded_until'][:10]}; decide this card after that day "
                                  "(enter the day it arrived, so that it stays valid)")
        return dict(r), arrived

    def amoe_review(self, staff: str, request_id: str, approve: bool, note: str = "", received_on: str | None = None) -> dict:
        """`received_on` is the day the card arrived (or its postmark, if the rules say so). A valid card stays valid however long our own
        queue is (audit FM3-033)."""
        r, arrived = self.amoe_check(request_id, approve, received_on)
        with self.wallet.atomic():
            if approve:
                p = self.players.get(r["player_id"])
                self.coins.issue(r["player_id"], "SC", r["sc"], key=f"amoe:{request_id}", txn_type="amoe", ref_id=request_id,
                                 jurisdiction=p["jurisdiction"])
            self.conn.execute("UPDATE sweeps_amoe SET status=?, decided_at=?, decided_by=?, note=?, received_on=? WHERE request_id=?",
                              ("approved" if approve else "rejected", self.clock.now().isoformat(), staff, note[:200], arrived.isoformat(), request_id))
        return self.amoe_view(request_id)

    def amoe_queue(self, status: str = "issued", q: str = "", offset: int = 0) -> list[dict]:
        """200 at a time, oldest first; `q` finds a code or username wherever it is in the queue (audit FM3-041)."""
        dead = self.clock.now() - timedelta(days=self.settings()["amoe"]["code_valid_days"] + AMOE_LATE_DAYS)
        self.conn.execute("UPDATE sweeps_amoe SET status='expired' WHERE status='issued' AND created_at < ?", (dead.isoformat(),))
        q = q.strip().replace("%", "").replace("_", "")
        return [dict(r) for r in self.conn.execute(
            "SELECT a.*, u.username FROM sweeps_amoe a LEFT JOIN users u ON u.player_id=a.player_id WHERE a.status=? "
            "AND (?='' OR a.code LIKE ? OR u.username LIKE ?) ORDER BY a.created_at, a.rowid LIMIT 200 OFFSET ?",
            (status, q, f"%{q}%", f"%{q}%", max(0, offset))).fetchall()]

    # ---- redemptions ----------------------------------------------------------------------------------------------------------------
    def redeem(self, player_id: str, amount: int, country: str, key: str) -> dict:
        # Every check (play-through, balance, daily/weekly limits) and the write run inside ONE database transaction, so two
        # requests or processes cannot both pass the limit check before either is recorded (audit FM2-002).
        # One request can become several payments: back to the card(s) it was bought with first, the rest to the payout account.
        with self.wallet.atomic():
            rids, pay_now = self._redeem_request(player_id, amount, country, key)
        for rid in rids if pay_now else ():
            self._pay(rid, "auto")
        rows = [self.get_redemption(rid) for rid in rids]
        return {**rows[0], "parts": len(rows), "total": sum(r["amount"] for r in rows)}

    def assert_can_redeem(self, p: dict, country: str) -> None:
        """Playing and collecting a prize are different things: a player who excluded themselves, or whose state was closed, may still
        collect unless the setting 'wind_down' says otherwise. Identity, suspension, location and AML holds always apply (audit FM3-004)."""
        self.players.assert_open()
        if p["kyc_status"] != "verified":
            raise ComplianceError("kyc_not_verified")
        if p.get("suspended_reason"):
            raise ComplianceError("account_suspended", "your account is suspended; contact support")
        self.players.check_geo(p, country)
        rule = self.settings()["wind_down"]
        if self.players.is_excluded(p) and not rule["excluded_can_redeem"]:
            raise ComplianceError("self_excluded")
        if not rule["blocked_state_can_redeem"]:
            self._gate(p)

    def _winding_down(self, p: dict) -> bool:
        try:
            self._gate(p)
        except ComplianceError:
            return True
        return self.players.is_excluded(p)

    def _redeem_request(self, player_id: str, amount: int, country: str, key: str) -> tuple[list[str], bool]:
        k = f"{player_id}:{key}"
        prior = self.conn.execute("SELECT * FROM sweeps_redemptions WHERE idempotency_key=?", (k,)).fetchone()
        if prior:
            parts = self.conn.execute("SELECT redemption_id, amount FROM sweeps_redemptions WHERE redemption_id=? OR group_id=? ORDER BY rowid",
                                      (prior["redemption_id"], prior["redemption_id"])).fetchall()
            if sum(r["amount"] for r in parts) != amount:
                raise IdempotencyConflict(f"idempotency key {key!r} was already used for another amount")
            return [r["redemption_id"] for r in parts], False
        if isinstance(amount, bool) or not isinstance(amount, int) or amount <= 0:
            raise ComplianceError("invalid_amount")
        p = self.players.get(player_id)
        self.assert_can_redeem(p, country)
        cfg = self.settings()
        rc = cfg["redemption"]
        if amount < rc["min_sc"] and not self._winding_down(p) and not self.is_closed(player_id):            # who leaves can collect the last coins too
            raise ComplianceError("below_minimum", f"the minimum is {rc['min_sc'] / 100:,.2f} SC")
        waiting = self.conn.execute("SELECT COUNT(DISTINCT COALESCE(group_id, redemption_id)) FROM sweeps_redemptions WHERE player_id=? "
                                    "AND status IN ('pending_review','held','approved','paying')", (player_id,)).fetchone()[0]
        if waiting >= rc["max_open"]:
            raise ComplianceError("too_many_open", f"{waiting} of your prize requests are still being checked; wait until one is finished")
        ov = self.overview(player_id)
        if not ov["playthrough"]["met"] and not (cfg["wind_down"]["waive_playthrough"] and self._winding_down(p)):
            raise ComplianceError("playthrough_not_met",
                                  f"play {ov['playthrough']['remaining'] / 100:,.2f} more SC before redeeming")
        debt = self.disputes.debt(player_id) if self.disputes else 0
        bal = max(0, ov["balances"]["sc_redeemable"] - debt)
        if amount > bal:
            raise ComplianceError("insufficient_redeemable", f"you can redeem up to {bal / 100:,.2f} SC (bonus SC cannot be redeemed"
                                  + (f"; {debt / 100:,.2f} SC are kept back for a disputed payment)" if debt else ")"))
        lim = ov["limits"]
        if lim["used_daily"] + amount > lim["daily"]:
            raise ComplianceError("daily_limit", f"daily redemption limit is ${lim['daily'] / 100:,.2f}")
        if lim["used_weekly"] + amount > lim["weekly"]:
            raise ComplianceError("weekly_limit", f"weekly redemption limit is ${lim['weekly'] / 100:,.2f}")
        parts = self.payouts.split(player_id, amount)
        hold_until = self.payouts.hold_until(player_id)
        self.rules.before_redemption(player_id, amount)
        hold = "open_aml_case" if self.players.open_cases(player_id) else None
        status = "held" if hold else ("pending_review" if rc["manual_review"] or hold_until else "approved")
        rids: list[str] = []
        self.coins.open_accounts(player_id)
        for i, part in enumerate(parts):
            rid, amount = str(uuid.uuid4()), part["amount"]
            self.wallet.post(idempotency_key=f"redeem-req:{rid}", txn_type="redemption_request", currency="SC", ref_id=rid,
                             player_id=player_id, jurisdiction=p["jurisdiction"],
                             legs=[(acct(player_id, "SC"), -amount), (acct(player_id, "SC", "pending"), amount)],
                             no_overdraft=(acct(player_id, "SC"),))
            self.conn.execute(
                "INSERT INTO sweeps_redemptions (redemption_id, player_id, amount, status, hold_reason, created_at, idempotency_key, group_id, "
                "hold_until, fee_pct, usd_amount, dest_kind, dest_ref, dest_label) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (rid, player_id, amount, status, hold, self.clock.now().isoformat(), k if i == 0 else f"{k}#{i + 1}", rids[0] if rids else rid,
                 hold_until, rc["fee_pct"], amount - amount * rc["fee_pct"] // 100,        # 1 SC = $1; the fee is the one shown now (FM3-021)
                 part["kind"], part["ref"], part["label"]))
            rids.append(rid)
            self.wallet.emit("sweeps.redemption", {"redemption_id": rid, "player_id": player_id, "amount": amount, "status": status})
        return rids, status == "approved"

    def payout_amount(self, r: dict) -> tuple[int, int]:
        """(cents to pay, fee percent) as fixed at the request; requests from earlier versions use today's fee."""
        if r["usd_amount"] is not None:
            return r["usd_amount"], r["fee_pct"]
        pct = self.settings()["redemption"]["fee_pct"]
        return r["amount"] - r["amount"] * pct // 100, pct

    def get_redemption(self, rid: str) -> dict:
        r = self.conn.execute("SELECT * FROM sweeps_redemptions WHERE redemption_id=?", (rid,)).fetchone()
        if not r:
            raise ComplianceError("not_found", "no such redemption")
        return dict(r)

    def review_redemption(self, staff: str, rid: str, approve: bool, aml_override: bool = False) -> dict:
        r = self.get_redemption(rid)
        if r["status"] not in ("pending_review", "held"):
            raise ComplianceError("not_pending", f"redemption is {r['status']}")
        p = self.players.get(r["player_id"])
        if approve and p.get("suspended_reason"):
            raise ComplianceError("account_suspended", "the player is suspended; reinstate them before approving, or reject")   # FM-040
        if approve:
            self.players.assert_open()
            self.payouts.assert_hold_over(self.payouts.later(r["hold_until"], self.payouts.hold_until(r["player_id"])))
            self.payouts.fill_destination("sweeps_redemptions", "redemption_id", r)
        if approve and self.players.open_cases(r["player_id"]) and not aml_override:
            # a case opened AFTER the request (status pending_review) is re-checked at decision time, like cash withdrawals (FM2-012)
            raise ComplianceError("aml_case_open", "an open AML case exists for this player; an admin must release it")
        if approve:
            # Releasing a held redemption does NOT close the player's AML cases (audit FM-007); they stay open and keep
            # holding later redemptions until an admin resolves each one explicitly.
            # Compare-and-set (audit FM2-002): exactly one caller can claim a pending/held redemption, even across processes.
            self._claim_redemption(rid, ("pending_review", "held"), "approved", staff)
            self._pay(rid, staff)
        else:
            with self.wallet.atomic():
                self._claim_redemption(rid, ("pending_review", "held"), "rejected", staff)
                self.wallet.post(idempotency_key=f"redeem-rev:{rid}", txn_type="redemption_reversal", currency="SC", ref_id=rid,
                                 player_id=r["player_id"], jurisdiction=p["jurisdiction"],
                                 legs=[(acct(r["player_id"], "SC", "pending"), -r["amount"]), (acct(r["player_id"], "SC"), r["amount"])])
                self.wallet.emit("sweeps.redemption", {"redemption_id": rid, "player_id": r["player_id"], "amount": r["amount"], "status": "rejected"})
        return self.get_redemption(rid)

    def _claim_redemption(self, rid: str, from_statuses: tuple, to: str, who: str | None = None) -> None:
        """Atomic compare-and-set of a redemption's status; raises not_pending if someone else already moved it."""
        q = ",".join("?" * len(from_statuses))
        cur = self.conn.execute(
            f"UPDATE sweeps_redemptions SET status=?, decided_at=COALESCE(decided_at,?), decided_by=COALESCE(decided_by,?) "
            f"WHERE redemption_id=? AND status IN ({q})", (to, self.clock.now().isoformat(), who, rid, *from_statuses))
        if cur.rowcount != 1:
            raise ComplianceError("not_pending", f"redemption is {self.get_redemption(rid)['status']}")

    def _pay(self, rid: str, who: str) -> None:
        r = self.get_redemption(rid)
        if r["status"] != "approved":
            raise ComplianceError("not_pending", f"redemption is {r['status']}")
        self.players.assert_open()
        p = self.players.get(r["player_id"])
        usd, _ = self.payout_amount(r)
        # 'paying' is committed before the PSP is called, exactly like cash withdrawals: a crash never re-pays.
        self._claim_redemption(rid, ("approved",), "paying")          # compare-and-set: a second caller loses before any PSP call
        self.conn.execute("UPDATE sweeps_redemptions SET paying_at=? WHERE redemption_id=?", (self.clock.now().isoformat(), rid))
        dest = self.payouts.destination(r["dest_kind"], r["dest_ref"])
        try:
            ref = self.psp.payout(usd, "USD", rid, **({"destination": dest} if dest else {}))
        except Exception as e:
            # Outcome unknown: stay 'paying' (coins remain in sc_pending) for resolve_stuck(); never re-pay blindly (FM-009).
            raise ComplianceError("payout_unconfirmed", "the payout could not be confirmed; it is queued for review") from e
        self._finish_pay(r, p, usd, rid, ref, who)

    def _finish_pay(self, r, p, usd, rid, ref, who):
        with self.wallet.atomic():
            self.wallet.post(idempotency_key=f"redeem-pay:{rid}", txn_type="redemption_paid", currency="SC", ref_id=rid,
                             player_id=r["player_id"], jurisdiction=p["jurisdiction"],
                             legs=[(acct(r["player_id"], "SC", "pending"), -r["amount"]), ("house:sc_redeemed:SC", r["amount"])])
            self.wallet.post(idempotency_key=f"redeem-usd:{rid}", txn_type="prize_payout", currency="USD", ref_id=rid,
                             player_id=r["player_id"], jurisdiction=p["jurisdiction"],
                             legs=[("house:psp_clearing:USD", usd), ("house:prize_payouts:USD", -usd)])
            self._claim_redemption(rid, ("paying",), "paid", who)
            self.conn.execute("UPDATE sweeps_redemptions SET psp_reference=? WHERE redemption_id=?", (ref, rid))
            self.wallet.emit("payment.withdrawal", {"payment_id": rid, "player_id": r["player_id"], "jurisdiction": p["jurisdiction"],
                                                    "direction": "withdrawal", "amount": usd, "currency": "USD",
                                                    "status": "paid", "psp_reference": ref})
            self.wallet.emit("sweeps.redemption", {"redemption_id": rid, "player_id": r["player_id"], "amount": r["amount"], "status": "paid"})

    def stuck_redemptions(self, older_than_minutes: int = 10) -> list[dict]:
        cutoff = (self.clock.now() - timedelta(minutes=older_than_minutes)).isoformat()
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM sweeps_redemptions WHERE status IN ('paying','approved') AND COALESCE(paying_at, decided_at, created_at) <= ? ORDER BY created_at", (cutoff,)).fetchall()]

    def resolve_stuck(self, rid: str, who: str) -> dict:
        """Ask the PSP what happened to a redemption stuck in 'paying': paid -> book it; no payout -> return the coins to the
        player with a compensating entry. Same idempotency keys as the normal path (audit FM-009)."""
        r = self.get_redemption(rid)
        if r["status"] == "approved":          # stopped between approval and payment: the PSP was never called, so review it again (FM3-019)
            self.payments.assert_old_enough(r["decided_at"] or r["created_at"])
            with self.wallet.atomic():
                self._claim_redemption(rid, ("approved",), "held" if r["hold_reason"] else "pending_review")
                self.conn.execute("UPDATE sweeps_redemptions SET decided_by=NULL, decided_at=NULL WHERE redemption_id=?", (rid,))
            return self.get_redemption(rid)
        if r["status"] != "paying":
            raise ComplianceError("not_stuck", f"redemption is {r['status']}")
        usd, _ = self.payout_amount(r)
        p = self.players.get(r["player_id"])
        rec = self.payments.settle_with_provider(rid, "withdrawal", usd, "USD", r["paying_at"] or r["created_at"])
        if rec:
            self._finish_pay(r, p, usd, rid, rec["psp_reference"], who)
        else:
            with self.wallet.atomic():
                self.wallet.post(idempotency_key=f"redeem-rev:{rid}", txn_type="redemption_reversal", currency="SC", ref_id=rid,
                                 player_id=r["player_id"], jurisdiction=p["jurisdiction"],
                                 legs=[(acct(r["player_id"], "SC", "pending"), -r["amount"]), (acct(r["player_id"], "SC"), r["amount"])])
                self._claim_redemption(rid, ("paying",), "failed", who)
                self.wallet.emit("sweeps.redemption", {"redemption_id": rid, "player_id": r["player_id"], "amount": r["amount"], "status": "failed"})
        return self.get_redemption(rid)

    def redemptions_for(self, player_id: str, limit: int = 20) -> list[dict]:
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM sweeps_redemptions WHERE player_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?", (player_id, limit)).fetchall()]

    def redemption_queue(self, status: str, offset: int = 0) -> list[dict]:
        """200 at a time, oldest first."""
        sts = ("pending_review", "held") if status == "open" else (status,)
        q = ",".join("?" * len(sts))
        return [dict(r) for r in self.conn.execute(
            f"SELECT s.*, u.username, (SELECT COALESCE(SUM(price-refunded),0) FROM sweeps_purchases b WHERE b.player_id=s.player_id AND b.status='completed') "
            f"AS purchases_total, (SELECT MAX(created_at) FROM sweeps_purchases b WHERE b.player_id=s.player_id AND b.status='completed') AS last_purchase_at "
            f"FROM sweeps_redemptions s LEFT JOIN users u ON u.player_id=s.player_id "
            f"WHERE s.status IN ({q}) ORDER BY s.created_at, s.rowid LIMIT 200 OFFSET ?", (*sts, max(0, offset))).fetchall()]

    # ---- numbers for the back office --------------------------------------------------------------------------------------------------
    def summary(self) -> dict:
        one = lambda sql, *a: self.conn.execute(sql, a).fetchone()[0] or 0
        return {
            "purchases_usd": one("SELECT SUM(price-refunded) FROM sweeps_purchases WHERE status NOT IN ('pending','failed')"),
            "purchases_n": one("SELECT COUNT(*) FROM sweeps_purchases WHERE status NOT IN ('pending','failed') AND refunded<price"),
            "redeemed_usd": one("SELECT SUM(COALESCE(usd_amount, amount)) FROM sweeps_redemptions WHERE status='paid'"),
            "redemptions_open": one("SELECT COUNT(*) FROM sweeps_redemptions WHERE status IN ('pending_review','held')"),
            "redemptions_open_usd": one("SELECT SUM(amount) FROM sweeps_redemptions WHERE status IN ('pending_review','held')"),
            "amoe_waiting": one("SELECT COUNT(*) FROM sweeps_amoe WHERE status='issued'"),
            # what players could still redeem: redeemable SC plus SC already requested (bonus-locked SC is not a liability)
            "sc_liability": one("SELECT SUM(b.balance) FROM account_balances b JOIN accounts a USING (account_id) WHERE a.kind IN ('sc','sc_pending')"),
            "sc_locked_outstanding": one("SELECT SUM(b.balance) FROM account_balances b JOIN accounts a USING (account_id) WHERE a.kind='sc_locked'"),
            "gc_outstanding": one("SELECT SUM(b.balance) FROM account_balances b JOIN accounts a USING (account_id) WHERE a.kind='gc'"),
            "players_by_state": [dict(r) for r in self.conn.execute(
                "SELECT us_state, COUNT(*) n FROM sweeps_players GROUP BY 1 ORDER BY n DESC").fetchall()],
        }
