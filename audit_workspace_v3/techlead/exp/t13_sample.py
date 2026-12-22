from lib import *
def S(n,*a): print(f"[{n}]",*a,flush=True)
fund=lambda P,p,a=30000:P.admin_credit(p,a,"funds",coin="SC")
def clear(P,p):
    while P.sweeps.overview(p)["playthrough"]["remaining"]: r=P.sweeps.overview(p)["playthrough"]["remaining"]; spin_all(P,p,max(3,min(400,-(-r//37))))
P=plat(); c=api(P); a=staff(P,"adm","admin"); f=staff(P,"fin","finance"); v=staff(P,"vic","viewer")
h,p=signup(c); P.bo_suspend("adm",p,True,"police request 123"); S("F09",c.get("/api/me",headers=h).json()["suspended_reason"]); h2,p2=signup(c,name="Ivan Sanctioned"); S("F09b",c.get("/api/me",headers=h2).json()["kyc_reason"])
S("F13 any allowed state accepted:",c.post("/api/signup",json=dict(username="nyer",password=PW,name="N Y",dob="1990-01-01",state="TX",jurisdiction="US-SWEEPS")).status_code,"NY typed:",c.post("/api/signup",json=dict(username="nyer2",password=PW,name="N Y",dob="1990-01-01",state="NY",jurisdiction="US-SWEEPS")).json()["error"])
S("F14",Config(env="prod",allow_mock_psp=1,allow_mock_kyc=1,allow_no_geo=1).startup_problems(1),P.sweeps.settings()["amoe"]["address"][:24])
mx=max(x["price"] for x in P.sweeps.packages()); S("F15 biggest package",mx,"threshold",P.jurisdictions["US-SWEEPS"]["aml_large_deposit_threshold"],"open_case callers in code: F51",os.popen(f"grep -rn 'open_case(' {SB}/casino/*.py | grep -v 'def ' | wc -l").read().strip())
x=cash(P); d1=P.payments.deposit(x,1000,"tok_visa","AA","K"); d2=P.payments.deposit(x,9000,"tok_visa","AA","K"); w=P.payments.request_withdrawal(x,100,"AA","K"); S("F18 same key, other amount/op returns",d2["amount"],w["direction"])
P=plat(); p=sw(P); fund(P,p); clear(P,p); r=P.sweeps.redeem(p,1000,"US","1"); P.sweeps.set_setting("redemption",{"fee_pct":10}); P.sweeps.review_redemption("s",r["redemption_id"],True); S("F19 paid USD",P.conn.execute("select amount from psp_ledger where direction='withdrawal'").fetchone()[0],"of 1000")
x=cash(P); P.payments.deposit(x,10000,"tok_visa","AA","d"); w1=P.payments.request_withdrawal(x,3000,"AA","1"); w2=P.payments.request_withdrawal(x,3000,"AA","2"); P.payments.review_withdrawal(w1["payment_id"],False); S("F20 open cases left",len(P.players.open_cases(x)),"w2 approve by finance:",T(P.payments.review_withdrawal,w2["payment_id"],True)["status"])
x=cash(P,"Rep"); cid=P.players.open_case(x,"large_deposit","x"); P.bo_resolve_aml_case("one",cid,"reported","filed"); S("F21 after 'reported' blocking cases",len(P.players.open_cases(x)))
# F22/F23/F43
P=plat(); n=0
while True:
    p=sw(P); r=P.games.play_game(p,"blackjack",100,{},"US",coin="GC"); 
    if r["status"]=="open": break
P.players.self_exclude(p,30); S("F22 excluded player doubles:",T(P.games.act,p,r["round_id"],"double",{},"US")["stake"])
p=sw(P); r=P.games.play_game(p,"gem-mines",100,{"mines":1},"US",coin="GC"); st=json.loads(P.conn.execute("select state from open_rounds where round_id=?",(r["round_id"],)).fetchone()[0]); safe=[i for i in range(25) if i not in st["mines"]]
for i in safe[:10]: o=P.games.act(p,r["round_id"],"reveal",{"cell":i},"US")
S("F71 rotation needs non-fixed seed"); P.clock.advance(hours=25); P.games.expire_open_rounds(); S("F23 cash-out value",o["outcome"]["multiplier"],"x -> paid",P.conn.execute("select payout from game_rounds where round_id=?",(r["round_id"],)).fetchone()[0])
q=sw(P); r=P.games.play_game(q,"gem-mines",100,{},"US",coin="GC"); S("F71 rotate with one open round:",T(P.games.rotate_seed)); P.clock.advance(hours=25); S("F71 after 25h:",type(T(P.games.rotate_seed)).__name__)
while True:
    p=sw(P); r=P.games.play_game(p,"blackjack",30000,{},"US",coin="GC")
    if r["status"]=="open": break
S("F43 offered",r["outcome"]["actions"],"->",T(P.games.act,p,r["round_id"],"double",{},"US"))
P=plat(); c=api(P); staff(P,"adm","admin"); codes=[c.post("/api/staff/login",json={"username":"adm","password":"wrong-password"}).status_code for _ in range(5)]; S("F25 right password after 5 wrong:",c.post("/api/staff/login",json={"username":"adm","password":SPW}).status_code)
s=P.sweeps; vv=s.settings()["vip"]; vv[0]["weekly_sc"]=10**8; s.set_setting("vip",vv); p=sw(P); S("F27 new player claims weekly SC",s.claim(p,"weekly")["sc"]/100,"vip=[1]:",T(s._validate,"vip",[1]))
P=plat(geo_header="CF-IPCountry"); c=api(P); r=c.post("/api/signup",headers={"CF-IPCountry":"KP"},json=dict(username="geoman",password=PW,name="G",dob="1990-01-01",state="TX",jurisdiction="US-SWEEPS")); hh={"Authorization":"Bearer "+r.json()["token"],"CF-IPCountry":"KP"}; S("F31 from KP signup/wheel/amoe/play:",r.status_code,c.post("/api/rewards/claim",headers=hh,json={"kind":"wheel"}).status_code,c.post("/api/amoe",headers=hh).status_code,c.post("/api/play",headers=hh,json={"game_id":"coin-flip","stake":100}).status_code)
P=plat(); p=sw(P); r=P.sweeps.amoe_request(p); P.clock.advance(days=15); S("F32",T(P.sweeps.amoe_review,"s",r["request_id"],True))
x=cash(P); P.admin_credit(x,3*10**7,"seed"); [P.games.play_game(x,"coin-flip",P.jurisdictions["JUR-A"]["max_stake"],{"pick":"heads"},"AA") for _ in range(0)]
P.payments._wagered=lambda pid:10**9; S("F34 300,000.00 withdrawal w/o review:",P.payments.request_withdrawal(x,3*10**7,"AA","big")["status"])
P=plat(); p=sw(P); P.sweeps._bs_cache=None; o={}; S("F35 cap",P.games._cap_payout(P.jurisdictions["US-SWEEPS"],2*10**7,o),o,"in /api/config:",'max_win' in json.dumps(api(P).get("/api/config").json()))
P=plat(); c=api(P); S("F41",c.post("/api/login",content='{"username":"\\ud800bc","password":"\\ud800aaaaaaaaaa"}',headers={"content-type":"application/json"}).status_code); r=c.post("/api/signup",json=dict(username="emptyn",password=PW,name="",dob="0001-01-01",state="TX",jurisdiction="US-SWEEPS")); S("F42",r.status_code,r.json()["player"]["kyc_status"])
import casino.monitor as M; from casino.games import GAMES; S("F40 two-sided checks",len(M.EXPECTED_RTP)+len(M.SHOOTERS),"of",len(GAMES)); 
staff(P,"adm","admin"); drop(P.conn); P.conn.execute("UPDATE audit_log SET staff='x' WHERE id=1"); S("F39 audit ok?",P.staff.verify_audit(),"alerts",[z["title"] for z in P.monitor.run_once()["alerts"]])
P=plat(); P.staff.create_user("adm",SPW,"admin");P.staff.create_user("adm2",SPW,"admin"); p=sw(P); q=P.bo_credit("adm",p,500000,"credit it","x",coin="SC")["pending_approval"]; P.bo_suspend("adm",p,True,"fraud"); S("F50 credited while suspended:",P.bo_decide("adm2",q,True,"")["status"])
q1=P.bo_set_sweeps_setting("adm","playthrough_x",5)["pending_approval"]; q2=P.bo_set_sweeps_setting("adm2","playthrough_x",2)["pending_approval"]; P.bo_decide("adm",q2,True,""); P.bo_decide("adm2",q1,True,""); S("F78 newer value 2 overwritten by older request:",P.sweeps.settings()["playthrough_x"])
for i in range(201): P.sweeps.amoe_request(sw(P))
S("F54 waiting",P.sweeps.summary()["amoe_waiting"],"listed",len(P.sweeps.amoe_queue()))
p=sw(P); fund(P,p); P.sweeps.set_setting("playthrough_x",0); [P.sweeps.redeem(p,1,"US",k()) for _ in range(200)]; z=sw(P); fund(P,z); rr=P.sweeps.redeem(z,5000,"US","1"); S("F55 honest request listed:",rr["redemption_id"] in [y["redemption_id"] for y in P.sweeps.redemption_queue("open")])
P.sweeps.set_setting("amoe",{"address":"1 Real St","sc":700}); S("F57",{k_:P.sweeps.set_setting("amoe",{"per_day":2})["amoe"][k_] for k_ in("address","sc")})
S("F58",Config(env="prod",two_person=False,allow_mock_psp=1,allow_mock_kyc=1,allow_no_geo=1).startup_problems(1)); S("F59",P.games.play_game(sw(P),"neon-sevens",100,{},"US",coin="GC")["outcome"].get("rtp_bp"))
S("F56 payout signature",P.psp.payout.__code__.co_varnames[1:4])
# F65 rollback with old heads
D=d(); P=plat(D); x=cash(P); P.payments.deposit(x,1000,"tok_visa","AA","1"); snap=TMP/("s"+k()); P.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)"); shutil.copy(D/"casino.db",snap); P.payments.deposit(x,2000,"tok_visa","AA","2"); P.conn.close(); [ (D/n).unlink(missing_ok=True) for n in ("casino.db-wal","casino.db-shm")]; shutil.copy(snap,D/"casino.db"); P=plat(D); S("F65 whole-file rollback verifies:",P.wallet.verify_chain()==[])
# F76
P=plat(); p=sw(P); fund(P,p); P.sweeps.set_setting("playthrough_x",0); r=P.sweeps.redeem(p,1000,"US","1"); old=P.staff.audit; P.staff.audit=lambda *a:(_ for _ in ()).throw(sqlite3.OperationalError("locked")); T(P.bo_review_redemption,"fin",r["redemption_id"],True); P.staff.audit=old; S("F76 status",P.sweeps.get_redemption(r["redemption_id"])["status"],"audit rows",P.conn.execute("select count(*) from audit_log where action='redemption_approved'").fetchone()[0])
# F77
D=d(); P=plat(D); c=api(P); r=c.post("/api/signup",json=dict(username="oldcash",password=PW,name="Old Cash",dob="1990-01-01",jurisdiction="JUR-A")); hh={"Authorization":"Bearer "+r.json()["token"]}; P.conn.close(); P=plat(D,sweeps_only=True); c=api(P); S("F77 deposit in sweeps_only:",c.post("/api/deposit",headers=hh,json={"amount":1000,"idempotency_key":"1"}).status_code)
S("F73 constraints: negative redemption row accepted:",T(P.conn.execute,"INSERT INTO sweeps_redemptions (redemption_id,player_id,amount,status,created_at) VALUES ('x','nobody',-5,'nonsense','z')").rowcount)
# F62
P=plat(); tot=0; N=400
for i in range(N):
    p=sw(P)
    for _ in range(1): P.games.play_game(p,"roulette",200,{"bets":[{"type":"straight","value":7,"amount":200}]},"US",coin="SC")
    tot+=P.coins.balances(p)["sc_redeemable"]
S("F62 redeemable SC per fresh account, single number",round(tot/N/100,2),"theory",round(200*(36/37-1/37)/100,2))
# F33 
D=d(); A=plat(D); B=plat(D); import threading; bar=threading.Barrier(2)
def w(X): 
    X.conn.execute("PRAGMA busy_timeout=9999"); bar.wait(); [X.staff.audit("s","a",{}) for _ in range(150)]
ts=[threading.Thread(target=w,args=(X,)) for X in (A,B)]; [t.start() for t in ts]; [t.join() for t in ts]; S("F33 audit ok after two writers:",A.staff.verify_audit())
# F68
D=d(); P=plat(D); p=cash(P); P.payments.deposit(p,1000,"tok_visa","AA","1"); P.conn.execute("DROP TABLE account_balances"); P.conn.close(); P=plat(D); S("F68 after upgrade:",len(P.wallet.verify_chain()),"accounts flagged")
