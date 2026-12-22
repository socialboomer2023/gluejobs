from common import *
import time, threading
from fastapi.testclient import TestClient
from casino.api import create_app
def client(clk=None,**cfg):
    cfg.setdefault("signups_per_hour",10_000); p=d(); P=Platform(p,config=Config(two_person=cfg.pop("two_person",False),**cfg),clock=clk); return TestClient(create_app(P),raise_server_exceptions=False),P
def signup(c,u="alice01",jur="US-SWEEPS",**k): r=c.post("/api/signup",json={"username":u,"password":"correct-horse-1","name":"Ann Bee","dob":"1990-01-01","jurisdiction":jur,"state":"TX",**k}); return {"Authorization":"Bearer "+r.json()["token"]},r.json()["player"]["player_id"]
def staff(c,P,role,u): P.staff.create_user(u,"a-long-staff-password",role); return {"Authorization":"Bearer "+c.post("/api/staff/login",json={"username":u,"password":"a-long-staff-password"}).json()["token"]}
H("E10 tipping-off: compliance internals returned to the player")
c,P=client(); h,pid=signup(c)
with P.wallet.atomic(): P.coins.issue(pid,"SC",50_00,key="g",txn_type="reward",counts_toward_playthrough=False)
P.players.open_case(pid,"large_deposit","x"); print("/api/redeem ->",{k:v for k,v in c.post("/api/redeem",json={"amount":1000,"idempotency_key":"a"},headers=h).json().items() if k in("status","hold_reason")})
print("/api/redemptions ->",c.get("/api/redemptions",headers=h).json()[0]["hold_reason"]); P.bo_suspend("s1",pid,True,"suspected fraud ring, law enforcement request 123"); print("/api/me suspended_reason ->",c.get("/api/me",headers=h).json()["suspended_reason"])
r=c.post("/api/signup",json={"username":"ivan01","password":"correct-horse-1","name":"Ivan Sanctioned","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"}).json()["player"]; print("signup ->",r["kyc_status"],r["kyc_reason"])
H("E11a staff limiter: password-then-code flow counts failures; never reset; per address")
c,P=client(require_staff_mfa=True,clk=RealClock()); from casino.staff import totp
sec={}
for i in range(4): P.staff.create_user(f"staff{i}","a-long-staff-password","admin"); sec[i]=P.staff.enroll_mfa(f"staff{i}")["secret"]
codes=[]
for i in range(5): codes.append(c.post("/api/staff/login",json={"username":f"staff{i%4}","password":"a-long-staff-password"}).json()["error"])
print(codes); print("then a correct password + code:",c.post("/api/staff/login",json={"username":"staff3","password":"a-long-staff-password","otp":totp(sec[3],int(time.time()//30))}).json())
H("E11b proxy misconfiguration: geo header on, trust_proxy off -> one attacker locks out all players/staff")
c,P=client(geo_header="CF-IPCountry"); signup(c,"victim01"); 
for i in range(30): c.post("/api/login",json={"username":f"nobody{i}","password":"x"*12},headers={"X-Forwarded-For":"6.6.6.6"})
print("victim from another address, right password:",c.post("/api/login",json={"username":"victim01","password":"correct-horse-1"},headers={"X-Forwarded-For":"7.7.7.7"}).json())
H("E11c unlimited successful logins run PBKDF2 under the global lock")
c,P=client(); h,pid=signup(c); t=time.perf_counter(); ok=sum(c.post("/api/login",json={"username":"alice01","password":"correct-horse-1"}).status_code==200 for _ in range(40)); el=time.perf_counter()-t; print(f"{ok}/40 accepted, {el/40*1000:.0f} ms each; sessions rows",P.conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0])
H("E12 storage amplification via unvalidated params")
c,P=client(); h,pid=signup(c); junk="A"*900_000; import os
def size(): return sum(f.stat().st_size for f in P.data_dir.rglob("*") if f.is_file())
s0=size(); t=time.perf_counter()
for i in range(10): r=c.post("/api/play",json={"game_id":"coin-flip","stake":100,"coin":"GC","params":{"pick":"heads","junk":junk}},headers=h)
print("status",r.status_code,"bytes stored by 10 plays",size()-s0,"| history response",len(c.get("/api/history",headers=h).content),"bytes |",f"{(time.perf_counter()-t)/10*1000:.0f} ms each")
s0=size(); 
for i in range(5): r=c.post("/api/play",json={"game_id":"roulette","stake":100,"coin":"GC","params":{"bets":[{"type":"red","amount":100,"x":junk}]}},headers=h)
print("roulette (params + outcome + event) 5 plays:",size()-s0,"status",r.status_code)
H("E32 staff see no GC/SC ledger for a sweepstakes player"); c,P=client(); h,pid=signup(c); a=staff(c,P,"admin","adm1"); c.post("/api/store/purchase",json={"package_id":"p9999","idempotency_key":"k"},headers=h); p=c.get(f"/api/backoffice/players/{pid}",headers=a).json(); print("ledger rows shown",len(p["ledger"]),"deposits shown",p["deposits"],"| real purchase 9999, real postings",P.conn.execute("SELECT COUNT(*) FROM postings WHERE account_id LIKE ?",(f"player:{pid}%",)).fetchone()[0])
m=c.get("/api/backoffice/health?fresh=true",headers=a).json()["money"]; print("Money tab in sweeps mode:",{k:m[k] for k in("deposits","withdrawals_paid","player_liability","staff_credits")})
c.post("/api/play",json={"game_id":"coin-flip","stake":50000,"coin":"GC","params":{"pick":"heads"}},headers=h); c.post("/api/play",json={"game_id":"coin-flip","stake":100,"coin":"SC","params":{"pick":"heads"}},headers=h); m=c.get("/api/backoffice/health?fresh=true",headers=a).json()["money"]; print("GGR stakes (GC 500.00 + SC 1.00) =",m["stakes"])
H("E50 duplicate-key purchase after a decline, resolver etc"); print(c.post("/api/store/purchase",json={"package_id":"p499","idempotency_key":"q","card_token":"tok_decline"},headers=h).json()); print(c.post("/api/store/purchase",json={"package_id":"p499","idempotency_key":"q"},headers=h).json()["status"])
H("authorization matrix: player token on staff routes / no token / viewer on admin")
v=staff(c,P,"viewer","view1"); f=staff(c,P,"finance","fin1"); s=staff(c,P,"support","sup1")
routes=[("GET","/api/backoffice/summary",None),("GET","/api/backoffice/health",None),("GET","/api/backoffice/players",None),("GET",f"/api/backoffice/players/{pid}",None),("POST",f"/api/backoffice/players/{pid}/suspend",{"suspend":False}),("POST","/api/backoffice/credit",{"player":pid,"amount":100,"reason":"abc","idempotency_key":"z"}),("GET","/api/backoffice/sweeps/settings",None),("POST","/api/backoffice/sweeps/settings",{"key":"age_min","value":18}),("GET","/api/backoffice/redemptions",None),("GET","/api/backoffice/amoe",None),("GET","/api/backoffice/stuck-payments",None),("GET","/api/backoffice/rtp",None),("POST","/api/backoffice/rtp",{"game_id":"reef-blaster","rtp_bp":9600}),("GET","/api/backoffice/approvals",None),("GET","/api/backoffice/audit",None),("POST","/api/backoffice/rotate-seed",{}),("GET","/api/backoffice/ledger",None)]
for m_,u,b in routes: print(f"{m_:4} {u[:52]:52}",*[f"{n}:{c.request(m_,u,json=b,headers=hh).status_code}" for n,hh in(("none",{}),("player",h),("viewer",v),("support",s),("finance",f),("admin",a))])
H("viewer reads all player search incl. player_id, balances"); print(c.get("/api/backoffice/players",headers=v).json()[0])
H("IDOR: act/open rounds of another player"); h2,p2=signup(c,"bob0001"); r=c.post("/api/play",json={"game_id":"gem-mines","stake":100,"coin":"GC","params":{"mines":3}},headers=h).json(); print(c.post("/api/act",json={"round_id":r["round_id"],"action":"reveal","params":{"cell":0}},headers=h2).json()); print("open view leaks mines?", "mines" in json.dumps(r) and r["outcome"]["mine_cells"])
H("fuzz play params for 500s")
bad=[]
import itertools
vals=[None,[],{}, "x",-1,1e309 if False else 10**30,[1,2],{"a":1},True,"NaN","inf",3.7]
keys={"dice-over-under":["target"],"coin-flip":["pick"],"rocket-crash":["cashout"],"roulette":["bets"],"peg-drop":["risk"],"baccarat":["bet"],"gem-mines":["mines"],"reef-blaster":["target"],"multihand-blackjack":["hands"],"pairs-blackjack":["side","hands"],"neon-sevens":["z"],"gilded-scratch":["z"]}
P.play_limiter.max=10**9
for g,ks in keys.items():
    for k in ks:
        for v_ in vals+[[{"type":v2,"amount":100,"value":v3}] for v2 in("straight","dozen",None,[]) for v3 in(None,"x",[],1.5,99)]:
            r=c.post("/api/play",json={"game_id":g,"stake":100,"coin":"GC","params":{k:v_}},headers=h)
            if r.status_code>=500: bad.append((g,k,v_,r.status_code))
print("5xx:",bad)
for path,body in [("/api/act",{"round_id":"x"*1000,"action":"hit","params":{}}),("/api/rewards/claim",{"kind":"level:²"}),("/api/staff/login",{"username":"view1","password":"é"*50,"otp":"123456"}),("/api/login",{"username":"\ud800".encode("utf8","surrogatepass").decode("utf8","replace"),"password":"x"*12})]: print(path,c.post(path,json=body,headers=h).status_code)
r=c.post("/api/signup",json={"username":"dobtest1","password":"correct-horse-1","name":"A","dob":"0001-01-01","jurisdiction":"US-SWEEPS","state":"TX"}); print("dob 0001-01-01:",r.status_code); r=c.post("/api/signup",json={"username":"nameless","password":"correct-horse-1","name":"","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"}); print("empty name:",r.status_code,r.json()["player"]["kyc_status"])
r=c.post("/api/login",content=b'{"username":"\\ud800abc","password":"xxxxxxxxxxxx"}',headers={"content-type":"application/json"}); print("lone surrogate login:",r.status_code)
r=c.post("/api/signup",content=b'{"username":"surro01","password":"xxxxxxxxxxxx\\ud800","name":"A","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"}',headers={"content-type":"application/json"}); print("lone surrogate password signup:",r.status_code)
