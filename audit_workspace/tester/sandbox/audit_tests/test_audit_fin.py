"""Tester audit: financial / wallet / payment behaviours. A FAILING test here = a confirmed defect (asserts SAFE behaviour)."""
import threading, uuid, sqlite3, hashlib
import pytest
from conftest import mk_client, staff, signup, key, Platform, Config
from casino.compliance import ComplianceError
from casino.wallet import InsufficientFunds, LedgerError


def fund(P, pid, amount=100_000):
    return P.payments.deposit(pid, amount, "tok_visa", "AA", key())


def cash_player(P, name="Alice", dob="1990-01-01", jur="JUR-A"):
    return P.register(name, dob, P.jurisdictions[jur]["allowed_countries"][0], jur)["player_id"]


def sweeps_player(P, name="Alice", state="TX"):
    return P.register(name, "1990-01-01", "US", "US-SWEEPS", state)["player_id"]


# ---- TS: self exclusion can be shortened by the excluded player
def test_self_exclusion_cannot_be_shortened(P):
    pid = cash_player(P)
    P.players.self_exclude(pid, 365)
    first = P.players.get(pid)["self_excluded_until"]
    P.players.self_exclude(pid, 1)       # same call the API exposes at /api/self-exclusion with no excluded check
    second = P.players.get(pid)["self_excluded_until"]
    assert second >= first, f"exclusion shortened from {first} to {second}"


def test_self_exclusion_api_shorten(P):
    c = mk_client(P)
    h, pid = signup(c)
    assert c.post("/api/self-exclusion", json={"days": 365}, headers=h).status_code == 200
    u1 = P.players.get(pid)["self_excluded_until"]
    assert c.post("/api/self-exclusion", json={"days": 1}, headers=h).status_code == 200
    u2 = P.players.get(pid)["self_excluded_until"]
    assert u2 >= u1


# ---- idempotency key collisions in ledger between staff credit keys and system keys
def test_staff_credit_key_cannot_collide_with_system_ledger_key(P):
    pid = sweeps_player(P)
    victim = sweeps_player(P, "Bob")
    before = P.coins.balance(victim, "GC")
    # finance supplies a key equal to the victim's signup bonus key -> credit silently replays that old txn
    r = P.admin_credit(victim, 5_00, "goodwill", operator="fin", idempotency_key=f"signup:gc:{victim}", coin="GC")
    after = P.coins.balance(victim, "GC")
    assert after == before + 5_00, f"credit reported success (balance field {r['balance']}) but nothing was applied"


def test_staff_credit_same_key_other_player_is_not_silently_dropped(P):
    a, b = cash_player(P, "A"), cash_player(P, "B")
    P.admin_credit(a, 1000, "goodwill", operator="fin", idempotency_key="K1")
    r = P.admin_credit(b, 1000, "goodwill", operator="fin", idempotency_key="K1")
    assert P.wallet.player_balance(b) == 1000, "second player's credit was swallowed by idempotent replay of first player's txn"


# ---- staff credit: no aggregate cap below the approval threshold
def test_staff_credit_splitting_below_threshold_is_bounded(P2p):
    c = mk_client(P2p)
    h, pid = signup(c)
    fin = staff(P2p, "finance")
    n_ok = 0
    for i in range(50):
        r = c.post("/api/backoffice/credit", json={"player": "alice", "amount": 100_000, "reason": f"split {i}"}, headers=fin)
        if r.status_code == 201:
            n_ok += 1
    assert n_ok < 50, f"{n_ok} x 1,000.00 credits (= {n_ok*1000:.0f}) minted by a single finance user with no second approver"


