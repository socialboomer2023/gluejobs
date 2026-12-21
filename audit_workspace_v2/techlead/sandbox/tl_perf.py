import sys, tempfile, time
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
d=Path(tempfile.mkdtemp()); P=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=False,two_person=False))
pid=P.register("P F","1990-01-01","AA","JUR-A")["player_id"]
P.payments.deposit(pid,100000,"tok_visa","AA","d0")
t=time.time(); n=0
while time.time()-t<25:
    try: P.games.play(pid,100,50,"AA",f"s{n}")
    except Exception: P.payments.deposit(pid,100000,"tok_visa","AA",f"d{n}") if False else P.admin_credit(pid,100000,"topup",idempotency_key=f"t{n}")
    n+=1
cnt=P.conn.execute("SELECT COUNT(*) FROM postings").fetchone()[0]
t=time.time(); P.wallet.verify_chain(); dt=time.time()-t
print("rounds",n,"postings",cnt,"verify_chain secs",round(dt,2),"=> per 1M postings ~",round(dt/cnt*1e6,1),"s (blocks all requests: runs under global lock via /api/backoffice/ledger)")
