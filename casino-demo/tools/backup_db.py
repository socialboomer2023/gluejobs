"""Consistent online backup of the casino database, and the way back (audit FM2-006, FM3-003, FM3-058).

    python tools/backup_db.py --data-dir demo-data --out backups/                 (safe while the server runs)
    python tools/backup_db.py --data-dir demo-data --restore backups/casino-X.db  (stop the server first)

BACKUP uses SQLite's backup API on one fixed snapshot, then checks the copy: SQLite's integrity check, and the same number of rows in
every table as the source.
RESTORE keeps the current database in <data dir>/replaced-<time>/ and puts the backup in its place. The next server start sees that it
is a restored copy: it takes a new server seed (so no outcome repeats), signs everybody out and refunds rounds that were open.
Anything that happened after the backup is lost: compare payments with the payment provider before opening to players.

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
    try:
        rows = check(c)
    except (ValueError, sqlite3.Error) as e:
        raise SystemExit(f"Not restored: {e}")
    finally:
        c.close()
    if "backup_info" not in rows:
        raise SystemExit("Not restored: this file was not made by this tool. Make backups with --out, not by copying casino.db.")
    from casino.platform import Platform
    data_dir.mkdir(parents=True, exist_ok=True)
    holder = Platform.__new__(Platform)
    holder.data_dir = data_dir
    lock = holder._acquire_writer_lock()                    # stops here with a message if the server is running
    try:
        new = data_dir / "casino.db.restoring"
        shutil.copyfile(source, new)                        # copy first: if the disk is full, nothing has been touched yet
        old = data_dir / f"replaced-{stamp()}"
        for name in ("casino.db-wal", "casino.db-shm", "casino.db"):
            if (data_dir / name).exists():
                old.mkdir(exist_ok=True)
                os.replace(data_dir / name, old / name)
        os.replace(new, data_dir / "casino.db")
        os.chmod(data_dir / "casino.db", 0o600)
    finally:
        lock.close()
    print(f"Restored {source} ({rows['players']} players). The previous database is in {old}." if old.exists() else f"Restored {source}.")
    print("Next: start the server (it takes a new seed and signs everybody out), then open Back office > Health and check the ledger.")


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
