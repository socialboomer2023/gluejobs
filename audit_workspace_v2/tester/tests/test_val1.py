import math, random, sqlite3, threading, time, hmac, hashlib
import pytest
from casino.platform import Config, Platform
from casino.compliance import ComplianceError
from casino import table_games as T
from casino.games import floats
from casino.slots import stream
from audit_tests.test_probe1 import mk, reg

# ---------- EV2-002: package economics by simulation ----------
def test_ev002_baccarat_banker_rtp():
    n=250000; tot=0; sq=0
    for i in range(n):
        p,_ = T.play_baccarat(1000, {"bet":"banker"}, ("seedA","u|c",i)); r=p/1000; tot+=r; sq+=r*r
    m=tot/n; sd=math.sqrt((sq/n-m*m)/n); print("baccarat banker RTP", round(m,4), "+-", round(sd,4))

def basic_policy(s, dealer_up):
    from casino.table_games import hand_value
    p=s["player"]; v,soft=hand_value(p)
    du = 11 if dealer_up[0]=="A" else 10 if dealer_up[0] in "TJQK" else int(dealer_up[0])
    if len(p)==2:
        if soft and v in (13,14,15,16,17,18) and du in (5,6) and not (v==18 and du not in (5,6)): return "double"
        if not soft and v==11: return "double"
        if not soft and v==10 and du<=9: return "double"
        if not soft and v==9 and du in (3,4,5,6): return "double"
    if soft: return "stand" if v>=19 or (v==18 and du<=8) else "hit"
    if v>=17: return "stand"
    if v>=13 and du<=6: return "stand"
    if v==12 and du in (4,5,6): return "stand"
    return "hit"

def test_ev002_blackjack_basic_strategy_rtp():
    bj=T.MULTI_GAMES["blackjack"]; n=60000; tot=0; sq=0
    for i in range(n):
        st,pub,done,pay,extra=bj.start(1000,{},("seedB","u|c",i)); staked=1000
        while not done:
            a=basic_policy(st, st["dealer"][0])
            st,pub,done,pay,extra=bj.act(st,a,{}); staked+=extra
        r=pay/staked*staked/1000/ (1.0)   # return per initial 1000 stake
        r=pay/1000; tot+=r; sq+=r*r
        # note: extra stake on double lowers net; compute net per initial stake below
    # recompute properly with total stake
    tot=0; sq=0; stk=0
    for i in range(n):
        st,pub,done,pay,extra=bj.start(1000,{},("seedC","u|c",i)); staked=1000
        while not done:
            a=basic_policy(st, st["dealer"][0]); st,pub,done,pay,extra=bj.act(st,a,{}); staked+=extra
        tot+=pay; stk+=staked; sq+=((pay-staked)/1000)**2
    net=(tot-stk)/ (n*1000); sd=math.sqrt(sq/n/n)
    print("blackjack basic(no split) return per INITIAL stake", round(1+net,4), "+-", round(sd,4), "| payout/total staked", round(tot/stk,4))

def test_ev002_end_to_end_mechanics(tmp_path):
    """A purchased package -> one bet of all SC satisfies 1x playthrough -> redeem; shows what the single-round path looks like."""
    P = mk(tmp_path); pid = reg(P, "Pkg Buyer", "US-SWEEPS")
    P.sweeps.purchase(pid, "p4999", "tok_visa", "US", "k1")
    b=P.coins.balances(pid); print("after p4999:", b, P.overview if False else "")
    ov=P.sweeps.overview(pid); print("playthrough", ov["playthrough"])
    P.games.play_game(pid,"baccarat",5100,{"bet":"banker"},"US",coin="SC")
    ov=P.sweeps.overview(pid); print("after ONE 51.00 SC banker bet: playthrough met?", ov["playthrough"]["met"], "balances", ov["balances"])
    red=ov["balances"]["sc_redeemable"]
    if red: 
        r=P.sweeps.redeem(pid, red, "US", "r1"); print("redeem", r["status"], r["amount"])
    assert ov["playthrough"]["met"]

