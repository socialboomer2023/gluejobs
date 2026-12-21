import sys, tempfile
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
d=Path(tempfile.mkdtemp())
P=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=False,two_person=False))
def interval(c):
    return (1-0.97/c, 1-0.97/(c+0.01)) if c>1.0 else (0.0,0.03)
tries=hits=amb=0; net=0
for i in range(120):
    p=P.register(f"E V{i}","1990-01-01","US","US-SWEEPS","TX"); pid=p["player_id"]
    # preview: rocket-crash GC at nonce 0, client_seed "k:1"
    r0=P.games.play_game(pid,"rocket-crash",100,{"cashout":100},"US","k:1",coin="GC")
    assert r0["nonce"]==0
    lo,hi=interval(r0["outcome"]["crash_point"])
    c={int(lo*37),int(min(hi,.9999999)*37)}
    if len(c)>1: amb+=1; continue
    n=c.pop(); tries+=1
    before=P.coins.balances(pid)
    r1=P.games.play_game(pid,"roulette",200,{"bets":[{"type":"straight","value":n,"amount":200}]},"US","k",coin="SC")
    after=P.coins.balances(pid)
    hits+= r1["outcome"]["number"]==n
    net+=after["sc"]-before["sc"]
print("tries",tries,"ambiguous",amb,"hits",hits,"net SC minor units",net,"last balances",after)
# control: same plays with benign seeds
ctrl=0;t=0
for i in range(120):
    p=P.register(f"C T{i}","1990-01-01","US","US-SWEEPS","TX"); pid=p["player_id"]
    r0=P.games.play_game(pid,"rocket-crash",100,{"cashout":100},"US","a",coin="GC")
    lo,hi=interval(r0["outcome"]["crash_point"]); c={int(lo*37),int(min(hi,.9999999)*37)}
    if len(c)>1: continue
    n=c.pop(); t+=1
    r1=P.games.play_game(pid,"roulette",200,{"bets":[{"type":"straight","value":n,"amount":200}]},"US","b",coin="SC")
    ctrl+= r1["outcome"]["number"]==n
print("control hits",ctrl,"/",t,"expected ~",t/37)
