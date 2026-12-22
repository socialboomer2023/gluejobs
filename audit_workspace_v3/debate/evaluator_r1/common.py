import sys, tempfile, hashlib, json, uuid
from pathlib import Path
SB = Path("/home/user/gluejobs/audit_workspace_v3/evaluator/sandbox")
sys.path.insert(0, str(SB))
from datetime import datetime, timezone, timedelta
from casino.platform import Platform, Config
from casino.compliance import ComplianceError
from casino.infra import Clock, RealClock
TMP = Path("/tmp/claude-0/s/476878722965/scratchpad/exp"); TMP.mkdir(parents=True, exist_ok=True)
def d(): return Path(tempfile.mkdtemp(dir=TMP))
def plat(path=None, seed=None, **cfg):
    cfg.setdefault("two_person", False)
    return Platform(path or d(), server_seed=seed, config=Config(**cfg))
def sw(P, name="Pat Player", state="TX", dob="1990-01-01", ref=None): return P.register(name, dob, "US", "US-SWEEPS", state, ref)["player_id"]
def cash(P, name="Ann Cash"): return P.register(name, "1990-01-01", "AA", "JUR-A")["player_id"]
def tryit(f, *a, **k):
    try: return f(*a, **k)
    except ComplianceError as e: return f"ERR {e}"
    except SystemExit as e: return f"EXIT {e}"
    except Exception as e: return f"EXC {type(e).__name__}: {e}"
def drop(P):
    for (n,) in P.conn.execute("SELECT name FROM sqlite_master WHERE type='trigger'").fetchall(): P.conn.execute(f"DROP TRIGGER {n}")
def H(t): print(f"\n=== {t}")
