"""First look at a shared blind spot: chi-square of real HMAC outputs per game mapping. p should not be extreme."""
import sys, math, multiprocessing as mp, collections; sys.path.insert(0, "/home/user/gluejobs/audit_workspace_v3/tester/sandbox")
from casino import games as G, table_games as T
from casino.slots import stream
SEED = sys.argv[1]; PER = int(sys.argv[2])
def w(a):
    k, n = a; c = [collections.Counter() for _ in range(5)]; prev = None
    for i in range(n):
        s = (SEED, f"36:player{k}|demo", i); x = int(next(stream(*s))*37); c[0][x] += 1; c[1][int(G.roll(*s))] += 1; f = G.floats(*s); c[2][int(f[0]*20)] += 1; d = T.shuffled_deck(stream(*s)); c[3][d[0]] += 1
        if prev is not None: c[4][(prev, x)] += 1
        prev = x
    return c
def p_val(x, df): z = ((x/df)**(1/3) - (1-2/(9*df)))/math.sqrt(2/(9*df)); return 0.5*math.erfc(z/math.sqrt(2))
with mp.Pool(4) as p: R = p.map(w, [(k, PER) for k in range(16)])
for j, (nm, cells) in enumerate((("roulette number", 37), ("dice (100 bins)", 100), ("wheel segment", 20), ("first card", 52), ("consecutive roulette pair", 1369))):
    c = sum((r[j] for r in R), collections.Counter()); n = sum(c.values()); e = n/cells; x = sum((v-e)**2/e for v in c.values()) + (cells-len(c))*e; print(f"{nm:26} n={n:,} chi2={x:.1f} df={cells-1} p={p_val(x, cells-1):.3f}")
