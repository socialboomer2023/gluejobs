from lib import *
def legacy(prev,txn,acct,amt,seq): return hashlib.sha256(f"{prev}|{txn}|{acct}|{amt}|{seq}".encode()).hexdigest()
def forge_ledger(db, edit):
    """no key used: edit amounts then recompute the whole ledger as hv=0 and drop signed state"""
    c=sqlite3.connect(db,isolation_level=None); c.row_factory=sqlite3.Row; drop(c); edit(c)
    for (a,) in c.execute("SELECT DISTINCT account_id FROM postings").fetchall():
        prev="GENESIS"
        for r in c.execute("SELECT rowid rid,* FROM postings WHERE account_id=? ORDER BY seq",(a,)).fetchall():
            h=legacy(prev,r["txn_id"],a,r["amount"],r["seq"]); c.execute("UPDATE postings SET prev_hash=?,hash=?,hv=0 WHERE rowid=?",(prev,h,r["rid"])); prev=h
        c.execute("UPDATE account_balances SET balance=(SELECT SUM(amount) FROM postings WHERE account_id=?) WHERE account_id=?",(a,a))
    c.execute("DELETE FROM chain_heads"); c.execute("DELETE FROM ledger_meta"); c.close()
H("EV3-003 forge a deposit x1000 without the key")
D=d(); P=plat(D); pid=cash(P); P.payments.deposit(pid,10000,"tok_visa","AA","a"); P.admin_credit(pid,500,"goodwill")
def ed(c):
    t=c.execute("SELECT txn_id FROM transactions WHERE txn_type='deposit'").fetchone()[0]
    c.execute("UPDATE postings SET amount=amount*1000 WHERE txn_id=?",(t,))
forge_ledger(D/"casino.db",ed)
print("before any new start:",P.wallet.verify_chain()); P.conn.close()
import subprocess
print("create_staff --list exit:",subprocess.run([sys.executable,str(SB/"tools/create_staff.py"),"--list","--data-dir",str(D)],capture_output=True,text=True,env={**os.environ,"CASINO_ENV":"dev"}).returncode)
P=plat(D); print("after tool start:",P.wallet.verify_chain(),"trial",P.wallet.trial_balance(),"balance",P.wallet.player_balance(pid)/100,"critical alerts",[a["title"] for a in P.monitor.run_once()["alerts"] if a["severity"]=="critical"])
w=T(P.payments.request_withdrawal,pid,1000000,"AA","w1"); print("withdrawal of forged money:",w if isinstance(w,str) else (w["status"],w["hold_reason"]))
P.wallet.flush_outbox(); print("events (independent copy) still show original deposit:", "10000" in (D/"lake").joinpath("landing").glob("wallet.transaction/*/*").__next__().read_text())

H("EV3-004 erase an audit row without the key")
D=d(); P=plat(D); a=staff(P,"adm1","admin"); pid=sw(P); P.bo_credit("adm1",pid,5000,"secret credit","k1",coin="SC"); P.bo_suspend("adm1",pid,True,"test reason")
c=sqlite3.connect(D/"casino.db",isolation_level=None); c.row_factory=sqlite3.Row; drop(c)
c.execute("DELETE FROM audit_log WHERE action='credit'"); prev="GENESIS"
for r in c.execute("SELECT * FROM audit_log ORDER BY id").fetchall():
    h=hashlib.sha256(f"{prev}|{r['ts']}|{r['staff']}|{r['action']}|{r['detail']}".encode()).hexdigest(); c.execute("UPDATE audit_log SET prev_hash=?,hash=?,hv=0 WHERE id=?",(prev,h,r["id"])); prev=h
c.execute("DELETE FROM audit_head"); c.close()
print("verify at once:",P.staff.verify_audit()); P.conn.close(); P=plat(D); P.staff.audit("adm1","x",{}); print("after restart + new row:",P.staff.verify_audit(),"rows with credit:",P.conn.execute("select count(*) from audit_log where action='credit'").fetchone()[0])

