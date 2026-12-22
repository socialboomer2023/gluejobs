from lib import *
import subprocess, threading, http.server, socketserver
H("B. slow alert webhook: does the staff health page freeze players?")
class Slow(http.server.BaseHTTPRequestHandler):
    def do_POST(s): time.sleep(30)
    def log_message(s,*a): pass
srv=socketserver.ThreadingTCPServer(("127.0.0.1",0),Slow); srv.daemon_threads=True; threading.Thread(target=srv.serve_forever,daemon=True).start()
os.environ["CASINO_ALERT_WEBHOOK"]=f"http://127.0.0.1:{srv.server_address[1]}/"
D=d(); P=plat(D,RealClock()); P.staff.create_user("vic",SPW,"viewer"); a=sw(P); P.conn.execute("UPDATE account_balances SET balance=-5 WHERE account_id=?",(f"player:{a}:gc",)); P.conn.close()
src=open(Path(__file__).parent/"t6_live.py").read().split("if __name__")[0]; exec(src)
import httpx
s=Srv(D)
try:
    c=httpx.Client(base_url=s.u,timeout=90); t=su(c,"victim"); v={"Authorization":"Bearer "+c.post("/api/staff/login",json={"username":"vic","password":SPW}).json()["token"]}
    a0=time.time(); play(c,t); print("normal play ms",round((time.time()-a0)*1000))
    time.sleep(25)  # background run has already announced the existing alerts
    db=sqlite3.connect(D/"casino.db",isolation_level=None); db.execute("UPDATE account_balances SET balance=15000000 WHERE account_id=?",(f"player:{a}:gc",))   # alerts clear -> RESOLVED notes
    hr=[]
    def hh():
        a1=time.time(); r=httpx.get(s.u+"/api/backoffice/health?fresh=true",headers=v,timeout=90); hr.append((r.status_code,round(time.time()-a1,2),[a["key"] for a in r.json().get("alerts",[])]))
    th=threading.Thread(target=hh); th.start(); time.sleep(.3)
    a0=time.time(); r=play(httpx.Client(base_url=s.u,timeout=90),t); print("play while a viewer opens the health page s",round(time.time()-a0,2),r.status_code); th.join(); print('health call',hr)
finally: s.stop()
