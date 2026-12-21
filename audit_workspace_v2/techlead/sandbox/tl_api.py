import sys, tempfile, json
sys.path.insert(0,'.')
from pathlib import Path
from fastapi.testclient import TestClient
from casino.platform import Platform, Config
from casino.infra import RealClock
from casino.api import create_app
d=Path(tempfile.mkdtemp())
P=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=True,two_person=True,signups_per_hour=10000,plays_per_minute=10000,money_ops_per_minute=10000))
app=create_app(P); C=TestClient(app)
def signup(u,pw="longpassword1",dob="1990-01-01",**kw):
    return C.post("/api/signup",json={"username":u,"password":pw,"name":"Test User","dob":dob,"state":"TX","jurisdiction":"US-SWEEPS",**kw})
# --- EV2-001 / TS2-003 orphan
n0=P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0]
r1=signup("orphan1","123456789"); r2=signup("bad name!"); r3=signup("okuser1","longpassword1")
n1=P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0]; u=P.conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
print("signup statuses",r1.status_code,r2.status_code,r3.status_code,"players",n1-n0,"users",u,"-> orphans",(n1-n0)-u)
iss=P.conn.execute("SELECT COUNT(*) FROM transactions WHERE txn_type='signup_bonus'").fetchone()[0]; print("signup_bonus txns",iss)
# --- TS2-017 via HTTP
def hdr(tok): return {"Authorization":"Bearer "+tok}
def interval(c): return (1-0.97/c,1-0.97/(c+0.01)) if c>1.0 else (0.0,0.03)
wins=tried=0; sc_total=0
for i in range(8):
    tok=signup(f"atk{i}")  .json()["token"]
    r0=C.post("/api/play",headers=hdr(tok),json={"game_id":"rocket-crash","stake":100,"params":{"cashout":100},"client_seed":"k:1","coin":"GC"}).json()
    lo,hi=interval(r0["outcome"]["crash_point"]); c={int(lo*37),int(min(hi,.9999999)*37)}
    if len(c)>1: continue
    n=c.pop(); tried+=1
    r1=C.post("/api/play",headers=hdr(tok),json={"game_id":"roulette","stake":200,"params":{"bets":[{"type":"straight","value":n,"amount":200}]},"client_seed":"k","coin":"SC"})
    j=r1.json()
    if j.get("payout",0)>0: wins+=1
    me=C.get("/api/me",headers=hdr(tok)).json()["sweeps"]["balances"]
    sc_total=me["sc_redeemable"]
    last=(tok,me)
print("HTTP: tried",tried,"won",wins,"redeemable SC (minor) of last acct",sc_total, "locked",last[1]["sc_locked"])
tok=last[0]
rd=C.post("/api/redeem",headers=hdr(tok),json={"amount":sc_total,"idempotency_key":"r1"})
print("redeem",rd.status_code,rd.json().get("status"),rd.json().get("amount"))
