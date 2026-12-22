"""Question 12. For every operation: stop the process at EVERY database statement boundary, reopen the folder, and report what is left.
A 'dead' connection refuses all further statements (as after SIGKILL) and is closed, so an open transaction rolls back."""
import sys, sqlite3, tempfile, shutil, json
from h import *
import casino.platform as PF
class Dead(BaseException): pass
STATE = {"n": None, "limit": None, "log": []}
class Conn(sqlite3.Connection):
    def execute(self, sql, *a):
        s = sql.lstrip()[:7].upper()
        if STATE["limit"] is not None:
            if STATE["n"] >= STATE["limit"]: raise Dead()
            boundary = s.startswith("COMMIT") or (not self.in_transaction and s[:6] in ("INSERT", "UPDATE", "DELETE"))
            r = super().execute(sql, *a)
            if boundary and "outbox" not in sql: STATE["n"] += 1; STATE["log"].append(sql.strip()[:70])
            return r
        return super().execute(sql, *a)
def connect(p):
    c = sqlite3.connect(str(p), check_same_thread=False, isolation_level=None, factory=Conn); c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL"); c.execute("PRAGMA foreign_keys=ON"); return c
PF.connect = connect
def sweep(name, setup, op, inspect):
    base = Path(tempfile.mkdtemp()); P = plat(base/"0"); ctx = setup(P); STATE.update(n=0, limit=10**9, log=[]); op(P, ctx); total = STATE["n"]; log = STATE["log"][:]; STATE["limit"] = None; full = inspect(P, ctx); P.conn.close()
    print(f"\n## {name}: {total} commit boundaries; complete state {full}")
    for k_ in range(1, total):
        d = base/str(k_); P = plat(d); ctx = setup(P); STATE.update(n=0, limit=k_, log=[])
        try: op(P, ctx)
        except Dead: pass
        STATE["limit"] = None; P.conn.close(); Q = plat(d); st = inspect(Q, ctx); bad = Q.wallet.trial_balance() != 0 or Q.wallet.verify_chain()
        print(f"   stop after {k_}: [{log[k_-1]}] -> {st}{'  LEDGER BROKEN' if bad else ''}"); Q.conn.close()
    shutil.rmtree(base)
