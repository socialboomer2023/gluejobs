"""Themed video slots, bingo booster, baccarat, multi-hand and pairs blackjack, Pharaoh mines."""
import uuid

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from conftest import staff_headers
from casino.slots import SLOT_GAMES, THEME_GAMES, VIDEO_BLITZ_GAMES
from casino.table_games import MULTI_GAMES, baccarat_coup, bac_total, pair_kind, play_baccarat
from casino.slots import stream


@pytest.mark.parametrize("gid", [c.id for c in VIDEO_BLITZ_GAMES] + [c.id for c in THEME_GAMES] + ["bingo-boost", "cash-machine", "lucky-777"])
def test_new_slot_rtp_in_band(gid):
    g, n, stake = SLOT_GAMES[gid], 20_000, 1000
    paid = sum(g.play(stake, {}, ("nw", "c", i))[0] for i in range(n))
    assert 0.85 < paid / (stake * n) < 1.08
    assert g.play(stake, {}, ("d", "c", 1)) == g.play(stake, {}, ("d", "c", 1))


def test_bingo_booster_multiplies_line_wins():
    g, seen = SLOT_GAMES["bingo-boost"], 0
    for i in range(400):
        p, o = g.play(1000, {}, ("bx", "c", i))
        if o["boost"]:
            seen += 1
            assert len(o["lines"]) >= 2 and o["boost"]["x"] == g.WHEEL[o["boost"]["index"]]
            assert p == int(1000 * g.PAY.get(len(o["lines"]), g.PAY[8]) * o["boost"]["x"])
    assert seen


def test_baccarat_rules_and_rtp():
    for i in range(3000):
        p, b, pt, bt, w = baccarat_coup(stream("s", "c", i))
        assert 2 <= len(p) <= 3 and 2 <= len(b) <= 3 and pt == bac_total(p) and bt == bac_total(b)
        if bac_total(p[:2]) >= 8 or bac_total(b[:2]) >= 8:
            assert len(p) == len(b) == 2          # naturals stand
    for bet, lo, hi in [("banker", .975, 1.005), ("player", .975, 1.005)]:
        n = 60_000
        rtp = sum(play_baccarat(100, {"bet": bet}, ("r", "c", i))[0] for i in range(n)) / (100 * n)
        assert lo < rtp < hi
    with pytest.raises(Exception):
        play_baccarat(100, {"bet": "dragon"}, ("r", "c", 1))


def test_pair_kinds():
    assert pair_kind("QH", "QH") == "perfect" and pair_kind("QH", "QD") == "colored" and pair_kind("QH", "QS") == "mixed"
    assert pair_kind("QH", "KH") is None


def _player(c, name):
    r = c.post("/api/signup", json={"username": name, "password": "correct-horse", "name": name.title(),
                                    "dob": "1980-01-01", "jurisdiction": "JUR-A"})
    h = {"Authorization": "Bearer " + r.json()["token"]}
    c.post("/api/deposit", json={"amount": 100_000, "idempotency_key": str(uuid.uuid4())}, headers=h)
    return h


def test_new_tables_settle_in_the_ledger(platform):
    c = TestClient(create_app(platform))
    h = _player(c, "newtables")
    bal = 100_000
    # multi-hand blackjack: double every hand that allows it, so several extra stakes post in one round
    for k in range(4):
        r = c.post("/api/play", json={"game_id": "multihand-blackjack", "stake": 900, "params": {"hands": 3}}, headers=h)
        assert r.status_code == 201, r.text
        r = r.json()
        while r["status"] == "open":
            o = r["outcome"]
            act = "double" if "double" in o["actions"] else "stand"
            r = c.post("/api/act", json={"round_id": r["round_id"], "action": act}, headers=h).json()
        assert len(r["outcome"]["hands"]) == 3 and "??" not in r["outcome"]["dealer"]
        bal += r["payout"] - r["stake"]
        assert c.get("/api/me", headers=h).json()["balance"] == bal
    # uneven split is refused before money moves
    assert c.post("/api/play", json={"game_id": "multihand-blackjack", "stake": 1000, "params": {"hands": 3}}, headers=h).status_code == 422
    # pairs & surrender: surrender returns half the hand stake plus any pairs win
    r = c.post("/api/play", json={"game_id": "pairs-blackjack", "stake": 1100, "params": {"hands": 1, "side": 100}}, headers=h).json()
    if r["status"] == "open":
        assert "surrender" in r["outcome"]["actions"]
        r = c.post("/api/act", json={"round_id": r["round_id"], "action": "surrender"}, headers=h).json()
        hand = r["outcome"]["hands"][0]
        if hand["result"] == "surrender":
            assert r["payout"] == 500 + hand["side_win"]
    bal += r["payout"] - r["stake"]
    # baccarat and pharaoh mines
    r = c.post("/api/play", json={"game_id": "baccarat", "stake": 1000, "params": {"bet": "banker"}}, headers=h).json()
    bal += r["payout"] - 1000
    r = c.post("/api/play", json={"game_id": "pharaoh-mines", "stake": 1000, "params": {"mines": 3}}, headers=h).json()
    r = c.post("/api/act", json={"round_id": r["round_id"], "action": "reveal", "params": {"cell": 0}}, headers=h).json()
    if r["status"] == "open":
        r = c.post("/api/act", json={"round_id": r["round_id"], "action": "cashout"}, headers=h).json()
    bal += r["payout"] - 1000
    assert c.get("/api/me", headers=h).json()["balance"] == bal
    assert c.get("/api/backoffice/summary", headers=staff_headers(c)).json()["ledger"] == {"trial_balance": 0, "broken_chains": []}
    assert platform.wallet.verify_chain() == []


