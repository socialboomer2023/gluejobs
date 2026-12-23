"""Runs the PySpark pipeline over a small sweepstakes data set and checks that PSP reconciliation matches every purchase and
redemption and that the regulatory report counts SC (not GC). Needs Java.  python tools/sweeps_pipeline_check.py"""
import random, sys, tempfile, uuid
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
from casino.api import create_app
from casino.platform import Config, Platform
rnd=random.Random(7); uuid.uuid4=lambda: uuid.UUID(int=rnd.getrandbits(128),version=4)      # the same ids, so the same rounds, in every run
d=Path(tempfile.mkdtemp())
P=Platform(d,server_seed="s",config=Config(two_person=True,sweeps_only=True,signups_per_hour=999))
c=TestClient(create_app(P))
P.staff.create_user("fin","a-long-staff-password","finance"); P.staff.create_user("adm","a-long-staff-password","admin")
f={"Authorization":"Bearer "+c.post("/api/staff/login",json={"username":"fin","password":"a-long-staff-password"}).json()["token"]}
a={"Authorization":"Bearer "+c.post("/api/staff/login",json={"username":"adm","password":"a-long-staff-password"}).json()["token"]}
r=c.post("/api/signup",json={"username":"pipeuser","password":"correct-horse-1","name":"P U","dob":"1990-01-01","state":"TX"}); h={"Authorization":"Bearer "+r.json()["token"]}
for i in range(2): c.post("/api/store/purchase",json={"package_id":"p9999","idempotency_key":str(uuid.uuid4()),"card_token":"tok_visa"},headers=h)
for i in range(300):
    if c.get("/api/me",headers=h).json()["sweeps"]["playthrough"]["met"]: break
    c.post("/api/play",json={"game_id":"cherry-spark-5","stake":2000,"coin":"SC"},headers=h)
for i in range(30): c.post("/api/play",json={"game_id":"cherry-spark-5","stake":2000,"coin":"GC"},headers=h)
for coin in ("GC","SC"):
    r=c.post("/api/play",json={"game_id":"olympus-gold","stake":100,"coin":coin},headers=h); assert r.status_code==201, r.text      # a jackpot game: its pool entries once stopped all reports
red=c.post("/api/redeem",json={"amount":5000,"idempotency_key":"p1"},headers=h).json()
print("redeem",red["status"], c.post(f"/api/backoffice/redemptions/{red['redemption_id']}/review",json={"approve":True},headers=f).json()["status"])
from etl.common import get_spark
from etl.run_pipeline import run_all
P.psp.export_settlement_files(P.lake)
sp=get_spark("t"); sp.sparkContext.setLogLevel("ERROR")
dq=run_all(sp,str(P.lake),str(Path(__file__).resolve().parents[1]/"config"/"jurisdictions.json"),verbose=False)
print([x for x in dq if not x.get("passed",True)] or "all DQ passed", len(dq))
rd=lambda t:[x.asDict() for x in sp.read.parquet(str(P.lake/"gold"/t)).collect()]
print("breaks",rd("recon_psp_breaks")); print("matches",[(m["payment_id"][:6],m["ledger_amount"],m["psp_amount"],m["matched"]) for m in rd("recon_psp_matches")])
print("regulatory",rd("regulatory_daily")); print("ggr",rd("ggr_daily"))

b=rd("recon_psp_breaks"); m=rd("recon_psp_matches"); g=rd("regulatory_daily")[0]
ok = (not b and len(m)==3 and all(x["matched"] for x in m) and g["deposits"]==19998 and g["withdrawals_paid"]==5000 and g["stakes"]==sum(x["stakes"] for x in rd("ggr_daily") if x["currency"]=="SC"))
print("PIPELINE CHECK", "PASS" if ok else "FAIL"); raise SystemExit(0 if ok else 1)
