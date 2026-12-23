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
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path

from . import returns
from .infra import readonly_uri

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
        self.audit_ok = None                 # set by Platform: does the staff log verify, read through the given connection
        self.ledger_end = None               # set by Platform: (row, hash) of the last posting committed by this process
        self.records_changed = None          # set by Platform: staff and payout accounts whose signature is wrong
        self._changed: list[str] = []
        self._seen: dict | None = None       # the end of the ledger and of the staff log at the last check
        self.settings = None                 # set by Platform: the sweepstakes settings
        self.now = lambda: datetime.now(timezone.utc)        # set by Platform: the clock the records are written with
        self._audit = True
        self._run = threading.Lock()         # one check at a time, whoever asks for it
        self.restore_hold = None             # set by Platform: the record of a restore that nobody has checked yet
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
            self.run_once(notify=False)       # somebody looking at the page never sends (or waits for) an email (audit FM3-083)
        return self.state

    def _own(self, fn):
        """Run a check on a connection of our own, so that it does not hold up the players (audit FM3-038)."""
        with self._run:
            conn = self._conn()
            try:
                return fn(conn)
            finally:
                conn.close()

    def ledger_now(self) -> dict:
        """The full check of the ledger, at this moment."""
        return self._own(lambda c: {"trial_balance": self._trial(c), "broken_chains": self._verify_chain(c)})

    def ledger_recent(self) -> dict:
        """The trial balance at this moment; the hash chains from the last full check (at most 5 minutes old)."""
        return {"trial_balance": self._own(self._trial), "broken_chains": self.chain_status()}

    def audit_now(self) -> bool:
        return self._own(self.audit_ok)

    @staticmethod
    def _trial(conn) -> int:
        return int(conn.execute("SELECT COALESCE(SUM(amount),0) FROM postings").fetchone()[0])

    def chain_status(self) -> list[str]:
        """Accounts with a broken hash chain, from the last full check (re-run if older than 5 minutes)."""
        if time.time() - self._last_chain_check > 300:
            self._own(self._integrity)
        return self._chain["broken"]

    def _integrity(self, conn) -> None:
        """The expensive checks, always all together: whoever asks for one of them must not put off the others (audit EV4-007)."""
        self._chain = {"broken": self._verify_chain(conn), "checked_at": time.strftime("%H:%M:%S UTC", time.gmtime())}
        self._last_chain_check = time.time()
        self._copy = self.anchor_problem(conn) if self.anchor_problem else None
        self._audit = self.audit_ok(conn) if self.audit_ok else True
        self._changed = (self.records_changed(conn) if self.records_changed else []) + self._unbooked(conn)
        if self.anchor and self._audit and not self._chain["broken"] and not self._copy:
            try:
                self.anchor(conn)        # never record a state that does not verify
            except OSError as exc:
                self._copy = f"the outside record cannot be written: {exc}"

    @staticmethod
    def _unbooked(conn) -> list[str]:
        """Records that say money moved although the ledger has no such entry, and more play than the ledger shows (audit TS4-007, TS4-008)."""
        out = []
        for what, table, key, prefix, where in (
                ("prize request", "sweeps_redemptions", "redemption_id", "redeem-req:", "1"),
                ("purchase", "sweeps_purchases", "purchase_id", "buy:", "r.status NOT IN ('pending','failed')"),
                ("withdrawal", "payments", "payment_id", "wdr-req:", "r.direction='withdrawal'"),
                ("deposit", "payments", "payment_id", "dep:", "r.direction='deposit' AND r.status='completed'")):
            out += [f"{what} {r[0]} has no ledger entry" for r in conn.execute(
                f"SELECT r.{key} FROM {table} r WHERE {where} AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.idempotency_key=? || r.{key}) LIMIT 5", (prefix,))]
        out += [f"player {r[0]} is credited with more play than the ledger shows" for r in conn.execute(
            "SELECT s.player_id FROM coin_state s LEFT JOIN (SELECT t.player_id, -SUM(p.amount) n FROM transactions t JOIN postings p USING (txn_id) "
            "WHERE t.txn_type='bet' AND t.currency='SC' AND p.account_id LIKE 'player:%' GROUP BY 1) b USING (player_id) WHERE s.sc_wagered > COALESCE(b.n,0) LIMIT 5")]
        return out

    def _tail(self, conn) -> str | None:
        """Entries that were there a moment ago must still be there. Between two outside records only this sees a deleted end (audit TS4-007)."""
        from .anchors import snapshot
        end, seen = self.ledger_end() if self.ledger_end else None, self._seen
        for table, col, n, want in ([("postings", "rowid", *end)] if end else []) + ([("postings", "rowid", seen["rows"], seen["hash"]),
                                    ("audit_log", "id", seen["audit_rows"], seen["audit_hash"])] if seen else []):
            row = conn.execute(f"SELECT hash FROM {table} WHERE {col}=?", (n,)).fetchone() if n else None
            if n and (not row or row["hash"] != want):
                return f"{table} entry {n}, written by this server, is missing or changed"
        self._seen = snapshot(conn)
        return None

    # ---- checks ---------------------------------------------------------------------------------
    def run_once(self, notify: bool = True) -> dict:
        with self._run:
            alerts = self._check()
            if notify:
                self._notify(alerts)
        return self.state

    def _check(self) -> list[dict]:
        alerts: list[dict] = []
        add = lambda key, sev, title, detail="": alerts.append({"key": key, "severity": sev, "title": title, "detail": detail})
        conn = self._conn()
        try:
            ledger = self._ledger(conn, add)
            games = self._games(conn, add)
            self._players(conn, add)
            self._jackpots(conn, add)
            self._sweeps(conn, add)
            money = self._money(conn)
            held = conn.execute("SELECT COUNT(*) FROM payments WHERE direction='withdrawal' AND status='held'").fetchone()[0]
            cases = conn.execute("SELECT COUNT(*) FROM aml_cases WHERE (status IN ('open','escalated') OR status LIKE 'reported%')").fetchone()[0]
            unmatched = conn.execute("SELECT COUNT(*) FROM psp_events WHERE result IN ('waiting','unmatched')").fetchone()[0]
            cutoff = self._ago(600)
            stuck = (conn.execute("SELECT COUNT(*) FROM payments WHERE status IN ('pending','paying','approved') AND created_at < ?", (cutoff,)).fetchone()[0]
                     + conn.execute("SELECT COUNT(*) FROM sweeps_reversals WHERE status='pending' AND created_at < ?", (cutoff,)).fetchone()[0]
                     + conn.execute("SELECT COUNT(*) FROM sweeps_purchases WHERE status='pending' AND created_at < ?", (cutoff,)).fetchone()[0]
                     + conn.execute("SELECT COUNT(*) FROM sweeps_redemptions WHERE status IN ('paying','approved') AND COALESCE(paying_at, decided_at, created_at) < ?", (cutoff,)).fetchone()[0])   # FM2-009
            failures = conn.execute("SELECT COUNT(*) FROM staff_login_failures WHERE at > ?", (self._ago(3600),)).fetchone()[0]
            outbox = conn.execute("SELECT COUNT(*) FROM outbox").fetchone()[0]
            hold = self.restore_hold(conn) if self.restore_hold else None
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
        if failures >= 10:
            add("staff_login", "warning", f"{failures} failed staff sign-ins in the last hour", "Look at the staff log. If nobody was mistyping, somebody is guessing")
        if stuck:
            add("stuck_payments", "warning", f"{stuck} payment(s) stuck in pending/paying for 10+ minutes",
                "Compare with the PSP before retrying; do not pay twice")
        if unmatched:
            add("psp_messages", "warning", f"{unmatched} payment provider message(s) could not be matched", "Back office > Health > Messages from the payment provider: compare each with the provider, act, then close it")
        if hold:
            add("restore_hold", "critical", "The casino is closed: a restored database must be checked", "Back office > Overview > After the restore"
                + ("" if hold["readable"] else ". The replaced database could not be read, so nothing was brought back"))
        closed = self.store_problem() if self.store_problem else None
        if closed:
            add("store_closed", "warning", "Gold Coin packages are not on sale", closed)
        if outbox > 500:
            add("outbox", "warning", "Event relay is behind", f"{outbox} events queued in the outbox")
        with self._lock:
            self.state = {"checked_ts": time.time(), "checked_at": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()), "alerts": alerts,
                          "system": system, "ledger": ledger, "games": games, "money": money, "metrics": m,
                          "notifications_configured": self.notifier.configured}
        return alerts

    def _ago(self, seconds: int) -> str:
        return (self.now() - timedelta(seconds=seconds)).isoformat()

    def _jackpots(self, conn, add) -> None:
        """The pool shown to the players must be the money set aside for it in the ledger (audit FM3-036)."""
        rows = conn.execute(
            "SELECT cur, SUM(p) p, SUM(b) b FROM (SELECT CASE WHEN instr(game_id,'@') THEN substr(game_id, instr(game_id,'@')+1) ELSE 'USD' END cur, "
            "pool p, 0 b FROM jackpots UNION ALL SELECT substr(account_id, 20), 0, balance FROM account_balances "
            "WHERE account_id LIKE 'house:jackpot_pool:%') GROUP BY cur").fetchall()
        wrong = [f"{r['cur']}: shown {r['p'] / 100:,.2f}, in the ledger {r['b'] / 100:,.2f}" for r in rows if r["p"] != r["b"]]
        if wrong:
            add("jackpot_pool", "critical", "The jackpot pool differs from the ledger", "; ".join(wrong))
        edge = [f"{r['cur']}: {r['p'] / 100:,.2f}" for r in rows if r["p"] > self.JACKPOT_EVEN]
        if edge:
            add("jackpot_edge", "info", "The Grand jackpot is so high that Gold of the Titans pays more than it takes",
                f"{'; '.join(edge)} (even at {self.JACKPOT_EVEN / 100:,.2f}, for stakes up to 10.00). Normal for a progressive jackpot: "
                "the money is already set aside")

    JACKPOT_EVEN = 1_031_800

    def _sweeps(self, conn, add) -> None:
        one = lambda sql, *a: conn.execute(sql, a).fetchone()
        n, oldest = one("SELECT COUNT(*), MIN(created_at) FROM sweeps_redemptions WHERE status IN ('pending_review','held') "
                        "AND (hold_until IS NULL OR hold_until <= ?)", self._ago(0))
        if n:
            late = n > 50 or oldest < self._ago(48 * 3600)
            add("redemptions_waiting", "warning" if late else "info", f"{n} prize request(s) waiting for review", f"the oldest is from {oldest[:16]}")
        if not self.settings:
            return
        rule, since = self.settings()["amoe"], self._ago(86400)
        total = one("SELECT COALESCE(SUM(sc),0) FROM sweeps_amoe WHERE status='approved' AND decided_at >= ?", since)[0]
        top = one("SELECT staff, SUM(norm_amount) FROM staff_credits WHERE kind='amoe' AND approved_by IS NULL AND created_at >= ? "
                  "GROUP BY staff ORDER BY 2 DESC LIMIT 1", since)
        if total > rule["alert_daily_sc"] or (top and top[1] >= 0.8 * rule["staff_daily_sc"]):
            add("amoe_volume", "warning", f"{total / 100:,.2f} SC credited for free entries in 24 hours",
                f"most by one person: {top[0]}, {top[1] / 100:,.2f} SC. Compare with the cards and the mail log" if top else "")

    def _system(self) -> dict:
        du = shutil.disk_usage(self.data_dir)
        size = lambda p: p.stat().st_size if p.exists() else 0
        lake = sum(f.stat().st_size for f in (self.data_dir / "lake").rglob("*") if f.is_file()) if (self.data_dir / "lake").exists() else 0
        return {"db_mb": round((size(self.db_path) + size(Path(str(self.db_path) + "-wal"))) / 1e6, 1),
                "event_files_mb": round(lake / 1e6, 1), "disk_free_gb": round(du.free / 1e9, 1),
                "disk_free_pct": round(100 * du.free / du.total, 1)}

    def _ledger(self, conn, add) -> dict:
        trial = self._trial(conn)
        drift = [dict(r) for r in conn.execute(
            "SELECT b.account_id, b.balance cached, COALESCE(s.t,0) actual FROM account_balances b "
            "LEFT JOIN (SELECT account_id, SUM(amount) t FROM postings GROUP BY 1) s USING (account_id) "
            "WHERE b.balance != COALESCE(s.t,0) LIMIT 20").fetchall()]
        negative = [dict(r) for r in conn.execute(
            "SELECT account_id, balance FROM account_balances WHERE balance < 0 AND account_id LIKE 'player:%' LIMIT 20").fetchall()]
        # the hash chain is the expensive check: every 5 minutes
        if time.time() - self._last_chain_check > 300:
            self._integrity(conn)
        gone = self._tail(conn)
        if gone:
            add("ledger_tail", "critical", "Entries were deleted from the ledger or the staff log", gone + ". Stop the server and investigate")
        if self._changed:
            add("records", "critical", "Records were changed outside the application", "; ".join(self._changed[:5]))
        if not self._audit:
            add("audit_chain", "critical", "The staff log or an approval was changed afterwards", "Restore a backup and investigate")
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
        """Figures per game and coin; the return is judged per game over all coins, because the maths is the same."""
        epoch = conn.execute("SELECT last_nominal FROM rtp_epoch").fetchone()[0]
        rows = [dict(r) for r in conn.execute(
            "SELECT game_id, COALESCE(coin,'cash') coin, COUNT(*) n, SUM(stake) stakes, SUM(payout) payouts, MAX(payout) biggest, "
            "SUM(1.0*payout/stake) r, SUM((1.0*payout/stake)*(1.0*payout/stake)) r2, COUNT(rtp_bp) set_n, "
            "COALESCE(SUM(CASE WHEN rowid <= ? THEN rtp_bp END),0) old_bp, COALESCE(SUM(CASE WHEN rowid > ? THEN rtp_bp END),0) new_bp "
            "FROM game_rounds GROUP BY 1, 2 ORDER BY 1, 2", (epoch, epoch)).fetchall()]
        verdict = {}
        for gid in {r["game_id"] for r in rows}:
            mine = [r for r in rows if r["game_id"] == gid]
            verdict[gid] = self._judge(gid, {k: sum(r[k] for r in mine) for k in ("n", "r", "r2", "set_n", "old_bp", "new_bp")}, add)
        return [{"game_id": r["game_id"], "coin": r["coin"], "rounds": r["n"], "stakes": r["stakes"], "payouts": r["payouts"],
                 "ggr": r["stakes"] - r["payouts"], "observed_rtp": round(r["payouts"] / r["stakes"], 4) if r["stakes"] else None,
                 "biggest_win": r["biggest"], **verdict[r["game_id"]]} for r in rows]

    @staticmethod
    def _judge(gid: str, t: dict, add) -> dict:
        lo, hi = returns.expected(gid)
        n, mean = t["n"], t["r"] / t["n"]
        if t["set_n"]:
            # the return each round was played at. Until the change of meaning (FM3-078) the record was a share of a nominal 96%.
            lo = hi = (hi * t["old_bp"] / 9600 + t["new_bp"] / 10000 + hi * (n - t["set_n"])) / n
        z = None
        if hi is not None and n >= MIN_ROUNDS_FOR_RTP_CHECK:
            err = math.sqrt(max(t["r2"] / n - mean * mean, 1e-12) / n)
            # distance to the nearest value that is still fine. A game that depends on the player's skill can only be too generous.
            top, bottom = hi + returns.TOLERANCE, lo - returns.TOLERANCE if lo is not None else -math.inf
            z = (mean - top) / err if mean > top else (mean - bottom) / err if mean < bottom else 0.0
            if abs(z) > RTP_Z_LIMIT:
                want = f"{hi:.4f}" if lo == hi else f"at most {hi:.4f}" if lo is None else f"{lo:.4f} to {hi:.4f}"
                add(f"rtp:{gid}", "warning", f"{gid}: return is outside the expected range",
                    f"observed {mean:.4f} vs expected {want} over {n} rounds (z={z:.1f})")
        # Safety net for every game, whatever its design: players win more than they stake (audit FM-028).
        if n >= MIN_ROUNDS_FOR_RTP_CHECK:
            z_house = (mean - 1.0) / math.sqrt(max(t["r2"] / n - mean * mean, 1e-12) / n)
            if z_house > RTP_Z_LIMIT:
                add(f"house_negative:{gid}", "critical", f"{gid}: players are winning more than they stake",
                    f"observed return {mean:.4f} over {n} rounds (z={z_house:.1f} above 100%)")
        return {"expected_rtp": round(hi, 4) if hi is not None else None, "expected_low": round(lo, 4) if lo is not None else None,
                "z": round(z, 2) if z is not None else None, "checked": z is not None}

    def _money(self, conn) -> dict:
        """Deposits, withdrawals and staff credits are the cash model; everything about play is kept apart per coin (audit FM3-031)."""
        q = lambda sql: int(conn.execute(sql).fetchone()[0] or 0)
        owed = {r["cur"]: r["n"] for r in conn.execute(
            "SELECT CASE a.kind WHEN 'gc' THEN 'GC' WHEN 'sc' THEN 'SC' WHEN 'sc_pending' THEN 'SC' ELSE 'cash' END cur, SUM(b.balance) n "
            "FROM account_balances b JOIN accounts a USING (account_id) WHERE a.account_id LIKE 'player:%' "
            "AND (a.kind IN ('gc','sc','sc_pending') OR a.account_id LIKE 'player:%:cash' OR a.account_id LIKE 'player:%:pending_withdrawal') GROUP BY 1")}
        credits = {("cash" if r["currency"] not in ("GC", "SC") else r["currency"]): r["n"] for r in conn.execute(
            "SELECT t.currency, SUM(p.amount) n FROM transactions t JOIN postings p USING (txn_id) "
            "WHERE t.txn_type IN ('admin_adjustment','staff_credit','staff_debit') AND p.account_id LIKE 'player:%' GROUP BY 1")}
        play = {r["coin"]: dict(r) for r in conn.execute(
            "SELECT COALESCE(coin,'cash') coin, SUM(stake) stakes, SUM(payout) payouts FROM game_rounds GROUP BY 1")}
        return {
            "deposits": q("SELECT SUM(amount) FROM payments WHERE direction='deposit' AND status='completed'"),
            "withdrawals_paid": q("SELECT SUM(amount) FROM payments WHERE direction='withdrawal' AND status='paid'"),
            "withdrawals_held": q("SELECT SUM(amount) FROM payments WHERE direction='withdrawal' AND status='held'"),
            "by_coin": [{"coin": c, "stakes": play.get(c, {}).get("stakes", 0), "payouts": play.get(c, {}).get("payouts", 0),
                         "staff_credits": credits.get(c, 0), "player_liability": owed.get(c, 0)}
                        for c in ("cash", "GC", "SC") if c in play or owed.get(c) or credits.get(c)],
            "biggest_wins": [dict(r) for r in conn.execute(
                "SELECT round_id, player_id, game_id, COALESCE(coin,'cash') coin, stake, payout, created_at FROM game_rounds "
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
