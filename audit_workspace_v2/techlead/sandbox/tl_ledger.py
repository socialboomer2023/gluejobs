import sys, tempfile, hashlib, os, sqlite3, shutil, json
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
from casino.wallet import verify_chains, chain_digest
def mk(**kw):
    d=Path(tempfile.mkdtemp())
    P=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=False,two_person=False,**kw))
    return d,P
def seeded():
    d,P=mk()
    p=P.register("Al Ice","1990-01-01","AA","JUR-A"); pid=p["player_id"]
    P.payments.deposit(pid,50000,"tok_visa","AA","k1")
    for i in range(5): P.games.play(pid,100,50,"AA",f"s{i}")
    return d,P,pid
d,P,pid=seeded()
print("baseline verify:",P.wallet.verify_chain(), "trial", P.wallet.trial_balance())
c=P.conn
# 1. triggers
try: c.execute("UPDATE postings SET amount=amount+1"); print("trigger FAIL")
except Exception as e: print("append-only trigger:",e)
# 2. TS2-004 downgrade: drop triggers, rewrite the player's cash deposit to 5,000,000 and convert chain to hv0 unkeyed
acct=f"player:{pid}:cash"
for t in ("postings_no_update","postings_no_delete","transactions_no_update"): c.execute(f"DROP TRIGGER {t}")
rows=c.execute("SELECT * FROM postings WHERE account_id=? ORDER BY seq",(acct,)).fetchall()
prev="GENESIS"
first=True
for r in rows:
    amt=r["amount"]*100 if first else r["amount"]
    first=False
    h=chain_digest(None,0,prev,r["txn_id"],acct,amt,r["seq"],())
    c.execute("UPDATE postings SET amount=?,prev_hash=?,hash=?,hv=0 WHERE posting_id=?",(amt,prev,h,r["posting_id"]))
    prev=h
c.execute("UPDATE account_balances SET balance=(SELECT SUM(amount) FROM postings WHERE account_id=?) WHERE account_id=?",(acct,acct))
print("after hv=0 downgrade rewrite, verify_chain:",P.wallet.verify_chain(),"(empty list = undetected)")
print("trial_balance:",P.wallet.trial_balance(),"  <- nonzero because counter-leg not rewritten; attacker must also rewrite clearing leg")
# 3. same but also rewrite counter-leg in house:psp_clearing -> balanced

# 4. EV2-009 cache inflation; tail truncation of keyed chain; all-postings-deleted
d,P,pid=seeded(); c=P.conn; acct=f"player:{pid}:cash"
c.execute("UPDATE account_balances SET balance=balance+5000000 WHERE account_id=?",(acct,))
print("cache inflated; verify_chain:",P.wallet.verify_chain(),"; player balance now",P.wallet.player_balance(pid))
try:
    r=P.payments.request_withdrawal(pid,4000000,"AA","wk1"); print("withdrawal of 40,000 accepted vs real balance ->",r["status"])
except Exception as e: print("withdrawal refused",e)
print("monitor drift alert would fire:", [a["key"] for a in P.monitor.run_once()["alerts"]])
# 5. key regenerated silently
d,P,pid=seeded(); d2=d
active_hash=P.games.server_seed_hash
(d/"ledger.key").unlink()
P2=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=False,two_person=False))
print("key regenerated silently; startup OK. ledger broken accounts:",len(P2.wallet.verify_chain()),
      "| committed seed hash changed:",active_hash!=P2.games.server_seed_hash,
      "| stored seed_hash row vs active:", P2.conn.execute("SELECT seed_hash FROM server_seeds ORDER BY seed_id DESC LIMIT 1").fetchone()[0]==P2.games.server_seed_hash)
r=P2.games.play(pid,100,50,"AA","x"); print("play still works with new key; new-chain rows hv:",P2.conn.execute("SELECT hv,COUNT(*) FROM postings GROUP BY hv").fetchall()[0:3] and [tuple(x) for x in P2.conn.execute("SELECT hv,COUNT(*) FROM postings GROUP BY hv").fetchall()])
