"""Independent exact solution of the 'blackjack' game: one deck, dealer stands on all 17s and peeks, 3:2, double any first two, no split/surrender,
a hit to 21 ends the hand. Composition-dependent play. Then the policy is played through the REAL engine and shuffle."""
import sys, math, multiprocessing as mp; from functools import lru_cache
sys.path.insert(0, "/home/user/gluejobs/audit_workspace_v3/tester/sandbox"); sys.setrecursionlimit(10000)
FULL = (4,)*8 + (16, 4)       # index 0..7 = ranks 2..9, 8 = ten-value, 9 = ace
V = (2, 3, 4, 5, 6, 7, 8, 9, 10, 11)
def val(cs):
    t = sum(V[c] for c in cs); a = cs.count(9)
    while t > 21 and a: t -= 10; a -= 1
    return t
def rem(d, c): return d[:c] + (d[c]-1,) + d[c+1:]
def dealer(deck, up):
    """dealer final distribution given up-card, hole card not completing a blackjack; deck excludes player's cards and the up-card"""
    memo = {}
    def go(d, hard, ace):
        t = hard + 10 if ace and hard + 10 <= 21 else hard
        if t >= 17: return {min(t, 22): 1.0}
        k = (d, hard, ace)
        if k in memo: return memo[k]
        n = sum(d); o = {}
        for c in range(10):
            if d[c]:
                for r, p in go(rem(d, c), hard + (1 if c == 9 else V[c]), ace or c == 9).items(): o[r] = o.get(r, 0) + p*d[c]/n
        memo[k] = o; return o
    ban = 9 if up == 8 else 8 if up == 9 else None; hole = [(c, deck[c]) for c in range(10) if deck[c] and c != ban]; n = sum(x for _, x in hole); o = {}
    for c, x in hole:
        for r, p in go(rem(deck, c), sum(1 if z == 9 else V[z] for z in (up, c)), 9 in (up, c)).items(): o[r] = o.get(r, 0) + p*x/n
    return o
def solve_up(up):
    """returns (EV sum, extra stake sum, policy) over player deals for this up-card, weighted by probability"""
    pol = {}; memo = {}; smemo = {}
    def stand(cs):
        if cs not in smemo:
            d = rem(FULL, up)
            for c in cs: d = rem(d, c)
            t = val(cs); smemo[cs] = sum(p*(1 if r > 21 or t > r else 0 if t == r else -1) for r, p in dealer(d, up).items())
        return smemo[cs]
    def drawp(cs):
        """probability of each next card given that the hole card is not completing a blackjack"""
        d = rem(FULL, up)
        for c in cs: d = rem(d, c)
        n = sum(d); ban = 9 if up == 8 else 8 if up == 9 else None
        if ban is None: return d, [x/n for x in d]
        nh = n - d[ban]; return d, [((d[c]*(n-1-d[ban])/(n-1)/nh) if c != ban else d[c]*nh/(n-1)/nh) for c in range(10)]
    def best(cs):
        if cs in memo: return memo[cs]
        t = val(cs)
        if t > 21: return -1.0, 0.0
        if t == 21 and len(cs) > 2: return stand(cs), 0.0
        d, pr = drawp(cs); cand = [(stand(cs), 0.0, "stand")]; e = x = 0.0
        for c in range(10):
            if pr[c] > 0: a, b = best(tuple(sorted(cs+(c,)))); e += pr[c]*a; x += pr[c]*b
        cand.append((e, x, "hit"))
        if len(cs) == 2:
            e2 = sum(pr[c]*(-1.0 if val(cs+(c,)) > 21 else stand(tuple(sorted(cs+(c,))))) for c in range(10) if pr[c] > 0); cand.append((2*e2, 1.0, "double"))
        b = max(cand); pol[(cs, up)] = b[2]; memo[cs] = b[:2]; return memo[cs]
    ev = ex = tot = 0.0
    for a in range(10):
        for b in range(a, 10):
            p = 1.0; d = FULL; q = FULL[up]/52; d = rem(d, up); w = d[a]/51; d2 = rem(d, a)
            if d2[b] == 0: continue
            w *= d2[b]/50*(1 if a == b else 2); d3 = rem(d2, b); P = q*w; pbj = (d3[9]/49 if up == 8 else d3[8]/49 if up == 9 else 0.0); nat = val((a, b)) == 21; tot += P
            if nat: ev += P*((1-pbj)*1.5)
            else: e, x = best((a, b)); ev += P*(-pbj + (1-pbj)*e); ex += P*(1-pbj)*x
    return up, ev, ex, tot, pol
POL = {}
def mc(a):
    from casino import table_games as T
    w, n = a; g = T.MULTI_GAMES["blackjack"]; ix = lambda c: 9 if c[0] == "A" else 8 if c[0] in "TJQK" else int(c[0]) - 2; s1 = s2 = st = 0.0
    for i in range(n):
        s, v, done, pay, _ = g.start(1000, {}, ("bjr2", f"w{w}", i)); tot = 1000
        while not done:
            s, v, done, pay, e = g.act(s, POL[(tuple(sorted(ix(c) for c in s["player"])), ix(s["dealer"][0]))], {}); tot += e
        x = (pay-tot)/1000; s1 += x; s2 += x*x; st += tot/1000
    return n, s1, s2, st
if __name__ == "__main__":
    with mp.Pool(4) as p: R = p.map(solve_up, range(10), 1)
    ev = sum(r[1] for r in R); ex = sum(r[2] for r in R); assert abs(sum(r[3] for r in R) - 1) < 1e-12
    for r in R: POL.update(r[4])
    u = ev/(1+ex); print(f"exact: player edge {100*ev:.4f}% per initial stake, average extra stake {ex:.4f}, {100*u:.4f}% per unit wagered; return on wagering {100*(1+u):.3f}%"); print(f"105 SC played once: ${105*(1+u):.2f} - $99.99 = ${105*(1+u)-99.99:.2f} per package, ${50*(105*(1+u)-99.99):.0f} per 50", flush=True)
    with mp.Pool(4) as p: Q = p.map(mc, [(w, 250_000) for w in range(16)], 1)
    n = sum(q[0] for q in Q); m = sum(q[1] for q in Q)/n; se = math.sqrt((sum(q[2] for q in Q)/n - m*m)/n); print(f"real engine, {n:,} hands: {100*m:.3f}% +-{196*se:.3f} per initial stake, {100*sum(q[1] for q in Q)/sum(q[3] for q in Q):.3f}% per unit wagered")
