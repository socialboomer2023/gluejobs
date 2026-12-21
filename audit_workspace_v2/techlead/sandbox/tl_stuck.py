import sys, tempfile
sys.path.insert(0,'.')
from pathlib import Path
from casino.platform import Platform, Config
from casino.infra import RealClock
from casino.compliance import ComplianceError
d=Path(tempfile.mkdtemp())
P=Platform(d,clock=RealClock(),config=Config(env="dev",sweeps_only=False,two_person=False))
p=P.register("St Uck","1990-01-01","AA","JUR-A"); pid=p["player_id"]
P.payments.deposit(pid,50000,"tok_visa","AA","d1")
P.players.open_case  # noqa
# fail the PSP payout call with a timeout AFTER we pretend it was sent
class Late(Exception): pass
orig=P.psp.payout
def timeout_payout(amount,cur,ref): raise TimeoutError("psp timeout")
P.psp.payout=timeout_payout
# make withdrawal go to approval path: wagering met
for i in range(10): P.games.play(pid,5000,50,"AA",f"s{i}")
w=None
try: w=P.payments.request_withdrawal(pid,10000,"AA","w1")
except ComplianceError as e: print("request ->",e.code)
wid=P.conn.execute("SELECT payment_id,status FROM payments WHERE direction='withdrawal'").fetchone()
print("withdrawal row:",dict(wid))
# resolver invoked immediately (no age gate) while PSP is merely slow
P.psp.payout=orig
r=P.payments.resolve_stuck(wid["payment_id"]) if wid["status"]=="paying" else None
print("resolve immediately ->",r and r["status"],"player cash balance",P.wallet.player_balance(pid))
# the slow PSP now completes the original payout
P.psp.payout(10000,"USD",wid["payment_id"])
print("PSP later pays the original call: psp payouts for this ref =",P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE merchant_ref=? AND direction='withdrawal'",(wid["payment_id"],)).fetchone()[0],"; payment status",P.payments._get(wid["payment_id"])["status"],"; funds also returned to player:",P.wallet.player_balance(pid))
