from lib import *
import subprocess
H("does a new seed after a restore stop the replay?")
D=d(); P=plat(D,RealClock()); pid=sw(P); P.admin_credit(pid,100000,"funds",coin="SC"); B=d(); subprocess.run([sys.executable,str(SB/"tools/backup_db.py"),"--data-dir",str(D),"--out",str(B)],capture_output=True)
seen=[P.games.play_game(pid,"roulette",3700,ALL37(100),"US",coin="SC")["outcome"]["number"] for _ in range(20)]; P.conn.close()
for f in ("casino.db-wal","casino.db-shm"): (D/f).unlink(missing_ok=True)
shutil.copy(next(B.glob("*.db")),D/"casino.db"); P=plat(D,RealClock()); P.games.rotate_seed()
now=[P.games.play_game(pid,"roulette",3700,ALL37(100),"US",coin="SC")["outcome"]["number"] for _ in range(20)]; print("same results after rotation:",sum(a==b for a,b in zip(seen,now)),"of 20 (chance: about 0.5)")
H("backup tool in a folder with '#'")
D=TMP/("C# x"+k()[:4]); D.mkdir(); P=plat(D); sw(P); r=subprocess.run([sys.executable,str(SB/"tools/backup_db.py"),"--data-dir",str(D),"--out",str(d())],capture_output=True,text=True); print("exit",r.returncode,(r.stdout+r.stderr).strip().splitlines()[0][:160])
b=[x for x in r.stdout.split() if x.endswith(".db")]
if b: print("tables in the 'successful' backup:",sqlite3.connect(b[0]).execute("select count(*) from sqlite_master").fetchone()[0])