# ---------- EV2-014: locked bonus converted to redeemable by variance ----------
def test_ev014_locked_bonus_conversion(tmp_path):
    P = mk(tmp_path); N=1500; red_tot=0; hits=0; redeemed_ok=0
    for i in range(N):
        pid = reg(P, f"Farm {i}", "US-SWEEPS")
        P.games.play_game(pid,"dice-over-under",200,{"target":2},"US",coin="SC", client_seed=f"s{i}")
        b=P.coins.balances(pid); red_tot+=b["sc_redeemable"]; hits+= b["sc_redeemable"]>0
        if b["sc_redeemable"]:
            ov=P.sweeps.overview(pid)
            if ov["playthrough"]["met"]: redeemed_ok+=1
    print(f"{N} fresh accounts x 1 bet of the 2.00 locked bonus at dice target 2: total redeemable SC {red_tot/100:.2f} (mean/account {red_tot/100/N:.3f}); winners {hits}; winners with playthrough already met {redeemed_ok}")

# ---------- EV2-021: seed predictable from key + DB ----------
def test_ev021_seed_prediction(tmp_path):
    P = mk(tmp_path); pid = reg(P,"Seed Test","JUR-A"); P.admin_credit(pid, 100000, "fund it")
    # fresh DB seed row (platform created without fixed seed)
    key = (tmp_path/"ledger.key").read_text().strip().encode()
    row = P.conn.execute("SELECT seed FROM server_seeds WHERE revealed_at IS NULL").fetchone()["seed"]
    seed = hmac.new(key, ("serverseed|"+row).encode(), hashlib.sha256).hexdigest()
    assert hashlib.sha256(seed.encode()).hexdigest()==P.games.server_seed_hash
    # predict next dice round for this player/client seed/nonce
    nonce = P.games._next_nonce(pid); ent=f"{pid}|mycs"
    d=hmac.new(seed.encode(), f"{ent}:{nonce}".encode(), hashlib.sha256).hexdigest(); pred=(int(d[:8],16)%10000)/100
    r=P.games.play_game(pid,"dice-over-under",100,{"target":50},"AA",client_seed="mycs")
    print("predicted roll", pred, "actual", r["roll"]); assert pred==r["roll"]
    # does DB alone (no key) reveal it? stored value is only a salt
    print("stored seed value:", row[:12]+"...", "(salt only)")

# ---------- EV2-010: false chain-broken alert under concurrent writes ----------
def test_ev010_false_chain_alert(tmp_path):
    from casino.wallet import verify_chains
    P = mk(tmp_path); pid = reg(P,"Chain Test","JUR-A"); P.admin_credit(pid, 100000000, "fund it")
    stop=False; errs=[]
    def writer():
        while not stop:
            try: P.games.play_game(pid,"coin-flip",100,{},"AA")
            except Exception as e: errs.append(repr(e)[:60]); time.sleep(0.01)
    t=threading.Thread(target=writer); t.start()
    bad=0; runs=0; t0=time.time()
    while time.time()-t0<12:
        c=sqlite3.connect(f"file:{tmp_path/'casino.db'}?mode=ro", uri=True, timeout=10); c.row_factory=sqlite3.Row
        try:
            r=verify_chains(c, P.wallet._key); runs+=1
            if r: bad+=1
        finally: c.close()
    stop=True; t.join()
    print("verify runs", runs, "runs reporting broken chain on an UNTAMPERED ledger:", bad, "writer errors", len(errs)); print("main-conn verify after quiesce:", P.wallet.verify_chain())

# ---------- EV2-009 ----------
def test_ev009_cache_and_empty_account(tmp_path):
    P = mk(tmp_path); pid = reg(P,"Cache Test","JUR-A"); P.admin_credit(pid, 5000, "fund it")
    P.conn.execute("UPDATE account_balances SET balance=balance+5000000 WHERE account_id=?", (f"player:{pid}:cash",))
    print("verify_chain after cache inflation:", P.wallet.verify_chain(), "| balance reported", P.wallet.player_balance(pid))
    # can the inflated cache be spent?
    r=P.payments.request_withdrawal(pid, 4000000, "AA", "w1"); print("withdrawal against fake cache:", r["status"])
    # remove ALL postings of one account
    acct=f"player:{pid}:pending_withdrawal"
    for t in ("postings_no_delete","postings_no_update"): P.conn.execute(f"DROP TRIGGER {t}")
    P.conn.execute("DELETE FROM postings WHERE account_id=?", (acct,))
    print("verify_chain after deleting every posting of one account:", P.wallet.verify_chain())