# ---- two-person bypass through unprotected settings keys
def test_single_admin_cannot_mint_via_unprotected_wheel_setting(P2p):
    c = mk_client(P2p)
    h, pid = signup(c, "carol", jur="US-SWEEPS", state="TX")
    adm = staff(P2p, "admin")
    r = c.post("/api/backoffice/sweeps/settings", json={"key": "wheel", "value": [{"gc": 0, "sc": 500_000_00, "w": 1}]}, headers=adm)
    assert r.status_code == 200 and "pending_approval" in r.text, f"wheel prize change applied immediately by ONE admin: {r.status_code} {r.text[:120]}"


def test_two_person_keys_cover_all_money_settings(P2p):
    keys = set(P2p.TWO_PERSON_SETTINGS)
    money_keys = {"wheel", "tasks", "streak", "amoe", "signup_bonus", "referral", "packages", "redemption", "vip", "playthrough_x"}
    assert money_keys <= keys, f"money-moving settings not under two-person control: {sorted(money_keys - keys)}"


# ---- cash withdrawal release vs approvals after state changes
def test_withdrawal_approval_rechecks_suspension(P):
    pid = cash_player(P)
    fund(P, pid)
    P.conn.execute("UPDATE players SET kyc_status='verified' WHERE player_id=?", (pid,))
    w = P.payments.request_withdrawal(pid, 50_000, "AA", key())     # wagering req => held
    assert w["status"] == "held"
    P.bo_suspend("support", pid, True, "fraud suspected")
    r = P.payments.review_withdrawal(w["payment_id"], True)
    assert r["status"] != "paid", "withdrawal paid out to a SUSPENDED player after staff approval (no re-check)"


def test_withdrawal_release_clears_unrelated_aml_cases(P):
    pid = cash_player(P)
    fund(P, pid, 100_000)
    P.players.open_case(pid, "structuring", "manual: 3 deposits just under threshold")
    w = P.payments.request_withdrawal(pid, 10_000, "AA", key())
    assert w["status"] == "held"
    P.payments.review_withdrawal(w["payment_id"], True)
    still = [c for c in P.players.open_cases(pid) if c["rule"] == "structuring"]
    assert still, "approving ONE withdrawal silently closed ALL open AML cases (incl. unrelated 'structuring')"


def test_finance_role_can_release_aml_held_cash_withdrawal_but_sweeps_needs_admin(P2p):
    P = P2p
    c = mk_client(P)
    h, pid = signup(c, "dan")
    c.post("/api/deposit", json={"amount": 100_000, "idempotency_key": key()}, headers=h)
    P.players.open_case(pid, "structuring", "x")
    w = c.post("/api/withdraw", json={"amount": 10_000, "idempotency_key": key()}, headers=h).json()
    assert w["status"] == "held"
    fin = staff(P, "finance")
    r = c.post(f"/api/backoffice/withdrawals/{w['payment_id']}/review", json={"approve": True}, headers=fin)
    assert r.status_code == 403, "finance (not admin) released an AML-held cash withdrawal; sweeps path requires admin"


def test_sweeps_redemption_approval_rechecks_suspension(P):
    pid = sweeps_player(P)
    P.coins.issue(pid, "SC", 10_00, key="t1", txn_type="purchase_sc_bonus", jurisdiction="US-SWEEPS")
    P.games.play_game(pid, "coin-flip", 10_00, {"pick": "heads"}, "US", coin="SC")
    P.conn.execute("UPDATE coin_state SET sc_wagered=sc_required")      # satisfy playthrough deterministically
    bal = P.coins.balances(pid)["sc_redeemable"]
    if bal <= 0:
        P.coins.issue(pid, "SC", 5_00, key="t2", txn_type="amoe", counts_toward_playthrough=False, jurisdiction="US-SWEEPS")
        bal = P.coins.balances(pid)["sc_redeemable"]
    r = P.sweeps.redeem(pid, bal, "US", key())
    assert r["status"] == "pending_review"
    P.bo_suspend("support", pid, True, "fraud suspected")
    out = P.sweeps.review_redemption("fin", r["redemption_id"], True)
    assert out["status"] != "paid", "redemption paid out to a SUSPENDED player after approval (no re-check)"


