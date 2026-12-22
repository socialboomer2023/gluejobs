"""Accounts and sessions for the web UI.

Passwords are stored as PBKDF2-SHA256 hashes with a per-user salt. Sessions are random bearer
tokens with an expiry; only their SHA-256 is stored. Production would use a managed identity service (e.g. Cognito) with MFA.
"""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from datetime import timedelta

from .compliance import ComplianceError
from .security import hash_token

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    username  TEXT PRIMARY KEY,
    player_id TEXT NOT NULL UNIQUE,
    salt      TEXT NOT NULL,
    pw_hash   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    player_id  TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
"""
ITERATIONS = 600_000            # for new passwords; older accounts keep their stored count until their next login
LEGACY_ITERATIONS = 200_000
SESSION_HOURS = 12
MIN_PASSWORD = 10


def _hash(password: str, salt: str, iters: int = ITERATIONS) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), iters).hex()


USERNAME_RE = re.compile(r"[a-z0-9._-]{3,32}")


def validate_credentials(username: str, password: str) -> None:
    """The same rules create_user enforces, usable BEFORE anything is created (audit FM2-021)."""
    u = username.strip().lower()
    if len(u) < 3 or len(password) < MIN_PASSWORD:
        raise ComplianceError("weak_credentials", f"username needs 3+ characters, password {MIN_PASSWORD}+")
    if not USERNAME_RE.fullmatch(u):
        raise ComplianceError("weak_credentials", "username may use only letters, digits, '.', '_' and '-' (3-32 characters)")


class AuthService:
    def __init__(self, conn, clock):
        self.conn, self.clock = conn, clock
        conn.executescript(SCHEMA)
        if "iters" not in {r[1] for r in conn.execute("PRAGMA table_info(users)").fetchall()}:
            conn.execute(f"ALTER TABLE users ADD COLUMN iters INTEGER NOT NULL DEFAULT {LEGACY_ITERATIONS}")

    MAX_SESSIONS = 10                       # per player; the oldest is dropped, so repeated logins cannot pile up rows

    @staticmethod
    def hash_new(password: str) -> tuple[str, str]:
        """(salt, hash) for a new password. Slow on purpose: the API calls it outside its request lock (audit FM3-006)."""
        salt = secrets.token_hex(16)
        return salt, _hash(password, salt)

    @staticmethod
    def hash_with(password: str, salt: str, iters: int) -> str:
        return _hash(password, salt, iters)

    def login_params(self, username: str) -> tuple[str, int]:
        """Salt and iteration count for a login attempt; fixed values for an unknown name, so the work is the same (FM-032)."""
        row = self.conn.execute("SELECT salt, iters FROM users WHERE username=?", (username.strip().lower(),)).fetchone()
        return (row["salt"], row["iters"]) if row else ("00" * 16, ITERATIONS)

    def password_params(self, player_id: str) -> tuple[str, int]:
        row = self.conn.execute("SELECT salt, iters FROM users WHERE player_id=?", (player_id,)).fetchone()
        return (row["salt"], row["iters"]) if row else ("00" * 16, ITERATIONS)

    def create_user(self, username: str, password: str, player_id: str, hashed: tuple[str, str] | None = None) -> None:
        username = username.strip().lower()
        if len(username) < 3 or len(password) < MIN_PASSWORD:
            raise ComplianceError("weak_credentials", f"username needs 3+ characters, password {MIN_PASSWORD}+")
        if not USERNAME_RE.fullmatch(username):      # defence in depth against HTML/JS injection (audit FM-003)
            raise ComplianceError("weak_credentials", "username may use only letters, digits, '.', '_' and '-' (3-32 characters)")
        if self.conn.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
            raise ComplianceError("username_taken")
        salt, pw_hash = hashed or self.hash_new(password)
        self.conn.execute("INSERT INTO users (username, player_id, salt, pw_hash, iters) VALUES (?,?,?,?,?)",
                          (username, player_id, salt, pw_hash, ITERATIONS))

    def username_free(self, username: str) -> bool:
        return not self.conn.execute("SELECT 1 FROM users WHERE username=?", (username.strip().lower(),)).fetchone()

    def login(self, username: str, password: str, digest: str | None = None) -> str:
        row = self.conn.execute("SELECT * FROM users WHERE username=?", (username.strip().lower(),)).fetchone()
        # always do the hash work, so response time does not reveal whether the username exists (audit FM-032)
        iters = row["iters"] if row else ITERATIONS
        ok = hmac.compare_digest(row["pw_hash"] if row else "x" * 64, digest or _hash(password, row["salt"] if row else "00" * 16, iters))
        if not row or not ok:
            raise ComplianceError("bad_credentials", "wrong username or password")
        if iters < ITERATIONS:              # upgrade an old hash while we hold the plaintext
            salt = secrets.token_hex(16)
            self.conn.execute("UPDATE users SET salt=?, pw_hash=?, iters=? WHERE username=?",
                              (salt, _hash(password, salt), ITERATIONS, row["username"]))
        return self.open_session(row["player_id"])

    def open_session(self, player_id: str) -> str:
        token = secrets.token_urlsafe(32)
        expires = self.clock.now() + timedelta(hours=SESSION_HOURS)
        # only the SHA-256 of the token is stored: a leaked database cannot be used to log in
        self.conn.execute("DELETE FROM sessions WHERE expires_at < ?", (self.clock.now().isoformat(),))
        self.conn.execute("INSERT INTO sessions VALUES (?,?,?)", (hash_token(token), player_id, expires.isoformat()))
        self.conn.execute("DELETE FROM sessions WHERE player_id=? AND rowid NOT IN "
                          "(SELECT rowid FROM sessions WHERE player_id=? ORDER BY rowid DESC LIMIT ?)", (player_id, player_id, self.MAX_SESSIONS))
        return token

    def player_for(self, token: str | None) -> str:
        from datetime import datetime

        if not token:
            raise ComplianceError("not_logged_in")
        row = self.conn.execute("SELECT * FROM sessions WHERE token=?", (hash_token(token),)).fetchone()
        if not row or datetime.fromisoformat(row["expires_at"]) < self.clock.now():
            raise ComplianceError("not_logged_in", "session expired, please log in again")
        return row["player_id"]

    def logout(self, token: str) -> None:
        self.conn.execute("DELETE FROM sessions WHERE token=?", (hash_token(token),))

    def logout_everywhere(self, player_id: str, keep_token: str | None = None) -> int:
        """Revoke every session of a player (optionally keeping the current one). Audit FM-043."""
        keep = hash_token(keep_token) if keep_token else ""
        return self.conn.execute("DELETE FROM sessions WHERE player_id=? AND token != ?", (player_id, keep)).rowcount

    def confirm_password(self, player_id: str, digest: str) -> None:
        row = self.conn.execute("SELECT pw_hash FROM users WHERE player_id=?", (player_id,)).fetchone()
        if not row or not hmac.compare_digest(row["pw_hash"], digest):
            raise ComplianceError("bad_credentials", "wrong password")

    def change_password(self, player_id: str, old: str, new: str, keep_token: str | None = None,
                        old_digest: str | None = None, hashed: tuple[str, str] | None = None) -> int:
        """Verify the old password, set the new one, and revoke every other session. Returns the number revoked."""
        row = self.conn.execute("SELECT * FROM users WHERE player_id=?", (player_id,)).fetchone()
        if not row or not hmac.compare_digest(row["pw_hash"], old_digest or _hash(old, row["salt"], row["iters"])):
            raise ComplianceError("bad_credentials", "wrong username or password")
        if len(new) < MIN_PASSWORD:
            raise ComplianceError("weak_credentials", f"password {MIN_PASSWORD}+ characters")
        if new == old:
            raise ComplianceError("weak_credentials", "choose a different password")
        salt, pw_hash = hashed or self.hash_new(new)
        self.conn.execute("UPDATE users SET salt=?, pw_hash=?, iters=? WHERE player_id=?", (salt, pw_hash, ITERATIONS, player_id))
        return self.logout_everywhere(player_id, keep_token)
