import threading, time, sqlite3
from casino.platform import Config, Platform
from casino import infra
from audit_tests.test_probe1 import mk, reg
def test_connect_timeout_and_lock(tmp_path):
    c = infra.connect(tmp_path/"x.db"); print("default sqlite3 timeout used by connect(): 5.0 s (no explicit busy_timeout);", "PRAGMA busy_timeout ->", c.execute("PRAGMA busy_timeout").fetchone()[0])
    P1 = mk(tmp_path); pid = reg(P1)
    P2 = Platform(tmp_path, config=Config(env="dev", two_person=False))
    lim = P1.players.get(pid)["daily_deposit_limit"]
    res=[None]*4; times=[None]*4
    def run(i,P,k):
        t=time.time()
        try: res[i]=P.payments.deposit(pid, lim, "tok_visa", "AA", k)["status"]
        except BaseException as e: res[i]=repr(e)[:90]
        times[i]=round(time.time()-t,3)
    th=[threading.Thread(target=run,args=(i,P,k)) for i,(P,k) in enumerate([(P1,"a"),(P2,"b"),(P1,"c"),(P2,"d")])]
    [t.start() for t in th]; [t.join() for t in th]; print(res, times)

def test_clean_two_instances_one_thread_each(tmp_path):
    out=[]
    for trial in range(10):
        d=tmp_path/f"t{trial}"; P1 = mk(d); pid = reg(P1); P2 = Platform(d, config=Config(env="dev", two_person=False))
        lim = P1.players.get(pid)["daily_deposit_limit"]; res=[None,None]
        def run(i,P):
            try: res[i]=P.payments.deposit(pid, lim, "tok_visa", "AA", f"k{i}")["status"]
            except BaseException as e: res[i]=type(e).__name__+":"+str(e)[:40]
        th=[threading.Thread(target=run,args=(i,P)) for i,P in enumerate((P1,P2))]; [t.start() for t in th]; [t.join() for t in th]
        dep=P1.payments._deposited_on(pid, P1.clock.now().date().isoformat()); out.append((dep,lim,tuple(res)))
    print("trials with deposited > limit:", sum(1 for d,l,r in out if d>l), "of 10;", set(r for _,_,r in out))

def test_sequential_control(tmp_path):
    P1 = mk(tmp_path); pid = reg(P1); P2 = Platform(tmp_path, config=Config(env="dev", two_person=False))
    lim = P1.players.get(pid)["daily_deposit_limit"]
    P1.payments.deposit(pid, lim, "tok_visa", "AA", "k0")
    try: P2.payments.deposit(pid, lim, "tok_visa", "AA", "k1"); print("sequential 2nd deposit: ALLOWED (bug)")
    except Exception as e: print("sequential 2nd deposit:", type(e).__name__, getattr(e,"code",e))