# ---- crash windows: money taken / paid but ledger not updated, no recovery path
def test_deposit_wallet_failure_after_psp_charge_is_recoverable(P, monkeypatch):
    pid = cash_player(P)
    real_post = P.wallet.post
    def boom(**kw):
        if kw.get("txn_type") == "deposit":
            raise RuntimeError("simulated crash after PSP charge")
        return real_post(**kw)
    monkeypatch.setattr(P.wallet, "post", boom)
    k = key()
    with pytest.raises(RuntimeError):
        P.payments.deposit(pid, 10_000, "tok_visa", "AA", k)
    monkeypatch.setattr(P.wallet, "post", real_post)
    psp = P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='deposit'").fetchone()[0]
    again = P.payments.deposit(pid, 10_000, "tok_visa", "AA", k)   # client retries with same key
    assert psp == 1
    assert again["status"] == "completed" or P.wallet.player_balance(pid) == 10_000, \
        f"customer charged at PSP but retry with same idempotency key returns status={again['status']} and balance={P.wallet.player_balance(pid)}"


def test_withdrawal_psp_failure_leaves_funds_recoverable(P, monkeypatch):
    pid = cash_player(P)
    fund(P, pid)
    P.conn.execute("UPDATE players SET kyc_status='verified' WHERE player_id=?", (pid,))
    # satisfy wagering
    for _ in range(25):
        P.games.play_game(pid, "coin-flip", 4000, {"pick": "heads"}, "AA")
    bal = P.wallet.player_balance(pid)
    def pboom(*a, **k): raise RuntimeError("PSP timeout")
    monkeypatch.setattr(P.psp, "payout", pboom)
    with pytest.raises(RuntimeError):
        P.payments.request_withdrawal(pid, min(bal, 1000), "AA", key())
    row = P.conn.execute("SELECT payment_id, status FROM payments WHERE direction='withdrawal'").fetchone()
    # is there ANY code path to finish/refund a 'paying' withdrawal?
    ok = True
    try:
        P.payments.review_withdrawal(row["payment_id"], False)
    except ComplianceError:
        ok = False
    assert ok, f"withdrawal stuck in '{row['status']}' with funds in pending_withdrawal; review/refund refuses it and no other recovery code exists"


def test_redemption_fee_pct_over_100_or_100_is_rejected_by_validation(P):
    with pytest.raises(ComplianceError):
        P.sweeps.set_setting("redemption", {"fee_pct": 150})


def test_redemption_100pct_fee_does_not_wedge_payout(P):
    pid = sweeps_player(P)
    P.sweeps.set_setting("redemption", {"fee_pct": 100, "manual_review": False})
    P.coins.issue(pid, "SC", 5_00, key="t2", txn_type="amoe", counts_toward_playthrough=False, jurisdiction="US-SWEEPS")
    try:
        r = P.sweeps.redeem(pid, 5_00, "US", key())
    except Exception as e:
        r = None
        err = repr(e)
    row = P.conn.execute("SELECT status FROM sweeps_redemptions").fetchone()
    assert row is None or row["status"] in ("paid", "rejected"), f"redemption wedged in '{row['status']}' ({err if r is None else ''}); PSP row exists: {P.conn.execute('SELECT COUNT(*) FROM psp_ledger').fetchone()[0]}"


# ---- ledger integrity / tamper evidence
def _play_some(P, pid, n=5):
    for _ in range(n):
        P.games.play_game(pid, "coin-flip", 1000, {"pick": "heads"}, "AA")


