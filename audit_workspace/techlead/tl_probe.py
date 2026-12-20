import sys, tempfile, pathlib, json
sys.path.insert(0,'.')
from casino.platform import Platform, Config
from casino.infra import RealClock
d=pathlib.Path(tempfile.mkdtemp())
P=Platform(d, clock=RealClock(), config=Config(env="dev", sweeps_only=True, two_person=True))
# 1 single admin mints SC through unguarded 'wheel' setting
r=P.bo_set_sweeps_setting("admin1","wheel",[{"gc":0,"sc":10**9,"w":1}])
print("wheel setting applied w/o approval:", r.keys())
p=P.register("A","1990-01-01","US","US-SWEEPS","TX")["player_id"]
out=P.sweeps.claim(p,"wheel"); print("claimed", out)
print("SC balance", P.coins.balances(p)["sc"], " trial", P.wallet.trial_balance())
# unguarded: tasks, streak, amoe
for k,v in (("streak",{"gc_per_day":1,"max_days_scaling":7,"sc_every_7_days":10**9}),("amoe",{"sc":10**9})):
    print(k, "applied w/o approval:", "pending_approval" not in P.bo_set_sweeps_setting("admin1",k,v))
# guarded
print("playthrough_x ->", P.bo_set_sweeps_setting("admin1","playthrough_x",0))
# 2 self-exclusion shorten
q=P.register("B","1990-01-01","US","US-SWEEPS","TX")["player_id"]
a=P.players.self_exclude(q,3650); b=P.players.self_exclude(q,1)
print("excluded until", a["self_excluded_until"][:10], "->", b["self_excluded_until"][:10])
# 3 redemption flow of that big SC: playthrough req 1x of 1e9 SC needed
print(P.sweeps.overview(p)["playthrough"])
