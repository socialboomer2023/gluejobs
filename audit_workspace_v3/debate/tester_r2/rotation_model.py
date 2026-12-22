"""TS3-039 sensitivity. P(no open round at a random moment) = product over players; abandoned rounds stay open for 24 h (expire_open_rounds TTL)."""
import math
print("A. chance that rotation is possible at a random moment, N active table players each with a hand open a fraction f of the time")
print("   f:      " + "".join(f"{f:>9}" for f in (.05, .1, .25, .5, .67)))
for N in (1, 2, 5, 10, 20, 50): print(f"   N={N:<4}  " + "".join(f"{100*(1-f)**N:8.1f}%" for f in (.05, .1, .25, .5, .67)))
print("B. abandoned rounds (24 h each, Poisson): chance that none is open, by rounds a day and share abandoned")
print("   share:  " + "".join(f"{q:>10}" for q in ("0.01%", "0.1%", "1%")))
for n in (100, 1000, 10000): print(f"   {n:<6}  " + "".join(f"{100*math.exp(-n*q):9.1f}%" for q in (1e-4, 1e-3, 1e-2)))
