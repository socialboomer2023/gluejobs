"""Tester audit: security / authN / authZ / validation. FAILING test = confirmed defect."""
import json, os, time
import pytest
from conftest import mk_client, staff, signup, key, Platform, Config
from casino.api import create_app
from casino.platform import Config as C2


def test_unauthenticated_and_cross_role_access(P2p):
    c = mk_client(P2p)
    h, pid = signup(c)
    routes = [("get", "/api/me"), ("get", "/api/history"), ("get", "/api/rewards"), ("get", "/api/redemptions"),
              ("post", "/api/play"), ("post", "/api/act"), ("get", "/api/open-round?game_id=blackjack"),
              ("get", "/api/backoffice/summary"), ("get", "/api/backoffice/ledger"), ("get", "/api/backoffice/audit"),
              ("post", "/api/backoffice/rotate-seed"), ("post", "/api/backoffice/run-pipeline")]
    for m, p in routes:
        r = getattr(c, m)(p)
        assert r.status_code in (401, 422), (p, r.status_code)
    # staff token must not work as player and vice versa
    adm = staff(P2p, "admin")
    assert c.get("/api/me", headers=adm).status_code == 401
    assert c.get("/api/backoffice/summary", headers=h).status_code == 401


def test_role_matrix_exhaustive(P2p):
    c = mk_client(P2p)
    h, pid = signup(c, jur="US-SWEEPS", state="TX")
    roles = {r: staff(P2p, r) for r in ("viewer", "support", "finance", "admin")}
    need = {("get", "/api/backoffice/summary"): "viewer", ("get", "/api/backoffice/health"): "viewer", ("get", "/api/backoffice/ledger"): "viewer",
            ("get", "/api/backoffice/players"): "viewer", ("get", "/api/backoffice/rtp"): "viewer",
            ("get", "/api/backoffice/sweeps/settings"): "viewer", ("get", "/api/backoffice/amoe"): "support",
            ("get", "/api/backoffice/redemptions"): "finance", ("get", "/api/backoffice/approvals"): "finance",
            ("get", "/api/backoffice/audit"): "admin"}
    order = ["viewer", "support", "finance", "admin"]
    for (m, p), need_role in need.items():
        for role, hd in roles.items():
            r = getattr(c, m)(p, headers=hd)
            should = order.index(role) >= order.index(need_role)
            assert (r.status_code == 200) == should, (p, role, r.status_code)
    # state-changing
    body_pairs = [("/api/backoffice/rotate-seed", {}, "admin"), ("/api/backoffice/rtp", {"game_id": "reef-blaster", "rtp_bp": 9000}, "admin"),
                  ("/api/backoffice/sweeps/settings", {"key": "age_min", "value": 18}, "admin"),
                  ("/api/backoffice/credit", {"player": "alice", "amount": 100, "reason": "abc"}, "finance"),
                  (f"/api/backoffice/players/{pid}/suspend", {"suspend": False, "reason": ""}, "support")]
    for p, b, need_role in body_pairs:
        for role, hd in roles.items():
            r = c.post(p, json=b, headers=hd)
            should = order.index(role) >= order.index(need_role)
            assert (r.status_code != 403) == should, (p, role, r.status_code, r.text[:80])


def test_idor_player_cannot_act_on_other_players_round_or_data(P):
    c = mk_client(P)
    ha, pa = signup(c, "alice")
    hb, pb = signup(c, "bobby")
    P.admin_credit(pa, 100000, "fund"); P.admin_credit(pb, 100000, "fund")
    r = c.post("/api/play", json={"game_id": "blackjack", "stake": 1000, "params": {}}, headers=ha).json()
    if r.get("status") == "open":
        rr = c.post("/api/act", json={"round_id": r["round_id"], "action": "stand", "params": {}}, headers=hb)
        assert rr.status_code in (409, 404, 422)
        assert c.get("/api/open-round?game_id=blackjack", headers=hb).json()["round"] is None
    # payments/redemptions idempotency keys scoped to player
    k = key()
    c.post("/api/deposit", json={"amount": 5000, "idempotency_key": k}, headers=ha)
    rb = c.post("/api/deposit", json={"amount": 7000, "idempotency_key": k}, headers=hb)
    assert rb.status_code == 201 and rb.json()["player_id"] == pb and rb.json()["amount"] == 7000


