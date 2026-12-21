import sys, time, uvicorn
from pathlib import Path
from casino.platform import Config, Platform
from casino.api import create_app, RealClock
P = Platform(Path(sys.argv[1]), clock=RealClock(), config=Config(env="dev", two_person=False))
orig = P.psp.payout
def slow(*a, **k):
    time.sleep(3); return orig(*a, **k)
P.psp.payout = slow          # test instrumentation only: makes the in-flight window observable
uvicorn.run(create_app(P), host="127.0.0.1", port=8781, log_level="warning")
