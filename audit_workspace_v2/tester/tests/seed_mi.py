import sys, json
from casino.platform import Config, Platform
from casino.api import RealClock
P=Platform(sys.argv[1], clock=RealClock(), config=Config(env="dev", two_person=False))
P.staff.create_user("admin1","a-long-staff-password","admin")
ids=[]
for i in range(30):
    p=P.register(f"Pl{i} Test","1990-01-01","AA","JUR-A")["player_id"]
    P.admin_credit(p, 50000, "fund it")
    w=P.payments.request_withdrawal(p, 10000, "AA", "w1")
    assert w["status"]=="held"
    ids.append((p,w["payment_id"]))
json.dump(ids, open(sys.argv[1]+"/ids.json","w"))
