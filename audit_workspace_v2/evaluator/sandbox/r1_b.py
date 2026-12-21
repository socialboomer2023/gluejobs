import sys, tempfile, threading, time, hashlib
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
from casino.wallet import verify_chains, chain_digest
d=Path(tempfile.mkdtemp())
P=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=False))
p=P.register("A B","1990-01-01","AA","JUR-A"); pid=p["player_id"]
P.payments.deposit(pid,5000,"tok_visa","AA","d1")
c=P.conn; acct=f"player:{pid}:cash"
print("clean",P.wallet.verify_chain())
# TS2-004: downgrade
c.execute("drop trigger postings_no_update")
row=c.execute("select * from postings where account_id=? order by seq desc limit 1",(acct,)).fetchone()
newamt=999999
h=hashlib.sha256(f"{row['prev_hash']}|{row['txn_id']}|{acct}|{newamt}|{row['seq']}".encode()).hexdigest()
c.execute("update postings set amount=?,hash=?,hv=0 where posting_id=?",(newamt,h,row["posting_id"]))
print("after hv0 downgrade verify:",P.wallet.verify_chain())
# EV2-010 race
d2=Path(tempfile.mkdtemp())
Q=Platform(d2,clock=RealClock(),config=Config(env="dev",sweeps_only=False))
q=Q.register("C D","1990-01-01","AA","JUR-A"); qid=q["player_id"]
Q.payments.deposit(qid,50000,"tok_visa","AA","d1")
stop=False
def writer():
    i=0
    while not stop:
        try: Q.games.play_game(qid,"coin-flip",100,{"pick":"heads"},"AA",f"s{i}")
        except Exception as e: pass
        i+=1
t=threading.Thread(target=writer); t.start()
import sqlite3
bad=0;n=0
for _ in range(60):
    cn=sqlite3.connect(f"file:{d2/'casino.db'}?mode=ro",uri=True,timeout=10); cn.row_factory=sqlite3.Row
    b=verify_chains(cn,Q.wallet._key); n+=1; bad+= bool(b); cn.close()
stop=True; t.join()
print("false alarms",bad,"/",n,"final true verify",Q.wallet.verify_chain())