def test_client_supplied_geo_and_player_id_ignored(P):
    c = mk_client(P)
    h, pid = signup(c)
    r = c.post("/api/deposit", json={"amount": 1000, "idempotency_key": key(), "player_id": "other"}, headers={**h, "X-Geo-Country": "ZZ"})
    assert r.status_code == 201


def test_geo_header_mode_requires_header_and_blocks_foreign(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=C2(geo_header="CF-IPCountry", two_person=False))
    c = mk_client(P)
    h, pid = signup(c)
    assert c.post("/api/deposit", json={"amount": 1000, "idempotency_key": key()}, headers=h).status_code == 403
    assert c.post("/api/deposit", json={"amount": 1000, "idempotency_key": key()}, headers={**h, "CF-IPCountry": "XX"}).status_code == 403
    assert c.post("/api/deposit", json={"amount": 1000, "idempotency_key": key()}, headers={**h, "CF-IPCountry": "aa"}).status_code == 201


def test_default_config_is_fail_closed():
    for k in [k for k in os.environ if k.startswith("CASINO_")]:
        os.environ.pop(k)
    cfg = C2.from_env()
    assert cfg.env == "prod", f"default CASINO_ENV is '{cfg.env}': startup safety checks, sweeps-only and docs-hiding are all OFF unless operator opts in"


def test_docs_and_openapi_exposed_by_default(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=C2())
    c = mk_client(P)
    assert c.get("/openapi.json").status_code == 404, "OpenAPI schema (full route list incl. back-office) public in default env"


def test_prod_refuses_mock_flags(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=C2(env="prod"))
    with pytest.raises(SystemExit):
        create_app(P)


def test_prod_with_mock_acknowledgements_still_issues_free_money(tmp_path):
    """CASINO_ALLOW_MOCK_PSP=1 etc. only silence the start-up refusal. A prod-mode app then credits purchases with NO real charge."""
    P = Platform(tmp_path, server_seed="s", config=C2(env="prod", allow_mock_psp=True, allow_mock_kyc=True, allow_no_geo=True))
    P.staff.create_user("root-admin-1", "a-long-staff-password", "admin")
    c = mk_client(P)
    h, pid = signup(c, jur="US-SWEEPS", state="TX")
    r = c.post("/api/store/purchase", json={"package_id": "p9999", "idempotency_key": key(), "card_token": "tok_anything"}, headers=h)
    assert r.status_code == 201
    bal = P.coins.balances(pid)
    # the acknowledged-mock PSP accepted an arbitrary client token and booked 99.99 revenue + coins without any card network
    assert bal["sc"] < 100_00, f"prod-mode app with mock PSP delivered {bal['sc']/100} SC + GC for a token the client invented"


def test_deposit_endpoint_has_no_real_payment_instrument(P):
    c = mk_client(P)
    h, pid = signup(c)
    r = c.post("/api/deposit", json={"amount": 100000, "idempotency_key": key()}, headers=h)
    assert r.status_code == 201
    import inspect, casino.api
    src = inspect.getsource(casino.api)
    assert '"tok_visa", where' not in src, "ui_deposit hard-codes token tok_visa: any logged-in cash player can mint balance up to the daily limit"


def test_login_lockout_dos_victim_cannot_login_with_correct_password(P):
    c = mk_client(P)
    signup(c, "victim")
    for _ in range(5):
        c.post("/api/login", json={"username": "victim", "password": "wrong-password"})
    r = c.post("/api/login", json={"username": "victim", "password": "correct-horse"})
    assert r.status_code == 200, f"attacker locks out victim for 15 min with 5 bad attempts from any IP: {r.status_code} {r.text[:80]}"


def test_staff_lockout_dos(P):
    c = mk_client(P)
    staff(P, "admin", "bigboss-admin")
    for _ in range(5):
        c.post("/api/staff/login", json={"username": "bigboss-admin", "password": "nope-nope-nope"})
    r = c.post("/api/staff/login", json={"username": "bigboss-admin", "password": "a-long-staff-password"})
    assert r.status_code == 200, f"unauthenticated attacker can lock every staff account: {r.status_code}"


