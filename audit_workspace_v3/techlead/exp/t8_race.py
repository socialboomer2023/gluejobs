from lib import *
import multiprocessing as mp
def worker(D,ids,kind,bar,q):
    P=plat(Path(D)); P.conn.execute("PRAGMA busy_timeout=20000"); ok=0
    for i in ids:
        bar.wait()
        r=T(P.payments.review_withdrawal,i,True,True) if kind=="cash" else T(P.sweeps.review_redemption,"s"+str(os.getpid()),i,True)
        ok+=isinstance(r,dict)
    q.put(ok)
def run(kind,N=60,W=4):
    D=d(); P=plat(D); pid=cash(P) if kind=="cash" else sw(P)
    if kind=="cash":
        P.payments.deposit(pid,20000,"tok_visa","AA","d"); ids=[P.payments.request_withdrawal(pid,100,"AA",f"w{i}")["payment_id"] for i in range(N)]
    else:
        P.admin_credit(pid,20000,"funds",coin="SC"); [spin_all(P,pid,270) for _ in range(3)]; ids=[P.sweeps.redeem(pid,100,"US",f"w{i}")["redemption_id"] for i in range(N)]
    P.conn.close(); bar=mp.Barrier(W); q=mp.Queue(); ps=[mp.Process(target=worker,args=(str(D),ids,kind,bar,q)) for _ in range(W)]
    [p.start() for p in ps]; oks=[q.get() for _ in ps]; [p.join() for p in ps]; P=plat(D)
    print(kind,"approvals that returned success",sum(oks),"of",N,"PSP payouts",P.conn.execute("select count(*),count(distinct merchant_ref) from psp_ledger where direction='withdrawal'").fetchone()[:],"chains",P.wallet.verify_chain(),"trial",P.wallet.trial_balance())
if __name__=="__main__":
    run("cash"); run("sc")