def test_ledger_recomputed_chain_after_edit_is_detected(P):
    """Attacker with DB write access edits an amount pair and recomputes the unkeyed SHA-256 chain: still undetected."""
    pid = cash_player(P)
    fund(P, pid)
    _play_some(P, pid)
    assert P.wallet.verify_chain() == []
    acct = f"player:{pid}:cash"
    # take the last 'bet' txn of the player; move 700 from player to house (edit both legs) and rebuild hashes for both accounts
    row = P.conn.execute("SELECT p.posting_id, p.txn_id FROM postings p JOIN transactions t USING(txn_id) WHERE t.txn_type='bet' AND p.account_id=? ORDER BY seq DESC LIMIT 1", (acct,)).fetchone()
    legs = P.conn.execute("SELECT posting_id, account_id, amount FROM postings WHERE txn_id=?", (row["txn_id"],)).fetchall()
    for l in legs:
        d = 700 if l["account_id"] == acct else -700
        P.conn.execute("UPDATE postings SET amount=amount+? WHERE posting_id=?", (-d if False else d * -1 if l['amount']<0 else d * -1, l["posting_id"]))
    # rebuild chain for touched accounts
    for a in {l["account_id"] for l in legs}:
        prev = "GENESIS"
        for r in P.conn.execute("SELECT * FROM postings WHERE account_id=? ORDER BY seq", (a,)).fetchall():
            h = hashlib.sha256(f"{prev}|{r['txn_id']}|{a}|{r['amount']}|{r['seq']}".encode()).hexdigest()
            P.conn.execute("UPDATE postings SET prev_hash=?, hash=? WHERE posting_id=?", (prev, h, r["posting_id"]))
            prev = h
        tot = P.conn.execute("SELECT SUM(amount) FROM postings WHERE account_id=?", (a,)).fetchone()[0]
        P.conn.execute("UPDATE account_balances SET balance=? WHERE account_id=?", (tot, a))
    assert P.wallet.trial_balance() == 0
    assert P.wallet.verify_chain() == [], "chain rebuilt cleanly"
    # the tampering changed the player's balance but NO alarm exists:
    st = P.monitor.run_once()
    crit = [a for a in st["alerts"] if a["severity"] == "critical"]
    assert crit, "tamper (edit+rehash+cache fix) produced no alert: the hash chain is unkeyed and has no external anchor"


def test_postings_are_immutable_at_db_level(P):
    pid = cash_player(P)
    fund(P, pid)
    try:
        P.conn.execute("UPDATE postings SET amount=amount+1")
        P.conn.execute("DELETE FROM postings WHERE rowid=(SELECT MAX(rowid) FROM postings)")
        mutated = True
    except sqlite3.DatabaseError:
        mutated = False
    assert not mutated, "no trigger/constraint prevents UPDATE/DELETE on postings (immutability relies solely on app code)"


def test_zero_and_unbalanced_rejected(P):
    pid = cash_player(P)
    with pytest.raises(LedgerError):
        P.wallet.post(idempotency_key="x", txn_type="t", currency="USD", legs=[(f"player:{pid}:cash", 5), ("house:psp_clearing:USD", -4)])
    with pytest.raises(LedgerError):
        P.wallet.post(idempotency_key="y", txn_type="t", currency="USD", legs=[(f"player:{pid}:cash", 0), ("house:psp_clearing:USD", 0)])


def test_idempotent_replay_with_different_legs_is_detected(P):
    pid = cash_player(P)
    a = P.wallet.post(idempotency_key="same", txn_type="t", currency="USD", legs=[(f"player:{pid}:cash", 5), ("house:psp_clearing:USD", -5)])
    b = P.wallet.post(idempotency_key="same", txn_type="t", currency="USD", legs=[(f"player:{pid}:cash", 999), ("house:psp_clearing:USD", -999)])
    assert not b.get("replayed") or True
    # desired: a replay whose payload differs should raise, not silently return the original
    with pytest.raises(Exception):
        P.wallet.post(idempotency_key="same", txn_type="t", currency="USD", legs=[(f"player:{pid}:cash", 999), ("house:psp_clearing:USD", -999)])


