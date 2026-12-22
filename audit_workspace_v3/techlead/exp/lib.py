import sys, tempfile, uuid, os, json, hashlib, hmac, sqlite3, time, shutil
from pathlib import Path
SB = Path(__file__).resolve().parent.parent / "sandbox"
sys.path.insert(0, str(SB))
from casino.platform import Platform, Config
from casino.compliance import ComplianceError
from casino.infra import Clock, RealClock
TMP = Path("/tmp/claude-0/s/476878722965/scratchpad/tl"); TMP.mkdir(parents=True, exist_ok=True)
SPW="staff-password-123"; PW="player-pass-123"
def d(): return Path(tempfile.mkdtemp(dir=TMP))
def plat(path=None, clock=None, seed=None, **c):
    k=dict(two_person=True, sweeps_only=False, signups_per_hour=10**6, plays_per_minute=10**8, money_ops_per_minute=10**7); k.update(c)
    return Platform(path or d(), clock=clock, server_seed=seed, config=Config(**k))
def sw(P, name="Pat Player", st="TX", dob="1990-01-01", ref=None): return P.register(name,dob,"US","US-SWEEPS",st,ref)["player_id"]
def cash(P, name="Ann"): return P.register(name,"1990-01-01","AA","JUR-A")["player_id"]
def k(): return uuid.uuid4().hex
def T(f,*a,**kw):
    try: return f(*a,**kw)
    except ComplianceError as e: return f"ERR {e.code}"
    except SystemExit as e: return f"EXIT {str(e)[:90]}"
    except Exception as e: return f"EXC {type(e).__name__}: {str(e)[:90]}"
def H(t): print("\n=== "+t, flush=True)
def drop(c):
    for (n,) in c.execute("SELECT name FROM sqlite_master WHERE type='trigger'").fetchall(): c.execute(f"DROP TRIGGER {n}")
def api(P):
    from fastapi.testclient import TestClient
    from casino.api import create_app
    return TestClient(create_app(P), raise_server_exceptions=False)
def signup(c,u=None,**kw):
    b=dict(username=u or "u"+k()[:9],password=PW,name="Test Person",dob="1990-01-01",state="TX",jurisdiction="US-SWEEPS"); b.update(kw)
    r=c.post("/api/signup",json=b); assert r.status_code==201, r.text
    return {"Authorization":"Bearer "+r.json()["token"]}, r.json()["player"]["player_id"]
def staff(P,u,role):
    if not P.conn.execute("SELECT 1 FROM staff_users WHERE username=?",(u,)).fetchone(): P.staff.create_user(u,SPW,role)
    return {"Authorization":"Bearer "+P.staff.login(u,SPW)["token"]}
ALL37=lambda each:{"bets":[{"type":"straight","value":n,"amount":each} for n in range(37)]}
def spin_all(P,pid,each,coin="SC"): return P.games.play_game(pid,"roulette",each*37,ALL37(each),"US",coin=coin)
