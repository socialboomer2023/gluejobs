"""After an official restore: nothing is played or paid until people have checked what happened since the backup (audit FM4 restore).

A backup is older than the world. Prizes were paid, cards were charged, players excluded themselves and staff accounts were switched off
after it was made, and the restored database knows nothing of that. The restore tool keeps the replaced database; at the first start
this module reads it and
  - brings back everything that protects somebody, and only in the stricter direction: exclusions, suspensions, lower limits, closed
    accounts, open compliance cases, switched-off or demoted staff, changed passwords, changed payout accounts, new players;
  - re-creates every payment sent since the backup as "sent, outcome unknown", so that the payment provider's own record decides whether
    it is booked. Nothing is ever paid a second time and no charge is forgotten;
  - puts messages from the provider that arrived since then back into the queue;
  - opens a compliance case for every player whose money is affected, which holds back their payouts;
  - tells the reporting pipeline which transactions and rounds are no longer in the books.
Play, purchases and payouts stay closed until an admin (and a second person, if two-person approval is on) opens the casino again.

What cannot be brought back is the play itself: rounds since the backup are gone and balances are those of the backup.
"""
from __future__ import annotations

import json
import sqlite3
import uuid
from pathlib import Path

from .compliance import ComplianceError, normal_dob
from .infra import readonly_uri
from .staff import ROLES

SCHEMA = """
CREATE TABLE IF NOT EXISTS restore_hold (
    id INTEGER PRIMARY KEY CHECK (id=1),
    restored_at TEXT NOT NULL,
    backup_made TEXT,
    previous    TEXT,                -- the replaced database
    readable    INTEGER NOT NULL,    -- could it be read
    report      TEXT NOT NULL
);
"""
ROLE_RANK = {r: i for i, r in enumerate(ROLES)}
BATCH = 500


