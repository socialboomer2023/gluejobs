from common import *
import os
os.chdir(SB)
from etl.common import DQ, get_spark; from etl.run_pipeline import run_all
sp=get_spark("eval"); sp.sparkContext.setLogLevel("ERROR")
def run(P):
    P.psp.export_settlement_files(P.lake)
    try: run_all(sp,str(P.lake),"config/jurisdictions.json",verbose=False); return "pipeline ok"
    except Exception as e: return "PIPELINE FAILED: "+str(e)[:300]
rd=lambda P,t:[r.asDict() for r in sp.read.parquet(str(P.lake/"gold"/t)).collect()]
def earn(P,pid,n=60): 
    for i in range(n): P.games.play_game(pid,"roulette",200,{"bets":[{"type":"red","amount":100},{"type":"black","amount":100}]},"US",coin="SC")
H("E19a sweepstakes: AML low-wagering flag, structuring, RG heavy-loss with GC/SC mixed")
P=plat(); good=sw(P,"Good Player"); P.sweeps.purchase(good,"p1999","tok_visa","US","k"); earn(P,good,30)
r=P.sweeps.redeem(good,500,"US","r"); P.sweeps.review_redemption("f",r["redemption_id"],True)
heavy=sw(P,"Structurer"); [P.sweeps.purchase(heavy,"p9999","tok_visa","US",f"s{i}") for i in range(50)]
gc=sw(P,"GC only"); P.sweeps.purchase(gc,"p199","tok_visa","US","g"); [P.games.play_game(gc,"coin-flip",50_000,{"pick":"heads"},"US",coin="GC") for _ in range(20)]
print(run(P)); A={r["player_id"]:r for r in rd(P,"aml_features")}
for n,p in(("good (wagered 60 SC on 20 SC bought)",good),("50 x $99.99 in a day",heavy),("GC only",gc)): a=A[p]; print(n,{k:a[k] for k in("deposits_total","wagered","wager_to_deposit_ratio","flag_low_wagering","flag_structuring","flag_large_deposit","flag_rapid_deposits","aml_alert")})
for r in rd(P,"rg_features"):
    print("RG",{good:"good",heavy:"heavy",gc:"gc-only"}[r["player_id"]],{k:r[k] for k in("net_loss","deposited","m_heavy_loss","m_stake_escalation","rg_alert")})
print("AML alerts written back to the operational case table:",P.conn.execute("SELECT COUNT(*) FROM aml_cases").fetchone()[0])
H("E19b one stuck-but-charged deposit fails the whole pipeline and the regulatory report")
P=plat(); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","a"); real=P.psp.charge
def c(t,a,cu,ref): real(t,a,cu,ref); raise ConnectionError("t")
P.psp.charge=c; tryit(P.payments.deposit,pid,5_000,"tok_visa","AA","b"); P.psp.charge=real
print(run(P)); print("regulatory_daily exists:",(P.lake/"gold"/"regulatory_daily").exists(),"breaks:",[(b["break_type"],b["psp_amount"]) for b in rd(P,"recon_psp_breaks")])
H("E19c event ids re-used after a database restore: lake loses events")
import sqlite3
p=d(); P=plat(p); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","a"); b=sqlite3.connect(p/"bk.db"); P.conn.backup(b); b.close(); [P.games.play_game(pid,"coin-flip",100,{"pick":"heads"},"AA") for _ in range(10)]; P.conn.close()
[f.unlink() for f in p.glob("casino.db*")]; (p/"bk.db").rename(p/"casino.db"); P=plat(p); [P.games.play_game(pid,"coin-flip",200,{"pick":"tails"},"AA") for _ in range(10)]
print(run(P)); 
try: print("rounds in DB",P.conn.execute("SELECT COUNT(*) FROM game_rounds").fetchone()[0],"silver rounds",sp.read.parquet(str(P.lake/"silver"/"game_rounds")).count(),"stakes in silver",sp.read.parquet(str(P.lake/"silver"/"game_rounds")).agg({"stake":"sum"}).first()[0],"DB stakes",P.conn.execute("SELECT SUM(stake) FROM game_rounds").fetchone()[0])
except Exception as e: print(type(e).__name__)
H("E19d redemption fee and refund/chargeback handling"); P=plat(); pid=sw(P); P.sweeps.purchase(pid,"p9999","tok_visa","US","a"); pr=P.conn.execute("SELECT purchase_id FROM sweeps_purchases").fetchone()[0]
P.conn.execute("INSERT INTO psp_ledger VALUES ('psp_cb1',?,'chargeback',9999,'USD',?)",(pr,P.clock.now().isoformat())); print(run(P)); print([(b["break_type"],b["psp_direction"],b["psp_amount"]) for b in rd(P,"recon_psp_breaks")]); print("player coins after chargeback:",P.coins.balances(pid)["gc"])
