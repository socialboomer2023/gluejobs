from common import *
import statistics
H("Chain EV3-001/002 + 008 + 011 + 015 + 030: N accounts of ONE identity, one day, then every card payment is disputed")
from fastapi.testclient import TestClient; from casino.api import create_app
P=plat(two_person=True,sweeps_only=True,signups_per_hour=20); c=TestClient(create_app(P)); [P.staff.create_user(u,"a-long-staff-password",r) for u,r in(("fin-a","finance"),)]
f={"Authorization":"Bearer "+c.post("/api/staff/login",json={"username":"fin-a","password":"a-long-staff-password"}).json()["token"]}
N=20; paid=0; bought=0; held=0
for a in range(N):
    r=c.post("/api/signup",json={"username":f"same{a:03d}","password":"correct-horse-1","name":"John Smith","dob":"1980-01-01","state":"TX"}); assert r.status_code==201,r.text
    pid=r.json()["player"]["player_id"]
    for k in range(50): bought+=P.sweeps.purchase(pid,"p9999","tok_visa","US",f"b{k}")["price"]
    while not P.sweeps.overview(pid)["playthrough"]["met"]:
        s=min(100_00,P.coins.balance(pid,"SC"))//200*200
        if s<100: break
        P.games.play_game(pid,"roulette",s,{"bets":[{"type":"red","amount":s//2},{"type":"black","amount":s//2}]},"US",coin="SC")
    L=P.sweeps.limits(pid); amt=min(L["daily"],P.coins.balances(pid)["sc_redeemable"]); x=P.sweeps.redeem(pid,amt,"US","r"); held+=x["status"]=="held"
    y=c.post(f"/api/backoffice/redemptions/{x['redemption_id']}/review",json={"approve":True},headers=f); assert y.json()["status"]=="paid",y.text; paid+=amt
print(f"{N} accounts, one name and birth date, same address, one simulated day: bought ${bought/100:,.2f}, paid out ${paid/100:,.2f}, arbitrage gain ${(paid-bought)/100:,.2f}")
print("holds",held,"| AML cases",P.conn.execute("SELECT COUNT(*) FROM aml_cases").fetchone()[0],"| alerts",[x["key"] for x in P.monitor.run_once()["alerts"]],"| reviewer's queue columns",sorted(P.sweeps.redemption_queue("paid")[0])); pr=c.get(f"/api/backoffice/players/{pid}",headers=f).json(); print("player page: deposits",pr["deposits"],"ledger rows",len(pr["ledger"]))
print(f"if all purchases are then charged back, net operator cash = {bought/100:,.2f} - {bought/100:,.2f} - {paid/100:,.2f} = -${paid/100:,.2f} (before dispute fees); application records of it: 0 (no state exists)")