one = lambda P, q, *a: (lambda r: None if r is None else (r[0] if len(r) == 1 else tuple(r)))(P.conn.execute(q, a).fetchone())
audit = lambda P: [r[0] for r in P.conn.execute("SELECT action FROM audit_log WHERE action NOT IN ('staff_created','login') ORDER BY id")]
def s_cash(P): return {"p": cash(P, 0)}
def s_sw(P): p = sw(P); P.coins.issue(p, "SC", 100_00, key="z", txn_type="amoe", counts_toward_playthrough=False); return {"p": p}
stuck = lambda P: sum(len(v) for v in (P.clock.advance(hours=1), P.bo_stuck_payments())[1].values())
sweep("cash deposit above the AML threshold", lambda P: (lambda c: (P.conn.execute("UPDATE players SET daily_deposit_limit=1000000"), c)[1])(s_cash(P)), lambda P, c: P.payments.deposit(c["p"], 300_000, "tok_visa", "AA", "d"), lambda P, c: {"status": one(P, "SELECT status FROM payments"), "balance": P.wallet.player_balance(c["p"]), "aml": len(P.players.open_cases(c["p"])), "listed_stuck": stuck(P)})
def s_wd(P): c = s_cash(P); P.payments.deposit(c["p"], 100_00, "tok_visa", "AA", "d"); P.games.play_game(c["p"], "roulette", 100_00, {"bets": [{"type": "red", "amount": 50_00}, {"type": "black", "amount": 50_00}]}, "AA"); return c
sweep("cash withdrawal, paid automatically", s_wd, lambda P, c: P.payments.request_withdrawal(c["p"], 50_00, "AA", "w"), lambda P, c: {"status": one(P, "SELECT status FROM payments WHERE direction='withdrawal'"), "psp_paid": one(P, "SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'"), "pending": P.wallet.balance(f"player:{c['p']}:pending_withdrawal"), "listed_stuck": stuck(P)})
def s_held(P): c = s_cash(P); P.payments.deposit(c["p"], 100_00, "tok_visa", "AA", "d"); c["w"] = P.payments.request_withdrawal(c["p"], 50_00, "AA", "w")["payment_id"]; return c
sweep("staff rejects a held withdrawal", s_held, lambda P, c: P.bo_review_withdrawal("fin", c["w"], False), lambda P, c: {"status": one(P, "SELECT status FROM payments WHERE direction='withdrawal'"), "cases": len(P.players.open_cases(c["p"])), "audit": audit(P)})
def s_red(P): c = s_sw(P); c["r"] = P.sweeps.redeem(c["p"], 50_00, "US", "r")["redemption_id"]; return c
sweep("staff approves a redemption", s_red, lambda P, c: P.bo_review_redemption("fin", c["r"], True), lambda P, c: {"status": P.sweeps.get_redemption(c["r"])["status"], "psp_paid": one(P, "SELECT COUNT(*) FROM psp_ledger"), "sc_pending": P.coins.balances(c["p"])["sc_pending"], "audit": audit(P), "listed_stuck": stuck(P)})
sweep("coin purchase", lambda P: {"p": sw(P)}, lambda P, c: P.sweeps.purchase(c["p"], "p9999", "tok_visa", "US", "k"), lambda P, c: {"status": one(P, "SELECT status FROM sweeps_purchases"), "sc": P.coins.balances(c["p"])["sc_redeemable"], "listed_stuck": stuck(P)})
def s_am(P): p = sw(P); return {"p": p, "a": P.sweeps.amoe_request(p)["request_id"]}
sweep("staff approves a free-entry card", s_am, lambda P, c: P.bo_review_amoe("fin", c["a"], True, ""), lambda P, c: {"sc": P.coins.balances(c["p"])["sc_redeemable"], "segregation_row": one(P, "SELECT COUNT(*) FROM staff_credits"), "audit": audit(P)})
def s_streak(P): p = sw(P); P.sweeps.claim(p, "streak"); P.clock.advance(days=1); P.sweeps.claim(p, "streak"); P.clock.advance(days=1); return {"p": p}
sweep("daily streak claim (day 3)", s_streak, lambda P, c: P.sweeps.claim(c["p"], "streak"), lambda P, c: {"claims": one(P, "SELECT COUNT(*) FROM sweeps_claims"), "streak_len": one(P, "SELECT streak_len FROM sweeps_players")})
sweep("suspend a player", s_cash, lambda P, c: P.bo_suspend("sup", c["p"], True, "fraud"), lambda P, c: {"suspended": one(P, "SELECT suspended_reason FROM players"), "audit": audit(P)})
def s_case(P): c = s_cash(P); c["k"] = P.players.open_case(c["p"], "x", "y"); return c
sweep("clear an AML case", s_case, lambda P, c: P.bo_resolve_aml_case("adm", c["k"], "cleared", "looks fine"), lambda P, c: {"open": len(P.players.open_cases(c["p"])), "audit": audit(P)})
def s_ap(P): c = s_cash(P); c["a"] = P.bo_credit("adm1", c["p"], 5_000_00, "big", "k")["pending_approval"]; return c
sweep("second admin approves a credit", s_ap, lambda P, c: P.bo_decide("adm2", c["a"], True, ""), lambda P, c: {"balance": P.wallet.player_balance(c["p"]), "approval": one(P, "SELECT status FROM approvals"), "audit": audit(P)})
sweep("set return of all slots", s_cash, lambda P, c: P.games.set_rtp("@slots", 8000, "adm"), lambda P, c: {"games_changed": one(P, "SELECT COUNT(*) FROM game_settings")})
sweep("one roulette round", lambda P: {"p": sw(P)}, lambda P, c: P.games.play_game(c["p"], "coin-flip", 100, {}, "US", coin="SC"), lambda P, c: {"rounds": one(P, "SELECT COUNT(*) FROM game_rounds")})
