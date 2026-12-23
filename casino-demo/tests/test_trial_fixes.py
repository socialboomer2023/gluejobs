"""Regression tests for the fixes made before the trial session (round 3 audit, FM3-*)."""
import asyncio
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from casino import games as games_mod
from casino.api import create_app
from casino.compliance import ComplianceError
from casino.games import GAMES
from casino.platform import Config, Platform
from casino.staff import totp
from tests.conftest import staff_headers

ROOT = Path(__file__).resolve().parent.parent
KEY = "unit-test-ledger-key-0123456789"
TOOLS = ROOT / "tools"


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.delenv("CASINO_LEDGER_KEY", raising=False)
    monkeypatch.delenv("CASINO_ADOPT_LEGACY", raising=False)


def cfg(**kw):
    return Config(**{"two_person": False, "sweeps_only": True, "signups_per_hour": 10**6, **kw})


def new_player(c, name="alice1"):
    r = c.post("/api/signup", json={"username": name, "password": "correct-horse-1", "name": "Test", "dob": "1990-01-01", "state": "TX"})
    assert r.status_code == 201, r.text
    return {"Authorization": "Bearer " + r.json()["token"]}, r.json()["player"]["player_id"]


def play(c, h, game="roulette", stake=100, params=None, **kw):
    if params is None:
        params = {"bets": [{"type": "red", "amount": stake}]} if game == "roulette" else {}
    return c.post("/api/play", json={"game_id": game, "stake": stake, "params": params, **kw}, headers=h)


def close(P):
    P.conn.close()
    if P._writer_lock:
        P._writer_lock.close()


def tool(name, *args, data=None, stdin=None):
    env = {**os.environ, "PYTHONPATH": str(ROOT)}
    if data:
        env["CASINO_DATA_DIR"] = str(data)
    return subprocess.run([sys.executable, str(TOOLS / name), *map(str, args)], capture_output=True, text=True, env=env, input=stdin)


# ---------------------------------------------------------------- FM3-012: game options
@pytest.fixture
def client(tmp_path):
    P = Platform(tmp_path, server_seed="unit-test-seed", config=cfg())
    c = TestClient(create_app(P))
    c.P = P
    return c


def valid_options(gid):
    return {"roulette": {"bets": [{"type": "red", "amount": 100}]}, "baccarat": {"bet": "player"}}.get(
        gid, {"target": next(iter(games_mod.SHOOTERS[gid]))} if gid in games_mod.SHOOTERS else {})


@pytest.mark.parametrize("gid", sorted(GAMES))
def test_unknown_game_option_is_refused_and_a_normal_round_still_works(client, gid):
    h, _ = new_player(client)
    r = play(client, h, gid, params={**valid_options(gid), "junk": "x"})
    assert r.status_code == 422, (gid, r.text[:200])
    assert client.P.conn.execute("SELECT COUNT(*) FROM game_rounds").fetchone()[0] == 0
    assert client.P.conn.execute("SELECT COUNT(*) FROM open_rounds").fetchone()[0] == 0
    ok = play(client, h, gid, params=valid_options(gid))
    assert ok.status_code == 201, (gid, ok.text[:200])


@pytest.mark.parametrize("params", [
    {"bets": [{"type": "red", "amount": 100, "note": "x" * 500}]},
    {"bets": [{"type": "red", "amount": 100, "value": "x" * 500}]},
    {"bets": [{"type": "red", "amount": 100, "value": {"a": 1}}]},
    {"bets": {"type": "red"}}, {"bets": ["red"]}, {"bets": []},
])
def test_roulette_bets_carry_only_known_short_fields(client, params):
    h, _ = new_player(client)
    assert play(client, h, params=params).status_code == 422


def test_a_known_option_cannot_be_oversized(client):
    h, _ = new_player(client)
    assert play(client, h, "dice-over-under", params={"target": "0" * 5000 + "50"}).status_code == 422


def test_play_and_act_have_a_small_body_limit(client):
    h, _ = new_player(client)
    big = {"game_id": "dice-over-under", "stake": 100, "params": {"target": 50}, "pad": "x" * 40_000}
    assert client.post("/api/play", json=big, headers=h).status_code == 413
    assert client.post("/api/act", json={"round_id": "r", "action": "a", "params": {}, "pad": "x" * 40_000}, headers=h).status_code == 413


