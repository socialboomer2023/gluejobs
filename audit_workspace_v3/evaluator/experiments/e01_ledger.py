from common import *
import sqlite3
H("E1a forge player balance WITHOUT the ledger key: rewrite chains unkeyed, delete ledger_meta + heads, restart")
p=d(); P=plat(p); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); other=cash(P,"Bob"); P.payments.deposit(other,5_000,"tok_visa","AA","k")
print("clean:",P.wallet.verify_chain(),"trial",P.wallet.trial_balance())
P.conn.close()
c=sqlite3.connect(p/"casino.db",isolation_level=None); c.row_factory=sqlite3.Row      # attacker: DB write access only, never reads ledger.key
for (n,) in c.execute("SELECT name FROM sqlite_master WHERE type='trigger'").fetchall(): c.execute(f"DROP TRIGGER {n}")
txn=c.execute("SELECT txn_id FROM postings WHERE account_id=? AND seq=1",(f"player:{pid}:cash",)).fetchone()[0]
c.execute("UPDATE postings SET amount=9999000 WHERE txn_id=? AND account_id LIKE 'player:%'",(txn,)); c.execute("UPDATE postings SET amount=-9999000 WHERE txn_id=? AND account_id LIKE 'house:%'",(txn,))
for (a,) in c.execute("SELECT DISTINCT account_id FROM postings").fetchall():
    prev="GENESIS"; s=0
    for r in c.execute("SELECT rowid,* FROM postings WHERE account_id=? ORDER BY seq",(a,)).fetchall():
        h=hashlib.sha256(f"{prev}|{r['txn_id']}|{a}|{r['amount']}|{r['seq']}".encode()).hexdigest()
        c.execute("UPDATE postings SET prev_hash=?,hash=?,hv=0 WHERE rowid=?",(prev,h,r["rowid"])); prev=h; s+=r["amount"]
    c.execute("UPDATE account_balances SET balance=? WHERE account_id=?",(s,a))
c.execute("DELETE FROM chain_heads"); c.execute("DELETE FROM ledger_meta"); 
# is it seen BEFORE a restart?
from casino.wallet import verify_chains
key=(p/"ledger.key").read_text().strip().encode()
print("verify before restart (verifier has key):",verify_chains(c,key))
c.close()
P2=plat(p)
print("AFTER RESTART verify_chain:",P2.wallet.verify_chain(),"trial",P2.wallet.trial_balance(),"balance",P2.wallet.player_balance(pid))
P2.monitor._last_chain_check=0
print("monitor critical alerts:",[a["key"] for a in P2.monitor.run_once()["alerts"] if a["severity"]=="critical"])
P2.payments.deposit(other,100,"tok_visa","AA","k9"); print("after new activity:",P2.wallet.verify_chain())
H("E1b staff audit log rewrite without key: delete audit_head, no restart needed")
P=plat(two_person=False); P.staff.create_user("adm-a","a-long-staff-password","admin"); pid=cash(P); P.bo_credit("adm-a",pid,50_000,"goodwill","k1")
print("clean",P.staff.verify_audit()); drop(P)
P.conn.execute("DELETE FROM audit_log WHERE action='credit'"); prev="GENESIS"
for r in P.conn.execute("SELECT * FROM audit_log ORDER BY id").fetchall():
    h=hashlib.sha256(f"{prev}|{r['ts']}|{r['staff']}|{r['action']}|{r['detail']}".encode()).hexdigest(); P.conn.execute("UPDATE audit_log SET prev_hash=?,hash=?,hv=0 WHERE id=?",(prev,h,r["id"])); prev=h
P.conn.execute("DELETE FROM audit_head")
print("credit row erased, chain rewritten; verify_audit =",P.staff.verify_audit(), [r["action"] for r in P.staff.audit_rows()])
P.staff.audit("adm-a","login",{}); print("after further audit writes:",P.staff.verify_audit())
H("E1c fields outside the hash: created_at, jurisdiction")
P=plat(); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); drop(P)
P.conn.execute("UPDATE transactions SET created_at='2020-01-01T00:00:00+00:00', jurisdiction='JUR-B'"); print("verify:",P.wallet.verify_chain())
H("E1d monitor alerts when the audit chain is broken?")
P=plat(); P.staff.create_user("adm-a","a-long-staff-password","admin"); drop(P); P.conn.execute("DELETE FROM audit_log WHERE id=(SELECT MAX(id) FROM audit_log)")
print("verify_audit",P.staff.verify_audit(),"alerts",[a["key"] for a in P.monitor.run_once()["alerts"]])
H("E1e audit log rewrite followed by an ordinary restart (head re-created and re-signed by the app)")
import sqlite3
p=d(); P=plat(p); P.staff.create_user("adm-a","a-long-staff-password","admin"); pid=cash(P); P.bo_credit("adm-a",pid,50_000,"goodwill","k1"); drop(P)
P.conn.execute("DELETE FROM audit_log WHERE action='credit'"); prev="GENESIS"
for r in P.conn.execute("SELECT * FROM audit_log ORDER BY id").fetchall():
    h=hashlib.sha256(f"{prev}|{r['ts']}|{r['staff']}|{r['action']}|{r['detail']}".encode()).hexdigest(); P.conn.execute("UPDATE audit_log SET prev_hash=?,hash=?,hv=0 WHERE id=?",(prev,h,r["id"])); prev=h
P.conn.execute("DELETE FROM audit_head"); P.conn.close(); P2=plat(p); P2.staff.audit("adm-a","login",{}); print("after restart + new rows:",P2.staff.verify_audit(),[r["action"] for r in P2.staff.audit_rows()])
