"""Small security helpers: login rate limiting and token hashing."""
from __future__ import annotations

import hashlib
import threading
import time
from collections import defaultdict, deque

from .compliance import ComplianceError


def hash_token(token: str) -> str:
    """Session tokens are random 256-bit values; only their SHA-256 is stored, so a leaked database
    cannot be used to log in."""
    return hashlib.sha256(token.encode()).hexdigest()


class RateLimiter:
    """Sliding-window counter. `fail(key)` records an event; `check(key)` raises when the window is full.
    In-memory, per process (the app runs as a single process). Production behind several workers
    would keep this in Redis."""

    def __init__(self, max_events: int, window_s: int, code: str = "too_many_attempts"):
        self.max, self.window, self.code = max_events, window_s, code
        self._hits: dict[str, deque] = defaultdict(deque)
        self._lock = threading.Lock()

    def _trim(self, key: str, now: float) -> deque:
        q = self._hits[key]
        while q and now - q[0] > self.window:
            q.popleft()
        return q

    def check(self, key: str, max_events: int | None = None) -> None:
        with self._lock:
            now = time.monotonic()
            q = self._trim(key, now)
            if len(q) >= (max_events or self.max):
                wait = int(self.window - (now - q[0])) + 1
                raise ComplianceError(self.code, f"too many attempts, try again in {wait // 60 + 1} minute(s)")

    def fail(self, key: str) -> None:
        with self._lock:
            now = time.monotonic()
            self._trim(key, now).append(now)
            if len(self._hits) > 5_000:                        # bound memory: forget keys whose window has fully expired
                for k in [k for k, v in self._hits.items() if not v or now - v[-1] > self.window][:10_000]:
                    self._hits.pop(k, None)

    def undo(self, key: str) -> None:
        """Take back the latest event. Attempts are counted before the slow password check and refunded when it succeeds, so
        parallel guesses cannot all pass the check before the first failure is recorded (audit FM3-006)."""
        with self._lock:
            q = self._hits.get(key)
            if q:
                q.pop()

    def reset(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)
