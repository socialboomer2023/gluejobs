"""Report items (FM3-029, 045, 050, 054, 010 batch part, 007 in the reconciliation)."""
import json
from pathlib import Path

import pytest

from casino.compliance import ComplianceError
from casino.platform import Config, Platform
from etl.common import read_table
from etl.run_pipeline import run_all

ROOT = Path(__file__).resolve().parent.parent
CONFIG = str(ROOT / "config" / "jurisdictions.json")


def make(path, **kw):
    return Platform(path, server_seed="report-seed", config=Config(two_person=False, signups_per_hour=10**6, **kw))


def rows(spark, P, table):
    return [r.asDict() for r in read_table(spark, str(P.lake), "gold", table).collect()]


def test_reports_with_breaks_losses_several_games_and_coins(spark, tmp_path):
    P = make(tmp_path)
    a = P.register("Cash One", "1980-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(a, 90_000, "tok_visa", "AA", "d")
    from casino import games as g
    won = {"coin-flip": 0, "lucky-wheel": 3000, "roulette": 0}
    keep = dict(g.GAMES)
    for gid, pay in won.items():                          # one winning day for the player in one game, losses in two others
        g.GAMES[gid] = (keep[gid][0], lambda s, p, seeds, pay=pay: (pay, {"win": pay > 0}))
    try:
        for gid in won:
            P.games.play_game(a, gid, 2000, {"bets": [{"type": "red", "amount": 2000}]} if gid == "roulette" else {}, "AA")
        s = P.register("Sweeps Two", "1980-01-01", "US", "US-SWEEPS", "TX")["player_id"]
        P.sweeps.purchase(s, "p9999", "tok_visa", "US", "b")
        P.players.set_deposit_limit(s, 10_000)
        with pytest.raises(ComplianceError):
            P.sweeps.purchase(s, "p9999", "tok_visa", "US", "b2")             # refused by the limit
        P.games.play_game(s, "coin-flip", 50_000, {}, "US", coin="GC")
        for i in range(4):
            P.games.play_game(s, "coin-flip", 1000, {}, "US", coin="SC", client_seed=f"x{i}")
    finally:
        g.GAMES.update(keep)
    b = P.sweeps.purchase(P.register("Refund Three", "1980-01-01", "US", "US-SWEEPS", "TX")["player_id"], "p999", "tok_visa", "US", "c")
    P.bo_refund("fin", b["purchase_id"], None, "asked")
    P.psp._record("unknown-to-us", "deposit", 777, "USD")
    P.psp.export_settlement_files(P.lake)
    dq = run_all(spark, str(P.lake), CONFIG, verbose=False, strict=False)
    assert [d["rule"] for d in dq if not d["passed"] and d["severity"] == "critical"] == ["no duplicate, unknown, or mismatched PSP movements"]
    assert [r["payment_id"] for r in rows(spark, P, "recon_psp_breaks")] == ["unknown-to-us"]          # the refund itself reconciles
    rep = {r["jurisdiction"]: r for r in rows(spark, P, "regulatory_daily")}
    assert rep["JUR-A"]["active_players"] == 1 and rep["JUR-A"]["rounds"] == 3
    assert rep["JUR-A"]["ggr"] == 3000 and rep["JUR-A"]["gaming_tax"] == 450                             # not 600: the losing game counts
    assert rep["JUR-A"]["reconciled"] is False
    assert rep["US-SWEEPS"]["refunds"] == 999 and rep["US-SWEEPS"]["active_players"] == 1
    rg = {r["player_id"]: r for r in rows(spark, P, "rg_features")}[s]
    assert rg["stakes"] == 4000 and rg["net_loss"] == 4000 and rg["m_stake_escalation"] is False and rg["limit_hits"] == 1
    with pytest.raises(RuntimeError):
        run_all(spark, str(P.lake), CONFIG, verbose=False)                                             # the scheduled job still fails loudly
    aml = {r["player_id"]: r for r in rows(spark, P, "aml_features")}
    assert aml[s]["wagered"] == 4000                                                                     # Sweeps Coins count


def test_lake_without_a_single_round_still_reports(spark, tmp_path):
    P = make(tmp_path)
    P.register("Quiet One", "1980-01-01", "US", "US-SWEEPS", "TX")
    P.psp.export_settlement_files(P.lake)
    run_all(spark, str(P.lake), CONFIG, verbose=False)
    r = rows(spark, P, "regulatory_daily")
    assert r[0]["new_registrations"] == 1 and r[0]["reconciled"] is True


def test_batch_alerts_become_cases_once(tmp_path):
    P = make(tmp_path)
    pid = P.register("Sweeps Two", "1980-01-01", "US", "US-SWEEPS", "TX")["player_id"]
    alert = {"player_id": pid, "flag_rapid_deposits": True, "flag_structuring": False, "flag_low_wagering": True, "flag_large_deposit": False}
    assert P.import_batch_alerts([alert]) == 2
    assert P.import_batch_alerts([alert]) == 0
    assert {c["rule"] for c in P.players.open_cases(pid)} == {"batch_rapid_deposits", "batch_low_wagering"}
    for c in P.players.open_cases(pid):
        P.players.resolve_case(c["case_id"], "adm", "cleared")
    assert P.import_batch_alerts([alert]) == 0                          # the same finding was already judged


def test_a_withdrawal_is_reported_on_the_day_it_was_paid(spark, tmp_path):
    """Asked for on one day, paid two days later: the report must follow the money (FM4-020)."""
    P = make(tmp_path, cash_review_from=1000)
    a = P.register("Cash One", "1980-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(a, 10_000, "tok_visa", "AA", "d")
    P.games.play_game(a, "coin-flip", 10_000, {}, "AA")
    P.bo_credit("ann", a, 5_000, "test money", "c")
    P.games.play_game(a, "coin-flip", 5_000, {}, "AA")
    P.bo_credit("ann", a, 5_000, "test money", "c2")
    w = P.payments.request_withdrawal(a, 2_000, "AA", "w")
    asked = P.clock.now().date()
    assert w["status"] not in ("paid", "rejected")
    P.clock.advance(days=2)
    assert P.bo_review_withdrawal("fin", w["payment_id"], True, aml_override=True)["status"] == "paid"
    P.psp.export_settlement_files(P.lake)
    run_all(spark, str(P.lake), CONFIG, verbose=False, strict=False)
    paid = {r["report_date"]: r["withdrawals_paid"] for r in rows(spark, P, "regulatory_daily") if r["jurisdiction"] == "JUR-A"}
    assert paid.get(asked, 0) == 0 and paid[P.clock.now().date()] == 2_000


@pytest.mark.parametrize("activity", ["nothing at all", "an account only", "one Gold Coin round"])
def test_the_pipeline_button_works_in_an_almost_empty_casino(spark, tmp_path, activity):
    """Seen on the first AWS server: the button answered with error 500 as long as one of the reports had no rows."""
    from conftest import staff_headers
    from fastapi.testclient import TestClient

    from casino.api import create_app
    P = make(tmp_path)
    if activity != "nothing at all":
        pid = P.register("Only Player", "1980-01-01", "US", "US-SWEEPS", "TX")["player_id"]
        if activity == "one Gold Coin round":
            P.sweeps.purchase(pid, "p199", "tok_visa", "US", "b") if P.coins.balances(pid)["gc"] < 100 else None
            P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", coin="GC")
    c = TestClient(create_app(P), raise_server_exceptions=False)
    r = c.post("/api/backoffice/run-pipeline", headers=staff_headers(P))
    assert r.status_code == 200, r.text[:300]
    out = r.json()
    assert out["problems"] == [] and out["rg_alerts"] == [] and out["shown_of"]["rg_features"] == 0
    assert (out["ggr_daily"] != []) == (activity == "one Gold Coin round")


def test_a_wrong_data_folder_is_an_error_and_not_an_empty_report(spark, tmp_path):
    with pytest.raises(FileNotFoundError, match="right data folder"):
        run_all(spark, str(tmp_path / "typo"), CONFIG, verbose=False)
    assert not (tmp_path / "typo").exists()
