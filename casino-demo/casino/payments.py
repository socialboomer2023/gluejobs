"""Payments: deposits, withdrawals and a mock payment service provider (PSP).

The platform only ever receives a PSP token (`tok_...`); the server never sees a card number. SAQ-A scope additionally
requires that card data is entered in PSP-hosted fields (iframe/redirect). The demo checkout page is a stand-in form that renders
card fields itself and only sends the token for a fixed set of test cards; replace it with the PSP's hosted fields before real
payments (audit FM-049). The mock PSP declines `tok_decline` and keeps its own record of every movement so the ETL can reconcile
the PSP's daily settlement file against the ledger.
"""
from __future__ import annotations

import csv
import sqlite3
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from .compliance import ComplianceError, PlayerService
from .infra import Clock, EventBus
from .wallet import IdempotencyConflict, Wallet

SCHEMA = """
CREATE TABLE IF NOT EXISTS payments (
    payment_id    TEXT PRIMARY KEY,
    player_id     TEXT NOT NULL,
    jurisdiction  TEXT NOT NULL,
    direction     TEXT NOT NULL,
    amount        INTEGER NOT NULL,
    currency      TEXT NOT NULL,
    status        TEXT NOT NULL,
    psp_reference TEXT,
    created_at    TEXT NOT NULL,
    idempotency_key TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS payment_attempts (
    attempt_id  INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id   TEXT NOT NULL,
    kind        TEXT NOT NULL,
    amount      INTEGER NOT NULL,
    currency    TEXT NOT NULL,
    outcome     TEXT NOT NULL,
    reason      TEXT,
    ref_id      TEXT,
    created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cash_debts (      -- money a player has had but was not entitled to: kept back from withdrawals
    debt_id     TEXT PRIMARY KEY,
    player_id   TEXT NOT NULL,
    amount      INTEGER NOT NULL,
    settled     INTEGER NOT NULL DEFAULT 0,
    currency    TEXT NOT NULL,
    ref_id      TEXT UNIQUE,
    reason      TEXT,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cash_debts ON cash_debts (player_id);
CREATE TABLE IF NOT EXISTS psp_cancelled (
    merchant_ref TEXT NOT NULL,
    direction    TEXT NOT NULL,
    PRIMARY KEY (merchant_ref, direction)
);
CREATE TABLE IF NOT EXISTS psp_ledger (
    psp_reference TEXT PRIMARY KEY,
    merchant_ref  TEXT NOT NULL,
    direction     TEXT NOT NULL,
    amount        INTEGER NOT NULL,
    currency      TEXT NOT NULL,
    settled_at    TEXT NOT NULL
);
"""


def record_attempt(conn, clock, player_id: str, kind: str, amount: int, currency: str, outcome: str, reason: str | None,
                   ref_id: str | None = None) -> None:
    """Permanent record of a payment attempt that did not complete (declined / unconfirmed). Failed attempts used to be deleted,
    which erased fraud-relevant history such as card testing (audit FM-019). No card data is ever stored."""
    conn.execute("INSERT INTO payment_attempts (player_id, kind, amount, currency, outcome, reason, ref_id, created_at) "
                 "VALUES (?,?,?,?,?,?,?,?)", (player_id, kind, amount, currency, outcome, reason, ref_id, clock.now().isoformat()))


