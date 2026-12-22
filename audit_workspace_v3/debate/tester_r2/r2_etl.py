"""TS3-014 (batch), EV3-053, TS3-022 tax claim: real Spark jobs."""
import tempfile, sys
from h import *
from etl.common import get_spark; from etl.run_pipeline import run_all
sp = get_spark("r2"); sp.sparkContext.setLogLevel("ERROR"); CFG = "/home/user/gluejobs/audit_workspace_v3/tester/sandbox/config/jurisdictions.json"
def go(P): P.psp.export_settlement_files(P.lake); run_all(sp, str(P.lake), CFG, verbose=False)
rd = lambda P, t: [r.asDict() for r in sp.read.parquet(str(P.lake/"gold"/t)).collect()]
P = plat(tempfile.mkdtemp()); a = cash(P); P.conn.execute("UPDATE players SET daily_deposit_limit=1000000"); oc = P.players.open_case; P.players.open_case = lambda *x: (_ for _ in ()).throw(RuntimeError())
try: P.payments.deposit(a, 300_000, "tok_visa", "AA", "d")
except RuntimeError: pass
P.players.open_case = oc
for _ in range(6): P.games.play_game(a, "roulette", 500_00, {"bets": [{"type": "red", "amount": 250_00}, {"type": "black", "amount": 250_00}]}, "AA")
go(P); f = rd(P, "aml_features")[0]; print("TS3-014 batch after the crash: flag_large_deposit", f["flag_large_deposit"], "aml_alert", f["aml_alert"], "| rows in aml_cases", P.conn.execute("SELECT COUNT(*) FROM aml_cases").fetchone()[0], "| withdrawal now:", P.payments.request_withdrawal(a, 1000_00, "AA", "w0")["status"])
b1 = [(str(r["report_date"]), r["deposits"], r["withdrawals_paid"], r["stakes"]) for r in rd(P, "regulatory_daily")]; row = list(P.conn.execute("SELECT * FROM transactions WHERE txn_type='deposit'").fetchone()); row[5], row[7] = "JUR-B", "2019-01-01T00:00:00+00:00"; P.conn.execute("INSERT OR REPLACE INTO transactions VALUES (?,?,?,?,?,?,?,?)", row)
go(P); print("TS3-022: report before the edit", b1, "after", [(str(r["report_date"]), r["jurisdiction"], r["deposits"], r["withdrawals_paid"]) for r in rd(P, "regulatory_daily")])
P = plat(tempfile.mkdtemp()); a = cash(P); P.payments.deposit(a, 100_00, "tok_visa", "AA", "d"); P.games.play_game(a, "coin-flip", 100, {}, "AA"); w = P.payments.request_withdrawal(a, 50_00, "AA", "w"); go(P); x = [(str(r["report_date"]), r["withdrawals_paid"]) for r in rd(P, "regulatory_daily")]; P.clock.advance(days=3); P.payments.review_withdrawal(w["payment_id"], True, True); go(P); print("EV3-053: before", x, "after paying 3 days later", [(str(r["report_date"]), r["withdrawals_paid"]) for r in rd(P, "regulatory_daily")])
s = sw(P); P.coins.issue(s, "SC", 100_00, key="z", txn_type="amoe", counts_toward_playthrough=False, jurisdiction="US-SWEEPS"); rr = P.sweeps.redeem(s, 50_00, "US", "r"); P.clock.advance(days=2); P.sweeps.review_redemption("f", rr["redemption_id"], True); go(P); print("same for a coin redemption requested day 4, paid day 6:", [(str(r["report_date"]), r["jurisdiction"], r["withdrawals_paid"]) for r in rd(P, "regulatory_daily") if r["withdrawals_paid"]])
