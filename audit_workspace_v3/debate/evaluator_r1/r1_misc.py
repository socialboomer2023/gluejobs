from common import *
import sqlite3, os
H("A. EV3-006: an adapter that raises on a refused cancel")
def held(P):
    pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); w=P.payments.request_withdrawal(pid,9_000,"AA","w"); P.clock.advance(days=2); rp=P.psp.payout
    P.psp.payout=lambda *a:(_ for _ in ()).throw(ConnectionError("t")); tryit(P.payments.review_withdrawal,w["payment_id"],True,True); P.psp.payout=rp; return pid,w["payment_id"]
P=plat(); pid,w=held(P); P.psp.cancel=lambda *a:(_ for _ in ()).throw(ComplianceError("psp_cancel_refused","already executing"))
print("resolve:",tryit(P.payments.resolve_stuck,w),"| status",P.payments._get(w)["status"],"| pending",P.wallet.balance(f"player:{pid}:pending_withdrawal"))
P=plat(); pid,w=held(P); print("cancel honoured:",P.payments.resolve_stuck(w)["status"],"| late payout:",tryit(P.psp.payout,9_000,"USD",w))
H("B. TS3-022: INSERT OR REPLACE with triggers in place, separate connection")
p=d(); P=plat(p,two_person=True); [P.staff.create_user(n,"a-long-staff-password","admin") for n in("adm-a","adm-b")]; pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); a=P.bo_credit("adm-a",pid,200_000,"big","x")["pending_approval"]; P.bo_decide("adm-b",a,True,"ok")
c=sqlite3.connect(p/"casino.db",isolation_level=None); c.execute("INSERT OR REPLACE INTO transactions SELECT txn_id,idempotency_key,txn_type,ref_id,player_id,'JUR-B',currency,'2019-01-01T00:00:00+00:00' FROM transactions WHERE txn_type='deposit'")
c.execute("INSERT OR REPLACE INTO approvals SELECT approval_id,kind,payload,summary,'adm-c',requested_at,status,'adm-a',decided_at,note FROM approvals")
print("chain",P.wallet.verify_chain(),"audit",P.staff.verify_audit(),dict(P.conn.execute("SELECT requested_by,decided_by FROM approvals").fetchone()),"| audit log still says:",[(r["staff"],r["action"]) for r in P.staff.audit_rows() if "approv" in r["action"]])
r=tryit(c.execute,"INSERT OR REPLACE INTO postings SELECT posting_id,txn_id,account_id,amount+1,seq,prev_hash,hash,hv FROM postings WHERE account_id=?",(f"player:{pid}:cash",)); print("amount via REPLACE detected:",P.wallet.verify_chain())
H("C. TS3-023: rollback with older signed heads")
P=plat(two_person=False); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); P.staff.audit("adm-a","login",{}); snap={t:[tuple(r) for r in P.conn.execute(f"SELECT * FROM {t}")] for t in("chain_heads","account_balances","audit_head")}; m=P.conn.execute("SELECT MAX(rowid) FROM postings").fetchone()[0]; al=P.conn.execute("SELECT MAX(id) FROM audit_log").fetchone()[0]
P.bo_credit("adm-a",pid,50_000,"goodwill","z"); drop(P); P.conn.execute("PRAGMA foreign_keys=OFF"); P.conn.execute("DELETE FROM postings WHERE rowid>?",(m,)); P.conn.execute("DELETE FROM transactions WHERE txn_id NOT IN (SELECT txn_id FROM postings)"); P.conn.execute("DELETE FROM audit_log WHERE id>?",(al,))
for t,rows in snap.items():
    P.conn.execute(f"DELETE FROM {t}"); P.conn.executemany(f"INSERT INTO {t} VALUES ({','.join('?'*len(rows[0]))})",rows)
print("chain",P.wallet.verify_chain(),"audit",P.staff.verify_audit(),"trial",P.wallet.trial_balance(),"balance",P.wallet.player_balance(pid)); P.staff.audit("x","login",{}); print("after a new audit row:",P.staff.verify_audit())
H("D. TS3-021: wrong key; and whitespace in the variable")
p=d(); P=plat(p); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); k=(p/"ledger.key").read_text(); h0=P.games.server_seed_hash; pub=P.conn.execute("SELECT seed_hash FROM server_seeds").fetchone()[0]
os.environ["CASINO_LEDGER_KEY"]=k+"\n"; Q=plat(p); print("same key + newline accepted at start; seed hash unchanged:",Q.games.server_seed_hash==pub,"| broken before writing:",len(Q.wallet.verify_chain())); Q.games.play_game(pid,"coin-flip",100,{"pick":"heads"},"AA"); del os.environ["CASINO_LEDGER_KEY"]
Q=plat(p); print("right key back: broken chains",len(Q.wallet.verify_chain()))
H("E. TS3-032: database from before the balance cache"); P=plat(); a=cash(P); P.payments.deposit(a,10_000,"tok_visa","AA","k"); P.conn.execute("DELETE FROM account_balances"); print("flagged:",P.wallet.verify_chain()); P.wallet.balance(f"player:{a}:cash"); print("after one read:",P.wallet.verify_chain())
H("F. TS3-039 + EV3-005: open round in the backup blocks the seed rotation that the restore needs")
P=plat(); pid=sw(P); P.games.play_game(pid,"gem-mines",100,{"mines":3},"US",coin="GC"); print("rotate right after a restore containing an open round:",tryit(P.games.rotate_seed))
H("G. live-traffic model: can rotation ever succeed without stopping play?"); import random
rng=random.Random(1)
for players in (5,20,50):
    # each player at a table alternates: hand open ~ 8 s, gap ~ 4 s
    free=sum(all(rng.random()>8/12 for _ in range(players)) for _ in range(200_000))/200_000; print(players,"players at table games: share of instants with no open round",free)
H("H. EV3-009/015: which paths can create an AML case in sweepstakes mode")
P=plat(sweeps_only=True); from casino.api import create_app; app=create_app(P); print("routes mentioning aml:",[r.path for r in app.routes if "aml" in getattr(r,"path","")])
H("I. TS3-010 / replay of an unconfirmed purchase through the API")
from fastapi.testclient import TestClient; c=TestClient(app); r=c.post("/api/signup",json={"username":"buyer01","password":"correct-horse-1","name":"B","dob":"1990-01-01","state":"TX"}); h={"Authorization":"Bearer "+r.json()["token"]}; rc=P.psp.charge; P.psp.charge=lambda *a:(_ for _ in ()).throw(ConnectionError("t")); b={"package_id":"p9999","idempotency_key":"k"}
x=c.post("/api/store/purchase",json=b,headers=h); y=c.post("/api/store/purchase",json=b,headers=h); print(x.status_code,x.json()["error"],"->",y.status_code,y.json()["status"],"coins",y.json()["balances"]["sc_redeemable"])
H("J. TS3-031: limit refusal event for coin purchases"); P.psp.charge=rc; P.players.set_deposit_limit(r.json()["player"]["player_id"],100); print(c.post("/api/store/purchase",json={"package_id":"p199","idempotency_key":"q"},headers=h).json()["error"],"payment.blocked topic exists:",(P.lake/"landing"/"payment.blocked").exists())
H("K. what a redemption reviewer sees"); P=plat(two_person=False); pid=sw(P); [P.sweeps.purchase(pid,"p9999","tok_visa","US",f"b{i}") for i in range(3)]; pr=P.player_profile(pid); print("deposits",pr["deposits"],"withdrawals",pr["withdrawals"],"ledger rows",len(pr["ledger"]),"cases",pr["open_aml_cases"])