def test_posting_to_unknown_account_is_rejected(P):
    with pytest.raises(Exception):
        P.wallet.post(idempotency_key="u1", txn_type="t", currency="USD", legs=[("player:nobody:cash", 5), ("house:psp_clearing:USD", -5)])


def test_currency_mismatch_between_legs_is_rejected(P):
    pid = cash_player(P)
    P.coins.open_accounts(pid)
    with pytest.raises(Exception):
        P.wallet.post(idempotency_key="cm1", txn_type="t", currency="USD", legs=[(f"player:{pid}:gc", 100), ("house:psp_clearing:USD", -100)])


def test_player_cash_can_never_go_negative_via_wallet(P):
    pid = cash_player(P)
    with pytest.raises(InsufficientFunds):
        P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "AA")
    assert P.wallet.player_balance(pid) == 0


# ---- multi-process / multi-worker races (two Platform instances == two uvicorn workers on one DB file)
def test_two_workers_cannot_exceed_daily_deposit_limit(tmp_path):
    A = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    B = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = A.register("Racer", "1990-01-01", "AA", "JUR-A")["player_id"]
    lim = A.players.get(pid)["daily_deposit_limit"]
    res = []
    bar = threading.Barrier(2)
    def go(plat):
        bar.wait()
        try:
            res.append(plat.payments.deposit(pid, lim, "tok_visa", "AA", key())["status"])
        except Exception as e:
            res.append(repr(e)[:60])
    ts = [threading.Thread(target=go, args=(x,)) for x in (A, B)]
    [t.start() for t in ts]; [t.join() for t in ts]
    total = A.conn.execute("SELECT COALESCE(SUM(amount),0) FROM payments WHERE direction='deposit' AND status='completed'").fetchone()[0]
    assert total <= lim, f"deposit limit {lim} exceeded: {total} deposited by 2 concurrent workers ({res})"


def test_two_workers_same_idempotency_key_single_charge(tmp_path):
    A = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    B = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = A.register("Racer", "1990-01-01", "AA", "JUR-A")["player_id"]
    k = key()
    res = []
    bar = threading.Barrier(2)
    def go(plat):
        bar.wait()
        try:
            res.append(plat.payments.deposit(pid, 5000, "tok_visa", "AA", k)["status"])
        except Exception as e:
            res.append(repr(e)[:80])
    ts = [threading.Thread(target=go, args=(x,)) for x in (A, B)]
    [t.start() for t in ts]; [t.join() for t in ts]
    n_psp = A.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='deposit'").fetchone()[0]
    bal = A.wallet.player_balance(pid)
    assert n_psp == 1 and bal == 5000 and all(r in ("completed", "pending") for r in res), f"psp={n_psp} bal={bal} results={res}"