def test_actions_inside_a_round_take_only_known_options(client):
    h, _ = new_player(client)
    rid = play(client, h, "gem-mines", params={"mines": 3}).json()["round_id"]
    assert client.post("/api/act", json={"round_id": rid, "action": "reveal", "params": {"cell": 1, "x": 1}}, headers=h).status_code == 422
    assert client.post("/api/act", json={"round_id": rid, "action": "reveal", "params": {"cell": [1]}}, headers=h).status_code == 422
    assert client.post("/api/act", json={"round_id": rid, "action": "reveal", "params": {"cell": 1}}, headers=h).status_code == 200


# ---------------------------------------------------------------- FM3-006 / FM3-056: logins and the public config
def slow_hash(monkeypatch, seconds=0.4):
    import casino.auth as A
    import casino.staff as S
    monkeypatch.setattr(A, "_hash", lambda p, s, i=1: (time.sleep(seconds), hashlib.sha256((p + s).encode()).hexdigest())[1])
    monkeypatch.setattr(S, "_hash", lambda p, s: (time.sleep(seconds), hashlib.sha256((p + s).encode()).hexdigest())[1])


@pytest.mark.parametrize("path,body", [
    ("/api/login", {"username": "alice1", "password": "correct-horse-1"}),
    ("/api/staff/login", {"username": "boss1", "password": "a-long-staff-password"}),
    ("/api/signup", {"username": "newbie", "password": "correct-horse-1", "name": "T", "dob": "1990-01-01", "state": "TX"}),
])
def test_password_hashing_does_not_block_other_players(tmp_path, monkeypatch, path, body):
    slow_hash(monkeypatch)
    P = Platform(tmp_path, server_seed="s", config=cfg())
    app = create_app(P)
    h, _ = new_player(TestClient(app))
    P.staff.create_user("boss1", "a-long-staff-password", "admin")

    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
            logins = [asyncio.create_task(c.post(path, json=body)) for _ in range(3)]
            await asyncio.sleep(0.1)
            t0 = time.perf_counter()
            r = await c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {}}, headers=h)
            took = time.perf_counter() - t0
            return r.status_code, took, [x.status_code for x in await asyncio.gather(*logins)]
    status, took, codes = asyncio.run(go())
    assert status == 201 and took < 0.25, took
    assert codes[0] in (200, 201) or 201 in codes, codes


def test_correct_logins_are_limited_too(client):
    new_player(client)
    codes = [client.post("/api/login", json={"username": "alice1", "password": "correct-horse-1"}).status_code for _ in range(25)]
    assert codes[:5] == [200] * 5 and codes[-1] == 429


def test_parallel_guesses_cannot_outrun_the_limit(tmp_path, monkeypatch):
    slow_hash(monkeypatch, 0.05)
    app = create_app(Platform(tmp_path, server_seed="s", config=cfg()))
    new_player(TestClient(app))

    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
            return [r.status_code for r in await asyncio.gather(
                *[c.post("/api/login", json={"username": "alice1", "password": f"wrong-guess-{i}"}) for i in range(20)])]
    assert asyncio.run(go()).count(401) <= 5


def test_sessions_per_player_are_capped(client):
    h, pid = new_player(client)
    for _ in range(14):
        client.P.auth.login("alice1", "correct-horse-1")
    assert client.P.conn.execute("SELECT COUNT(*) FROM sessions WHERE player_id=?", (pid,)).fetchone()[0] == 10


def test_public_config_is_served_from_a_cache_that_follows_changes(client):
    import casino.api as A
    first = client.get("/api/config").json()
    t0 = time.perf_counter()
    for _ in range(50):
        client.get("/api/config")
    each = (time.perf_counter() - t0) / 50
    assert each < 0.012, each                                       # was ~25 ms of work under the global lock
    client.P.sweeps.set_setting("blocked_states", ["ID"])
    assert client.get("/api/config").json()["sweepstakes"]["blocked_states"] == ["ID"] != first["sweepstakes"]["blocked_states"]


