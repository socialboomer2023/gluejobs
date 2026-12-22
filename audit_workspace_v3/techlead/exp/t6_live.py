from lib import *
import subprocess, socket, threading, httpx, statistics as S
def port():
    s=socket.socket(); s.bind(("127.0.0.1",0)); p=s.getsockname()[1]; s.close(); return p
class Srv:
    def __init__(s,data,**env):
        s.p=port(); e={**os.environ,"CASINO_ENV":"dev","CASINO_DATA_DIR":str(data),**env}
        s.pr=subprocess.Popen([sys.executable,"-W","ignore","-m","uvicorn","casino.api:app","--port",str(s.p),"--log-level","warning"],cwd=SB,env=e); s.u=f"http://127.0.0.1:{s.p}"
        for _ in range(100):
            try: httpx.get(s.u+"/healthz",timeout=1); break
            except Exception: time.sleep(.1)
    def stop(s): s.pr.terminate(); s.pr.wait()
def su(c,u): return c.post("/api/signup",json=dict(username=u,password=PW,name="T P",dob="1990-01-01",state="TX",jurisdiction="US-SWEEPS")).json()["token"]
def play(c,t,**p): return c.post("/api/play",headers={"Authorization":"Bearer "+t},json={"game_id":"coin-flip","stake":100,"params":{"pick":"heads",**p},"coin":"GC"})
def measure(s,t,sec=8):
    out=[]; c=httpx.Client(base_url=s.u,timeout=60); e=time.time()+sec
    while time.time()<e:
        a=time.time(); r=play(c,t); out.append((time.time()-a)*1000); assert r.status_code==201,r.text; time.sleep(.12)
    return f"n={len(out)} median {S.median(out):.0f} ms max {max(out):.0f} ms"
def flood(s,fn,nthreads,sec):
    stop=time.time()+sec; cnt=[0]*nthreads; codes={}
    def w(i):
        c=httpx.Client(base_url=s.u,timeout=60)
        while time.time()<stop:
            try: r=fn(c)
            except Exception as e: codes[type(e).__name__]=codes.get(type(e).__name__,0)+1; continue
            r=r; cnt[i]+=1; codes[r.status_code]=codes.get(r.status_code,0)+1
    ts=[threading.Thread(target=w,args=(i,)) for i in range(nthreads)]; [x.start() for x in ts]; return ts,cnt,codes
if __name__!="__main__": raise SystemExit
s=Srv(d())
try:
    c=httpx.Client(base_url=s.u,timeout=60); v=su(c,"victim"); a=su(c,"attacker")
    H("baseline"); print(measure(s,v,4))
    for path in ("/api/config","/api/fairness","/","/healthz"):
        a0=time.time(); [c.get(path) for _ in range(40)]; print("one client", path, f"{(time.time()-a0)/40*1000:.1f} ms each", len(c.get(path).content),"bytes")
    a0=time.time(); [c.post("/api/login",json={"username":"attacker","password":PW}) for _ in range(5)]; print("one correct login", f"{(time.time()-a0)/5*1000:.0f} ms")
    for name,fn,n in (("EV3-010 repeated CORRECT logins",lambda c:c.post("/api/login",json={"username":"attacker","password":PW}),20),
                      ("unauthenticated GET /api/config",lambda c:c.get("/api/config"),20),
                      ("unauthenticated GET /api/fairness",lambda c:c.get("/api/fairness"),20),
                      ("change-password with the right password",lambda c:c.post("/api/change-password",headers={"Authorization":"Bearer "+a},json={"old_password":PW,"new_password":PW}),20)):
        ts,cnt,codes=flood(s,fn,n,9); time.sleep(.5); H(name+f" x{n} clients"); print(measure(s,v,7)); [x.join() for x in ts]; print("requests",sum(cnt),codes)
finally: s.stop()
