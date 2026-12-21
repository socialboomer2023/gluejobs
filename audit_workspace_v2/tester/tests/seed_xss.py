import sys
from casino.platform import Config, Platform
from casino.api import RealClock
D=sys.argv[1]
X='<img src=x onerror="window.__xss=(window.__xss||0)+1">'
P=Platform(D, clock=RealClock(), config=Config(env="dev", two_person=True))
P.staff.create_user("adm1","a-long-staff-password","admin"); P.staff.create_user("adm2","a-long-staff-password","admin"); P.staff.create_user("fin1","a-long-staff-password","finance")
p=P.register(X+" Mallory","1990-01-01","US","US-SWEEPS","TX")
P.auth.create_user("mallory1","longenoughpw1",p["player_id"])
P.players.open_case(p["player_id"], X, X)
P.staff.audit("adm1","note",{"x":X})
P.staff.request_approval("credit",{"player_id":p["player_id"],"amount":5,"reason":X,"key":None,"coin":None}, "credit "+X, "fin1")
P.sweeps.amoe_request(p["player_id"])
P.conn.execute("UPDATE sweeps_amoe SET note=?", (X,))
P.bo_suspend("adm1", p["player_id"], True, X)
print(p["player_id"])
