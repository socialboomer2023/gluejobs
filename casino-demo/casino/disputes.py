"""Money that comes back: refunds, card disputes (chargebacks), returned payouts, and the payment provider's signed messages
(audit FM3-007).

A reversal never edits history: it books compensating entries and takes back the coins that came with the purchase. What the player
has already used is recorded as a shortfall. For a dispute the shortfall is a debt that is held back from later prizes, the account is
suspended and an AML case opened; staff decide what happens next.

Message format (a real provider adapter translates the provider's own format into this one):
    header  X-Webhook-Signature: t=<unix time>,v1=<hex HMAC-SHA256 of "<t>.<body>" with CASINO_PSP_WEBHOOK_SECRET>
    body    {"id": "...", "type": "dispute.opened", "data": {"merchant_ref": "...", "reference": "...", "amount": 999, "currency": "USD"}}
"""
from __future__ import annotations

import hashlib
import hmac
import json
import uuid
from datetime import datetime, timedelta

from .compliance import ComplianceError
from .wallet import IdempotencyConflict

TOLERANCE_S = 300
SCHEMA = """
CREATE TABLE IF NOT EXISTS sweeps_reversals (
    reversal_id  TEXT PRIMARY KEY,
    kind         TEXT NOT NULL,                 -- refund | chargeback | payout_return
    target_id    TEXT NOT NULL,                 -- the purchase or redemption
    player_id    TEXT NOT NULL,
    amount       INTEGER NOT NULL,              -- cents
    gc           INTEGER NOT NULL DEFAULT 0,    -- coins taken back
    sc           INTEGER NOT NULL DEFAULT 0,
    gc_short     INTEGER NOT NULL DEFAULT 0,    -- coins that were already used
    sc_short     INTEGER NOT NULL DEFAULT 0,
    status       TEXT NOT NULL,                 -- pending | completed | failed (refund) ; open | won | lost (chargeback)
    provider_ref TEXT,
    reason       TEXT,
    by_staff     TEXT,
    created_at   TEXT NOT NULL,
    decided_at   TEXT,
    UNIQUE (kind, provider_ref)
);
CREATE INDEX IF NOT EXISTS idx_reversals_player ON sweeps_reversals (player_id);
CREATE INDEX IF NOT EXISTS idx_reversals_target ON sweeps_reversals (target_id);
CREATE TABLE IF NOT EXISTS psp_events (
    event_id    TEXT PRIMARY KEY,
    type        TEXT NOT NULL,
    body_hash   TEXT NOT NULL,
    body        TEXT NOT NULL,
    received_at TEXT NOT NULL,
    result      TEXT NOT NULL,                  -- applied | ignored | unmatched
    detail      TEXT
);
"""


def sign_webhook(secret: str, ts: int, body: bytes) -> str:
    return f"t={ts},v1=" + hmac.new(secret.encode(), f"{ts}.".encode() + body, hashlib.sha256).hexdigest()


