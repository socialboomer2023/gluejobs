from lib import *
import subprocess, threading, http.server, socketserver
H("A. disk full, space freed, service continues: are the event files still valid?")
M=TMP/"small2"; M.mkdir(exist_ok=True); subprocess.run(["mount","-t","tmpfs","-o","size=30m","tmpfs",str(M)],check=True)
try:
    P=plat(M/"data"); pid=sw(P); (M/"ballast").write_bytes(b"0"*8_000_000); n=0; err=None
    for i in range(5000):
        r=T(P.games.play_game,pid,"coin-flip",100,{"pick":"heads","note":"A"*(100000 if i<60 else 300)},"US",coin="GC")
        if isinstance(r,str): err=r; break
    print("failure:",err,"after",i,"plays"); (M/"ballast").unlink(); r=T(P.games.play_game,pid,"coin-flip",100,{"pick":"heads"},"US",coin="GC"); print("after freeing space:",r if isinstance(r,str) else r["status"]); P.wallet.flush_outbox()
    bad=0;tot=0
    for f in (M/"data/lake").rglob("*.jsonl"):
        for l in f.read_text().splitlines():
            tot+=1
            try: json.loads(l)
            except Exception: bad+=1; print("corrupt line in",f.parent.parent.name,"len",len(l))
    print("lines",tot,"corrupt",bad,"outbox left",P.conn.execute("select count(*) from outbox").fetchone()[0]); shutil.copytree(M/"data/lake",TMP/"lake_bad",dirs_exist_ok=True)
finally: subprocess.run(["umount","-l",str(M)])
H("B. slow alert webhook: does the staff health page freeze players?")
class Slow(http.server.BaseHTTPRequestHandler):
    def do_POST(s): time.sleep(30)
    def log_message(s,*a): pass
srv=socketserver.ThreadingTCPServer(("127.0.0.1",0),Slow); srv.daemon_threads=True; threading.Thread(target=srv.serve_forever,daemon=True).start()
os.environ["CASINO_ALERT_WEBHOOK"]=f"http://127.0.0.1:{srv.server_address[1]}/"
D=d(); P=plat(D,RealClock()); P.staff.create_user("vic",SPW,"viewer"); a=sw(P); P.conn.execute("UPDATE account_balances SET balance=-5 WHERE account_id=?",(f"player:{a}:sc",)); P.conn.close()
src=open(Path(__file__).parent/"t6_live.py").read().split("if __name__")[0]; exec(src)
import httpx
s=Srv(D)
try:
    c=httpx.Client(base_url=s.u,timeout=90); t=su(c,"victim"); v={"Authorization":"Bearer "+c.post("/api/staff/login",json={"username":"vic","password":SPW}).json()["token"]}
    a0=time.time(); play(c,t); print("normal play ms",round((time.time()-a0)*1000))
    time.sleep(12)  # background run has already announced the existing alerts
    db=sqlite3.connect(D/"casino.db",isolation_level=None); db.execute("UPDATE account_balances SET balance=0 WHERE account_id=?",(f"player:{a}:sc",))   # alerts clear -> RESOLVED notes
    th=threading.Thread(target=lambda:httpx.get(s.u+"/api/backoffice/health?fresh=true",headers=v,timeout=90)); th.start(); time.sleep(.3)
    a0=time.time(); r=play(httpx.Client(base_url=s.u,timeout=90),t); print("play while a viewer opens the health page s",round(time.time()-a0,2),r.status_code); th.join()
finally: s.stop()
