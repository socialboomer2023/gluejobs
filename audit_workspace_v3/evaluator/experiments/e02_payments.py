from common import *
H("E2a crash between held->approved and approved->paying (withdrawal)")
P=plat(); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); w=P.payments.request_withdrawal(pid,9_000,"AA","w")
real=P.payments._payout
def crash(x): raise KeyboardInterrupt("process killed")
P.payments._payout=crash
try: P.payments.review_withdrawal(w["payment_id"],True,aml_override=True,staff="fin")
except KeyboardInterrupt: pass
P.payments._payout=real; P.clock.advance(days=3)
print("status:",P.payments._get(w["payment_id"])["status"],"pending acct:",P.wallet.balance(f"player:{pid}:pending_withdrawal"))
print("stuck list:",P.bo_stuck_payments()); print("resolve:",tryit(P.bo_resolve_stuck,"adm","payment",w["payment_id"])); print("review approve:",tryit(P.payments.review_withdrawal,w["payment_id"],True,True)); print("reject:",tryit(P.payments.review_withdrawal,w["payment_id"],False))
print("client retry same key:",P.payments.request_withdrawal(pid,9_000,"AA","w")["status"]); P.conn.execute("UPDATE payments SET created_at='2020-01-01T00:00:00+00:00'")
print("monitor:",[a["key"] for a in P.monitor.run_once()["alerts"]])
H("E2b same for redemption")
P=plat(); pid=sw(P)
with P.wallet.atomic(): P.coins.issue(pid,"SC",10_00,key="g",txn_type="reward",counts_toward_playthrough=False)
rid=P.sweeps.redeem(pid,5_00,"US","r")["redemption_id"]; real=P.sweeps._pay
def crash2(*a): raise KeyboardInterrupt
P.sweeps._pay=crash2
try: P.sweeps.review_redemption("fin",rid,True)
except KeyboardInterrupt: pass
P.sweeps._pay=real; P.clock.advance(days=3)
print("status",P.sweeps.get_redemption(rid)["status"],"| queue open:",len(P.sweeps.redemption_queue("open")),"| resolve:",tryit(P.bo_resolve_stuck,"a","redemption",rid),"| approve:",tryit(P.sweeps.review_redemption,"a",rid,True),"| reject:",tryit(P.sweeps.review_redemption,"a",rid,False),"| sc_pending",P.coins.balances(pid)["sc_pending"])
H("E3a grace period measured from request creation, not from the PSP call")
P=plat(); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); w=P.payments.request_withdrawal(pid,9_000,"AA","w"); P.clock.advance(days=2)
inflight=[]
def timeout(amount,cur,ref): inflight.append((amount,cur,ref)); raise ConnectionError("timeout, still in flight")
rp=P.psp.payout; P.psp.payout=timeout
print("approve:",tryit(P.payments.review_withdrawal,w["payment_id"],True,True)); print("resolve 0 s later:",tryit(P.payments.resolve_stuck,w["payment_id"]).get("status"))
H("E3b PSP executes between lookup() and cancel(): cancel's answer is ignored")
P=plat(); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); w=P.payments.request_withdrawal(pid,9_000,"AA","w"); P.clock.advance(days=2)
rp=P.psp.payout; P.psp.payout=lambda a,c,r:(_ for _ in ()).throw(ConnectionError("t")); tryit(P.payments.review_withdrawal,w["payment_id"],True,True); P.psp.payout=rp
rl=P.psp.lookup
def lookup(ref,direction):
    ans=rl(ref,direction); rp(9_000,"USD",ref); return ans        # late execution lands right after the status query
