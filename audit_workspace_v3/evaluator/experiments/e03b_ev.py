from common import *
import statistics, math
H("mean profit over 400 independent accounts, 50 x p9999 each, hedged roulette in 100-SC spins (random server seed)")
P=plat(); prof=[]
for a in range(400):
    pid=sw(P,f"A{a}")
    for k in range(50): P.sweeps.purchase(pid,"p9999","tok_visa","US",f"b{k}")
    while not P.sweeps.overview(pid)["playthrough"]["met"]:
        s=min(100_00,P.coins.balance(pid,"SC"))//200*200
        if s<100: break
        P.games.play_game(pid,"roulette",s,{"bets":[{"type":"red","amount":s//2},{"type":"black","amount":s//2}]},"US",coin="SC")
    prof.append((P.coins.balances(pid)["sc_redeemable"]-50*9999)/100)
print("mean $%.2f  sd %.2f  min %.2f  max %.2f  accounts in profit %d/400; theory $%.2f"%(statistics.mean(prof),statistics.stdev(prof),min(prof),max(prof),sum(x>0 for x in prof),5250*36/37-4999.5))
print("standard error of the mean $%.2f"%(statistics.stdev(prof)/math.sqrt(len(prof))))
