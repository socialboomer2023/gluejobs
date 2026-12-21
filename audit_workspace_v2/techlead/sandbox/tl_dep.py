import sys, tempfile, multiprocessing as mp
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
cfg=lambda: Config(env="dev",sweeps_only=False,two_person=False)
d=Path(tempfile.mkdtemp()); P=Platform(d,clock=RealClock(),config=cfg())
N=20; pids=[P.register(f"D{i} T","1990-01-01","AA","JUR-A")["player_id"] for i in range(N)]
lim=P.players.get(pids[0])["daily_deposit_limit"]; print("daily limit",lim)
del P
def w(pid,key,bar,out):
    Q=Platform(d,clock=RealClock(),config=cfg()); bar.wait()
    try: out.put(Q.payments.deposit(pid,lim,"tok_visa","AA",key)["status"])
    except Exception as e: out.put("ERR:"+type(e).__name__)
over=0; errs=0
for pid in pids:
    bar=mp.Barrier(2); out=mp.Queue(); ps=[mp.Process(target=w,args=(pid,f"k{i}",bar,out)) for i in range(2)]
    [p.start() for p in ps]; [p.join() for p in ps]; r=[out.get() for _ in ps]
    over+= r.count("completed")==2
print("players who deposited 2x the daily limit:",over,"of",N)
# same key concurrently
bar=mp.Barrier(2); out=mp.Queue(); pid=pids[0]
Q=Platform(d,clock=RealClock(),config=cfg())
ps=[mp.Process(target=w,args=(pids[1],"same",bar,out)) for i in range(2)]
[p.start() for p in ps]; [p.join() for p in ps]; print("same-key concurrent results:",[out.get() for _ in ps])
