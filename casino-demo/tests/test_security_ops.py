"""Security, wallet integrity, adjustable RTP, staff roles/approvals and monitoring."""
import json
import sqlite3
import uuid

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from casino.compliance import ComplianceError
from casino.games import RTP_MAX_BP, RTP_MIN_BP, play_crash, play_wheel
from casino.money import scale, units
from casino.platform import Config, Platform
from casino.table_games import play_fish
from conftest import staff_headers


@pytest.fixture
def client(platform):
    return TestClient(create_app(platform))


def signup(c, name="alice", dob="1990-01-01"):
    r = c.post("/api/signup", json={"username": name, "password": "correct-horse", "name": name.title(),
                                    "dob": dob, "jurisdiction": "JUR-A"})
    assert r.status_code == 201, r.text
    return {"Authorization": "Bearer " + r.json()["token"]}, r.json()["player"]["player_id"]


def signup_body(c, headers):
    return c.post("/api/signup", json={"username": "alice", "password": "correct-horse", "name": "Alice", "dob": "1990-01-01", "jurisdiction": "JUR-A"},
                  headers=headers)


def deposit(c, h, amount=100_000):
    assert c.post("/api/deposit", json={"amount": amount, "idempotency_key": str(uuid.uuid4())}, headers=h).status_code == 201


# ------------------------------------------------------------------ access control
def test_back_office_needs_a_staff_token(client):
    h, pid = signup(client)
    for method, path in [("get", "/api/backoffice/summary"), ("get", "/api/backoffice/players"), ("get", "/api/backoffice/health"),
                         ("get", f"/api/backoffice/players/{pid}"), ("get", "/api/backoffice/rtp"), ("get", "/api/backoffice/audit")]:
        assert getattr(client, method)(path).status_code == 401, path          # nobody
        assert getattr(client, method)(path, headers=h).status_code == 401, path   # a PLAYER token is not a staff token
    assert client.post("/api/backoffice/credit", json={"player": "alice", "amount": 100, "reason": "x", "idempotency_key": "kk1"}).status_code == 401
    assert client.post("/api/backoffice/credit", json={"player": "alice", "amount": 100, "reason": "x", "idempotency_key": "kk2"}, headers=h).status_code == 401


def test_old_open_routes_are_gone(client):
    h, pid = signup(client)
    for method, path in [("get", f"/players/{pid}"), ("post", "/players"), ("post", "/payments/withdrawals"),
                         ("post", "/payments/deposits"), ("post", "/games/dice/rounds"), ("post", f"/players/{pid}/self-exclusion"),
                         ("post", "/backoffice/withdrawals/x/review"), ("get", "/backoffice/ledger/health")]:
        assert getattr(client, method)(path).status_code in (404, 405), path


def test_roles_limit_what_staff_can_do(client):
    h, pid = signup(client)
    viewer, support, finance, admin = (staff_headers(client, r) for r in ("viewer", "support", "finance", "admin"))
    body = {"player": "alice", "amount": 1000, "reason": "goodwill", "idempotency_key": "kk5"}
    assert client.get("/api/backoffice/summary", headers=viewer).status_code == 200
    assert client.post("/api/backoffice/credit", json=body, headers=viewer).status_code == 403
    assert client.post("/api/backoffice/credit", json=body, headers=support).status_code == 403
    assert client.post("/api/backoffice/credit", json=body, headers=finance).status_code == 201
    assert client.post(f"/api/backoffice/players/{pid}/suspend", json={"suspend": True, "reason": "check"}, headers=viewer).status_code == 403
    assert client.post(f"/api/backoffice/players/{pid}/suspend", json={"suspend": True, "reason": "check"}, headers=support).status_code == 200
    assert client.post("/api/backoffice/rtp", json={"game_id": "reef-blaster", "rtp_bp": 9000}, headers=finance).status_code == 403
    assert client.get("/api/backoffice/audit", headers=finance).status_code == 403
    assert client.get("/api/backoffice/audit", headers=admin).status_code == 200


def test_staff_login_limits_and_hashed_sessions(client, platform):
    platform.staff.create_user("boss", "a-long-staff-password", "admin")
    for _ in range(5):
        assert client.post("/api/staff/login", json={"username": "boss", "password": "wrong-password-x"}).status_code == 401
    r = client.post("/api/staff/login", json={"username": "boss", "password": "a-long-staff-password"})
    assert r.status_code == 429                                     # locked out, even with the right password
    h, _ = signup(client)
    tok = h["Authorization"].split()[1]
    assert platform.conn.execute("SELECT COUNT(*) FROM sessions WHERE token=?", (tok,)).fetchone()[0] == 0   # stored hashed
    assert client.get("/api/me", headers=h).status_code == 200
    with pytest.raises(ComplianceError):
        platform.staff.create_user("weak", "short", "admin")


