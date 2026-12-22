"""Independent RTP work. Exact (enumeration of symbol combinations + free-spin DP) for every 5-reel line game; simulation with
95% CI for bespoke engines and table games. Run: python rtp.py <rounds>"""
import sys, itertools, math, multiprocessing as mp, time, random
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from casino import slots as S, table_games as T, games as G
from functools import lru_cache

def reel_rows(g, r):
    """joint distribution over windows after reel-local transforms -> per-row symbol dist and scatter-count dist"""
    strip = g.strips[r]; n = len(strip); rows = [dict() for _ in range(3)]; sc = {}
    exp = getattr(g, "expand_reels", ()) or ((1, 2, 3) if isinstance(g, S.DragonThrone) else ())
    for p in range(n):
        w = [strip[(p+i) % n] for i in range(3)]
        if r in exp and g.wild in w: w = [g.wild]*3
        for i in range(3): rows[i][w[i]] = rows[i].get(w[i], 0) + 1/n
        k = w.count(g.scatter); sc[k] = sc.get(k, 0) + 1/n
    return rows, sc

def exact(g):
    rr = [reel_rows(g, r) for r in range(5)]; wm = getattr(g, "wild_mult", 1)
    titan = isinstance(g, S.TitanGold)
    @lru_cache(None)
    def line_ev(line):
        ds = [rr[r][0][line[r]] for r in range(5)]; ev = 0.0
        opts = []
        for d in ds:
            o = []
            for s, p in d.items():
                if titan and s == "W": o += [("W", 2, p*.7), ("W", 3, p*.3)]
                else: o.append((s, wm if s == g.wild else 1, p))
            opts.append(o)
        for c in itertools.product(*opts):
            p = c[0][2]*c[1][2]*c[2][2]*c[3][2]*c[4][2]
            _, _, pay, m = g.line_win([x[0] for x in c], [x[1] for x in c]); ev += p*pay*m
        return ev
    cache = {}
    def key(line): return tuple(tuple(sorted(rr[r][0][line[r]].items())) for r in range(5))
    L = 0.0
    for l in g.lines:
        kk = key(l)
        if kk not in cache: cache[kk] = line_ev(tuple(l))
        L += cache[kk]
    L /= len(g.lines)
    dist = {0: 1.0}
    for _, sc in rr:
        nd = {}
        for a, p in dist.items():
            for b, q in sc.items(): nd[a+b] = nd.get(a+b, 0) + p*q
        dist = nd
    Sc = sum(p*g.scatter_pay.get(k, 0) for k, p in dist.items())
    @lru_cache(None)
    def spins(left, aw):          # expected number of further free spins
        if left == 0: return 0.0
        e = 1.0
        for k, p in dist.items():
            f = g.free_spins.get(k, 0); add = min(f, g.max_free_spins-aw) if f and aw < g.max_free_spins else 0
            e += p*spins(left-1+add, aw+add)
        return e
    sys.setrecursionlimit(10000)
    EF = 0.0
    for k, p in dist.items():
        f = min(g.free_spins.get(k, 0), g.max_free_spins); EF += p*(spins(f, f) if f else 0)
    extra = 0.0
    if titan:
        p3 = sum(p for k, p in dist.items() if k >= 3)
        extra = p3*(0.72*20+0.25*75+0.03*g.GRAND_SEED/g.GRAND_FULL_STAKE); g._p3 = p3
    return (L+Sc)*(1+g.fs_multiplier*EF)+extra, L, Sc, EF

def bj_basic(total, soft, up, n, can_double):
    u = 11 if up == "A" else 10 if up in "TJQK" else int(up)
    if soft:
        if total >= 19: return "stand"
        if total == 18:
            if can_double and u in (3,4,5,6): return "double"
            return "stand" if u in (2,7,8) or u <= 6 else "hit"
        if can_double and ((total == 17 and u in (3,4,5,6)) or (total in (15,16) and u in (4,5,6)) or (total in (13,14) and u in (5,6))): return "double"
        return "hit"
    if total >= 17: return "stand"
    if total >= 13: return "stand" if u <= 6 else "hit"
    if total == 12: return "stand" if u in (4,5,6) else "hit"
    if can_double and (total == 11 or (total == 10 and u <= 9) or (total == 9 and u in (3,4,5,6))): return "double"
    return "hit"

