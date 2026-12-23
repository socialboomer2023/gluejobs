"""Back-office staff: separate accounts, roles, sessions, a tamper-evident audit log and two-person approvals.

Staff accounts live in their own tables and their tokens are only accepted by staff routes, so a player
token can never open the back office and a staff token is not a player session.

Roles (each includes everything above it):
  viewer   read dashboards, health, players, ledger
  support  + suspend / reinstate a player
  finance  + review held withdrawals, credit a player (up to the approval threshold)
  admin    + change RTP, rotate the fairness seed, run the pipeline, approve other people's requests, read the audit log
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import struct
import threading
import uuid
from datetime import timedelta

from .compliance import ComplianceError
from .security import hash_token

ROLES = ("viewer", "support", "finance", "admin")
RANK = {r: i for i, r in enumerate(ROLES)}
SESSION_HOURS = 8
ITERATIONS = 600_000
MIN_PASSWORD = 12

SCHEMA = """
CREATE TABLE IF NOT EXISTS staff_users (
    username   TEXT PRIMARY KEY,
    salt       TEXT NOT NULL,
    pw_hash    TEXT NOT NULL,
    role       TEXT NOT NULL,
    active     INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS staff_sessions (
    token_hash TEXT PRIMARY KEY,
    username   TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ts        TEXT NOT NULL,
    staff     TEXT NOT NULL,
    action    TEXT NOT NULL,
    detail    TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
    approval_id  TEXT PRIMARY KEY,
    kind         TEXT NOT NULL,
    payload      TEXT NOT NULL,
    summary      TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    status       TEXT NOT NULL,          -- pending | approved | rejected
    decided_by   TEXT,
    decided_at   TEXT,
    note         TEXT
);
"""


def totp(secret_b32: str, step: int) -> str:
    """RFC 6238 / RFC 4226 time-based one-time password (HMAC-SHA1, 6 digits, 30 s steps), as used by authenticator apps."""
    h = hmac.new(base64.b32decode(secret_b32), struct.pack(">Q", step), hashlib.sha1).digest()
    o = h[-1] & 0x0F
    return f"{(int.from_bytes(h[o:o + 4], 'big') & 0x7FFFFFFF) % 10**6:06d}"


def _hash(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), ITERATIONS).hex()


AUDIT_TRIGGERS = """
-- The staff audit log and the approval records are append-only at the database level (audit FM2-013). Someone with DDL rights can
-- drop these triggers, which is what the keyed hash chain and the signed head are there to catch.
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS approvals_no_delete BEFORE DELETE ON approvals BEGIN SELECT RAISE(ABORT, 'approvals are permanent'); END;
CREATE TRIGGER IF NOT EXISTS approvals_decide_once BEFORE UPDATE ON approvals
WHEN OLD.status != 'pending' OR NEW.payload != OLD.payload OR NEW.summary != OLD.summary OR NEW.requested_by != OLD.requested_by
     OR NEW.kind != OLD.kind OR NEW.requested_at != OLD.requested_at
BEGIN SELECT RAISE(ABORT, 'a decided approval, or its request, cannot be changed'); END;
"""


class StaffService:
    def __init__(self, conn, clock, key: bytes | None = None, adopt_legacy: bool = False):
        self.conn, self.clock, self._key = conn, clock, key
        self._audit_lock = threading.Lock()
        conn.executescript(SCHEMA)
        self.require_mfa = False        # set by Platform from Config.require_staff_mfa
        cols = {r[1] for r in conn.execute("PRAGMA table_info(staff_users)").fetchall()}
        if "totp_secret" not in cols:
            conn.execute("ALTER TABLE staff_users ADD COLUMN totp_secret TEXT")
        if "totp_last" not in cols:
            conn.execute("ALTER TABLE staff_users ADD COLUMN totp_last INTEGER NOT NULL DEFAULT 0")
        conn.executescript("""CREATE TABLE IF NOT EXISTS audit_head (id INTEGER PRIMARY KEY CHECK (id=1), last_id INTEGER NOT NULL,
                              hash TEXT NOT NULL, legacy_cutoff INTEGER NOT NULL, mac TEXT NOT NULL);""")
        if "hv" not in {r[1] for r in conn.execute("PRAGMA table_info(audit_log)").fetchall()}:
            conn.execute("ALTER TABLE audit_log ADD COLUMN hv INTEGER NOT NULL DEFAULT 0")
        conn.executescript(AUDIT_TRIGGERS)
        head = conn.execute("SELECT * FROM audit_head").fetchone() if key else None
        if head and not hmac.compare_digest(head["mac"], self._head_mac(head["last_id"], head["hash"], head["legacy_cutoff"])):
            raise ComplianceError("audit_head_forged", "the staff audit log's signed record was changed, or the ledger key is wrong. "
                                  "Restore a backup and investigate")
        if key and not head:
            # rows written before keyed hashing are legacy; every later row must be keyed
            last = conn.execute("SELECT id, hash FROM audit_log ORDER BY id DESC LIMIT 1").fetchone()
            if last and not adopt_legacy:       # never re-sign a log whose signed head has gone (audit FM3-015)
                raise ComplianceError("audit_head_missing", "the staff audit log's signed record is missing although entries exist. If this is "
                                      "an old database, start once with CASINO_ADOPT_LEGACY=1; otherwise restore a backup and investigate")
            lid, h = (last["id"], last["hash"]) if last else (0, "GENESIS")
            conn.execute("INSERT INTO audit_head VALUES (1, ?, ?, ?, ?)", (lid, h, lid, self._head_mac(lid, h, lid)))

        self._sign_old_approvals()
        conn.executescript("CREATE TABLE IF NOT EXISTS staff_login_failures (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, address TEXT, at TEXT NOT NULL);")

    # ---- signed staff accounts (audit TS4-008) ------------------------------------------------
    USER_FIELDS = ("username", "salt", "pw_hash", "role", "active", "totp_secret", "created_at")

    def _user_mac(self, r) -> str:
        msg = "|".join(f"{len(str(r[f]))}:{r[f]}" for f in self.USER_FIELDS)
        return hmac.new(self._key, ("staffuser|" + msg).encode(), hashlib.sha256).hexdigest()

    def user_ok(self, r) -> bool:
        return not self._key or hmac.compare_digest(r["mac"] or "", self._user_mac(r))

    def sign(self, username: str) -> None:
        """Every change of a staff account made by the application ends with this."""
        r = self.conn.execute("SELECT * FROM staff_users WHERE username=?", (username.strip().lower(),)).fetchone()
        if r and self._key:
            self.conn.execute("UPDATE staff_users SET mac=? WHERE username=?", (self._user_mac(r), r["username"]))

    def sign_all(self) -> None:
        for r in self.conn.execute("SELECT username FROM staff_users").fetchall():
            self.sign(r["username"])

    def _assert_unchanged(self, r) -> None:
        if not self.user_ok(r):
            raise ComplianceError("staff_record_changed", "this staff account was changed outside the application: it is blocked. Investigate, then reset "
                                  "its password with tools/create_staff.py")

    def changed_accounts(self, conn) -> list[str]:
        return [f"staff account {r['username']}" for r in conn.execute("SELECT * FROM staff_users").fetchall() if not self.user_ok(r)]

    def reset_password(self, username: str, password: str) -> None:
        """New password, account active, everywhere signed out."""
        username, salt = username.strip().lower(), secrets.token_hex(16)
        self.conn.execute("UPDATE staff_users SET salt=?, pw_hash=?, active=1 WHERE username=?", (salt, _hash(password, salt), username))
        self.conn.execute("DELETE FROM staff_sessions WHERE username=?", (username,))
        self.sign(username)

    # ---- failed sign-ins (audit TS4-012) --------------------------------------------------------
    def login_failed(self, username: str, address: str) -> None:
        """Each one is kept for 30 days; the permanent staff log gets one line per account and quarter of an hour. A name that does not
        exist is not written down: people type their password there by mistake."""
        now, username = self.clock.now(), username.strip().lower()
        known = self.conn.execute("SELECT 1 FROM staff_users WHERE username=?", (username,)).fetchone()
        name, ago = username if known else "(unknown name)", lambda **k: (now - timedelta(**k)).isoformat()
        recent = self.conn.execute("SELECT 1 FROM staff_login_failures WHERE username=? AND at>?", (name, ago(minutes=15))).fetchone()
        self.conn.execute("DELETE FROM staff_login_failures WHERE at<?", (ago(days=30),))
        self.conn.execute("INSERT INTO staff_login_failures (username, address, at) VALUES (?,?,?)", (name, address[:60], now.isoformat()))
        if not recent:
            self.audit("system", "staff_login_failed", {"username": name, "address": address[:60]})

    # ---- signed approval records (audit FM3-039) -------------------------------------------
    APPROVAL_FIELDS = ("approval_id", "kind", "payload", "summary", "requested_by", "requested_at", "status", "decided_by", "decided_at", "note")

    def _approval_mac(self, r) -> str:
        msg = "|".join(f"{len(str(r[f]))}:{r[f]}" for f in self.APPROVAL_FIELDS)
        return hmac.new(self._key, ("approval|" + msg).encode(), hashlib.sha256).hexdigest()

    def _approval_ok(self, r) -> bool:
        return not self._key or hmac.compare_digest(r["mac"] or "", self._approval_mac(r))

    def _sign_old_approvals(self) -> None:
        """Approvals from before signatures are signed once, at the upgrade. The signed staff log remembers it, so removing the
        signatures later cannot make the server sign a changed record."""
        if "mac" in {r[1] for r in self.conn.execute("PRAGMA table_info(approvals)").fetchall()}:
            return
        if self._key and self.conn.execute("SELECT 1 FROM audit_log WHERE action='approvals_signed'").fetchone():
            raise ComplianceError("approvals_unsigned", "the signatures of the approval records were removed. Restore a backup and investigate")
        self.conn.execute("BEGIN IMMEDIATE")
        try:
            self.conn.execute("ALTER TABLE approvals ADD COLUMN mac TEXT")
            rows = self.conn.execute("SELECT * FROM approvals").fetchall()
            if self._key:
                if rows:
                    self.conn.execute("DROP TRIGGER approvals_decide_once")
                    for r in rows:
                        self.conn.execute("UPDATE approvals SET mac=? WHERE approval_id=?", (self._approval_mac(r), r["approval_id"]))
                self.audit("system", "approvals_signed", {"existing": len(rows)})
            self.conn.execute("COMMIT")
        except BaseException:
            self.conn.execute("ROLLBACK")
            raise
        self.conn.executescript(AUDIT_TRIGGERS)

    def _head_mac(self, last_id: int, h: str, cutoff: int) -> str:
        return hmac.new(self._key, f"audithead|{last_id}|{h}|{cutoff}".encode(), hashlib.sha256).hexdigest()

    def _row_hash(self, hv: int, prev: str, ts: str, staff: str, action: str, body: str) -> str:
        msg = f"{prev}|{ts}|{staff}|{action}|{body}"
        if hv == 0:
            return hashlib.sha256(msg.encode()).hexdigest()
        return hmac.new(self._key, ("audit-v1|" + msg).encode(), hashlib.sha256).hexdigest()

    # ---- accounts & sessions -----------------------------------------------------------
    def create_user(self, username: str, password: str, role: str) -> None:
        username = username.strip().lower()
        if role not in ROLES:
            raise ComplianceError("invalid_params", f"role must be one of {', '.join(ROLES)}")
        if len(username) < 3 or len(password) < MIN_PASSWORD:
            raise ComplianceError("weak_credentials", f"username 3+ characters, password {MIN_PASSWORD}+")
        if self.conn.execute("SELECT 1 FROM staff_users WHERE username=?", (username,)).fetchone():
            raise ComplianceError("username_taken")
        salt = secrets.token_hex(16)
        self.conn.execute("INSERT INTO staff_users (username, salt, pw_hash, role, active, created_at) VALUES (?,?,?,?,1,?)",
                          (username, salt, _hash(password, salt), role, self.clock.now().isoformat()))
        self.sign(username)
        self.audit("system", "staff_created", {"username": username, "role": role})

    def set_active(self, username: str, active: bool) -> None:
        self.conn.execute("UPDATE staff_users SET active=? WHERE username=?", (1 if active else 0, username.lower()))
        self.sign(username)
        if not active:
            self.conn.execute("DELETE FROM staff_sessions WHERE username=?", (username.lower(),))
            for r in self.conn.execute("SELECT approval_id FROM approvals WHERE status='pending' AND requested_by=?", (username.lower(),)).fetchall():
                self.close_approval(r["approval_id"], "cancelled", "system", "the account of the person who asked was switched off")    # FM3-089

    def is_disabled(self, username: str) -> bool:
        return bool(self.conn.execute("SELECT 1 FROM staff_users WHERE username=? AND active=0", (username.lower(),)).fetchone())

    def count_admins(self) -> int:
        return int(self.conn.execute("SELECT COUNT(*) FROM staff_users WHERE active=1 AND role='admin'").fetchone()[0])

    def count(self) -> int:
        return int(self.conn.execute("SELECT COUNT(*) FROM staff_users WHERE active=1").fetchone()[0])

    # ---- two-factor sign-in for staff (audit FM2-020) ---------------------------------------
    def _mask(self, username: str, n: int, nonce: str = "") -> bytes:
        """`nonce` is new for every secret. Without one (secrets from before) a replaced secret could be worked out from the old one
        (audit TS4-021); such secrets still work until the next enrolment."""
        return hmac.new(self._key or b"", (f"totp2|{username}|{nonce}" if nonce else f"totp|{username}").encode(), hashlib.sha256).digest()[:n]

    def enroll_mfa(self, username: str) -> dict:
        """Create (or replace) a staff member's authenticator secret. Shown ONCE: give it to them out of band."""
        username = username.strip().lower()
        if not self.conn.execute("SELECT 1 FROM staff_users WHERE username=?", (username,)).fetchone():
            raise ComplianceError("not_found", "no such staff account")
        raw = secrets.token_bytes(20)
        nonce = secrets.token_hex(16)
        stored = nonce + ":" + bytes(a ^ b for a, b in zip(raw, self._mask(username, 20, nonce))).hex()
        self.conn.execute("UPDATE staff_users SET totp_secret=?, totp_last=0 WHERE username=?", (stored, username))
        self.sign(username)
        self.conn.execute("DELETE FROM staff_sessions WHERE username=?", (username,))
        b32 = base64.b32encode(raw).decode()
        return {"secret": b32, "uri": f"otpauth://totp/WINDFALL:{username}?secret={b32}&issuer=WINDFALL&digits=6&period=30"}

    def clear_mfa(self, username: str) -> None:
        """Undo an enrolment nobody confirmed, so the account is not left asking for codes no phone can produce."""
        self.conn.execute("UPDATE staff_users SET totp_secret=NULL, totp_last=0 WHERE username=?", (username.strip().lower(),))
        self.sign(username)

    def confirm_mfa(self, username: str, otp: str) -> bool:
        row = self.conn.execute("SELECT * FROM staff_users WHERE username=?", (username.strip().lower(),)).fetchone()
        return bool(row and row["totp_secret"] and self._check_otp(row, otp))

    def without_mfa(self) -> list[str]:
        return [r[0] for r in self.conn.execute(
            "SELECT username FROM staff_users WHERE active=1 AND totp_secret IS NULL ORDER BY username").fetchall()]

    def _secret(self, row) -> str:
        nonce, _, value = row["totp_secret"].rpartition(":")
        raw = bytes(a ^ b for a, b in zip(bytes.fromhex(value), self._mask(row["username"], 20, nonce)))
        return base64.b32encode(raw).decode()

    def _check_otp(self, row, otp: str | None) -> bool:
        if not otp or not otp.isdigit() or len(otp) != 6:
            return False
        now = int(self.clock.now().timestamp() // 30)
        secret = self._secret(row)
        for step in (now - 1, now, now + 1):                      # one step of clock drift either way
            if step > row["totp_last"] and hmac.compare_digest(totp(secret, step), otp):
                self.conn.execute("UPDATE staff_users SET totp_last=? WHERE username=?", (step, row["username"]))   # a code works once
                return True
        return False

    def count_without_mfa(self) -> int:
        return int(self.conn.execute("SELECT COUNT(*) FROM staff_users WHERE active=1 AND totp_secret IS NULL").fetchone()[0])

    @staticmethod
    def hash_with(password: str, salt: str) -> str:
        return _hash(password, salt)

    def login_salt(self, username: str) -> str:
        """Salt to hash a sign-in attempt with (a fixed one for unknown names, so the work is the same)."""
        row = self.conn.execute("SELECT salt FROM staff_users WHERE username=?", (username.strip().lower(),)).fetchone()
        return row["salt"] if row else "00" * 16

    def login(self, username: str, password: str, otp: str | None = None, digest: str | None = None) -> dict:
        """`digest` is the password already hashed with login_salt(): the API does that slow step outside its request lock."""
        username = username.strip().lower()
        row = self.conn.execute("SELECT * FROM staff_users WHERE username=?", (username,)).fetchone()
        # always do the hash work, so timing does not reveal whether the account exists
        salt = row["salt"] if row else "00" * 16
        ok = hmac.compare_digest(row["pw_hash"] if row else "x" * 64, digest or _hash(password, salt))
        if not row or not ok or not row["active"]:
            raise ComplianceError("bad_credentials", "wrong username or password")
        self._assert_unchanged(row)
        if row["totp_secret"]:
            if not otp:
                raise ComplianceError("mfa_required", "enter the 6-digit code from your authenticator app")
            if not self._check_otp(row, otp):
                raise ComplianceError("bad_credentials", "wrong username, password or code")
        elif self.require_mfa:
            raise ComplianceError("mfa_not_enrolled", "two-factor sign-in is required: ask an admin to run "
                                  "`python tools/create_staff.py --enroll-mfa --username YOU` on the server")
        token = "stf_" + secrets.token_urlsafe(32)
        expires = self.clock.now() + timedelta(hours=SESSION_HOURS)
        self.conn.execute("INSERT INTO staff_sessions VALUES (?,?,?)", (hash_token(token), username, expires.isoformat()))
        self.audit(username, "login", {})
        return {"token": token, "username": username, "role": row["role"], "expires_at": expires.isoformat()}

    def session(self, token: str | None) -> dict:
        from datetime import datetime
        if not token or not token.startswith("stf_"):
            raise ComplianceError("staff_not_logged_in", "staff login required")
        row = self.conn.execute(
            "SELECT s.expires_at, u.* FROM staff_sessions s JOIN staff_users u USING (username) "
            "WHERE s.token_hash=?", (hash_token(token),)).fetchone()
        if not row or not row["active"] or datetime.fromisoformat(row["expires_at"]) < self.clock.now():
            raise ComplianceError("staff_not_logged_in", "session expired, please log in again")
        self._assert_unchanged(row)
        return {"username": row["username"], "role": row["role"]}

    def logout(self, token: str) -> None:
        self.conn.execute("DELETE FROM staff_sessions WHERE token_hash=?", (hash_token(token),))

    @staticmethod
    def allowed(role: str, needed: str) -> bool:
        return RANK.get(role, -1) >= RANK[needed]

    # ---- audit log (hash chained: editing or deleting a row breaks the chain) ---------
    def audit(self, staff: str, action: str, detail: dict) -> None:
        with self._audit_lock:
            # the row and its signed head are one transaction (joined to the caller's if there is one), so a check running at the
            # same moment never sees one without the other, and two processes cannot both extend the same row
            own = not self.conn.in_transaction
            if own:
                self.conn.execute("BEGIN IMMEDIATE")
            try:
                self._append_audit(staff, action, detail)
                if own:
                    self.conn.execute("COMMIT")
            except BaseException:
                if own and self.conn.in_transaction:
                    self.conn.execute("ROLLBACK")
                raise

    def _append_audit(self, staff: str, action: str, detail: dict) -> None:
        last = self.conn.execute("SELECT id, hash FROM audit_log ORDER BY id DESC LIMIT 1").fetchone()
        prev = last["hash"] if last else "GENESIS"
        ts = self.clock.now().isoformat()
        body = json.dumps(detail, sort_keys=True, default=str)
        hv = 1 if self._key else 0
        digest = self._row_hash(hv, prev, ts, staff, action, body)
        cur = self.conn.execute("INSERT INTO audit_log (ts, staff, action, detail, prev_hash, hash, hv) VALUES (?,?,?,?,?,?,?)",
                                (ts, staff, action, body, prev, digest, hv))
        if not hv:
            return
        head = self.conn.execute("SELECT * FROM audit_head WHERE id=1").fetchone()
        # Sign the new end only if the old end was still the one we signed. After a deletion the head is left as it was, so the
        # damage stays visible for good instead of being covered by the next ordinary entry (audit FM3-052).
        if head and head["last_id"] == (last["id"] if last else 0) and (not last or head["hash"] == last["hash"]):
            cutoff = head["legacy_cutoff"]
            self.conn.execute("INSERT OR REPLACE INTO audit_head VALUES (1, ?, ?, ?, ?)",
                              (cur.lastrowid, digest, cutoff, self._head_mac(cur.lastrowid, digest, cutoff)))

    def verify_audit(self, conn=None) -> bool:
        """Chain intact, no row downgraded to the unkeyed format, and the signed head matches the last row (so a deleted tail or an
        emptied log is noticed). A missing head is a failure, not a pass (audit FM3-015). Reads one consistent snapshot."""
        conn = conn or self.conn
        own = not conn.in_transaction
        if own:
            conn.execute("BEGIN")
        try:
            return self._verify_audit(conn)
        finally:
            if own:
                conn.execute("COMMIT")

    def _verify_audit(self, conn) -> bool:
        prev, last_id, last_hv = "GENESIS", 0, 0
        head = conn.execute("SELECT * FROM audit_head WHERE id=1").fetchone() if self._key else None
        if self._key and not head:
            return False
        if self._key and not hmac.compare_digest(head["mac"], self._head_mac(head["last_id"], head["hash"], head["legacy_cutoff"])):
            return False
        for r in conn.execute("SELECT * FROM audit_log ORDER BY id").fetchall():
            if r["hv"] == 1 and not self._key:
                return False
            if self._key and (r["hv"] < last_hv or (head and r["hv"] == 0 and r["id"] > head["legacy_cutoff"])):
                return False
            expect = self._row_hash(r["hv"], prev, r["ts"], r["staff"], r["action"], r["detail"])
            if r["prev_hash"] != prev or r["hash"] != expect:
                return False
            prev, last_id, last_hv = r["hash"], r["id"], r["hv"]
        seq = conn.execute("SELECT seq FROM sqlite_sequence WHERE name='audit_log'").fetchone()
        if last_id != (seq[0] if seq else 0):                 # the newest entries were deleted and an older signed end put back (audit TS4-007)
            return False
        if head and (head["last_id"] != last_id or (last_id and head["hash"] != prev)):
            return False
        return all(self._approval_ok(r) for r in conn.execute("SELECT * FROM approvals").fetchall())

    def audit_rows(self, limit: int = 200) -> list[dict]:
        return [{**dict(r), "detail": json.loads(r["detail"])} for r in self.conn.execute(
            "SELECT id, ts, staff, action, detail FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()]

    # ---- two-person approvals -------------------------------------------------------------
    valid_hours = 72                 # set by Platform from Config: how long a request can be approved (audit FM3-069)

    def expire_approvals(self) -> None:
        limit = (self.clock.now() - timedelta(hours=self.valid_hours)).isoformat()
        for r in self.conn.execute("SELECT approval_id FROM approvals WHERE status='pending' AND requested_at < ?", (limit,)).fetchall():
            self.close_approval(r["approval_id"], "expired", "system", f"not decided within {self.valid_hours} hours")

    def request_approval(self, kind: str, payload: dict, summary: str, by: str) -> dict:
        """The same request by the same person while the first still waits (a double click, a repeated call) is not a second one."""
        same = self.conn.execute("SELECT approval_id, summary FROM approvals WHERE status='pending' AND kind=? AND requested_by=? AND payload=?",
                                 (kind, by, json.dumps(payload))).fetchone()
        if same:
            return {"pending_approval": same["approval_id"], "summary": same["summary"]}
        aid = str(uuid.uuid4())
        rec = {"approval_id": aid, "kind": kind, "payload": json.dumps(payload), "summary": summary, "requested_by": by,
               "requested_at": self.clock.now().isoformat(), "status": "pending", "decided_by": None, "decided_at": None, "note": None}
        rec["mac"] = self._approval_mac(rec) if self._key else None
        self.conn.execute(f"INSERT INTO approvals ({', '.join(rec)}) VALUES ({','.join('?' * len(rec))})", tuple(rec.values()))
        self.audit(by, "approval_requested", {"approval_id": aid, "kind": kind, "summary": summary})
        return {"pending_approval": aid, "summary": summary}

    def get_approval(self, aid: str) -> dict:
        r = self.conn.execute("SELECT * FROM approvals WHERE approval_id=?", (aid,)).fetchone()
        if not r:
            raise ComplianceError("not_found", "no such approval")
        if not self._approval_ok(r):
            raise ComplianceError("approval_changed", "this request was changed outside the application; do not approve it, investigate")
        return {**{k: r[k] for k in self.APPROVAL_FIELDS}, "payload": json.loads(r["payload"])}

    def list_approvals(self, status: str | None = None, limit: int = 100) -> list[dict]:
        """Every request that still waits (oldest first), then the latest `limit` decided ones: a waiting one is never pushed off the list."""
        self.expire_approvals()
        get = lambda where, order, *a: self.conn.execute(f"SELECT * FROM approvals WHERE {where} ORDER BY requested_at {order} LIMIT ?", a).fetchall()
        if status:
            rows = get("status=?", "DESC", status, limit)
        else:
            rows = get("status='pending'", "ASC", 1000) + get("status<>'pending'", "DESC", limit)
        return [{**{k: r[k] for k in self.APPROVAL_FIELDS}, "payload": json.loads(r["payload"])} for r in rows]

    def close_approval(self, aid: str, status: str, by: str, note: str) -> None:
        rec = dict(self.conn.execute("SELECT * FROM approvals WHERE approval_id=?", (aid,)).fetchone())
        rec.update(status=status, decided_by=by, decided_at=self.clock.now().isoformat(), note=note[:300])
        self.conn.execute("UPDATE approvals SET status=?, decided_by=?, decided_at=?, note=?, mac=? WHERE approval_id=?",
                          (status, by, rec["decided_at"], rec["note"], self._approval_mac(rec) if self._key else None, aid))
        self.audit(by, f"approval_{status}", {"approval_id": aid, "note": note[:300]})
