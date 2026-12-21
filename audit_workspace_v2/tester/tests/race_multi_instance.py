import json, threading, httpx, sys
D=sys.argv[1]; ids=json.load(open(D+"/data/ids.json"))
tok=httpx.post("http://127.0.0.1:8771/api/staff/login",json={"username":"admin1","password":"a-long-staff-password"}).json()["token"]
tok2=httpx.post("http://127.0.0.1:8772/api/staff/login",json={"username":"admin1","password":"a-long-staff-password"}).json()["token"]
out={}
def call(port,t,pay,approve,key):
    try:
        r=httpx.post(f"http://127.0.0.1:{port}/api/backoffice/withdrawals/{pay}/review",json={"approve":approve},headers={"Authorization":"Bearer "+t},timeout=30)
        out[key]=(r.status_code, r.json().get("status") or r.json().get("error"))
    except Exception as e: out[key]=("exc",repr(e)[:60])
ths=[]
for i,(p,pay) in enumerate(ids):
    ths.append(threading.Thread(target=call,args=(8771,tok,pay,True,(i,"approve"))))
    ths.append(threading.Thread(target=call,args=(8772,tok2,pay,False,(i,"reject"))))
for t in ths: t.start()
for t in ths: t.join()
both=sum(1 for i in range(len(ids)) if out[(i,"approve")][0]==200 and out[(i,"reject")][0]==200)
print("pairs where BOTH approve and reject returned 200:", both, "of", len(ids))
print(sorted(set(map(str,out.values()))))