def test_player_login_rate_limit(client):
    signup(client)
    codes = [client.post("/api/login", json={"username": "alice", "password": f"nope-{i}-xx"}).status_code for i in range(7)]
    assert codes[:5] == [401] * 5 and codes[5:] == [429, 429]


def test_geo_comes_from_the_server_not_the_browser(tmp_path):
    # demo mode: the browser's header is ignored
    p = Platform(tmp_path / "a", server_seed="s", config=Config(two_person=False))
    c = TestClient(create_app(p)); h, _ = signup(c); deposit(c, h)
    r = c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}}, headers={**h, "X-Geo-Country": "ZZ"})
    assert r.status_code == 201
    # trusted-proxy mode: only the configured header counts, and no header means blocked
    p2 = Platform(tmp_path / "b", server_seed="s", config=Config(two_person=False, geo_header="CF-IPCountry"))
    c2 = TestClient(create_app(p2))
    assert signup_body(c2, {}).status_code == 403                                  # sign-up needs a permitted location too (FM3-032)
    r2 = signup_body(c2, {"CF-IPCountry": "AA"}); h2 = {"Authorization": "Bearer " + r2.json()["token"]}
    assert c2.post("/api/deposit", json={"amount": 100_000, "idempotency_key": "d"}, headers={**h2, "CF-IPCountry": "AA"}).status_code == 201
    play = lambda hdr: c2.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}}, headers={**h2, **hdr})
    assert play({"CF-IPCountry": "AA"}).status_code == 201
    assert play({"CF-IPCountry": "ZZ"}).json()["error"] == "geo_blocked"
    assert play({"X-Geo-Country": "AA"}).json()["error"] == "geo_blocked"          # the old, spoofable header does nothing
    assert play({}).json()["error"] == "geo_blocked"


def test_prod_refuses_to_start_with_mocks_or_no_staff(tmp_path):
    bad = Platform(tmp_path / "p", server_seed="s", config=Config(env="prod"))
    with pytest.raises(SystemExit) as e:
        create_app(bad)
    msg = str(e.value)
    assert "MOCK" in msg and "CASINO_GEO_HEADER" in msg and "staff account" in msg
    ok = Platform(tmp_path / "q", server_seed="s", config=Config(env="prod", allow_mock_psp=True, allow_mock_kyc=True, geo_header="CF-IPCountry", trust_proxy=True, geo_region_header="CF-Region-Code",
                                                                               accept_single_admin=True))
    ok.staff.create_user("boss", "a-long-staff-password", "admin")
    create_app(ok)
    nogeo = Platform(tmp_path / "r", server_seed="s", config=Config(env="prod", allow_mock_psp=True, allow_mock_kyc=True, allow_no_geo=True, accept_single_admin=True))
    nogeo.staff.create_user("boss", "a-long-staff-password", "admin")
    create_app(nogeo)                                                          # explicit "no location check" is allowed
    assert TestClient(create_app(ok)).get("/docs").status_code == 404           # API docs hidden in prod


def test_client_cannot_send_garbage_that_crashes_a_game(client):
    h, _ = signup(client); deposit(client, h)
    r = client.post("/api/play", json={"game_id": "roulette", "stake": 100, "params": {"bets": [{"type": "red", "amount": "1x0"}]}}, headers=h)
    assert r.status_code == 422
    r = client.post("/api/play", json={"game_id": "rocket-crash", "stake": 100, "params": {"cashout": "abc"}}, headers=h)
    assert r.status_code == 422
    assert client.get("/api/me", headers=h).json()["balance"] == 100_000


