from lib import *
import subprocess
M=TMP/"small"; M.mkdir(exist_ok=True); subprocess.run(["mount","-t","tmpfs","-o","size=50m","tmpfs",str(M)],check=True)
try:
    P=plat(M/"data"); c=api(P); h,pid=signup(c); n=0; codes=[]
    while n<200:
        r=c.post("/api/play",headers=h,json={"game_id":"coin-flip","stake":100,"params":{"pick":"heads","note":"A"*900000},"coin":"GC"}); n+=1; codes.append(r.status_code)
        if r.status_code!=201: break
    print("plays until failure:",n,codes[-1],"disk",shutil.disk_usage(M).free,"free bytes")
    h2=T(lambda:c.post("/api/play",headers=h,json={"game_id":"coin-flip","stake":100,"params":{"pick":"heads"},"coin":"GC"}).status_code); print("normal play now:",h2,"| buy:",c.post("/api/store/purchase",headers=h,json={"package_id":"p199","idempotency_key":k()}).status_code,"| healthz",c.get("/healthz").status_code)
    print("rejects unknown options:",False,"| ledger",P.wallet.verify_chain(),P.wallet.trial_balance()); P.conn.close()
finally: subprocess.run(["umount","-l",str(M)])
