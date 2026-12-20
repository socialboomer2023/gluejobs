import sys, tempfile, uuid
sys.path.insert(0, '.')
from pathlib import Path
from casino.platform import Platform, Config
from etl.common import get_spark
from etl.run_pipeline import run_all
d = Path(tempfile.mkdtemp()); P = Platform(d, server_seed="s", config=Config(two_person=False))
pid = P.register("R", "1990-01-01", "AA", "JUR-A")["player_id"]
P.payments.deposit(pid, 10000, "tok_visa", "AA", str(uuid.uuid4()))
for i in range(12): P.games.play_game(pid, "coin-flip", 1000, {"pick": "heads"}, "AA", client_seed=f"s{i}")
bal = P.wallet.player_balance(pid)
w = P.payments.request_withdrawal(pid, min(bal, 1000), "AA", str(uuid.uuid4()))
print("withdrawal status", w["status"])
assert w["status"] == "paid"
# simulate duplicate PSP payout for same merchant_ref
P.psp._record(w["payment_id"], "withdrawal", w["amount"], "USD")
print("psp withdrawals rows:", P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0])
P.psp.export_settlement_files(P.lake)
spark = get_spark("ev006"); spark.sparkContext.setLogLevel("ERROR")
dq = run_all(spark, str(P.lake), "config/jurisdictions.json", verbose=False)
breaks = spark.read.parquet(str(P.lake / "gold" / "recon_psp_breaks")).count()
matches = spark.read.parquet(str(P.lake / "gold" / "recon_psp_matches")).count()
print("recon breaks:", breaks, "matches rows:", matches)
print([r for r in dq if r["table"].startswith("recon")])
