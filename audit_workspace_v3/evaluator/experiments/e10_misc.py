from common import *
from fastapi.testclient import TestClient; from casino.api import create_app
H("AMOE approvals: single person, uncapped"); P=plat(two_person=True); n=0
for i in range(300):
    p_=sw(P,"Ghost %d"%i); r=P.sweeps.amoe_request(p_); P.bo_review_amoe("fin-a",r["request_id"],True,""); n+=r["sc"]
print("SC minted by one finance user in a day without approval:",n/100,"| cap used:",P._unapproved_credit_total(staff="fin-a"),"| cap:",P.config.credit_approval_threshold/100,"| pending approvals:",len(P.staff.list_approvals("pending")))
H("Rewards / free entry skip geolocation"); P=plat(geo_header="CF-IPCountry",signups_per_hour=999); c=TestClient(create_app(P))
r=c.post("/api/signup",json={"username":"geo0001","password":"correct-horse-1","name":"G","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"},headers={"CF-IPCountry":"KP"}); h={"Authorization":"Bearer "+r.json()["token"],"CF-IPCountry":"KP"}
print("signup from KP:",r.status_code,"| play:",c.post("/api/play",json={"game_id":"coin-flip","stake":100,"coin":"SC","params":{}},headers=h).json().get("error"),"| wheel claim:",c.post("/api/rewards/claim",json={"kind":"wheel"},headers=h).status_code,"| amoe:",c.post("/api/amoe",headers=h).status_code)
print("signup claiming TX: nothing compares it with any location signal; state stored:",P.conn.execute("SELECT us_state FROM sweeps_players").fetchone()[0])
H("stress_test.py credentials"); r=c.post("/api/signup",json={"username":"stress-abc-0","password":"password1","name":"Stress 0","dob":"1990-01-01"}); print(r.status_code,r.json())
H("unknown/misspelt game option silently defaults"); P=plat(); p_=sw(P); print(P.games.play_game(p_,"coin-flip",100,{"side":"tails"},"US",coin="GC")["outcome"])
H("large redemption: one finance approval, no amount tier"); P=plat(two_person=True); p_=sw(P)
with P.wallet.atomic(): P.coins.issue(p_,"SC",3000_00,key="g",txn_type="reward",counts_toward_playthrough=False)
x=P.sweeps.redeem(p_,3000_00,"US","r"); print(P.bo_review_redemption("fin-b",x["redemption_id"],True)["status"])
H("schema: refund / chargeback / tax / document tables"); print([r[0] for r in P.conn.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY 1")])
