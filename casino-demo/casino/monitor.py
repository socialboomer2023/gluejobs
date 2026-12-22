"""Live operations monitoring: request metrics, system health, ledger integrity, per-game return checks and alerts.

Design notes
- Request timings come from the API middleware (`Metrics`), kept in memory for the last 15 minutes.
- Database checks run in a background thread on their OWN read-only connection (SQLite WAL lets readers run
  beside the writer), so a slow check never blocks a player's shot.
- An alert is raised, notified once (webhook and/or email), and a "resolved" note is sent when it clears.
"""
from __future__ import annotations

import json
import math
import os
import shutil
import smtplib
import sqlite3
import threading
import time
import urllib.request
from collections import deque
from email.message import EmailMessage
from pathlib import Path

from .infra import readonly_uri

# Theoretical return of the fixed-maths games (None = not checked: depends on player choices or is simulated).
EXPECTED_RTP = {"dice-over-under": 0.97, "coin-flip": 0.97, "lucky-wheel": 0.96, "fruit-slots": 0.9583,
                "rocket-crash": 0.97, "roulette": 0.973}
SHOOTERS = ("reef-blaster", "sky-ace", "koi-catch")
MIN_ROUNDS_FOR_RTP_CHECK = 3000
RTP_Z_LIMIT = 4.0


class Metrics:
    WINDOW_S = 900

    def __init__(self):
        self._lock = threading.Lock()
        self._events: deque = deque()          # (ts, is_play, service_ms, wait_ms, status)
        self.waiting = 0
        self.started = time.time()

    def record(self, is_play: bool, service_ms: float, wait_ms: float, status: int) -> None:
        now = time.time()
        with self._lock:
            self._events.append((now, is_play, service_ms, wait_ms, status))
            while self._events and now - self._events[0][0] > self.WINDOW_S:
                self._events.popleft()

    def snapshot(self, window_s: int = 300) -> dict:
        now = time.time()
        with self._lock:
            ev = [e for e in self._events if now - e[0] <= window_s]
            waiting = self.waiting
        plays = sorted(e[2] for e in ev if e[1])
        pct = lambda a, q: a[min(len(a) - 1, int(len(a) * q))] if a else 0.0
        errors = sum(1 for e in ev if e[4] >= 500)
        return {
            "window_s": window_s, "requests": len(ev), "plays": len(plays),
            "plays_per_min": round(len(plays) / (window_s / 60), 1),
            "play_ms_avg": round(sum(plays) / len(plays), 1) if plays else 0.0,
            "play_ms_p95": round(pct(plays, 0.95), 1), "play_ms_max": round(plays[-1], 1) if plays else 0.0,
            "queue_wait_ms_avg": round(sum(e[3] for e in ev) / len(ev), 1) if ev else 0.0,
            "errors_5xx": errors, "error_rate": round(errors / len(ev), 4) if ev else 0.0,
            "waiting_now": waiting, "uptime_s": int(now - self.started),
        }


class Notifier:
    """Sends alert text to a Slack-compatible webhook and/or email. Both optional, from environment variables."""

    def __init__(self):
        self.webhook = os.environ.get("CASINO_ALERT_WEBHOOK")
        self.to = os.environ.get("CASINO_ALERT_EMAIL_TO")
        self.smtp = (os.environ.get("CASINO_SMTP_HOST"), int(os.environ.get("CASINO_SMTP_PORT", "587")),
                     os.environ.get("CASINO_SMTP_USER"), os.environ.get("CASINO_SMTP_PASS"),
                     os.environ.get("CASINO_SMTP_FROM"))

    @property
    def configured(self) -> bool:
        return bool(self.webhook or (self.to and self.smtp[0]))

    def send(self, subject: str, text: str) -> None:
        if self.webhook:
            try:
                req = urllib.request.Request(self.webhook, data=json.dumps({"text": f"*{subject}*\n{text}"}).encode(),
                                             headers={"Content-Type": "application/json"})
                urllib.request.urlopen(req, timeout=5).read()
            except Exception as exc:
                print(f"ALERT webhook failed: {exc}", flush=True)
        if self.to and self.smtp[0]:
            try:
                host, port, user, pw, sender = self.smtp
                msg = EmailMessage()
                msg["Subject"], msg["From"], msg["To"] = subject, sender or user or "casino@localhost", self.to
                msg.set_content(text)
                with smtplib.SMTP(host, port, timeout=10) as s:
                    s.starttls()
                    if user:
                        s.login(user, pw or "")
                    s.send_message(msg)
            except Exception as exc:
                print(f"ALERT email failed: {exc}", flush=True)