def test_two_workers_concurrent_withdrawals_cannot_overdraw(tmp_path):
    A = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    B = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = A.register("Racer", "1990-01-01", "AA", "JUR-A")["player_id"]
    A.payments.deposit(pid, 10_000, "tok_visa", "AA", key())
    res = []
    bar = threading.Barrier(2)
    def go(plat):
        bar.wait()
        try:
            res.append(plat.payments.request_withdrawal(pid, 10_000, "AA", key())["status"])
        except Exception as e:
            res.append(type(e).__name__)
    ts = [threading.Thread(target=go, args=(x,)) for x in (A, B)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert A.wallet.player_balance(pid) >= 0
    assert A.wallet.trial_balance() == 0
    assert sum(1 for r in res if r in ("held", "approved", "paid")) <= 1, res


def test_two_workers_double_redeem_daily_limit(tmp_path):
    A = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    B = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = A.register("Racer", "1990-01-01", "US", "US-SWEEPS", "TX")["player_id"]
    A.sweeps.set_setting("redemption", {"daily_base_usd": 3000_00, "manual_review": True})
    A.coins.issue(pid, "SC", 5000_00, key="big", txn_type="amoe", counts_toward_playthrough=False, jurisdiction="US-SWEEPS")
    res = []
    bar = threading.Barrier(2)
    def go(plat):
        bar.wait()
        try:
            res.append(plat.sweeps.redeem(pid, 2500_00, "US", key())["status"])
        except Exception as e:
            res.append(type(e).__name__)
    ts = [threading.Thread(target=go, args=(x,)) for x in (A, B)]
    [t.start() for t in ts]; [t.join() for t in ts]
    used = A.conn.execute("SELECT COALESCE(SUM(amount),0) FROM sweeps_redemptions").fetchone()[0]
    assert used <= 3000_00, f"daily redemption limit 3000.00 exceeded: {used/100} requested concurrently ({res})"


def test_same_process_threads_share_one_connection_safely(P):
    """Direct service use from many threads (as FastAPI threadpool would if the global asyncio lock were removed)."""
    pid = cash_player(P)
    fund(P, pid, 100_000)
    errs = []
    def worker():
        for _ in range(20):
            try:
                P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "AA")
            except InsufficientFunds:
                pass
            except Exception as e:
                errs.append(repr(e)[:100])
    ts = [threading.Thread(target=worker) for _ in range(8)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert not errs, errs[:3]
    assert P.wallet.trial_balance() == 0 and P.wallet.verify_chain() == []
    b = P.wallet.player_balance(pid)
    assert b == P.wallet.recompute_balance(f"player:{pid}:cash") >= 0


def test_mid_round_failure_rolls_back_everything(P, monkeypatch):
    pid = cash_player(P)
    fund(P, pid)
    before = P.wallet.player_balance(pid)
    monkeypatch.setattr(P.games, "_record_round", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("disk full")))
    with pytest.raises(RuntimeError):
        P.games.play_game(pid, "coin-flip", 1000, {"pick": "heads"}, "AA")
    assert P.wallet.player_balance(pid) == before
    assert P.conn.execute("SELECT COUNT(*) FROM outbox WHERE topic='game.round'").fetchone()[0] == 0
    assert P.wallet.trial_balance() == 0


# ---- sweeps coin misuse
def test_sc_not_purchasable_directly_and_gc_cannot_be_redeemed(P):
    pid = sweeps_player(P)
    assert P.coins.balances(pid)["sc_redeemable"] == 0
    with pytest.raises(ComplianceError):
        P.sweeps.redeem(pid, 100, "US", key())


def test_purchase_package_sc_per_dollar_ratio_is_not_a_sale_of_sc(P):
    """Compliance probe: bonus SC per package relative to price (a sweepstakes must not sell SC)."""
    ratios = {p["id"]: p["sc"] / p["price"] for p in P.sweeps.packages()}
    assert max(ratios.values()) < 0.5, f"SC bundled at up to {max(ratios.values()):.2f} SC per 1 cent-of-price ({ratios}); SC 1 = $1 => SC effectively purchased at ~1:1"


def test_locked_bonus_winnings_redeemable_without_any_purchase_and_multi_account(P):
    """Multi-account farming: identical name/dob accounts each get bonus; winnings from locked SC become redeemable."""
    import itertools
    total_redeemable = 0
    n = 40
    for i in range(n):
        pid = P.register("Same Person", "1990-01-01", "US", "US-SWEEPS", "TX")["player_id"]
        for j in range(60):                          # chase the 48.5x dice outcome with 1-cent..., stop when redeemable>0
            b = P.coins.balances(pid)
            if b["sc_redeemable"] > 0 or (b["sc_locked"] == 0): break
            P.games.play_game(pid, "dice-over-under", min(b["sc_locked"], 100), {"target": 2}, "US", client_seed=f"c{j}", coin="SC")
        total_redeemable += P.coins.balances(pid)["sc_redeemable"]
    assert total_redeemable == 0, f"{n} duplicate-identity accounts produced {total_redeemable/100:.2f} redeemable SC from free bonus alone, no purchase, no identity uniqueness"
