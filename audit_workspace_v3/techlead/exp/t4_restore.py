from lib import *
import subprocess
D=d(); P=plat(D,RealClock()); pid=sw(P); P.admin_credit(pid,100000,"funds",coin="SC")
B=d(); r=subprocess.run([sys.executable,str(SB/"tools/backup_db.py"),"--data-dir",str(D),"--out",str(B)],capture_output=True,text=True); print(r.stdout.strip()[-20:])
seen=[P.games.play_game(pid,"roulette",3700,ALL37(100),"US",coin="SC")["outcome"]["number"] for _ in range(12)]; P.conn.close()
for f in ("casino.db-wal","casino.db-shm"): (D/f).unlink(missing_ok=True)
shutil.copy(next(B.glob("*.db")),D/"casino.db"); P=plat(D,RealClock())
bal=P.coins.balances(pid)["sc"]; got=[]
for n in seen: got.append(P.games.play_game(pid,"roulette",1000,{"bets":[{"type":"straight","value":n,"amount":1000}]},"US",coin="SC")["payout"])
print("seen",seen,"hits",sum(1 for g in got if g),"/",len(got),"gain SC",(P.coins.balances(pid)["sc"]-bal)/100,"ledger ok",P.wallet.verify_chain()==[],"warned at start:",[a["title"] for a in P.monitor.run_once()["alerts"]])
