import sys, tempfile, json
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
from casino.compliance import ComplianceError
d=Path(tempfile.mkdtemp())
P=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=True,two_person=True))
def reg(n): 
    p=P.register(n+" Tester","1990-01-01","US","US-SWEEPS","TX"); P.auth.create_user(n,"longpassword1",p["player_id"]); return p["player_id"]
def tryit(label,f):
    try: r=f(); print(label,"->OK",(r.get("status") if isinstance(r,dict) else r)); return r
    except ComplianceError as e: print(label,"->refused",e.code); 
# EV2-006 AMOE SoD: finance user fin1 approves AMOE (mints SC), then same finance user approves the player's redemption
pid=reg("amoeuser"); a=P.sweeps.amoe_request(pid)
tryit("fin1 approves AMOE",lambda:P.bo_review_amoe("fin1",a["request_id"],True,"card received"))
# give playthrough: wager 5 SC
for i in range(3): P.games.play_game(pid,"coin-flip",200,{"pick":"heads"} if False else {},"US","s%d"%i,coin="SC") if False else None
bal=P.coins.balances(pid); print("balances",bal)
# play enough to meet playthrough (5 SC wagered)
P.games.play_game(pid,"dice-over-under",500,{"target":90},"US","s",coin="SC")
bal=P.coins.balances(pid); print("after play",bal, P.sweeps.overview(pid)["playthrough"])
amt=min(bal["sc_redeemable"],100)
r=tryit("redeem",lambda:P.sweeps.redeem(pid,amt,"US","rk1")) if amt>0 else print("no redeemable")
if r and r["status"]=="pending_review":
    tryit("fin1 approves same player's redemption (AMOE approver)",lambda:P.bo_review_redemption("fin1",r["redemption_id"],True))
# EV2-007: redemption pending_review then AML case opened, then finance releases
pid2=reg("amluser"); P.coins.issue(pid2,"SC",5000,key="t1",txn_type="staff_credit")
P.games.play_game(pid2,"dice-over-under",5000,{"target":50},"US","s",coin="SC")
b=P.coins.balances(pid2); print("bal2",b)
r2=tryit("redeem2",lambda:P.sweeps.redeem(pid2,max(1,min(b["sc_redeemable"],1000)),"US","rk2"))
if r2 and r2["status"]=="pending_review":
    P.players.open_case(pid2,"manual_sar_flag","investigator opened after request")
    tryit("finance approves redemption though an AML case is open (sweeps path, API gate absent)",lambda:P.bo_review_redemption("fin2",r2["redemption_id"],True))
