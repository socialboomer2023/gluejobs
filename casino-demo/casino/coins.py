"""The two play currencies of the sweepstakes model, kept in the same double-entry ledger as everything else.

GC  Gold Coins    play only, no cash value.            account  player:<id>:gc
SC  Sweeps Coins  redeemable for prizes after 1x play. account  player:<id>:sc          (counts toward redemption)
                                                       account  player:<id>:sc_locked   (sign-up bonus: playable, but the
                                                                                         bonus itself can never be redeemed)

Both coins use the same 2-decimal minor units as money elsewhere (1 SC = 100 units), so every game, limit and display
works unchanged. Coins are never created without a balancing house leg: issuance comes out of `house:gc_issuance` and
`house:sc_issuance`, game stakes go to `house:game_revenue:<coin>`, redeemed SC go to `house:sc_redeemed`.

Rule for the locked bonus: a stake uses locked SC first. On a win, the part of the payout that belongs to the locked stake
returns to the locked bucket (up to the amount staked from it); everything above that is a winning and becomes redeemable.
"""
from __future__ import annotations

from .compliance import ComplianceError

COINS = ("GC", "SC")
SCHEMA = """
CREATE TABLE IF NOT EXISTS coin_state (
    player_id   TEXT PRIMARY KEY,
    sc_required INTEGER NOT NULL DEFAULT 0,   -- SC that must be staked before redemption (each grant x the rule of its day)
    sc_wagered  INTEGER NOT NULL DEFAULT 0,   -- all SC staked, ever (also drives VIP)
    gc_wagered  INTEGER NOT NULL DEFAULT 0,
    rounds      INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS round_stakes (
    round_id TEXT PRIMARY KEY,
    locked   INTEGER NOT NULL DEFAULT 0,
    free     INTEGER NOT NULL DEFAULT 0
);
"""
# How often the coins of one grant must be played. A later change of the rule does not reach back to them (audit FM3-086).
GRANTS = ("CREATE TABLE IF NOT EXISTS coin_grants (grant_key TEXT PRIMARY KEY, player_id TEXT NOT NULL, ref_id TEXT, amount INTEGER NOT NULL, "
          "x INTEGER NOT NULL)", "CREATE INDEX IF NOT EXISTS idx_coin_grants_ref ON coin_grants (player_id, ref_id)")


def acct(player_id: str, coin: str, bucket: str = "") -> str:
    return f"player:{player_id}:{coin.lower()}{('_' + bucket) if bucket else ''}"