# ---------------------------------------------------------------- FM3-002 / 015 / 047: signed records and the key
@pytest.fixture
def lived_in(tmp_path):
    """A data folder with a player, some rounds and staff activity; closed."""
    P = Platform(tmp_path / "d", config=cfg())
    c = TestClient(create_app(P))
    h, _ = new_player(c)
    for _ in range(3):
        assert play(c, h).status_code == 201
    staff_headers(P)
    close(P)
    return tmp_path / "d"


def sql(folder, *stmts):
    con = sqlite3.connect(folder / "casino.db")
    for s in stmts:
        con.execute(s)
    con.commit()
    con.close()


@pytest.mark.parametrize("stmt", [
    "DELETE FROM ledger_meta", "UPDATE ledger_meta SET value='999999'", "DELETE FROM chain_heads",
    "DELETE FROM chain_heads WHERE rowid=(SELECT MIN(rowid) FROM chain_heads)",
    "DELETE FROM audit_head", "UPDATE audit_head SET legacy_cutoff=99"])
def test_start_and_staff_tool_refuse_when_a_signed_record_is_gone(lived_in, stmt):
    sql(lived_in, stmt)
    for _ in range(2):                    # a second try must not have been 'healed' by the first
        with pytest.raises(SystemExit):
            Platform(lived_in, config=cfg())
        r = tool("create_staff.py", "--list", data=lived_in)
        assert r.returncode == 3 and "Refusing to start" in r.stderr, (r.returncode, r.stderr[-300:])      # 1 means "no admin yet"
        assert "Traceback" not in r.stderr


def test_untouched_folder_still_opens(lived_in):
    P = Platform(lived_in, config=cfg())
    assert P.wallet.verify_chain() == [] and P.staff.verify_audit()


def test_an_old_unsigned_database_is_adopted_only_on_request(lived_in, monkeypatch):
    sql(lived_in, "DELETE FROM ledger_meta", "DELETE FROM audit_head")
    monkeypatch.setenv("CASINO_ADOPT_LEGACY", "1")
    close(Platform(lived_in, config=cfg()))
    monkeypatch.delenv("CASINO_ADOPT_LEGACY")
    close(Platform(lived_in, config=cfg()))


def test_a_wrong_key_is_refused_and_stray_spaces_are_ignored(tmp_path, monkeypatch):
    monkeypatch.setenv("CASINO_LEDGER_KEY", KEY)
    P = Platform(tmp_path, config=cfg())
    new_player(TestClient(create_app(P)))
    seed = P.games.server_seed_hash
    close(P)
    monkeypatch.setenv("CASINO_LEDGER_KEY", KEY + " \r\n")
    P = Platform(tmp_path, config=cfg())
    assert P.games.server_seed_hash == seed
    close(P)
    monkeypatch.setenv("CASINO_LEDGER_KEY", KEY + "x")
    with pytest.raises(SystemExit):
        Platform(tmp_path, config=cfg())


def test_a_seed_that_no_longer_matches_its_published_hash_is_refused(lived_in):
    sql(lived_in, "UPDATE server_seeds SET seed='enc1:00'")
    with pytest.raises(SystemExit):
        Platform(lived_in, config=cfg())


def test_a_deleted_audit_entry_is_not_covered_by_the_next_one(tmp_path):
    P = Platform(tmp_path, config=cfg())
    for i in range(3):
        P.staff.audit("x", "did", {"i": i})
    P.conn.execute("DROP TRIGGER audit_no_delete")
    P.conn.execute("DELETE FROM audit_log WHERE id=(SELECT MAX(id) FROM audit_log)")
    P.staff.audit("x", "later", {})
    assert not P.staff.verify_audit()


# ---------------------------------------------------------------- FM3-003 / FM3-058: backup and restore
def numbers(c, h, n=12):
    return [play(c, h).json()["outcome"]["number"] for _ in range(n)]


