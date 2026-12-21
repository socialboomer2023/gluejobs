import threading, pytest, time
from casino.platform import Config, Platform
from casino.compliance import ComplianceError
from audit_tests.test_probe1 import mk, reg

def run_threads(fns):
    res=[None]*len(fns); 
    def w(i,f):
        try: res[i]=("ok",f())
        except BaseException as e: res[i]=("err",repr(e)[:150])
    ts=[threading.Thread(target=w,args=(i,f)) for i,f in enumerate(fns)]
    [t.start() for t in ts]; [t.join() for t in ts]; return res

def held_withdrawal(P, pid):
    P.admin_credit(pid, 50000, "fund it")
    # force a hold via open AML case then clear? simplest: suspended not; use low wagering hold
    w = P.payments.request_withdrawal(pid, 10000, "AA", "w1")
    return w

def test_approve_reject_race_single_process_services(tmp_path):
    """Same Platform, concurrent approve + reject calling services directly (API lock bypassed)."""
    bad = 0
    for trial in range(15):
        P = mk(tmp_path/f"t{trial}"); pid = reg(P)
        w = held_withdrawal(P, pid); assert w["status"]=="held", w
        pay = w["payment_id"]
        res = run_threads([lambda: P.payments.review_withdrawal(pay, True, aml_override=True),
                           lambda: P.payments.review_withdrawal(pay, False)])
        tb = P.wallet.trial_balance()
        psp = P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0]
        cash = P.wallet.player_balance(pid); pend = P.wallet.balance(f"player:{pid}:pending_withdrawal")
        if pend != 0 or (psp and cash == 50000):
            bad += 1; print("trial",trial,res,"psp",psp,"cash",cash,"pending",pend)
    print("bad trials", bad)

def test_multi_instance_same_db(tmp_path):
    """Two Platform objects (two 'processes') on one SQLite DB: concurrent approve+approve."""
    P1 = mk(tmp_path); pid = reg(P1)
    w = held_withdrawal(P1, pid)
    P2 = Platform(tmp_path, config=Config(env="dev", two_person=False))
    # same ledger key file in data dir
    res = run_threads([lambda: P1.payments.review_withdrawal(w["payment_id"], True, aml_override=True),
                       lambda: P2.payments.review_withdrawal(w["payment_id"], True, aml_override=True)])
    print(res)
    n = P1.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0]
    print("PSP payout records:", n)

def test_multi_instance_busy(tmp_path):
    P1 = mk(tmp_path); pid = reg(P1); P1.admin_credit(pid, 100000, "fund it")
    P2 = Platform(tmp_path, config=Config(env="dev", two_person=False))
    errs=[]
    def play(P):
        def f():
            for i in range(30):
                try: P.games.play_game(pid, "coin-flip", 100, {}, "AA")
                except Exception as e: errs.append(repr(e)[:80])
        return f
    run_threads([play(P1), play(P2), play(P1), play(P2)])
    print("errors:", len(errs), set(errs))
    print("trial", P1.wallet.trial_balance(), "drift", P1.wallet.recompute_balance(f"player:{pid}:cash") - P1.wallet.balance(f"player:{pid}:cash"))

def test_unlocked_reads_dirty(tmp_path):
    """Threads on one Platform: concurrent plays (service level, API lock bypassed) - integrity?"""
    P = mk(tmp_path); pid = reg(P); P.admin_credit(pid, 100000, "fund it")
    errs=[]
    def f():
        for i in range(40):
            try: P.games.play_game(pid, "coin-flip", 100, {}, "AA")
            except Exception as e: errs.append(repr(e)[:100])
    run_threads([f]*6)
    print("errs", len(errs), set(errs)); 
    print("tb", P.wallet.trial_balance(), "chain", P.wallet.verify_chain(),
          "drift", P.wallet.recompute_balance(f"player:{pid}:cash") - P.wallet.balance(f"player:{pid}:cash"))

def test_deposit_limit_race_multi_instance(tmp_path):
    P1 = mk(tmp_path); pid = reg(P1)
    P2 = Platform(tmp_path, config=Config(env="dev", two_person=False))
    lim = P1.players.get(pid)["daily_deposit_limit"]; print("limit", lim)
    res = run_threads([(lambda P=P, k=k: P.payments.deposit(pid, lim, "tok_visa", "AA", k)) for P,k in [(P1,"a"),(P2,"b"),(P1,"c"),(P2,"d")]])
    print([r[0] if r[0]=="ok" else r[1][:60] for r in res])
    print("deposited", P1.payments._deposited_on(pid, P1.clock.now().date().isoformat()), "limit", lim)

def test_same_key_concurrent_deposit(tmp_path):
    P1 = mk(tmp_path); pid = reg(P1)
    P2 = Platform(tmp_path, config=Config(env="dev", two_person=False))
    res = run_threads([lambda: P1.payments.deposit(pid, 1000, "tok_visa", "AA", "same"), lambda: P2.payments.deposit(pid, 1000, "tok_visa", "AA", "same")])
    print(res); print("psp charges", P1.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='deposit'").fetchone()[0])
