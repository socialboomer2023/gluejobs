from lib import *
from etl.common import get_spark
from etl.run_pipeline import run_all
spark=get_spark("tl2"); spark.sparkContext.setLogLevel("OFF"); cfg=str(SB/"config/jurisdictions.json"); rd=lambda P,t:spark.read.parquet(str(P.lake/"gold"/t))
def go(P): P.psp.export_settlement_files(P.lake); r=T(run_all,spark,str(P.lake),cfg,False); return "ok" if isinstance(r,list) else r[:150]
P=plat(); p=sw(P); P.sweeps.purchase(p,"p999","t","US","1"); P.games.play_game(p,"coin-flip",100,{},"US",coin="SC"); P.psp._record("unknown-ref","deposit",500,"USD"); print("F28 unknown PSP row:",go(P)); print("regulator report written:",(P.lake/"gold/regulatory_daily").exists())