def test_restore_gives_new_outcomes_and_returns_open_stakes(tmp_path):
    d = tmp_path / "d"
    P = Platform(d, config=cfg(single_writer=True))
    with TestClient(create_app(P)) as c:
        h, pid = new_player(c)
        gc = P.coins.balance(pid, "GC")
        assert play(c, h, "gem-mines", stake=500, params={"mines": 3}).json()["status"] == "open"
        r = tool("backup_db.py", "--data-dir", d, "--out", tmp_path / "b")
        assert r.returncode == 0, r.stderr
        seen = numbers(c, h)
        blocked = tool("backup_db.py", "--data-dir", d, "--restore", next((tmp_path / "b").glob("*.db")))
        assert blocked.returncode != 0 and "running" in (blocked.stderr + blocked.stdout)
    close(P)
    r = tool("backup_db.py", "--data-dir", d, "--restore", next((tmp_path / "b").glob("*.db")))
    assert r.returncode == 0, r.stderr
    P = Platform(d, config=cfg(single_writer=True))
    with TestClient(create_app(P)) as c:
        assert P.conn.execute("SELECT COUNT(*) FROM open_rounds").fetchone()[0] == 0
        assert P.coins.balance(pid, "GC") == gc                    # the open round's stake came back
        assert c.get("/api/me", headers=h).status_code == 401      # old sign-ins do not come back to life with the old database
        h = {"Authorization": "Bearer " + c.post("/api/login", json={"username": "alice1", "password": "correct-horse-1"}).json()["token"]}
        P.recovery.reopen("t", "checked")                          # play stays closed after a restore until an admin has looked (round 4)
        assert numbers(c, h) != seen
        assert P.wallet.verify_chain() == [] and P.staff.verify_audit()
        assert P.conn.execute("SELECT COUNT(*) FROM audit_log WHERE action='database_restored'").fetchone()[0] == 1
    close(P)
    assert list(d.glob("replaced-*/casino.db"))                    # the previous database is kept, never deleted


def test_every_start_uses_a_new_seed_even_after_a_plain_folder_copy(tmp_path):
    P = Platform(tmp_path / "d", config=cfg(single_writer=True))
    with TestClient(create_app(P)) as c:
        h, pid = new_player(c)
    close(P)
    shutil.copytree(tmp_path / "d", tmp_path / "copy")
    runs = []
    for folder in ("d", "copy"):
        P = Platform(tmp_path / folder, config=cfg(single_writer=True))
        with TestClient(create_app(P)) as c:
            runs.append(numbers(c, h))
        close(P)
    assert runs[0] != runs[1]


def test_a_round_open_across_a_restart_keeps_its_own_seed_hash(tmp_path):
    P = Platform(tmp_path, config=cfg(single_writer=True))
    with TestClient(create_app(P)) as c:
        h, pid = new_player(c)
        rid = play(c, h, "gem-mines", params={"mines": 3}).json()["round_id"]
        old = P.games.server_seed_hash
    close(P)
    P = Platform(tmp_path, config=cfg(single_writer=True))
    with TestClient(create_app(P)) as c:
        assert P.games.server_seed_hash != old
        hidden = {s["seed_hash"]: s for s in c.get("/api/fairness").json()["seeds"]}
        assert hidden[old]["seed"] is None                         # its round is open: revealing it would show the mines
        for cell in range(25):
            r = c.post("/api/act", json={"round_id": rid, "action": "reveal", "params": {"cell": cell}}, headers=h).json()
            if r["status"] == "settled":
                break
        assert r["server_seed_hash"] == old
    close(P)
    P = Platform(tmp_path, config=cfg(single_writer=True))
    with TestClient(create_app(P)) as c:
        s = {s["seed_hash"]: s["seed"] for s in c.get("/api/fairness").json()["seeds"]}[old]
        assert hashlib.sha256(s.encode()).hexdigest() == old        # revealed once nothing depends on it
    close(P)


@pytest.mark.parametrize("name", ["C# casino", "100%25 casino", "why? casino", "plain space"])
def test_odd_folder_names_work_for_backup_and_monitoring(tmp_path, name):
    d = tmp_path / name
    P = Platform(d, config=cfg())
    new_player(TestClient(create_app(P)))
    P.monitor.run_once()
    r = tool("backup_db.py", "--data-dir", d, "--out", tmp_path / "b")
    assert r.returncode == 0, r.stderr
    con = sqlite3.connect(next((tmp_path / "b").glob("*.db")))
    assert con.execute("SELECT COUNT(*) FROM players").fetchone()[0] == 1


def test_backup_refuses_a_file_that_is_not_a_casino_database(tmp_path):
    (tmp_path / "d").mkdir()
    sqlite3.connect(tmp_path / "d" / "casino.db").execute("CREATE TABLE x (a)").connection.close()
    assert tool("backup_db.py", "--data-dir", tmp_path / "d", "--out", tmp_path / "b").returncode != 0
    assert not list((tmp_path / "b").glob("*.db"))


