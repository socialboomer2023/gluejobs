from common import *
import subprocess, time, threading, httpx, statistics, socket, os
p=d(); port=18977; srv=subprocess.Popen([sys.executable,"srv.py",str(p),str(port)]); B=f"http://127.0.0.1:{port}"
try:
    for _ in range(100):
        try: httpx.get(B+"/healthz"); break
        except Exception: time.sleep(.1)
    c=httpx.Client(base_url=B,timeout=60); su=lambda u:{"Authorization":"Bearer "+c.post("/api/signup",json={"username":u,"password":"correct-horse-1","name":"A B","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"}).json()["token"]}
    h=su("victim01"); su("attack01")
    def shots(n=80):
        L=[]
        for _ in range(n): t=time.perf_counter(); r=c.post("/api/play",json={"game_id":"reef-blaster","stake":100,"coin":"GC","params":{"target":"clownfish"}},headers=h); L.append((time.perf_counter()-t)*1000); assert r.status_code==201,r.text
        L.sort(); return f"p50 {L[len(L)//2]:.0f} ms p95 {L[int(len(L)*.95)]:.0f} ms max {L[-1]:.0f} ms"
    H("E11d live: play latency, baseline vs one attacker account logging in repeatedly (20 connections)"); print("baseline   ",shots())
    stop=False; n=[0]; codes={}
    def flood():
        cc=httpx.Client(base_url=B,timeout=60)
        while not stop:
            r=cc.post("/api/login",json={"username":"attack01","password":"correct-horse-1"}); n[0]+=1; codes[r.status_code]=codes.get(r.status_code,0)+1
    ts=[threading.Thread(target=flood) for _ in range(20)]; [t.start() for t in ts]; time.sleep(1); t0=time.time(); print("under flood",shots(25),"| logins accepted",codes,f"{n[0]/(time.time()-t0+1):.1f}/s"); stop=True; [t.join() for t in ts]
    H("single-writer lock: second server on the same folder"); r=subprocess.run([sys.executable,"srv.py",str(p),str(port+1)],capture_output=True,text=True,timeout=30); print("exit",r.returncode,(r.stderr.strip().splitlines() or [""])[-1][:140])
    H("staff tool ignores the lock while the server runs"); r=subprocess.run([sys.executable,str(SB/"tools/create_staff.py"),"--data-dir",str(p),"--list"],capture_output=True,text=True); print("exit",r.returncode,r.stdout.strip().splitlines()[0][:60])
    H("security headers"); r=httpx.get(B+"/"); print({k:v[:70] for k,v in r.headers.items() if k.startswith(("content-sec","x-","strict","referrer"))}); 
    r=httpx.post(B+"/api/login",content=b"x"*1_100_000); print("413 has headers:",r.status_code,"x-content-type-options" in r.headers)
finally: srv.terminate(); srv.wait()
H("E17 audit chain fork: tool process and server process audit at the same time")
import multiprocessing as mp
def w(path,name,n):
    P=Platform(Path(path),clock=RealClock(),config=Config(two_person=False))
    for i in range(n):
        try: P.staff.audit(name,"x",{"i":i})
        except Exception as e: pass
if True:
    p=d(); P=plat(p); print("clean",P.staff.verify_audit()); ps=[mp.Process(target=w,args=(str(p),f"p{i}",300)) for i in range(2)]; [x.start() for x in ps]; [x.join() for x in ps]; print("after 2x300 concurrent writes: verify_audit",P.staff.verify_audit(),"rows",P.conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0],"rows whose prev_hash is a duplicate",P.conn.execute("SELECT COUNT(*)-COUNT(DISTINCT prev_hash) FROM audit_log").fetchone()[0])
