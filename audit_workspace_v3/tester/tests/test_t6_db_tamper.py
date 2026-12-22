import sqlite3, shutil, os, subprocess, sys, pytest
from h import *
def raw(d): c = sqlite3.connect(Path(d)/"casino.db", isolation_level=None); c.execute("PRAGMA foreign_keys=ON"); return c
def seed(d):
    P = Platform(d, config=Config()); a = cash(P, 100_00); P.payments.deposit(a, 50_00, "tok_visa", "AA", "d"); return P, a

def test_repro_replace_bypasses_append_only_and_created_at_not_signed(tmp_path):
    P, a = seed(tmp_path); c = raw(tmp_path)
    with pytest.raises(sqlite3.IntegrityError): c.execute("UPDATE transactions SET created_at='2020-01-01'")
    row = list(c.execute("SELECT * FROM transactions WHERE txn_type='deposit'").fetchone()); print("before", row[5], row[7]); row[7] = "2019-01-01T00:00:00+00:00"; row[5] = "JUR-B"
    c.execute("INSERT OR REPLACE INTO transactions VALUES (?,?,?,?,?,?,?,?)", row)      # no trigger dropped, no key used
    print("after", c.execute("SELECT jurisdiction, created_at FROM transactions WHERE txn_type='deposit'").fetchone(), "broken chains:", P.wallet.verify_chain()); assert P.wallet.verify_chain() == []

def test_repro_decided_approval_rewritten_with_replace(tmp_path):
    P, a = seed(tmp_path); r = P.bo_credit("adm1", a, 5_000_00, "big", "k1"); P.bo_decide("adm2", r["pending_approval"], True, "ok"); c = raw(tmp_path)
    row = list(c.execute("SELECT * FROM approvals").fetchone()); row[4], row[7], row[2] = "innocent", "adm9", row[2].replace("big", "small"); c.execute("INSERT OR REPLACE INTO approvals VALUES (?,?,?,?,?,?,?,?,?,?)", row)
    print(dict(P.conn.execute("SELECT requested_by, decided_by FROM approvals").fetchone()), "audit ok:", P.staff.verify_audit()); assert P.staff.verify_audit()

def test_repro_rollback_with_old_signed_heads_is_undetected(tmp_path):
    P, a = seed(tmp_path); old = {t: P.conn.execute(f"SELECT * FROM {t}").fetchall() for t in ("chain_heads", "account_balances")}; hi = P.conn.execute("SELECT MAX(rowid) FROM postings").fetchone()[0]
    ah = tuple(P.conn.execute("SELECT * FROM audit_head").fetchone()); al = P.conn.execute("SELECT MAX(id) FROM audit_log").fetchone()[0]
    P.payments.deposit(a, 77_00, "tok_visa", "AA", "d2"); P.admin_credit(a, 1_00, "later credit", operator="thief"); c = raw(tmp_path); c.execute("PRAGMA foreign_keys=OFF")
    for t in ("postings_no_delete", "transactions_no_delete", "audit_no_delete"): c.execute(f"DROP TRIGGER {t}")
    c.execute("DELETE FROM postings WHERE rowid>?", (hi,)); c.execute("DELETE FROM transactions WHERE txn_id NOT IN (SELECT txn_id FROM postings)")
    for t, rows in old.items():
        c.execute(f"DELETE FROM {t}"); [c.execute(f"INSERT INTO {t} VALUES ({','.join('?'*len(r))})", tuple(r)) for r in rows]
    c.execute("DELETE FROM audit_log WHERE id>?", (al,)); c.execute("INSERT OR REPLACE INTO audit_head VALUES (?,?,?,?,?)", ah)
    print("broken:", P.wallet.verify_chain(), "trial", P.wallet.trial_balance(), "audit ok", P.staff.verify_audit(), "balance", P.wallet.player_balance(a)); assert P.wallet.verify_chain() == [] and P.staff.verify_audit() and P.wallet.trial_balance() == 0

