"""Consistent online backup of the casino database, and the way back (audit FM2-006, FM3-003, FM3-058).

    python tools/backup_db.py --data-dir demo-data --out backups/                 (safe while the server runs)
    python tools/backup_db.py --data-dir demo-data --restore backups/casino-X.db  (stop the server first)

BACKUP uses SQLite's backup API on one fixed snapshot, then checks the copy: SQLite's integrity check, and the same number of rows in
every table as the source.
RESTORE keeps the current database in <data dir>/replaced-<time>/ and puts the backup in its place. The next server start sees that it
is a restored copy: it takes a new server seed (so no outcome repeats), signs everybody out and refunds rounds that were open. It reads
the replaced database and brings back what protects somebody (exclusions, suspensions, limits, closed accounts, cases, switched-off staff)
and every payment made since the backup, whose outcome the payment provider then decides. Play since the backup is lost. Nothing can be
played or paid until an admin has checked it and opened the casino again: Back office > Overview > After the restore.

IMPORTANT: the ledger key (<data dir>/ledger.key or CASINO_LEDGER_KEY) is NOT copied. Back it up separately, somewhere the database
backups cannot reach: without it a restored database is refused.
"""
from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from casino.infra import readonly_uri          # noqa: E402

NEEDED = {"accounts", "transactions", "postings", "players", "game_rounds", "server_seeds"}


def stamp() -> str:
    return f"{datetime.now(timezone.utc):%Y%m%dT%H%M%S%f}Z"


def ledger_key(data_dir: Path) -> bytes | None:
    env, path = os.environ.get("CASINO_LEDGER_KEY", "").strip(), data_dir / "ledger.key"
    return env.encode() if env else path.read_text().strip().encode() if path.exists() else None


def sign_mark(conn, key: bytes | None) -> None:
    """The mark is signed with the ledger key: writing one into an old copy of casino.db by hand does not make it a backup."""
    from casino.platform import backup_mac
    have = {r[1] for r in conn.execute("PRAGMA table_info(backup_info)")}
    for col in {"previous", "mac"} - have:
        conn.execute(f"ALTER TABLE backup_info ADD COLUMN {col} TEXT")
    created, previous = conn.execute("SELECT created_at, previous FROM backup_info").fetchone()
    conn.execute("UPDATE backup_info SET mac=?", (backup_mac(key, created, previous) if key else None,))


def counts(conn) -> dict:
    names = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
    return {n: conn.execute(f'SELECT COUNT(*) FROM "{n}"').fetchone()[0] for n in names}


def check(conn) -> dict:
    ok = conn.execute("PRAGMA integrity_check").fetchone()[0]
    if ok != "ok":
        raise ValueError(f"integrity check failed ({ok})")
    c = counts(conn)
    if NEEDED - set(c):
        raise ValueError("this is not a casino database (missing: " + ", ".join(sorted(NEEDED - set(c))) + ")")
    return c


def backup(data_dir: Path, out: Path) -> Path:
    src = data_dir / "casino.db"
    if not src.exists():
        raise SystemExit(f"No database at {src}")
    out.mkdir(parents=True, exist_ok=True)
    dest = out / f"casino-{stamp()}.db"
    s = sqlite3.connect(readonly_uri(src), uri=True, isolation_level=None, timeout=10)
    d = sqlite3.connect(dest, isolation_level=None)
    try:
        s.execute("BEGIN")                                  # one snapshot for the copy and the comparison
        want = counts(s)
        s.backup(d)
        have = check(d)
        if have != want:
            raise ValueError("the copy does not have the same rows as the source")
        d.execute("PRAGMA journal_mode=DELETE")             # a single, self-contained file
        d.execute("CREATE TABLE backup_info (created_at TEXT NOT NULL)")        # tells the server that this is a copy
        d.execute("INSERT INTO backup_info VALUES (?)", (datetime.now(timezone.utc).isoformat(),))
        sign_mark(d, ledger_key(data_dir))
    except (ValueError, sqlite3.Error) as e:
        d.close(); s.close()
        dest.unlink(missing_ok=True)
        raise SystemExit(f"Backup FAILED and discarded: {e}")
    d.close(); s.close()
    os.chmod(dest, 0o600)
    print(f"Backup written: {dest}  (integrity ok, {sum(want.values())} rows in {len(want)} tables, {want['players']} players)")
    print("Reminder: back up the ledger key separately from this file.", file=sys.stderr)
    return dest


def restore(data_dir: Path, source: Path) -> None:
    if not source.is_file():
        raise SystemExit(f"No backup file at {source}")
    c = sqlite3.connect(readonly_uri(source), uri=True)
    key, mark = ledger_key(data_dir), None
    try:
        rows = check(c)
        if "backup_info" in rows and "mac" in {r[1] for r in c.execute("PRAGMA table_info(backup_info)")}:
            mark = c.execute("SELECT created_at, previous, mac FROM backup_info").fetchone()
    except (ValueError, sqlite3.Error) as e:
        raise SystemExit(f"Not restored: {e}")
    finally:
        c.close()
    if "backup_info" not in rows:
        raise SystemExit("Not restored: this file was not made by this tool. Make backups with --out, not by copying casino.db.")
    from casino.platform import Platform, backup_mac
    if key and mark and mark[2] != backup_mac(key, mark[0], mark[1]):
        raise SystemExit("Not restored: this backup was not made with the ledger key of this casino. Put the right key in place first "
                         "(ledger.key or CASINO_LEDGER_KEY).")
    if not mark:
        print("Note: this backup was made by an earlier version and is not signed. Make sure that it is really yours.")
    data_dir.mkdir(parents=True, exist_ok=True)
    holder = Platform.__new__(Platform)
    holder.data_dir = data_dir
    lock = holder._acquire_writer_lock()                    # stops here with a message if the server is running
    try:
        new = data_dir / "casino.db.restoring"
        shutil.copyfile(source, new)                        # copy first: if the disk is full, nothing has been touched yet
        old = data_dir / f"replaced-{stamp()}"
        n = sqlite3.connect(new, isolation_level=None)
        try:
            sign_mark(n, key)
            if (data_dir / "casino.db").exists():           # the first start reads what happened since the backup from the replaced database
                n.execute("UPDATE backup_info SET previous=?", (str((old / "casino.db").resolve()),))
                sign_mark(n, key)
        finally:
            n.close()
        for name in ("casino.db-wal", "casino.db-shm", "casino.db"):
            if (data_dir / name).exists():
                old.mkdir(exist_ok=True)
                os.replace(data_dir / name, old / name)
        os.replace(new, data_dir / "casino.db")
        os.chmod(data_dir / "casino.db", 0o600)
    finally:
        lock.close()
    print(f"Restored {source} ({rows['players']} players). The previous database is in {old}." if old.exists() else f"Restored {source}.")
    print("Next: start the server (it takes a new seed and signs everybody out), then open Back office > Overview > After the restore.\n"
          "Play, purchases and payouts stay closed until that check is done. Keep the replaced database until then.")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", default=os.environ.get("CASINO_DATA_DIR", "demo-data"))
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--out", help="folder for the backup file")
    g.add_argument("--restore", metavar="FILE", help="put this backup in place of the current database")
    a = ap.parse_args()
    if a.restore:
        restore(Path(a.data_dir), Path(a.restore))
    else:
        backup(Path(a.data_dir), Path(a.out))


if __name__ == "__main__":
    main()
