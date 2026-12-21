import sys, tempfile, threading, sqlite3, multiprocessing as mp, time
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock

def mk(d):
    return Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=False))

def setup(d,n):
    P=mk(d); ids=[]
    for i in range(n):
        p=P.register(f"P{i}","1990-01-01","AA","JUR-A")
        pid=p["player_id"]
        P.payments.deposit(pid,50000,"tok_visa","AA",f"d{i}")
        # low wagering -> held
        w=P.payments.request_withdrawal(pid,10000,"AA",f"w{i}")
        assert w["status"]=="held",w
        ids.append(w["payment_id"])
    return ids

def worker(args):
    d,pid,approve,bar=args
    P=mk(Path(d))
    bar.wait()
    for _ in range(50):
        try:
            P.payments.review_withdrawal(pid,approve,aml_override=True); return "ok"
        except Exception as e:
            if "locked" in str(e): time.sleep(0.01); continue
            return type(e).__name__+":"+str(e)[:40]
    return "gaveup"

if __name__=="__main__":
    d=Path(tempfile.mkdtemp()); N=20
    ids=setup(d,N)
    both=0
    ctx=mp.get_context("spawn")
    ctx=mp.get_context("fork")
    for pid in ids:
        bar=ctx.Barrier(2); q=ctx.Queue()
        ps=[ctx.Process(target=lambda ap=ap,bar=bar,q=q,pid=pid: q.put(worker((str(d),pid,ap,bar)))) for ap in (True,False)]
        [p.start() for p in ps]; [p.join() for p in ps]
        r=[q.get(),q.get()]
        if r==["ok","ok"]: both+=1
    P=mk(d)
    neg=P.conn.execute("select count(*) from account_balances where account_id like '%pending_withdrawal' and balance<0").fetchone()[0]
    paid=P.conn.execute("select count(*) from psp_ledger where direction='withdrawal'").fetchone()[0]
    stat=P.conn.execute("select status,count(*) from payments where direction='withdrawal' group by 1").fetchall()
    print("both ok:",both,"negative pending:",neg,"psp payouts:",paid,[tuple(x) for x in stat],"trial",P.wallet.trial_balance())
