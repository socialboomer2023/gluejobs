"""Where prize and withdrawal money goes: the player's verified payout account, the way back to the paying card, and the waiting
period after a card purchase (audit FM3-043, FM3-013).

Every payout carries a destination fixed when the player asked. Changing the account later does not move a queued payment.
"""
from __future__ import annotations

import hashlib
import hmac
import uuid
from datetime import datetime, timedelta

from .compliance import ComplianceError

CHANGE_WAIT_HOURS = 24          # a REPLACED account can be used only after this: time to notice a stolen login
CARD_RETURN_DAYS = 180          # cards accept money back for a limited time; older purchases no longer claim a prize

SCHEMA = """
CREATE TABLE IF NOT EXISTS payout_methods (
    method_id   TEXT PRIMARY KEY,
    player_id   TEXT NOT NULL,
    kind        TEXT NOT NULL,          -- bank
    token       TEXT NOT NULL,          -- the provider's reference; never an account number
    label       TEXT NOT NULL,          -- masked, for display
    status      TEXT NOT NULL,          -- verified | replaced
    created_at  TEXT NOT NULL,
    usable_from TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payout_methods_player ON payout_methods (player_id, status);
"""


class PayoutService:
    def __init__(self, conn, clock, wallet, players, psp, config, key: bytes | None = None):
        self.conn, self.clock, self.wallet, self.players, self.psp, self.config = conn, clock, wallet, players, psp, config
        self._key = key
        conn.executescript(SCHEMA)

    # ---- signatures (audit TS4-008): a token changed in the database would send the money elsewhere ------------
    FIELDS = ("method_id", "player_id", "kind", "token", "label", "status", "created_at", "usable_from")

    def _mac(self, r) -> str:
        msg = "|".join(f"{len(str(r[f]))}:{r[f]}" for f in self.FIELDS)
        return hmac.new(self._key, ("payout|" + msg).encode(), hashlib.sha256).hexdigest()

    def ok(self, r) -> bool:
        return not self._key or hmac.compare_digest(r["mac"] or "", self._mac(r))

    def sign(self, method_id: str) -> None:
        r = self.conn.execute("SELECT * FROM payout_methods WHERE method_id=?", (method_id,)).fetchone()
        if self._key:
            self.conn.execute("UPDATE payout_methods SET mac=? WHERE method_id=?", (self._mac(r), method_id))

    def sign_all(self) -> None:
        for r in self.conn.execute("SELECT method_id FROM payout_methods").fetchall():
            self.sign(r["method_id"])

    def changed(self, conn) -> list[str]:
        return [f"payout account of player {r['player_id']}" for r in conn.execute("SELECT * FROM payout_methods").fetchall() if not self.ok(r)]

    def _assert_unchanged(self, r) -> None:
        if not self.ok(r):
            raise ComplianceError("payout_record_changed", "this payout account was changed outside the application; do not pay, investigate")

    # ---- the payout account --------------------------------------------------------------
    def current(self, player_id: str) -> dict | None:
        r = self.conn.execute("SELECT * FROM payout_methods WHERE player_id=? AND status='verified'", (player_id,)).fetchone()
        return dict(r) if r else None

    def view(self, player_id: str) -> dict | None:
        m = self.current(player_id)
        return {k: m[k] for k in ("method_id", "kind", "label", "usable_from")} if m else None

    def add(self, player_id: str, token: str) -> dict:
        """The provider confirms that the account exists and belongs to the player before it is accepted."""
        p = self.players.get(player_id)
        if p.get("suspended_reason"):
            raise ComplianceError("account_suspended", "your account is suspended; contact support")
        label = self.psp.verify_destination(token, p["name"])
        now = self.clock.now()
        with self.wallet.atomic():
            old = self.current(player_id)
            had = self.conn.execute("SELECT 1 FROM payout_methods WHERE player_id=?", (player_id,)).fetchone()
            if old and old["token"] == token:
                return self.view(player_id)
            self.conn.execute("UPDATE payout_methods SET status='replaced' WHERE player_id=? AND status='verified'", (player_id,))
            if old:
                self.sign(old["method_id"])
            mid = str(uuid.uuid4())
            self.conn.execute("INSERT INTO payout_methods (method_id, player_id, kind, token, label, status, created_at, usable_from) VALUES (?,?,?,?,?,?,?,?)",
                              (mid, player_id, "bank", token, label, "verified", now.isoformat(),
                               (now + timedelta(hours=CHANGE_WAIT_HOURS if had else 0)).isoformat()))
            self.sign(mid)
            self.wallet.emit("payout.method_changed", {"player_id": player_id, "first": not had})
        return self.view(player_id)

    def usable(self, player_id: str) -> dict:
        m = self.current(player_id)
        if not m:
            raise ComplianceError("payout_method_required", "add a payout account in your own name first")
        self._assert_unchanged(m)
        if datetime.fromisoformat(m["usable_from"]) > self.clock.now():
            raise ComplianceError("payout_method_waiting", f"your new payout account can be used from {m['usable_from'][:16].replace('T', ' ')} UTC")
        return m

    def fill_destination(self, table: str, id_col: str, row: dict) -> None:
        """A request from before destinations were recorded goes to the player's present account, or waits until there is one."""
        if self.config.require_payout_method and not row["dest_kind"]:
            m = self.usable(row["player_id"])
            self.conn.execute(f"UPDATE {table} SET dest_kind='bank', dest_ref=? WHERE {id_col}=?", (m["method_id"], row[id_col]))
            if table == "sweeps_redemptions":
                self.conn.execute("UPDATE sweeps_redemptions SET dest_label=? WHERE redemption_id=?", (m["label"], row[id_col]))

    def destination(self, kind: str | None, ref: str | None) -> dict | None:
        """What the provider is told: a bank account token, or the card the money came from."""
        if kind == "card":
            return {"kind": "card", "token": ref}
        if kind == "bank":
            m = self.conn.execute("SELECT * FROM payout_methods WHERE method_id=?", (ref,)).fetchone()
            if m:
                self._assert_unchanged(m)
            return {"kind": "bank", "token": m["token"]} if m else None
        return None

    # ---- return to source ----------------------------------------------------------------
    def owed_to_cards(self, player_id: str) -> list[tuple[str, int]]:
        """Per paying card, oldest first: what was bought with it in the last 180 days, less refunds and less what already went back."""
        since = (self.clock.now() - timedelta(days=CARD_RETURN_DAYS)).isoformat()
        out = []
        for r in self.conn.execute(
                "SELECT source_ref, SUM(price - refunded) paid, MIN(rowid) first FROM sweeps_purchases WHERE player_id=? AND status='completed' "
                "AND source_ref IS NOT NULL AND created_at>=? GROUP BY source_ref ORDER BY first", (player_id, since)).fetchall():
            if self.conn.execute("SELECT 1 FROM sweeps_redemptions WHERE player_id=? AND dest_kind='card' AND dest_ref=? AND status='returned'",
                                 (player_id, r["source_ref"])).fetchone():
                continue                                  # this card does not take money any more: use the payout account (audit TS4-005)
            back = self.conn.execute(
                "SELECT COALESCE(SUM(amount),0) FROM sweeps_redemptions WHERE player_id=? AND dest_kind='card' AND dest_ref=? AND created_at>=? "
                "AND status IN ('pending_review','held','approved','paying','paid')", (player_id, r["source_ref"], since)).fetchone()[0]
            if r["paid"] > back:
                out.append((r["source_ref"], int(r["paid"] - back)))
        return out

    def split(self, player_id: str, amount: int) -> list[dict]:
        """Cards first, the rest to the payout account. One entry per payment to make."""
        parts, left = [], amount
        if self.config.return_to_source:
            for ref, owed in self.owed_to_cards(player_id):
                take = min(left, owed)
                if take:
                    parts.append({"amount": take, "kind": "card", "ref": ref, "label": "Card used for the purchase"})
                    left -= take
        if left:
            if self.config.require_payout_method or self.current(player_id):
                m = self.usable(player_id)
                parts.append({"amount": left, "kind": "bank", "ref": m["method_id"], "label": m["label"]})
            else:
                parts.append({"amount": left, "kind": None, "ref": None, "label": None})
        return parts

    def cash_destination(self, player_id: str, amount: int) -> dict | None:
        """The same rule for the cash model (audit EV4-011). One withdrawal is one payment, so the part for a card has to be asked for first."""
        if self.config.return_to_source:
            since = (self.clock.now() - timedelta(days=CARD_RETURN_DAYS)).isoformat()
            for r in self.conn.execute(
                    "SELECT source_ref, SUM(amount - COALESCE((SELECT SUM(v.amount) FROM sweeps_reversals v WHERE v.target_id=payments.payment_id AND v.status IN "
                    "('completed','open','lost')),0)) paid, MIN(rowid) first FROM payments WHERE player_id=? AND direction='deposit' AND status='completed' "
                    "AND source_ref IS NOT NULL AND created_at>=? GROUP BY source_ref ORDER BY first", (player_id, since)).fetchall():
                back, bad = self.conn.execute(
                    "SELECT COALESCE(SUM(CASE WHEN status IN ('held','approved','paying','paid') THEN amount END),0), COALESCE(SUM(status='returned'),0) FROM payments "
                    "WHERE player_id=? AND direction='withdrawal' AND dest_kind='card' AND dest_ref=? AND created_at>=?", (player_id, r["source_ref"], since)).fetchone()
                owed = r["paid"] - back
                if bad or owed <= 0:
                    continue
                if amount > owed:
                    raise ComplianceError("return_to_card_first", f"the first {owed / 100:,.2f} must go back to the card you paid with: "
                                          "ask for that amount first, then for the rest")
                return {"kind": "card", "ref": r["source_ref"]}
        m = self.usable(player_id) if self.config.require_payout_method else None
        return {"kind": "bank", "ref": m["method_id"]} if m else None

    @staticmethod
    def later(a: str | None, b: str | None) -> str | None:
        return max(a or "", b or "") or None

    # ---- waiting period ------------------------------------------------------------------
    def hold_until(self, player_id: str, table: str = "sweeps_purchases") -> str | None:
        """Money from a recent card payment can still be disputed, so it is not paid out yet."""
        days = self.config.purchase_hold_days
        if not days:
            return None
        where = "status='completed'" + (" AND direction='deposit'" if table == "payments" else "")
        last = self.conn.execute(f"SELECT MAX(created_at) FROM {table} WHERE player_id=? AND {where}", (player_id,)).fetchone()[0]
        if not last:
            return None
        until = datetime.fromisoformat(last) + timedelta(days=days)
        return until.isoformat() if until > self.clock.now() else None

    def assert_hold_over(self, hold_until: str | None) -> None:
        if hold_until and datetime.fromisoformat(hold_until) > self.clock.now():
            raise ComplianceError("purchase_hold", f"a card payment is still in its waiting period until {hold_until[:16].replace('T', ' ')} UTC; "
                                  "this cannot be paid before then")