class MockPSP:
    def __init__(self, conn: sqlite3.Connection, clock: Clock):
        self.conn, self.clock = conn, clock
        self._drop_from_settlement: set[str] = set()

    def charge(self, token: str, amount: int, currency: str, merchant_ref: str) -> str:
        if token == "tok_decline":
            raise ComplianceError("psp_declined", "the card was declined")
        if token == "tok_insufficient":
            raise ComplianceError("psp_declined", "insufficient funds on this card")
        return self._idempotent(merchant_ref, "deposit", amount, currency)

    def payout(self, amount: int, currency: str, merchant_ref: str, destination: dict | None = None) -> str:
        """`destination` is {"kind": "bank"|"card", "token": provider reference}. A real adapter must refuse to pay without one."""
        return self._idempotent(merchant_ref, "withdrawal", amount, currency)

    def refund(self, charge_ref: str, refund_ref: str, amount: int, currency: str) -> str:
        """Give back all or part of an earlier charge; `refund_ref` is the idempotency key."""
        return self._idempotent(refund_ref, "refund", amount, currency)

    def verify_destination(self, token: str, holder: str) -> str:
        """Check that a payout account exists and belongs to `holder`; returns a masked label. The mock knows one stranger's account."""
        if not token.startswith("tok_bank_") or token == "tok_bank_other":
            raise ComplianceError("payout_method_rejected", "this account could not be confirmed as yours; it must be in your own name")
        return "Bank account ••" + token[-4:]

    def _idempotent(self, merchant_ref: str, direction: str, amount: int, currency: str) -> str:
        """The merchant reference is the PSP idempotency key (audit FM2-002): asking twice for the same payment returns the
        original PSP reference instead of moving money twice. A real adapter must send it as the provider's idempotency key."""
        if self.conn.execute("SELECT 1 FROM psp_cancelled WHERE merchant_ref=? AND direction=?", (merchant_ref, direction)).fetchone():
            raise ComplianceError("psp_cancelled", "this payment reference was cancelled and can no longer be executed")
        row = self.conn.execute("SELECT psp_reference, amount, currency FROM psp_ledger WHERE merchant_ref=? AND direction=?",
                                (merchant_ref, direction)).fetchone()
        if row:
            if row["amount"] != amount or row["currency"] != currency:
                raise ComplianceError("psp_mismatch", "the same payment reference was reused with a different amount")
            return row["psp_reference"]
        return self._record(merchant_ref, direction, amount, currency)

    def _record(self, merchant_ref: str, direction: str, amount: int, currency: str) -> str:
        ref = "psp_" + uuid.uuid4().hex[:12]
        self.conn.execute(
            "INSERT INTO psp_ledger VALUES (?,?,?,?,?,?)",
            (ref, merchant_ref, direction, amount, currency, self.clock.now().isoformat()),
        )
        return ref

    def cancel(self, merchant_ref: str, direction: str) -> bool:
        """Tell the PSP that this payment reference must never be executed (a late or in-flight request is refused).
        A real adapter calls the provider's cancel/void API; the resolver does this BEFORE it refunds a player (audit FM2-010).
        Returns True only if the provider CONFIRMS that it did not and will not move the money. Anything else (already executed, still in
        flight, no clear answer) must return False: the resolver then does not refund (audit FM3-016)."""
        if self.conn.execute("SELECT 1 FROM psp_ledger WHERE merchant_ref=? AND direction=?", (merchant_ref, direction)).fetchone():
            return False
        self.conn.execute("INSERT OR IGNORE INTO psp_cancelled VALUES (?,?)", (merchant_ref, direction))
        return True

    def lookup(self, merchant_ref: str, direction: str) -> list[dict]:
        """What the PSP actually did for this merchant reference. A real adapter calls the provider's status API; the answer
        decides how a stuck payment is resolved (audit FM-009), so it must never be guessed."""
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM psp_ledger WHERE merchant_ref=? AND direction=?", (merchant_ref, direction)).fetchall()]

    def inject_missing_from_settlement(self, merchant_ref: str) -> None:
        """Demo hook: make the PSP 'forget' a transaction so reconciliation has a break to find."""
        self._drop_from_settlement.add(merchant_ref)

    def export_settlement_files(self, lake_root: Path) -> list[Path]:
        """One CSV per settlement date, the shape PSPs typically deliver by SFTP or S3."""
        rows = self.conn.execute("SELECT * FROM psp_ledger ORDER BY settled_at").fetchall()
        by_date: dict[str, list] = {}
        for r in rows:
            if r["merchant_ref"] in self._drop_from_settlement:
                continue
            by_date.setdefault(r["settled_at"][:10], []).append(r)
        out = []
        for d, rs in by_date.items():
            path = Path(lake_root) / "landing" / "psp_settlement" / f"settlement_date={d}" / "settlement.csv"
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("w", newline="") as fh:
                w = csv.writer(fh)
                w.writerow(["psp_reference", "merchant_ref", "direction", "amount_minor", "currency", "settled_at"])
                for r in rs:
                    w.writerow([r["psp_reference"], r["merchant_ref"], r["direction"], r["amount"], r["currency"], r["settled_at"]])
            out.append(path)
        return out


