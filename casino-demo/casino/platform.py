"""Wires the services together. One object = one running casino."""
from __future__ import annotations

import os
from datetime import timedelta
from dataclasses import dataclass, field
from pathlib import Path

from .auth import AuthService
from .coins import CoinBook
from .compliance import ComplianceError, PlayerService
from .games import GameService
from .infra import Clock, EventBus, connect, load_jurisdictions
from .monitor import HealthMonitor, Metrics
from .payments import MockPSP, PaymentService
from .security import RateLimiter
from .sweeps import DEFAULTS as SWEEPS_DEFAULTS, SweepsService
from .table_games import SHOOTERS
from .staff import StaffService
from .wallet import LedgerError, Wallet

ROOT = Path(__file__).resolve().parent.parent


@dataclass
class Config:
    """Runtime settings, read from environment variables (see README, "Running for real players")."""
    env: str = "dev"                          # "prod" turns on the start-up safety checks
    two_person: bool = True                   # RTP changes and large credits need a second admin to approve
    credit_approval_threshold: int = 100_000  # minor units: credits above this need approval (1,000.00)
    geo_header: str | None = None             # header set by YOUR trusted proxy/CDN with the visitor's country
    trust_proxy: bool = False                 # use X-Forwarded-For for the client address (only behind a proxy)
    plays_per_minute: int = 600               # rounds / round actions per player per minute (bot brake; the shooter UI fires at most ~316/min)
    money_ops_per_minute: int = 20            # deposits, withdrawals, purchases, redemptions per player per minute
    trusted_proxy_hops: int = 1               # proxies in front of the app; the client address is that many entries from the RIGHT
    allow_mock_psp: bool = False
    allow_mock_kyc: bool = False
    allow_no_geo: bool = False
    signups_per_hour: int = 20                # per address
    sweeps_only: bool = False                 # sweepstakes (GC/SC) accounts only; the old cash deposit/withdraw model is off
    require_staff_mfa: bool = False           # staff must sign in with an authenticator code (from_env: on in prod; audit FM2-020)
    single_writer: bool = False               # refuse to start if another process already runs on this data folder (set by from_env)

    @classmethod
    def from_env(cls) -> "Config":
        e = os.environ.get
        flag = lambda k, d: e(k, d).strip().lower() in ("1", "true", "yes", "on")
        # Fail closed: with CASINO_ENV unset the app behaves as production (start-up checks on, docs hidden). Local demos must
        # say CASINO_ENV=dev explicitly (run.bat and `make api` do). Audit FM-034.
        env = e("CASINO_ENV", "prod").strip().lower()
        if env not in ("dev", "prod"):          # an unknown value used to switch every production safeguard off (audit TS2-009)
            raise SystemExit(f"CASINO_ENV must be 'dev' or 'prod', not {e('CASINO_ENV')!r}")
        return cls(env=env, two_person=flag("CASINO_TWO_PERSON", "1"),
                   single_writer=not flag("CASINO_ALLOW_MULTI_WRITER", "0"),
                   require_staff_mfa=flag("CASINO_REQUIRE_STAFF_MFA", "1" if env == "prod" else "0"),
                   credit_approval_threshold=int(e("CASINO_CREDIT_APPROVAL_THRESHOLD", "100000")),
                   geo_header=e("CASINO_GEO_HEADER") or None, trust_proxy=flag("CASINO_TRUST_PROXY", "0"),
                   trusted_proxy_hops=int(e("CASINO_TRUSTED_PROXY_HOPS", "1")),
                   plays_per_minute=int(e("CASINO_PLAYS_PER_MINUTE", "600")),
                   money_ops_per_minute=int(e("CASINO_MONEY_OPS_PER_MINUTE", "20")),
                   allow_mock_psp=flag("CASINO_ALLOW_MOCK_PSP", "0"), allow_mock_kyc=flag("CASINO_ALLOW_MOCK_KYC", "0"), allow_no_geo=flag("CASINO_ALLOW_NO_GEO", "0"),
                   signups_per_hour=int(e("CASINO_SIGNUPS_PER_HOUR", "20")),
                   sweeps_only=flag("CASINO_SWEEPS_ONLY", "1" if env == "prod" else "0"))

    def startup_problems(self, staff_count: int, staff_without_mfa: int = 0) -> list[str]:
        """Things that must be true before real players are let in. Empty list = good to go."""
        if self.env != "prod":
            return []
        bad = []
        if not self.allow_mock_psp:
            bad.append("The payment provider is a MOCK (cards are never charged, payouts go nowhere). "
                       "Plug in the real PSP, or set CASINO_ALLOW_MOCK_PSP=1 to confirm this is a no-money trial.")
        if not self.allow_mock_kyc:
            bad.append("KYC / sanctions / age checks are MOCKS (anyone can type any date of birth). "
                       "Plug in the real vendor, or set CASINO_ALLOW_MOCK_KYC=1 to confirm this is a closed trial.")
        if not self.geo_header and not self.allow_no_geo:
            bad.append("No trusted location source: set CASINO_GEO_HEADER to the header your proxy/CDN fills with the "
                       "visitor's country (e.g. CF-IPCountry), or set CASINO_ALLOW_NO_GEO=1 to confirm that location "
                       "is NOT checked (every player counts as being at home).")
        if self.require_staff_mfa and staff_without_mfa:
            bad.append(f"{staff_without_mfa} active staff account(s) have no two-factor sign-in. Enrol each: "
                       "python tools/create_staff.py --enroll-mfa --username NAME (or set CASINO_REQUIRE_STAFF_MFA=0 to accept the risk).")
        if self.geo_header and not self.trust_proxy:
            bad.append("CASINO_GEO_HEADER says a proxy is in front of this server, but CASINO_TRUST_PROXY is off: every visitor would "
                       "share the proxy's address, and five wrong passwords by one would lock out all. Set CASINO_TRUST_PROXY=1.")
        if staff_count == 0:
            bad.append("No staff account exists. Create one: python tools/create_staff.py --username NAME --role admin")
        return bad