class HealthMonitor:
    def __init__(self, db_path: Path, data_dir: Path, metrics: Metrics, notifier: Notifier | None = None,
                 get_held=None, ledger_key: bytes | None = None):
        self.ledger_key = ledger_key
        self.db_path, self.data_dir, self.metrics = Path(db_path), Path(data_dir), metrics
        self.notifier = notifier or Notifier()
        self.state: dict = {"checked_at": None, "alerts": [], "system": {}, "ledger": {}, "games": []}
        self._lock = threading.Lock()
        self._active: dict[str, float] = {}      # alert key -> last notified
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._last_chain_check = 0.0
        self._chain = {"broken": [], "checked_at": None}
        self.anchor = None                   # set by Platform: writes the outside record of the ledger's end (audit FM3-048)
        self.anchor_problem = None           # set by Platform: compares the database with the newest outside record
        self.store_problem = None            # set by Platform: why Gold Coin packages cannot be sold, if so

    # ---- lifecycle ------------------------------------------------------------------------------
    def start(self, interval_s: int = 60) -> None:
        if self._thread:
            return
        def loop():
            while not self._stop.is_set():
                try:
                    self.run_once()
                except Exception as exc:                 # monitoring must never take the casino down
                    print(f"monitor error: {exc}", flush=True)
                self._stop.wait(interval_s)
        self._thread = threading.Thread(target=loop, name="health-monitor", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _conn(self) -> sqlite3.Connection:
        c = sqlite3.connect(readonly_uri(self.db_path), uri=True, timeout=10)
        c.row_factory = sqlite3.Row
        return c

    def fresh(self, max_age_s: float = 15.0) -> dict:
        """Latest state, re-checked now if the background run is older than max_age_s (checks are quick: ~50 ms per 100k rounds)."""
        if time.time() - (self.state.get("checked_ts") or 0) > max_age_s:
            self.run_once()
        return self.state

    def chain_status(self) -> list[str]:
        """Accounts with a broken hash chain, from the last full check (re-run if older than 5 minutes)."""
        if time.time() - self._last_chain_check > 300:
            conn = self._conn()
            try:
                self._chain = {"broken": self._verify_chain(conn), "checked_at": time.strftime("%H:%M:%S UTC", time.gmtime())}
                self._last_chain_check = time.time()
            finally:
                conn.close()
        return self._chain["broken"]

    # ---- checks ---------------------------------------------------------------------------------
    def run_once(self) -> dict:
        alerts: list[dict] = []
        add = lambda key, sev, title, detail="": alerts.append({"key": key, "severity": sev, "title": title, "detail": detail})
        conn = self._conn()
        try:
            ledger = self._ledger(conn, add)
            games = self._games(conn, add)
            self._players(conn, add)
            money = self._money(conn)
            held = conn.execute("SELECT COUNT(*) FROM payments WHERE direction='withdrawal' AND status='held'").fetchone()[0]
            cases = conn.execute("SELECT COUNT(*) FROM aml_cases WHERE (status IN ('open','escalated') OR status LIKE 'reported%')").fetchone()[0]
            unmatched = conn.execute("SELECT COUNT(*) FROM psp_events WHERE result='unmatched'").fetchone()[0]
            cutoff = self._ago(600)
            stuck = (conn.execute("SELECT COUNT(*) FROM payments WHERE status IN ('pending','paying','approved') AND created_at < ?", (cutoff,)).fetchone()[0]
                     + conn.execute("SELECT COUNT(*) FROM sweeps_reversals WHERE status='pending' AND created_at < ?", (cutoff,)).fetchone()[0]
                     + conn.execute("SELECT COUNT(*) FROM sweeps_purchases WHERE status='pending' AND created_at < ?", (cutoff,)).fetchone()[0]
                     + conn.execute("SELECT COUNT(*) FROM sweeps_redemptions WHERE status IN ('paying','approved') AND COALESCE(paying_at, decided_at, created_at) < ?", (cutoff,)).fetchone()[0])   # FM2-009
            outbox = conn.execute("SELECT COUNT(*) FROM outbox").fetchone()[0]
        finally:
            conn.close()
        system = self._system()
        m = self.metrics.snapshot(300)
        if system["disk_free_pct"] < 10 or system["disk_free_gb"] < 2:
            add("disk", "critical", "Disk space is low", f"{system['disk_free_gb']} GB free ({system['disk_free_pct']}%)")
        if m["plays"] >= 20 and (m["play_ms_avg"] > 250 or m["play_ms_p95"] > 600):
            add("slow_play", "warning", "Shots are slow",
                f"avg {m['play_ms_avg']} ms, p95 {m['play_ms_p95']} ms over the last 5 minutes (lag builds up above ~120 ms)")
        if m["requests"] >= 50 and m["error_rate"] > 0.02:
            add("errors", "critical", "Server errors are spiking", f"{m['errors_5xx']} errors in {m['requests']} requests (5 min)")
        if m["waiting_now"] > 20:
            add("backlog", "warning", "Requests are queuing", f"{m['waiting_now']} requests are waiting for the server")
        if held:
            add("held", "info", f"{held} withdrawal(s) waiting for review")
        if cases:
            add("aml", "info", f"{cases} open AML case(s)")
        if stuck:
            add("stuck_payments", "warning", f"{stuck} payment(s) stuck in pending/paying for 10+ minutes",
                "Compare with the PSP before retrying; do not pay twice")
        if unmatched:
            add("psp_messages", "warning", f"{unmatched} payment provider message(s) could not be matched", "Look them up with the provider")
        closed = self.store_problem() if self.store_problem else None
        if closed:
            add("store_closed", "warning", "Gold Coin packages are not on sale", closed)
        if outbox > 500:
            add("outbox", "warning", "Event relay is behind", f"{outbox} events queued in the outbox")
        with self._lock:
            self.state = {"checked_ts": time.time(), "checked_at": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()), "alerts": alerts,
                          "system": system, "ledger": ledger, "games": games, "money": money, "metrics": m,
                          "notifications_configured": self.notifier.configured}
        self._notify(alerts)
        return self.state

    @staticmethod
    def _ago(seconds: int) -> str:
        from datetime import datetime, timedelta, timezone
        return (datetime.now(timezone.utc) - timedelta(seconds=seconds)).isoformat()

    def _system(self) -> dict:
        du = shutil.disk_usage(self.data_dir)
        size = lambda p: p.stat().st_size if p.exists() else 0
        lake = sum(f.stat().st_size for f in (self.data_dir / "lake").rglob("*") if f.is_file()) if (self.data_dir / "lake").exists() else 0
        return {"db_mb": round((size(self.db_path) + size(Path(str(self.db_path) + "-wal"))) / 1e6, 1),
                "event_files_mb": round(lake / 1e6, 1), "disk_free_gb": round(du.free / 1e9, 1),
                "disk_free_pct": round(100 * du.free / du.total, 1)}

    def _ledger(self, conn, add) -> dict:
        trial = int(conn.execute("SELECT COALESCE(SUM(amount),0) FROM postings").fetchone()[0])
        drift = [dict(r) for r in conn.execute(
            "SELECT b.account_id, b.balance cached, COALESCE(s.t,0) actual FROM account_balances b "
            "LEFT JOIN (SELECT account_id, SUM(amount) t FROM postings GROUP BY 1) s USING (account_id) "
            "WHERE b.balance != COALESCE(s.t,0) LIMIT 20").fetchall()]
        negative = [dict(r) for r in conn.execute(
            "SELECT account_id, balance FROM account_balances WHERE balance < 0 AND account_id LIKE 'player:%' LIMIT 20").fetchall()]
        # the hash chain is the expensive check: every 5 minutes
        if time.time() - self._last_chain_check > 300:
            self._chain = {"broken": self._verify_chain(conn), "checked_at": time.strftime("%H:%M:%S UTC", time.gmtime())}
            self._last_chain_check = time.time()
            self._copy = self.anchor_problem(conn) if self.anchor_problem else None
            if self.anchor and not self._chain["broken"] and not self._copy:
                try:
                    self.anchor(conn)        # never record a state that does not verify
                except OSError as exc:
                    self._copy = f"the outside record cannot be written: {exc}"
        if getattr(self, "_copy", None):
            add("anchor", "critical", "The database does not match its outside record", self._copy)
        if trial != 0:
            add("trial_balance", "critical", "LEDGER DOES NOT BALANCE", f"postings sum to {trial}, must be 0")
        if drift:
            add("balance_cache", "critical", "Cached balances differ from the ledger", json.dumps(drift[:5]))
        if negative:
            add("negative", "critical", "A player balance is negative", json.dumps(negative[:5]))
        if self._chain["broken"]:
            add("hash_chain", "critical", "Ledger hash chain is broken", ", ".join(self._chain["broken"][:5]))
        return {"trial_balance": trial, "cache_drift": drift, "negative_balances": negative,
                "broken_chains": self._chain["broken"], "chain_checked_at": self._chain["checked_at"]}

    def _verify_chain(self, conn) -> list[str]:
        from .wallet import verify_chains
        return verify_chains(conn, self.ledger_key)

    PLAYER_MIN_ROUNDS = 20            # per-player outcome check (audit FM2-019): a player who has won at least twice what they
    PLAYER_MIN_RETURN = 2.0           # staked, with a meaningful net profit, is listed for review. Aggregate per-game RTP checks
    PLAYER_MIN_PROFIT = 5_000         # cannot see a few hundred accounts that each win a little too much.

    def _players(self, conn, add) -> None:
        rows = conn.execute(
            "SELECT player_id, coin, COUNT(*) n, SUM(stake) st, SUM(payout) po FROM game_rounds GROUP BY player_id, coin "
            "HAVING n >= ? AND po >= ? * st AND po - st >= ? ORDER BY po - st DESC LIMIT 10",
            (self.PLAYER_MIN_ROUNDS, self.PLAYER_MIN_RETURN, self.PLAYER_MIN_PROFIT)).fetchall()
        for r in rows:
            coin = r["coin"] or "cash"
            add(f"player_anomaly:{r['player_id']}:{coin}", "info" if coin == "GC" else "warning",
                f"a player has won {r['po'] / r['st']:.1f}x what they staked ({coin})",
                f"player {r['player_id'][:8]}: {r['n']} rounds, staked {r['st'] / 100:,.2f}, won {r['po'] / 100:,.2f}")

    def _games(self, conn, add) -> list[dict]:
        out = []
        rows = conn.execute(
            "SELECT game_id, COUNT(*) n, SUM(stake) stakes, SUM(payout) payouts, MAX(payout) biggest, "
            "AVG(1.0*payout/stake) mean_r, AVG((1.0*payout/stake)*(1.0*payout/stake)) mean_r2, "
            "AVG(COALESCE(rtp_bp, 9600)) avg_bp FROM game_rounds GROUP BY game_id ORDER BY game_id").fetchall()
        for r in rows:
            gid, n = r["game_id"], r["n"]
            expected = (r["avg_bp"] / 10000) if gid in SHOOTERS else EXPECTED_RTP.get(gid)
            observed = r["payouts"] / r["stakes"] if r["stakes"] else None
            z = None
            if expected is not None and n >= MIN_ROUNDS_FOR_RTP_CHECK:
                var = max(r["mean_r2"] - r["mean_r"] ** 2, 1e-12)
                z = (r["mean_r"] - expected) / math.sqrt(var / n)
                if abs(z) > RTP_Z_LIMIT:
                    add(f"rtp:{gid}", "warning", f"{gid}: return is outside the expected range",
                        f"observed {r['mean_r']:.4f} vs expected {expected:.4f} over {n} rounds (z={z:.1f})")
            # Table-free safety net (audit FM-028): EXPECTED_RTP covers only a few games, so also flag ANY game whose return is
            # significantly ABOVE 100% - the house is losing money on it, whatever its designed return was.
            if n >= MIN_ROUNDS_FOR_RTP_CHECK:
                var1 = max(r["mean_r2"] - r["mean_r"] ** 2, 1e-12)
                z_house = (r["mean_r"] - 1.0) / math.sqrt(var1 / n)
                if z_house > RTP_Z_LIMIT:
                    add(f"house_negative:{gid}", "critical", f"{gid}: players are winning more than they stake",
                        f"observed return {r['mean_r']:.4f} over {n} rounds (z={z_house:.1f} above 100%)")
            out.append({"game_id": gid, "rounds": n, "stakes": r["stakes"], "payouts": r["payouts"],
                        "ggr": r["stakes"] - r["payouts"], "observed_rtp": round(observed, 4) if observed is not None else None,
                        "expected_rtp": round(expected, 4) if expected is not None else None,
                        "z": round(z, 2) if z is not None else None, "biggest_win": r["biggest"],
                        "checked": z is not None})
        return out

    def _money(self, conn) -> dict:
        q = lambda sql: int(conn.execute(sql).fetchone()[0] or 0)
        return {
            "deposits": q("SELECT SUM(amount) FROM payments WHERE direction='deposit' AND status='completed'"),
            "withdrawals_paid": q("SELECT SUM(amount) FROM payments WHERE direction='withdrawal' AND status='paid'"),
            "withdrawals_held": q("SELECT SUM(amount) FROM payments WHERE direction='withdrawal' AND status='held'"),
            "staff_credits": q("SELECT SUM(amount) FROM postings p JOIN transactions t USING (txn_id) "
                               "WHERE t.txn_type='admin_adjustment' AND p.account_id LIKE 'player:%'"),
            "player_liability": q("SELECT SUM(balance) FROM account_balances WHERE account_id LIKE 'player:%:cash' "
                                  "OR account_id LIKE 'player:%:pending_withdrawal'"),
            "stakes": q("SELECT SUM(stake) FROM game_rounds"), "payouts": q("SELECT SUM(payout) FROM game_rounds"),
            "biggest_wins": [dict(r) for r in conn.execute(
                "SELECT round_id, player_id, game_id, stake, payout, created_at FROM game_rounds "
                "ORDER BY payout DESC LIMIT 10").fetchall()],
        }

    # ---- notifications --------------------------------------------------------------------------------
    def _notify(self, alerts: list[dict]) -> None:
        now = time.time()
        current = {a["key"]: a for a in alerts if a["severity"] in ("critical", "warning")}
        for key, a in current.items():
            if key not in self._active or now - self._active[key] > 6 * 3600:
                self._active[key] = now
                self.notifier.send(f"[{a['severity'].upper()}] {a['title']}", a["detail"] or a["title"])
        for key in [k for k in self._active if k not in current]:
            self._active.pop(key)
            self.notifier.send(f"[RESOLVED] {key}", "This alert has cleared.")
