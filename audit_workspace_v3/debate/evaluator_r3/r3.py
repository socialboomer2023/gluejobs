from common import *
import os, sqlite3
from fastapi.testclient import TestClient; from casino.api import create_app
class Stop(BaseException): pass
def stop(*a,**k): raise Stop()
def cut(f):
    try: f()
    except Stop: pass
H("TS3-044 A: newest audit row deleted, then an ordinary audit write")
p=d(); P=plat(p); pid=cash(P); P.bo_credit("fin",pid,90_000,"goodwill","k"); c=sqlite3.connect(p/"casino.db",isolation_level=None); c.execute("DROP TRIGGER audit_no_delete"); c.execute("DELETE FROM audit_log WHERE id=(SELECT MAX(id) FROM audit_log)")
P.staff.audit("x","login",{}) if False else None
print("after delete:",P.staff.verify_audit()); P.staff.audit("fin","login",{}); print("after one write:",P.staff.verify_audit(),"| ids left (AUTOINCREMENT gap):",[r[0] for r in c.execute("SELECT id FROM audit_log ORDER BY id")])
H("TS3-044 B: losing bet removed: quiet house account vs another player having bet since")
def ledger(other_bets):
    p=d(); P=plat(p,seed="s"); a=cash(P,"A"); b=cash(P,"B"); [P.payments.deposit(x,50_000,"tok_visa","AA","d") for x in(a,b)]
    for i in range(50):
        r=P.games.play_game(a,"coin-flip",5_000,{"pick":"heads"},"AA",client_seed=f"s{i}")
        if not r["payout"]: break
    if other_bets: P.games.play_game(b,"coin-flip",100,{"pick":"heads"},"AA")
    c=sqlite3.connect(p/"casino.db",isolation_level=None); c.row_factory=sqlite3.Row; [c.execute(f"DROP TRIGGER {t}") for t in("postings_no_delete","transactions_no_delete")]
    t=c.execute("SELECT txn_id FROM transactions WHERE ref_id=? AND txn_type='bet'",(r["round_id"],)).fetchone()[0]
    for q in c.execute("SELECT account_id,amount FROM postings WHERE txn_id=?",(t,)).fetchall(): c.execute("UPDATE account_balances SET balance=balance-? WHERE account_id=?",(q["amount"],q["account_id"]))
    c.execute("DELETE FROM postings WHERE txn_id=?",(t,)); c.execute("DELETE FROM transactions WHERE txn_id=?",(t,)); d0=P.wallet.verify_chain()
    P.games.play_game(a,"coin-flip",100,{"pick":"heads"},"AA"); print("other player bet since:",other_bets,"| broken after delete",len(d0),"| after the next bet",P.wallet.verify_chain(),"trial",P.wallet.trial_balance())
    print("   game_rounds vs ledger stakes:",P.conn.execute("SELECT SUM(stake) FROM game_rounds").fetchone()[0],P.conn.execute("SELECT SUM(amount) FROM postings p JOIN transactions t USING(txn_id) WHERE t.txn_type='bet' AND amount>0").fetchone()[0])
ledger(False); ledger(True)
H("TS3-045: audit write fails after the action (error, not a crash)")
P=plat(); c=TestClient(create_app(P),raise_server_exceptions=False); P.staff.create_user("fin1","a-long-staff-password","finance"); f={"Authorization":"Bearer "+c.post("/api/staff/login",json={"username":"fin1","password":"a-long-staff-password"}).json()["token"]}; pid=sw(P)
with P.wallet.atomic(): P.coins.issue(pid,"SC",50_00,key="g",txn_type="reward",counts_toward_playthrough=False)
rid=P.sweeps.redeem(pid,50_00,"US","r")["redemption_id"]; ra=P.staff.audit
def locked(*a): raise sqlite3.OperationalError("database is locked")
P.staff.audit=locked; r=c.post(f"/api/backoffice/redemptions/{rid}/review",json={"approve":True},headers=f); q=P.sweeps.amoe_request(pid); r2=c.post(f"/api/backoffice/amoe/{q['request_id']}/review",json={"approve":True},headers=f); P.staff.audit=ra
print("HTTP",r.status_code,"redemption",P.sweeps.get_redemption(rid)["status"],"decided_by",P.sweeps.get_redemption(rid)["decided_by"],"| audit rows for it:",sum(x["action"].startswith("redemption") for x in P.staff.audit_rows()))
print("free entry HTTP",r2.status_code,P.conn.execute("SELECT status,decided_by FROM sweeps_amoe").fetchone()[:],"segregation rows",P.conn.execute("SELECT COUNT(*) FROM staff_credits").fetchone()[0])
H("TS3-046: launcher environments, same folder")
def env(**k):
    for x in list(os.environ):
        if x.startswith("CASINO_"): del os.environ[x]
    os.environ.update(k); return Config.from_env()
