"""The four video slots: determinism, ledger settlement, progressive jackpot and RTP."""
import uuid

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from conftest import staff_headers
from casino.slots import LINES, SLOT_GAMES, TitanGold

SLOT_IDS = ["dragon-throne", "olympus-gold", "abyss-treasure", "bingo-reels", "vault-breaker", "solar-scarab"]


@pytest.mark.parametrize("gid", SLOT_IDS)
def test_same_seed_same_round(gid):
    g = SLOT_GAMES[gid]
    assert g.play(1000, {}, ("s", "c", 3)) == g.play(1000, {}, ("s", "c", 3))


@pytest.mark.parametrize("gid,lo,hi", [("dragon-throne", 0.90, 1.02), ("olympus-gold", 0.88, 1.05),
                                       ("abyss-treasure", 0.88, 1.02), ("bingo-reels", 0.90, 1.00),
                                       ("vault-breaker", 0.85, 1.08), ("solar-scarab", 0.85, 1.08)])
def test_rtp_in_band(gid, lo, hi):
    g, n, stake = SLOT_GAMES[gid], 40_000, 1000
    paid = sum(g.play(stake, {}, ("rtp", "c", i))[0] for i in range(n))
    assert lo < paid / (stake * n) < hi


CLASSIC_IDS = ["neon-sevens", "cherry-express", "bell-frenzy", "diamond-dash", "liberty-bars", "frost-flame",
               "clover-blitz", "starlight-reels", "gold-rush-7s"]


@pytest.mark.parametrize("gid", CLASSIC_IDS)
def test_classic_blitz_rtp_and_features(gid):
    g, n, stake = SLOT_GAMES[gid], 20_000, 1000
    paid, fs, blitz = 0, 0, 0
    for i in range(n):
        p, o = g.play(stake, {}, ("cl", "c", i))
        paid += p
        fs += o["free_spins"] > 0
        assert int(sum(s["win"] for s in o["spins"])) == p
        assert o["free_spins"] <= g.max_free_spins
        for s in o["spins"]:
            blitz += len(s["scatters"]) >= 3
            if g.expand_reels:
                assert all(len(set(s["grid"][r])) == 1 for r in s.get("expanded", []))
    assert 0.85 < paid / (stake * n) < 1.08
    assert fs > 0 and blitz > 0
    assert g.play(stake, {}, ("s", "c", 9)) == g.play(stake, {}, ("s", "c", 9))


def test_line_wins_add_up_and_free_spins_are_bounded():
    g = SLOT_GAMES["dragon-throne"]
    seen_fs = False
    for i in range(3000):
        payout, o = g.play(2000, {}, ("t", "c", i))
        assert int(sum(s["win"] for s in o["spins"])) == payout
        for s in o["spins"]:
            assert all(0 <= w["line"] < len(LINES) for w in s["wins"])
        seen_fs |= o["free_spins"] > 0
        assert o["free_spins"] <= g.max_free_spins
    assert seen_fs


def test_bingo_card_is_valid():
    _, o = SLOT_GAMES["bingo-reels"].play(1000, {}, ("b", "c", 1))
    for c, col in enumerate(o["card"]):
        assert len(set(col)) == 5 and all(c * 15 < n <= c * 15 + 15 for n in col)
    assert len(o["spins"]) == SLOT_GAMES["bingo-reels"].SPINS


def test_play_through_api_settles_and_grows_jackpot(platform):
    c = TestClient(create_app(platform))
    r = c.post("/api/signup", json={"username": "zeus", "password": "correct-horse", "name": "Zed",
                                    "dob": "1980-01-01", "jurisdiction": "JUR-A"})
    h = {"Authorization": "Bearer " + r.json()["token"]}
    c.post("/api/deposit", json={"amount": 100_000, "idempotency_key": str(uuid.uuid4())}, headers=h)
    start = c.get("/api/jackpots").json()["olympus-gold"]["pool"]
    assert start == TitanGold.GRAND_SEED
    bal = 100_000
    for gid in SLOT_IDS:
        r = c.post("/api/play", json={"game_id": gid, "stake": 1000, "params": {}}, headers=h)
        assert r.status_code == 201, r.text
        bal += r.json()["payout"] - 1000
        assert r.json()["balance"] == bal
    after = c.get("/api/jackpots").json()["olympus-gold"]["pool"]
    assert after == start + 10 or c.get("/api/jackpots").json()["olympus-gold"]["last_won"]
    # options are rejected and nothing moves
    r = c.post("/api/play", json={"game_id": "dragon-throne", "stake": 1000, "params": {"x": 1}}, headers=h)
    assert r.status_code == 422 and c.get("/api/me", headers=h).json()["balance"] == bal
    assert platform.wallet.verify_chain() == []


