from lib import *
from datetime import datetime,timezone
def chain(pk_sc,N,ref,label,buys=50):
    P=plat(); P.config.two_person=False
    if pk_sc!=10500:
        v=P.sweeps.settings()["packages"]; v[-1]["sc"]=pk_sc; P.sweeps.set_setting("packages",v)
    P.config.two_person=True
    c=api(P); f=staff(P,"finone","finance"); inn=out=0; code=None; tiers=set(); st=[]
    for i in range(N):
        h,pid=signup(c,name="John Smith",dob="1985-03-03",ref=code)
        if ref: code=c.get("/api/me",headers=h).json()["sweeps"]["referral"]["code"] if i==0 else code
        for _ in range(buys):
            r=c.post("/api/store/purchase",headers=h,json={"package_id":"p9999","idempotency_key":k()}); assert r.status_code==201,r.text; inn+=9999
        while True:
            me=c.get("/api/me",headers=h).json()["sweeps"]; rem=me["playthrough"]["remaining"]
            if not rem: break
            each=min(1350,max(3,-(-rem//37)))
            assert c.post("/api/play",headers=h,json={"game_id":"roulette","stake":each*37,"params":ALL37(each),"coin":"SC"}).status_code==201
        amt=min(me["balances"]["sc_redeemable"],me["limits"]["daily"])
        r=c.post("/api/redeem",headers=h,json={"amount":amt,"idempotency_key":k()}); st.append(r.json()["status"])
        assert c.post(f"/api/backoffice/redemptions/{r.json()['redemption_id']}/review",headers=f,json={"approve":True}).json()["status"]=="paid"
        out+=amt
    al=[a["title"] for a in P.monitor.run_once()["alerts"]]
    print(f"{label}: accounts {N} card spend {inn/100:,.2f} paid out {out/100:,.2f} ({out/inn:.2%}) gain {(out-inn)/100:,.2f} AML {P.conn.execute('select count(*) from aml_cases').fetchone()[0]} holds {sum(s!='pending_review' for s in st)} alerts {al} ledger {P.wallet.trial_balance()} {P.wallet.verify_chain()}")
    print("  if every purchase is then disputed: net cash",f"{-out/100:,.2f}","| routes for dispute/refund/debit:",[r.path for r in c.app.routes if any(w in getattr(r,'path','') for w in("refund","chargeback","dispute","webhook","debit","reversal"))])
    print("  removing coins: ", c.post("/api/backoffice/credit",headers=f,json={"player":pid,"amount":-100,"reason":"clawback","idempotency_key":k(),"coin":"SC"}).status_code)
    return P,c
chain(10500,10,False,"default prices, 10 accounts of ONE identity")
chain(10500,6,True,"with self-referral")
chain(10000,10,False,"repriced to 100 SC (EV3-001/002 closed)")
chain(9000,10,False,"repriced to 90 SC")