# ------------------------------------------------------------------ wallet integrity
def test_bet_and_win_are_all_or_nothing(platform):
    p = platform.register("T", "1990-01-01", "AA", "JUR-A"); pid = p["player_id"]
    platform.admin_credit(pid, 10_000, "seed money")
    before = platform.wallet.player_balance(pid)
    real = platform.wallet.post

    def flaky(**kw):
        if kw["txn_type"] == "win":
            raise RuntimeError("disk error")
        return real(**kw)
    platform.wallet.post = flaky
    seed_nonce = platform.games._next_nonce(pid)
    won = False
    for i in range(300):                               # find a client seed that wins at the next nonce
        pay, _ = platform.games.GAMES_PLAY if False else __import__("casino.games", fromlist=["x"]).play_coin(1000, {"pick": "heads"}, (platform.games.server_seed, platform.games._entropy_seed(pid, f"s{i}"), seed_nonce))
        if pay:
            cs, won = f"s{i}", True
            break
    assert won
    with pytest.raises(RuntimeError):
        platform.games.play_game(pid, "coin-flip", 1000, {"pick": "heads"}, "AA", cs)
    platform.wallet.post = real
    assert platform.wallet.player_balance(pid) == before                       # the stake came back: nothing half-done
    assert platform.conn.execute("SELECT COUNT(*) FROM game_rounds").fetchone()[0] == 0
    assert platform.wallet.trial_balance() == 0 and platform.games._next_nonce(pid) == seed_nonce


def test_bus_failure_never_fails_a_bet_and_events_are_not_lost(platform, monkeypatch):
    p = platform.register("T", "1990-01-01", "AA", "JUR-A"); pid = p["player_id"]
    platform.admin_credit(pid, 10_000, "seed")
    calls = {"n": 0}
    real = platform.bus.publish

    def down(*a, **k):
        calls["n"] += 1
        raise OSError("lake unavailable")
    monkeypatch.setattr(platform.bus, "publish", down)
    r = platform.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "AA")
    assert r["status"] == "settled" and platform.conn.execute("SELECT COUNT(*) FROM outbox").fetchone()[0] > 0
    monkeypatch.setattr(platform.bus, "publish", real)
    platform.wallet.flush_outbox()
    assert platform.conn.execute("SELECT COUNT(*) FROM outbox").fetchone()[0] == 0


def test_staff_credit_must_be_wagered_before_withdrawal(platform):
    p = platform.register("T", "1990-01-01", "AA", "JUR-A"); pid = p["player_id"]
    platform.admin_credit(pid, 100_000, "free money")
    w = platform.payments.request_withdrawal(pid, 100_000, "AA", "w1")
    assert w["status"] == "held"                                               # was paid out before this fix
    assert platform.wallet.player_balance(pid) == 0 and platform.wallet.balance(f"player:{pid}:pending_withdrawal") == 100_000
    platform.payments.review_withdrawal(w["payment_id"], False)               # staff reject returns the money
    assert platform.wallet.player_balance(pid) == 100_000
    for _ in range(10):                                                        # wager it 1x (10 x 10,000)
        platform.games.play_game(pid, "coin-flip", 10_000, {"pick": "heads"}, "AA")
    bal = platform.wallet.player_balance(pid)
    w2 = platform.payments.request_withdrawal(pid, bal, "AA", "w2")
    assert w2["status"] == "paid"
    assert platform.wallet.trial_balance() == 0


def test_idempotency_keys_belong_to_one_player(client):
    ha, pa = signup(client, "alice"); hb, pb = signup(client, "mallory")
    r = client.post("/api/deposit", json={"amount": 5_000, "idempotency_key": "same-key"}, headers=ha).json()
    r2 = client.post("/api/deposit", json={"amount": 100, "idempotency_key": "same-key"}, headers=hb).json()
    assert r2["player_id"] == pb and r2["payment_id"] != r["payment_id"]
    again = client.post("/api/deposit", json={"amount": 5_000, "idempotency_key": "same-key"}, headers=ha).json()
    assert again["payment_id"] == r["payment_id"]                               # a retry still replays safely
    assert client.get("/api/me", headers=ha).json()["balance"] == 5_000


def test_suspended_player_cannot_play_and_withdrawal_is_held(client, platform):
    h, pid = signup(client); deposit(client, h)
    sh = staff_headers(client, "support")
    assert client.post(f"/api/backoffice/players/{pid}/suspend", json={"suspend": True, "reason": "investigating"}, headers=sh).status_code == 200
    r = client.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}}, headers=h)
    assert r.status_code == 403 and r.json()["error"] == "account_suspended"
    w = client.post("/api/withdraw", json={"amount": 1000, "idempotency_key": "w"}, headers=h).json()
    assert w["status"] == "pending_review"                                         # the player is not told about the hold (FM3-017)
    assert platform.payments._get(w["payment_id"])["status"] == "held"
    client.post(f"/api/backoffice/players/{pid}/suspend", json={"suspend": False, "reason": "all in order"}, headers=sh)
    assert client.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}}, headers=h).status_code == 201