# ---------------------------------------------------------------- FM3-053: event files
def test_a_torn_line_is_repaired_and_the_event_is_sent_again(tmp_path):
    P = Platform(tmp_path, config=cfg())
    P.wallet.emit("demo.topic", {"n": 1})
    f = next((tmp_path / "lake" / "landing").glob("demo.topic/*/*.jsonl"))
    with f.open("ab") as fh:
        fh.write(b'{"event_id": "half')
    P.wallet.emit("demo.topic", {"n": 2})
    rows = [json.loads(x) for x in f.read_text().splitlines()]
    assert len(rows) == 2 and len({r["event_id"] for r in rows}) == 2


# ---------------------------------------------------------------- FM3-001: packages
def test_no_default_package_gives_back_more_than_it_costs():
    from casino.sweeps import DEFAULTS
    for pk in DEFAULTS["packages"]:
        assert pk["sc"] * 0.998 <= pk["price"], pk                  # 0.998: above the best return of any game here


def test_a_package_that_loses_money_cannot_be_saved(platform):
    with pytest.raises(ComplianceError):
        platform.sweeps.set_setting("packages", [{"id": "a", "price": 9999, "gc": 1, "sc": 105_00}])
    platform.sweeps.set_setting("packages", [{"id": "a", "price": 9999, "gc": 1, "sc": 100_00}])


def test_a_previously_saved_losing_package_is_not_sold(platform):
    platform.conn.execute("INSERT INTO sweeps_settings (key, value) VALUES ('packages', ?)", (json.dumps(
        [{"id": "good", "price": 999, "gc": 1, "sc": 0}, {"id": "bad", "price": 9999, "gc": 1, "sc": 105_00}]),))
    assert [p["id"] for p in platform.sweeps.packages()] == ["good"]


# ---------------------------------------------------------------- FM3-008: what is shown is what is paid
def test_published_paytable_follows_the_return_setting(client):
    from casino.slots import SLOT_GAMES
    gid = games_mod.ADJUSTABLE_SLOTS[0]
    before = client.get("/api/config").json()

    for g in (gid, "gilded-scratch"):
        client.P.games._rtp[g] = 7500
    after = client.get("/api/config").json()
    from casino.returns import DESIGNED_BP
    k = 7500 / DESIGNED_BP[gid]                     # the setting is the real return of the game (FM3-078)
    sym = next(iter(before["slots"][gid]["paytable"]))
    for n, v in before["slots"][gid]["paytable"][sym].items():
        assert after["slots"][gid]["paytable"][sym][n] == pytest.approx(v * k)
    assert after["slots"][gid]["scatter_pay"]["3"] == pytest.approx(before["slots"][gid]["scatter_pay"]["3"] * k)
    assert after["scratch_pays"]["crown"] == pytest.approx(50 * 7500 / DESIGNED_BP["gilded-scratch"])
    other = next(g for g in SLOT_GAMES if g not in games_mod.ADJUSTABLE_SLOTS)
    assert after["slots"][other] == before["slots"][other]


def test_scratch_card_shows_the_multiplier_it_pays():
    for i in range(300):
        pay, o = games_mod.play_scratch(100_00, {}, ("s", "e", i), 7500 / 9600)
        assert pay == pytest.approx(o["multiplier"] * 100_00, abs=1)


