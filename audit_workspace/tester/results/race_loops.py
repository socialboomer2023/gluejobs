import sys, threading, uuid, tempfile
sys.path.insert(0,'.')
from casino.platform import Platform, Config
def k(): return str(uuid.uuid4())
def race(fn_a, fn_b):
    bar=threading.Barrier(2); out=[]
    def go(f):
        bar.wait()
        try: out.append(f())
        except Exception as e: out.append(type(e).__name__+":"+str(e)[:50])
    ts=[threading.Thread(target=go,args=(f,)) for f in (fn_a,fn_b)]
    [t.start() for t in ts]; [t.join() for t in ts]; return out
over_dep=over_red=err=0; N=25
for it in range(N):
    d=tempfile.mkdtemp()
    A=Platform(d,server_seed="s",config=Config(two_person=False)); B=Platform(d,server_seed="s",config=Config(two_person=False))
    pid=A.register("R","1990-01-01","AA","JUR-A")["player_id"]; lim=A.players.get(pid)["daily_deposit_limit"]
    race(lambda:A.payments.deposit(pid,lim,"tok_visa","AA",k()), lambda:B.payments.deposit(pid,lim,"tok_visa","AA",k()))
    tot=A.conn.execute("SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='completed'").fetchone()[0]
    over_dep+= tot>lim
    d2=tempfile.mkdtemp()
    A=Platform(d2,server_seed="s",config=Config(two_person=False)); B=Platform(d2,server_seed="s",config=Config(two_person=False))
    p2=A.register("R","1990-01-01","US","US-SWEEPS","TX")["player_id"]
    A.coins.issue(p2,"SC",5000_00,key="big",txn_type="amoe",counts_toward_playthrough=False,jurisdiction="US-SWEEPS")
    out=race(lambda:A.sweeps.redeem(p2,2500_00,"US",k()), lambda:B.sweeps.redeem(p2,2500_00,"US",k()))
    used=A.conn.execute("SELECT COALESCE(SUM(amount),0) FROM sweeps_redemptions").fetchone()[0]
    over_red+= used>3000_00
    err+=sum(1 for o in out if isinstance(o,str))
    assert A.wallet.trial_balance()==0
print(f"iterations={N}: daily DEPOSIT limit exceeded in {over_dep}/{N}; daily REDEMPTION limit (3000.00) exceeded in {over_red}/{N}; errors seen {err}")