# ------------------------------------------------------------------ money maths
def test_payouts_are_exact_integers():
    assert scale(100, 1.15) == 115 and scale(1000, 8.1) == 8100 and scale(3, 1.2) == 3 and scale(5, 1.2) == 6
    assert units(2.9999999999) == 3 and units(2.4) == 2
    for stake in (100, 1000, 12_345):
        for c in range(101, 10_001):
            cash = c / 100
            assert scale(stake, cash) == stake * c // 100


def test_crash_pays_exactly_at_awkward_multipliers():
    for i in range(20_000):
        pay, o = play_crash(100, {"cashout": 1.15}, ("s", "c", i))
        if o["win"]:
            assert pay == 115
            return
    raise AssertionError("no win seen")


# ------------------------------------------------------------------ fairness seed
def test_seed_and_nonce_survive_a_restart_and_rotation_reveals(tmp_path):
    a = Platform(tmp_path, config=Config(two_person=False))
    p = a.register("T", "1990-01-01", "AA", "JUR-A"); a.admin_credit(p["player_id"], 100_000, "seed")
    for _ in range(3):
        a.games.play_game(p["player_id"], "coin-flip", 100, {"pick": "heads"}, "AA", "cs")
    h1, n1 = a.games.server_seed_hash, a.games._next_nonce(p["player_id"])
    assert n1 == 3
    b = Platform(tmp_path, config=Config(two_person=False))                      # restart
    assert b.games.server_seed_hash == h1 and b.games._next_nonce(p["player_id"]) == 3
    r = b.games.play_game(p["player_id"], "coin-flip", 100, {"pick": "heads"}, "AA", "cs")
    assert r["nonce"] == 3                                                       # never reuses an old nonce
    row = b.conn.execute("SELECT seed_hash, nonce, client_seed FROM game_rounds WHERE round_id=?", (r["round_id"],)).fetchone()
    assert (row["seed_hash"], row["nonce"], row["client_seed"]) == (h1, 3, "cs")
    rev = b.games.rotate_seed()
    import hashlib
    assert hashlib.sha256(rev["revealed_seed"].encode()).hexdigest() == h1       # anyone can verify the reveal
    assert b.games.server_seed_hash != h1 and b.games._next_nonce(p["player_id"]) == 0
    assert b.games.fairness()["active_seed_hash"] == b.games.server_seed_hash
    assert [s["seed"] for s in b.games.fairness()["seeds"]][0] is None           # active seed stays secret


def test_cannot_rotate_while_a_round_is_open(platform, tmp_path):
    p = Platform(tmp_path, config=Config(two_person=False))
    pl = p.register("T", "1990-01-01", "AA", "JUR-A"); p.admin_credit(pl["player_id"], 100_000, "seed")
    r = p.games.play_game(pl["player_id"], "blackjack", 1000, {}, "AA")
    if r["status"] == "open":
        with pytest.raises(ComplianceError):
            p.games.rotate_seed()


# ------------------------------------------------------------------ adjustable RTP
def test_rtp_range_is_75_to_96(client, platform):
    assert (RTP_MIN_BP, RTP_MAX_BP) == (7500, 9600)
    admin = staff_headers(client, "admin")
    post = lambda bp, g="reef-blaster": client.post("/api/backoffice/rtp", json={"game_id": g, "rtp_bp": bp}, headers=admin)
    for bad in (7499, 9601, 5500, 0, -1, 10000):
        assert post(bad).status_code == 422, bad
    assert post(7500).status_code == 200 and platform.games.rtp_bp("reef-blaster") == 7500
    assert post(9600).status_code == 200 and platform.games.rtp_bp("reef-blaster") == 9600
    assert post(8123, "sky-ace").status_code == 200
    assert post(9000, "roulette").status_code == 422                              # only the shooters are adjustable
    assert client.post("/api/backoffice/rtp", json={"game_id": "koi-catch", "rtp_bp": 9000.5}, headers=admin).status_code == 422
    assert [h["new_bp"] for h in platform.games.rtp_history()][:3] == [8123, 9600, 7500]


