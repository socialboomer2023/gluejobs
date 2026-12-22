"""Unit tests: ledger invariants."""
import pytest

from casino.wallet import InsufficientFunds, LedgerError


def _player(platform, jur="JUR-A"):
    return platform.register("Ann Example", "1990-01-01", "AA" if jur == "JUR-A" else "BB", jur)["player_id"]


def test_deposit_is_double_entry_and_balance_is_derived(platform):
    pid = _player(platform)
    platform.payments.deposit(pid, 10_000, "tok_visa", "AA", "k1")
    assert platform.wallet.player_balance(pid) == 10_000
    assert platform.wallet.balance("house:psp_clearing:USD") == -10_000
    assert platform.wallet.trial_balance() == 0


def test_idempotent_replay_does_not_double_credit(platform):
    pid = _player(platform)
    a = platform.payments.deposit(pid, 5_000, "tok_visa", "AA", "same-key")
    b = platform.payments.deposit(pid, 5_000, "tok_visa", "AA", "same-key")
    assert a["payment_id"] == b["payment_id"]
    assert platform.wallet.player_balance(pid) == 5_000


def test_unbalanced_transaction_is_rejected(platform):
    with pytest.raises(LedgerError):
        platform.wallet.post(idempotency_key="x", txn_type="bad", currency="EUR",
                             legs=[("house:game_revenue:EUR", 100)])


def test_bet_cannot_overdraw(platform):
    pid = _player(platform)
    platform.payments.deposit(pid, 1_000, "tok_visa", "AA", "k")
    with pytest.raises(InsufficientFunds):
        platform.games.play(pid, 2_000, 50, "AA")
    assert platform.wallet.player_balance(pid) == 1_000


def test_tampering_breaks_the_hash_chain(platform):
    pid = _player(platform)
    platform.payments.deposit(pid, 1_000, "tok_visa", "AA", "k")
    assert platform.wallet.verify_chain() == []
    platform.conn.execute("DROP TRIGGER postings_no_update")     # an attacker with DDL rights; the hash chain must still catch it
    platform.conn.execute("UPDATE postings SET amount = 999999 WHERE account_id = ?", (f"player:{pid}:cash",))
    assert f"player:{pid}:cash" in platform.wallet.verify_chain()


def test_running_balance_matches_postings(platform):
    """The O(1) running balance must always equal the sum of the postings it caches."""
    pid = _player(platform)
    platform.payments.deposit(pid, 100_000, "tok_visa", "AA", "k")
    for _ in range(25):
        platform.games.play_game(pid, "reef-blaster", 100, {"target": "clownfish"}, "AA")
    poor = _player(platform)
    platform.payments.deposit(poor, 1_000, "tok_visa", "AA", "k-poor")
    with pytest.raises(InsufficientFunds):                      # a rejected bet must not move any balance
        platform.games.play(poor, 2_000, 50, "AA")
    w = platform.wallet
    accounts = [r[0] for r in w.conn.execute("SELECT account_id FROM accounts").fetchall()]
    assert accounts
    for acct in accounts:
        assert w.balance(acct) == w.recompute_balance(acct), acct
    assert w.trial_balance() == 0


def test_balance_is_seeded_from_postings_on_an_existing_database(platform):
    """A database created before the running-balance table existed keeps its balances."""
    pid = _player(platform)
    platform.payments.deposit(pid, 7_000, "tok_visa", "AA", "k")
    platform.wallet.conn.execute("DELETE FROM account_balances")   # simulate the old schema's missing data
    assert platform.wallet.player_balance(pid) == 7_000
    platform.games.play_game(pid, "reef-blaster", 100, {"target": "clownfish"}, "AA")
    acct = f"player:{pid}:cash"
    assert platform.wallet.balance(acct) == platform.wallet.recompute_balance(acct)
