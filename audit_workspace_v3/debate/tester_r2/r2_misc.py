import sys, sqlite3, tempfile, os, json, subprocess, shutil
from h import *
from casino import staff as S
D = lambda: Path(tempfile.mkdtemp())
def H(t): print("\n=== " + t)
def raw(d): c = sqlite3.connect(Path(d)/"casino.db", isolation_level=None); c.execute("PRAGMA foreign_keys=OFF"); return c
def crit(P): P.monitor._last_chain_check = 0; P.monitor.run_once(); return [a["title"] for a in P.monitor.state["alerts"] if a["severity"] == "critical"]
H("A. audit log: delete the last row, no key, no restart, no old head; then ONE ordinary staff login")
d = D(); P = Platform(d, config=Config()); pid = cash(P, 100_00); P.staff.create_user("amira", SP, "admin"); P.admin_credit(pid, 900_00, "theft", operator="thief"); c = raw(d); c.execute("DROP TRIGGER audit_no_delete"); c.execute("DELETE FROM audit_log WHERE id=(SELECT MAX(id) FROM audit_log)")
print("right after the deletion:", P.staff.verify_audit()); P.staff.login("amira", SP); print("after the next staff login:", P.staff.verify_audit(), "| rows:", [(r["id"], r["action"], r["staff"]) for r in P.staff.audit_rows()]); print("after a restart:", Platform(d, config=Config()).staff.verify_audit())
H("B. ledger: delete the newest transaction, no key, no restart, no old heads; then one ordinary bet")
d = D(); P = Platform(d, config=Config(two_person=False)); pid = cash(P, 100_00); P.games.play_game(pid, "coin-flip", 100, {}, "AA"); b0 = P.wallet.player_balance(pid)
while True:
    r = P.games.play_game(pid, "roulette", 50_00, {"bets": [{"type": "straight", "value": 7, "amount": 50_00}]}, "AA")
    if r["payout"] == 0: break
print("balance before / after a losing 50.00 bet:", b0, P.wallet.player_balance(pid)); c = raw(d); [c.execute(f"DROP TRIGGER {t}") for t in ("postings_no_delete", "transactions_no_delete")]
tx = c.execute("SELECT txn_id FROM transactions WHERE ref_id=?", (r["round_id"],)).fetchone()[0]; c.execute("DELETE FROM postings WHERE txn_id=?", (tx,)); c.execute("DELETE FROM transactions WHERE txn_id=?", (tx,)); c.execute("UPDATE account_balances SET balance=(SELECT COALESCE(SUM(amount),0) FROM postings p WHERE p.account_id=account_balances.account_id)")
print("right after:", P.wallet.verify_chain()); P.games.play_game(pid, "coin-flip", 100, {}, "AA"); print("after one more bet:", P.wallet.verify_chain(), "trial", P.wallet.trial_balance(), crit(P), "balance", P.wallet.player_balance(pid)); R = Platform(d, config=Config()); print("after a restart:", R.wallet.verify_chain())
print("a bet row with no ledger entry remains in game_rounds:", R.conn.execute("SELECT COUNT(*) FROM game_rounds WHERE round_id=?", (r["round_id"],)).fetchone()[0], "- nothing compares them")
H("C. cash accounts in a sweeps-only production start (run.bat then run_trial.bat use the same demo-data)")
d = D(); P = Platform(d, config=Config(env="dev")); c1 = api(P); u, h, pid = signup(c1, jur="JUR-A", state=None); c1.post("/api/deposit", headers=h, json={"amount": 10_00, "idempotency_key": "a"}); P.conn.close()
Q = Platform(d, config=Config(env="prod", sweeps_only=True, allow_mock_psp=True, allow_mock_kyc=True, allow_no_geo=True, require_staff_mfa=False)); Q.staff.create_user("amira", SP, "admin"); c2 = api(Q); h = {"Authorization": "Bearer " + c2.post("/api/login", json={"username": u, "password": PW}).json()["token"]}
print("startup problems:", Q.config.startup_problems(1, 0)); print("new cash sign-up:", c2.post("/api/signup", json={"username": "newcash", "password": PW, "name": "A", "dob": "1990-01-01", "jurisdiction": "JUR-A"}).status_code)
print("existing cash account in prod: deposit", c2.post("/api/deposit", headers=h, json={"amount": 100_00, "idempotency_key": "b"}).status_code, "| play", c2.post("/api/play", headers=h, json={"game_id": "coin-flip", "stake": 100}).status_code, "| withdraw", (w := c2.post("/api/withdraw", headers=h, json={"amount": 20_00, "idempotency_key": "c"})).status_code, w.json()["status"], w.json()["hold_reason"], "| AML cases:", [x["rule"] for x in Q.players.open_cases(pid)])
H("D. can a sweepstakes purchase ever open a case? package priced at the threshold via settings")
P = plat(D()); s = sw(P); P.sweeps.set_setting("packages", [{"id": "big", "price": 200_000, "gc": 100, "sc": 0}]); P.sweeps.purchase(s, "big", "tok_visa", "US", "k"); print([x["rule"] for x in P.players.open_cases(s)]); src = "".join(f.read_text() for f in Path("/home/user/gluejobs/audit_workspace_v3/tester/sandbox/casino").glob("*.py")); print("open_case( occurrences incl. definition:", src.count("open_case(")); print("INSERT INTO aml_cases:", src.count("INSERT INTO aml_cases"))
H("E. key with trailing whitespace")
for bad in ("k3y\n", "k3y ", "k3y\r"):
    d = D(); os.environ["CASINO_LEDGER_KEY"] = "k3y"; P = Platform(d, config=Config()); a = cash(P, 100_00); hh = P.games.server_seed_hash; P.conn.close(); os.environ["CASINO_LEDGER_KEY"] = bad; Q = Platform(d, config=Config()); Q.games.play_game(a, "coin-flip", 100, {}, "AA"); same = Q.games.server_seed_hash == hh; Q.conn.close(); os.environ["CASINO_LEDGER_KEY"] = "k3y"; R = Platform(d, config=Config()); print(repr(bad), "starts; same seed:", same, "| broken after the right key returns:", len(R.wallet.verify_chain()))