class CoinBook:
    def __init__(self, wallet):
        self.wallet = wallet
        self.playthrough_x = lambda: 1         # set by SweepsService: the rule for coins granted now
        wallet.conn.executescript(SCHEMA)
        if not wallet.conn.execute("SELECT 1 FROM coin_state LIMIT 1").fetchone():
            self.multiply_old_requirements()   # a new database: only creates the table

    def multiply_old_requirements(self) -> None:
        """Until now the total was stored unmultiplied and today's rule applied to all of it: fix it once, at today's rule."""
        if not self.wallet.conn.execute("SELECT 1 FROM sqlite_master WHERE name='coin_grants'").fetchone():
            with self.wallet.atomic():
                self.wallet.conn.execute("UPDATE coin_state SET sc_required = sc_required * ?", (self.playthrough_x(),))
                for ddl in GRANTS:
                    self.wallet.conn.execute(ddl)

    # ---- accounts / balances ------------------------------------------------------------
    def open_accounts(self, player_id: str) -> None:
        w = self.wallet
        w.ensure_account(acct(player_id, "GC"), player_id, "gc", "GC")
        w.ensure_account(acct(player_id, "SC"), player_id, "sc", "SC")
        w.ensure_account(acct(player_id, "SC", "locked"), player_id, "sc_locked", "SC")
        w.ensure_account(acct(player_id, "SC", "pending"), player_id, "sc_pending", "SC")
        for name, cur in (("gc_issuance", "GC"), ("sc_issuance", "SC"), ("game_revenue", "GC"), ("game_revenue", "SC"),
                          ("sc_redeemed", "SC"), ("sales", "USD"), ("prize_payouts", "USD"), ("psp_clearing", "USD")):
            w.ensure_account(f"house:{name}:{cur}", "house", name, cur)
        w.conn.execute("INSERT OR IGNORE INTO coin_state (player_id) VALUES (?)", (player_id,))

    def has_accounts(self, player_id: str) -> bool:
        return bool(self.wallet.conn.execute("SELECT 1 FROM accounts WHERE account_id=?", (acct(player_id, "GC"),)).fetchone())

    def balances(self, player_id: str) -> dict:
        b = self.wallet.balance
        sc, locked = b(acct(player_id, "SC")), b(acct(player_id, "SC", "locked"))
        return {"gc": b(acct(player_id, "GC")), "sc": sc + locked, "sc_redeemable": sc, "sc_locked": locked,
                "sc_pending": b(acct(player_id, "SC", "pending"))}

    def balance(self, player_id: str, coin: str) -> int:
        if coin == "cash":
            return self.wallet.player_balance(player_id)
        bal = self.balances(player_id)
        return bal["gc"] if coin == "GC" else bal["sc"]

    def state(self, player_id: str) -> dict:
        r = self.wallet.conn.execute("SELECT * FROM coin_state WHERE player_id=?", (player_id,)).fetchone()
        return dict(r) if r else {"player_id": player_id, "sc_required": 0, "sc_wagered": 0, "gc_wagered": 0, "rounds": 0}

    def add_required(self, player_id: str, amount: int) -> None:
        self.wallet.conn.execute("INSERT OR IGNORE INTO coin_state (player_id) VALUES (?)", (player_id,))
        self.wallet.conn.execute("UPDATE coin_state SET sc_required = sc_required + ? WHERE player_id=?", (amount, player_id))

    def _times(self, player_id: str, grant_ref: str | None) -> int:
        """How often coins must be played: as asked for when `grant_ref` (a purchase) gave them, else by today's rule."""
        g = self.wallet.conn.execute("SELECT x FROM coin_grants WHERE player_id=? AND ref_id=? LIMIT 1", (player_id, grant_ref)).fetchone() if grant_ref else None
        return g["x"] if g else self.playthrough_x()

    # ---- issuing coins (purchases, bonuses, staff credits) ----------------------------------
    def issue(self, player_id: str, coin: str, amount: int, *, key: str, txn_type: str, locked: bool = False,
              counts_toward_playthrough: bool = True, ref_id: str | None = None, jurisdiction: str | None = None,
              grant_ref: str | None = None) -> dict:
        if coin not in COINS or amount <= 0:
            raise ComplianceError("invalid_amount")
        with self.wallet.atomic():
            target = acct(player_id, coin, "locked" if (locked and coin == "SC") else "")
            txn = self.wallet.post(
                idempotency_key=key, txn_type=txn_type, currency=coin, ref_id=ref_id, player_id=player_id,
                jurisdiction=jurisdiction,
                legs=[(f"house:{coin.lower()}_issuance:{coin}", -amount), (target, amount)])
            if coin == "SC" and not locked and counts_toward_playthrough and not txn.get("replayed"):
                x = self._times(player_id, grant_ref)
                self.wallet.conn.execute("INSERT INTO coin_grants (grant_key, player_id, ref_id, amount, x) VALUES (?,?,?,?,?)", (key, player_id, ref_id, amount, x))
                self.add_required(player_id, amount * x)
        return txn

    def take(self, player_id: str, coin: str, amount: int, *, key: str, txn_type: str, ref_id: str | None = None,
             jurisdiction: str | None = None, locked_too: bool = False, grant_ref: str | None = None) -> dict:
        """The opposite of issue(): coins leave the player and go back to where they came from (refunds, disputes, wrong staff credits).
        Refused if the player does not have them. Redeemable coins taken away no longer need to be played through:
        as often as was asked for them when they were given, if `grant_ref` (the purchase) is known, else by today's rule."""
        if coin not in COINS or isinstance(amount, bool) or amount <= 0:
            raise ComplianceError("invalid_amount")
        w = self.wallet
        with w.atomic():
            free, locked = acct(player_id, coin), acct(player_id, coin, "locked")
            from_free = amount
            if coin == "SC" and locked_too:
                from_free = min(amount, max(0, w.balance(free)))
            legs = [(f"house:{coin.lower()}_issuance:{coin}", amount)]
            legs += [(free, -from_free)] if from_free else []
            legs += [(locked, from_free - amount)] if amount - from_free else []
            done = w.conn.execute("SELECT 1 FROM transactions WHERE idempotency_key=?", (key,)).fetchone()
            if done:                                  # a retry: how it was split the first time counts, not today's balance
                prior = w._load(w.conn.execute("SELECT txn_id FROM transactions WHERE idempotency_key=?", (key,)).fetchone()[0], replayed=True)
                if (prior["txn_type"], prior["currency"], prior["player_id"]) != (txn_type, coin, player_id) or legs[0] not in [
                        (x["account_id"], x["amount"]) for x in prior["postings"]]:
                    from .wallet import IdempotencyConflict
                    raise IdempotencyConflict(f"idempotency key {key!r} was already used for a different request")
                return prior
            txn = w.post(idempotency_key=key, txn_type=txn_type, currency=coin, ref_id=ref_id, player_id=player_id, jurisdiction=jurisdiction,
                         legs=legs, no_overdraft=(free, locked) if coin == "SC" else (free,))
            if coin == "SC" and from_free:
                w.conn.execute("UPDATE coin_state SET sc_required = MAX(0, sc_required - ?) WHERE player_id=?",
                               (from_free * self._times(player_id, grant_ref), player_id))
        return txn

    # ---- game stakes and payouts ----------------------------------------------------------------
    def debit(self, p: dict, coin: str, round_id: str, amount: int, key: str, jurisdiction: str) -> None:
        pid = p["player_id"]
        house = f"house:game_revenue:{coin}"
        if coin == "GC":
            gc = acct(pid, "GC")
            self.wallet.post(idempotency_key=key, txn_type="bet", currency="GC", ref_id=round_id, player_id=pid,
                             jurisdiction=jurisdiction, legs=[(gc, -amount), (house, amount)], no_overdraft=(gc,))
            self.wallet.conn.execute("UPDATE coin_state SET gc_wagered = gc_wagered + ? WHERE player_id=?", (amount, pid))
            return
        sc, locked = acct(pid, "SC"), acct(pid, "SC", "locked")
        use_locked = min(self.wallet.balance(locked), amount)
        use_free = amount - use_locked
        if use_free > self.wallet.balance(sc):
            from .wallet import InsufficientFunds
            raise InsufficientFunds(sc)
        legs = [(house, amount)]
        if use_locked:
            legs.append((locked, -use_locked))
        if use_free:
            legs.append((sc, -use_free))
        self.wallet.post(idempotency_key=key, txn_type="bet", currency="SC", ref_id=round_id, player_id=pid,
                         jurisdiction=jurisdiction, legs=legs, no_overdraft=(sc, locked))
        self.wallet.conn.execute(
            "INSERT INTO round_stakes (round_id, locked, free) VALUES (?,?,?) "
            "ON CONFLICT(round_id) DO UPDATE SET locked = locked + excluded.locked, free = free + excluded.free",
            (round_id, use_locked, use_free))
        self.wallet.conn.execute("UPDATE coin_state SET sc_wagered = sc_wagered + ? WHERE player_id=?", (amount, pid))

    def credit(self, p: dict, coin: str, round_id: str, payout: int, key: str, jurisdiction: str) -> None:
        if payout <= 0:
            return
        pid = p["player_id"]
        house = f"house:game_revenue:{coin}"
        if coin == "GC":
            self.wallet.post(idempotency_key=key, txn_type="win", currency="GC", ref_id=round_id, player_id=pid,
                             jurisdiction=jurisdiction, legs=[(house, -payout), (acct(pid, "GC"), payout)])
            return
        row = self.wallet.conn.execute("SELECT locked, free FROM round_stakes WHERE round_id=?", (round_id,)).fetchone()
        locked_stake, free_stake = (row["locked"], row["free"]) if row else (0, payout)
        total = locked_stake + free_stake
        locked_share = payout * locked_stake // total if total else 0
        back_to_locked = min(locked_share, locked_stake)
        legs = [(house, -payout)]
        if back_to_locked:
            legs.append((acct(pid, "SC", "locked"), back_to_locked))
        if payout - back_to_locked:
            legs.append((acct(pid, "SC"), payout - back_to_locked))
        self.wallet.post(idempotency_key=key, txn_type="win", currency="SC", ref_id=round_id, player_id=pid,
                         jurisdiction=jurisdiction, legs=legs)

    def count_round(self, player_id: str) -> None:
        self.wallet.conn.execute("UPDATE coin_state SET rounds = rounds + 1 WHERE player_id=?", (player_id,))