p=d(); cfg=env(CASINO_ENV="dev",CASINO_DATA_DIR=str(p)); print("run.bat: env",cfg.env,"sweeps_only",cfg.sweeps_only); P=Platform(p,clock=RealClock(),config=cfg); c=TestClient(create_app(P)); r=c.post("/api/signup",json={"username":"old0001","password":"correct-horse-1","name":"O","dob":"1990-01-01"}).json(); P.staff.create_user("boss","a-long-staff-password","admin"); P._writer_lock.close(); P.conn.close()
h={"Authorization":"Bearer "+r["token"]}
def prod(tag,hd,**k):
    cfg=env(CASINO_ENV="prod",CASINO_REQUIRE_STAFF_MFA="0",CASINO_ALLOW_MOCK_PSP="1",CASINO_ALLOW_MOCK_KYC="1",**k); P=Platform(p,clock=RealClock(),config=cfg); c=TestClient(create_app(P)); H2={**h,**hd}; n=uuid.uuid4().hex
    x=[c.post("/api/deposit",json={"amount":10_000,"idempotency_key":n},headers=H2),c.post("/api/play",json={"game_id":"coin-flip","stake":100,"params":{"pick":"heads"}},headers=H2),c.post("/api/withdraw",json={"amount":100,"idempotency_key":n+"w"},headers=H2)]
    print(tag,"sweeps_only",cfg.sweeps_only,"problems",cfg.startup_problems(1),"deposit/play/withdraw",[(y.status_code,y.json().get("error")) for y in x]); P._writer_lock.close(); P.conn.close()
prod("run_trial.bat (no geo):",{},CASINO_ALLOW_NO_GEO="1"); prod("prod with geo header, visitor US:",{"CF-IPCountry":"US"},CASINO_GEO_HEADER="CF-IPCountry"); env()
H("TS3-047 stale approval"); P=plat(two_person=True); a=P.bo_set_sweeps_setting("a1","playthrough_x",5)["pending_approval"]; b=P.bo_set_sweeps_setting("a1","playthrough_x",2)["pending_approval"]; P.bo_decide("a2",b,True,""); print("live",P.sweeps.settings()["playthrough_x"],"| old request still says:",P.staff.get_approval(a)["summary"]); P.bo_decide("a2",a,True,""); print("after approving it",P.sweeps.settings()["playthrough_x"],"| audit old/new:",[x["detail"] for x in P.staff.audit_rows() if x["action"]=="sweeps_setting_changed"][0])
H("Q12 leftovers"); P=plat(two_person=True)
rs=P.games.set_rtp; n=[0]
def few(*a,**k):
    n[0]+=1
    if n[0]==6: raise Stop()
    return rs(*a,**k)