def test_rtp_changes_need_a_second_admin_when_two_person_is_on(tmp_path):
    p = Platform(tmp_path, server_seed="s", config=Config(two_person=True))
    c = TestClient(create_app(p))
    a1, a2 = staff_headers(c, "admin", "ann"), staff_headers(c, "admin", "ben")
    r = c.post("/api/backoffice/rtp", json={"game_id": "reef-blaster", "rtp_bp": 8000}, headers=a1).json()
    assert "pending_approval" in r and p.games.rtp_bp("reef-blaster") == 9600     # nothing changed yet
    aid = r["pending_approval"]
    assert c.post(f"/api/backoffice/approvals/{aid}", json={"approve": True}, headers=a1).json()["error"] == "same_person"
    assert c.post(f"/api/backoffice/approvals/{aid}", json={"approve": True}, headers=a2).status_code == 200
    assert p.games.rtp_bp("reef-blaster") == 8000
    assert p.conn.execute("SELECT approved_by FROM game_settings_history").fetchone()[0] == "ben"
    assert c.post(f"/api/backoffice/approvals/{aid}", json={"approve": True}, headers=a2).json()["error"] == "not_pending"
    # a rejected request changes nothing
    r2 = c.post("/api/backoffice/rtp", json={"game_id": "reef-blaster", "rtp_bp": 7600}, headers=a1).json()
    c.post(f"/api/backoffice/approvals/{r2['pending_approval']}", json={"approve": False}, headers=a2)
    assert p.games.rtp_bp("reef-blaster") == 8000
    assert p.staff.verify_audit()


def test_large_credits_need_a_second_person(tmp_path):
    p = Platform(tmp_path, server_seed="s", config=Config(two_person=True, credit_approval_threshold=100_000))
    c = TestClient(create_app(p)); h, pid = signup(c)
    f, a = staff_headers(c, "finance", "fin"), staff_headers(c, "admin", "adm")
    assert c.post("/api/backoffice/credit", json={"player": "alice", "amount": 100_000, "reason": "approved", "idempotency_key": "kk3"}, headers=f).status_code == 201
    big = c.post("/api/backoffice/credit", json={"player": "alice", "amount": 100_001, "reason": "big", "idempotency_key": "k9"}, headers=f).json()
    assert "pending_approval" in big and c.get("/api/me", headers=h).json()["balance"] == 100_000
    assert c.post(f"/api/backoffice/approvals/{big['pending_approval']}", json={"approve": True}, headers=a).status_code == 200
    assert c.get("/api/me", headers=h).json()["balance"] == 200_001
    assert p.wallet.trial_balance() == 0


def test_shot_hit_chance_follows_the_rtp_and_is_recorded(client, platform):
    h, pid = signup(client); deposit(client, h)
    admin = staff_headers(client, "admin")
    default = client.post("/api/play", json={"game_id": "reef-blaster", "stake": 100, "params": {"target": "clownfish"}}, headers=h).json()
    assert default["outcome"]["chance"] == 0.48 and default["outcome"]["rtp_bp"] == 9600       # unchanged behaviour at 96%
    client.post("/api/backoffice/rtp", json={"game_id": "reef-blaster", "rtp_bp": 7500}, headers=admin)
    r = client.post("/api/play", json={"game_id": "reef-blaster", "stake": 100, "params": {"target": "shark"}}, headers=h).json()
    assert r["outcome"]["chance"] == 0.075 and r["outcome"]["rtp_bp"] == 7500
    row = platform.conn.execute("SELECT rtp_bp FROM game_rounds WHERE round_id=?", (r["round_id"],)).fetchone()
    assert row["rtp_bp"] == 7500
    assert client.get("/api/config").json()["shooter_rtp"] == {}                  # return settings are never shown to players
    other = client.post("/api/play", json={"game_id": "sky-ace", "stake": 100, "params": {"target": "balloon"}}, headers=h).json()
    assert other["outcome"]["rtp_bp"] == 9600                                      # per game, other games untouched


@pytest.mark.parametrize("bp", [7500, 8200, 9600])
def test_long_run_return_matches_the_setting_for_every_target(bp):
    from casino.table_games import FISH
    for target, m in FISH.items():
        n = 120_000 if m <= 10 else 400_000
        paid = sum(play_fish(100, {"target": target}, ("rtp", target, i), rtp=bp / 10000)[0] for i in range(n))
        tol = {2: .02, 3: .02, 5: .025, 10: .035}.get(m, .09)
        assert abs(paid / (100 * n) - bp / 10000) < tol, (bp, target, paid / (100 * n))


def test_payout_for_a_hit_is_exactly_stake_times_multiplier():
    for i in range(2000):
        pay, o = play_fish(333, {"target": "shark"}, ("x", "y", i), rtp=0.75)
        assert pay == (3330 if o["hit"] else 0)


