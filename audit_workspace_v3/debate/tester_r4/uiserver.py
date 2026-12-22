"""Throwaway localhost server for UI tests: python uiserver.py <dir> <port> <mode>   mode: sweeps | cash | pspfail"""
import sys; from pathlib import Path
sys.path[:0] = [str(Path("/home/user/gluejobs/audit_workspace_v3/tester/sandbox")), str(Path(__file__).resolve().parent)]
import uvicorn
from h import *
from casino.infra import RealClock
d, port, mode = sys.argv[1:4]
P = Platform(Path(d), clock=RealClock(), config=Config(sweeps_only=mode != "cash", two_person=False, signups_per_hour=1000))
for r in ("admin", "finance", "viewer"):
    try: P.staff.create_user("ui" + r, SP, r)
    except Exception: pass
if mode == "pspfail":
    n = {"i": 0}
    def boom(*a): raise TimeoutError("psp timeout")
    P.psp.charge = boom
uvicorn.run(create_app(P), host="127.0.0.1", port=int(port), log_level="warning")