def test_reef_blaster_every_target_returns_96_percent():
    from casino.table_games import FISH, play_fish
    for target, m in FISH.items():
        n = 40_000 if m <= 10 else 200_000
        rtp = sum(play_fish(100, {"target": target}, ("f", target, i))[0] for i in range(n)) / (100 * n)
        assert abs(rtp - 0.96) < (0.03 if m <= 10 else 0.08), (target, rtp)
    with pytest.raises(Exception):
        play_fish(100, {"target": "submarine"}, ("f", "c", 1))


def test_hilo_round_through_the_api(platform):
    c = TestClient(create_app(platform))
    h = _player(c, "hilofan")
    bal = 100_000
    for k in range(6):
        r = c.post("/api/play", json={"game_id": "mob-hilo", "stake": 1000, "params": {}}, headers=h).json()
        assert r["status"] == "open" and "cashout" not in r["outcome"]["actions"]
        steps = 0
        while r["status"] == "open":
            o = r["outcome"]
            if steps == 2:
                r = c.post("/api/act", json={"round_id": r["round_id"], "action": "cashout"}, headers=h).json()
                break
            a = "higher" if o["chance"]["higher"] >= o["chance"]["lower"] else "lower"
            r = c.post("/api/act", json={"round_id": r["round_id"], "action": a}, headers=h).json()
            steps += 1
        assert r["status"] == "settled"
        o = r["outcome"]
        assert r["payout"] == (0 if o["lost"] else int(1000 * o["multiplier"]))
        bal += r["payout"] - 1000
    r = c.post("/api/play", json={"game_id": "reef-blaster", "stake": 500, "params": {"target": "turtle"}}, headers=h).json()
    assert r["payout"] in (0, 2500)
    bal += r["payout"] - 500
    assert c.get("/api/me", headers=h).json()["balance"] == bal
    assert c.get("/api/backoffice/summary", headers=staff_headers(c)).json()["ledger"] == {"trial_balance": 0, "broken_chains": []}


@pytest.mark.parametrize("gid", ["sky-ace", "koi-catch"])
def test_new_shooters_return_96_percent_per_target(gid):
    from casino.table_games import SHOOTERS, play_fish
    table = SHOOTERS[gid]
    for target, m in table.items():
        n = 40_000 if m <= 10 else 200_000
        rtp = sum(play_fish(100, {"target": target}, (gid, target, i), table)[0] for i in range(n)) / (100 * n)
        assert abs(rtp - 0.96) < (0.03 if m <= 10 else 0.08), (target, rtp)
    with pytest.raises(Exception):
        play_fish(100, {"target": "clownfish"}, ("f", "c", 1), table)


def test_new_games_are_listed_and_allowed(platform):
    c = TestClient(create_app(platform))
    ids = {g["id"] for g in c.get("/api/config").json()["games"]}
    new = {"cosmo-kitty", "mythic-scrolls", "beach-bash", "sea-king", "party-craze", "mob-kingpin", "stone-monkey", "dragon-palace", "sky-ace", "koi-catch"}
    assert new <= ids and len(ids) == 73


def test_gilded_scratch_rules_and_rtp():
    from casino.games import GAMES, SCRATCH_PAYS, SCRATCH_SYMBOLS
    play, n, stake, paid = GAMES["gilded-scratch"][1], 40_000, 1000, 0
    for i in range(n):
        p, o = play(stake, {}, ("sc", "c", i))
        paid += p
        assert len(o["cells"]) == 9
        counts = {s: o["cells"].count(s) for s in set(o["cells"])}
        wins = [SCRATCH_PAYS[SCRATCH_SYMBOLS.index(s)] for s, c in counts.items() if c >= 3]
        assert p == int(stake * max(wins, default=0) + 1e-6) or abs(p - stake * max(wins, default=0)) <= 1
    assert 0.80 < paid / (stake * n) < 1.15
    assert play(stake, {}, ("d", "c", 1)) == play(stake, {}, ("d", "c", 1))


def test_return_setting_scales_slots_and_scratch_card(platform):
    client = TestClient(create_app(platform))
    from casino.slots import SLOT_GAMES
    g, n, stake = SLOT_GAMES["bamboo-panda"], 6_000, 1000
    full = sum(g.play(stake, {}, ("fx", "c", i))[0] for i in range(n))
    low = sum(g.play(stake, {}, ("fx", "c", i), None, 0.8333)[0] for i in range(n))
    assert 0.80 < low / full < 0.86                     # same spins, every pay scaled (floor to the cent adds a little)
    from casino.games import play_scratch
    f1 = sum(play_scratch(stake, {}, ("sx", "c", i))[0] for i in range(n)); f2 = sum(play_scratch(stake, {}, ("sx", "c", i), 0.8333)[0] for i in range(n))
    assert 0.80 < f2 / f1 < 0.86
    # through the API: bulk change, recorded on every round, shown spins match the payout, other games untouched
    h = _player(client, 'rtpscale')
    admin = staff_headers(client, "admin")
    r = client.post("/api/backoffice/rtp", json={"game_id": "@slots", "rtp_bp": 8000}, headers=admin)
    assert r.status_code in (200, 201), r.text
    assert platform.games.rtp_bp("bamboo-panda") == 8000 and platform.games.rtp_bp("gilded-scratch") == 8000
    assert platform.games.rtp_bp("reef-blaster") == 9600
    p = client.post("/api/play", json={"game_id": "bamboo-panda", "stake": 100, "params": {}}, headers=h).json()
    assert p["outcome"]["rtp_bp"] == 8000
    assert platform.wallet.trial_balance() == 0
