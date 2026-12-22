import json, time, pytest
from h import *
from casino import staff as S

ROUTES = [  # method, path, minimum role, body
 ("GET","/api/staff/me","viewer",None),("GET","/api/backoffice/summary","viewer",None),("GET","/api/backoffice/health","viewer",None),
 ("GET","/api/backoffice/players","viewer",None),("GET","/api/backoffice/players/{pid}","viewer",None),
 ("POST","/api/backoffice/players/{pid}/suspend","support",{"suspend":False}),
 ("POST","/api/backoffice/credit","finance",{"player":"{pid}","amount":100,"reason":"test","idempotency_key":"{k}"}),
 ("GET","/api/backoffice/sweeps/settings","viewer",None),("POST","/api/backoffice/sweeps/settings","admin",{"key":"age_min","value":21}),
 ("GET","/api/backoffice/redemptions","finance",None),("POST","/api/backoffice/redemptions/nope/review","finance",{"approve":False}),
 ("GET","/api/backoffice/amoe","support",None),("POST","/api/backoffice/amoe/nope/review","finance",{"approve":False}),
 ("POST","/api/backoffice/withdrawals/nope/review","finance",{"approve":False}),("GET","/api/backoffice/stuck-payments","finance",None),
 ("POST","/api/backoffice/stuck-payments/resolve","admin",{"kind":"payment","id":"12345678"}),("POST","/api/backoffice/aml-cases/nope/resolve","admin",{"outcome":"cleared","note":"abc"}),
 ("GET","/api/backoffice/rtp","viewer",None),("POST","/api/backoffice/rtp","admin",{"game_id":"reef-blaster","rtp_bp":9500}),
 ("GET","/api/backoffice/approvals","finance",None),("POST","/api/backoffice/approvals/nope","admin",{"approve":False}),
 ("GET","/api/backoffice/audit","admin",None),("POST","/api/backoffice/rotate-seed","admin",None),("GET","/api/backoffice/ledger","viewer",None),
 ("POST","/api/backoffice/run-pipeline","admin",None)]

def test_control_role_matrix(tmp_path):
    P = plat(tmp_path, two_person=True); c = api(P); u, ph, pid = signup(c); H = {r: staff(P, r) for r in S.ROLES}
    covered = {(m, p) for m, p, _, _ in ROUTES}; declared = set()
    for r in c.app.routes:
        p = getattr(r, "path", "")
        if p.startswith("/api/backoffice"): declared |= {m for m in r.methods}
    n_decl = sum(1 for r in c.app.routes if getattr(r, "path", "").startswith("/api/backoffice")); assert n_decl == len(ROUTES) - 1, n_decl
    bad = []; n = 0
    for m, path, need, body in ROUTES:
        path = path.replace("{pid}", pid)
        for who, hd in [("none", {}), ("player", ph), ("fake", {"Authorization": "Bearer stf_x"}), *H.items()]:
            if path.endswith("run-pipeline") and who == "admin": continue
            b = json.loads(json.dumps(body).replace("{pid}", pid).replace("{k}", k())) if body else None
            code = c.request(m, path, headers=hd, json=b).status_code; n += 1
            want = who in H and S.RANK[who] >= S.RANK[need]
            if want == (code in (401, 403)): bad.append((m, path, who, code))
    print(n, "combinations checked; mismatches:", bad); assert not bad
    assert c.get("/api/me", headers=H["admin"]).status_code == 401

def test_control_idor(tmp_path):
    P = plat(tmp_path); c = api(P); _, h1, p1 = signup(c); _, h2, p2 = signup(c)
    r = c.post("/api/play", headers=h1, json={"game_id": "gem-mines", "stake": 100, "params": {"mines": 3}}).json()
    assert c.post("/api/act", headers=h2, json={"round_id": r["round_id"], "action": "reveal", "params": {"cell": 1}}).status_code == 409
    a = c.post("/api/play", headers=h1, json={"game_id": "coin-flip", "stake": 100, "idempotency_key": "kk"}).json()
    b = c.post("/api/play", headers=h2, json={"game_id": "coin-flip", "stake": 100, "idempotency_key": "kk"}).json()
    assert a["round_id"] != b["round_id"] and not b.get("replayed")
    assert "mines" not in json.dumps(c.get("/api/open-round?game_id=gem-mines", headers=h1).json()["round"]["outcome"]["mine_cells"])

