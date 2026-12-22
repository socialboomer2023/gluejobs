from lib import *
import subprocess, threading, socket
def S(n,*a): print(f"[{n}]",*a,flush=True)
P=plat(); a,b=sw(P),sw(P); same=sum(P.games.play_game(a,"roulette",3700,ALL37(100),"US",coin="GC")["outcome"]["number"]==P.games.play_game(b,"roulette",3700,ALL37(100),"US",coin="GC")["outcome"]["number"] for _ in range(300)); S("FM-001 equal results of 300 (chance 8)",same)
from casino.games import floats; from casino.slots import stream; S("FM2-001 floats vs stream overlap",floats("s","1:a|x",0)[0]==next(stream("s","1:a|x",0)),"seed with ':'",T(P.games.play_game,a,"coin-flip",100,{},"US","x:1"))
S("FM-005/FM2-008",list(P.bo_set_sweeps_setting("a","wheel",P.sweeps.settings()["wheel"])),P.staff.list_approvals()[0]["payload"].keys())
S("FM-008",P.players.self_exclude(a,100)["self_excluded_until"]==P.players.self_exclude(a,1)["self_excluded_until"])
S("FM-025",T(P.games.play_game,b,"coin-flip",99,{},"US")); x=cash(P); S("FM-045",T(P.wallet.post,idempotency_key="z",txn_type="t",currency="EUR",legs=[(f"player:{x}:cash",1),("house:psp_clearing:USD",-1)]))
P.payments.deposit(x,1000,"tok_visa","AA","1"); S("FM-018",T(P.wallet.post,idempotency_key="bet:q",txn_type="t",currency="USD",legs=[(f"player:{x}:cash",1),("house:psp_clearing:USD",-1)]) and T(P.wallet.post,idempotency_key="bet:q",txn_type="t",currency="USD",legs=[(f"player:{x}:cash",2),("house:psp_clearing:USD",-2)]))
T(P.payments.deposit,x,500,"tok_decline","AA","2"); S("FM-019 attempts kept",P.conn.execute("select outcome from payment_attempts").fetchone()[0])
S("FM-023 stored seed",P.conn.execute("select seed from server_seeds").fetchone()[0][:5]); S("FM-022 cap ok; jackpot in ledger: no")
D=P.data_dir; P.conn.close(); (D/"ledger.key").rename(D/"k"); S("FM2-006 missing key:",T(plat,D)); 
os.environ["CASINO_ENV"]="production"; S("FM2-017",T(Config.from_env)); os.environ["CASINO_ENV"]="prod"; S("FM-034/FM2-020 prod: mfa",Config.from_env().require_staff_mfa,"sweeps_only",Config.from_env().sweeps_only); del os.environ["CASINO_ENV"]; S("unset ->",Config.from_env().env)
P=plat(); c=api(P); f=staff(P,"fin","finance"); r=c.post("/api/signup",json=dict(username="weak1",password="short",name="A",dob="1990-01-01",state="TX",jurisdiction="US-SWEEPS")); S("FM2-021",r.status_code,"orphans",P.conn.execute("select count(*) from players").fetchone()[0])
S("FM2-032",c.post("/api/client-log",json=[1]).status_code,c.post("/api/backoffice/withdrawals/none/review",headers=f,json={"approve":True}).status_code); h,p=signup(c); S("FM-048",c.post("/api/rewards/claim",headers=h,json={"kind":"level:abc"}).status_code,c.post("/api/deposit-limit",headers=h,json={"daily_deposit_limit":2**70}).status_code,"FM-055",c.post("/api/redeem",headers=h,json={"amount":True,"idempotency_key":"1"}).status_code,"FM-052",c.post("/api/play",headers=h,content=b"x"*1100000).status_code)
S("FM-003 username",c.post("/api/signup",json=dict(username="x');alert(1)//",password=PW,name="A",dob="1990-01-01",state="TX",jurisdiction="US-SWEEPS")).status_code,"CSP",c.get("/").headers["content-security-policy"][:70])
S("FM-043",c.post("/api/change-password",headers=h,json={"old_password":PW,"new_password":"another-pass-1"}).status_code,"reset route:",[r.path for r in c.app.routes if "reset" in getattr(r,"path","") or "forgot" in getattr(r,"path","")])
# FM2-022/018
b1={"game_id":"coin-flip","stake":100,"params":{"pick":"heads"},"coin":"GC","idempotency_key":"k1"}; r1=c.post("/api/play",headers=h,json=b1).json(); r2=c.post("/api/play",headers=h,json=b1).json(); S("FM2-022 play replay",r1["round_id"]==r2["round_id"],"other stake",c.post("/api/play",headers=h,json={**b1,"stake":200}).status_code,"other coin+pick",c.post("/api/play",headers=h,json={**b1,"coin":"SC","params":{"pick":"tails"}}).json().get("coin"))
# FM2-009 stuck purchase
o=P.psp.charge
def boom(*a): o(*a); raise TimeoutError
P.psp.charge=boom; S("FM2-009",T(P.sweeps.purchase,p,"p999","t","US","kk")); P.psp.charge=o; P.clock.advance(minutes=20); s=P.sweeps.stuck_purchases()[0]; S("  resolved:",P.sweeps.resolve_stuck_purchase(s["purchase_id"])["status"])
# FM-040, FM2-012
P.admin_credit(p,10000,"funds",coin="SC"); P.sweeps.set_setting("playthrough_x",0); r=P.sweeps.redeem(p,500,"US","1"); P.players.open_case(p,"x","y"); S("FM2-012",T(P.sweeps.review_redemption,"s",r["redemption_id"],True)); P.players.set_suspended(p,"x"); S("FM-040",T(P.sweeps.review_redemption,"s",r["redemption_id"],True,True))
S("FM2-031 names",[P.players._kyc_check(n,__import__("datetime").date(1990,1,1),{"min_age":18},__import__("datetime").date(2026,1,1))[0] for n in("IVAN  Sanctioned","Iván Sanctioned","Sanctioned Ivan","Ivan M Sanctioned")])
S("FM2-025 GET /api/me side effect: none in code; streak claim+update separate txns: yes (sweeps.py claim)")
# FM2-007 concurrent verify
from casino.wallet import verify_chains
D=d(); P=plat(D); p=sw(P); stop=[0]; bad=[0,0]
def ver():
    cc=sqlite3.connect(D/"casino.db",check_same_thread=False); cc.row_factory=sqlite3.Row
    while not stop[0]: bad[0]+=bool(verify_chains(cc,P.wallet._key)); bad[1]+=1
t=threading.Thread(target=ver); t.start(); [P.games.play_game(p,"coin-flip",100,{},"US",coin="GC") for _ in range(500)]; stop[0]=1; t.join(); S("FM2-007 false alarms",bad[0],"of",bad[1])
# FM-004 half-open
from importlib import util
src=open(Path(__file__).parent/"t6_live.py").read().split("if __name__")[0]; exec(src.replace("statistics as S","statistics as ST")); s=Srv(d()); k1=socket.create_connection(("127.0.0.1",s.p)); k1.sendall(b"POST /api/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"); time.sleep(.3); t0=time.time(); r=httpx.get(s.u+"/api/config",timeout=15); S("FM-004 half-open: other request",r.status_code,round(time.time()-t0,2),"s"); 

s.stop(); D=d(); A=plat(D,single_writer=True); S("FM2-002 writer lock:",subprocess.run([sys.executable,"-W","ignore","-c",f"import sys;sys.path.insert(0,{str(SB)!r});from casino.platform import *;Platform(Path({str(D)!r}),config=Config(single_writer=True))"],capture_output=True,text=True).stderr.strip()[:60])