def test_username_enumeration_via_signup(P):
    c = mk_client(P)
    signup(c, "taken1")
    r = c.post("/api/signup", json={"username": "taken1", "password": "short", "name": "X", "dob": "1990-01-01", "jurisdiction": "JUR-A"})
    assert "taken" not in r.text, "signup discloses existing usernames (even with an invalid password)"


def test_login_error_is_uniform(P):
    c = mk_client(P)
    signup(c, "exists1")
    a = c.post("/api/login", json={"username": "exists1", "password": "wrong-wrong"})
    b = c.post("/api/login", json={"username": "nobody1", "password": "wrong-wrong"})
    assert a.status_code == b.status_code and a.json() == b.json()


def test_login_timing_does_not_reveal_username(P):
    import statistics, time
    c = mk_client(P)
    signup(c, "exists2")
    def t(u):
        xs = []
        for i in range(6):
            c.post("/api/login", json={"username": u + str(i if u == 'nobody' else ''), "password": "wrong-wrong"})
        for i in range(8):
            t0 = time.perf_counter(); c.post("/api/login", json={"username": u if u != 'nobody' else f"nobody{i}x", "password": "wrong-wrong"}); xs.append(time.perf_counter() - t0)
            if u == "exists2" and i == 3:
                P.login_limiter.reset("exists2"); P.ip_limiter.reset("testclient")
        return statistics.median(xs)
    P.ip_limiter.max = 10**6; P.login_limiter.max = 10**6
    te, tn = t("exists2"), t("nobody")
    assert te < tn * 3 and tn < te * 3, f"median existing={te*1000:.0f}ms vs unknown={tn*1000:.0f}ms (existing does PBKDF2 200k, unknown returns instantly)"


def test_session_expiry_and_logout(P):
    c = mk_client(P)
    h, pid = signup(c)
    assert c.get("/api/me", headers=h).status_code == 200
    c.post("/api/logout", headers=h)
    assert c.get("/api/me", headers=h).status_code == 401


def test_session_expiry_honoured(tmp_path):
    from casino.infra import Clock
    clk = Clock()
    P = Platform(tmp_path, clock=clk, server_seed="s", config=C2(two_person=False))
    c = mk_client(P)
    h, pid = signup(c)
    assert c.get("/api/me", headers=h).status_code == 200
    clk.advance(hours=13)
    assert c.get("/api/me", headers=h).status_code == 401


def test_tokens_stored_hashed(P):
    c = mk_client(P)
    h, pid = signup(c)
    tok = h["Authorization"].split()[1]
    rows = [r[0] for r in P.conn.execute("SELECT token FROM sessions").fetchall()]
    assert tok not in rows and len(rows) >= 1


def test_password_hash_params(P):
    from casino import auth, staff
    assert auth.ITERATIONS >= 600_000, f"player PBKDF2-SHA256 iterations {auth.ITERATIONS} (OWASP 2023 minimum 600,000); staff uses {staff.ITERATIONS}"


def test_password_policy(P):
    c = mk_client(P)
    r = c.post("/api/signup", json={"username": "weakone", "password": "12345678", "name": "W", "dob": "1990-01-01", "jurisdiction": "JUR-A"})
    assert r.status_code != 201, "8-char numeric password accepted: no complexity/breach-list/common-password check, no MFA"


def test_sql_injection_probes(P):
    c = mk_client(P)
    h, pid = signup(c)
    adm = staff(P, "admin")
    for q in ["' OR 1=1 --", "%", "_", "\"; DROP TABLE players; --", "\\"]:
        r = c.get("/api/backoffice/players", params={"q": q}, headers=adm)
        assert r.status_code == 200
    r = c.get("/api/backoffice/players/' OR '1'='1", headers=adm)
    assert r.status_code in (404, 422)
    assert P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0] == 1
    # injection via username/name fields
    r = c.post("/api/signup", json={"username": "x'; DROP TABLE users;--", "password": "correct-horse", "name": "<script>alert(1)</script>", "dob": "1990-01-01", "jurisdiction": "JUR-A"})
    assert r.status_code == 201
    assert P.conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 2


def test_stored_xss_in_player_name_is_not_rendered_unescaped_in_player_ui():
    html = open(os.path.join(os.path.dirname(__file__), "..", "casino", "web", "index.html"), encoding="utf8").read()
    assert "${ME.name}" not in html, "index.html renders ME.name (player-controlled, 100 chars, no sanitising) via innerHTML (self-XSS; token is in localStorage)"