class RecoveryService:
    def __init__(self, platform):
        self.P, self.conn = platform, platform.conn
        self.conn.executescript(SCHEMA)
        platform.players.open_checks.append(self.assert_open)

    # ---- the hold ------------------------------------------------------------------------------
    def hold(self) -> dict | None:
        r = self.conn.execute("SELECT * FROM restore_hold").fetchone()
        return {**dict(r), "report": json.loads(r["report"])} if r else None

    def assert_open(self) -> None:
        if self.conn.execute("SELECT 1 FROM restore_hold").fetchone():
            raise ComplianceError("maintenance", "we are checking our records after a repair; please come back later")

    def unsettled(self) -> list[tuple[str, str]]:
        """Payments sent to the provider whose outcome is not booked yet."""
        q = lambda kind, sql: [(kind, r[0]) for r in self.conn.execute(sql).fetchall()]
        return (q("purchase", "SELECT purchase_id FROM sweeps_purchases WHERE status='pending'")
                + q("redemption", "SELECT redemption_id FROM sweeps_redemptions WHERE status='paying'")
                + q("payment", "SELECT payment_id FROM payments WHERE status IN ('pending','paying')")
                + q("refund", "SELECT reversal_id FROM sweeps_reversals WHERE status='pending'"))

    def status(self) -> dict:
        h = self.hold()
        return {"on_hold": bool(h), **({"restored_at": h["restored_at"], "backup_made": h["backup_made"], "previous": h["previous"],
                                        "previous_readable": bool(h["readable"]), "report": h["report"],
                                        "unsettled_payments": len(self.unsettled())} if h else {})}

    def settle_all(self, staff: str) -> dict:
        """Ask the provider about every payment in flight. Its answer decides; staff cannot choose the outcome."""
        if not self.hold():
            raise ComplianceError("not_pending", "the casino is not waiting for a check after a restore")
        done, failed = {}, []
        for kind, ref in self.unsettled():
            try:
                r = self.P._resolve_stuck(staff, kind, ref)
                done[r["status"]] = done.get(r["status"], 0) + 1
            except ComplianceError as e:
                failed.append({"kind": kind, "id": ref, "why": str(e)[:200]})
        self.P.disputes.retry_waiting()
        return {"settled": done, "failed": failed, "unsettled_payments": len(self.unsettled())}

    def assert_can_reopen(self) -> dict:
        h = self.hold()
        if not h:
            raise ComplianceError("not_pending", "the casino is not waiting for a check after a restore")
        n = len(self.unsettled())
        if n:
            raise ComplianceError("payments_unsettled", f"{n} payment(s) are not settled with the payment provider yet")
        return h

    def reopen(self, staff: str, note: str, approved_by: str | None = None) -> dict:
        h = self.assert_can_reopen()
        with self.P.wallet.atomic():
            self.conn.execute("DELETE FROM restore_hold")
            self.P.staff.audit(staff, "reopened_after_restore", {"restored_at": h["restored_at"], "note": note[:300], "approved_by": approved_by})
        return {"on_hold": False}

    # ---- the first start after a restore ----------------------------------------------------------
    def begin(self, backup_made: str | None, previous: str | None) -> dict:
        """Runs inside the transaction of the first start."""
        report, readable = {"players_restored": 0, "protections": [], "staff": [], "payments": [], "by_hand": [], "settings": [], "lost_rounds": 0,
                            "lost_transactions": 0}, 0
        if previous and Path(previous).is_file():
            old = None
            try:
                old = sqlite3.connect(readonly_uri(Path(previous)), uri=True, timeout=10)
                old.row_factory = sqlite3.Row
                old.execute("PRAGMA query_only=ON")
                data = {t: self._read(old, t) for t in TABLES}
                readable = 1
            except sqlite3.Error as e:
                report["by_hand"].append(f"The replaced database could not be read ({e}).")
            finally:
                if old:
                    old.close()
            if readable:
                self._carry_over(data, report)
        else:
            report["by_hand"].append("The replaced database was not found.")
        if not readable:
            report["by_hand"].append("Compare every payment since the backup with the payment provider, and look for exclusions, suspensions, limits "
                                     "and closed accounts since then (event files: rg.*, aml.*, payment.*) before you open.")
        for a in self.conn.execute("SELECT approval_id FROM approvals WHERE status='pending'").fetchall():
            self.P.staff.close_approval(a["approval_id"], "cancelled", "system", "the database was restored from a backup; ask again")
        self.conn.execute("INSERT OR REPLACE INTO restore_hold VALUES (1,?,?,?,?,?)",
                          (self.P.clock.now().isoformat(), backup_made, previous, readable, json.dumps(report)))
        return report

    @staticmethod
    def _read(old, table: str) -> list[dict]:
        if not old.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
            return []
        cols = {"transactions": "txn_id", "game_rounds": "round_id"}.get(table, "*")      # only the ids of the big ones
        return [dict(r) for r in old.execute(f'SELECT {cols} FROM "{table}" ORDER BY rowid').fetchall()]

    def _ids(self, table: str, col: str) -> dict:
        return {r[col]: dict(r) for r in self.conn.execute(f'SELECT * FROM "{table}"').fetchall()}

    def _insert(self, table: str, row: dict) -> None:
        have = {r[1] for r in self.conn.execute(f'PRAGMA table_info("{table}")').fetchall()}
        cols = [c for c in row if c in have]
        self.conn.execute(f'INSERT OR IGNORE INTO "{table}" ({", ".join(cols)}) VALUES ({",".join("?" * len(cols))})', tuple(row[c] for c in cols))

    def _carry_over(self, d: dict, rep: dict) -> None:
        P, touched = self.P, {}
        note = lambda pid, text: touched.setdefault(pid, []).append(text)
        money = lambda n, cur="USD": f"{n / 100:,.2f} {cur}"

        # ---- people --------------------------------------------------------------------------------
        now_players = self._ids("players", "player_id")
        for p in d["players"]:
            if p["player_id"] not in now_players:
                self._insert("players", {**p, "dob": normal_dob(p["dob"]) or p["dob"]})
                rep["players_restored"] += 1
                sweeps = P.jurisdictions.get(p["jurisdiction"], {}).get("model") == "sweepstakes"
                P.wallet.open_player_accounts(p["player_id"], p["currency"])
                if sweeps:
                    P.coins.open_accounts(p["player_id"])
        for table in ("users", "sweeps_players", "terms_acceptance"):
            for r in d[table]:
                self._insert(table, r)
        for r in d["users"]:              # a password changed since then (perhaps because it was stolen) stays changed
            self.conn.execute("UPDATE users SET salt=?, pw_hash=? WHERE username=? AND pw_hash<>?", (r["salt"], r["pw_hash"], r["username"], r["pw_hash"]))
        for p in d["players"]:
            self._protect(now_players.get(p["player_id"]), p, rep)
        cases = self._ids("aml_cases", "case_id")
        for c in d["aml_cases"]:
            closed = not (c["status"] in ("open", "escalated") or c["status"].startswith("reported"))
            have = cases.get(c["case_id"])
            if not have and not closed:
                self._insert("aml_cases", c)
                rep["protections"].append({"player_id": c["player_id"], "what": f"compliance case ({c['rule']})"})
            elif have and c["status"].startswith("reported") and not have["status"].startswith("reported"):
                self.conn.execute("UPDATE aml_cases SET status=?, reported_by=? WHERE case_id=?", (c["status"], c.get("reported_by"), c["case_id"]))
        closed_now = self._ids("privacy_requests", "request_id")
        for r in d["privacy_requests"]:
            if r["request_id"] not in closed_now and r["status"] != "cancelled":
                self._insert("privacy_requests", r)
                rep["protections"].append({"player_id": r["player_id"], "what": "account closed by the player"})
        methods = self._ids("payout_methods", "method_id")
        for m in d["payout_methods"]:
            if m.get("mac") and not P.payouts.ok(m):
                rep["by_hand"].append(f"A payout account of player {m['player_id']} was changed outside the application before the restore. Investigate.")
                continue
            if m["method_id"] not in methods:
                self._insert("payout_methods", m)
                P.payouts.sign(m["method_id"])
            elif methods[m["method_id"]]["status"] != m["status"]:
                self.conn.execute("UPDATE payout_methods SET status=? WHERE method_id=?", (m["status"], m["method_id"]))
                P.payouts.sign(m["method_id"])
        for r in d["sweeps_amoe"]:         # a code printed on a card in the post must still be known; credited ones are credited again by staff
            self._insert("sweeps_amoe", {**r, "status": "issued", "decided_at": None, "decided_by": None} if r["status"] == "approved" else r)
        self._staff(d["staff_users"], rep)
        for table, key in (("sweeps_settings", "key"), ("game_settings", "game_id")):
            now = self._ids(table, key)
            for r in d[table]:
                if {k: v for k, v in now.get(r[key], {}).items() if k in ("value", "rtp_bp")} != {k: v for k, v in r.items() if k in ("value", "rtp_bp")}:
                    rep["settings"].append(r[key])

        # ---- money -----------------------------------------------------------------------------------
        if type(P.psp).__name__ == "MockPSP":       # the simulated provider keeps its records in our database; a real one keeps its own
            for table in ("psp_ledger", "psp_cancelled"):
                for r in d[table]:
                    self._insert(table, r)
        row = lambda kind, r, amount, was: rep["payments"].append({"kind": kind, "id": r, "amount": amount, "was": was})
        now = self._ids("sweeps_purchases", "purchase_id")
        for r in d["sweeps_purchases"]:
            pid, have = r["player_id"], now.get(r["purchase_id"])
            if not have and r["status"] != "failed":
                self._insert("sweeps_purchases", {**r, "status": "pending", "refunded": 0, "psp_reference": None})
                row("purchase", r["purchase_id"], r["price"], r["status"])
                note(pid, f"purchase {r['purchase_id'][:8]} of {money(r['price'])}")
            if (r.get("refunded") or 0) > (have["refunded"] if have else 0):
                rep["by_hand"].append(f"Purchase {r['purchase_id']}: {money(r['refunded'])} were refunded or disputed before the restore. Compare with the provider.")
                note(pid, f"purchase {r['purchase_id'][:8]}: {money(r['refunded'])} refunded or disputed")
        now = self._ids("sweeps_redemptions", "redemption_id")
        for r in d["sweeps_redemptions"]:
            if r["status"] not in ("paying", "paid"):
                continue
            have = now.get(r["redemption_id"])
            if have and have["status"] in ("paying", "paid", "returned"):
                continue
            sent = r.get("paying_at") or r.get("decided_at") or r["created_at"]
            if have:                       # still waiting in the backup, but it was sent: the coins are already set aside
                if have["status"] in ("rejected", "failed"):
                    rep["by_hand"].append(f"Prize {r['redemption_id']} is refused in the backup but was sent later.")
                    continue
                self.conn.execute("UPDATE sweeps_redemptions SET status='paying', paying_at=?, dest_kind=?, dest_ref=?, dest_label=? WHERE redemption_id=?",
                                  (sent, r.get("dest_kind"), r.get("dest_ref"), r.get("dest_label"), r["redemption_id"]))
            else:
                self._prize(r, sent)
            row("prize", r["redemption_id"], r["amount"], r["status"])
            note(r["player_id"], f"prize {r['redemption_id'][:8]} of {money(r['amount'])}")
        now = self._ids("payments", "payment_id")
        for r in d["payments"]:
            have, cur = now.get(r["payment_id"]), r["currency"]
            if r["direction"] == "deposit":
                if have or r["status"] == "failed":
                    continue
                self._insert("payments", {**r, "status": "pending", "psp_reference": None})
            else:
                if r["status"] not in ("paying", "paid") or (have and have["status"] in ("paying", "paid", "rejected", "failed")):
                    continue
                sent = r.get("paying_at") or r.get("decided_at") or r["created_at"]
                if have:
                    self.conn.execute("UPDATE payments SET status='paying', paying_at=?, dest_kind=?, dest_ref=? WHERE payment_id=?",
                                      (sent, r.get("dest_kind"), r.get("dest_ref"), r["payment_id"]))
                else:
                    self._withdrawal(r, sent)
            row(r["direction"], r["payment_id"], r["amount"], r["status"])
            note(r["player_id"], f"{r['direction']} {r['payment_id'][:8]} of {money(r['amount'], cur)}")
        events = self._ids("psp_events", "event_id")
        for r in d["psp_events"]:          # the provider sends each message once: work through them again when the payments are settled
            if r["event_id"] not in events:
                self._insert("psp_events", {**r, "result": "waiting", "detail": "arrived before the restore"})
        for r in d["sweeps_reversals"]:
            if r["kind"] == "refund" and r["status"] in ("pending", "completed") and not self.conn.execute(
                    "SELECT 1 FROM sweeps_reversals WHERE reversal_id=?", (r["reversal_id"],)).fetchone():
                rep["by_hand"].append(f"Refund {r['reversal_id']} of {money(r['amount'])} for purchase {r['target_id']} was made after the backup. "
                                      "Check with the provider that it went out; do not refund it again.")
                note(r["player_id"], f"refund of {money(r['amount'])} for purchase {r['target_id'][:8]}")
        stamp = P.clock.now().isoformat()
        for pid, what in touched.items():
            if self.conn.execute("SELECT 1 FROM players WHERE player_id=?", (pid,)).fetchone():
                P.players.open_case(pid, "restore_difference", ("Since the backup: " + "; ".join(what))[:1000], ref_id=stamp)

        # ---- reporting ---------------------------------------------------------------------------------
        for table, col, field, count in (("transactions", "txn_id", "txn_ids", "lost_transactions"), ("game_rounds", "round_id", "round_ids", "lost_rounds")):
            now_ids = {r[0] for r in self.conn.execute(f"SELECT {col} FROM {table}").fetchall()}
            lost = [r[col] for r in d[table] if r[col] not in now_ids]
            rep[count] = len(lost)
            for i in range(0, len(lost), BATCH):
                P.wallet.emit("ledger.restored", {field: lost[i:i + BATCH]})

    def _protect(self, now: dict | None, was: dict, rep: dict) -> None:
        """The stricter of the two states counts. `now` is None for a player who was missing: that row was copied as it was."""
        pid = was["player_id"]
        say = lambda what: rep["protections"].append({"player_id": pid, "what": what})
        if now is None:
            return
        if (was["self_excluded_until"] or "") > (now["self_excluded_until"] or ""):
            self.conn.execute("UPDATE players SET self_excluded_until=? WHERE player_id=?", (was["self_excluded_until"], pid))
            say(f"self-exclusion until {was['self_excluded_until'][:10]}")
        if was.get("suspended_reason") and (not now["suspended_reason"] or (now["suspended_kind"] == "general" and was.get("suspended_kind") != "general")):
            self.conn.execute("UPDATE players SET suspended_reason=?, suspended_kind=? WHERE player_id=?", (was["suspended_reason"], was.get("suspended_kind"), pid))
            say("suspension")
        for col, label in (("daily_deposit_limit", "deposit limit"), ("daily_loss_limit", "loss limit")):
            pend = "pending_limit" if col == "daily_deposit_limit" else "pending_loss_limit"
            old, cur = was.get(col), now[col]
            if old is not None and (cur is None or old < cur):
                self.conn.execute(f"UPDATE players SET {col}=? WHERE player_id=?", (old, pid))
                say(f"{label} {old / 100:,.2f}")
            if old is not None and (cur is None or old <= cur):       # an increase that waits only in the backup was withdrawn or replaced since
                self.conn.execute(f"UPDATE players SET {pend}=?, {pend}_at=? WHERE player_id=?", (was.get(pend), was.get(pend + "_at"), pid))

    def _staff(self, rows: list[dict], rep: dict) -> None:
        now = self._ids("staff_users", "username")
        for r in rows:
            have = now.get(r["username"])
            if not have:
                rep["staff"].append(f"{r['username']} ({r['role']}): the account was created after the backup; create it again if it is still needed")
                continue
            if r.get("mac") and not self.P.staff.user_ok(r):
                rep["staff"].append(f"{r['username']}: this account was changed outside the application before the restore. Investigate; nothing was taken over")
                continue
            if have["active"] and not r["active"]:
                self.P.staff.set_active(r["username"], False)
                rep["staff"].append(f"{r['username']}: switched off again")
            if ROLE_RANK.get(r["role"], 0) < ROLE_RANK.get(have["role"], 0):
                self.conn.execute("UPDATE staff_users SET role=? WHERE username=?", (r["role"], r["username"]))
                rep["staff"].append(f"{r['username']}: role is {r['role']} again")
            self.conn.execute("UPDATE staff_users SET salt=?, pw_hash=?, totp_secret=?, totp_last=? WHERE username=?",
                              (r["salt"], r["pw_hash"], r.get("totp_secret"), r.get("totp_last") or 0, r["username"]))
            self.P.staff.sign(r["username"])

    def _prize(self, r: dict, sent: str) -> None:
        """A prize asked for AND sent after the backup. Coins the restored balance does not have are added and recorded as owed."""
        P, pid, amount = self.P, r["player_id"], r["amount"]
        jur, sc = P.players.get(pid)["jurisdiction"], f"player:{pid}:sc"
        P.coins.open_accounts(pid)
        short = max(0, amount - max(0, P.wallet.balance(sc)))
        if short:
            P.coins.issue(pid, "SC", short, key=f"restore-short:{r['redemption_id']}", txn_type="restore_correction", ref_id=r["redemption_id"],
                          jurisdiction=jur, counts_toward_playthrough=False)
            self.conn.execute("INSERT INTO sweeps_reversals (reversal_id, kind, target_id, player_id, amount, sc_short, status, reason, created_at) "
                              "VALUES (?,'restore',?,?,0,?,'open','prize paid after the backup',?)",
                              (str(uuid.uuid4()), r["redemption_id"], pid, short, P.clock.now().isoformat()))
        P.wallet.post(idempotency_key=f"redeem-req:{r['redemption_id']}", txn_type="redemption_request", currency="SC", ref_id=r["redemption_id"],
                      player_id=pid, jurisdiction=jur, legs=[(sc, -amount), (f"{sc}_pending", amount)], no_overdraft=(sc,))
        self._insert("sweeps_redemptions", {**r, "status": "paying", "paying_at": sent, "psp_reference": None})

    def _withdrawal(self, r: dict, sent: str) -> None:
        P, pid, cur, ref = self.P, r["player_id"], r["currency"], r["payment_id"]
        cash, short = f"player:{pid}:cash", max(0, r["amount"] - max(0, P.wallet.player_balance(r["player_id"])))
        P.wallet.open_player_accounts(pid, cur)
        if short:
            P.wallet.post(idempotency_key=f"restore-short:{ref}", txn_type="restore_correction", currency=cur, ref_id=ref, player_id=pid,
                          jurisdiction=r["jurisdiction"], legs=[(f"house:admin_adjustments:{cur}", -short), (cash, short)])
            P.payments.add_debt(pid, short, cur, ref, "withdrawal paid after the backup")
        P.wallet.post(idempotency_key=f"wdr-req:{ref}", txn_type="withdrawal_request", currency=cur, ref_id=ref, player_id=pid,
                      jurisdiction=r["jurisdiction"], legs=[(cash, -r["amount"]), (f"player:{pid}:pending_withdrawal", r["amount"])], no_overdraft=(cash,))
        self._insert("payments", {**r, "status": "paying", "paying_at": sent, "psp_reference": None})


TABLES = ("players", "users", "sweeps_players", "terms_acceptance", "aml_cases", "privacy_requests", "payout_methods", "sweeps_amoe", "staff_users",
          "sweeps_settings", "game_settings", "psp_ledger", "psp_cancelled", "sweeps_purchases", "sweeps_redemptions", "payments", "psp_events",
          "sweeps_reversals", "transactions", "game_rounds")
