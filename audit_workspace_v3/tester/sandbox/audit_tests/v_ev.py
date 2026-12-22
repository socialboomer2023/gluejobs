"""Reconciles EV3-001 with TS3-001. Real game engines, 50 x p9999 per account-day (5,250 SC staked once), 100-SC rounds, no sign-up bonus."""
import sys, math, multiprocessing as mp; from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent.parent), str(Path(__file__).resolve().parent)]
from casino import table_games as T
from rtp import one
def day(a):
    strat, i = a; staked = back = 0; n = 0; S = 10_000
    while staked < 525_000:
        s = min(S, 525_000 - staked); seeds = ("ev" + strat, f"p{i}", n); n += 1
        if strat == "hedged-roulette": p = T.play_roulette(s, {"bets": [{"type": "red", "amount": s//2}, {"type": "black", "amount": s//2}]}, seeds)[0]; st = s
        elif strat == "baccarat-banker": p = T.play_baccarat(s, {"bet": "banker"}, seeds)[0]; st = s
        else: p, st = one("blackjack", seeds, s)
        staked += st; back += p
    return strat, back - staked + 525_000 - 499_950
if __name__ == "__main__":
    N = 2000
    with mp.Pool(4) as pool:
        for strat, th in (("hedged-roulette", 36/37), ("baccarat-banker", 0.989421), ("blackjack", None)):
            r = [x[1]/100 for x in pool.imap_unordered(day, [(strat, i) for i in range(N)], 50)]; m = sum(r)/N; sd = math.sqrt(sum((x-m)**2 for x in r)/(N-1))
            print(f"{strat:16} {N} account-days: mean profit ${m:.2f}/day (+-{1.96*sd/math.sqrt(N):.2f} 95% CI) = ${m/50:.2f} per package; theory", f"${50*(105*th-99.99):.2f}/day" if th else "n/a", f"; {sum(x>0 for x in r)/N:.0%} of days in profit", flush=True)
    print("break-even game return for p9999:", 99.99/105, " p4999:", 49.99/51, " p1999:", 19.99/20)