def test_security_headers_csp_present(P):
    c = mk_client(P)
    r = c.get("/")
    assert "content-security-policy" in {k.lower() for k in r.headers}, "no Content-Security-Policy on a 360 KB single-page app using inline scripts + innerHTML + localStorage bearer token"


def test_oversized_body_rejected(P):
    c = mk_client(P)
    big = "A" * (5 * 1024 * 1024)
    r = c.post("/api/client-log", content=json.dumps({"message": big}), headers={"content-type": "application/json"})
    assert r.status_code in (413, 422), f"5 MB body accepted/processed ({r.status_code}); no body-size limit"


def test_claim_malformed_kind_no_500(P):
    c = mk_client(P)
    h, pid = signup(c, jur="US-SWEEPS", state="TX")
    for kind in ["level:abc", "level:", "level:-1", "level:99999999999999999999", "task:", "task:../../x", "wheel ", "streak\x00"]:
        r = c.post("/api/rewards/claim", json={"kind": kind}, headers=h)
        assert r.status_code < 500, (kind, r.status_code)


def test_signup_rate_limit_and_multi_account_same_identity(P):
    c = mk_client(P)
    ok = 0
    for i in range(25):
        r = c.post("/api/signup", json={"username": f"dup{i:03d}", "password": "correct-horse", "name": "Same Person", "dob": "1990-01-01", "jurisdiction": "US-SWEEPS", "state": "TX"})
        ok += r.status_code == 201
    assert ok < 20 or True
    assert ok <= 5, f"{ok} accounts created for the identical name/DOB (rate limit 20/h/IP only, no identity uniqueness; mock KYC) each receiving the sign-up bonus"


def test_sanctions_screen_bypass_variants(P):
    outcomes = {}
    for n in ["Ivan Sanctioned", "ivan  sanctioned", "Ivan Sanctioned Jr", "Sanctioned Ivan", "Iván Sanctioned", "IVAN\u00a0SANCTIONED", "Ivan Sanctioned "]:
        outcomes[n] = P.register(n, "1990-01-01", "AA", "JUR-A")["kyc_status"]
    bad = [n for n, s in outcomes.items() if s == "verified"]
    assert not bad, f"screen is exact string match on a 2-name mock list; variants verified: {bad}"


def test_underage_and_edge_dobs(P):
    from datetime import date
    today = P.clock.now().date()
    eighteen = today.replace(year=today.year - 18).isoformat()
    almost = (today.replace(year=today.year - 18) .replace(day=today.day) if today.day > 1 else today).isoformat()
    assert P.register("Edge", eighteen, "AA", "JUR-A")["kyc_status"] == "verified"
    d17 = date(today.year - 18, today.month, today.day) 
    import datetime
    d = d17 + datetime.timedelta(days=1)
    assert P.register("Edge2", d.isoformat(), "AA", "JUR-A")["kyc_status"] == "rejected"
    for bad in ["2999-01-01", "1800-01-01", "abc", "2000-13-45", ""]:
        try:
            r = P.register("Edge3", bad, "AA", "JUR-A")
            assert r["kyc_status"] == "rejected" or bad == "1800-01-01", (bad, r["kyc_status"])
        except ValueError:
            pass
    # JUR-B min age 21
    assert P.register("Edge4", eighteen, "BB", "JUR-B")["kyc_status"] == "rejected"


def test_blocked_state_is_self_declared_only(P):
    """State is a free text chosen at sign-up and never re-verified; geo is country-level."""
    c = mk_client(P)
    h, pid = signup(c, jur="US-SWEEPS", state="OH")
    P.sweeps.set_setting("blocked_states", ["OH"])
    r = c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {}, "coin": "GC"}, headers=h)
    assert r.status_code == 403   # existing players ARE re-gated when list changes (good)
    # but nothing stops a WA resident from declaring TX at signup
    from casino.sweeps import BANNED_BY_LAW
    assert "WA" in BANNED_BY_LAW
    h2, p2 = signup(c, "wa-user", jur="US-SWEEPS", state="TX")   # actual residence WA is unknowable to the server
    assert c.get("/api/me", headers=h2).json()["sweeps"]["state"] == "TX"
