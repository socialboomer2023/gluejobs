import sys, tempfile, uuid
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from etl.common import get_spark
from etl.run_pipeline import run_all
d=Path(tempfile.mkdtemp()); P=Platform(d,server_seed="s",config=Config(two_person=False))
pid=P.register("Sw","1990-01-01","US","US-SWEEPS","TX")["player_id"]
P.sweeps.purchase(pid,"p499","tok_visa","US",str(uuid.uuid4()))
P.games.play_game(pid,"coin-flip",5_00,{"pick":"heads"},"US",coin="SC")   # SC wagered once
for i in range(3): P.games.play_game(pid,"coin-flip",50_000,{"pick":"heads"},"US",coin="GC",client_seed=f"g{i}")
b=P.coins.balances(pid)["sc_redeemable"]; print("redeemable",b)
r=P.sweeps.redeem(pid,b,"US",str(uuid.uuid4())); P.sweeps.review_redemption("fin",r["redemption_id"],True)
P.psp.export_settlement_files(P.lake)
sp=get_spark("etl"); sp.sparkContext.setLogLevel("ERROR")
run_all(sp,str(P.lake),"config/jurisdictions.json",verbose=False)
sp.read.parquet(str(P.lake/"gold"/"aml_features")).filter(f"player_id='{pid}'").select("deposits_total","wagered","wager_to_deposit_ratio","withdrawals_paid","flag_low_wagering").show(truncate=False)
sp.read.parquet(str(P.lake/"gold"/"player_balances")).filter(f"player_id='{pid}'").show(truncate=False)
print("player_balances rows for sweeps player above (SC/GC liabilities):", P.coins.balances(pid))