class DisputeService:
    def __init__(self, conn, clock, wallet, players, coins, sweeps, payments, psp, secret: str | None):
        self.conn, self.clock, self.wallet, self.players, self.coins = conn, clock, wallet, players, coins
        self.sweeps, self.payments, self.psp, self.secret = sweeps, payments, psp, secret
        conn.executescript(SCHEMA)
        if "sc_settled" not in {r[1] for r in conn.execute("PRAGMA table_info(sweeps_reversals)").fetchall()}:
            conn.execute("ALTER TABLE sweeps_reversals ADD COLUMN sc_settled INTEGER NOT NULL DEFAULT 0")

    # ---- shared bookkeeping -----------------------------------------------------------------
    def get(self, rid: str) -> dict:
        r = self.conn.execute("SELECT * FROM sweeps_reversals WHERE reversal_id=?", (rid,)).fetchone()
        if not r:
            raise ComplianceError("not_found", "no such refund or dispute")
        return dict(r)

    def for_player(self, player_id: str, limit: int = 20) -> list[dict]:
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM sweeps_reversals WHERE player_id=? ORDER BY created_at DESC LIMIT ?", (player_id, limit)).fetchall()]

    def debt(self, player_id: str) -> int:
        """Sweeps Coins of disputed purchases that were used before the dispute: held back from prizes."""
        return int(self.conn.execute("SELECT COALESCE(SUM(sc_short-sc_settled),0) FROM sweeps_reversals WHERE player_id=? AND "
                                     + self.OWED, (player_id,)).fetchone()[0])

    # what a player still owes: a dispute (open or lost), a prize paid after the backup we restored, a referral reward taken back
    OWED = "kind IN ('chargeback','restore','referral_undone') AND status IN ('open','lost')"

    def settle_debt(self, staff: str, player_id: str) -> dict:
        """Take what the player owes from the Sweeps Coins they have now and close that part of the debt (audit FM4). Without this a debt
        was withheld for ever, or paid twice if staff also took the coins back by hand."""
        jur, taken = self.players.get(player_id)["jurisdiction"], 0
        with self.wallet.atomic():
            left = max(0, self.coins.balances(player_id)["sc_redeemable"])
            for r in self.conn.execute(f"SELECT * FROM sweeps_reversals WHERE player_id=? AND {self.OWED} AND sc_short>sc_settled ORDER BY created_at, rowid",
                                       (player_id,)).fetchall():
                n = min(left, r["sc_short"] - r["sc_settled"])
                if n <= 0:
                    break
                self.coins.take(player_id, "SC", n, key=f"debt:{r['reversal_id']}:{r['sc_settled']}", txn_type="debt_settled", ref_id=r["reversal_id"],
                                jurisdiction=jur, grant_ref=r["target_id"])
                self.conn.execute("UPDATE sweeps_reversals SET sc_settled=sc_settled+? WHERE reversal_id=?", (n, r["reversal_id"]))
                left, taken = left - n, taken + n
        return {"player_id": player_id, "settled": taken, "debt": self.debt(player_id)}

    def _set_purchase_status(self, purchase_id: str) -> None:
        """One purchase can have several refunds and disputes: its status follows from all of them (audit FM4)."""
        n = self.conn.execute("SELECT COALESCE(SUM(status='open'),0) o, COALESCE(SUM(status='lost'),0) l FROM sweeps_reversals WHERE kind='chargeback' AND target_id=?",
                              (purchase_id,)).fetchone()
        self.conn.execute("UPDATE sweeps_purchases SET status=CASE WHEN ? THEN 'disputed' WHEN refunded<price THEN 'completed' WHEN ? THEN 'charged_back' "
                          "ELSE 'refunded' END WHERE purchase_id=?", (n["o"], n["l"], purchase_id))

    def _due(self, pur: dict, amount: int) -> tuple[int, int]:
        """Coins belonging to `amount` of this purchase. Worked out on the running total, so partial refunds add up exactly."""
        prior = self.conn.execute("SELECT COALESCE(SUM(gc+gc_short),0) gc, COALESCE(SUM(sc+sc_short),0) sc FROM sweeps_reversals "
                                  "WHERE target_id=? AND status IN ('pending','completed','open','lost')", (pur["purchase_id"],)).fetchone()
        total = pur["refunded"] + amount
        return pur["gc"] * total // pur["price"] - prior["gc"], pur["sc"] * total // pur["price"] - prior["sc"]

    def _start(self, kind: str, pur: dict, amount: int, status: str, reason: str, staff: str | None, provider_ref: str | None,
               allow_used: bool = True, rid: str | None = None) -> dict:
        """Record the reversal and take the coins back. Runs inside the caller's transaction."""
        pid, p = pur["player_id"], self.players.get(pur["player_id"])
        gc_due, sc_due = self._due(pur, amount)
        have = self.coins.balances(pid)
        gc, sc = min(gc_due, max(0, have["gc"])), min(sc_due, max(0, have["sc_redeemable"]))
        if not allow_used and sc < sc_due:
            raise ComplianceError("coins_already_used", f"the player has already used {(sc_due - sc) / 100:,.2f} of the Sweeps Coins from this purchase; "
                                  "confirm that you want to refund anyway")
        rid = rid or str(uuid.uuid4())
        self.conn.execute(
            "INSERT INTO sweeps_reversals (reversal_id, kind, target_id, player_id, amount, gc, sc, gc_short, sc_short, status, provider_ref, "
            "reason, by_staff, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, kind, pur["purchase_id"], pid, amount, gc, sc, gc_due - gc, sc_due - sc, status, provider_ref, reason[:200], staff,
             self.clock.now().isoformat()))
        self.conn.execute("UPDATE sweeps_purchases SET refunded = refunded + ? WHERE purchase_id=?", (amount, pur["purchase_id"]))
        for coin, n in (("GC", gc), ("SC", sc)):
            if n:
                self.coins.take(pid, coin, n, key=f"rev-{coin.lower()}:{rid}", txn_type="purchase_reversal", ref_id=rid, jurisdiction=p["jurisdiction"],
                                    grant_ref=pur["purchase_id"])
        return self.get(rid)

    def _undo(self, r: dict) -> None:
        """The provider kept or returned the money to us after all: give the coins back."""
        p = self.players.get(r["player_id"])
        r = self.get(r["reversal_id"])                      # as it is now: part of the debt may have been settled meanwhile
        for coin, n in (("GC", r["gc"]), ("SC", r["sc"] + r["sc_settled"])):
            if n:
                self.coins.issue(r["player_id"], coin, n, key=f"rev-undo-{coin.lower()}:{r['reversal_id']}", txn_type="reversal_undone",
                                 ref_id=r["reversal_id"], jurisdiction=p["jurisdiction"], grant_ref=r["target_id"])
        self.conn.execute("UPDATE sweeps_purchases SET refunded = refunded - ? WHERE purchase_id=?", (r["amount"], r["target_id"]))

    def _usd(self, r: dict, sign: int, txn_type: str, house: str, payment_id: str, direction: str, ref: str | None) -> None:
        """sign +1: money left us (refund, chargeback); -1: money came back."""
        p = self.players.get(r["player_id"])
        self.wallet.post(idempotency_key=f"{txn_type}:{r['reversal_id']}", txn_type=txn_type, currency="USD", ref_id=r["reversal_id"],
                         player_id=r["player_id"], jurisdiction=p["jurisdiction"],
                         legs=[("house:psp_clearing:USD", sign * r["amount"]), (f"house:{house}:USD", -sign * r["amount"])])
        self.wallet.emit("payment.refund", {"payment_id": payment_id, "player_id": r["player_id"], "jurisdiction": p["jurisdiction"],
                                            "direction": direction, "amount": r["amount"], "currency": "USD", "status": "completed", "psp_reference": ref})

    def _status(self, rid: str, frm: str, to: str, provider_ref: str | None = None) -> None:
        cur = self.conn.execute("UPDATE sweeps_reversals SET status=?, decided_at=?, provider_ref=COALESCE(?, provider_ref) WHERE reversal_id=? AND status=?",
                                (to, self.clock.now().isoformat(), provider_ref, rid, frm))
        if cur.rowcount != 1:
            raise ComplianceError("not_pending", f"this is already {self.get(rid)['status']}")

    # ---- refunds ------------------------------------------------------------------------------
    def check_refund(self, purchase_id: str, amount: int | None) -> tuple[dict, int]:
        pur = self.sweeps.get_purchase(purchase_id)
        if pur["status"] != "completed":
            raise ComplianceError("not_refundable", f"this purchase is {pur['status']}")
        left = pur["price"] - pur["refunded"]
        amount = left if amount is None else amount
        if isinstance(amount, bool) or not isinstance(amount, int) or not 0 < amount <= left:
            raise ComplianceError("invalid_amount", f"up to {left / 100:,.2f} of this purchase can be refunded")
        return pur, amount

    def refund(self, staff: str, purchase_id: str, amount: int | None, reason: str, allow_used: bool = False, key: str | None = None) -> dict:
        """The same `key` never refunds twice: a repeated request returns the first refund, whatever became of it."""
        rid = str(uuid.uuid5(uuid.NAMESPACE_OID, "refund|" + key)) if key else str(uuid.uuid4())
        with self.wallet.atomic():
            old = self.conn.execute("SELECT * FROM sweeps_reversals WHERE reversal_id=?", (rid,)).fetchone()
            if old:
                if old["target_id"] != purchase_id or (amount is not None and old["amount"] != amount):
                    raise IdempotencyConflict("that key was already used for a different refund")
                return dict(old)
            pur, amount = self.check_refund(purchase_id, amount)
            r = self._start("refund", pur, amount, "pending", reason, staff, None, allow_used, rid)
        try:
            ref = self.psp.refund(purchase_id, r["reversal_id"], amount, "USD")
        except ComplianceError:                     # a clear no: nothing was refunded
            self._refund_failed(r)
            raise
        except Exception as e:                      # unknown: the coins stay out of play until the provider is asked again
            raise ComplianceError("payment_unconfirmed", "the refund could not be confirmed; it is queued for review") from e
        return self._refund_done(r, ref)

    def _refund_done(self, r: dict, ref: str) -> dict:
        with self.wallet.atomic():
            self._status(r["reversal_id"], "pending", "completed", ref)
            self._usd(r, 1, "purchase_refund", "sales", r["reversal_id"], "refund", ref)
            self._set_purchase_status(r["target_id"])
            self.sweeps.undo_referral(r["player_id"])
        return self.get(r["reversal_id"])

    def _refund_failed(self, r: dict) -> dict:
        with self.wallet.atomic():
            self._status(r["reversal_id"], "pending", "failed")
            self._undo(r)
        return self.get(r["reversal_id"])

    def stuck(self, older_than_minutes: int = 10) -> list[dict]:
        cutoff = (self.clock.now() - timedelta(minutes=older_than_minutes)).isoformat()
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM sweeps_reversals WHERE status='pending' AND created_at <= ? ORDER BY created_at", (cutoff,)).fetchall()]

    def resolve(self, rid: str) -> dict:
        r = self.get(rid)
        if r["status"] != "pending":
            raise ComplianceError("not_stuck", f"refund is {r['status']}")
        rec = self.payments.settle_with_provider(rid, "refund", r["amount"], "USD", r["created_at"])
        return self._refund_done(r, rec["psp_reference"]) if rec else self._refund_failed(r)

    # ---- disputes -----------------------------------------------------------------------------
    def _dispute_row(self, reference: str) -> dict | None:
        r = self.conn.execute("SELECT * FROM sweeps_reversals WHERE kind='chargeback' AND provider_ref=?", (reference,)).fetchone()
        return dict(r) if r else None

    def _open_dispute(self, pur: dict, amount: int, reference: str) -> dict:
        pid = pur["player_id"]
        for red in self.conn.execute("SELECT redemption_id FROM sweeps_redemptions WHERE player_id=? AND status IN ('pending_review','held')", (pid,)).fetchall():
            self.sweeps.review_redemption("system", red["redemption_id"], False)          # requested prizes return to the balance first
        r = self._start("chargeback", pur, amount, "open", "card dispute", None, reference)
        self._usd(r, 1, "chargeback", "sales", reference, "chargeback", reference)
        self._set_purchase_status(pur["purchase_id"])
        if not self.players.get(pid).get("suspended_reason"):
            self.players.set_suspended(pid, "card payment disputed")
        self.players.open_case(pid, "payment_dispute", f"purchase={pur['purchase_id']} amount={amount} sc_short={r['sc_short']}", ref_id=r["reversal_id"])
        return r

    def _dispute(self, kind: str, d: dict) -> str:
        pur = self.conn.execute("SELECT * FROM sweeps_purchases WHERE purchase_id=?", (d["merchant_ref"],)).fetchone()
        if pur and d["currency"] != "USD":
            raise ComplianceError("psp_mismatch", "purchases are in USD")
        row = self._dispute_row(d["reference"])
        if not pur:
            pay = self.conn.execute("SELECT * FROM payments WHERE payment_id=? AND direction='deposit'", (d["merchant_ref"],)).fetchone()
            if not pay:
                raise ComplianceError("not_found", "no such purchase")
            return self._cash_dispute(kind, d, dict(pay), row)
        if row and row["target_id"] != d["merchant_ref"]:
            raise ComplianceError("psp_mismatch", "this dispute belongs to another purchase")
        if row and row["status"] != "open":
            return "ignored"                                                                   # already decided: a late or repeated message
        if not row:
            pur = dict(pur)
            if pur["status"] not in ("completed", "refunded", "disputed") or not 0 < d["amount"] <= pur["price"] - pur["refunded"]:
                raise ComplianceError("psp_mismatch", f"purchase is {pur['status']}, {pur['price'] - pur['refunded']} left")
            if kind == "dispute.won":                                                          # won before we heard of it: nothing moved
                self.conn.execute("INSERT INTO sweeps_reversals (reversal_id, kind, target_id, player_id, amount, status, provider_ref, created_at) "
                                  "VALUES (?,'chargeback',?,?,?,'won',?,?)", (str(uuid.uuid4()), pur["purchase_id"], pur["player_id"], d["amount"],
                                                                              d["reference"], self.clock.now().isoformat()))
                return "applied"
            row = self._open_dispute(pur, d["amount"], d["reference"])
        if kind == "dispute.lost":
            self._status(row["reversal_id"], "open", "lost")
            self._set_purchase_status(row["target_id"])          # a partly lost dispute leaves the rest of the sale standing
            self.sweeps.undo_referral(row["player_id"])
        elif kind == "dispute.won":
            self._status(row["reversal_id"], "open", "won")
            self._undo(row)
            self._usd(row, -1, "chargeback_won", "sales", d["reference"] + ":won", "chargeback_won", d["reference"])
            self._set_purchase_status(row["target_id"])
        return "applied"

    # ---- the cash model: the same events, booked against the cash balance (audit FM4) ----------------
    def _cash_left(self, pay: dict) -> int:
        """How much of a deposit has not been refunded or disputed yet."""
        return pay["amount"] - int(self.conn.execute("SELECT COALESCE(SUM(amount),0) FROM sweeps_reversals WHERE target_id=? AND status IN "
                                                     "('completed','open','lost')", (pay["payment_id"],)).fetchone()[0])

    def _cash_event(self, payment_id: str, r: dict, pay: dict, direction: str) -> None:
        self.wallet.emit("payment.refund", {"payment_id": payment_id, "player_id": pay["player_id"], "jurisdiction": pay["jurisdiction"], "direction": direction,
                                            "amount": r["amount"], "currency": pay["currency"], "status": "completed", "psp_reference": r["provider_ref"]})

    def _cash_reversal(self, kind: str, pay: dict, amount: int, status: str, reference: str, reason: str) -> dict:
        """Money of a deposit went back to the card. It is taken from the balance; what is no longer there becomes a debt."""
        pid, cur, rid = pay["player_id"], pay["currency"], str(uuid.uuid4())
        if pay["status"] != "completed" or not 0 < amount <= self._cash_left(pay):
            raise ComplianceError("psp_mismatch", f"deposit is {pay['status']}, {self._cash_left(pay)} left")
        for w in self.conn.execute("SELECT payment_id FROM payments WHERE player_id=? AND direction='withdrawal' AND status='held'", (pid,)).fetchall():
            self.payments.review_withdrawal(w["payment_id"], False, staff="system")          # money waiting to be paid returns to the balance first
        cash, loss = f"player:{pid}:cash", f"house:payment_losses:{cur}"
        self.wallet.open_player_accounts(pid, cur)
        self.wallet.ensure_account(loss, "house", "payment_losses", cur)
        taken = min(amount, max(0, self.wallet.balance(cash)))
        self.wallet.post(idempotency_key=f"cash-{kind}:{rid}", txn_type=f"deposit_{kind}", currency=cur, ref_id=rid, player_id=pid, jurisdiction=pay["jurisdiction"],
                         legs=[x for x in ((f"house:psp_clearing:{cur}", amount), (cash, -taken), (loss, taken - amount)) if x[1]])
        self.conn.execute("INSERT INTO sweeps_reversals (reversal_id, kind, target_id, player_id, amount, status, provider_ref, reason, created_at) "
                          "VALUES (?,?,?,?,?,?,?,?,?)", (rid, kind, pay["payment_id"], pid, amount, status, reference, reason, self.clock.now().isoformat()))
        if amount > taken:
            self.payments.add_debt(pid, amount - taken, cur, rid, reason)
        r = self.get(rid)
        self._cash_event(reference if kind == "chargeback" else rid, r, pay, kind)
        return r

    def _cash_dispute(self, kind: str, d: dict, pay: dict, row: dict | None) -> str:
        if d["currency"] != pay["currency"]:
            raise ComplianceError("psp_mismatch", "currency differs from the deposit")
        if row and row["target_id"] != pay["payment_id"]:
            raise ComplianceError("psp_mismatch", "this dispute belongs to another payment")
        if row and row["status"] != "open":
            return "ignored"
        if not row:
            if kind == "dispute.won":
                if pay["status"] != "completed":
                    raise ComplianceError("psp_mismatch", f"deposit is {pay['status']}")
                self.conn.execute("INSERT INTO sweeps_reversals (reversal_id, kind, target_id, player_id, amount, status, provider_ref, created_at) "
                                  "VALUES (?,'chargeback',?,?,?,'won',?,?)", (str(uuid.uuid4()), pay["payment_id"], pay["player_id"], d["amount"],
                                                                              d["reference"], self.clock.now().isoformat()))
                return "applied"
            row = self._cash_reversal("chargeback", pay, d["amount"], "open", d["reference"], "card dispute")
            self._stop_player(pay["player_id"], pay["payment_id"], f"deposit={pay['payment_id']} amount={d['amount']}")
        if kind == "dispute.lost":
            self._status(row["reversal_id"], "open", "lost")
        elif kind == "dispute.won":
            self._status(row["reversal_id"], "open", "won")
            debt = self.conn.execute("SELECT * FROM cash_debts WHERE ref_id=?", (row["reversal_id"],)).fetchone()
            short = debt["amount"] - debt["settled"] if debt else 0
            cur = pay["currency"]
            self.wallet.post(idempotency_key=f"cash-won:{row['reversal_id']}", txn_type="deposit_chargeback_won", currency=cur, ref_id=row["reversal_id"],
                             player_id=pay["player_id"], jurisdiction=pay["jurisdiction"],
                             legs=[x for x in ((f"house:psp_clearing:{cur}", -row["amount"]), (f"player:{pay['player_id']}:cash", row["amount"] - short),
                                               (f"house:payment_losses:{cur}", short)) if x[1]])
            if debt:
                self.conn.execute("UPDATE cash_debts SET amount=settled WHERE debt_id=?", (debt["debt_id"],))
            self._cash_event(d["reference"] + ":won", row, pay, "chargeback_won")
        return "applied"

    def _cash_payout_returned(self, d: dict, w: dict) -> str:
        if self.conn.execute("SELECT 1 FROM sweeps_reversals WHERE kind='payout_return' AND target_id=?", (w["payment_id"],)).fetchone():
            return "ignored"
        if w["status"] != "paid" or d["amount"] != w["amount"] or d["currency"] != w["currency"]:
            raise ComplianceError("psp_mismatch", f"withdrawal is {w['status']}")
        rid, cur = str(uuid.uuid4()), w["currency"]
        self.conn.execute("INSERT INTO sweeps_reversals (reversal_id, kind, target_id, player_id, amount, status, provider_ref, created_at) "
                          "VALUES (?,'payout_return',?,?,?,'completed',?,?)", (rid, w["payment_id"], w["player_id"], w["amount"], d["reference"], self.clock.now().isoformat()))
        self.wallet.post(idempotency_key=f"cash-payout-return:{rid}", txn_type="withdrawal_returned", currency=cur, ref_id=w["payment_id"], player_id=w["player_id"],
                         jurisdiction=w["jurisdiction"], legs=[(f"house:psp_clearing:{cur}", -w["amount"]), (f"player:{w['player_id']}:cash", w["amount"])])
        self.conn.execute("UPDATE payments SET status='returned' WHERE payment_id=?", (w["payment_id"],))
        self._cash_event(d["reference"], self.get(rid), w, "payout_return")
        return "applied"

    def _stop_player(self, player_id: str, ref: str, detail: str) -> None:
        if not self.players.get(player_id).get("suspended_reason"):
            self.players.set_suspended(player_id, "card payment disputed")
        if not any(c["rule"] == "payment_dispute" and c["ref_id"] == ref for c in self.players.open_cases(player_id)):
            self.players.open_case(player_id, "payment_dispute", detail, ref_id=ref)

    # ---- a payout the bank sent back -------------------------------------------------------------
    def _payout_returned(self, d: dict) -> str:
        w = self.conn.execute("SELECT * FROM payments WHERE payment_id=? AND direction='withdrawal'", (d["merchant_ref"],)).fetchone()
        if w:
            return self._cash_payout_returned(d, dict(w))
        red = self.sweeps.get_redemption(d["merchant_ref"])
        if self.conn.execute("SELECT 1 FROM sweeps_reversals WHERE kind='payout_return' AND target_id=?", (red["redemption_id"],)).fetchone():
            return "ignored"
        if red["status"] != "paid" or d["amount"] != self.sweeps.payout_amount(red)[0]:
            raise ComplianceError("psp_mismatch", f"redemption is {red['status']}")
        p, rid = self.players.get(red["player_id"]), str(uuid.uuid4())
        self.conn.execute("INSERT INTO sweeps_reversals (reversal_id, kind, target_id, player_id, amount, sc, status, provider_ref, created_at) "
                          "VALUES (?,'payout_return',?,?,?,?,'completed',?,?)",
                          (rid, red["redemption_id"], red["player_id"], d["amount"], red["amount"], d["reference"], self.clock.now().isoformat()))
        self._usd(self.get(rid), -1, "payout_returned", "prize_payouts", d["reference"], "payout_return", d["reference"])
        self.wallet.post(idempotency_key=f"payout-return-sc:{rid}", txn_type="redemption_reversal", currency="SC", ref_id=red["redemption_id"],
                         player_id=red["player_id"], jurisdiction=p["jurisdiction"],
                         legs=[("house:sc_redeemed:SC", -red["amount"]), (f"player:{red['player_id']}:sc", red["amount"])])
        self.conn.execute("UPDATE sweeps_redemptions SET status='returned' WHERE redemption_id=?", (red["redemption_id"],))
        self.wallet.emit("sweeps.redemption", {"redemption_id": red["redemption_id"], "player_id": red["player_id"], "amount": red["amount"], "status": "returned"})
        return "applied"

    # ---- provider messages -------------------------------------------------------------------------
    def verify(self, body: bytes, header: str | None) -> None:
        if not self.secret:
            raise ComplianceError("not_found", "provider messages are not enabled")
        fields = dict(x.split("=", 1) for x in (header or "").split(",") if "=" in x)
        ts = fields.get("t", "")
        if not (ts.isascii() and ts.isdigit() and len(ts) <= 12):
            raise ComplianceError("bad_signature", "missing or malformed signature")
        if not hmac.compare_digest(f"t={ts},v1={fields.get('v1', '')}".encode(), sign_webhook(self.secret, int(ts), body).encode()):
            raise ComplianceError("bad_signature", "wrong signature")
        if abs(self.clock.now().timestamp() - int(ts)) > TOLERANCE_S:
            raise ComplianceError("bad_signature", "the message is too old")

    def receive(self, body: bytes, header: str | None) -> dict:
        self.verify(body, header)
        try:
            ev = json.loads(body)
            eid, kind, data = ev["id"], ev["type"], ev["data"]
            d = {k: data.get(k) for k in ("merchant_ref", "reference", "amount", "currency")}
            ok = all(isinstance(x, str) and 0 < len(x) <= 200 for x in (eid, kind, d["merchant_ref"])) \
                and (d["reference"] is None or isinstance(d["reference"], str) and 0 < len(d["reference"]) <= 200) \
                and (d["amount"] is None or type(d["amount"]) is int)
        except (ValueError, KeyError, TypeError, AttributeError):
            ok = False
        if not ok:
            raise ComplianceError("invalid_params", "unreadable message")
        digest = hashlib.sha256(body).hexdigest()
        seen = self.conn.execute("SELECT body_hash, result FROM psp_events WHERE event_id=?", (eid,)).fetchone()
        if seen:
            if seen["body_hash"] != digest:
                raise ComplianceError("event_conflict", "that message id was already used with other content")
            if seen["result"] not in ("unmatched", "waiting"):
                return {"result": "duplicate"}
            return {"result": self._process(eid, kind, d)}         # it could not be used the first time: perhaps it can now (audit FM4)
        self.conn.execute("INSERT INTO psp_events VALUES (?,?,?,?,?,'waiting',NULL)",
                          (eid, kind, digest, body.decode(errors="replace"), self.clock.now().isoformat()))
        result = self._process(eid, kind, d)
        if result == "applied":
            self.retry_waiting()
        return {"result": result}

    def _process(self, eid: str, kind: str, d: dict) -> str:
        save = lambda result, detail=None: self.conn.execute(
            "UPDATE psp_events SET result=?, detail=? WHERE event_id=? AND result IN ('waiting','unmatched')", (result, detail, eid))
        try:
            with self.wallet.atomic():                       # the message and its effect commit together: applied exactly once
                result = self._apply(kind, d)
                save(result)
        except ComplianceError as e:                         # understood but it does not fit our records (yet): keep it, try again later, show it
            result = "unmatched"
            with self.wallet.atomic():
                save(result, str(e)[:300])
                if kind in ("dispute.opened", "dispute.lost"):          # whatever the amount: this card payment is in dispute
                    hit = self.conn.execute("SELECT player_id FROM sweeps_purchases WHERE purchase_id=? UNION ALL SELECT player_id FROM payments "
                                            "WHERE payment_id=?", (d["merchant_ref"], d["merchant_ref"])).fetchone()
                    if hit:
                        self._stop_player(hit["player_id"], d["merchant_ref"], f"payment={d['merchant_ref']} amount={d['amount']}: {str(e)[:150]}")
        return result

    def retry_waiting(self) -> int:
        """Messages can arrive before the payment they are about is booked. Try them again whenever something was booked."""
        if self.wallet._depth:                               # inside somebody else's transaction a failed attempt could not be undone
            return 0
        n = 0
        for r in self.conn.execute("SELECT event_id, type, body FROM psp_events WHERE result IN ('waiting','unmatched') ORDER BY received_at, rowid LIMIT 200").fetchall():
            data = json.loads(r["body"])["data"]
            n += self._process(r["event_id"], r["type"], {k: data.get(k) for k in ("merchant_ref", "reference", "amount", "currency")}) not in ("unmatched",)
        return n

    def messages(self) -> list[dict]:
        out = []
        for r in self.conn.execute("SELECT * FROM psp_events WHERE result IN ('waiting','unmatched') ORDER BY received_at LIMIT 200").fetchall():
            data = json.loads(r["body"])["data"]
            out.append({"event_id": r["event_id"], "type": r["type"], "received_at": r["received_at"], "why": r["detail"],
                        **{k: data.get(k) for k in ("merchant_ref", "reference", "amount", "currency")}})
        return out

    def close_message(self, event_id: str) -> None:
        if self.conn.execute("UPDATE psp_events SET result='closed' WHERE event_id=? AND result IN ('waiting','unmatched')", (event_id,)).rowcount != 1:
            raise ComplianceError("not_pending", "no such open message")

    def _apply(self, kind: str, d: dict) -> str:
        ref = d["merchant_ref"]
        if kind in ("dispute.opened", "dispute.won", "dispute.lost", "payout.returned", "refund.succeeded"):
            if not d["reference"] or not d["amount"] or d["amount"] <= 0 or not d["currency"]:
                raise ComplianceError("psp_mismatch", "reference, amount or currency missing or wrong")
        if kind.startswith("dispute."):
            return self._dispute(kind, d) if kind in ("dispute.opened", "dispute.won", "dispute.lost") else "ignored"
        if kind == "payout.returned":
            return self._payout_returned(d)
        if kind == "refund.succeeded":
            own = self.conn.execute("SELECT * FROM sweeps_reversals WHERE kind='refund' AND (reversal_id=? OR provider_ref=?)", (ref, d["reference"])).fetchone()
            if own:
                if own["status"] == "pending" and own["amount"] != d["amount"]:
                    # the provider gave back another amount than we asked for: what really happened is booked (audit FM4)
                    self._refund_failed(dict(own))
                    pur, amount = self.check_refund(own["target_id"], d["amount"])
                    self._refund_done(self._start("refund", pur, amount, "pending", (own["reason"] or "") + " (amount as reported by the provider)",
                                                  own["by_staff"], None), d["reference"])
                    return "applied"
                if own["status"] == "pending":
                    self._refund_done(dict(own), d["reference"])
                    return "applied"
                return "ignored"
            pay = self.conn.execute("SELECT * FROM payments WHERE payment_id=? AND direction='deposit'", (ref,)).fetchone()
            if pay:
                self._cash_reversal("refund", dict(pay), d["amount"], "completed", d["reference"], "refunded at the provider")
                return "applied"
            pur, amount = self.check_refund(ref, d["amount"])          # refunded from the provider's own website
            r = self._start("refund", pur, amount, "pending", "refunded at the provider", None, None)
            self._refund_done(r, d["reference"])
            return "applied"
        if kind == "charge.succeeded":
            pur = self.conn.execute("SELECT status FROM sweeps_purchases WHERE purchase_id=?", (ref,)).fetchone()
            pay = self.conn.execute("SELECT status FROM payments WHERE payment_id=?", (ref,)).fetchone()
            if pur and pur["status"] == "pending":
                self.sweeps.resolve_stuck_purchase(ref)
            elif pay and pay["status"] == "pending":
                self.payments.resolve_stuck(ref)
            else:
                if not pur and not pay:
                    raise ComplianceError("not_found", "no such payment")
                if (pur or pay)["status"] == "failed":                 # we told the player it did not go through (audit FM4)
                    raise ComplianceError("charged_after_failure", "the card WAS charged although we gave this payment up: refund it at the provider, "
                                          "or credit the player, then close this message")
                return "ignored"
            return "applied"
        if kind == "payout.paid":
            w = self.conn.execute("SELECT status FROM payments WHERE payment_id=? AND direction='withdrawal'", (ref,)).fetchone()
            if w:
                if w["status"] == "paying":
                    self.payments.resolve_stuck(ref)
                    return "applied"
                return "ignored"
            if self.sweeps.get_redemption(ref)["status"] != "paying":
                return "ignored"
            self.sweeps.resolve_stuck(ref, "provider")
            return "applied"
        return "ignored"