def test_control_injection_and_bad_input_no_500(tmp_path):
    P = plat(tmp_path); c = api(P); _, h, pid = signup(c, name="<img src=x onerror=alert(1)>"); A = staff(P)
    bad500 = []
    evil = ["' OR 1=1 --", "%", "_", "\x00", "a" * 5000, "💣", "../../etc/passwd"]
    for e in evil:
        for path in ("/api/backoffice/players", "/api/open-round"):
            r = c.get(path, params={"q": e, "game_id": e}, headers=A if "back" in path else h)
            if r.status_code >= 500: bad500.append((path, e[:20], r.status_code))
        for m, path, b in [("POST", "/api/login", {"username": e[:40], "password": e[:200]}), ("POST", "/api/act", {"round_id": e, "action": e, "params": {}}), ("POST", "/api/rewards/claim", {"kind": e[:40]})]:
            r = c.request(m, path, json=b, headers=h if path != "/api/login" else {})
            if r.status_code >= 500: bad500.append((path, e[:20], r.status_code))
    vals = [None, True, 1.5, -1, 0, "NaN", "1e400", [], {}, [[]], [{}], 10**30, "x", {"type": "red"}, [1, 2, 3], [{"type": [], "amount": 1}], [{"type": "straight", "value": {}, "amount": 100}], [{"type": "red", "amount": 1e308}]]
    games = {"dice-over-under": "target", "coin-flip": "pick", "rocket-crash": "cashout", "roulette": "bets", "peg-drop": "risk", "baccarat": "bet", "reef-blaster": "target", "gem-mines": "mines", "multihand-blackjack": "hands", "pairs-blackjack": "side", "dragon-throne": "x"}
    for g, p in games.items():
        for v in vals:
            r = c.post("/api/play", headers=h, content=json.dumps({"game_id": g, "stake": 100, "params": {p: v}}))
            if r.status_code >= 500: bad500.append((g, p, str(v)[:30], r.status_code))
    for key, v in [("vip", [1]), ("vip", []), ("vip", [None]), ("tasks", [None]), ("packages", [{"id": []}]), ("packages", [1]), ("wheel", [{}]), ("redemption", {"fee_pct": True}), ("streak", None), ("blocked_states", [""])]:
        r = c.post("/api/backoffice/sweeps/settings", headers=A, json={"key": key, "value": v})
        if r.status_code >= 500: bad500.append(("settings", key, str(v), r.status_code))
    print("5xx responses:", bad500); invariants(P)
    (tmp_path / "x").write_text(str(bad500))
    assert not [b for b in bad500 if b[0] != "settings"], bad500

def test_repro_settings_validation_500(tmp_path):
    P = plat(tmp_path); c = api(P); A = staff(P)
    codes = {str(v): c.post("/api/backoffice/sweeps/settings", headers=A, json={"key": key, "value": v}).status_code for key, v in [("vip", [1]), ("vip", [None]), ("packages", [{"id": []}])]}
    print(codes); assert 500 in codes.values()

def test_repro_oversized_params_stored_forever(tmp_path):
    """Any player can store ~1 MB per 1.00 GC round, in game_rounds twice plus the event file."""
    P = plat(tmp_path); c = api(P); _, h, pid = signup(c); junk = "A" * 900_000
    n = 10; t = time.time()
    for i in range(n):
        r = c.post("/api/play", headers=h, json={"game_id": "roulette", "stake": 100, "params": {"bets": [{"type": "red", "amount": 100, "note": junk}]}}); assert r.status_code == 201, r.text[:200]
    dt = time.time() - t
    P.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    db = sum(f.stat().st_size for f in tmp_path.glob("casino.db*")); lake = sum(f.stat().st_size for f in (tmp_path/"lake").rglob("*") if f.is_file())
    print(f"{n} rounds in {dt:.2f}s wrote db={db/1e6:.1f} MB lake={lake/1e6:.1f} MB; at the 600/min throttle = {(db+lake)/n*600/1e9:.2f} GB/min per account")
    hist = c.get("/api/history", headers=h); print("history response MB", len(hist.content)/1e6); assert db + lake > 25e6

