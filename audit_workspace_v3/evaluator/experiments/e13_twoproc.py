from common import *
import multiprocessing as mp
def w(path,pid,n,q,k):
    P=Platform(Path(path),clock=RealClock(),config=Config(two_person=False)); r={}
    for i in range(n):
        try: 
            if k and i%5==0: P.payments.deposit(pid,1_000,"tok_visa","AA",f"{k}-{i}")
            P.games.play_game(pid,"coin-flip",10_000,{"pick":"heads"},"AA"); c="ok"
        except Exception as e: c=type(e).__name__+":"+str(e)[:40]
        r[c]=r.get(c,0)+1
    q.put(r)
if __name__=="__main__":
    H("two OS processes betting on one account and one database (lock overridden): stakes near the whole balance")
    p=d(); P=plat(p); pid=cash(P); P.payments.deposit(pid,20_000,"tok_visa","AA","a"); q=mp.Queue()
    ps=[mp.Process(target=w,args=(str(p),pid,150,q,k)) for k in range(2)]; [x.start() for x in ps]; [print(q.get()) for _ in ps]; [x.join() for x in ps]
    a=f"player:{pid}:cash"; print("balance",P.wallet.balance(a),"recomputed",P.wallet.recompute_balance(a),"trial",P.wallet.trial_balance(),"broken",P.wallet.verify_chain(),"nonces unique",P.conn.execute("SELECT COUNT(*)=COUNT(DISTINCT nonce) FROM game_rounds").fetchone()[0])
    m=0
    for (b,) in P.conn.execute("SELECT SUM(amount) OVER (ORDER BY seq) FROM postings WHERE account_id=?",(a,)): m=min(m,b)
    print("lowest running balance",m)
    H("same admin clears an AML case and then releases the payout, two-person mode on"); P=plat(two_person=True); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); x=P.payments.request_withdrawal(pid,9_000,"AA","w"); P.bo_resolve_aml_case("adm1",P.players.open_cases(pid)[0]["case_id"],"cleared","looks fine"); print(P.bo_review_withdrawal("adm1",x["payment_id"],True)["status"])