def one(gid, seeds, stake=10000):
    if gid in S.SLOT_GAMES: return S.SLOT_GAMES[gid].play(stake, {}, seeds)[0], stake
    if gid == "gilded-scratch": return G.play_scratch(stake, {}, seeds)[0], stake
    if gid.startswith("baccarat-"): return T.play_baccarat(stake, {"bet": gid[9:]}, seeds)[0], stake
    if gid.startswith("roulette"): return T.play_roulette(stake, {"bets": [{"type": "straight", "value": 7, "amount": stake}]}, seeds)[0], stake
    g = T.MULTI_GAMES[gid.split("+")[0]]; tot = stake
    if gid == "blackjack":
        s, v, done, pay, _ = g.start(stake, {}, seeds)
        while not done:
            t, soft = T.hand_value(s["player"]); a = bj_basic(t, soft, s["dealer"][0][0], len(s["player"]), len(s["player"]) == 2)
            s, v, done, pay, ex = g.act(s, a, {}); tot += ex
        return pay, tot
    if gid.startswith(("multihand", "pairs")):
        pr = {"hands": 3} if gid.startswith("multi") else {"hands": 1, "side": stake//2 if "+side" in gid else 0}
        st = 9999 if gid.startswith("multi") else stake; tot = st
        s, v, done, pay, _ = g.start(st, pr, seeds)
        while not done:
            h = s["hands"][s["active"]]; t, soft = T.hand_value(h["cards"]); two = len(h["cards"]) == 2; up = s["dealer"][0][0]
            a = bj_basic(t, soft, up, 2, two)
            if two and g.SURRENDER and not soft and ((t == 16 and up in "9TJQKA") or (t == 15 and up in "TJQK")): a = "surrender"
            s, v, done, pay, ex = g.act(s, a, {}); tot += ex
        return pay, tot

def rep(gid, a):
    n, sx, sx2, ss, mx = a; m = sx/n; se = math.sqrt((sx2/n-m*m)/n)
    print(f"{gid:22} n={n} return per initial stake {100*(1+m):7.3f}% +- {196*se:.3f}  (per unit wagered {100*(1+sx/ss):.3f}%)  max win {mx:.0f}x", flush=True)

def work(a):
    gid, n, w = a; sx = sx2 = 0.0; ss = 0; mx = 0
    for i in range(n):
        p, st = one(gid, (f"rtp-{gid}", f"w{w}", i)); x = p/ (9999 if gid.startswith("multi") else 10000) ; c = st/(9999 if gid.startswith("multi") else 10000)
        sx += x-c; sx2 += (x-c)**2; ss += c; mx = max(mx, x)
    return gid, n, sx, sx2, ss, mx

if __name__ == "__main__":
    N = int(sys.argv[1])
    print("== exact ==")
    for gid, g in S.SLOT_GAMES.items():
        if isinstance(g, (S.ClassicBlitz, S.DragonThrone, S.TitanGold)):
            r = exact(g); print(f"{gid:22} RTP {r[0]*100:7.3f}%  lines {r[1]*100:6.2f}%  scatter {r[2]*100:5.2f}%  E[free spins] {r[3]:.3f}")
    print("titan P(3+ orbs)", S.SLOT_GAMES["olympus-gold"]._p3)
    print("dice", {t: G.payout_for(10**6, t)*t/1e8 for t in (2, 50, 98)}, "wheel", sum(G.WHEEL)/20, "fruit-slots", (sum(G.SLOT_THREE.values())+30)/216, "peg", {k: round(T.peg_rtp(k), 5) for k in T.PEG_TABLES})
    g = T.MULTI_GAMES["gem-mines"]; from math import comb
    print("mines min/max RTP over (mines,k):", min((g.mult(m, kk)*comb(25-m, kk)/comb(25, kk), m, kk) for m in range(1, 25) for kk in range(1, 26-m)), max(g.mult(m, kk)*comb(25-m, kk)/comb(25, kk) for m in range(1, 25) for kk in range(1, 26-m)))
    print("== simulated ==", N)
    ids = ["abyss-treasure", "bingo-reels", "bingo-boost", "vault-breaker", "solar-scarab", "gilded-scratch", "baccarat-player", "baccarat-banker", "baccarat-tie", "roulette", "blackjack", "multihand-blackjack", "pairs-blackjack", "pairs-blackjack+side", "dragon-throne", "neon-sevens", "volt-zone"]
    with mp.Pool(4) as pool:
        agg = {}
        for gid, n, sx, sx2, ss, mx in pool.imap_unordered(work, [(i, N//8, w) for i in ids for w in range(8)]):
            a = agg.setdefault(gid, [0, 0., 0., 0., 0.]); a[0] += n; a[1] += sx; a[2] += sx2; a[3] += ss; a[4] = max(a[4], mx)
            if a[0] == N//8*8: rep(gid, a)