class PaymentService:
    def __init__(self, conn, bus: EventBus, clock: Clock, wallet: Wallet, players: PlayerService,
                 psp: MockPSP, jurisdictions: dict):
        self.conn, self.bus, self.clock, self.wallet, self.players, self.psp, self.jur = (
            conn, bus, clock, wallet, players, psp, jurisdictions)
        conn.executescript(SCHEMA)
        if "hold_reason" not in {r[1] for r in conn.execute("PRAGMA table_info(payments)").fetchall()}:   # databases from before FM-041
            conn.execute("ALTER TABLE payments ADD COLUMN hold_reason TEXT")
        self.disputes = None                                             # set by Platform
        self.payouts = None                                              # set by Platform: payout account and waiting period
        for col in ("decided_by", "decided_at", "paying_at", "hold_until", "dest_kind", "dest_ref", "source_ref"):     # who approved/rejected a held withdrawal (audit FM2-013)
            if col not in {r[1] for r in conn.execute("PRAGMA table_info(payments)").fetchall()}:
                conn.execute(f"ALTER TABLE payments ADD COLUMN {col} TEXT")

    # ---- deposits ------------------------------------------------------------
    def deposit(self, player_id: str, amount: int, token: str, country: str, idempotency_key: str) -> dict:
        prior = self._by_key(player_id, idempotency_key, "deposit", amount)
        if prior:
            return prior
        if amount <= 0:
            raise ComplianceError("invalid_amount")
        p = self.players.get(player_id)
        self.players.assert_can_play(p, country)
        cfg = self.jur[p["jurisdiction"]]

        # 1) record the intent, 2) call the PSP, 3) ledger + status in one atomic step.
        # A crash after (2) leaves a 'pending' row that reconciliation against the PSP file will find;
        # it can never leave money in the ledger that the PSP did not take.
        # The limit check and the pending row are ONE transaction that also counts other in-flight deposits, so two requests
        # (or two processes) cannot both pass the check before either is recorded (audit FM2-002 / TS2-002).
        payment_id = str(uuid.uuid4())
        with self.wallet.atomic():
            prior = self._by_key(player_id, idempotency_key, "deposit", amount)
            if prior:
                return prior
            deposited_today = self._deposited_on(player_id, self.clock.now().date().isoformat(), include_pending=True)
            over_limit = deposited_today + amount > p["daily_deposit_limit"]
            if not over_limit:
                self._insert(payment_id, p, "deposit", amount, "pending", None, idempotency_key, publish=False)
                self.conn.execute("UPDATE payments SET source_ref=? WHERE payment_id=?", (token, payment_id))      # the way back to the card
        if over_limit:                      # outside the transaction, so the 'blocked' event is kept
            self._record_blocked(p, amount, "deposit", "deposit_limit", idempotency_key)
            raise ComplianceError("deposit_limit_exceeded")
        try:
            psp_ref = self.psp.charge(token, amount, p["currency"], payment_id)
        except ComplianceError as e:
            self.conn.execute("DELETE FROM payments WHERE payment_id=?", (payment_id,))
            record_attempt(self.conn, self.clock, player_id, "deposit", amount, p["currency"], "declined", getattr(e, "code", str(e))[:100], payment_id)
            raise
        except Exception as e:
            # The PSP may or may not have charged the card: leave the row 'pending' for resolve_stuck(), never guess.
            record_attempt(self.conn, self.clock, player_id, "deposit", amount, p["currency"], "unconfirmed", type(e).__name__, payment_id)
            raise ComplianceError("payment_unconfirmed", "we could not confirm this payment; it is queued for review") from e
        self._complete_deposit(payment_id, p, player_id, amount, psp_ref)
        return self._get(payment_id)

    def _complete_deposit(self, payment_id, p, player_id, amount, psp_ref):
        cfg = self.jur[p["jurisdiction"]]
        with self.wallet.atomic():
            self.wallet.post(
                idempotency_key=f"dep:{payment_id}", txn_type="deposit", currency=p["currency"],
                ref_id=payment_id, player_id=player_id, jurisdiction=p["jurisdiction"],
                legs=[(f"house:psp_clearing:{p['currency']}", -amount), (f"player:{player_id}:cash", amount)],
            )
            self._transition(payment_id, ("pending",), "completed")
            self.conn.execute("UPDATE payments SET psp_reference=? WHERE payment_id=?", (psp_ref, payment_id))
            self._publish(self._get(payment_id))
            # Real-time AML rule: large single deposit opens a source-of-funds case, in the same transaction (audit TS4-015).
            if amount >= cfg["aml_large_deposit_threshold"]:
                self.players.open_case(player_id, "large_deposit", f"amount={amount}", ref_id=payment_id)
        if self.disputes:
            self.disputes.retry_waiting()                # a message about this deposit may have come first

    # ---- withdrawals ----------------------------------------------------------
    def request_withdrawal(self, player_id: str, amount: int, country: str, idempotency_key: str) -> dict:
        prior = self._by_key(player_id, idempotency_key, "withdrawal", amount)
        if prior:
            return prior
        if amount <= 0:
            raise ComplianceError("invalid_amount")
        self.players.assert_open()
        p = self.players.get(player_id)
        if p["kyc_status"] != "verified":
            raise ComplianceError("kyc_not_verified")
        self.players.check_geo(p, country)
        cfg = self.jur[p["jurisdiction"]]
        debt = self.debt(player_id)
        if debt and amount > self.wallet.player_balance(player_id) - debt:
            raise ComplianceError("insufficient_redeemable", f"{debt / 100:,.2f} {p['currency']} are kept back for a disputed payment")
        payment_id = str(uuid.uuid4())
        dest = self.payouts.cash_destination(player_id, amount) if self.payouts else None
        hold_until = self.payouts.hold_until(player_id, "payments") if self.payouts else None

        hold_reason = None
        if p.get("suspended_reason"):
            hold_reason = "account_suspended"
        elif self.players.open_cases(player_id):
            hold_reason = "open_aml_case"
        else:
            funded, wagered, low = self._low_wagering(p)
            if low:
                hold_reason = "low_wagering_before_withdrawal"
            elif hold_until:
                hold_reason = "recent_card_payment"
            elif self.review_from and (amount + self._paid_out(player_id, 24) >= self.review_from or not self._paid_out(player_id)):
                hold_reason = "large_or_first_withdrawal"          # a stolen account or a game error is looked at before the money is gone (FM4-020)

        with self.wallet.atomic():
            # Move funds out of the playable balance first, so they cannot be wagered while in review.
            self.wallet.post(
                idempotency_key=f"wdr-req:{payment_id}", txn_type="withdrawal_request", currency=p["currency"],
                ref_id=payment_id, player_id=player_id, jurisdiction=p["jurisdiction"],
                legs=[(f"player:{player_id}:cash", -amount), (f"player:{player_id}:pending_withdrawal", amount)],
                no_overdraft=(f"player:{player_id}:cash",),
            )
            self._insert(payment_id, p, "withdrawal", amount, "held" if hold_reason else "approved", None,
                         idempotency_key)
            if hold_reason:                      # persist WHY it is held so a reviewer can see it (audit FM-041)
                self.conn.execute("UPDATE payments SET hold_reason=? WHERE payment_id=?", (hold_reason, payment_id))
            self.conn.execute("UPDATE payments SET hold_until=?, dest_kind=?, dest_ref=? WHERE payment_id=?",
                              (hold_until, dest["kind"] if dest else None, dest["ref"] if dest else None, payment_id))
        if hold_reason == "low_wagering_before_withdrawal":
            self.players.open_case(player_id, hold_reason, f"funded={funded} wagered={wagered}", ref_id=payment_id)
        if not hold_reason:
            self._payout(payment_id)
        return self._get(payment_id)

    review_from: int = 0             # set by Platform: cash payouts from this sum per 24 hours, and a player's first, wait for finance; 0 = off

    def _paid_out(self, player_id: str, hours: int | None = None) -> int:
        since = (self.clock.now() - timedelta(hours=hours)).isoformat() if hours else ""
        return int(self.conn.execute("SELECT COALESCE(SUM(amount),0) FROM payments WHERE player_id=? AND direction='withdrawal' AND status IN "
                                     "('approved','paying','paid') AND created_at>=?", (player_id, since)).fetchone()[0])

    def _low_wagering(self, p: dict) -> tuple[int, int, bool]:
        """Wagering requirement: everything that put money in the account (deposits AND staff credits) must be turned over
        `ratio` times before it can be cashed out."""
        back = self.conn.execute("SELECT COALESCE(SUM(r.amount),0) FROM sweeps_reversals r JOIN payments d ON d.payment_id=r.target_id AND d.direction='deposit' "
                                 "WHERE r.player_id=? AND r.status IN ('completed','open','lost')", (p["player_id"],)).fetchone()[0]
        funded = self._sum(p["player_id"], "deposit", "completed") - back + self._credited(p["player_id"])
        wagered = self._wagered(p["player_id"])
        return funded, wagered, bool(funded) and self._unplayed(p) > 0

    def _unplayed(self, p: dict) -> float:
        """What still has to be played: each amount paid in needs its own play AFTER it arrived; earlier play does not count (audit EV4-002)."""
        ratio, cash = self.jur[p["jurisdiction"]]["aml_min_wager_ratio_before_withdrawal"], f"player:{p['player_id']}:cash"
        left, seen = 0.0, 0
        for r in self.conn.execute(
                "SELECT * FROM (SELECT t.txn_type kind, p.amount, p.seq, SUM(CASE WHEN t.txn_type='bet' THEN -p.amount ELSE 0 END) OVER (ORDER BY p.seq) played "
                "FROM postings p JOIN transactions t USING (txn_id) WHERE p.account_id=?) WHERE kind IN "
                "('deposit','admin_adjustment','deposit_refund','deposit_chargeback','deposit_chargeback_won') ORDER BY seq", (cash,)).fetchall():
            left = max(0.0, max(0.0, left - (r["played"] - seen)) + ratio * r["amount"])
            seen = r["played"]
        return max(0.0, left - (self._wagered(p["player_id"]) - seen))

    def needs_override(self, w: dict) -> bool:
        """Paying this withdrawal is an admin's decision: a case is open, or the money has still not been played through,
        whatever this request was first held for (FM3-022)."""
        return bool(self.players.open_cases(w["player_id"])) or (
            w["status"] == "held" and self._low_wagering(self.players.get(w["player_id"]))[2])

    def review_withdrawal(self, payment_id: str, approve: bool, aml_override: bool = False, staff: str | None = None) -> dict:
        """Approving or rejecting a withdrawal never closes AML cases (audit FM-007). Paying out while a case is open needs
        an explicit `aml_override`, which the API grants only to admins; the case stays open and keeps blocking."""
        w = self._get(payment_id)
        if w["status"] != "held":
            raise ComplianceError("not_held")
        if approve and self.players.get(w["player_id"]).get("suspended_reason"):
            # re-check at decision time: a player suspended after the withdrawal was held must not be paid (audit FM-040)
            raise ComplianceError("account_suspended", "the player is suspended; reinstate them before approving, or reject")
        if approve:
            self.players.assert_open()
        if approve and self.payouts:
            self.payouts.assert_hold_over(self.payouts.later(w["hold_until"], self.payouts.hold_until(w["player_id"], "payments")))
            self.payouts.fill_destination("payments", "payment_id", w)
        if approve and self.needs_override(w) and not aml_override:
            raise ComplianceError("aml_case_open", "an open AML case holds this withdrawal; an admin must release it")
        if approve:
            # Compare-and-set (audit FM2-002): only ONE caller can move held -> approved, even across processes.
            self._transition(payment_id, ("held",), "approved")
            self._record_decision(payment_id, staff)
            self._payout(payment_id)
        else:
            with self.wallet.atomic():                      # the claim and the refund commit together, or neither does
                self._transition(payment_id, ("held",), "rejected")
                self._record_decision(payment_id, staff)
                self.wallet.post(
                    idempotency_key=f"wdr-rev:{payment_id}", txn_type="withdrawal_reversal", currency=w["currency"],
                    ref_id=payment_id, player_id=w["player_id"], jurisdiction=w["jurisdiction"],
                    legs=[(f"player:{w['player_id']}:pending_withdrawal", -w["amount"]), (f"player:{w['player_id']}:cash", w["amount"])],
                )
                self._publish(self._get(payment_id))
            # A rejection returns the funds, so the automatic low-wagering case of THIS request has served its purpose (the wagering
            # ratio is re-checked on every new request). Every other case, also of another withdrawal, keeps blocking (FM3-022).
            for case in self.players.open_cases(w["player_id"]):
                if case["rule"] == "low_wagering_before_withdrawal" and case["ref_id"] == payment_id:
                    self.players.close_case(case["case_id"], "closed_withdrawal_rejected")
        return self._get(payment_id)

    def _payout(self, payment_id: str) -> None:
        w = self._get(payment_id)
        self.players.assert_open()
        # 'paying' is committed BEFORE the PSP is called: if we crash after the PSP pays, the row shows it
        # was in flight and reconciliation resolves it; it is never silently re-paid (status check below).
        if w["status"] not in ("approved",):
            raise ComplianceError("not_held", f"withdrawal is {w['status']}")
        self._transition(payment_id, ("approved",), "paying")      # compare-and-set: a second caller loses here, before any PSP call
        self.conn.execute("UPDATE payments SET paying_at=? WHERE payment_id=?", (self.clock.now().isoformat(), payment_id))
        dest = self.payouts.destination(w["dest_kind"], w["dest_ref"]) if self.payouts else None
        try:
            psp_ref = self.psp.payout(w["amount"], w["currency"], payment_id, **({"destination": dest} if dest else {}))
        except Exception as e:
            # Outcome unknown: stay 'paying' (funds remain ring-fenced) and let resolve_stuck() ask the PSP. Never re-pay blindly.
            raise ComplianceError("payout_unconfirmed", "the payout could not be confirmed; it is queued for review") from e
        self._finish_payout(w, payment_id, psp_ref)

    def _finish_payout(self, w, payment_id, psp_ref):
        with self.wallet.atomic():
            self.wallet.post(
                idempotency_key=f"wdr-pay:{payment_id}", txn_type="withdrawal_paid", currency=w["currency"],
                ref_id=payment_id, player_id=w["player_id"], jurisdiction=w["jurisdiction"],
                legs=[(f"player:{w['player_id']}:pending_withdrawal", -w["amount"]), (f"house:psp_clearing:{w['currency']}", w["amount"])],
            )
            self._transition(payment_id, ("paying",), "paid")
            self.conn.execute("UPDATE payments SET psp_reference=? WHERE payment_id=?", (psp_ref, payment_id))
            self._publish(self._get(payment_id))

    # ---- stuck payments (audit FM-009) ---------------------------------------------------
    RESOLVE_MIN_AGE_MINUTES = 15

    def assert_old_enough(self, created_at: str) -> None:
        if self.clock.now() - datetime.fromisoformat(created_at) < timedelta(minutes=self.RESOLVE_MIN_AGE_MINUTES):
            raise ComplianceError("too_recent", f"wait at least {self.RESOLVE_MIN_AGE_MINUTES} minutes after the request before "
                                  "concluding that the PSP did not execute it")

    def settle_with_provider(self, ref: str, direction: str, amount: int, currency: str, sent_at: str) -> dict | None:
        """What became of a payment whose answer never arrived: the provider's record, or None once the provider has CONFIRMED that it
        did not and will not happen. Every unclear answer is an error, never a guess (audit FM3-016)."""
        def ask() -> dict | None:
            records = self.psp.lookup(ref, direction)
            if len(records) > 1:
                raise ComplianceError("psp_ambiguous", "the PSP shows more than one record for this payment; handle it manually")
            if records and (records[0]["amount"] != amount or records[0]["currency"] != currency):
                raise ComplianceError("psp_mismatch", "the PSP amount or currency differs from our record; handle it manually")
            return records[0] if records else None
        rec = ask()
        if rec:
            return rec
        # "The PSP has no record" only means "not YET": wait from the moment the PSP was called (not from the player's request, which may
        # have waited hours for a reviewer), cancel the reference at the PSP, and look once more.
        self.assert_old_enough(sent_at)
        cancelled = self.psp.cancel(ref, direction) is True
        rec = ask()
        if rec:
            return rec
        if not cancelled:
            raise ComplianceError("psp_cancel_unconfirmed", "the PSP did not confirm that this payment is cancelled; nothing was changed. "
                                  "Try again later or ask the PSP")
        return None

    def stuck(self, older_than_minutes: int = 10) -> list[dict]:
        cutoff = (self.clock.now() - timedelta(minutes=older_than_minutes)).isoformat()
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM payments WHERE status IN ('pending','paying','approved') AND COALESCE(paying_at, decided_at, created_at) <= ? ORDER BY created_at", (cutoff,)).fetchall()]

    def resolve_stuck(self, payment_id: str) -> dict:
        """Ask the PSP what really happened, then book the matching entries with the SAME idempotency keys the normal path
        uses (so nothing can be posted twice):
          deposit    pending: PSP charged -> credit the player; PSP has no charge -> mark failed (no ledger entry)
          withdrawal paying : PSP paid    -> book the payout;   PSP has no payout -> return funds to the player (compensating entry)
        Ambiguous answers (more than one PSP record) are refused for manual handling."""
        w = self._get(payment_id)
        if w["status"] == "approved":              # stopped between approval and payment: the PSP was never called, so review it again (FM3-019)
            self.assert_old_enough(w["decided_at"] or w["created_at"])
            with self.wallet.atomic():
                self._transition(payment_id, ("approved",), "held")
                self.conn.execute("UPDATE payments SET decided_by=NULL, decided_at=NULL, hold_reason=COALESCE(hold_reason, 'interrupted') WHERE payment_id=?",
                                  (payment_id,))
                self._publish(self._get(payment_id))
            return self._get(payment_id)
        if w["status"] not in ("pending", "paying"):
            raise ComplianceError("not_stuck", f"payment is {w['status']}")
        direction = "deposit" if w["direction"] == "deposit" else "withdrawal"
        p = self.players.get(w["player_id"])
        rec = self.settle_with_provider(payment_id, direction, w["amount"], w["currency"], w["paying_at"] or w["created_at"])
        records = [rec] if rec else []
        if w["direction"] == "deposit":
            if records:
                self._complete_deposit(payment_id, p, w["player_id"], w["amount"], records[0]["psp_reference"])
            else:
                self._transition(payment_id, ("pending",), "failed")
        else:
            if records:
                self._finish_payout(w, payment_id, records[0]["psp_reference"])
            else:
                with self.wallet.atomic():
                    self.wallet.post(
                        idempotency_key=f"wdr-rev:{payment_id}", txn_type="withdrawal_reversal", currency=w["currency"],
                        ref_id=payment_id, player_id=w["player_id"], jurisdiction=w["jurisdiction"],
                        legs=[(f"player:{w['player_id']}:pending_withdrawal", -w["amount"]), (f"player:{w['player_id']}:cash", w["amount"])])
                    self._transition(payment_id, ("paying",), "failed")
                    self._publish(self._get(payment_id))
        return self._get(payment_id)

    # ---- money a player owes ------------------------------------------------------------
    def add_debt(self, player_id: str, amount: int, currency: str, ref_id: str, reason: str) -> None:
        self.conn.execute("INSERT OR IGNORE INTO cash_debts (debt_id, player_id, amount, currency, ref_id, reason, created_at) VALUES (?,?,?,?,?,?,?)",
                          (str(uuid.uuid4()), player_id, amount, currency, ref_id, reason, self.clock.now().isoformat()))

    def debt(self, player_id: str) -> int:
        return int(self.conn.execute("SELECT COALESCE(SUM(amount-settled),0) FROM cash_debts WHERE player_id=?", (player_id,)).fetchone()[0])

    def settle_debt(self, player_id: str) -> dict:
        """Take what the player owes from the cash they have now."""
        taken = 0
        with self.wallet.atomic():
            for r in self.conn.execute("SELECT * FROM cash_debts WHERE player_id=? AND amount>settled ORDER BY created_at, rowid", (player_id,)).fetchall():
                n = min(r["amount"] - r["settled"], max(0, self.wallet.player_balance(player_id)))
                if n <= 0:
                    break
                cash, loss = f"player:{player_id}:cash", f"house:payment_losses:{r['currency']}"
                self.wallet.ensure_account(loss, "house", "payment_losses", r["currency"])
                self.wallet.post(idempotency_key=f"cash-debt:{r['debt_id']}:{r['settled']}", txn_type="debt_settled", currency=r["currency"], ref_id=r["ref_id"],
                                 player_id=player_id, jurisdiction=self.players.get(player_id)["jurisdiction"], legs=[(cash, -n), (loss, n)], no_overdraft=(cash,))
                self.conn.execute("UPDATE cash_debts SET settled=settled+? WHERE debt_id=?", (n, r["debt_id"]))
                taken += n
        return {"player_id": player_id, "settled": taken, "debt": self.debt(player_id)}

    # ---- helpers ----------------------------------------------------------------
    def _insert(self, payment_id, p, direction, amount, status, psp_ref, key, publish=True):
        # Idempotency keys are scoped to the player, so one player can never read or replay another's payment.
        self.conn.execute(
            "INSERT INTO payments (payment_id, player_id, jurisdiction, direction, amount, currency, status, psp_reference, "
            "created_at, idempotency_key) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (payment_id, p["player_id"], p["jurisdiction"], direction, amount, p["currency"], status, psp_ref,
             self.clock.now().isoformat(), f"{p['player_id']}:{key}"),
        )
        if publish:
            self._publish(self._get(payment_id))

    def _record_blocked(self, p, amount, direction, reason, key):
        self.wallet.emit("payment.blocked", {
            "player_id": p["player_id"], "jurisdiction": p["jurisdiction"], "direction": direction,
            "amount": amount, "reason": reason,
        })

    def _publish(self, payment: dict) -> None:
        self.wallet.emit("payment." + payment["direction"], {k: payment[k] for k in (
            "payment_id", "player_id", "jurisdiction", "direction", "amount", "currency", "status", "psp_reference")})

    def _record_decision(self, payment_id: str, staff: str | None) -> None:
        if staff:
            self.conn.execute("UPDATE payments SET decided_by=?, decided_at=? WHERE payment_id=?",
                              (staff, self.clock.now().isoformat(), payment_id))

    def _transition(self, payment_id: str, from_statuses: tuple, to: str) -> None:
        """Atomic compare-and-set of a payment's status. Raises not_held if another caller (or process) already moved it."""
        q = ",".join("?" * len(from_statuses))
        cur = self.conn.execute(f"UPDATE payments SET status=? WHERE payment_id=? AND status IN ({q})", (to, payment_id, *from_statuses))
        if cur.rowcount != 1:
            raise ComplianceError("not_held", f"payment is {self._get(payment_id)['status']}")

    def _set_status(self, payment_id, status):
        self.conn.execute("UPDATE payments SET status=? WHERE payment_id=?", (status, payment_id))

    def _get(self, payment_id: str) -> dict:
        row = self.conn.execute("SELECT * FROM payments WHERE payment_id=?", (payment_id,)).fetchone()
        if not row:
            raise ComplianceError("not_found", "no such payment")
        return dict(row)

    def _by_key(self, player_id: str, key: str, direction: str, amount: int) -> dict | None:
        """The earlier answer to the same request. The same key with another amount or direction is refused (audit FM3-020)."""
        r = self.conn.execute("SELECT * FROM payments WHERE idempotency_key=?", (f"{player_id}:{key}",)).fetchone()
        if r and (r["direction"], r["amount"]) != (direction, amount):
            raise IdempotencyConflict(f"idempotency key {key!r} was already used for a different request")
        return dict(r) if r else None

    def _credited(self, player_id: str) -> int:
        """Money staff added to the account (not a deposit). It carries the same wagering requirement."""
        return int(self.wallet.conn.execute(
            "SELECT COALESCE(SUM(p.amount),0) FROM postings p JOIN transactions t USING (txn_id) "
            "WHERE t.txn_type='admin_adjustment' AND p.account_id=?", (f"player:{player_id}:cash",)).fetchone()[0])

    def _deposited_on(self, player_id: str, day: str, include_pending: bool = False) -> int:
        sts = "('completed','pending')" if include_pending else "('completed')"
        return int(self.conn.execute(
            f"SELECT COALESCE(SUM(amount),0) FROM payments WHERE player_id=? AND direction='deposit' "
            f"AND status IN {sts} AND substr(created_at,1,10)=?", (player_id, day)).fetchone()[0])

    def _sum(self, player_id: str, direction: str, status: str) -> int:
        return int(self.conn.execute(
            "SELECT COALESCE(SUM(amount),0) FROM payments WHERE player_id=? AND direction=? AND status=?",
            (player_id, direction, status)).fetchone()[0])

    def _wagered(self, player_id: str) -> int:
        return -int(self.wallet.conn.execute(
            "SELECT COALESCE(SUM(p.amount),0) FROM postings p JOIN transactions t USING (txn_id) "
            "WHERE t.txn_type='bet' AND p.account_id=?", (f"player:{player_id}:cash",)).fetchone()[0])
