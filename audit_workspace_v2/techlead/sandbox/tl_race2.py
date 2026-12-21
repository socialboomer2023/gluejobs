import sys, tempfile, multiprocessing as mp
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
cfg=lambda: Config(env="dev",sweeps_only=True,two_person=False)
d=Path(tempfile.mkdtemp()); P=Platform(d,clock=RealClock(),config=cfg())
N=20; rids=[]
for i in range(N):
    p=P.register(f"S{i} T","1990-01-01","US","US-SWEEPS","TX"); pid=p["player_id"]
    P.coins.issue(pid,"SC",1000,key=f"c{i}",txn_type="staff_credit")
    P.games.play_game(pid,"dice-over-under",1000,{"target":98},"US","s",coin="SC")
    b=P.coins.balances(pid)["sc_redeemable"]
    r=P.sweeps.redeem(pid,min(b,500),"US",f"r{i}"); assert r["status"]=="pending_review",r; rids.append(r["redemption_id"])
del P
def w(rid,bar,out):
    Q=Platform(d,clock=RealClock(),config=cfg()); bar.wait()
    try: out.put(Q.sweeps.review_redemption("fin",rid,True)["status"])
    except Exception as e: out.put("ERR:"+type(e).__name__)
both=0
for rid in rids:
    bar=mp.Barrier(2); out=mp.Queue(); ps=[mp.Process(target=w,args=(rid,bar,out)) for _ in range(2)]
    [p.start() for p in ps]; [p.join() for p in ps]; r=[out.get() for _ in ps]; both+= r.count("paid")==2
Q=Platform(d,clock=RealClock(),config=cfg())
print("redemptions approved twice concurrently:",both,"of",N)
print("PSP payouts",Q.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0],"for",N,"redemptions; ledger redeem-pay txns:",Q.conn.execute("SELECT COUNT(*) FROM transactions WHERE txn_type='redemption_paid'").fetchone()[0],"; trial",Q.wallet.trial_balance(),"; chain broken",len(Q.wallet.verify_chain()))