os.environ.pop("CASINO_LEDGER_KEY")
H("F. open round: blocks rotation, also inside a restored backup; expiry only after 24 h")
d = D(); P = Platform(d, config=Config()); a = cash(P, 100_00); P.games.play_game(a, "gem-mines", 100, {"mines": 1}, "AA"); b = sqlite3.connect(d/"bk.db"); P.conn.backup(b); b.close(); e = D(); shutil.copy(d/"bk.db", e/"casino.db"); shutil.copy(d/"ledger.key", e/"ledger.key"); Q = Platform(e, config=Config()); raises("round_in_progress", Q.games.rotate_seed); Q.clock.advance(hours=23); raises("round_in_progress", Q.games.rotate_seed); Q.clock.advance(hours=2); print("rotates after 25 h:", bool(Q.games.rotate_seed()))
H("G. lost AML case after a crash: does the withdrawal hold still work?")
P = plat(D()); a = cash(P); P.conn.execute("UPDATE players SET daily_deposit_limit=1000000"); P.players.open_case_real = P.players.open_case; P.players.open_case = lambda *x: (_ for _ in ()).throw(RuntimeError("crash"))
try: P.payments.deposit(a, 300_000, "tok_visa", "AA", "d")
except RuntimeError: pass
P.players.open_case = P.players.open_case_real
for _ in range(6): P.games.play_game(a, "roulette", 500_00, {"bets": [{"type": "red", "amount": 250_00}, {"type": "black", "amount": 250_00}]}, "AA")
print("withdraw after wagering 1x:", P.payments.request_withdrawal(a, 1000_00, "AA", "w")["status"], "(with the case it would be held)")
H("H. two settings changes approved in the wrong order: the older one silently wins")
P = plat(D(), two_person=True); x = P.bo_set_sweeps_setting("adm1", "playthrough_x", 5)["pending_approval"]; y = P.bo_set_sweeps_setting("adm1", "playthrough_x", 2)["pending_approval"]; P.bo_decide("adm2", y, True, ""); r = P.bo_decide("adm2", x, True, ""); print("approver was shown:", P.staff.get_approval(x)["summary"], "| real value before:", 2, "| after:", P.sweeps.settings()["playthrough_x"])
