from lib import *
import subprocess,signal
H("EV3-017 real process death (os._exit) between 'approved' and 'paying'")
for kind in ("sc","cash"):
    D=d(); code=f'''
import sys; sys.path.insert(0,{str(Path(__file__).parent)!r})
from lib import *
P=plat(Path({str(D)!r}))
if {kind!r}=="sc":
    pid=sw(P); P.admin_credit(pid,30000,"funds",operator="zed",coin="SC"); spin_all(P,pid,600); spin_all(P,pid,600)
    r=P.sweeps.redeem(pid,6000,"US","r1"); P.sweeps._pay=lambda *a:os._exit(9); P.bo_review_redemption("fin",r["redemption_id"],True)
else:
    pid=cash(P); P.payments.deposit(pid,10000,"tok_visa","AA","d"); r=P.payments.request_withdrawal(pid,4000,"AA","w1"); P.payments._payout=lambda *a:os._exit(9); P.payments.review_withdrawal(r["payment_id"],True,aml_override=True)
'''
    rc=subprocess.run([sys.executable,"-c",code]).returncode; P=plat(D); P.clock.advance(days=3)
    t,idc=("sweeps_redemptions","redemption_id") if kind=="sc" else ("payments","payment_id")
    row=P.conn.execute(f"select * from {t} where status='approved'").fetchone(); i=row[idc]
    print(kind,"exit",rc,"status",row["status"],"stuck list",sum(len(v) for v in P.bo_stuck_payments().values()),"resolve",T(P._resolve_stuck,"a","redemption" if kind=="sc" else "payment",i),"approve/reject",T(P.sweeps.review_redemption if kind=="sc" else None or P.sweeps.review_redemption,"a",i,True) if kind=="sc" else (T(P.payments.review_withdrawal,i,True),T(P.payments.review_withdrawal,i,False)),"alerts",[a["title"] for a in P.monitor.run_once()["alerts"]])
H("EV3-006 grace from request date; refund + payout")
P=plat(); pid=sw(P); P.admin_credit(pid,30000,"funds",coin="SC"); 
for _ in range(2): spin_all(P,pid,600)
r=P.sweeps.redeem(pid,6000,"US","r1"); P.clock.advance(days=2)
orig=P.psp.payout; P.psp.payout=lambda *a:(_ for _ in ()).throw(TimeoutError()); print("approve:",T(P.bo_review_redemption,"fin",r["redemption_id"],True))
b0=P.coins.balances(pid)["sc_redeemable"]
# variant 1: PSP honours cancel
P.psp.payout=orig
real=P.psp.cancel
def late(ref,dirn): P.psp._record(ref,"withdrawal",6000,"USD"); real(ref,dirn)     # provider executes between lookup and cancel; cancel reports nothing
P.psp.cancel=late
x=P.sweeps.resolve_stuck(r["redemption_id"],"a"); print("resolved 0 s after the PSP call:",x["status"],"coins returned",(P.coins.balances(pid)["sc_redeemable"]-b0)/100,"PSP also paid",P.conn.execute("select sum(amount) from psp_ledger where direction='withdrawal'").fetchone()[0]/100)