def test_repro_eligibility_state_has_no_integrity_protection(tmp_path):
    P, a = seed(tmp_path); s = sw(P); P.staff.create_user("low", SP, "viewer"); P.players.self_exclude(a, 100); c = raw(tmp_path)
    c.execute("UPDATE players SET self_excluded_until=NULL"); c.execute("UPDATE staff_users SET role='admin'"); c.execute("UPDATE coin_state SET sc_wagered=1000000000"); c.execute("UPDATE payments SET amount=1"); c.execute("UPDATE game_rounds SET payout=0")
    P.monitor._last_chain_check = 0; P.monitor.run_once(); assert not [x for x in P.monitor.state["alerts"] if x["severity"] != "info"] and P.wallet.verify_chain() == [] and P.staff.verify_audit()

def test_control_edits_without_key_detected(tmp_path):
    P, a = seed(tmp_path); c = raw(tmp_path); c.execute("DROP TRIGGER postings_no_update"); c.execute("UPDATE postings SET amount=amount+1 WHERE account_id LIKE 'player%' AND seq=1"); assert P.wallet.verify_chain()

def test_repro_wrong_ledger_key_is_accepted_at_startup(tmp_path):
    """A mistyped/rotated CASINO_LEDGER_KEY: the app starts, signs new rows with the wrong key and changes the committed server seed."""
    os.environ["CASINO_LEDGER_KEY"] = "right-key"
    try:
        P = Platform(tmp_path, config=Config()); a = cash(P, 100_00); h = P.games.server_seed_hash; pub = P.conn.execute("SELECT seed_hash FROM server_seeds").fetchone()[0]; P.conn.close()
        os.environ["CASINO_LEDGER_KEY"] = "rihgt-key"; Q = Platform(tmp_path, config=Config()); Q.games.play_game(a, "coin-flip", 100, {}, "AA")
        print("published hash", pub[:12], "actual active", Q.games.server_seed_hash[:12], "broken", len(Q.wallet.verify_chain())); assert Q.games.server_seed_hash != pub
        Q.conn.close(); os.environ["CASINO_LEDGER_KEY"] = "right-key"; R = Platform(tmp_path, config=Config()); assert R.wallet.verify_chain()       # permanently broken even after the key is corrected
    finally: os.environ.pop("CASINO_LEDGER_KEY")

def test_control_backup_restore_with_and_without_key(tmp_path):
    P, a = seed(tmp_path/"a"); t = Path(__file__).resolve().parent.parent/"tools"/"backup_db.py"; r = subprocess.run([sys.executable, str(t), "--data-dir", str(tmp_path/"a"), "--out", str(tmp_path/"bk")], capture_output=True, text=True); assert r.returncode == 0, r.stderr
    (tmp_path/"r").mkdir(); f = next((tmp_path/"bk").glob("*.db")); shutil.copy(f, tmp_path/"r"/"casino.db")
    with pytest.raises(SystemExit): Platform(tmp_path/"r", config=Config())
    shutil.copy(tmp_path/"a"/"ledger.key", tmp_path/"r"/"ledger.key"); Q = Platform(tmp_path/"r", config=Config()); invariants(Q); assert Q.wallet.player_balance(a) == 150_00 and Q.games.server_seed_hash == P.games.server_seed_hash
    P.conn.close(); r = subprocess.run([sys.executable, str(t), "--data-dir", str(tmp_path/"a"), "--out", str(tmp_path/"bk2")], capture_output=True, text=True); print("backup with server stopped:", r.returncode, r.stderr[-200:])

def test_control_constraints(tmp_path):
    P, a = seed(tmp_path); c = raw(tmp_path)
    with pytest.raises(sqlite3.IntegrityError): c.execute("INSERT INTO postings (posting_id,txn_id,account_id,amount,seq,prev_hash,hash) VALUES ('x','nope','nope',1,1,'','')")

def test_repro_missing_constraints(tmp_path):
    P, a = seed(tmp_path); c = raw(tmp_path)
    c.execute("INSERT INTO payments (payment_id,player_id,jurisdiction,direction,amount,currency,status,created_at) VALUES ('p1','ghost','ZZ','sideways',-5,'XXX','whatever','not a date')")
    c.execute("INSERT INTO sweeps_redemptions (redemption_id,player_id,amount,status,created_at) VALUES ('r1','ghost',-5,'whatever','x')")
    c.execute("INSERT INTO game_rounds (round_id,player_id,game_id,stake,payout,params,outcome,created_at) VALUES ('g1','ghost','none',-1,-1,'','','x')")
    c.execute("INSERT INTO accounts VALUES ('player:x:cash','ghost','cash','USD')")