P.psp.lookup=lookup
print("resolve ->",P.payments.resolve_stuck(w["payment_id"])["status"],"| player cash back:",P.wallet.player_balance(pid),"| PSP paid out:",[r["amount"] for r in rl(w["payment_id"],"withdrawal")])
H("E4 idempotency keys: mismatched re-use")
P=plat(); pid=cash(P); a=P.payments.deposit(pid,5_000,"tok_visa","AA","K"); b=P.payments.deposit(pid,90_000,"tok_visa","AA","K"); print("deposit 50.00 then 900.00 same key ->",b["amount"],b["status"])
c=P.payments.request_withdrawal(pid,4_000,"AA","K"); print("withdraw 40.00 with key K ->",c["direction"],c["amount"],c["status"])
P=plat(); pid=sw(P); x=P.sweeps.purchase(pid,"p499","tok_visa","US","K"); y=P.sweeps.purchase(pid,"p9999","tok_visa","US","K"); print("purchase p499 then p9999 same key ->",y["package_id"],y["price"],y["status"])
H("E5 redemption fee is not snapshotted")
P=plat(); pid=sw(P)
with P.wallet.atomic(): P.coins.issue(pid,"SC",200_00,key="g",txn_type="reward",counts_toward_playthrough=False)
rid=P.sweeps.redeem(pid,100_00,"US","r")["redemption_id"]; P.sweeps.set_setting("redemption",{"fee_pct":50}); P.sweeps.review_redemption("f",rid,True)
print("requested 100.00 at 0% fee; fee set to 50% before review; PSP paid:",P.conn.execute("SELECT amount FROM psp_ledger WHERE merchant_ref=?",(rid,)).fetchone()[0])
P=plat(); pid=sw(P)
with P.wallet.atomic(): P.coins.issue(pid,"SC",200_00,key="g",txn_type="reward",counts_toward_playthrough=False)
rid=P.sweeps.redeem(pid,100_00,"US","r")["redemption_id"]; rp=P.psp.payout
def paid_then_timeout(a,c,r): rp(a,c,r); raise ConnectionError("t")
P.psp.payout=paid_then_timeout; tryit(P.sweeps.review_redemption,"f",rid,True); P.psp.payout=rp; P.sweeps.set_setting("redemption",{"fee_pct":5}); P.clock.advance(days=1)
print("paid at PSP, fee changed, resolver:",tryit(P.sweeps.resolve_stuck,rid,"a"),"status",P.sweeps.get_redemption(rid)["status"])
H("E15 rejecting one withdrawal clears the AML case that holds another")
P=plat(); pid=cash(P); P.payments.deposit(pid,10_000,"tok_visa","AA","k"); w1=P.payments.request_withdrawal(pid,4_000,"AA","w1"); w2=P.payments.request_withdrawal(pid,5_000,"AA","w2")
print("holds",w1["hold_reason"],w2["hold_reason"],"open cases",len(P.players.open_cases(pid))); P.payments.review_withdrawal(w1["payment_id"],False); print("after rejecting w1: open cases",len(P.players.open_cases(pid)),"| finance approves w2 with no override:",tryit(P.payments.review_withdrawal,w2["payment_id"],True).get("status"),"wagered",P.payments._wagered(pid))
H("E36 unlimited automatic payout")
P=plat(); pid=cash(P); P.payments.deposit(pid,100_000,"tok_visa","AA","k")
for i in range(2): P.games.play_game(pid,"roulette",50_000,{"bets":[{"type":"red","amount":25_000},{"type":"black","amount":25_000}]},"AA")
with P.wallet.atomic(): P.wallet.post(idempotency_key="win:x",txn_type="win",currency="USD",player_id=pid,legs=[("house:game_revenue:USD",-9_000_000),(f"player:{pid}:cash",9_000_000)])
b=P.wallet.player_balance(pid); print("balance",b,"withdraw all ->",P.payments.request_withdrawal(pid,b,"AA","w")["status"])
H("E39 approval of a credit to a player suspended after the request")
P=plat(two_person=True); pid=cash(P); r=P.bo_credit("a1",pid,200_000,"big","k"); P.players.set_suspended(pid,"fraud"); print(P.bo_decide("a2",r["pending_approval"],True,"")["status"],P.wallet.player_balance(pid))