# ---------------------------------------------------------------- FM3-026: staff two-factor
@pytest.fixture
def mfa(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=cfg(require_staff_mfa=True))
    P.staff.create_user("boss1", "a-long-staff-password", "admin")
    secret = P.staff.enroll_mfa("boss1")["secret"]
    c = TestClient(create_app(P))
    c.P = P
    c.code = lambda: totp(secret, int(P.clock.now().timestamp() // 30))
    c.go = lambda pw="a-long-staff-password", otp=None: c.post(
        "/api/staff/login", json={"username": "boss1", "password": pw, "otp": otp}).status_code
    return c


def test_being_asked_for_the_code_is_not_a_failed_login(mfa):
    assert [mfa.go() for _ in range(8)] == [401] * 8
    assert mfa.go(otp=mfa.code()) == 200


def test_a_good_staff_login_clears_earlier_mistakes(mfa):
    assert [mfa.go("wrong-password-x") for _ in range(4)] == [401] * 4
    assert mfa.go(otp=mfa.code()) == 200
    assert [mfa.go("wrong-password-x") for _ in range(4)] == [401] * 4


def test_wrong_codes_are_still_limited(mfa):
    assert [mfa.go(otp="000000") for _ in range(7)][-1] == 429


def test_one_staff_member_failing_does_not_lock_the_office(mfa):
    for i in range(6):
        mfa.post("/api/staff/login", json={"username": "someoneelse", "password": f"wrong-password-{i}"})
    assert mfa.go(otp=mfa.code()) == 200


def test_prod_refuses_a_proxy_header_without_trusting_the_proxy():
    c = Config(env="prod", allow_mock_psp=True, allow_mock_kyc=True, geo_header="CF-IPCountry", geo_region_header="CF-Region-Code")
    assert any("CASINO_TRUST_PROXY" in x for x in c.startup_problems(1))
    c.trust_proxy = True
    assert c.startup_problems(1) == []


def test_enrol_missing_asks_for_a_code_and_keeps_only_confirmed_secrets(tmp_path):
    P = Platform(tmp_path, config=cfg())
    P.staff.create_user("boss1", "a-long-staff-password", "admin")
    close(P)
    r = tool("create_staff.py", "--enroll-missing", data=tmp_path, stdin="000000\n000000\n000000\n")
    assert r.returncode != 0 and "boss1" in r.stdout
    P = Platform(tmp_path, config=cfg())
    assert P.staff.count_without_mfa() == 1                        # not locked out by a half-finished set-up
    close(P)
    p = subprocess.Popen([sys.executable, "-u", str(TOOLS / "create_staff.py"), "--enroll-missing", "--data-dir", str(tmp_path)],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    out = ""
    while not (m := re.search(r"\b[A-Z2-7]{4}(?: [A-Z2-7]{4}){7}\b", out)):
        out += p.stdout.readline()
    rest, _ = p.communicate(totp(m.group(0).replace(" ", ""), int(time.time() // 30)) + "\n")
    assert p.returncode == 0, rest
    assert Platform(tmp_path, config=cfg()).staff.count_without_mfa() == 0


# ---------------------------------------------------------------- FM3-085: Windows launchers (checked as text; not run here)
@pytest.mark.parametrize("name", ["run.bat", "run_trial.bat", "reset.bat", "create_staff.bat", "run_tests.bat"])
def test_launchers_are_safe_batch_files(name):
    raw = (ROOT / name).read_bytes()
    assert raw.count(b"\n") == raw.count(b"\r\n"), "needs Windows line endings"
    text = raw.decode("ascii")
    assert "setlocal" in text
    labels = {x.lower() for x in re.findall(r"(?m)^:(\w+)", text)}
    jumps = {x.lower() for x in re.findall(r"(?i)goto :(\w+)", text)} - {"eof"}
    assert jumps <= labels
    all_labels = re.findall(r"(?m)^:(\w+)", text)
    assert len(all_labels) == len(set(all_labels))
    assert not re.search(r"(?m)^:nopython\r\n(?!echo Python was not found)", text)
    lines = text.splitlines()
    for i, line in enumerate(lines[:-1]):                            # a label is reached by falling through or by a jump; nothing is stranded
        if re.match(r"(?i)goto ", line) and lines[i + 1] and not lines[i + 1].startswith(":"):
            raise AssertionError(f"unreachable line after {line!r}: {lines[i + 1]!r}")
    if name != "reset.bat":
        assert "import fastapi" in text                             # an interrupted install is noticed and repeated


def test_git_keeps_windows_line_endings():
    assert re.search(r"(?m)^\*\.bat\s+text\s+eol=crlf", (ROOT / ".gitattributes").read_text())


def test_trial_launcher_keeps_two_factor_on():
    t = (ROOT / "run_trial.bat").read_text()
    assert "CASINO_REQUIRE_STAFF_MFA=0" not in t and t.count("--enroll-missing") == 1
    order = [t.index(x) for x in ("--list", "\n:staff_ok", "--enroll-missing", "CASINO_ENV=prod", "uvicorn casino.api:app", "\n:mfa_fail", "\n:nopython")]
    assert order == sorted(order)