# ------------------------------------------------------------------ monitoring & audit
def test_monitor_flags_a_tampered_ledger_and_a_clean_one_is_quiet(platform):
    p = platform.register("T", "1990-01-01", "AA", "JUR-A"); pid = p["player_id"]
    platform.admin_credit(pid, 100_000, "seed")
    for _ in range(5):
        platform.games.play_game(pid, "reef-blaster", 100, {"target": "clownfish"}, "AA")
    st = platform.monitor.run_once()
    assert [a for a in st["alerts"] if a["severity"] == "critical"] == []
    assert st["ledger"]["trial_balance"] == 0 and st["system"]["disk_free_gb"] > 0
    platform.conn.execute("DROP TRIGGER postings_no_update")     # an attacker with DDL rights; the hash chain must still catch it
    platform.conn.execute("UPDATE postings SET amount = amount + 1 WHERE rowid = (SELECT MIN(rowid) FROM postings)")
    platform.monitor._last_chain_check = 0
    keys = {a["key"] for a in platform.monitor.run_once()["alerts"] if a["severity"] == "critical"}
    assert {"trial_balance", "balance_cache", "hash_chain"} <= keys


def test_monitor_alerts_on_slow_plays_and_errors(platform):
    for _ in range(40):
        platform.metrics.record(True, 400.0, 5.0, 201)
    for _ in range(30):
        platform.metrics.record(False, 5.0, 1.0, 500)
    keys = {a["key"] for a in platform.monitor.run_once()["alerts"]}
    assert {"slow_play", "errors"} <= keys


def test_rtp_drift_alert_needs_enough_rounds(platform):
    pid = platform.register("T", "1990-01-01", "AA", "JUR-A")["player_id"]
    now = platform.clock.now().isoformat()
    rows = [(f"r{i}", pid, "coin-flip", 100, 0, "{}", "{}", now) for i in range(3500)]     # 3,500 losses in a row: not 97%
    platform.conn.executemany("INSERT INTO game_rounds (round_id, player_id, game_id, stake, payout, params, outcome, created_at) VALUES (?,?,?,?,?,?,?,?)", rows)
    g = [x for x in platform.monitor.run_once()["games"] if x["game_id"] == "coin-flip"][0]
    assert g["checked"] and abs(g["z"]) > 4
    assert any(a["key"] == "rtp:coin-flip" for a in platform.monitor.state["alerts"])
    platform.conn.execute("DELETE FROM game_rounds WHERE round_id > 'r1000'")
    g = [x for x in platform.monitor.run_once()["games"] if x["game_id"] == "coin-flip"][0]
    assert not g["checked"]


def test_audit_log_is_tamper_evident_and_records_actions(client, platform):
    h, pid = signup(client)
    f = staff_headers(client, "finance")
    client.post("/api/backoffice/credit", json={"player": "alice", "amount": 500, "reason": "audit me", "idempotency_key": "kk4"}, headers=f)
    rows = platform.staff.audit_rows()
    assert any(r["action"] == "credit" and r["detail"]["reason"] == "audit me" for r in rows)
    assert platform.staff.verify_audit()
    platform.conn.execute("DROP TRIGGER audit_no_update")        # an attacker with DDL rights; the keyed chain must still catch it
    platform.conn.execute("UPDATE audit_log SET staff='someone-else' WHERE action='credit'")
    assert not platform.staff.verify_audit()
    assert client.get("/api/backoffice/health", headers=f).json()["audit_chain_ok"] is False


def test_back_office_page_and_headers(client):
    r = client.get("/backoffice")
    assert r.status_code == 200 and "Back office" in r.text and r.headers["x-frame-options"] == "DENY"
    assert "/api/backoffice/credit" not in client.get("/").text            # the player site no longer carries any back-office code
    assert client.get("/api/fairness").json()["active_seed_hash"]


def test_back_office_health_is_never_stale(client, platform):
    h, pid = signup(client)
    sh = staff_headers(client, "viewer")
    platform.admin_credit(pid, 100_000, "seed money")
    first = client.get("/api/backoffice/health", headers=sh).json()
    assert first["games"] == []
    client.post("/api/deposit", json={"amount": 1000, "idempotency_key": "z"}, headers=h)
    platform.games.play_game(pid, "reef-blaster", 100, {"target": "shark"}, "AA")
    forced = client.get("/api/backoffice/health?fresh=true", headers=sh).json()     # the Refresh button
    assert [g["game_id"] for g in forced["games"]] == ["reef-blaster"]
