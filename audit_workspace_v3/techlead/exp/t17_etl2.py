from lib import *
from etl.common import get_spark
from etl.run_pipeline import run_all
spark=get_spark("tl2"); spark.sparkContext.setLogLevel("OFF"); cfg=str(SB/"config/jurisdictions.json"); rd=lambda P,t:spark.read.parquet(str(P.lake/"gold"/t))
def go(P): P.psp.export_settlement_files(P.lake); r=T(run_all,spark,str(P.lake),cfg,False); return "ok" if isinstance(r,list) else r[:150]
P=plat(); p=sw(P)
for g,pr in (("coin-flip",{}),("lucky-wheel",{}),("dice-over-under",{"target":50})): P.games.play_game(p,g,100,pr,"US",coin="SC" if g=="coin-flip" else "SC") if P.coins.balances(p)["sc"]>=100 else None
P.sweeps.purchase(p,"p9999","t","US","1"); [P.games.play_game(p,g,1000,{},"US",coin="SC") for g in("coin-flip","lucky-wheel","fruit-slots")]; spin_all(P,p,60); spin_all(P,p,60)
P.games.play_game(p,"coin-flip",50000,{},"US",coin="GC"); P.sweeps.set_setting("playthrough_x",0); r=P.sweeps.redeem(p,1000,"US","1"); P.sweeps.review_redemption("s",r["redemption_id"],True)
x=cash(P); P.payments.deposit(x,1000,"tok_visa","AA","1"); P.payments._wagered=lambda q:0; w=P.payments.request_withdrawal(x,500,"AA","w"); P.clock.advance(days=3); P.payments.review_withdrawal(w["payment_id"],True,aml_override=True); P.games.play_game(x,"coin-flip",100,{},"AA")
print("pipeline",go(P))
q=[r.asDict() for r in rd(P,"regulatory_daily").collect()]; print("F61 US active players reported",[z["active_players"] for z in q if z["jurisdiction"]=="US-SWEEPS"],"(1 real player)"); print("F53 cash withdrawal paid shown on",[str(z["report_date"]) for z in q if z["jurisdiction"]=="JUR-A" and z["withdrawals_paid"]],"actually paid 2026-01-04")
print("F15/TS3-011",[(z["flag_low_wagering"],z["wagered"]) for z in rd(P,"aml_features").collect() if z["player_id"]==p]); print("F67 stakes mix",[z["stakes"] for z in rd(P,"rg_features").collect() if z["player_id"]==p])
P.psp._record("unknown-ref","deposit",500,"USD"); print("F28 unknown PSP row:",go(P))
