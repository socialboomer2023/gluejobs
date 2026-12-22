from lib import *
import subprocess
H("A. folder name with '#': monitor's read-only URI")
D=TMP/("C# casino"+k()[:4]); D.mkdir(); P=plat(D); sw(P); print("run_once:",T(P.monitor.run_once) if not isinstance(T(P.monitor.run_once),dict) else "ok"); c=api(P); v=staff(P,"vic","viewer")
print("summary page",c.get("/api/backoffice/summary",headers=v).status_code,"health page",c.get("/api/backoffice/health",headers=v).status_code)
D2=TMP/("a%20b"+k()[:4]); D2.mkdir(); P=plat(D2); print("percent-20 folder:",T(P.monitor.run_once) if isinstance(T(P.monitor.run_once),str) else "ok")
H("B. dice: winning bet that loses money")
for t in (2,50,96,97,98): 
    from casino.games import payout_for
    p=payout_for(100,t); print("target",t,"win pays",p,"on 100; RTP",round(p/100*t/100,4))
H("C. tax base: per-game floor at zero")
print("game A GGR +100,000, game B GGR -80,000, 20% rate: per-game tax",int(max(100000,0)*.2)+int(max(-80000,0)*.2),"vs tax on net",int(20000*.2))
H("D. jackpot pool vs ledger"); P=plat(); pid=sw(P); P.admin_credit(pid,10**7,"funds",coin="SC")
for _ in range(50): P.games.play_game(pid,"olympus-gold",50000,{},"US",coin="SC")
print("pool promised SC",P.games.jackpots("SC")["olympus-gold"]["pool"]/100,"ledger accounts mentioning jackpot:",P.conn.execute("select count(*) from accounts where account_id like '%jackpot%'").fetchone()[0], "liability reported", P.sweeps.summary()["sc_liability"]/100)
H("E. redemptions waiting: is staff alerted?"); P=plat(); pid=sw(P); P.admin_credit(pid,30000,"funds",coin="SC"); spin_all(P,pid,600); spin_all(P,pid,300); print(P.sweeps.redeem(pid,1000,"US","1")["status"]); P.clock.advance(days=30); print("alerts after 30 days waiting:",[a["title"] for a in P.monitor.run_once()["alerts"]])
H("F. raise deposit limit: any ceiling?"); P.players.set_deposit_limit(pid,10**12); P.clock.advance(hours=25); print("daily limit now USD",P.players.get(pid)["daily_deposit_limit"]/100)
H("G. staff password reset / disable: audited name, enrol MFA; disabled staff's pending requests"); P.staff.create_user("adm",SPW,"admin");P.staff.create_user("adm2",SPW,"admin")
a=P.bo_credit("adm",pid,900000,"leaver credit","x",coin="SC")["pending_approval"]; P.staff.set_active("adm",False); print("request by a DISABLED admin still approvable:",T(P.bo_decide,"adm2",a,True,"")["status"])
H("H. KYC-rejected (sanctions) account"); c=api(P); h,p=signup(c,name="Ivan Sanctioned"); me=c.get("/api/me",headers=h).json(); print(me["kyc_status"],"holds",me["sweeps"]["balances"]["sc"]/100,"SC",me["sweeps"]["balances"]["gc"]/100,"GC")
H("I. retroactive playthrough change"); P=plat(); pid=sw(P); P.sweeps.purchase(pid,"p9999","t","US","1"); 
while P.sweeps.overview(pid)["playthrough"]["remaining"]: spin_all(P,pid,100)
print("met:",P.sweeps.overview(pid)["playthrough"]["met"]); P.sweeps.set_setting("playthrough_x",3); o=P.sweeps.overview(pid)["playthrough"]; print("after operator changes 1x to 3x, old coins need",o["remaining"]/100,"more")
H("J. rtp change mid-notice / two writers on the config: skip")
H("K. multi-process: tool with stale in-memory rtp"); D=d(); A=plat(D); B=plat(D); A.games.set_rtp("reef-blaster",7500,"x"); print("A",A.games.rtp_bp("reef-blaster"),"B",B.games.rtp_bp("reef-blaster"))
H("L. RNG message vs independent verifier + ranges")
P=plat(); pid=sw(P); r=P.games.play_game(pid,"roulette",3700,ALL37(100),"US",client_seed="abc",coin="GC"); ent=f"{len(pid)}:{pid}|abc"
m=f"v2|stream|{len(ent)}:{ent}|{r['nonce']}|0"; x=int(hmac.new(P.games.server_seed.encode(),m.encode(),hashlib.sha256).hexdigest()[:8],16)/2**32; print("independent number",int(x*37),"server",r["outcome"]["number"])
out=subprocess.run([sys.executable,str(SB/"tools/verify_round.py"),"--seed",P.games.server_seed,"--player-id",pid,"--client-seed","abc","--nonce",str(r["nonce"]),"--purpose","stream","--count","1"],capture_output=True,text=True).stdout.split("[")[1]; print("verify_round tool:",int(float(out.strip(" ]\n"))*37))
from casino import rng; import itertools,collections
msgs=collections.Counter(rng.message(p,e,n,b) for p in rng.PURPOSES for e in ("1:a|","1:a|1","1:a|1|0","2:ab|","3:a|1|x","") for n in (0,1,10,11) for b in (None,0,1,10,11)); print("messages",len(msgs),"collisions",sum(v>1 for v in msgs.values()))
from casino.slots import stream
N=370000; g=[]; 
for n in range(N): g.append(int(next(stream("tl-seed","36:x|demo",n))*37))
ct=collections.Counter(g); chi=sum((ct[i]-N/37)**2/(N/37) for i in range(37)); ser=collections.Counter(zip(g,g[1:])); chi2=sum((ser[(i,j)]-N/1369)**2/(N/1369) for i in range(37) for j in range(37)); print("roulette chi2",round(chi,1),"df 36 (95%: 51.0); serial chi2",round(chi2,1),"df ~1332 (95%: ~1418)")
H("M. EV3-012: published paytable vs actual at 75%"); P=plat(); c=api(P); s0=json.dumps(c.get("/api/config").json()["slots"],sort_keys=True); [P.games.set_rtp("@slots",7500,"x","y")]; s1=json.dumps(c.get("/api/config").json()["slots"],sort_keys=True); print("paytable identical after cut to 75%:",s0==s1)
from casino.games import play_scratch
o=None
for n in range(400):
    a,oa=play_scratch(10000,{},("s","e",n),1.0); b,ob=play_scratch(10000,{},("s","e",n),7500/9600)
    if a: print("scratch shows",ob["multiplier"],"x stake 100.00, pays",b/100); break
H("N. double-click credit (server side): two keys = two credits"); f=staff(P,"fin","finance"); h,p=signup(c); print([c.post("/api/backoffice/credit",headers=f,json={"player":p,"amount":100,"reason":"test","idempotency_key":z,"coin":"SC"}).status_code for z in("1","2")],"locked+free SC",P.coins.balances(p)["sc"]/100)