def test_control_mfa_replay_bruteforce(tmp_path):
    P = plat(tmp_path, require_staff_mfa=True); c = api(P); P.staff.create_user("amira", SP, "admin")
    assert c.post("/api/staff/login", json={"username": "amira", "password": SP}).json()["error"] == "mfa_not_enrolled"
    sec = P.staff.enroll_mfa("amira")["secret"]; step = int(P.clock.now().timestamp() // 30)
    row = P.conn.execute("SELECT totp_secret FROM staff_users").fetchone()[0]; import base64; assert base64.b32decode(sec).hex() != row
    P.staff_limiter.reset("staff:amira|testclient"); P.staff_limiter.reset("staffip:testclient")
    good = S.totp(sec, step); b = {"username": "amira", "password": SP, "otp": good}
    assert c.post("/api/staff/login", json=b).status_code == 200; assert c.post("/api/staff/login", json=b).status_code == 401
    codes = [c.post("/api/staff/login", json={**b, "otp": f"{i:06d}"}).status_code for i in range(8)]; print(codes); assert 429 in codes

def test_repro_staff_ip_lockout_shared(tmp_path):
    """5 failures from one address lock EVERY staff member at that address (office NAT, or any proxy without CASINO_TRUST_PROXY)."""
    P = plat(tmp_path); c = api(P); P.staff.create_user("amira", SP, "admin")
    for i in range(5): c.post("/api/staff/login", json={"username": "nobody", "password": "x"})
    r = c.post("/api/staff/login", json={"username": "amira", "password": SP}); print(r.status_code, r.json()); assert r.status_code == 429

def test_repro_failed_staff_logins_leave_no_audit(tmp_path):
    P = plat(tmp_path); c = api(P); P.staff.create_user("amira", SP, "admin"); n = len(P.staff.audit_rows())
    for i in range(4): c.post("/api/staff/login", json={"username": "amira", "password": "x"})
    assert len(P.staff.audit_rows()) == n

def test_repro_login_hash_blocks_everyone(tmp_path):
    """PBKDF2 (600k) runs under the global request lock."""
    import threading
    P = plat(tmp_path); c = api(P); _, h, pid = signup(c)
    t = time.perf_counter(); c.post("/api/login", json={"username": "zz", "password": "x"}); one = time.perf_counter() - t
    print(f"one login attempt holds the global lock {one*1000:.0f} ms"); assert one > .1

def test_control_proxy_headers(tmp_path):
    P = plat(tmp_path, geo_header="CF-IPCountry", trust_proxy=True); c = api(P); _, h, pid = signup(c)
    b = {"game_id": "coin-flip", "stake": 100}
    assert c.post("/api/play", headers=h, json=b).status_code == 403
    assert c.post("/api/play", headers={**h, "CF-IPCountry": "FR"}, json=b).status_code == 403
    assert c.post("/api/play", headers={**h, "CF-IPCountry": "US"}, json=b).status_code == 201

def test_repro_geo_not_applied_to_signup_claims_amoe(tmp_path):
    P = plat(tmp_path, geo_header="CF-IPCountry", sweeps_only=True); c = api(P); fr = {"CF-IPCountry": "FR"}
    r = c.post("/api/signup", headers=fr, json={"username": "paris1", "password": PW, "name": "A B", "dob": "1990-01-01", "state": "TX"}); h = {"Authorization": "Bearer " + r.json()["token"], **fr}
    res = {"signup": r.status_code, "wheel": c.post("/api/rewards/claim", headers=h, json={"kind": "wheel"}).status_code, "streak": c.post("/api/rewards/claim", headers=h, json={"kind": "streak"}).status_code,
           "amoe": c.post("/api/amoe", headers=h).status_code, "play": c.post("/api/play", headers=h, json={"game_id": "coin-flip", "stake": 100}).status_code}
    print(res); assert res == {"signup": 201, "wheel": 201, "streak": 201, "amoe": 201, "play": 403}

def test_repro_state_is_self_declared_and_never_checked(tmp_path):
    P = plat(tmp_path, geo_header="CF-IPCountry", sweeps_only=True); c = api(P); ca = {"CF-IPCountry": "US", "CF-Region-Code": "CA", "CF-Region": "California"}
    assert c.post("/api/signup", headers=ca, json={"username": "cal1", "password": PW, "name": "A B", "dob": "1990-01-01", "state": "CA"}).status_code == 403
    r = c.post("/api/signup", headers=ca, json={"username": "cal1", "password": PW, "name": "A B", "dob": "1990-01-01", "state": "TX"}); assert r.status_code == 201
    assert c.post("/api/play", headers={"Authorization": "Bearer " + r.json()["token"], **ca}, json={"game_id": "coin-flip", "stake": 100, "coin": "SC"}).status_code == 201

def test_control_session_revocation(tmp_path):
    P = plat(tmp_path); c = api(P); u, h, pid = signup(c); t2 = c.post("/api/login", json={"username": u, "password": PW}).json()["token"]
    c.post("/api/change-password", headers=h, json={"old_password": PW, "new_password": "another-pass-22"}); assert c.get("/api/me", headers={"Authorization": "Bearer " + t2}).status_code == 401
    P.clock.advance(hours=13); assert c.get("/api/me", headers=h).status_code == 401
