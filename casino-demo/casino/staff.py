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

import hashlib
import hmac
import json
import secrets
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


def _hash(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), ITERATIONS).hex()


class StaffService:
    def __init__(self, conn, clock):
        self.conn, self.clock = conn, clock
        self._audit_lock = threading.Lock()
        conn.executescript(SCHEMA)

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
        self.conn.execute("INSERT INTO staff_users VALUES (?,?,?,?,1,?)",
                          (username, salt, _hash(password, salt), role, self.clock.now().isoformat()))
        self.audit("system", "staff_created", {"username": username, "role": role})

    def set_active(self, username: str, active: bool) -> None:
        self.conn.execute("UPDATE staff_users SET active=? WHERE username=?", (1 if active else 0, username.lower()))
        if not active:
            self.conn.execute("DELETE FROM staff_sessions WHERE username=?", (username.lower(),))

    def count(self) -> int:
        return int(self.conn.execute("SELECT COUNT(*) FROM staff_users WHERE active=1").fetchone()[0])

    def login(self, username: str, password: str) -> dict:
        username = username.strip().lower()
        row = self.conn.execute("SELECT * FROM staff_users WHERE username=?", (username,)).fetchone()
        # always do the hash work, so timing does not reveal whether the account exists
        salt = row["salt"] if row else "00" * 16
        ok = hmac.compare_digest(row["pw_hash"] if row else "x" * 64, _hash(password, salt))
        if not row or not ok or not row["active"]:
            raise ComplianceError("bad_credentials", "wrong username or password")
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
            "SELECT s.username, s.expires_at, u.role, u.active FROM staff_sessions s JOIN staff_users u USING (username) "
            "WHERE s.token_hash=?", (hash_token(token),)).fetchone()
        if not row or not row["active"] or datetime.fromisoformat(row["expires_at"]) < self.clock.now():
            raise ComplianceError("staff_not_logged_in", "session expired, please log in again")
        return {"username": row["username"], "role": row["role"]}

    def logout(self, token: str) -> None:
        self.conn.execute("DELETE FROM staff_sessions WHERE token_hash=?", (hash_token(token),))

    @staticmethod
    def allowed(role: str, needed: str) -> bool:
        return RANK.get(role, -1) >= RANK[needed]

    # ---- audit log (hash chained: editing or deleting a row breaks the chain) ---------
    def audit(self, staff: str, action: str, detail: dict) -> None:
        with self._audit_lock:
            last = self.conn.execute("SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1").fetchone()
            prev = last["hash"] if last else "GENESIS"
            ts = self.clock.now().isoformat()
            body = json.dumps(detail, sort_keys=True, default=str)
            digest = hashlib.sha256(f"{prev}|{ts}|{staff}|{action}|{body}".encode()).hexdigest()
            self.conn.execute("INSERT INTO audit_log (ts, staff, action, detail, prev_hash, hash) VALUES (?,?,?,?,?,?)",
                              (ts, staff, action, body, prev, digest))

    def verify_audit(self) -> bool:
        prev = "GENESIS"
        for r in self.conn.execute("SELECT * FROM audit_log ORDER BY id").fetchall():
            expect = hashlib.sha256(f"{prev}|{r['ts']}|{r['staff']}|{r['action']}|{r['detail']}".encode()).hexdigest()
            if r["prev_hash"] != prev or r["hash"] != expect:
                return False
            prev = r["hash"]
        return True

    def audit_rows(self, limit: int = 200) -> list[dict]:
        return [{**dict(r), "detail": json.loads(r["detail"])} for r in self.conn.execute(
            "SELECT id, ts, staff, action, detail FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()]

    # ---- two-person approvals -------------------------------------------------------------
    def request_approval(self, kind: str, payload: dict, summary: str, by: str) -> dict:
        aid = str(uuid.uuid4())
        self.conn.execute("INSERT INTO approvals VALUES (?,?,?,?,?,?,'pending',NULL,NULL,NULL)",
                          (aid, kind, json.dumps(payload), summary, by, self.clock.now().isoformat()))
        self.audit(by, "approval_requested", {"approval_id": aid, "kind": kind, "summary": summary})
        return {"pending_approval": aid, "summary": summary}

    def get_approval(self, aid: str) -> dict:
        r = self.conn.execute("SELECT * FROM approvals WHERE approval_id=?", (aid,)).fetchone()
        if not r:
            raise ComplianceError("not_found", "no such approval")
        return {**dict(r), "payload": json.loads(r["payload"])}

    def list_approvals(self, status: str | None = None, limit: int = 100) -> list[dict]:
        sql, args = "SELECT * FROM approvals", []
        if status:
            sql += " WHERE status=?"; args.append(status)
        sql += " ORDER BY requested_at DESC LIMIT ?"; args.append(limit)
        return [{**dict(r), "payload": json.loads(r["payload"])} for r in self.conn.execute(sql, args).fetchall()]

    def close_approval(self, aid: str, status: str, by: str, note: str) -> None:
        self.conn.execute("UPDATE approvals SET status=?, decided_by=?, decided_at=?, note=? WHERE approval_id=?",
                          (status, by, self.clock.now().isoformat(), note[:300], aid))
        self.audit(by, f"approval_{status}", {"approval_id": aid, "note": note[:300]})