class Platform:
    def __init__(self, data_dir: Path, clock: Clock | None = None, duplicate_every: int = 0,
                 server_seed: str | None = None, jurisdictions_path: Path | None = None,
                 config: Config | None = None):
        self.config = config or Config()
        self.data_dir = Path(data_dir)
        self.lake = self.data_dir / "lake"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.clock = clock or Clock()
        self.jurisdictions = load_jurisdictions(jurisdictions_path or ROOT / "config" / "jurisdictions.json")
        self._writer_lock = self._acquire_writer_lock() if self.config.single_writer else None
        try:
            self._build(duplicate_every, server_seed)
        except (LedgerError, ComplianceError) as exc:       # signed records missing, or the wrong key: stop, never "repair" (FM3-002)
            self.conn.close()
            if self._writer_lock:
                self._writer_lock.close()
            raise SystemExit(f"Refusing to start on {self.data_dir}: {exc}")

    def _build(self, duplicate_every: int, server_seed: str | None) -> None:
        self.conn = connect(self.data_dir / "casino.db")
        adopt = os.environ.get("CASINO_ADOPT_LEGACY", "").strip() == "1"
        if adopt:
            print("WARNING: CASINO_ADOPT_LEGACY=1: unsigned history is accepted as genuine. Use this for one start only.", flush=True)
        self.bus = EventBus(self.lake, self.clock, duplicate_every=duplicate_every)
        self.wallet = Wallet(self.conn, self.bus, self.clock, ledger_key=self._ledger_key(), adopt_legacy=adopt)
        self.players = PlayerService(self.conn, self.bus, self.clock, self.jurisdictions, emit=self.wallet.emit)
        self.psp = MockPSP(self.conn, self.clock)
        self.payments = PaymentService(self.conn, self.bus, self.clock, self.wallet, self.players, self.psp,
                                       self.jurisdictions)
        self.games = GameService(self.bus, self.clock, self.wallet, self.players, self.jurisdictions,
                                 server_seed=server_seed, seed_key=self.wallet._key)
        self.coins = self.games.coins
        self.sweeps = SweepsService(self.conn, self.bus, self.clock, self.wallet, self.players, self.psp, self.coins,
                                    self.jurisdictions)
        self.auth = AuthService(self.conn, self.clock)
        self.staff = StaffService(self.conn, self.clock, key=self.wallet._key, adopt_legacy=adopt)
        self.staff.require_mfa = self.config.require_staff_mfa
        self.conn.execute("CREATE TABLE IF NOT EXISTS staff_credits (id INTEGER PRIMARY KEY AUTOINCREMENT, staff TEXT NOT NULL, "
                          "approved_by TEXT, player_id TEXT NOT NULL, norm_amount INTEGER NOT NULL, created_at TEXT NOT NULL)")
        if "kind" not in {r[1] for r in self.conn.execute("PRAGMA table_info(staff_credits)").fetchall()}:
            self.conn.execute("ALTER TABLE staff_credits ADD COLUMN kind TEXT NOT NULL DEFAULT 'credit'")
        self.metrics = Metrics()
        self.monitor = HealthMonitor(self.data_dir / "casino.db", self.data_dir, self.metrics, ledger_key=self.wallet._key)
        self.login_limiter = RateLimiter(5, 15 * 60)            # wrong passwords per username / per address
        self.login_user_limiter = RateLimiter(100, 15 * 60)       # distributed guessing against one username (FM-031)
        self.ip_limiter = RateLimiter(30, 15 * 60)
        self.staff_limiter = RateLimiter(5, 15 * 60)
        self.attempt_limiter = RateLimiter(20, 15 * 60)            # ALL sign-in attempts, correct ones too: each costs CPU (FM3-006)
        self.signup_limiter = RateLimiter(self.config.signups_per_hour, 3600, "too_many_signups")
        self.play_limiter = RateLimiter(self.config.plays_per_minute, 60, "too_many_requests")       # per player (FM-058)
        self.money_limiter = RateLimiter(self.config.money_ops_per_minute, 60, "too_many_requests")
        self.log_limiter = RateLimiter(20, 60, "too_many_requests")

    def start_session(self) -> None:
        """Runs once when the server starts (not for the command-line tools): new seed, and the clean-up after a restore."""
        restored = self.conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='backup_info'").fetchone()
        with self.wallet.atomic():
            made = self.conn.execute("SELECT created_at FROM backup_info").fetchone() if restored else None
            n = self.games.start_session(new_seed=self.config.single_writer, restored=bool(restored))
            if restored:
                self.conn.execute("DELETE FROM sessions")          # signed-out or stolen sessions must not come back to life
                self.conn.execute("DELETE FROM staff_sessions")
                self.conn.execute("DROP TABLE backup_info")
                self.staff.audit("system", "database_restored", {"backup_made": made[0] if made else None, "open_rounds_refunded": n})
        if restored:
            print(f"This database was restored from a backup: new server seed, everyone signed out, {n} open round(s) refunded.", flush=True)

    def _acquire_writer_lock(self):
        """SQLite plus the in-process request lock only serialise ONE process. A second process on the same data folder would
        defeat every check-then-write sequence, so refuse to start (audit FM2-002). Held for the life of the process.
        Uses fcntl on Linux/macOS and msvcrt on Windows; the operating system releases it if the process dies."""
        fh = open(self.data_dir / "writer.lock", "a+")
        try:
            try:
                import fcntl
                fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except ImportError:                              # Windows
                import msvcrt
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            fh.close()
            raise SystemExit(f"Another process is already running on {self.data_dir}. Run exactly one API process per data "
                             "folder until a multi-writer database replaces SQLite (set CASINO_ALLOW_MULTI_WRITER=1 to override).")
        return fh

    def _ledger_key(self) -> bytes:
        """Secret keying the ledger hash chain. CASINO_LEDGER_KEY wins; otherwise a random key is created once in
        <data_dir>/ledger.key (mode 0600). Keep it OUTSIDE the database backups' reach; losing it makes new-format
        chains unverifiable (audit FM-017)."""
        import secrets as _s
        env = os.environ.get("CASINO_LEDGER_KEY", "").strip()        # a stray space or newline would be another key (FM3-047)
        if env:
            return env.encode()
        path = self.data_dir / "ledger.key"
        if not path.exists():
            # A missing key must never be silently replaced when the database already holds keyed data: new keys would make
            # every existing chain fail verification and change the server seed (audit FM2-006).
            try:
                keyed = self.conn.execute("SELECT 1 FROM postings WHERE hv=1 LIMIT 1").fetchone() or \
                    self.conn.execute("SELECT 1 FROM server_seeds WHERE seed LIKE 'enc1:%' LIMIT 1").fetchone()
            except Exception:
                keyed = None                      # tables do not exist yet: a brand-new data folder
            if keyed:
                raise SystemExit(f"{path} is missing but this database holds data signed with it. Restore the key file (or set "
                                 "CASINO_LEDGER_KEY); refusing to create a new key.")
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as fh:
                fh.write(_s.token_hex(32))
        return path.read_text().strip().encode()

    def register(self, name: str, dob: str, country: str, jurisdiction: str, state: str | None = None,
                 ref: str | None = None) -> dict:
        sweeps = self.jurisdictions.get(jurisdiction, {}).get("model") == "sweepstakes"
        if self.config.sweeps_only and not sweeps:
            raise ComplianceError("unknown_jurisdiction", "this casino is sweepstakes only")
        st = self.sweeps.check_state(state) if sweeps else None      # refuse a blocked state before anything is created
        if sweeps:                                                   # refuse under-age sign-ups before anything (or any bonus) is created
            from datetime import date as _d
            from .compliance import _age_on
            try:
                born = _d.fromisoformat(dob)
            except (TypeError, ValueError):
                raise ComplianceError("invalid_params", "date of birth must be YYYY-MM-DD")
            today = self.clock.now().date()
            if born > today or _age_on(born, today) < max(self.sweeps.settings()["age_min"], self.jurisdictions[jurisdiction]["min_age"]):
                raise ComplianceError("underage", "you must be at least 18 to play")
        with self.wallet.atomic():           # player, accounts, enrolment and their events succeed or fail together (FM-046)
            p = self.players.register(name, dob, country, jurisdiction)
            self.wallet.open_player_accounts(p["player_id"], p["currency"])
            if sweeps:
                self.sweeps.enroll(p, st, ref)
        return p

    # ---- back office ----------------------------------------------------------------------
    MAX_ADMIN_CREDIT = 1_000_000_00   # 1,000,000.00 per adjustment

    def admin_credit(self, player_id: str, amount: int, reason: str, operator: str = "backoffice",
                     idempotency_key: str | None = None, coin: str | None = None, approved_by: str | None = None) -> dict:
        """Add money to a player by hand. Not a deposit: it skips the PSP and the deposit limit, and is booked
        as an `admin_adjustment` from a house account so it shows in the ledger and audit. It carries the same
        wagering requirement as a deposit before it can be withdrawn."""
        import uuid
        if amount <= 0 or amount > self.MAX_ADMIN_CREDIT:
            raise ComplianceError("invalid_amount", "amount must be between 0.01 and 1,000,000.00")
        if len((reason or "").strip()) < 3:
            raise ComplianceError("reason_required", "give a reason for the adjustment")
        p = self.players.get(player_id)
        cur = p["currency"]
        key = idempotency_key or f"adj:{uuid.uuid4()}"
        if self.jurisdictions[p["jurisdiction"]].get("model") == "sweepstakes":
            coin = coin or "GC"
            if coin not in ("GC", "SC"):
                raise ComplianceError("invalid_params", "credit Gold Coins (GC) or Sweeps Coins (SC)")
            with self.wallet.atomic():
                self.coins.open_accounts(player_id)
                txn = self.coins.issue(player_id, coin, amount, key=key, txn_type="staff_credit", ref_id=key,
                                       jurisdiction=p["jurisdiction"])      # staff SC carry the same 1x play-through
                if not txn.get("replayed"):
                    self.wallet.emit("backoffice.adjustment", {"txn_id": txn["txn_id"], "player_id": player_id, "amount": amount,
                                                               "currency": coin, "reason": reason.strip()[:200], "operator": operator})
                    self.staff.audit(operator, "credit", {"player_id": player_id, "amount": amount, "coin": coin,
                                                          "reason": reason.strip()[:200], "txn_id": txn["txn_id"]})
                    self._log_staff_credit(operator, approved_by, player_id, amount // 100 if coin == "GC" else amount)
            return {"txn_id": txn["txn_id"], "player_id": player_id, "amount": amount, "currency": coin, "coin": coin,
                    "balance": self.coins.balance(player_id, coin)}
        with self.wallet.atomic():
            self.wallet.open_player_accounts(player_id, cur)   # also opens the adjustments account on older databases
            txn = self.wallet.post(
                idempotency_key=key, txn_type="admin_adjustment", currency=cur, ref_id=key,
                player_id=player_id, jurisdiction=p["jurisdiction"],
                legs=[(f"house:admin_adjustments:{cur}", -amount), (f"player:{player_id}:cash", amount)],
            )
            if not txn.get("replayed"):
                self.wallet.emit("backoffice.adjustment", {"txn_id": txn["txn_id"], "player_id": player_id, "amount": amount,
                                                           "currency": cur, "reason": reason.strip()[:200], "operator": operator})
                self.staff.audit(operator, "credit", {"player_id": player_id, "amount": amount, "reason": reason.strip()[:200],
                                                      "txn_id": txn["txn_id"]})
                self._log_staff_credit(operator, approved_by, player_id, amount)
        return {"txn_id": txn["txn_id"], "player_id": player_id, "amount": amount, "currency": cur,
                "balance": self.wallet.player_balance(player_id)}

    def resolve_player(self, ref: str) -> str:
        ref = ref.strip()
        row = self.conn.execute("SELECT player_id FROM users WHERE username=?", (ref.lower(),)).fetchone()
        pid = row["player_id"] if row else ref
        self.players.get(pid)                       # raises player_not_found
        return pid

    # ---- segregation of duties for staff credits (audit FM-006) -----------------------------------
    CREDIT_WINDOW_HOURS = 24

    def _log_staff_credit(self, staff: str, approved_by: str | None, player_id: str, norm_amount: int, kind: str = "credit") -> None:
        self.conn.execute("INSERT INTO staff_credits (staff, approved_by, player_id, norm_amount, created_at, kind) VALUES (?,?,?,?,?,?)",
                          (staff, approved_by, player_id, norm_amount, self.clock.now().isoformat(), kind))

    def _unapproved_credit_total(self, *, staff: str | None = None, player_id: str | None = None) -> int:
        """Credits in the last 24h that no second person approved, in money-equivalent minor units (GC / 100)."""
        since = (self.clock.now() - timedelta(hours=self.CREDIT_WINDOW_HOURS)).isoformat()
        # free-entry (AMOE) approvals are logged for segregation of duties but are routine, so they do not use up the credit cap
        sql, args = "SELECT COALESCE(SUM(norm_amount),0) FROM staff_credits WHERE approved_by IS NULL AND kind='credit' AND created_at >= ?", [since]
        if staff:
            sql += " AND staff=?"; args.append(staff)
        if player_id:
            sql += " AND player_id=?"; args.append(player_id)
        return int(self.conn.execute(sql, args).fetchone()[0])

    def _assert_not_funder(self, staff: str, player_id: str) -> None:
        """Whoever put staff money into a player's account (or approved it) must not also release that player's payout."""
        if not self.config.two_person:
            return
        hit = self.conn.execute("SELECT 1 FROM staff_credits WHERE player_id=? AND (staff=? OR approved_by=?) LIMIT 1",
                                (player_id, staff, staff)).fetchone()
        if hit:
            raise ComplianceError("segregation_of_duties", "you credited this player (or approved a credit); another person must release the payout")

    def bo_credit(self, staff: str, player_ref: str, amount: int, reason: str, key: str | None, coin: str | None = None) -> dict:
        pid = self.resolve_player(player_ref)
        if isinstance(amount, bool) or not isinstance(amount, int) or amount <= 0 or amount > self.MAX_ADMIN_CREDIT:
            raise ComplianceError("invalid_amount", "amount must be between 0.01 and 1,000,000.00")   # refuse before it reaches an approver
        if len((reason or "").strip()) < 3:
            raise ComplianceError("reason_required", "give a reason for the adjustment")
        # Gold Coins have no cash value, so their approval threshold is 100x higher than for money and Sweeps Coins
        limit = self.config.credit_approval_threshold * (100 if (coin or "GC") == "GC" and self.jurisdictions[self.players.get(pid)["jurisdiction"]].get("model") == "sweepstakes" else 1)
        norm = amount // 100 if limit != self.config.credit_approval_threshold else amount     # GC on sweepstakes: money-equivalent
        if key:
            key = f"staffcredit:{key}"       # staff-chosen keys live in their own namespace, never colliding with system ledger keys
        if self.players.get(pid).get("suspended_reason"):
            raise ComplianceError("account_suspended", "the player is suspended; reinstate them before crediting")
        cumulative = self.config.two_person and (
            self._unapproved_credit_total(staff=staff) + norm > self.config.credit_approval_threshold
            or self._unapproved_credit_total(player_id=pid) + norm > self.config.credit_approval_threshold)
        if self.config.two_person and (amount > limit or cumulative):
            summary = f"credit {amount / 100:,.2f} {coin or ''} to {player_ref} — {reason.strip()[:80]}".replace("  ", " ")
            return self.staff.request_approval("credit", {"player_id": pid, "amount": amount, "reason": reason,
                                                          "key": key, "coin": coin}, summary, staff)
        return self.admin_credit(pid, amount, reason, operator=staff, idempotency_key=key, coin=coin)

    # ---- stuck payments (audit FM-009) ---------------------------------------------------
    def bo_stuck_payments(self, older_than_minutes: int = 10) -> dict:
        return {"payments": self.payments.stuck(older_than_minutes), "redemptions": self.sweeps.stuck_redemptions(older_than_minutes),
                "purchases": self.sweeps.stuck_purchases(older_than_minutes)}

    def _resolve_stuck(self, staff: str, kind: str, ref_id: str) -> dict:
        if kind == "payment":
            r = self.payments.resolve_stuck(ref_id)
        elif kind == "purchase":
            r = self.sweeps.resolve_stuck_purchase(ref_id)
        else:
            r = self.sweeps.resolve_stuck(ref_id, staff)
        self.staff.audit(staff, "stuck_payment_resolved", {"kind": kind, "id": ref_id, "status": r["status"],
                                                           "psp_reference": r.get("psp_reference")})
        return r

    def bo_resolve_stuck(self, staff: str, kind: str, ref_id: str) -> dict:
        if kind not in ("payment", "redemption", "purchase"):
            raise ComplianceError("invalid_params", "kind must be 'payment', 'redemption' or 'purchase'")
        if self.config.two_person:       # maker-checker: the outcome is decided by the PSP's answer, but a second admin releases it
            return self.staff.request_approval("stuck_payment", {"kind": kind, "id": ref_id},
                                               f"resolve stuck {kind} {ref_id[:8]} from the PSP's record", staff)
        return self._resolve_stuck(staff, kind, ref_id)

    def bo_set_rtp(self, staff: str, game_id: str, rtp_bp: int) -> dict:
        from .games import ADJUSTABLE, BULK_SLOTS, RTP_MAX_BP, RTP_MIN_BP
        if game_id != BULK_SLOTS and game_id not in ADJUSTABLE:
            raise ComplianceError("invalid_params", "the return cannot be set for this game")
        if isinstance(rtp_bp, bool) or not isinstance(rtp_bp, int) or not RTP_MIN_BP <= rtp_bp <= RTP_MAX_BP:
            raise ComplianceError("invalid_rtp", f"RTP must be between {RTP_MIN_BP / 100:.2f}% and {RTP_MAX_BP / 100:.2f}%")
        if self.config.two_person:
            summary = (f"set ALL slots + scratch card RTP → {rtp_bp / 100:.2f}%" if game_id == BULK_SLOTS else
                       f"set {game_id} RTP {self.games.rtp_bp(game_id) / 100:.2f}% → {rtp_bp / 100:.2f}%")
            return self.staff.request_approval("rtp", {"game_id": game_id, "rtp_bp": rtp_bp}, summary, staff)
        r = self.games.set_rtp(game_id, rtp_bp, staff)
        self.staff.audit(staff, "rtp_changed", r)
        return r

    def bo_decide(self, staff: str, approval_id: str, approve: bool, note: str) -> dict:
        a = self.staff.get_approval(approval_id)
        if a["status"] != "pending":
            raise ComplianceError("not_pending", "this request was already decided")
        if a["requested_by"] == staff:
            raise ComplianceError("same_person", "a second person must approve; you made this request")
        if not approve:
            self.staff.close_approval(approval_id, "rejected", staff, note)
            return {"approval_id": approval_id, "status": "rejected"}
        pl = a["payload"]
        if a["kind"] == "credit":
            result = self.admin_credit(pl["player_id"], pl["amount"], pl["reason"], operator=a["requested_by"],
                                       idempotency_key=pl.get("key") or f"adj-appr:{approval_id}", coin=pl.get("coin"),
                                       approved_by=staff)
        elif a["kind"] == "rtp":
            result = self.games.set_rtp(pl["game_id"], pl["rtp_bp"], a["requested_by"], approved_by=staff)
            self.staff.audit(a["requested_by"], "rtp_changed", {**result, "approved_by": staff})
        elif a["kind"] == "stuck_payment":
            result = self._resolve_stuck(staff, pl["kind"], pl["id"])
        elif a["kind"] == "sweeps_setting":
            old = self.sweeps.settings().get(pl["key"])
            result = self.sweeps.set_setting(pl["key"], pl["value"])
            self.staff.audit(a["requested_by"], "sweeps_setting_changed",
                             {"key": pl["key"], "old": old, "new": result[pl["key"]], "approved_by": staff})
        else:
            raise ComplianceError("invalid_params", "unknown request type")
        self.staff.close_approval(approval_id, "approved", staff, note)
        return {"approval_id": approval_id, "status": "approved", "result": result}

    def bo_review_withdrawal(self, staff: str, payment_id: str, approve: bool, aml_override: bool = False) -> dict:
        w = self.payments._get(payment_id)
        if approve:
            self._assert_not_funder(staff, w["player_id"])
        cases = [c["case_id"] for c in self.players.open_cases(w["player_id"])]
        r = self.payments.review_withdrawal(payment_id, approve, aml_override=aml_override, staff=staff)
        self.staff.audit(staff, "withdrawal_approved" if approve else "withdrawal_rejected",
                         {"payment_id": payment_id, "player_id": r["player_id"], "amount": r["amount"],
                          "aml_cases_open_at_decision": cases, "aml_override": bool(approve and cases and aml_override)})
        return r

    def bo_resolve_aml_case(self, staff: str, case_id: str, outcome: str, note: str) -> dict:
        if len((note or "").strip()) < 3:
            raise ComplianceError("reason_required", "give a note explaining the decision")
        c = self.players.resolve_case(case_id, staff, outcome)
        self.staff.audit(staff, "aml_case_resolved", {"case_id": case_id, "player_id": c["player_id"],
                                                      "outcome": outcome, "note": note.strip()[:300]})
        return c

    def bo_suspend(self, staff: str, player_id: str, suspend: bool, reason: str) -> dict:
        if suspend and len((reason or "").strip()) < 3:
            raise ComplianceError("reason_required", "give a reason")
        p = self.players.set_suspended(player_id, reason.strip()[:200] if suspend else None)
        self.staff.audit(staff, "suspend" if suspend else "reinstate", {"player_id": player_id, "reason": reason})
        return p

    # EVERY sweepstakes setting needs a second admin when two-person approval is on (default-deny: wheel, tasks, streak,
    # amoe and age_min can all create coins or change eligibility; a new setting is covered automatically) - audit FM-005
    TWO_PERSON_SETTINGS = frozenset(SWEEPS_DEFAULTS)

    def bo_set_sweeps_setting(self, staff: str, key: str, value) -> dict:
        self.sweeps._validate(key, value)                       # reject bad values before queuing anything
        if self.config.two_person and key in self.TWO_PERSON_SETTINGS:
            import json as _j
            cur, new = (_j.dumps(v, sort_keys=True, separators=(",", ":")) for v in (self.sweeps.settings().get(key), value))
            clip = lambda t: t if len(t) <= 300 else t[:297] + "..."
            # the approver must see WHAT is being approved, not just which setting (audit FM2-008)
            return self.staff.request_approval("sweeps_setting", {"key": key, "value": value, "current": self.sweeps.settings().get(key)},
                                               f"change sweepstakes setting '{key}': {clip(cur)} -> {clip(new)}", staff)
        old = self.sweeps.settings().get(key)
        r = self.sweeps.set_setting(key, value)
        self.staff.audit(staff, "sweeps_setting_changed", {"key": key, "old": old, "new": r[key]})
        return r

    def bo_review_redemption(self, staff: str, rid: str, approve: bool, aml_override: bool = False) -> dict:
        if approve:
            self._assert_not_funder(staff, self.sweeps.get_redemption(rid)["player_id"])
        r = self.sweeps.review_redemption(staff, rid, approve, aml_override=aml_override)
        self.staff.audit(staff, "redemption_approved" if approve else "redemption_rejected",
                         {"redemption_id": rid, "player_id": r["player_id"], "amount": r["amount"]})
        return r

    def bo_review_amoe(self, staff: str, request_id: str, approve: bool, note: str) -> dict:
        r = self.sweeps.amoe_review(staff, request_id, approve, note)
        if approve:
            # An approved free-entry request mints redeemable SC just like a staff credit, so whoever approved it must not also
            # release that player's payout (audit FM2-011).
            self._log_staff_credit(staff, None, r["player_id"], r["sc"], kind="amoe")
        self.staff.audit(staff, "amoe_approved" if approve else "amoe_rejected", {"request_id": request_id, "player_id": r["player_id"], "sc": r["sc"]})
        return r

    def bo_rotate_seed(self, staff: str) -> dict:
        r = self.games.rotate_seed()
        self.staff.audit(staff, "seed_rotated", {"revealed_seed_id": r["revealed_seed_id"], "new_hash": r["new_seed_hash"]})
        return r

    def player_profile(self, player_id: str) -> dict:
        p = self.players.get(player_id)
        q1 = lambda sql, *a: self.conn.execute(sql, a).fetchone()
        user = q1("SELECT username FROM users WHERE player_id=?", player_id)
        rounds = q1("SELECT COUNT(*) n, COALESCE(SUM(stake),0) stakes, COALESCE(SUM(payout),0) payouts FROM game_rounds WHERE player_id=?", player_id)
        pay = lambda d: int(q1("SELECT COALESCE(SUM(amount),0) FROM payments WHERE player_id=? AND direction=? AND status IN ('completed','paid')", player_id, d)[0])
        return {**{k: p[k] for k in ("player_id", "name", "jurisdiction", "currency", "kyc_status", "kyc_reason",
                                      "daily_deposit_limit", "self_excluded_until", "suspended_reason", "created_at")},
                "dob": p["dob"], "username": user["username"] if user else None,
                "balance": self.wallet.player_balance(player_id),
                "pending_withdrawal": self.wallet.balance(f"player:{player_id}:pending_withdrawal"),
                "rounds": rounds["n"], "stakes": rounds["stakes"], "payouts": rounds["payouts"],
                "deposits": pay("deposit"), "withdrawals": pay("withdrawal"),
                "open_aml_cases": self.players.open_cases(player_id),
                "ledger": [dict(r) for r in self.conn.execute(
                    "SELECT t.created_at, t.txn_type, po.amount, t.ref_id FROM postings po JOIN transactions t USING (txn_id) "
                    "WHERE po.account_id=? ORDER BY po.seq DESC LIMIT 50", (f"player:{player_id}:cash",)).fetchall()],
                "recent_rounds": self.games.history(player_id, 25),
                **({"sweeps": {**self.sweeps.overview(player_id), "redemptions": self.sweeps.redemptions_for(player_id, 10),
                               "amoe": self.sweeps.amoe_list(player_id)}}
                   if self.jurisdictions[p["jurisdiction"]].get("model") == "sweepstakes" else {})}
