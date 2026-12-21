import sys, tempfile, os, multiprocessing as mp, time, json
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
cfg=lambda: Config(env="dev",sweeps_only=False,two_person=False)
d=Path(tempfile.mkdtemp())
P=Platform(d,clock=RealClock(),config=cfg())
N=30
pids=[];wids=[]
for i in range(N):
    p=P.register(f"R{i} Test","1990-01-01","AA","JUR-A"); pid=p["player_id"]
    P.payments.deposit(pid,50000,"tok_visa","AA",f"d{i}")
    w=P.payments.request_withdrawal(pid,10000,"AA",f"w{i}")   # low wagering -> held
    assert w["status"]=="held",w
    pids.append(pid);wids.append(w["payment_id"])
del P
def worker(mode, wid, bar, out):
    Q=Platform(d,clock=RealClock(),config=cfg())
    bar.wait()
    try:
        r=Q.payments.review_withdrawal(wid, mode=="approve", aml_override=True); out.put((mode,r["status"]))
    except Exception as e: out.put((mode,"ERR:"+type(e).__name__+":"+str(e)[:40]))
res=[]
for i,(wid) in enumerate(wids):
    modes=("approve","reject") if i%2==0 else ("approve","approve")
    bar=mp.Barrier(2); out=mp.Queue()
    ps=[mp.Process(target=worker,args=(m,wid,bar,out)) for m in modes]
    [p.start() for p in ps]; [p.join() for p in ps]
    res.append((modes,[out.get() for _ in ps]))
Q=Platform(d,clock=RealClock(),config=cfg())
both_ok=sum(1 for m,r in res if all(not x[1].startswith("ERR") for x in r))
print("pairs where BOTH calls succeeded:",both_ok,"of",N)
psp=Q.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0]
paid=Q.conn.execute("SELECT COUNT(*) FROM payments WHERE direction='withdrawal' AND status='paid'").fetchone()[0]
print("PSP payouts:",psp,"payments marked paid:",paid)
neg=Q.conn.execute("SELECT COUNT(*) FROM account_balances WHERE account_id LIKE 'player:%:pending_withdrawal' AND balance<0").fetchone()[0]
print("negative pending_withdrawal accounts:",neg,"trial balance:",Q.wallet.trial_balance(),"chain broken:",len(Q.wallet.verify_chain()))
rej_paid=Q.conn.execute("SELECT COUNT(*) FROM payments p WHERE status='rejected' AND EXISTS (SELECT 1 FROM psp_ledger l WHERE l.merchant_ref=p.payment_id AND l.direction='withdrawal')").fetchone()[0]
print("rejected-but-paid-at-PSP:",rej_paid)
print([ (m,r) for m,r in res[:3]])
