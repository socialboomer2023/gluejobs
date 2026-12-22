"""Consistent online backup of the casino database (audit FM2-006).

    python tools/backup_db.py --data-dir demo-data --out backups/

Uses SQLite's backup API (safe while the server runs), then runs an integrity check on the copy. IMPORTANT: the ledger key
(<data dir>/ledger.key or CASINO_LEDGER_KEY) is NOT copied. Back it up separately, somewhere the database backups cannot reach:
without it the keyed hash chains and the server-seed derivation in a restored database cannot be verified.
"""
from __future__ import annotations

import argparse
import os
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", default=os.environ.get("CASINO_DATA_DIR", "demo-data"))
    ap.add_argument("--out", required=True, help="folder for the backup file")
    a = ap.parse_args()
    src = Path(a.data_dir) / "casino.db"
    if not src.exists():
        raise SystemExit(f"No database at {src}")
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    dest = out / f"casino-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.db"
    s = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    d = sqlite3.connect(dest)
    with d:
        s.backup(d)
    ok = d.execute("PRAGMA integrity_check").fetchone()[0]
    d.close(); s.close()
    if ok != "ok":
        dest.unlink()
        raise SystemExit(f"Integrity check of the copy failed ({ok}); backup discarded.")
    os.chmod(dest, 0o600)
    print(f"Backup written: {dest}  (integrity ok)")
    print("Reminder: back up the ledger key separately from this file.", file=sys.stderr)


if __name__ == "__main__":
    main()
