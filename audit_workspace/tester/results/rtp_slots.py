import sys, time
sys.path.insert(0, '.')
from casino.games import GAMES, SLOT_GAMES
from casino.slots import ClassicBlitz
import math
def run(gid, n, factor=None):
    g = SLOT_GAMES[gid]; stake=1000
    tot=0; tot2=0
    t0=time.time()
    for i in range(n):
        if isinstance(g, ClassicBlitz):
            p,_ = g.play(stake, {}, ("rtp-seed", f"c{i}", i), None, 1.0 if factor is None else factor)
        else:
            p,_ = g.play(stake, {}, ("rtp-seed", f"c{i}", i), None)
        r=p/stake; tot+=r; tot2+=r*r
    m=tot/n; sd=math.sqrt(max(tot2/n-m*m,0)/n)
    return m, sd, time.time()-t0
for gid, n in [("dragon-throne",60000),("olympus-gold",60000),("abyss-treasure",60000),("bingo-reels",40000),("vault-breaker",60000),("solar-scarab",60000),("neon-sevens",60000),("cash-machine",60000),("fruit-fiesta-100",30000),("sands-of-the-sphinx",60000)]:
    try:
        m,sd,t = run(gid,n)
        print(f"{gid:22s} n={n:6d} RTP={m:.4f} ±{1.96*sd:.4f}  ({t:.0f}s)", flush=True)
    except Exception as e:
        print(gid, "ERR", repr(e)[:100])
# adjustable RTP: set to 75% and 80% equivalent factor
for f in (0.75/0.96, 0.80/0.96):
    m,sd,t = run("cash-machine", 80000, f); print(f"cash-machine factor={f:.4f} (setting {f*96:.1f}%) RTP={m:.4f} ±{1.96*sd:.4f}", flush=True)
