import sys, tempfile, pathlib
sys.path.insert(0,'.')
from casino.platform import Platform, Config
from casino.infra import RealClock
d=pathlib.Path(tempfile.mkdtemp())
P=Platform(d, clock=RealClock(), config=Config(env="dev", sweeps_only=True))
def mk(n):
    p=P.register(n,"1990-01-01","US","US-SWEEPS","TX"); return p["player_id"]
scout,main=mk("scout"),mk("main")
# give both SC via staff credit (free SC) -- GC suffices to demonstrate
N=40
def run(pid, stake_fn, seed="x1"):
    out=[]
    for i in range(N):
        r=P.games.play_game(pid,"dice-over-under",stake_fn(i),{"target":50},"US",seed,coin="GC")
        out.append((r["nonce"], r["outcome"]["win"] if isinstance(r["outcome"],dict) else json.loads(r["outcome"])["win"], r["payout"]))
    return out
import json
s=run(scout, lambda i:100)
wins=[w for _,w,_ in s]
# main account: bet max where scout saw a win, min where loss
m=[]
for i in range(N):
    stake = 50000 if wins[i] else 100
    r=P.games.play_game(main,"dice-over-under",stake,{"target":50},"US","x1",coin="GC")
    o=r["outcome"]; m.append((o["win"],stake,r["payout"]))
print("same win sequence:", [x[0] for x in m]==wins)
net=sum(p-s_ for _,s_,p in m)
print("main net GC (minor units) over",N,"rounds:",net, " wins:",sum(wins))
print("scout net:", sum(p-100 for _,_,p in s))
print("trial balance",P.wallet.trial_balance(), P.wallet.verify_chain())
