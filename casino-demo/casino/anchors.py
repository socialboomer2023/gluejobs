"""An outside record of the ledger's end, so that putting an OLDER copy of the database back is noticed (audit FM3-048).

Every signed value inside the database is genuine in an old copy too. So the server regularly appends one signed line to a file that
is not part of the database: how many postings and staff log entries existed, and the hash of the last of each. At the next start the
database must still contain exactly those rows.

By default the file is <data dir>/anchors.jsonl. That catches a swapped casino.db, not somebody who can also edit the file: set
CASINO_ANCHOR_FILE to a place the casino's own account can only add to (another machine, or an S3 bucket with Object Lock mounted or
synchronised by a separate job). See README, "Running for real players".
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import threading
from pathlib import Path


class AnchorError(Exception):
    pass


def snapshot(conn) -> dict:
    """The present end of the ledger and of the staff audit log, read in one go."""
    own = not conn.in_transaction
    if own:
        conn.execute("BEGIN")
    try:
        p = conn.execute("SELECT rowid AS n, hash FROM postings ORDER BY rowid DESC LIMIT 1").fetchone()
        a = conn.execute("SELECT id AS n, hash FROM audit_log ORDER BY id DESC LIMIT 1").fetchone()
    finally:
        if own:
            conn.execute("COMMIT")
    return {"rows": p["n"] if p else 0, "hash": p["hash"] if p else "", "audit_rows": a["n"] if a else 0, "audit_hash": a["hash"] if a else ""}


class Anchors:
    def __init__(self, path: Path, key: bytes):
        self.path, self._key, self._lock = Path(path), key, threading.Lock()          # the monitor writes from its own thread

    def _mac(self, rec: dict) -> str:
        body = json.dumps({k: v for k, v in rec.items() if k != "mac"}, sort_keys=True)
        return hmac.new(self._key, ("anchor|" + body).encode(), hashlib.sha256).hexdigest()

    def write(self, conn, now: str, kind: str = "regular") -> dict:
        rec = {"at": now, "kind": kind, **snapshot(conn)}
        rec["mac"] = self._mac(rec)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(rec) + "\n"
        with self._lock, open(self.path, "ab+") as fh:    # append only; start a new line if the last write was cut short
            if fh.tell():
                fh.seek(-1, os.SEEK_END)
                if fh.read(1) != b"\n":
                    line = "\n" + line
            fh.write(line.encode())
            fh.flush()
            os.fsync(fh.fileno())
        return rec

    def last(self) -> dict | None:
        if not self.path.exists():
            return None
        with open(self.path, "rb") as fh:                 # the newest lines only: the file grows for ever
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            fh.seek(max(0, size - 65536))
            lines = [x for x in fh.read().split(b"\n") if x.strip()]
        for i, raw in enumerate(reversed(lines)):
            try:
                rec = json.loads(raw)
            except ValueError:
                if i == 0:
                    continue                              # a crash cut the newest line short: use the one before
                raise AnchorError(f"the anchor file {self.path} has an unreadable line")
            if not isinstance(rec, dict) or not hmac.compare_digest(str(rec.get("mac", "")), self._mac(rec)):
                raise AnchorError(f"the newest anchor in {self.path} is not signed with this ledger key: it was changed, or the key is wrong")
            return rec
        return None

    def problem(self, conn) -> str | None:
        """Why this database does not match the newest anchor, or None when it does."""
        rec = self.last()
        if not rec:
            return None
        for table, col, n, want in (("postings", "rowid", rec["rows"], rec["hash"]), ("audit_log", "id", rec["audit_rows"], rec["audit_hash"])):
            if n:
                row = conn.execute(f"SELECT hash FROM {table} WHERE {col}=?", (n,)).fetchone()
                if not row or row["hash"] != want:
                    return (f"it is older than, or different from, the state recorded at {rec['at']} in {self.path} ({table} entry {n} is "
                            "missing or changed). If you restored a backup, use tools/backup_db.py --restore; otherwise investigate")
        return None
