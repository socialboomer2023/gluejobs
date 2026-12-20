import sys, tempfile, pathlib
sys.path.insert(0,'.')
from fastapi.testclient import TestClient
from casino.platform import Platform, Config
from casino.infra import RealClock
from casino.api import create_app
d=pathlib.Path(tempfile.mkdtemp())
P=Platform(d, clock=RealClock(), config=Config(env="dev", sweeps_only=True))
P.staff.create_user("fin1","correct-horse-battery","finance")
c=TestClient(create_app(P))
payload="');window.PWN=1//"
r=c.post("/api/signup",json={"username":payload,"password":"password123","name":"Mallory","dob":"1990-01-01","state":"TX"})
print(r.status_code, r.json().get("player",{}).get("player_id"))
tok=c.post("/api/staff/login",json={"username":"fin1","password":"correct-horse-battery"}).json()["token"]
H={"Authorization":"Bearer "+tok}
pl=c.get("/api/backoffice/players?q=mall",headers=H).json()
print([ (x["username"],x["name"]) for x in pl])
prof=c.get("/api/backoffice/players/"+pl[0]["player_id"],headers=H).json()
print("username in profile:",repr(prof["username"]))
open('/home/user/gluejobs/audit_workspace/techlead/xss_username.txt','w').write(prof["username"])