H("TS3-044 delete newest rows, then normal traffic")
P=plat(); staff(P,"adm1","admin"); pid=sw(P); q=sw(P,"Other"); P.bo_credit("adm1",pid,5000,"secret credit","k1",coin="SC")
ntx=P.conn.execute("SELECT txn_id FROM transactions WHERE txn_type='staff_credit'").fetchone()[0]
c=P.conn; drop(c); 
for acct,amt in [(r["account_id"],r["amount"]) for r in c.execute("SELECT account_id,amount FROM postings WHERE txn_id=?",(ntx,)).fetchall()]: c.execute("UPDATE account_balances SET balance=balance-? WHERE account_id=?",(amt,acct))
c.execute("DELETE FROM postings WHERE txn_id=?",(ntx,)); c.execute("DELETE FROM transactions WHERE txn_id=?",(ntx,))
c.execute("DELETE FROM audit_log WHERE action='credit'")
print("right after:",P.wallet.verify_chain(),P.staff.verify_audit())
P.bo_credit("adm1",pid,700,"normal credit","k2",coin="SC"); print("after ONE ordinary credit to the same player:",P.wallet.verify_chain(),"audit",P.staff.verify_audit(),"trial",P.wallet.trial_balance())
print("audit id gap visible:",[r[0] for r in c.execute("select id from audit_log")])

H("REPLACE bypass with triggers in place")
P=plat(); pid=cash(P); P.payments.deposit(pid,10000,"tok_visa","AA","a"); c=P.conn
r=c.execute("SELECT * FROM transactions WHERE txn_type='deposit'").fetchone()
print("UPDATE:",T(c.execute,"UPDATE transactions SET created_at='2019-01-01'"))
c.execute("PRAGMA foreign_keys=OFF"); c.execute("INSERT OR REPLACE INTO transactions VALUES (?,?,?,?,?,?,?,?)",(r["txn_id"],r["idempotency_key"],r["txn_type"],r["ref_id"],r["player_id"],"JUR-B",r["currency"],"2019-01-01T00:00:00+00:00"))
print("after REPLACE:",tuple(c.execute("select jurisdiction,created_at from transactions where txn_type='deposit'").fetchone()),"verify",P.wallet.verify_chain())
r=P.staff.request_approval("credit",{"amount":1},"s","bob"); P.staff.close_approval(r["pending_approval"],"approved","amy","")
x=c.execute("SELECT * FROM approvals").fetchone(); c.execute("INSERT OR REPLACE INTO approvals VALUES (?,?,?,?,?,?,?,?,?,?)",(x[0],x[1],'{"amount":999}',"s","eve",*tuple(x)[5:7],"mallory",*tuple(x)[8:10]))
print("decided approval now:",tuple(c.execute("select payload,requested_by,decided_by from approvals").fetchone()),"verify_audit",P.staff.verify_audit())
a=c.execute("SELECT * FROM postings LIMIT 1").fetchone()
try:
    c.execute("INSERT OR REPLACE INTO postings SELECT posting_id,txn_id,account_id,amount*2,seq,prev_hash,hash,hv FROM postings LIMIT 1"); print("posting amount REPLACEd; verify catches:",P.wallet.verify_chain())
except Exception as e: print("posting",e)
H("with the key file (default location = same folder as the database)")
D=d(); P=plat(D); print(sorted(x.name for x in D.iterdir()), "key 0600:",oct((D/"ledger.key").stat().st_mode)[-3:])
H("EV3-021/TS3-021 wrong key at start")
D=d(); P=plat(D); pid=cash(P); P.payments.deposit(pid,100,"tok_visa","AA","z"); h0=P.games.server_seed_hash; P.conn.close(); (D/"ledger.key").write_text("oops"); P=T(plat,D); print("start:",P if isinstance(P,str) else "accepted"); print("verify",P.wallet.verify_chain()[:2],"seed hash matches the published one:",P.games.server_seed_hash==h0, "prod problems", Config(env="prod",allow_mock_psp=1,allow_mock_kyc=1,allow_no_geo=1).startup_problems(1))
