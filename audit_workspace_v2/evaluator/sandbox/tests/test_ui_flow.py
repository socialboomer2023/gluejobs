"""The web UI's flow through the HTTP API: sign up, log in, add $1000, play every game."""
import uuid

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from conftest import staff_headers
from casino.table_games import MULTI_GAMES
from casino.games import GAMES, SLOT_PAIR, SLOT_THREE, WHEEL, floats, play_crash, play_slots


@pytest.fixture
def client(platform):
    return TestClient(create_app(platform))


def _signup(c, username="alice", dob="1990-01-01", jur="JUR-A", name="Alice Example"):
    r = c.post("/api/signup", json={"username": username, "password": "correct-horse", "name": name,
                                    "dob": dob, "jurisdiction": jur})
    assert r.status_code == 201, r.text
    return {"Authorization": "Bearer " + r.json()["token"]}


def test_home_page_served(client):
    r = client.get("/")
    assert r.status_code == 200 and "WINDFALL" in r.text


def test_signup_login_deposit_and_play_every_game(client):
    h = _signup(client)
    assert client.post("/api/login", json={"username": "alice", "password": "wrong-password"}).status_code == 401
    tok = client.post("/api/login", json={"username": "Alice", "password": "correct-horse"}).json()["token"]
    h = {"Authorization": "Bearer " + tok}

    r = client.post("/api/deposit", json={"amount": 100_000, "idempotency_key": str(uuid.uuid4())}, headers=h)
    assert r.status_code == 201
    assert client.get("/api/me", headers=h).json()["balance"] == 100_000

    params = {"dice-over-under": {"target": 50}, "coin-flip": {"pick": "tails"}, "lucky-wheel": {},
              "fruit-slots": {}, "rocket-crash": {"cashout": 1.5},
              "dragon-throne": {}, "olympus-gold": {}, "abyss-treasure": {}, "bingo-reels": {},
              "vault-breaker": {}, "solar-scarab": {}, "peg-drop": {"risk": "low"},
              "roulette": {"bets": [{"type": "red", "amount": 1000}]}, "baccarat": {"bet": "player"}, "reef-blaster": {"target": "clownfish"}, "sky-ace": {"target": "balloon"}, "koi-catch": {"target": "shrimp"}}
    balance = 100_000
    single = [g for g in GAMES if g not in MULTI_GAMES]
    for game_id in single:
        for _ in range(3):
            r = client.post("/api/play", json={"game_id": game_id, "stake": 1_000, "params": params.get(game_id, {})}, headers=h)
            assert r.status_code == 201, r.text
            body = r.json()
            balance += body["payout"] - 1_000
            assert body["balance"] == balance
    hist = client.get("/api/history", headers=h).json()
    assert len(hist) == 20 and {x["game_id"] for x in hist} >= set(single[-6:])
    s = client.get("/api/backoffice/summary", headers=staff_headers(client)).json()
    assert s["ledger"] == {"trial_balance": 0, "broken_chains": []}
    assert {g["game_id"] for g in s["games"]} == set(single)


def test_second_1000_deposit_same_day_hits_daily_limit(client):
    h = _signup(client)
    k = lambda: str(uuid.uuid4())
    assert client.post("/api/deposit", json={"amount": 100_000, "idempotency_key": k()}, headers=h).status_code == 201
    r = client.post("/api/deposit", json={"amount": 100_000, "idempotency_key": k()}, headers=h)
    assert r.status_code == 403 and r.json()["error"] == "deposit_limit_exceeded"


def test_not_logged_in_and_kyc(client):
    assert client.get("/api/me").status_code == 401
    h = _signup(client)
    client.post("/api/deposit", json={"amount": 10_000, "idempotency_key": "a"}, headers=h)
    h2 = _signup(client, username="teen", dob="2007-01-01", jur="JUR-B", name="Teen")
    assert client.get("/api/me", headers=h2).json()["kyc_status"] == "rejected"
    r = client.post("/api/deposit", json={"amount": 10_000, "idempotency_key": "b"}, headers=h2)
    assert r.json()["error"] == "kyc_not_verified"


def test_duplicate_username_and_weak_password(client):
    _signup(client)
    r = client.post("/api/signup", json={"username": "alice", "password": "another-pass", "name": "A",
                                         "dob": "1990-01-01", "jurisdiction": "JUR-A"})
    assert r.status_code == 409
    r = client.post("/api/signup", json={"username": "bob", "password": "short", "name": "B",
                                         "dob": "1990-01-01", "jurisdiction": "JUR-A"})
    assert r.status_code == 422


def test_bad_game_params_move_no_money(client, platform):
    h = _signup(client)
    client.post("/api/deposit", json={"amount": 10_000, "idempotency_key": "a"}, headers=h)
    r = client.post("/api/play", json={"game_id": "rocket-crash", "stake": 100, "params": {"cashout": 500}}, headers=h)
    assert r.status_code == 422
    assert client.get("/api/me", headers=h).json()["balance"] == 10_000


# ---- game maths -----------------------------------------------------------------

def test_wheel_and_slot_paytables_give_stated_rtp():
    assert abs(sum(WHEEL) / len(WHEEL) - 0.96) < 1e-9
    three = sum(SLOT_THREE.values()) / 216
    pair = 6 * (1 / 36) * (5 / 6) * SLOT_PAIR
    assert abs(three + pair - 0.958) < 0.001


@pytest.mark.parametrize("fn, params, rtp", [(play_slots, {}, 0.958), (play_crash, {"cashout": 2.0}, 0.97)])
def test_long_run_rtp(fn, params, rtp):
    stake, n = 100, 200_000
    paid = sum(fn(stake, params, ("rtp", "c", i))[0] for i in range(n))
    assert abs(paid / (stake * n) - rtp) < 0.02


def test_floats_are_in_unit_interval():
    f = floats("s", "c", 1)
    assert len(f) == 8 and all(0 <= x < 1 for x in f)
