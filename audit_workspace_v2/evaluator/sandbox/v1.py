import sys, tempfile, json, hashlib
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
from casino.api import create_app
from fastapi.testclient import TestClient
d=Path(tempfile.mkdtemp())
cfg=Config(env="dev",sweeps_only=True,two_person=True)
P=Platform(d,clock=RealClock(),config=cfg)
P.staff.create_user("fin1","financepass1234","finance")
P.staff.create_user("adm1","adminpass12345","admin")
c=TestClient(create_app(P))
# 1 signup with 8-9 char pw: api passes (>=8) but create_user needs 10
r=c.post("/api/signup",json={"username":"orphan1","password":"abcdefgh9","name":"A B","dob":"1990-01-01","state":"TX"})
print("signup short pw",r.status_code,r.text[:120])
n=P.conn.execute("select count(*) from players").fetchone()[0]
print("players",n,"users",P.conn.execute("select count(*) from users").fetchone()[0])
print("orphan GC/SC issued:",P.wallet.conn.execute("select sum(amount) from postings where account_id like 'player:%:gc'").fetchone()[0])
r=c.post("/api/signup",json={"username":"Bad Name!","password":"abcdefghij9","name":"A B","dob":"1990-01-01","state":"TX"})
print("signup bad username",r.status_code,r.text[:100], P.conn.execute("select count(*) from players").fetchone()[0])
# 2 audit chain recompute
P.staff.audit("x","a",{"k":1}); P.staff.audit("x","b",{"k":2})
rows=P.conn.execute("select * from audit_log order by id").fetchall()
P.conn.execute("update audit_log set detail=? where id=?",(json.dumps({"k":99},sort_keys=True),rows[-1]["id"]))
print("verify after tamper",P.staff.verify_audit())
# recompute
prev="GENESIS"
for r in P.conn.execute("select * from audit_log order by id").fetchall():
    h=hashlib.sha256(f"{prev}|{r['ts']}|{r['staff']}|{r['action']}|{r['detail']}".encode()).hexdigest()
    P.conn.execute("update audit_log set prev_hash=?,hash=? where id=?",(prev,h,r["id"])); prev=h
print("verify after recompute (attacker w/ DB write)",P.staff.verify_audit())
# 3 ledger triggers + cache tamper
w=P.wallet
p=P.register("C D","1990-01-01","US","US-SWEEPS","TX")
pid=p["player_id"]
before=w.balance(f"player:{pid}:gc")
P.conn.execute("update account_balances set balance=balance+5000000 where account_id=?",(f"player:{pid}:gc",))
print("balance after cache tamper",w.balance(f"player:{pid}:gc"),"was",before,"chain bad",w.verify_chain())
# can player play with the inflated balance? (needs DB access; just demonstrates cache is trusted)
# 4 AMOE SoD: finance approves AMOE then redemption of same player
tok=c.post("/api/signup",json={"username":"alt-player1","password":"abcdefghij9","name":"E F","dob":"1990-01-01","state":"TX"}).json()["token"]
H={"Authorization":"Bearer "+tok}
a=c.post("/api/amoe",headers=H).json(); print("amoe",a["status"])
ft=c.post("/api/staff/login",json={"username":"fin1","password":"financepass1234"}).json()["token"]
F={"Authorization":"Bearer "+ft}
print("finance approve own-alt amoe",c.post(f"/api/backoffice/amoe/{a['request_id']}/review",headers=F,json={"approve":True}).status_code)
pid2=P.auth.player_for(tok)
# make playthrough met: play
for i in range(10):
    c.post("/api/play",headers=H,json={"game_id":"coin-flip","stake":100,"params":{"pick":"heads"},"coin":"SC"})
print(c.get("/api/me",headers=H).json()["sweeps"]["balances"], c.get("/api/me",headers=H).json()["sweeps"]["playthrough"])
