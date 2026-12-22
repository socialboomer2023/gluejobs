"""EV3-015 (batch part), EV3-028, EV3-029, EV3-011 (chargeback row): own data, real Spark jobs."""
import shutil, sqlite3, pytest, csv
from h import *
CFG = str(Path(__file__).resolve().parent.parent/"config"/"jurisdictions.json")
@pytest.fixture(scope="module")
def sp():
    from etl.common import get_spark; s = get_spark("v"); s.sparkContext.setLogLevel("ERROR"); yield s; s.stop()
def run(sp, P):
    from etl.run_pipeline import run_all
    P.psp.export_settlement_files(P.lake); return run_all(sp, str(P.lake), CFG, verbose=False)
def rd(sp, P, t): return [r.asDict() for r in sp.read.parquet(str(P.lake/"gold"/t)).collect()]
def base(d):
    P = plat(d); pid = cash(P); P.payments.deposit(pid, 100_00, "tok_visa", "AA", "d"); P.games.play_game(pid, "coin-flip", 100, {}, "AA"); P.games.play_game(pid, "coin-flip", 100, {}, "AA"); return P, pid

def test_val_028a_one_unresolved_deposit_blocks_and_leaves_a_stale_report(sp, tmp_path):
    P, pid = base(tmp_path); run(sp, P); old = rd(sp, P, "regulatory_daily"); assert len(old) == 1
    P.clock.advance(days=1); P.payments._complete_deposit = lambda *a: (_ for _ in ()).throw(RuntimeError("crash"))
    with pytest.raises(RuntimeError): P.payments.deposit(pid, 50_00, "tok_visa", "AA", "d2")
    P.games.play_game(pid, "coin-flip", 100, {}, "AA")
    with pytest.raises(RuntimeError) as e: run(sp, P)
    print(str(e.value)[:200]); now = rd(sp, P, "regulatory_daily"); print("report rows still on disk:", [str(r["report_date"]) for r in now]); assert "missing_in_ledger" in str(e.value) and len(now) == 1       # yesterday's file, no marker

def test_val_028b_a_later_day_without_rounds_is_fine(sp, tmp_path):
    """The Evaluator's title says 'a day with no rounds' stops the pipeline."""
    P, pid = base(tmp_path); P.clock.advance(days=1); P.payments.deposit(pid, 10_00, "tok_visa", "AA", "d2"); run(sp, P); r = rd(sp, P, "regulatory_daily"); print([(str(x["report_date"]), x["rounds"], x["deposits"]) for x in r]); assert len(r) == 2

def test_val_028c_no_rounds_ever_fails(sp, tmp_path):
    P = plat(tmp_path); pid = cash(P); P.payments.deposit(pid, 100_00, "tok_visa", "AA", "d")
    with pytest.raises(Exception) as e: run(sp, P)
    print(type(e.value).__name__, str(e.value)[:120]); assert "UNABLE_TO_INFER_SCHEMA" in str(e.value) or "infer schema" in str(e.value).lower()

def test_val_028d_chargeback_row(sp, tmp_path):
    P, pid = base(tmp_path); P.psp.export_settlement_files(P.lake); f = next((P.lake/"landing"/"psp_settlement").rglob("*.csv")); ref = P.conn.execute("SELECT payment_id FROM payments").fetchone()[0]
    with f.open("a", newline="") as fh: csv.writer(fh).writerow(["psp_cb1", ref, "chargeback", -100_00, "USD", P.clock.now().isoformat()])
    P.psp.export_settlement_files = lambda lake: None
    with pytest.raises(RuntimeError) as e: run(sp, P)
    print(str(e.value)[:220]); assert P.wallet.player_balance(pid) > 0

def test_val_029_restore_drops_events(sp, tmp_path):
    P, pid = base(tmp_path/"a"); (tmp_path/"b").mkdir(); d = sqlite3.connect(tmp_path/"b"/"casino.db"); P.conn.backup(d); d.close(); shutil.copy(tmp_path/"a"/"ledger.key", tmp_path/"b"/"ledger.key")
    [P.games.play_game(pid, "coin-flip", 100, {}, "AA") for _ in range(5)]; shutil.copytree(tmp_path/"a"/"lake", tmp_path/"b"/"lake"); Q = plat(tmp_path/"b"); [Q.games.play_game(pid, "coin-flip", 200, {}, "AA") for _ in range(8)]
    try: run(sp, Q); err = "none"
    except Exception as e: err = str(e)[:160]
    ids = {r["round_id"] for r in sp.read.parquet(str(Q.lake/"silver"/"game_rounds")).select("round_id").collect()}; db = {r[0] for r in Q.conn.execute("SELECT round_id FROM game_rounds")}
    print("rounds in database", len(db), "of which in silver", len(ids & db), "| silver rounds that no longer exist", len(ids - db), "| pipeline:", err); assert len(ids & db) < len(db)

def test_val_015_batch_flags(sp, tmp_path):
    P = plat(tmp_path); a = sw(P); [P.sweeps.purchase(a, "p9999", "tok_visa", "US", f"b{i}") for i in range(50)]; P.games.play_game(a, "coin-flip", 100, {}, "US", coin="SC"); run(sp, P); r = rd(sp, P, "aml_features")[0]
    print({k_: r[k_] for k_ in r if k_.startswith("flag")}, "aml_cases rows", P.conn.execute("SELECT COUNT(*) FROM aml_cases").fetchone()[0]); assert r["flag_rapid_deposits"] and not r["flag_structuring"] and P.conn.execute("SELECT COUNT(*) FROM aml_cases").fetchone()[0] == 0