def test_hold_and_spin_feature_adds_up():
    g = SLOT_GAMES["vault-breaker"]
    seen = 0
    for i in range(4000):
        payout, o = g.play(1000, {}, ("h", "c", i))
        s = o["spins"][0]
        line = sum(w["amount"] for w in s["wins"])
        if o["hold"]:
            seen += 1
            h = o["hold"]
            assert len(h["start"]) >= g.TRIGGER and h["steps"][-1]["respins"] == 0 or h["full"]
            held = len(h["start"]) + sum(len(st["new"]) for st in h["steps"])
            assert held == h["coins"] <= 15
            assert payout == int(line + h["total_mult"] * 1000)
        else:
            assert payout == int(line)
    assert seen > 20


def test_scarab_collects_discs_on_screen():
    g = SLOT_GAMES["solar-scarab"]
    for i in range(3000):
        _, o = g.play(1000, {}, ("x", "c", i))
        s = o["spins"][0]
        if s["collect"]:
            assert "X" in s["grid"][4] and s["collect"] == round(sum(g.mult(v) for _, _, v in s["coins"]), 2)
            return
    raise AssertionError("no collect seen")


def test_admin_credit_bypasses_deposit_limit(platform):
    c = TestClient(create_app(platform))
    r = c.post("/api/signup", json={"username": "broke", "password": "correct-horse", "name": "Bea Broke",
                                    "dob": "1985-01-01", "jurisdiction": "JUR-A"})
    h = {"Authorization": "Bearer " + r.json()["token"]}
    assert c.post("/api/deposit", json={"amount": 100_000, "idempotency_key": "d1"}, headers=h).status_code == 201
    assert c.post("/api/deposit", json={"amount": 100, "idempotency_key": "d2"}, headers=h).status_code == 403
    r = c.post("/api/backoffice/credit", json={"player": "Broke", "amount": 500_000, "reason": "testing",
                                               "idempotency_key": "adj-1"}, headers=staff_headers(c))
    assert r.status_code == 201, r.text
    assert r.json()["balance"] == 600_000
    # same key again does not credit twice
    c.post("/api/backoffice/credit", json={"player": "broke", "amount": 500_000, "reason": "testing", "idempotency_key": "adj-1"}, headers=staff_headers(c))
    assert c.get("/api/me", headers=h).json()["balance"] == 600_000
    assert c.post("/api/backoffice/credit", json={"player": "broke", "amount": 100, "reason": "", "idempotency_key": "adj-2"}, headers=staff_headers(c)).status_code == 422
    assert c.post("/api/backoffice/credit", json={"player": "nobody", "amount": 100, "idempotency_key": "adj-3"}, headers=staff_headers(c)).status_code == 404
    assert any(p["username"] == "broke" for p in c.get("/api/backoffice/players", headers=staff_headers(c)).json())
    s = c.get("/api/backoffice/summary", headers=staff_headers(c)).json()
    assert s["ledger"] == {"trial_balance": 0, "broken_chains": []}


# ---------------------------------------------------------------- table and instant games
def _player(c, name):
    r = c.post("/api/signup", json={"username": name, "password": "correct-horse", "name": name.title(),
                                    "dob": "1980-01-01", "jurisdiction": "JUR-A"})
    h = {"Authorization": "Bearer " + r.json()["token"]}
    c.post("/api/deposit", json={"amount": 100_000, "idempotency_key": name}, headers=h)
    return h


def test_peg_drop_and_roulette_rtp():
    from casino.table_games import PEG_TABLES, peg_rtp, play_roulette
    for risk in PEG_TABLES:
        assert 0.96 < peg_rtp(risk) < 0.98
    n, paid = 37 * 400, 0
    for i in range(n):
        paid += play_roulette(100, {"bets": [{"type": "red", "amount": 50}, {"type": "straight", "value": 7, "amount": 50}]},
                              ("r", "c", i))[0]
    assert 0.90 < paid / (100 * n) < 1.04


