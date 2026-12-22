"""Is the casino slow on THIS machine? Measures what a player's shots actually cost, without a browser.

    1. start the casino (run_trial.bat), then in another window:
       .venv\\Scripts\\python tools\\lag_probe.py                    (Windows)
       python tools/lag_probe.py --url http://127.0.0.1:8000        (elsewhere)

It prints (a) how long a disk write that is forced to storage takes in your data folder (the casino does about one per shot, and
antivirus or a slow disk makes it expensive), and (b) the round-trip time of 200 shots at the Reef Blaster rate, plus any refusals.
It creates ONE throw-away player named lagprobe-<random>; delete the data folder (reset.bat) to remove it.
"""
from __future__ import annotations

import argparse
import os
import statistics
import sys
import tempfile
import time
import uuid
from pathlib import Path

import httpx


def pct(values: list[float], q: float) -> float:
    s = sorted(values)
    return s[min(len(s) - 1, int(len(s) * q))]


def disk_probe(folder: Path, n: int = 40) -> dict:
    """Time a small write + fsync (what a database commit does) and a plain append (what an event-log write does)."""
    folder.mkdir(parents=True, exist_ok=True)
    f = folder / f"lagprobe-{uuid.uuid4().hex[:8]}.tmp"
    sync, app = [], []
    try:
        with open(f, "ab") as fh:
            for _ in range(n):
                t = time.perf_counter(); fh.write(b"x" * 200); fh.flush(); os.fsync(fh.fileno()); sync.append((time.perf_counter() - t) * 1000)
        for _ in range(n):
            t = time.perf_counter()
            with open(f, "a") as fh:
                fh.write("event\n")
            app.append((time.perf_counter() - t) * 1000)
    finally:
        try:
            f.unlink()
        except OSError:
            pass
    return {"fsync_ms_p50": statistics.median(sync), "fsync_ms_max": max(sync), "append_ms_p50": statistics.median(app), "append_ms_max": max(app)}


def shot_probe(base: str, shots: int, interval: float) -> dict:
    c = httpx.Client(base_url=base, timeout=30)
    cfg = c.get("/api/config").json()
    jurs = cfg.get("jurisdictions", {})
    jname = next((k for k, v in jurs.items() if v.get("model") == "sweepstakes"), next(iter(jurs)))
    body = {"username": "lagprobe-" + uuid.uuid4().hex[:8], "password": "probe-" + uuid.uuid4().hex, "name": "Lag Probe " + "".join(chr(97 + b % 26) for b in uuid.uuid4().bytes), "dob": "1990-01-01",
            "jurisdiction": jname, "state": "TX", "accepted_terms": cfg.get("terms_version")}
    r = c.post("/api/signup", json=body)
    r.raise_for_status()
    h = {"Authorization": "Bearer " + r.json()["token"]}
    sweeps = bool(jurs.get(jname, {}).get("model") == "sweepstakes")
    if not sweeps:
        c.post("/api/deposit", json={"amount": 100_000, "idempotency_key": uuid.uuid4().hex}, headers=h).raise_for_status()
    lat, codes, t0 = [], {}, time.perf_counter()
    for i in range(shots):
        t = time.perf_counter()
        x = c.post("/api/play", json={"game_id": "reef-blaster", "stake": 100, "params": {"target": "clownfish"}, **({"coin": "GC"} if sweeps else {})}, headers=h)
        lat.append((time.perf_counter() - t) * 1000)
        codes[x.status_code] = codes.get(x.status_code, 0) + 1
        time.sleep(max(0.0, interval - (time.perf_counter() - t)))
    return {"shots": shots, "codes": codes, "ms_p50": statistics.median(lat), "ms_p95": pct(lat, .95), "ms_max": max(lat), "seconds": time.perf_counter() - t0}


def verdict(disk: dict | None, shots: dict) -> list[str]:
    out = []
    if disk and disk["fsync_ms_p50"] > 25:
        out.append(f"SLOW DISK COMMITS: a forced write takes {disk['fsync_ms_p50']:.0f} ms (typical SSD: under 5 ms). Every shot waits for one. Put the data folder on an SSD, "
                   "exclude it from antivirus real-time scanning, or ask me to relax the commit mode.")
    if shots["ms_p95"] > 100:
        out.append(f"SLOW SHOTS: 95% of shots take under {shots['ms_p95']:.0f} ms, which is slow enough to make firing stutter (healthy: under 30 ms).")
    if shots["codes"].get(429):
        out.append(f"{shots['codes'][429]} shots were refused by the per-player speed limit (CASINO_PLAYS_PER_MINUTE).")
    if not out:
        out.append("No server-side slowness found: shots complete quickly. If the game still stutters, the cause is in the browser (graphics/CPU).")
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default="http://127.0.0.1:" + os.environ.get("CASINO_PORT", "8000"))
    ap.add_argument("--data-dir", default=os.environ.get("CASINO_DATA_DIR", "demo-data"), help="folder whose disk speed to test")
    ap.add_argument("--shots", type=int, default=200)
    ap.add_argument("--interval", type=float, default=0.19, help="seconds between shots (the game fires every 0.19 s while held)")
    a = ap.parse_args()
    d = disk_probe(Path(a.data_dir))
    print(f"Disk ({Path(a.data_dir).resolve()}): forced write p50 {d['fsync_ms_p50']:.1f} ms, max {d['fsync_ms_max']:.1f} ms | "
          f"log append p50 {d['append_ms_p50']:.2f} ms, max {d['append_ms_max']:.1f} ms")
    try:
        s = shot_probe(a.url, a.shots, a.interval)
    except httpx.HTTPError as e:
        raise SystemExit(f"Could not reach the casino at {a.url}: {e}. Start run_trial.bat first (or pass --url / set CASINO_PORT).")
    print(f"{s['shots']} shots in {s['seconds']:.0f} s: round trip p50 {s['ms_p50']:.1f} ms, p95 {s['ms_p95']:.1f} ms, max {s['ms_max']:.0f} ms, responses {s['codes']}")
    print()
    for line in verdict(d, s):
        print("->", line)


if __name__ == "__main__":
    main()
