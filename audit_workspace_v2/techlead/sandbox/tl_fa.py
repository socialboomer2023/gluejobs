import sys, tempfile, threading, time, sqlite3
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
from casino.wallet import verify_chains
d=Path(tempfile.mkdtemp()); P=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=False,two_person=False))
pid=P.register("F A","1990-01-01","AA","JUR-A")["player_id"]
P.payments.deposit(pid,100000,"tok_visa","AA","d")
stop=False; plays=[0]
def writer():
    n=0
    while not stop:
        try: P.games.play(pid,100,50,"AA",f"s{n}"); plays[0]+=1
        except Exception: P.admin_credit(pid,100000,"topup",idempotency_key=f"t{n}")
        n+=1; time.sleep(0.02)   # ~ up to 50 plays/s
t=threading.Thread(target=writer); t.start()
time.sleep(0.5)
bad=runs=0; t0=time.time()
while time.time()-t0<15:
    c=sqlite3.connect(f"file:{d/'casino.db'}?mode=ro",uri=True,timeout=10); c.row_factory=sqlite3.Row
    r=verify_chains(c,P.wallet._key); c.close(); runs+=1; bad+= bool(r)
stop=True; t.join()
print(f"monitor-style verification runs {runs}, FALSE 'broken chain' results {bad} while ~{plays[0]/15:.0f} plays/s on an untampered ledger; in-process verify after: {P.wallet.verify_chain()}")