def test_multi_step_rounds_settle_in_the_ledger(platform):
    c = TestClient(create_app(platform))
    h = _player(c, "tablefan")
    bal = 100_000
    # blackjack: stand until settled
    r = c.post("/api/play", json={"game_id": "blackjack", "stake": 1000, "params": {}}, headers=h).json()
    while r["status"] == "open":
        assert c.post("/api/play", json={"game_id": "blackjack", "stake": 1000, "params": {}}, headers=h).status_code == 409
        r = c.post("/api/act", json={"round_id": r["round_id"], "action": "stand"}, headers=h).json()
    assert "??" not in r["outcome"]["dealer"]
    bal += r["payout"] - r["stake"]
    # video poker: hold nothing and draw
    r = c.post("/api/play", json={"game_id": "video-poker", "stake": 500, "params": {}}, headers=h).json()
    assert r["status"] == "open" and len(r["outcome"]["hand"]) == 5
    assert c.get("/api/open-round?game_id=video-poker", headers=h).json()["round"]["round_id"] == r["round_id"]
    r = c.post("/api/act", json={"round_id": r["round_id"], "action": "draw", "params": {"holds": [True, False, False, False, True]}}, headers=h).json()
    assert r["status"] == "settled" and r["outcome"]["final"][0] == r["outcome"]["hand"][0]
    bal += r["payout"] - 500
    # mines: the hidden mines are not sent until the round ends
    r = c.post("/api/play", json={"game_id": "gem-mines", "stake": 1000, "params": {"mines": 3}}, headers=h).json()
    assert r["outcome"]["mine_cells"] is None
    rid = r["round_id"]
    for cell in range(25):
        r = c.post("/api/act", json={"round_id": rid, "action": "reveal", "params": {"cell": cell}}, headers=h).json()
        if r["status"] == "settled":
            break
        if len(r["outcome"]["revealed"]) == 2:
            r = c.post("/api/act", json={"round_id": rid, "action": "cashout"}, headers=h).json()
            break
    assert r["status"] == "settled" and r["outcome"]["mine_cells"] and len(r["outcome"]["mine_cells"]) == 3
    bal += r["payout"] - 1000
    # single-step: roulette and peg drop
    r = c.post("/api/play", json={"game_id": "roulette", "stake": 300, "params": {"bets": [
        {"type": "black", "amount": 200}, {"type": "dozen", "value": 2, "amount": 100}]}}, headers=h)
    assert r.status_code == 201, r.text
    bal += r.json()["payout"] - 300
    assert c.post("/api/play", json={"game_id": "roulette", "stake": 300, "params": {"bets": [{"type": "red", "amount": 100}]}},
                  headers=h).status_code == 422
    r = c.post("/api/play", json={"game_id": "peg-drop", "stake": 1000, "params": {"risk": "high"}}, headers=h).json()
    assert len(r["outcome"]["path"]) == 12
    bal += r["payout"] - 1000
    assert c.get("/api/me", headers=h).json()["balance"] == bal
    s = c.get("/api/backoffice/summary", headers=staff_headers(c)).json()
    assert s["ledger"] == {"trial_balance": 0, "broken_chains": []}


def test_blackjack_double_takes_a_second_stake(platform):
    from casino.table_games import Blackjack
    g = Blackjack()
    for i in range(200):
        s, v, done, pay, extra = g.start(1000, {}, ("d", "c", i))
        if not done:
            s, v, done, pay, extra = g.act(s, "double", {})
            assert done and extra == 1000 and s["stake"] == 2000 and len(s["player"]) == 3
            assert pay in (0, 2000, 4000)
            return


FRUIT_IDS = ["cherry-spark-5", "sunny-orchard-20", "harvest-moon-30", "inferno-orchard-40", "fruit-fiesta-100"]


@pytest.mark.parametrize("gid,lines", zip(FRUIT_IDS, [5, 20, 30, 40, 100]))
def test_fruit_machines(gid, lines):
    from casino.slots import slot_specs
    g, n, stake = SLOT_GAMES[gid], 8_000, 1000
    assert len(g.lines) == lines and len({tuple(l) for l in g.lines}) == lines
    assert all(len(l) == 5 and all(0 <= x < 3 for x in l) for l in g.lines)
    assert len(slot_specs()[gid]["lines"]) == lines
    paid, fs = 0, 0
    for i in range(n):
        p, o = g.play(stake, {}, ("fr", "c", i))
        paid += p
        fs += o["free_spins"] > 0
        assert abs(int(sum(s["win"] for s in o["spins"])) - p) <= 1   # shown wins are rounded to 4 decimals per spin
        assert o["free_spins"] <= g.max_free_spins
        assert all(0 <= w["line"] < lines for s in o["spins"] for w in s["wins"])
    assert 0.7 < paid / (stake * n) < 1.3        # loose: free-spin jackpots make 8k rounds noisy; tight RTP is checked offline
    assert fs > 0
    assert g.play(stake, {}, ("s", "c", 9)) == g.play(stake, {}, ("s", "c", 9))