i=P.bo_set_rtp("a1","@slots",8000)["pending_approval"]; P.games.set_rtp=few; cut(lambda:P.bo_decide("a2",i,True,"")); P.games.set_rtp=rs; print("all-slots change interrupted: games changed",sum(g["rtp_bp"]==8000 for g in P.games.rtp_table()),"approval",P.staff.get_approval(i)["status"])
pid=sw(P); rc=P.sweeps._claim
def cl(*a,**k): rc(*a,**k); raise Stop()
P.sweeps._claim=cl; cut(lambda:P.sweeps.claim(pid,"streak")); P.sweeps._claim=rc; print("streak: claims",P.conn.execute("SELECT COUNT(*) FROM sweeps_claims").fetchone()[0],"streak_len",P.conn.execute("SELECT streak_len FROM sweeps_players").fetchone()[0])
pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); w=P.payments.request_withdrawal(pid,5_000,"AA","w")["payment_id"]; cc=P.players.close_case; P.players.close_case=stop; cut(lambda:P.bo_review_withdrawal("f",w,False)); P.players.close_case=cc; print("rejection: status",P.payments._get(w)["status"],"open cases",len(P.players.open_cases(pid)))
i=P.bo_credit("f",pid,200_000,"big","z")["pending_approval"]; ca=P.staff.close_approval; P.staff.close_approval=stop; cut(lambda:P.bo_decide("a2",i,True,"")); P.staff.close_approval=ca; b0=P.wallet.player_balance(pid); P.bo_decide("a2",i,True,""); print("credit: approval again changes balance:",P.wallet.player_balance(pid)!=b0)
H("EV3-051 condition: a 2,000.00 package"); P=plat(); pid=sw(P); P.sweeps.set_setting("packages",[{"id":"big","price":200_000,"gc":1,"sc":0}]); P.sweeps.purchase(pid,"big","tok_visa","US","k"); print([x["rule"] for x in P.players.open_cases(pid)])
H("SWEEP 1: partial setting update resets the other fields to factory values")
P=plat(two_person=True); f=lambda v:P.bo_decide("a2",P.bo_set_sweeps_setting("a1","amoe",v)["pending_approval"],True,""); f({"address":"PO Box 1, Austin TX","sc":7_00}); q=P.bo_set_sweeps_setting("a1","amoe",{"per_day":2}); print("approver sees:",q["summary"][-60:]); P.bo_decide("a2",q["pending_approval"],True,""); print("result:",{k:v for k,v in P.sweeps.settings()["amoe"].items() if k in("address","sc","per_day")})
H("SWEEP 2: free-entry queue shows only the oldest 200, no search"); P=plat()
for i in range(200): P.sweeps.amoe_request(sw(P,f"never mails {i}")); 
P.clock.advance(minutes=1); real=P.sweeps.amoe_request(sw(P,"Real Mailer")); print("waiting",P.sweeps.summary()["amoe_waiting"],"shown",len(P.sweeps.amoe_queue()),"the arrived card's code visible:",any(x["code"]==real["code"] for x in P.sweeps.amoe_queue()))
H("SWEEP 3: redemption queue flood with 0.01 SC requests"); P=plat(); a=sw(P)
with P.wallet.atomic(): P.coins.issue(a,"SC",50_00,key="g",txn_type="reward",counts_toward_playthrough=False)
for i in range(200): P.sweeps.redeem(a,1,"US",f"r{i}")
P.clock.advance(minutes=1); b=sw(P,"Honest")
with P.wallet.atomic(): P.coins.issue(b,"SC",50_00,key="g2",txn_type="reward",counts_toward_playthrough=False)
x=P.sweeps.redeem(b,50_00,"US","r"); print("cost to the attacker 2.00 SC (returned if rejected); honest request visible:",any(y["redemption_id"]==x["redemption_id"] for y in P.sweeps.redemption_queue("open")))
H("SWEEP 4: approvals list hides old pending items"); P=plat(two_person=True); o=P.bo_set_sweeps_setting("a1","age_min",21)["pending_approval"]; P.clock.advance(minutes=1)
for i in range(100): P.bo_decide("a2",P.bo_set_sweeps_setting("a1","playthrough_x",1)["pending_approval"],True,"")
print("old pending visible:",any(y["approval_id"]==o for y in P.staff.list_approvals()))
H("SWEEP 5: payout has no destination"); import inspect; from casino.payments import MockPSP; print(inspect.signature(MockPSP.payout),"| columns:",[r[1] for t in("players","payments","sweeps_redemptions","sweeps_purchases") for r in P.conn.execute(f"PRAGMA table_info({t})") if any(k in r[1] for k in("dest","account","iban","card","token","bank","method"))])
H("SWEEP 6: prod start with weak control settings"); print(Config(env="prod",allow_mock_psp=True,allow_mock_kyc=True,allow_no_geo=True,two_person=False,sweeps_only=True).startup_problems(1,0))
H("SWEEP 7: return setting exposed in play replies although 'players are not shown'"); print(P.games.play_game(sw(P),"neon-sevens",100,{},"US",coin="GC")["outcome"].get("rtp_bp"))
