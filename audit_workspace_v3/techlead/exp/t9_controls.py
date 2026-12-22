from lib import *
P=plat(); c=api(P); f=staff(P,"fin","finance"); f2=staff(P,"fin2","finance"); a=staff(P,"adm","admin"); a2=staff(P,"adm2","admin"); su=staff(P,"sup","support"); v=staff(P,"vic","viewer")
H("SoD: free-entry minting by one finance user, 60 accounts/day")
tot=0; hs=[]
for i in range(60):
    h,pid=signup(c); hs.append((h,pid)); r=c.post("/api/amoe",headers=h).json()["request_id"]
    x=c.post(f"/api/backoffice/amoe/{r}/review",headers=f,json={"approve":True}); tot+=x.json()["sc"]
print("minted SC",tot/100,"approvals needed",len(P.staff.list_approvals("pending")),"(credit cap is 1,000.00 unapproved); alerts",[z["title"] for z in P.monitor.run_once()["alerts"]])
h,pid=hs[0]; c.post("/api/play",headers=h,json={"game_id":"roulette","stake":3700//10*1,"params":ALL37(10),"coin":"SC"}); 
while P.sweeps.overview(pid)["playthrough"]["remaining"]: c.post("/api/play",headers=h,json={"game_id":"roulette","stake":111,"params":ALL37(3),"coin":"SC"})
r=c.post("/api/redeem",headers=h,json={"amount":100,"idempotency_key":"q"}).json()["redemption_id"]
print("same person pays:",c.post(f"/api/backoffice/redemptions/{r}/review",headers=f,json={"approve":True}).json(),"second person:",c.post(f"/api/backoffice/redemptions/{r}/review",headers=f2,json={"approve":True}).json()["status"])
H("credit caps"); print([list(c.post("/api/backoffice/credit",headers=f,json={"player":pid,"amount":60000,"reason":"test","idempotency_key":k(),"coin":"SC"}).json())[0] for _ in range(2)])
print("self-approve:",c.post("/api/backoffice/approvals/"+P.bo_credit("adm",pid,500000,"big one","kk",coin="SC")["pending_approval"],headers=a,json={"approve":True}).json()["error"])
H("one human, two staff logins"); print("nothing ties staff accounts to people: create_staff.py on the server creates any admin with no approval (read)")
H("self-exclusion then re-register")
print(c.post("/api/self-exclusion",headers=h,json={"days":365}).json()["self_excluded_until"][:10],"play:",c.post("/api/play",headers=h,json={"game_id":"coin-flip","stake":100,"params":{},"coin":"GC"}).json()["error"],"redeem:",c.post("/api/redeem",headers=h,json={"amount":100,"idempotency_key":"q2"}).json().get("error"))
h2,p2=signup(c); print("same name+dob signs up again:",c.post("/api/play",headers=h2,json={"game_id":"coin-flip","stake":100,"params":{},"coin":"GC"}).status_code,"buy",c.post("/api/store/purchase",headers=h2,json={"package_id":"p9999","idempotency_key":"1"}).status_code)
H("TL: support reinstates a player that an admin suspended")
P.bo_suspend("adm",p2,True,"fraud ring - do not pay, SAR filed"); print("support reinstates with no reason:",c.post(f"/api/backoffice/players/{p2}/suspend",headers=su,json={"suspend":False}).json()["suspended_reason"],"| audit row:",P.staff.audit_rows(1)[0])
H("TL: viewer name masking vs search")
h3,p3=signup(c,u="zz_target",name="Zelda Quirkmeister",dob="1971-02-03"); 
q=lambda s:[r for r in c.get("/api/backoffice/players",headers=v,params={"q":s}).json() if r["player_id"]==p3]
print("masked:",q("zz_target")[0]["name"]); name=""
import string
start=[ch for ch in string.ascii_lowercase if q(ch)]
import itertools
name="zelda q" if False else ""
# recover by growing a matched substring using only viewer calls
cur="z"; n=0
while True:
    for ch in [*string.ascii_lowercase, *[" "+x for x in string.ascii_lowercase]]:
        n+=1
        if q(cur+ch) and cur+ch not in "zz_target": cur+=ch; break
    else: break
print("viewer recovered full name by search:",repr(cur),"in",n,"queries")
P.bo_suspend("adm",p3,True,"fraud ring - SAR filed"); prof=c.get("/api/backoffice/players/"+p3,headers=v).json(); print("viewer sees:",{x:prof[x] for x in ("name","dob","suspended_reason","kyc_reason","username")})
H("TL: AMOE codes readable by viewer:"); print([x["code"] for x in c.get("/api/backoffice/players/"+hs[1][1],headers=v).json()["sweeps"]["amoe"]])
H("EV3-055/054 queues") 
