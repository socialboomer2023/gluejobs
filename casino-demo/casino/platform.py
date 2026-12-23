"""Wires the services together. One object = one running casino."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
from datetime import timedelta
from dataclasses import dataclass, field
from pathlib import Path

from .anchors import AnchorError, Anchors
from .auth import AuthService
from .coins import CoinBook
from .compliance import ComplianceError, PlayerService
from .disputes import DisputeService
from .games import GameService
from .infra import Clock, EventBus, connect, load_jurisdictions
from .monitor import HealthMonitor, Metrics
from .payments import MockPSP, PaymentService
from .payouts import PayoutService
from .privacy import PrivacyService
from .security import RateLimiter
from .sweeps import DEFAULTS as SWEEPS_DEFAULTS, SweepsService
from .table_games import SHOOTERS
from .recovery import RecoveryService
from .staff import StaffService
from .wallet import LedgerError, Wallet

ROOT = Path(__file__).resolve().parent.parent


def backup_mac(key: bytes, created_at: str | None, previous: str | None) -> str:
    """Signature of the mark that tells the server that a database is a restored backup."""
    return hmac.new(key, f"backup|{created_at}|{previous or ''}".encode(), hashlib.sha256).hexdigest()


@dataclass
class Config:
    """Runtime settings, read from environment variables (see README, "Running for real players")."""
    env: str = "dev"                          # "prod" turns on the start-up safety checks
    two_person: bool = True                   # RTP changes and large credits need a second admin to approve
    accept_single_admin: bool = False         # prod: start with fewer than two admins, or with two_person off (audit FM3-073)
    approval_valid_hours: int = 72            # a request that nobody decided in this time lapses (audit FM3-069)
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
    # Rules for real players (round 3 audit). Off here so that demos and unit tests stay simple; from_env() turns them on in prod.
    one_account_per_person: bool = False      # refuse a second sign-up by the same person (name + date of birth)
    require_payout_method: bool = False       # pay prizes only to a payout account the provider confirmed as the player's own
    return_to_source: bool = False            # what was bought with a card goes back to that card first
    purchase_hold_days: int = 0               # days after a card purchase before a prize can be paid (disputes come late)
    require_terms: bool = False               # sign-up and play need acceptance of `terms_version`
    terms_version: str = "draft-1"
    webhook_secret: str | None = None         # shared secret for the payment provider's messages
    geo_region_header: str | None = None      # header with the visitor's state, set by YOUR trusted proxy/CDN
    cash_review_from: int = 0                 # cash mode: withdrawals from this sum per day, and a player's first one, wait for finance (0 = off)
    allow_mode_change: bool = False           # open data that was used with the production rules in dev mode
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
        strict = "1" if env == "prod" else "0"
        return cls(env=env, two_person=flag("CASINO_TWO_PERSON", "1"),
                   accept_single_admin=flag("CASINO_ACCEPT_SINGLE_ADMIN", "0"),
                   approval_valid_hours=max(1, int(e("CASINO_APPROVAL_TTL_HOURS", "72"))),
                   single_writer=not flag("CASINO_ALLOW_MULTI_WRITER", "0"),
                   require_staff_mfa=flag("CASINO_REQUIRE_STAFF_MFA", strict),
                   one_account_per_person=flag("CASINO_ONE_ACCOUNT_PER_PERSON", strict),
                   require_payout_method=flag("CASINO_REQUIRE_PAYOUT_METHOD", strict),
                   return_to_source=flag("CASINO_RETURN_TO_SOURCE", strict),
                   require_terms=flag("CASINO_REQUIRE_TERMS", strict),
                   terms_version=e("CASINO_TERMS_VERSION", "draft-1").strip(),
                   purchase_hold_days=int(e("CASINO_PURCHASE_HOLD_DAYS", "14" if env == "prod" else "0")),
                   webhook_secret=e("CASINO_PSP_WEBHOOK_SECRET", "").strip() or None,
                   geo_region_header=e("CASINO_GEO_REGION_HEADER") or None,
                   credit_approval_threshold=int(e("CASINO_CREDIT_APPROVAL_THRESHOLD", "100000")),
                   geo_header=e("CASINO_GEO_HEADER") or None, trust_proxy=flag("CASINO_TRUST_PROXY", "0"),
                   trusted_proxy_hops=int(e("CASINO_TRUSTED_PROXY_HOPS", "1")),
                   plays_per_minute=int(e("CASINO_PLAYS_PER_MINUTE", "600")),
                   money_ops_per_minute=int(e("CASINO_MONEY_OPS_PER_MINUTE", "20")),
                   allow_mock_psp=flag("CASINO_ALLOW_MOCK_PSP", "0"), allow_mock_kyc=flag("CASINO_ALLOW_MOCK_KYC", "0"), allow_no_geo=flag("CASINO_ALLOW_NO_GEO", "0"),
                   cash_review_from=int(e("CASINO_CASH_REVIEW_FROM", "100000" if env == "prod" else "0")),
                   allow_mode_change=flag("CASINO_ALLOW_MODE_CHANGE", "0"),
                   signups_per_hour=int(e("CASINO_SIGNUPS_PER_HOUR", "20")),
                   sweeps_only=flag("CASINO_SWEEPS_ONLY", "1" if env == "prod" else "0"))

    def startup_problems(self, staff_count: int, staff_without_mfa: int = 0, admins: int | None = None) -> list[str]:
        """Things that must be true before real players are let in. Empty list = good to go."""
        if self.env != "prod":
            return []
        bad = []
        if not self.allow_mock_psp:
            bad.append("The payment provider is a MOCK (cards are never charged, payouts go nowhere). "
                       "Plug in the real PSP, or set CASINO_ALLOW_MOCK_PSP=1 to confirm this is a no-money trial.")
            # With real money these are not optional (audit FM3-013, FM3-043, FM3-007). A no-money trial may switch them off.
            if not self.require_payout_method:
                bad.append("Prizes could be paid to somebody else's account: set CASINO_REQUIRE_PAYOUT_METHOD=1.")
            if self.purchase_hold_days < 1:
                bad.append("A prize could be paid before the card payment can still be disputed: set CASINO_PURCHASE_HOLD_DAYS (14 is the default).")
            if not self.webhook_secret or len(self.webhook_secret) < 16:
                bad.append("Disputes and returned payouts would go unnoticed: set CASINO_PSP_WEBHOOK_SECRET (16+ characters) to the "
                           "secret your payment provider signs its messages with.")
        if not self.allow_mock_kyc:
            bad.append("KYC / sanctions / age checks are MOCKS (anyone can type any date of birth). "
                       "Plug in the real vendor, or set CASINO_ALLOW_MOCK_KYC=1 to confirm this is a closed trial.")
        if not self.geo_header and not self.allow_no_geo:
            bad.append("No trusted location source: set CASINO_GEO_HEADER to the header your proxy/CDN fills with the "
                       "visitor's country (e.g. CF-IPCountry), or set CASINO_ALLOW_NO_GEO=1 to confirm that location "
                       "is NOT checked (every player counts as being at home).")
        if not self.geo_region_header and not self.allow_no_geo:         # blocked states are the main location rule of the sweepstakes model (EV4-009)
            bad.append("No trusted source for the visitor's state: set CASINO_GEO_REGION_HEADER to the header your proxy/CDN fills with it "
                       "(e.g. CF-Region-Code). Without it a player only has to type another state at sign-up. CASINO_ALLOW_NO_GEO=1 accepts that.")
        if self.require_staff_mfa and staff_without_mfa:
            bad.append(f"{staff_without_mfa} active staff account(s) have no two-factor sign-in. Enrol each: "
                       "python tools/create_staff.py --enroll-mfa --username NAME (or set CASINO_REQUIRE_STAFF_MFA=0 to accept the risk).")
        if self.geo_header and not self.trust_proxy:
            bad.append("CASINO_GEO_HEADER says a proxy is in front of this server, but CASINO_TRUST_PROXY is off: every visitor would "
                       "share the proxy's address, and five wrong passwords by one would lock out all. Set CASINO_TRUST_PROXY=1.")
        if staff_count == 0:
            bad.append("No staff account exists. Create one: python tools/create_staff.py --username NAME --role admin")
        elif not self.accept_single_admin and (not self.two_person or (admins is not None and admins < 2)):
            why = ("Two-person approval is switched off (CASINO_TWO_PERSON=0)" if not self.two_person else
                   f"There is only {admins} active admin account, so nobody could approve what that admin asks for")
            bad.append(f"{why}. Real money needs two people for returns, large credits and settings: python tools/create_staff.py --username NAME "
                       "--role admin. Set CASINO_ACCEPT_SINGLE_ADMIN=1 to accept the risk (closed trials only).")
        return bad


class Platform:
    def __init__(self, data_dir: Path, clock: Clock | None = None, duplicate_every: int = 0,
                 server_seed: str | None = None, jurisdictions_path: Path | None = None,
                 config: Config | None = None):
        self.config = config or Config()
        self.data_dir = Path(data_dir)
        self.lake = self.data_dir / "lake"
        new_folder = not self.data_dir.exists()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        if new_folder and os.name == "posix":
            os.chmod(self.data_dir, 0o700)              # names, dates of birth and event files: for the casino's own account only (EV4-028)
        self.clock = clock or Clock()
        self.jurisdictions = load_jurisdictions(jurisdictions_path or ROOT / "config" / "jurisdictions.json")
        self._writer_lock = self._acquire_writer_lock() if self.config.single_writer else None
        try:
            self._build(duplicate_every, server_seed)
        except (LedgerError, ComplianceError, AnchorError) as exc:       # signed records missing, or the wrong key: stop, never "repair" (FM3-002)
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
        cfg = self.config
        self.players.one_account_per_person = cfg.one_account_per_person
        self.payouts = PayoutService(self.conn, self.clock, self.wallet, self.players, self.psp, cfg, key=self.wallet._key)
        self.disputes = DisputeService(self.conn, self.clock, self.wallet, self.players, self.coins, self.sweeps, self.payments,
                                       self.psp, cfg.webhook_secret)
        self.payments.payouts, self.payments.disputes = self.payouts, self.disputes
        self.sweeps.payouts, self.sweeps.disputes, self.sweeps.payments = self.payouts, self.disputes, self.payments
        self.sweeps.require_amoe = cfg.env == "prod" and not cfg.allow_mock_psp
        self.auth = AuthService(self.conn, self.clock)
        self.privacy = PrivacyService(self.conn, self.clock, self.players, self.wallet, self.sweeps, self.games, self.payouts, cfg)
        self.staff = StaffService(self.conn, self.clock, key=self.wallet._key, adopt_legacy=adopt)
        self.staff.require_mfa = self.config.require_staff_mfa
        self.staff.valid_hours = cfg.approval_valid_hours
        self.conn.execute("CREATE TABLE IF NOT EXISTS staff_credits (id INTEGER PRIMARY KEY AUTOINCREMENT, staff TEXT NOT NULL, "
                          "approved_by TEXT, player_id TEXT NOT NULL, norm_amount INTEGER NOT NULL, created_at TEXT NOT NULL)")
        if "kind" not in {r[1] for r in self.conn.execute("PRAGMA table_info(staff_credits)").fetchall()}:
            self.conn.execute("ALTER TABLE staff_credits ADD COLUMN kind TEXT NOT NULL DEFAULT 'credit'")
        self.conn.execute("CREATE TABLE IF NOT EXISTS case_payouts (ref TEXT PRIMARY KEY, player_id TEXT NOT NULL, staff TEXT NOT NULL, "
                          "amount INTEGER NOT NULL, created_at TEXT NOT NULL)")       # payouts one person released in spite of, or after closing, a case
        self.sweeps.is_closed = self.privacy._closed
        self._sign_old_records()
        self._value_checks()
        self.payments.review_from = cfg.cash_review_from
        if cfg.sweeps_only:
            self.players.gates.append(self._cash_closed)
        self.recovery = RecoveryService(self)
        self.anchors = Anchors(Path(os.environ.get("CASINO_ANCHOR_FILE", "").strip() or self.data_dir / "anchors.jsonl"), self.wallet._key)
        if not self._restored():                          # an official restore is older on purpose; start_session() records it
            problem = self.anchors.problem(self.conn)
            if problem:
                raise AnchorError(f"this database does not match its outside record (anchor): {problem}")
        self.metrics = Metrics()
        self.monitor = HealthMonitor(self.data_dir / "casino.db", self.data_dir, self.metrics, ledger_key=self.wallet._key)
        self.monitor.anchor = lambda conn: self.anchors.write(conn, self.clock.now().isoformat())
        self.monitor.anchor_problem = self._anchor_problem
        self.monitor.store_problem = self.sweeps.store_problem
        self.monitor.audit_ok = lambda conn: self.staff.verify_audit(conn)
        self.monitor.ledger_end = lambda: self.wallet.end
        self.monitor.records_changed = lambda conn: self.staff.changed_accounts(conn) + self.payouts.changed(conn)
        self.monitor.restore_hold = lambda conn: conn.execute("SELECT * FROM restore_hold").fetchone()
        self.monitor.settings, self.monitor.now = self.sweeps.settings, self.clock.now
        self.login_limiter = RateLimiter(5, 15 * 60)            # wrong passwords per username / per address
        self.login_user_limiter = RateLimiter(100, 15 * 60)       # distributed guessing against one username (FM-031)
        self.ip_limiter = RateLimiter(30, 15 * 60)
        self.staff_limiter = RateLimiter(5, 15 * 60)
        self.attempt_limiter = RateLimiter(20, 15 * 60)            # ALL sign-in attempts, correct ones too: each costs CPU (FM3-006)
        self.signup_limiter = RateLimiter(self.config.signups_per_hour, 3600, "too_many_signups")
        self.play_limiter = RateLimiter(self.config.plays_per_minute, 60, "too_many_requests")       # per player (FM-058)
        self.money_limiter = RateLimiter(self.config.money_ops_per_minute, 60, "too_many_requests")
        self.log_limiter = RateLimiter(20, 60, "too_many_requests")

    def _sign_old_records(self) -> None:
        """Staff accounts and payout accounts from before they were signed are signed once, at the upgrade. The staff log remembers it, so
        taking the signatures away later cannot make the server sign a changed record (audit TS4-008)."""
        old = [(s, t) for s, t in ((self.staff, "staff_users"), (self.payouts, "payout_methods"))
               if "mac" not in {r[1] for r in self.conn.execute(f"PRAGMA table_info({t})").fetchall()}]
        if not old:
            return
        if self.wallet._key and self.conn.execute("SELECT 1 FROM audit_log WHERE action='records_signed'").fetchone():
            raise ComplianceError("records_unsigned", "the signatures of the staff or payout accounts were removed. Restore a backup and investigate")
        with self.wallet.atomic():
            for service, table in old:
                self.conn.execute(f"ALTER TABLE {table} ADD COLUMN mac TEXT")
                service.sign_all()
            if self.wallet._key:
                self.staff.audit("system", "records_signed", {"tables": [t for _, t in old]})

    def _cash_closed(self, p: dict) -> None:
        """Cash accounts from earlier settings: no deposits and no play any more; what is left can be withdrawn (FM4-020)."""
        if self.jurisdictions[p["jurisdiction"]].get("model") != "sweepstakes":
            raise ComplianceError("cash_closed", "cash play has ended. You can still withdraw your balance")

    VALUE_CHECKS = {
        "payments": ("amount", ("pending", "completed", "failed", "blocked", "held", "approved", "paying", "paid", "rejected", "returned", "cancelled", "declined")),
        "sweeps_purchases": ("price", ("pending", "completed", "failed", "refunded", "disputed", "charged_back", "cancelled", "declined")),
        "sweeps_redemptions": ("amount", ("held", "pending_review", "approved", "paying", "paid", "rejected", "returned", "cancelled", "failed")),
    }

    def _value_checks(self) -> None:
        """The last line of defence in the database itself: no amount of zero or less, no unknown status, no unknown player (FM4-057)."""
        for table, (amount, states) in self.VALUE_CHECKS.items():
            for when in ("INSERT", "UPDATE"):
                self.conn.execute(f"DROP TRIGGER IF EXISTS {table}_ok_{when.lower()}")
                self.conn.execute(
                    f"CREATE TRIGGER {table}_ok_{when.lower()} BEFORE {when} ON {table} WHEN NEW.{amount}<=0 OR typeof(NEW.{amount})<>'integer' OR NEW.status NOT IN "
                    f"({','.join(repr(s) for s in states)}) OR NOT EXISTS (SELECT 1 FROM players WHERE player_id=NEW.player_id) "
                    f"BEGIN SELECT RAISE(ABORT, 'impossible values in {table}'); END")

    def _restored(self) -> bool:
        return bool(self.conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='backup_info'").fetchone())

    def _anchor_problem(self, conn) -> str | None:
        try:
            return self.anchors.problem(conn)
        except AnchorError as exc:
            return str(exc)

    def anchor(self, kind: str = "regular") -> dict:
        """Record the present end of the ledger outside the database (audit FM3-048)."""
        return self.anchors.write(self.conn, self.clock.now().isoformat(), kind)

    def _check_mode(self) -> None:
        """Data that was used with the production rules must not be opened without them by a double-click on the wrong file (FM4-053)."""
        self.conn.execute("CREATE TABLE IF NOT EXISTS run_mode (mode TEXT PRIMARY KEY, first_used TEXT NOT NULL)")
        if self.config.env == "prod":
            self.conn.execute("INSERT OR IGNORE INTO run_mode VALUES ('prod', ?)", (self.clock.now().isoformat(),))
        elif self.config.single_writer and not self.config.allow_mode_change and self.conn.execute("SELECT 1 FROM run_mode WHERE mode='prod'").fetchone():
            raise SystemExit(f"The accounts in {self.data_dir} belong to a trial or a live casino. The open demo mode would switch its rules off (second factor, "
                             "one account per person, waiting times).\nStart it with run_trial.bat, or use another folder for the demo: set CASINO_DATA_DIR to it. "
                             "CASINO_ALLOW_MODE_CHANGE=1 opens it anyway.")

    def _check_restore_mark(self, made: dict) -> None:
        key = self.wallet._key
        if key and not hmac.compare_digest(made.get("mac") or "", backup_mac(key, made.get("created_at"), made.get("previous"))):
            raise SystemExit("This database carries a restore mark that was not made with this casino's key. An old copy of casino.db cannot be used like that "
                             "(audit FM4-052). Restore a backup with: python tools/backup_db.py --restore FILE")

    def start_session(self) -> None:
        """Runs once when the server starts (not for the command-line tools): new seed, and the clean-up after a restore."""
        self._check_mode()
        restored = self._restored()
        with self.wallet.atomic():
            made = dict(self.conn.execute("SELECT * FROM backup_info").fetchone() or {}) if restored else {}
            if restored:
                self._check_restore_mark(made)
            n = self.games.start_session(new_seed=self.config.single_writer, restored=bool(restored))
            if restored:
                self.conn.execute("DELETE FROM sessions")          # signed-out or stolen sessions must not come back to life
                self.conn.execute("DELETE FROM staff_sessions")
                self.conn.execute("DROP TABLE backup_info")
                rep = self.recovery.begin(made.get("created_at"), made.get("previous"))
                self.staff.audit("system", "database_restored", {"backup_made": made.get("created_at"), "open_rounds_refunded": n, "replaced": made.get("previous"),
                                                                 "payments": len(rep["payments"]), "protections": len(rep["protections"]), "staff": rep["staff"]})
            self.games.expire_open_rounds()
            self.privacy.purge_due()
            if restored:
                self.anchor("restored")       # before the commit: a crash here leaves the restore mark in place
        if not restored:
            self.anchor("start")              # after the commit: a crash in between must not leave a record of something never saved
        if self.sweeps.store_problem():
            print("WARNING: Gold Coin packages are not on sale: " + self.sweeps.store_problem(), flush=True)
        if restored:
            print(f"This database was restored from a backup: new server seed, everyone signed out, {n} open round(s) refunded.\n"
                  "Play, purchases and payouts stay CLOSED until an admin has checked it: Back office > Overview > After the restore.", flush=True)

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
                keyed = self.conn.execute("SELECT 1 FROM postings WHERE hv>=1 LIMIT 1").fetchone() or \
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
            from .compliance import _age_on, parse_dob
            born = parse_dob(dob)
            today = self.clock.now().date()
            if _age_on(born, today) > 120:
                raise ComplianceError("invalid_params", "please check your date of birth")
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

    def _unapproved_credit_total(self, *, staff: str | None = None, player_id: str | None = None, kind: str = "credit") -> int:
        """Credits in the last 24h that no second person approved, in money-equivalent minor units (GC / 100)."""
        since = (self.clock.now() - timedelta(hours=self.CREDIT_WINDOW_HOURS)).isoformat()
        # free-entry (AMOE) approvals are logged for segregation of duties but are routine, so they do not use up the credit cap
        sql, args = "SELECT COALESCE(SUM(norm_amount),0) FROM staff_credits WHERE approved_by IS NULL AND kind=? AND created_at >= ?", [kind, since]
        if staff:
            sql += " AND staff=?"; args.append(staff)
        if player_id:
            sql += " AND player_id=?"; args.append(player_id)
        return int(self.conn.execute(sql, args).fetchone()[0])

    def _assert_not_funder(self, staff: str, player_id: str) -> None:
        """Whoever put staff money into a player's account (or approved it) must not also release that player's payout."""
        if not self.config.two_person:
            return
        hit = self.conn.execute("SELECT 1 FROM staff_credits WHERE player_id=? AND kind<>'debit' AND (staff=? OR approved_by=?) LIMIT 1",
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
                "purchases": self.sweeps.stuck_purchases(older_than_minutes), "refunds": self.disputes.stuck(older_than_minutes)}

    def _resolve_stuck(self, staff: str, kind: str, ref_id: str) -> dict:
        if kind == "payment":
            r = self.payments.resolve_stuck(ref_id)
        elif kind == "purchase":
            r = self.sweeps.resolve_stuck_purchase(ref_id)
        elif kind == "refund":
            r = self.disputes.resolve(ref_id)
        else:
            r = self.sweeps.resolve_stuck(ref_id, staff)
        self.staff.audit(staff, "stuck_payment_resolved", {"kind": kind, "id": ref_id, "status": r["status"],
                                                           "psp_reference": r.get("psp_reference") or r.get("provider_ref")})
        return r

    def bo_resolve_stuck(self, staff: str, kind: str, ref_id: str) -> dict:
        if kind not in ("payment", "redemption", "purchase", "refund"):
            raise ComplianceError("invalid_params", "kind must be 'payment', 'redemption', 'purchase' or 'refund'")
        if self.config.two_person:       # maker-checker: the outcome is decided by the PSP's answer, but a second admin releases it
            return self.staff.request_approval("stuck_payment", {"kind": kind, "id": ref_id},
                                               f"resolve stuck {kind} {ref_id[:8]} from the PSP's record", staff)
        return self._resolve_stuck(staff, kind, ref_id)

    def bo_set_rtp(self, staff: str, game_id: str, rtp_bp: int) -> dict:
        from .games import ADJUSTABLE, BULK_SLOTS, RTP_MIN_BP, rtp_max_bp
        if game_id != BULK_SLOTS and game_id not in ADJUSTABLE:
            raise ComplianceError("invalid_params", "the return cannot be set for this game")
        if isinstance(rtp_bp, bool) or not isinstance(rtp_bp, int) or not RTP_MIN_BP <= rtp_bp <= rtp_max_bp(game_id):
            raise ComplianceError("invalid_rtp", f"RTP must be between {RTP_MIN_BP / 100:.2f}% and {rtp_max_bp(game_id) / 100:.2f}%")
        if self.config.two_person:
            summary = (f"set ALL slots + scratch card RTP → {rtp_bp / 100:.2f}%" if game_id == BULK_SLOTS else
                       f"set {game_id} RTP {self.games.rtp_bp(game_id) / 100:.2f}% → {rtp_bp / 100:.2f}%")
            return self.staff.request_approval("rtp", {"game_id": game_id, "rtp_bp": rtp_bp, "current": self._rtp_now(game_id)}, summary, staff)
        r = self.games.set_rtp(game_id, rtp_bp, staff)
        self.staff.audit(staff, "rtp_changed", r)
        return r

    def _rtp_now(self, game_id: str):
        from .games import ADJUSTABLE_SLOTS, BULK_SLOTS
        if game_id != BULK_SLOTS:
            return self.games.rtp_bp(game_id)
        return {g: self.games.rtp_bp(g) for g in ADJUSTABLE_SLOTS + ("gilded-scratch",)}

    def _assert_up_to_date(self, a: dict) -> None:
        """A setting or return that was changed since the request was made must not be overwritten by it (audit FM3-072, FM3-082)."""
        pl = a["payload"]
        if a["kind"] == "payout_override":           # the approver decided about the cases of that day, not about newer ones (audit TS4-029)
            if {c["case_id"] for c in self.players.open_cases(self._payout_row(pl["kind"], pl["id"])[0]["player_id"])} - set(pl.get("cases", [])):
                self.staff.close_approval(a["approval_id"], "cancelled", "system", "a new compliance case was opened after this request was made")
                raise ComplianceError("outdated", "a new compliance case was opened after this request was made; look at it and ask again")
        if "current" not in pl:
            return
        now = self._rtp_now(pl["game_id"]) if a["kind"] == "rtp" else json.loads(json.dumps(self.sweeps.settings().get(pl["key"])))
        if now != pl["current"]:
            self.staff.close_approval(a["approval_id"], "cancelled", "system", "the value was changed after this request was made")
            raise ComplianceError("outdated", "this value was changed after the request was made; ask for the change again")

    def bo_decide(self, staff: str, approval_id: str, approve: bool, note: str) -> dict:
        self.staff.expire_approvals()
        a = self.staff.get_approval(approval_id)
        if a["status"] == "expired":
            raise ComplianceError("approval_expired", f"nobody decided this within {self.config.approval_valid_hours} hours; ask for it again")
        if a["status"] != "pending":
            raise ComplianceError("not_pending", "this request was already decided")
        if a["requested_by"] == staff:
            raise ComplianceError("same_person", "a second person must approve; you made this request")
        if not approve:
            self.staff.close_approval(approval_id, "rejected", staff, note)
            return {"approval_id": approval_id, "status": "rejected"}
        pl = a["payload"]
        if self.staff.is_disabled(a["requested_by"]):
            self.staff.close_approval(approval_id, "cancelled", "system", "the account of the person who asked is switched off")
            raise ComplianceError("requester_inactive", "the account of the person who asked for this is switched off; the request was cancelled")
        self._assert_up_to_date(a)
        try:
            result = self._execute(staff, a, pl)
        except ComplianceError as e:
            # The provider was called and did not answer: the decision has been carried out and must not be made a second time.
            # The payment itself is now in the list of stuck payments.
            if e.code in ("payment_unconfirmed", "payout_unconfirmed"):
                self.staff.close_approval(approval_id, "approved", staff, (note + " [provider did not answer]").strip())
            raise
        self.staff.close_approval(approval_id, "approved", staff, note)
        return {"approval_id": approval_id, "status": "approved", "result": result}

    def _execute(self, staff: str, a: dict, pl: dict) -> dict:
        """Carry out an approved request. `staff` is the approver."""
        approval_id = a["approval_id"]
        if a["kind"] == "credit":
            if self.players.get(pl["player_id"]).get("suspended_reason"):                # maybe suspended since (audit FM3-069)
                raise ComplianceError("account_suspended", "the player is suspended; reinstate them first, or reject this request")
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
        elif a["kind"] == "refund":
            result = self._refund(a["requested_by"], pl["purchase_id"], pl["amount"], pl["reason"], pl["allow_used"], pl.get("key") or approval_id, staff)
        elif a["kind"] == "amoe":
            result = self._review_amoe(a["requested_by"], pl["request_id"], True, pl["note"], pl["received_on"], staff)
        elif a["kind"] == "debit":
            result = self._debit(a["requested_by"], pl["player_id"], pl["amount"], pl["reason"], pl["key"], pl["coin"], staff)
        elif a["kind"] == "reopen":
            result = self.recovery.reopen(a["requested_by"], pl["note"], approved_by=staff)
        elif a["kind"] == "payout_override":
            result = self._review_payout(staff, pl["kind"], pl["id"], True, True, requested_by=a["requested_by"])
        else:
            raise ComplianceError("invalid_params", "unknown request type")
        return result

    def bo_reopen(self, staff: str, note: str) -> dict:
        """Open the casino again after a restore was checked."""
        if len((note or "").strip()) < 3:
            raise ComplianceError("reason_required", "write what you compared")
        h = self.recovery.assert_can_reopen()
        if self.config.two_person:
            return self.staff.request_approval("reopen", {"note": note.strip()[:300], "restored_at": h["restored_at"]},
                                               f"open the casino again after the restore of {h['restored_at'][:16]} \u2014 {note.strip()[:120]}", staff)
        return self.recovery.reopen(staff, note.strip())

    # ---- releasing payouts -----------------------------------------------------------------
    def bo_review_withdrawal(self, staff: str, payment_id: str, approve: bool, aml_override: bool = False) -> dict:
        return self._review(staff, "withdrawal", payment_id, approve, aml_override)

    def bo_review_redemption(self, staff: str, rid: str, approve: bool, aml_override: bool = False) -> dict:
        return self._review(staff, "redemption", rid, approve, aml_override)

    def _payout_row(self, kind: str, ref: str) -> tuple[dict, bool]:
        """The request, and whether paying it goes past an open compliance question."""
        if kind == "withdrawal":
            w = self.payments._get(ref)
            return w, self.payments.needs_override(w)
        r = self.sweeps.get_redemption(ref)
        return r, r["status"] == "held" or bool(self.players.open_cases(r["player_id"]))

    CASE_WINDOW_DAYS = 30

    def _assert_not_reported(self, player_id: str) -> None:
        """A reported case holds every payout until another admin releases the case; no override goes past it (audit TS4-029)."""
        if any(c["status"].startswith("reported") for c in self.players.open_cases(player_id)):
            raise ComplianceError("case_reported", "a case of this player was reported: another admin must release the case before anything is paid")

    def _past_case_total(self, player_id: str) -> int:
        since = (self.clock.now() - timedelta(days=self.CASE_WINDOW_DAYS)).isoformat()
        return int(self.conn.execute("SELECT COALESCE(SUM(amount),0) FROM case_payouts WHERE player_id=? AND created_at>=?", (player_id, since)).fetchone()[0])

    def _cleared_by(self, staff: str, player_id: str) -> bool:
        """Did this person close a case of the player lately? Then paying a large amount is not theirs alone to decide (audit EV4-004)."""
        since = (self.clock.now() - timedelta(days=self.CASE_WINDOW_DAYS)).isoformat()
        return bool(self.conn.execute("SELECT 1 FROM aml_cases WHERE player_id=? AND closed_at>=? AND status IN (?,?)",
                                      (player_id, since, f"cleared_by_{staff}", f"released_by_{staff}")).fetchone())

    def _review(self, staff: str, kind: str, ref: str, approve: bool, aml_override: bool) -> dict:
        row, blocked = self._payout_row(kind, ref)
        pid = row["player_id"]
        if approve and row["status"] in ("held", "pending_review"):
            self._assert_not_reported(pid)
            own = self._cleared_by(staff, pid)
            if self.config.two_person and (blocked and aml_override or own) \
                    and row["amount"] + self._past_case_total(pid) > self.config.credit_approval_threshold:
                # A large payout past a compliance case is never one person's decision (audit FM3-017), nor is the same sum in small parts
                self._assert_not_funder(staff, pid)
                self.payouts.assert_hold_over(row["hold_until"])
                cases = self.players.open_cases(pid)
                why = f"although {len(cases)} compliance case(s) are open: {', '.join(sorted({c['rule'] for c in cases}))}" if cases else \
                    f"soon after {staff} closed a compliance case of this player" if own else "although it was held"
                return self.staff.request_approval("payout_override", {"kind": kind, "id": ref, "cases": sorted(c["case_id"] for c in cases)},
                                                   f"pay {kind} of {row['amount'] / 100:,.2f} {why} ({ref[:8]})", staff)
        return self._review_payout(staff, kind, ref, approve, aml_override)

    def _review_payout(self, staff: str, kind: str, ref: str, approve: bool, aml_override: bool, requested_by: str | None = None) -> dict:
        row, blocked = self._payout_row(kind, ref)
        if approve:
            self._assert_not_reported(row["player_id"])
            for who in {staff, requested_by or staff}:
                self._assert_not_funder(who, row["player_id"])
        past_case = approve and not requested_by and (blocked or self._cleared_by(staff, row["player_id"]))
        if past_case:                    # before the provider is called, so that an unanswered payment counts too
            self.conn.execute("INSERT OR REPLACE INTO case_payouts VALUES (?,?,?,?,?)", (ref, row["player_id"], staff, row["amount"], self.clock.now().isoformat()))
        cases = [c["case_id"] for c in self.players.open_cases(row["player_id"])]
        if approve and row["status"] in ("held", "pending_review"):          # first the log, then the money: no payout without a trace (FM4-055)
            self.staff.audit(staff, f"{kind}_payout_decided", {"payment_id" if kind == "withdrawal" else "redemption_id": ref, "amount": row["amount"]})
        try:
            r = self.payments.review_withdrawal(ref, approve, aml_override=aml_override, staff=staff) if kind == "withdrawal" else \
                self.sweeps.review_redemption(staff, ref, approve, aml_override=aml_override)
        except ComplianceError as e:
            if past_case and e.code != "payout_unconfirmed":
                self.conn.execute("DELETE FROM case_payouts WHERE ref=?", (ref,))
            raise
        self.staff.audit(staff, f"{kind}_approved" if approve else f"{kind}_rejected",
                         {"payment_id" if kind == "withdrawal" else "redemption_id": ref, "player_id": r["player_id"], "amount": r["amount"],
                          "aml_cases_open_at_decision": cases, "aml_override": bool(approve and cases and aml_override),
                          **({"requested_by": requested_by} if requested_by else {})})
        return r

    # ---- refunds and taking back wrong credits (audit FM3-007) -------------------------------
    def bo_refund(self, staff: str, purchase_id: str, amount: int | None, reason: str, allow_used: bool = False, key: str | None = None) -> dict:
        if len((reason or "").strip()) < 1:
            raise ComplianceError("reason_required", "give a reason for the refund")
        pur, amt = self.disputes.check_refund(purchase_id, amount)
        if self.config.two_person:
            return self.staff.request_approval(
                "refund", {"purchase_id": purchase_id, "amount": amt, "reason": reason.strip()[:200], "allow_used": bool(allow_used), "key": key},
                f"refund ${amt / 100:,.2f} of ${pur['price'] / 100:,.2f} ({purchase_id[:8]}){' even if the coins were used' if allow_used else ''} "
                f"\u2014 {reason.strip()[:80]}", staff)
        return self._refund(staff, purchase_id, amt, reason.strip()[:200], allow_used, key, None)

    def _refund(self, staff, purchase_id, amount, reason, allow_used, key, approved_by) -> dict:
        r = self.disputes.refund(staff, purchase_id, amount, reason, allow_used, key)
        self.staff.audit(staff, "purchase_refunded", {"purchase_id": purchase_id, "player_id": r["player_id"], "amount": r["amount"], "status": r["status"],
                                                      "sc_short": r["sc_short"], "reason": reason, "approved_by": approved_by})
        return r

    def bo_debit(self, staff: str, player_ref: str, amount: int, reason: str, key: str, coin: str | None = None) -> dict:
        """Take back money or coins credited by mistake."""
        pid = self.resolve_player(player_ref)
        if isinstance(amount, bool) or not isinstance(amount, int) or not 0 < amount <= self.MAX_ADMIN_CREDIT:
            raise ComplianceError("invalid_amount", "amount must be between 0.01 and 1,000,000.00")
        if len((reason or "").strip()) < 3:
            raise ComplianceError("reason_required", "give a reason for the adjustment")
        model = self.jurisdictions[self.players.get(pid)["jurisdiction"]].get("model")
        coin = (coin or "GC") if model == "sweepstakes" else None
        if coin not in (None, "GC", "SC"):
            raise ComplianceError("invalid_params", "take back Gold Coins (GC) or Sweeps Coins (SC)")
        if (self.disputes.debt(pid) if coin == "SC" else 0 if coin else self.payments.debt(pid)):
            raise ComplianceError("debt_open", "this player owes something for a disputed payment. Settle that first (on this page), or they would pay twice")
        key = f"staffdebit:{key}"
        norm, cap = amount // 100 if coin == "GC" else amount, self.config.credit_approval_threshold
        # one amount, or many small ones in a day by one person or from one player (audit EV4-008)
        if self.config.two_person and (norm > cap or self._unapproved_credit_total(staff=staff, kind="debit") + norm > cap
                                       or self._unapproved_credit_total(player_id=pid, kind="debit") + norm > cap):
            return self.staff.request_approval("debit", {"player_id": pid, "amount": amount, "reason": reason, "key": key, "coin": coin},
                                               f"take back {amount / 100:,.2f} {coin or ''} from {player_ref} \u2014 {reason.strip()[:80]}".replace("  ", " "), staff)
        return self._debit(staff, pid, amount, reason, key, coin, None)

    def _debit(self, staff, pid, amount, reason, key, coin, approved_by) -> dict:
        p = self.players.get(pid)
        cur = coin or p["currency"]
        with self.wallet.atomic():
            if coin:
                txn = self.coins.take(pid, coin, amount, key=key, txn_type="staff_debit", ref_id=key, jurisdiction=p["jurisdiction"], locked_too=True)
            else:
                cash = f"player:{pid}:cash"
                self.wallet.open_player_accounts(pid, cur)
                txn = self.wallet.post(idempotency_key=key, txn_type="admin_adjustment", currency=cur, ref_id=key, player_id=pid,
                                       jurisdiction=p["jurisdiction"], legs=[(cash, -amount), (f"house:admin_adjustments:{cur}", amount)], no_overdraft=(cash,))
            if not txn.get("replayed"):
                self.wallet.emit("backoffice.adjustment", {"txn_id": txn["txn_id"], "player_id": pid, "amount": -amount, "currency": cur,
                                                           "reason": reason.strip()[:200], "operator": staff})
                self._log_staff_credit(staff, approved_by, pid, amount // 100 if coin == "GC" else amount, kind="debit")
                self.staff.audit(staff, "staff_debit", {"player_id": pid, "amount": amount, "currency": cur, "reason": reason.strip()[:200],
                                                        "txn_id": txn["txn_id"], "approved_by": approved_by})
        return {"txn_id": txn["txn_id"], "player_id": pid, "amount": -amount, "currency": cur,
                "balance": self.coins.balance(pid, coin) if coin else self.wallet.player_balance(pid)}

    def bo_settle_debt(self, staff: str, player_id: str) -> dict:
        """Collect what the player owes (a lost dispute, for example) from their present balance."""
        p = self.players.get(player_id)
        sweeps = self.jurisdictions[p["jurisdiction"]].get("model") == "sweepstakes"
        with self.wallet.atomic():
            r = self.disputes.settle_debt(staff, player_id) if sweeps else self.payments.settle_debt(player_id)
            if not r["settled"]:
                raise ComplianceError("not_pending", "nothing is owed, or the player has nothing to take it from")
            self.staff.audit(staff, "debt_settled", r)
        return r

    def bo_close_message(self, staff: str, event_id: str, note: str) -> dict:
        """A provider message that did not fit our records has been dealt with by hand."""
        if len((note or "").strip()) < 3:
            raise ComplianceError("reason_required", "write what was done about it")
        with self.wallet.atomic():
            self.disputes.close_message(event_id)
            self.staff.audit(staff, "provider_message_closed", {"event_id": event_id, "note": note.strip()[:300]})
        return {"event_id": event_id, "result": "closed"}

    # ---- compliance cases ----------------------------------------------------------------------
    def bo_open_case(self, staff: str, player_id: str, note: str) -> dict:
        """Staff noticed something no rule sees, for example a request by the police (audit FM3-040)."""
        if len((note or "").strip()) < 3:
            raise ComplianceError("reason_required", "say what you noticed")
        self.players.get(player_id)
        cid = self.players.open_case(player_id, "staff_referral", f"{staff}: {note.strip()[:300]}")
        self.staff.audit(staff, "aml_case_opened", {"case_id": cid, "player_id": player_id, "note": note.strip()[:300]})
        return self.players.get_case(cid)

    BATCH_RULES = ("rapid_deposits", "structuring", "low_wagering", "large_deposit")

    def import_batch_alerts(self, rows: list[dict]) -> int:
        """Findings of the nightly report become cases (audit FM3-010). A finding that staff have judged comes back only when something
        new happened since: `<rule>_at` is the last payment it rests on (audit EV4-010). Returns how many are new."""
        n = 0
        for r in rows:
            for rule in self.BATCH_RULES:
                if not r.get(f"flag_{rule}"):
                    continue
                last = self.conn.execute("SELECT closed_at FROM aml_cases WHERE player_id=? AND rule=? ORDER BY closed_at IS NOT NULL, closed_at DESC LIMIT 1",
                                         (r["player_id"], f"batch_{rule}")).fetchone()
                if not last or (last["closed_at"] and str(r.get(f"{rule}_at") or "") > last["closed_at"]):
                    self.players.open_case(r["player_id"], f"batch_{rule}", "found by the daily report")
                    n += 1
        return n

    def bo_resolve_aml_case(self, staff: str, case_id: str, outcome: str, note: str) -> dict:
        if len((note or "").strip()) < 3:
            raise ComplianceError("reason_required", "give a note explaining the decision")
        c = self.players.resolve_case(case_id, staff, outcome, two_person=self.config.two_person)
        self.staff.audit(staff, "aml_case_resolved", {"case_id": case_id, "player_id": c["player_id"],
                                                      "outcome": outcome, "note": note.strip()[:300]})
        return c

    def bo_suspend(self, staff: str, player_id: str, suspend: bool, reason: str, compliance: bool = False, role: str = "admin") -> dict:
        """`role` is the role of the person who asks. The support team can lift only what the support team set as an ordinary suspension;
        everything about fraud, disputes or an open compliance case is lifted by finance or an admin (audit FM3-084)."""
        if len((reason or "").strip()) < 3:
            raise ComplianceError("reason_required", "give a reason")
        senior, before = self.staff.allowed(role, "finance"), self.players.get(player_id)
        if not suspend and not senior and before.get("suspended_reason") and (
                before.get("suspended_kind") != "general" or self.players.open_cases(player_id)):
            raise ComplianceError("forbidden", "this suspension is a compliance matter; finance or an admin must lift it")
        compliance = bool(suspend and (compliance or senior))
        p = self.players.set_suspended(player_id, reason.strip()[:200] if suspend else None, "compliance" if compliance else "general")
        self.staff.audit(staff, "suspend" if suspend else "reinstate", {
            "player_id": player_id, "reason": reason.strip()[:200], **({"compliance": compliance} if suspend else {"was": before.get("suspended_reason")})})
        if not suspend:
            self.sweeps.retry_referrals(player_id)
        return p

    # EVERY sweepstakes setting needs a second admin when two-person approval is on (default-deny: wheel, tasks, streak,
    # amoe and age_min can all create coins or change eligibility; a new setting is covered automatically) - audit FM-005
    TWO_PERSON_SETTINGS = frozenset(SWEEPS_DEFAULTS)

    def bo_set_sweeps_setting(self, staff: str, key: str, value) -> dict:
        if key not in SWEEPS_DEFAULTS:
            raise ComplianceError("invalid_params", f"unknown setting {key}")
        value = self.sweeps._validate(key, value)               # reject bad values before queuing anything; fills in the fields left out
        if self.config.two_person and key in self.TWO_PERSON_SETTINGS:
            cur, new = (json.dumps(v, sort_keys=True, separators=(",", ":")) for v in (self.sweeps.settings().get(key), value))
            clip = lambda t: t if len(t) <= 300 else t[:297] + "..."
            # the approver must see WHAT is being approved, not just which setting (audit FM2-008)
            return self.staff.request_approval("sweeps_setting", {"key": key, "value": value, "current": self.sweeps.settings().get(key)},
                                               f"change sweepstakes setting '{key}': {clip(cur)} -> {clip(new)}", staff)
        old = self.sweeps.settings().get(key)
        r = self.sweeps.set_setting(key, value)
        self.staff.audit(staff, "sweeps_setting_changed", {"key": key, "old": old, "new": r[key]})
        return r

    def bo_review_amoe(self, staff: str, request_id: str, approve: bool, note: str, received_on: str | None = None) -> dict:
        note = (note or "").strip()
        if approve and len(note) < 3:        # who can credit coins must leave a trace that a card exists (audit FM3-027)
            raise ComplianceError("reason_required", "write where the card can be found, for example the number of the scan or the mail log")
        r, arrived = self.sweeps.amoe_check(request_id, approve, received_on)
        cap = self.sweeps.settings()["amoe"]["staff_daily_sc"]
        if approve and self.config.two_person and self._amoe_total(staff) + r["sc"] > cap:
            waiting = self.conn.execute("SELECT approval_id, summary FROM approvals WHERE status='pending' AND kind='amoe' AND payload LIKE ?",
                                        (f'%"{request_id}"%',)).fetchone()
            if waiting:
                return {"pending_approval": waiting["approval_id"], "summary": waiting["summary"]}
            return self.staff.request_approval("amoe", {"request_id": request_id, "note": note[:200], "received_on": arrived.isoformat()},
                                               f"free entry {r['code']}: credit {r['sc'] / 100:,.2f} SC \u2014 {note[:80]} ({staff} has reached "
                                               f"{cap / 100:,.2f} SC in 24 hours)", staff)
        return self._review_amoe(staff, request_id, approve, note, received_on, None)

    def _amoe_total(self, staff: str) -> int:
        since = (self.clock.now() - timedelta(hours=self.CREDIT_WINDOW_HOURS)).isoformat()
        return int(self.conn.execute("SELECT COALESCE(SUM(norm_amount),0) FROM staff_credits WHERE kind='amoe' AND approved_by IS NULL "
                                     "AND staff=? AND created_at >= ?", (staff, since)).fetchone()[0])

    def _review_amoe(self, staff, request_id, approve, note, received_on, approved_by) -> dict:
        r = self.sweeps.amoe_review(staff, request_id, approve, note, received_on)
        if approve:
            # An approved free-entry request mints redeemable SC just like a staff credit, so whoever approved it must not also
            # release that player's payout (audit FM2-011).
            self._log_staff_credit(staff, approved_by, r["player_id"], r["sc"], kind="amoe")
        self.staff.audit(staff, "amoe_approved" if approve else "amoe_rejected", {"request_id": request_id, "player_id": r["player_id"], "sc": r["sc"],
                                                                                           "received_on": r["received_on"], "note": note[:200], "approved_by": approved_by})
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
                                      "daily_deposit_limit", "self_excluded_until", "suspended_reason", "suspended_kind", "created_at")},
                "dob": p["dob"], "username": user["username"] if user else None,
                "balance": self.wallet.player_balance(player_id),
                "pending_withdrawal": self.wallet.balance(f"player:{player_id}:pending_withdrawal"),
                "rounds": rounds["n"], "stakes": rounds["stakes"], "payouts": rounds["payouts"],
                "email": p["email"], "daily_loss_limit": p["daily_loss_limit"], "payout_account": self.payouts.view(player_id),
                "other_accounts": self._other_accounts(p),
                "deposits": pay("deposit"), "withdrawals": pay("withdrawal"),
                "open_aml_cases": self.players.open_cases(player_id), "cash_debt": self.payments.debt(player_id),
                "play_by_coin": [dict(r) for r in self.conn.execute(
                    "SELECT COALESCE(coin,'cash') coin, COUNT(*) rounds, SUM(stake) stakes, SUM(payout) payouts FROM game_rounds "
                    "WHERE player_id=? GROUP BY 1 ORDER BY 1", (player_id,)).fetchall()],
                # every account of the player: cash, both coins, locked and requested ones (audit FM3-031)
                "ledger": [dict(r) for r in self.conn.execute(
                    "SELECT t.created_at, t.txn_type, t.currency, a.kind bucket, po.amount, t.ref_id FROM accounts a JOIN postings po USING (account_id) "
                    "JOIN transactions t USING (txn_id) WHERE a.owner_id=? ORDER BY po.rowid DESC LIMIT 50", (player_id,)).fetchall()],
                "recent_rounds": self.games.history(player_id, 25),
                **({"sweeps": {**self.sweeps.overview(player_id), "redemptions": self.sweeps.redemptions_for(player_id, 10),
                               "purchases": [dict(r) for r in self.conn.execute(
                                   "SELECT purchase_id, package_id, price, refunded, gc, sc, status, created_at FROM sweeps_purchases WHERE player_id=? "
                                   "ORDER BY created_at DESC LIMIT 20", (player_id,)).fetchall()],
                               "reversals": self.disputes.for_player(player_id), "debt": self.disputes.debt(player_id),
                               "amoe": self.sweeps.amoe_list(player_id)}}
                   if self.jurisdictions[p["jurisdiction"]].get("model") == "sweepstakes" else {})}

    VIEWER_FIELDS = ("player_id", "username", "jurisdiction", "currency", "kyc_status", "balance", "pending_withdrawal", "rounds", "stakes", "payouts",
                     "play_by_coin", "deposits", "withdrawals", "created_at")

    def viewer_profile(self, player_id: str) -> dict:
        """For the read-only role: figures, no identity, no reasons, no transactions. New fields stay hidden until listed (audit FM3-055)."""
        p = self.player_profile(player_id)
        out = {k: p[k] for k in self.VIEWER_FIELDS}
        out.update(dob=(p["dob"] or "")[:4] + "-**-**", suspended_reason="suspended" if p["suspended_reason"] else None, limited_view=True,
                   open_aml_cases=[], open_aml_case_count=len(p["open_aml_cases"]), ledger=[], recent_rounds=[])
        if "sweeps" in p:
            out["sweeps"] = {**{k: p["sweeps"][k] for k in ("balances", "playthrough", "vip", "limits", "state", "redemption")},
                             "redemptions": [], "purchases": [], "reversals": [], "debt": 0, "amoe": []}
        return out

    def _other_accounts(self, p: dict) -> list[str]:
        from .identity import accounts_of
        return [a["player_id"] for a in accounts_of(self.conn, p["name"], p["dob"]) if a["player_id"] != p["player_id"]]
