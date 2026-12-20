import sys, tempfile, uuid, secrets
sys.path.insert(0,'.')
from casino.platform import Platform, Config
P=Platform(tempfile.mkdtemp(),config=Config(two_person=False))   # real random server seed
N=600; red=0; paid=0
for i in range(N):
    pid=P.register("Same Person","1990-01-01","US","US-SWEEPS","TX")["player_id"]
    for j in range(2):
        b=P.coins.balances(pid)
        if b["sc_locked"]<=0: break
        P.games.play_game(pid,"dice-over-under",100,{"target":2},"US",client_seed=secrets.token_hex(4),coin="SC")
    b=P.coins.balances(pid)
    if b["sc_redeemable"]>0:
        # no purchase made; redeem everything
        r=P.sweeps.redeem(pid,b["sc_redeemable"],"US",str(uuid.uuid4()))
        red+=b["sc_redeemable"]
print(f"{N} identical-identity free accounts, 2 x 1.00 SC bets on dice target 2 each (locked bonus only, 0 purchases): redeemable SC won = {red/100:.2f} (=${red/100:.2f} requested prize value; mean ${red/100/N:.3f}/account; theory ≈ $0.0.. see doc)")
print("trial_balance", P.wallet.trial_balance())
