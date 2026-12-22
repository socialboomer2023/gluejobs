"""FM-016: PSP reconciliation must catch duplicate PSP movements and treat serious breaks as critical failures."""
import uuid

import pytest

from casino.platform import Config, Platform
from etl.common import DQ
from etl.run_pipeline import run_all


def _world(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("R", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", str(uuid.uuid4()))
    for i in range(100):                                    # wager the deposit once (ratio 1.0) in minimum-size bets
        P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "AA", client_seed=f"s{i}")
    w = P.payments.request_withdrawal(pid, min(P.wallet.player_balance(pid), 1_000), "AA", str(uuid.uuid4()))
    assert w["status"] == "paid"
    return P, w


def _run(spark, P):
    P.psp.export_settlement_files(P.lake)
    DQ.reset()
    try:
        run_all(spark, str(P.lake), "config/jurisdictions.json", verbose=False)
        err = None
    except RuntimeError as e:
        err = str(e)
    return err, spark.read.parquet(str(P.lake / "gold" / "recon_psp_breaks")).collect()


def test_clean_ledger_has_no_breaks(spark, tmp_path):
    P, _ = _world(tmp_path)
    err, breaks = _run(spark, P)
    assert err is None and breaks == []


def test_duplicate_psp_payout_is_a_critical_break(spark, tmp_path):
    P, w = _world(tmp_path)
    P.psp._record(w["payment_id"], "withdrawal", w["amount"], "USD")        # PSP paid the same payout twice
    err, breaks = _run(spark, P)
    assert [(b.payment_id, b.break_type) for b in breaks] == [(w["payment_id"], "duplicate_at_psp")]
    assert err and "recon.psp_money_breaks" in err


def test_psp_record_we_do_not_know_is_critical(spark, tmp_path):
    P, _ = _world(tmp_path)
    P.psp._record(str(uuid.uuid4()), "withdrawal", 5_000, "USD")
    err, breaks = _run(spark, P)
    assert [b.break_type for b in breaks] == ["missing_in_ledger"] and err


def test_missing_at_psp_stays_a_warning(spark, tmp_path):
    P, w = _world(tmp_path)
    P.psp.inject_missing_from_settlement(w["payment_id"])
    err, breaks = _run(spark, P)
    assert [b.break_type for b in breaks] == ["missing_at_psp"] and err is None      # may just be settlement lag


# ---------------------------------------------------------------- FM-021 / FM-030: sweepstakes in the gold tables
def test_sweeps_liability_and_aml_wagering_use_the_right_units(spark, tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Sw", "1990-01-01", "US", "US-SWEEPS", "TX")["player_id"]
    P.sweeps.purchase(pid, "p499", "tok_visa", "US", "b1")
    for i in range(5):
        P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", client_seed=f"s{i}", coin="SC")
    DQ.reset()
    P.psp.export_settlement_files(P.lake)
    run_all(spark, str(P.lake), "config/jurisdictions.json", verbose=False)
    bal = {r["currency"]: r for r in spark.read.parquet(str(P.lake / "gold" / "player_balances")).filter(f"player_id='{pid}'").collect()}
    b = P.coins.balances(pid)
    assert bal["GC"]["gc_balance"] == b["gc"]
    sc_rows = bal["SC"]
    assert sc_rows["sc_redeemable_balance"] == b["sc_redeemable"] and sc_rows["sc_locked_balance"] == b["sc_locked"]
    assert sc_rows["customer_liability"] == b["sc_redeemable"] + b["sc_pending"]            # GC and locked SC are not liabilities
    aml = spark.read.parquet(str(P.lake / "gold" / "aml_features")).filter(f"player_id='{pid}'").first()
    assert aml["wagered"] == 0                                                             # SC stakes no longer inflate the cash ratio
