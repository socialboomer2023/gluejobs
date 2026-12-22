from common import *
import subprocess, socket, threading, time, httpx
p=d(); port=18993; s=subprocess.Popen([sys.executable,"srv.py",str(p),str(port)]); B=f"http://127.0.0.1:{port}"
try:
    for _ in range(100):
        try: httpx.get(B+"/healthz"); break
        except Exception: time.sleep(.1)
    c=httpx.Client(base_url=B,timeout=60); hs=[]
    for i in range(4): hs.append(c.post("/api/signup",json={"username":f"abort{i:02d}","password":"correct-horse-1","name":"A","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"}).json()["token"])
    b=json.dumps({"game_id":"coin-flip","stake":100,"coin":"GC","params":{"pick":"heads"}}).encode(); codes={}
    def ab(t):
        for _ in range(150):
            k=socket.create_connection(("127.0.0.1",port)); k.sendall(b"POST /api/play HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nAuthorization: Bearer "+t.encode()+b"\r\nContent-Length: "+str(len(b)).encode()+b"\r\n\r\n"+b); k.close()
    def ok(t):
        q=httpx.Client(base_url=B,timeout=60)
        for _ in range(150): r=q.post("/api/play",content=b,headers={"Authorization":"Bearer "+t,"content-type":"application/json"}); codes[r.status_code]=codes.get(r.status_code,0)+1
    ts=[threading.Thread(target=f,args=(t,)) for t in hs for f in(ab,ok)]; [t.start() for t in ts]; [t.join() for t in ts]; time.sleep(2)
finally: s.terminate(); s.wait()
P=plat(p); print("SWEEP 8: 600 aborted + 600 normal plays:",codes,"| rounds stored",P.conn.execute("SELECT COUNT(*) FROM game_rounds").fetchone()[0],"| chains",P.wallet.verify_chain(),"trial",P.wallet.trial_balance(),"| duplicate nonces",P.conn.execute("SELECT COUNT(*) FROM (SELECT 1 FROM game_rounds GROUP BY player_id,nonce HAVING COUNT(*)>1)").fetchone()[0])
