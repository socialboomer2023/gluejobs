from common import *
import os; os.chdir(SB)
from etl.common import get_spark; from etl.run_pipeline import run_all
sp=get_spark("r1"); sp.sparkContext.setLogLevel("ERROR")
def run(P):
    P.psp.export_settlement_files(P.lake)
    try: run_all(sp,str(P.lake),"config/jurisdictions.json",verbose=False); return "pipeline ok"
    except Exception as e: return "FAILED: "+str(e)[:200]
rd=lambda P,t:[r.asDict() for r in sp.read.parquet(str(P.lake/"gold"/t)).collect()]
H("TS3-012 active players; TS3-031 RG mixing (one SC loser of 5.00, then 500 GC)")
P=plat(); pid=sw(P); P.sweeps.purchase(pid,"p999","tok_visa","US","a")
P.games.play_game(pid,"dice-over-under",500,{"target":50},"US",coin="SC"); 
for g,pr in(("coin-flip",{"pick":"heads"}),("lucky-wheel",{}),("baccarat",{"bet":"player"})): P.games.play_game(pid,g,100,pr,"US",coin="SC")
P.games.play_game(pid,"coin-flip",50_000,{"pick":"heads"},"US",coin="GC")
print(run(P)); print("registered players 1, regulator active_players:",[r["active_players"] for r in rd(P,"regulatory_daily")]); print("RG:",[(r["m_stake_escalation"],r["net_loss"]) for r in rd(P,"rg_features")])
H("TS3-014: case lost in a crash; does the batch job still see it?")
P=plat(); pid=cash(P); P.players.set_deposit_limit(pid,1_000_000); P.clock.advance(hours=25); real=P.players.open_case
def k(*a): raise KeyboardInterrupt
P.players.open_case=k
try: P.payments.deposit(pid,300_000,"tok_visa","AA","a")
except KeyboardInterrupt: pass
P.players.open_case=real; P.games.play_game(pid,"coin-flip",100,{"pick":"heads"},"AA"); print(run(P)); a=rd(P,"aml_features")[0]; print("operational cases",len(P.players.open_cases(pid)),"| batch flag_large_deposit",a["flag_large_deposit"],"aml_alert",a["aml_alert"])
H("NEW: payouts reported on the REQUEST date"); P=plat(); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","a"); P.games.play_game(pid,"coin-flip",100,{"pick":"heads"},"AA"); w=P.payments.request_withdrawal(pid,5_000,"AA","w"); f=lambda:[(str(r["report_date"]),r["deposits"],r["withdrawals_paid"]) for r in rd(P,"regulatory_daily")]
print(run(P),f()); P.clock.advance(days=3); P.payments.review_withdrawal(w["payment_id"],True,True); print("paid 3 days later:",run(P),f())
H("EV3-028: later day with no rounds"); P.clock.advance(days=1); P.payments.deposit(pid,1_000,"tok_visa","AA","b"); print(run(P))
