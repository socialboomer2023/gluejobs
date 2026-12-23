"""Infrastructure stand-ins for the local demo.

Local            -> AWS target
SQLite           -> Aurora PostgreSQL (one database per service)
EventBus (JSONL) -> Kafka on Amazon MSK + S3 sink connector into the bronze landing zone
Clock            -> system time (injectable so the simulator can play out several days)
"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path


class Clock:
    """Simulated clock. Real deployments use wall-clock UTC."""

    def __init__(self, start: datetime | None = None):
        self._now = start or datetime(2026, 1, 1, 9, 0, tzinfo=timezone.utc)
        self._lock = threading.Lock()

    def now(self) -> datetime:
        return self._now

    def advance(self, **kwargs) -> datetime:
        with self._lock:
            self._now = self._now + timedelta(**kwargs)
            return self._now

    def set(self, when: datetime) -> None:
        self._now = when


class RealClock(Clock):
    """Wall-clock UTC, used when people play through the UI."""

    def now(self) -> datetime:
        return datetime.now(timezone.utc)

    def advance(self, **kwargs) -> datetime:
        raise RuntimeError("cannot advance the real clock")


class EventBus:
    """Append-only event log, one JSONL file per topic per event date.

    Mirrors what an MSK -> S3 sink writes: s3://lake/landing/<topic>/event_date=YYYY-MM-DD/*.jsonl
    `duplicate_every` simulates at-least-once delivery so the ETL dedupe is exercised.
    """

    def __init__(self, lake_root: Path, clock: Clock, duplicate_every: int = 0):
        self.root = Path(lake_root) / "landing"
        self.clock = clock
        self.duplicate_every = duplicate_every
        self._count = 0
        self._lock = threading.Lock()

    def publish(self, topic: str, payload: dict, event_id: str | None = None, at: str | None = None) -> dict:
        """`at` is when it happened. An event that could be written only later still belongs to that day in the reports (audit TS4-014)."""
        now = datetime.fromisoformat(at) if at else self.clock.now()
        event = {
            "event_id": event_id or str(uuid.uuid4()),
            "topic": topic,
            "event_ts": now.isoformat(),
            "payload": payload,
        }
        path = self.root / topic / f"event_date={now.date().isoformat()}" / "part-0000.jsonl"
        line = json.dumps(event, sort_keys=True) + "\n"
        with self._lock:
            path.parent.mkdir(parents=True, exist_ok=True)
            self._count += 1
            if self.duplicate_every and self._count % self.duplicate_every == 0:
                line += line  # redelivery of the same event_id
            self._append(path, line.encode())
        return event


    @staticmethod
    def _append(path: Path, data: bytes) -> None:
        """Append whole lines only. A write cut short (full disk, crash) used to leave half a line that merged with the next event
        and made the pipeline fail for good (audit FM3-053). The half-written event is still in the outbox and is sent again, so
        cutting the file back to its last complete line loses nothing."""
        with open(path, "ab+", buffering=0) as fh:
            end = fh.seek(0, 2)
            if end:
                fh.seek(end - 1)
                if fh.read(1) != b"\n":
                    pos, keep = end, 0
                    while pos > 0:
                        start = max(0, pos - 65536)
                        fh.seek(start)
                        cut = fh.read(pos - start).rfind(b"\n")
                        if cut >= 0:
                            keep = start + cut + 1
                            break
                        pos = start
                    fh.truncate(keep)
                    end = keep
            try:
                done = 0
                while done < len(data):
                    done += fh.write(data[done:]) or 0
            except OSError:
                try:
                    fh.truncate(end)
                except OSError:
                    pass                      # repaired by the check above on the next append
                raise


def readonly_uri(db_path: Path) -> str:
    """SQLite address that opens a file read-only. The path must be escaped: with a '#', '%' or '?' in a folder name SQLite opened a
    different, empty file and reported no error (audit FM3-058)."""
    return Path(db_path).resolve().as_uri() + "?mode=ro"


def connect(db_path: Path) -> sqlite3.Connection:
    if os.name == "posix":                            # readable by the casino's own account only; the -wal file gets the same rights (EV4-028)
        os.close(os.open(db_path, os.O_RDWR | os.O_CREAT, 0o600))
        try:
            os.chmod(db_path, 0o600)
        except PermissionError:
            pass                                      # the file belongs to another account
    conn = sqlite3.connect(str(db_path), check_same_thread=False, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA recursive_triggers=ON")     # INSERT OR REPLACE must run the append-only delete triggers too (audit FM3-039)
    return conn


def load_jurisdictions(path: Path) -> dict:
    data = json.loads(Path(path).read_text())
    return {k: v for k, v in data.items() if not k.startswith("_")}
