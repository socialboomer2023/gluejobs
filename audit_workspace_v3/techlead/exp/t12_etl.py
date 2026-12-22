from lib import *
from etl.common import get_spark, DQ
from etl.run_pipeline import run_all
spark=get_spark("tl"); spark.sparkContext.setLogLevel("OFF"); cfg=str(SB/"config/jurisdictions.json")
import casino.games as G
H("A. gaming tax per game per day, floored at zero")
P=plat(); pid=cash(P); P.payments.deposit(pid,50000,"tok_visa","AA","d"); q=cash(P,"Bob"); P.payments.deposit(q,50000,"tok_visa","AA","e")
rate=P.jurisdictions["JUR-A"]["gaming_tax_rate"]
orig=dict(G.GAMES)
win=lambda s,p,z:(s*2,{"win":True}); lose=lambda s,p,z:(0,{"win":False})
G.GAMES["coin-flip"]=("c",lose); G.GAMES["lucky-wheel"]=("w",win)
for _ in range(10): P.games.play_game(pid,"coin-flip",1000,{},"AA"); P.games.play_game(q,"lucky-wheel",1000,{},"AA")
G.GAMES.update(orig); P.psp.export_settlement_files(P.lake); r=T(run_all,spark,str(P.lake),cfg,False); print("pipeline","ok" if isinstance(r,list) else r)
for x in spark.read.parquet(str(P.lake/"gold/regulatory_daily")).filter("jurisdiction='JUR-A'").collect(): print({k_:x[k_] for k_ in("stakes","payouts","ggr","gaming_tax","active_players")},"rate",rate,"tax on reported ggr",int(x["ggr"]*rate))
H("B. pipeline on a lake with one line merged by a full disk")
L=TMP/"lake_bad"
if L.exists(): 
    r=T(run_all,spark,str(L),cfg,False); print(r if isinstance(r,str) else "ok")
P2=plat(); pid=sw(P2); P2.sweeps.purchase(pid,"p199","t","US","1"); P2.games.play_game(pid,"coin-flip",100,{},"US",coin="GC"); f=next((P2.lake/"landing/game.round").rglob("*.jsonl")); s=f.read_text(); f.write_text(s[:200]+s); P2.psp.export_settlement_files(P2.lake)
print("torn line then retry:",(lambda z: z if isinstance(z,str) else "ok")(T(run_all,spark,str(P2.lake),cfg,False)))
