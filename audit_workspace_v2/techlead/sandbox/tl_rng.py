import sys, tempfile, hmac, hashlib
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
from casino.games import floats
from casino.slots import stream
# 1. pure collision check
S="seed"; pid="11111111-2222-3333-4444-555555555555"
a=floats(S,f"{pid}|k:1",0)
b=[]
g=stream(S,f"{pid}|k",1)
b=[next(g) for _ in range(8)]
print("pure collision floats==stream block0:",a==b)
# boost stream collision (slots.py:375)
g2=stream(S,f"{pid}|k:boost",7); bb=[next(g2) for _ in range(8)]
print("boost-stream alias via floats('k:boost:7', nonce0):", floats(S,f"{pid}|k:boost:7",0)==bb)
# 2. service-level
d=Path(tempfile.mkdtemp())
P=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=False,two_person=False))
def interval(c):
    return (1-0.97/c, 1-0.97/(c+0.01)) if c>1.0 else (0.0,0.03)
hits=tries=0; net=0
for i in range(60):
    p=P.register(f"E V{i}","1990-01-01","US","US-SWEEPS","TX"); pid=p["player_id"]
    r0=P.games.play_game(pid,"rocket-crash",100,{"cashout":100},"US","k:1",coin="GC")
    lo,hi=interval(r0["outcome"]["crash_point"]); c={int(lo*37),int(min(hi,.9999999)*37)}
    if len(c)>1: continue
    n=c.pop(); tries+=1
    r1=P.games.play_game(pid,"roulette",200,{"bets":[{"type":"straight","value":n,"amount":200}]},"US","k",coin="SC")
    hits+= r1["outcome"]["number"]==n
print("service-level: usable",tries,"hits",hits)
