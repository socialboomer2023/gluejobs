"""Regression tests for the "Short-term" items of the round 3 audit (FM3-*): repeated requests, returns, table limits and the jackpot
pool. Staff, alerts and settings are in test_shortterm_staff.py."""
import re
import sqlite3
import uuid
from math import comb
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from casino import returns
from casino.api import create_app
from casino.compliance import ComplianceError
from casino.games import SCRATCH_PAYS, SCRATCH_WEIGHTS, play_dice
from casino.platform import Config, Platform
from casino.slots import SLOT_GAMES, ClassicBlitz
from casino.table_games import PAIR_PAYS
from casino.wallet import IdempotencyConflict
from tests.test_slot_rtp_exact import exact

ROOT = Path(__file__).resolve().parent.parent
PAGE = (ROOT / "casino" / "web" / "index.html").read_text(encoding="utf-8")


def make(path, **kw):
    return Platform(path, server_seed="unit-test-seed", config=Config(**{"two_person": False, "signups_per_hour": 10**6, **kw}))


@pytest.fixture
def P(tmp_path):
    return make(tmp_path)


def cash(P, money=1_000_000):
    pid = P.register("Cash Player", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.admin_credit(pid, money, "test money")
    return pid


def coins(P, name="Alice Smith", dob="1990-01-01"):
    pid = P.register(name, dob, "US", "US-SWEEPS", "TX")["player_id"]
    P.coins.issue(pid, "SC", 1_000_00, key="t:" + pid, txn_type="promo")
    return pid


def code_of(fn, *a, **k):
    with pytest.raises(ComplianceError) as e:
        fn(*a, **k)
    return e.value.code


# ------------------------------------------------------------------ FM3-020: one key, one request
def test_a_payment_key_cannot_be_used_for_another_request(P):
    pid = cash(P)
    d = P.payments.deposit(pid, 5_000, "tok_visa", "AA", "k1")
    assert P.payments.deposit(pid, 5_000, "tok_visa", "AA", "k1")["payment_id"] == d["payment_id"]
    with pytest.raises(IdempotencyConflict):
        P.payments.deposit(pid, 6_000, "tok_visa", "AA", "k1")
    before = P.wallet.player_balance(pid)
    with pytest.raises(IdempotencyConflict):                                    # it used to answer with the DEPOSIT
        P.payments.request_withdrawal(pid, 5_000, "AA", "k1")
    assert P.wallet.player_balance(pid) == before


def test_a_store_or_prize_key_cannot_be_used_for_another_request(P):
    pid = coins(P)
    a = P.sweeps.purchase(pid, "p499", "tok_visa", "US", "k")
    assert P.sweeps.purchase(pid, "p499", "tok_visa", "US", "k")["purchase_id"] == a["purchase_id"]
    with pytest.raises(IdempotencyConflict):
        P.sweeps.purchase(pid, "p999", "tok_visa", "US", "k")
    P.conn.execute("UPDATE coin_state SET sc_wagered=sc_required")
    r = P.sweeps.redeem(pid, 50_00, "US", "r")
    assert P.sweeps.redeem(pid, 50_00, "US", "r")["redemption_id"] == r["redemption_id"]
    with pytest.raises(IdempotencyConflict):
        P.sweeps.redeem(pid, 60_00, "US", "r")


def test_a_round_key_covers_the_coin_and_the_options(P):
    pid = coins(P)
    play = lambda key, coin="GC", **params: P.games.play_game(pid, "dice-over-under", 100, params, "US", round_id=key, coin=coin)
    a = play("r1", target=50)
    assert play("r1", target=50)["nonce"] == a["nonce"]
    with pytest.raises(IdempotencyConflict):
        play("r1", target=60)
    with pytest.raises(IdempotencyConflict):
        play("r1", coin="SC", target=50)


def test_a_doubled_round_is_still_recognised_by_its_key(P):
    pid = cash(P)
    for i in range(40):
        key = f"bj{i}"
        r = P.games.play_game(pid, "blackjack", 100, {}, "AA", round_id=key)
        if r["status"] == "open":
            P.games.act(pid, key, "double", {}, "AA")
            again = P.games.play_game(pid, "blackjack", 100, {}, "AA", round_id=key)
            assert again["replayed"] and again["stake"] == 200
            return
    raise AssertionError("no open round")


# ------------------------------------------------------------------ FM3-064: moves inside a round
def open_mines(P, pid):
    return P.games.play_game(pid, "gem-mines", 100, {"mines": 1}, "AA")


def test_a_repeated_move_is_not_played_twice(P):
    pid = cash(P)
    for _ in range(50):
        r = P.games.play_game(pid, "blackjack", 100, {}, "AA")
        if r["status"] != "open":
            continue
        n = r["seq"]
        assert n == 0
        a = P.games.act(pid, r["round_id"], "hit", {}, "AA", seq=0)
        b = P.games.act(pid, r["round_id"], "hit", {}, "AA", seq=0)            # the answer got lost, the page asks again
        assert b["replayed"] and b["outcome"] == a["outcome"] and b["payout"] == a["payout"] and b["balance"] == a["balance"]
        if a["status"] == "open":
            assert a["seq"] == b["seq"] == 1
            assert code_of(P.games.act, pid, r["round_id"], "stand", {}, "AA", seq=0) == "round_moved_on"
            P.games.act(pid, r["round_id"], "stand", {}, "AA", seq=1)
            return
    raise AssertionError("no open round")


def test_the_last_move_can_be_repeated_after_the_round_ended(P):
    pid = cash(P)
    r = P.games.play_game(pid, "gem-mines", 100, {"mines": 1}, "AA")
    for cell in range(25):
        a = P.games.act(pid, r["round_id"], "reveal", {"cell": cell}, "AA", seq=cell)
        if a["status"] != "open":
            break
        if cell == 2:
            a = P.games.act(pid, r["round_id"], "cashout", {}, "AA", seq=3)
            break
    bal = P.wallet.player_balance(pid)
    args = ("reveal", {"cell": cell}, cell) if a["payout"] == 0 else ("cashout", {}, 3)
    again = P.games.act(pid, r["round_id"], args[0], args[1], "AA", seq=args[2])
    assert again["replayed"] and again["payout"] == a["payout"] and P.wallet.player_balance(pid) == bal
    assert code_of(P.games.act, pid, r["round_id"], "cashout", {}, "AA", seq=9) == "round_not_open"
    other = P.register("Other", "1991-01-01", "AA", "JUR-A")["player_id"]
    assert code_of(P.games.act, other, r["round_id"], args[0], args[1], "AA", seq=args[2]) == "round_not_open"


def test_the_page_sends_a_key_and_a_move_number():
    assert "idempotency_key" in PAGE.split("async function api(path")[1].split("const PLAYED")[0]
    assert "seq: g.round.seq" in PAGE


# ------------------------------------------------------------------ FM3-063: doubling and the maximum stake
def test_double_is_not_offered_when_it_would_pass_the_maximum(P):
    pid = cash(P, 100_000_000)
    top = P.jurisdictions["JUR-A"]["max_stake"]
    for game, params in (("blackjack", {}), ("multihand-blackjack", {"hands": 2}), ("pairs-blackjack", {"hands": 1, "side": 100})):
        for stake, offered in ((top, False), (top // 2, True)):
            for _ in range(60):
                r = P.games.play_game(pid, game, stake, params, "AA")
                if r["status"] == "open":
                    assert ("double" in r["outcome"]["actions"]) == offered, (game, stake)
                    assert (r["outcome"].get("double_blocked") == "max_stake") == (not offered)
                    if offered:
                        P.games.act(pid, r["round_id"], "double", {}, "AA")
                    while P.games.open_round(pid, game):
                        P.games.act(pid, r["round_id"], "stand", {}, "AA")
                    break
            else:
                raise AssertionError("no open round")


# ------------------------------------------------------------------ FM3-088: dice targets that cannot win
def test_every_dice_win_pays_more_than_the_stake():
    for target in range(2, 97):
        for n in range(400):
            pay, o = play_dice(100, {"target": target}, ("s", "e", n))
            if o["win"]:
                assert pay > 100
                break
        else:
            assert target < 5
    for target in (97, 98, 1):
        assert code_of(play_dice, 100, {"target": target}, ("s", "e", 1)) == "invalid_target"
    assert 'id="target" type="range" min="2" max="96"' in PAGE


# ------------------------------------------------------------------ FM3-060 / 065 / 078: returns
BLITZ = [gid for gid, g in SLOT_GAMES.items() if isinstance(g, ClassicBlitz)]


@pytest.mark.parametrize("gid", BLITZ[::9])
def test_designed_return_is_the_exact_one(gid):
    assert returns.DESIGNED_BP[gid] == round(exact(SLOT_GAMES[gid]) * 10000)


def test_every_game_has_an_expected_return():
    from casino.games import GAMES
    for gid in GAMES:
        lo, hi = returns.expected(gid)
        assert hi is not None and 0.90 <= hi <= 1.0 and (lo is None or 0.90 <= lo <= hi), gid
    assert set(BLITZ) <= set(returns.DESIGNED_BP)


def test_designed_return_of_the_scratch_card():
    def nothing_among_the_best(k):
        left, state = sum(SCRATCH_WEIGHTS), {9: 1.0}
        for i in range(k):
            nxt, q = {}, SCRATCH_WEIGHTS[i] / left
            for r, p in state.items():
                for c in range(min(2, r) + 1):
                    nxt[r - c] = nxt.get(r - c, 0) + p * comb(r, c) * q**c * (1 - q)**(r - c)
            state, left = nxt, left - SCRATCH_WEIGHTS[i]
        return sum(state.values())
    rtp = sum((nothing_among_the_best(i) - nothing_among_the_best(i + 1)) * SCRATCH_PAYS[i] for i in range(10))
    assert returns.DESIGNED_BP["gilded-scratch"] == round(rtp * 10000)


def test_pairs_side_bet_return_and_its_text():
    perfect, colour, mixed = 5 / 311, 6 / 311, 12 / 311                      # six decks, second card
    pays = sorted(PAIR_PAYS.values())
    rtp = mixed * (pays[0] + 1) + colour * (pays[1] + 1) + perfect * (pays[2] + 1)
    assert round(rtp, 3) == 0.939
    for f in ("casino/table_games.py", "README.md"):
        text = (ROOT / f).read_text(encoding="utf-8")
        assert "93.9%" in text and "95.9%" not in text


@pytest.mark.parametrize("gid", ["dragon-throne", "abyss-treasure", "bingo-reels", "bingo-boost", "vault-breaker", "solar-scarab", "olympus-gold"])
def test_bespoke_slots_return_what_the_table_says(gid):
    """A large sample with fixed seeds: the measured return must lie within 4 standard errors of the documented range."""
    g, n, total, squares = SLOT_GAMES[gid], 12_000, 0.0, 0.0
    for i in range(n):
        x = g.play(1000, {}, ("rtp-sample", gid, i))[0] / 1000
        total += x
        squares += x * x
    mean = total / n
    err = ((squares / n - mean * mean) / n) ** 0.5
    lo, hi = returns.expected(gid)
    assert lo - 4 * err - returns.TOLERANCE <= mean <= hi + 4 * err + returns.TOLERANCE, (mean, err)


def test_a_round_records_the_return_it_was_really_played_at(P):
    pid = cash(P)
    r = P.games.play_game(pid, "blue-dragon", 100, {}, "AA")
    assert r["outcome"]["rtp_bp"] == 9410 == P.games.rtp_bp("blue-dragon")
    assert P.games.scale_factor("blue-dragon") == 1.0
    P.bo_set_rtp("admin", "blue-dragon", 8000)
    assert P.games.scale_factor("blue-dragon") == pytest.approx(8000 / 9410)
    assert P.games.rtp_bp("diamond-dash") == 9747 and P.games.rtp_bp("reef-blaster") == 9600


def _rounds(P, pid, game, n, pay, bp=None, tag=""):
    for i in range(n):
        P.games._record_round(f"{game}{tag}-{i}", pid, game, 1000, pay(i), {}, {}, P.clock.now().isoformat(), "h", i, "cs", bp, "cash")


def test_a_slot_that_pays_too_little_raises_an_alert(P):
    pid = cash(P)
    with P.wallet.atomic():
        _rounds(P, pid, "blue-dragon", 4000, lambda i: 1600 if i % 2 else 0, 9410)            # 80% instead of 94.1%
        _rounds(P, pid, "sky-forge", 4000, lambda i: 1600 if i % 2 else 0, 8000)              # 80%, as set by the operator
        _rounds(P, pid, "vault-breaker", 4000, lambda i: 1400 if i % 2 else 0)                # 70%
        _rounds(P, pid, "video-poker", 4000, lambda i: 1200 if i % 2 else 0)                  # bad play is not a fault
    st = P.monitor.run_once()
    keys = {a["key"] for a in st["alerts"]}
    assert {"rtp:blue-dragon", "rtp:vault-breaker"} <= keys and not {"rtp:sky-forge", "rtp:video-poker"} & keys
    row = next(g for g in st["games"] if g["game_id"] == "sky-forge")
    assert row["expected_rtp"] == 0.8


def test_rounds_from_before_the_change_do_not_raise_false_alarms(tmp_path):
    P = make(tmp_path)
    pid = cash(P)
    with P.wallet.atomic():                                         # recorded as 9600, really played at the designed 94.1%
        _rounds(P, pid, "blue-dragon", 6000, lambda i: 1882 if i % 2 else 0, 9600)
    P.conn.execute("DROP TABLE rtp_epoch")
    P.conn.close()
    P = make(tmp_path)
    st = P.monitor.run_once()
    assert next(g for g in st["games"] if g["game_id"] == "blue-dragon")["expected_rtp"] == 0.941
    assert not [a for a in st["alerts"] if a["key"].startswith("rtp:")]


# ------------------------------------------------------------------ FM3-036: the jackpot pool is in the ledger
def pool(P, coin="GC"):
    return P.wallet.balance(f"house:jackpot_pool:{coin}")


def spin(P, pid, key, stake=1000, coin="GC"):
    return P.games.play_game(pid, "olympus-gold", stake, {}, "US", round_id=key, coin=coin)


def test_jackpot_contributions_are_booked(P):
    pid = coins(P)
    for i in range(5):
        spin(P, pid, f"s{i}")
    assert pool(P) == P.games.jackpots("GC")["olympus-gold"]["pool"] == 5_000_00 + 5 * 10
    assert pool(P, "SC") == 0
    kinds = [r[0] for r in P.conn.execute("SELECT txn_type FROM transactions WHERE txn_type LIKE 'jackpot%'")]
    assert kinds.count("jackpot_seed") == 1 and kinds.count("jackpot_contribution") == 5
    assert P.wallet.trial_balance() == 0 and P.wallet.verify_chain() == []
    n = P.conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0]
    spin(P, pid, "s4")                                                           # a repeated request adds nothing
    assert P.conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0] == n


def test_a_grand_win_leaves_the_pool_and_the_ledger_equal(P, monkeypatch):
    from casino.slots import TitanGold
    pid = coins(P)

    def grand(self, grid, rng, stake, ctx):
        p = ctx.jackpot_add(self.id, 10, self.GRAND_SEED)
        amount = p * min(1.0, stake / self.GRAND_FULL_STAKE)
        ctx.jackpot_reset(self.id, self.GRAND_SEED, int(amount))
        return amount, {"jackpot": "grand", "amount": amount, "orbs": 3}
    spin(P, pid, "a")
    monkeypatch.setattr(TitanGold, "extra", grand)
    for i, stake in enumerate((1000, 100, 100)):                                  # a full Grand, then two part ones
        r = spin(P, pid, f"g{i}", stake)
        assert r["payout"] >= 500 * stake // 10
        assert pool(P) == P.games.jackpots("GC")["olympus-gold"]["pool"] >= 5_000_00
    assert P.conn.execute("SELECT COUNT(*) FROM transactions WHERE txn_type='jackpot_win'").fetchone()[0] == 3
    assert P.wallet.trial_balance() == 0
    assert not [a for a in P.monitor.run_once()["alerts"] if a["key"] == "jackpot_pool"]


def test_an_existing_pool_is_taken_into_the_ledger_once(tmp_path):
    P = make(tmp_path)
    P.conn.execute("INSERT INTO jackpots (game_id, pool) VALUES ('olympus-gold@SC', 612345), ('olympus-gold', 500100)")
    P.conn.close()
    for _ in range(2):
        P = make(tmp_path)
        assert pool(P, "SC") == 612345 and pool(P, "USD") == 500100 and P.wallet.trial_balance() == 0
        P.conn.close()


def test_a_pool_that_differs_from_the_ledger_is_a_critical_alert(P):
    pid = coins(P)
    spin(P, pid, "a")
    P.conn.execute("UPDATE jackpots SET pool = pool + 1")
    a = next(a for a in P.monitor.run_once()["alerts"] if a["key"] == "jackpot_pool")
    assert a["severity"] == "critical"


def test_a_pool_above_the_players_edge_is_shown(P):
    pid = coins(P)
    spin(P, pid, "a")
    assert "jackpot_edge" not in {a["key"] for a in P.monitor.run_once()["alerts"]}
    with P.wallet.atomic():
        P.wallet.post(idempotency_key="x", txn_type="jackpot_contribution", currency="GC", legs=[("house:game_revenue:GC", -600_000), ("house:jackpot_pool:GC", 600_000)])
        P.conn.execute("UPDATE jackpots SET pool = pool + 600000")
    a = next(a for a in P.monitor.run_once()["alerts"] if a["key"] == "jackpot_edge")
    assert a["severity"] == "info"


# ------------------------------------------------------------------ FM3-086: play-through keeps the rule of its day
def test_a_new_playthrough_rule_does_not_reach_back(P):
    pid = coins(P)                                                                 # 1,000 SC under "once"
    P.conn.execute("UPDATE coin_state SET sc_wagered=sc_required")
    assert P.sweeps.overview(pid)["playthrough"]["met"]
    P.sweeps.set_setting("playthrough_x", 3)
    assert P.sweeps.overview(pid)["playthrough"]["met"]
    P.coins.issue(pid, "SC", 100, key="new", txn_type="promo", ref_id="new")
    assert P.sweeps.overview(pid)["playthrough"]["remaining"] == 300
    P.sweeps.set_setting("playthrough_x", 1)
    P.coins.take(pid, "SC", 100, key="back", txn_type="purchase_refund", grant_ref="new")
    assert P.sweeps.overview(pid)["playthrough"]["remaining"] == 0


def test_existing_players_keep_what_they_had_to_play(tmp_path):
    P = make(tmp_path)
    pid = coins(P)
    P.sweeps.set_setting("playthrough_x", 2)
    P.conn.execute("DROP TABLE coin_grants")
    P.conn.execute("UPDATE coin_state SET sc_required=10000")                      # an old database: not multiplied yet
    P.conn.close()
    for _ in range(2):
        P = make(tmp_path)
        assert P.sweeps.overview(pid)["playthrough"]["required"] == 20000
        P.conn.close()


# ------------------------------------------------------------------ FM3-066 / 070 / 076: the player page
def test_page_texts():
    body = PAGE.split("<script>")[0]
    assert "${" not in re.sub(r"<style>.*?</style>", "", body, flags=re.S)
    assert "p.length < 10" in PAGE and "at least 10 characters" in PAGE and "p.length < 8" not in PAGE
    assert "Math.max(.1," not in PAGE and "Math.max(1," in PAGE.split("const clampStake")[1][:60]
    assert "JUR-B" not in PAGE.split('id="view-rg"')[1].split("</section>")[0]


def test_cash_buttons_reuse_their_key_and_lock_while_waiting():
    for name in ("async function deposit(", "$('withdrawBtn').onclick"):
        part = PAGE.split(name)[1][:900]
        assert "once(" in part and "idempotency_key: uuid()" not in part


def test_balances_are_labelled_with_the_coin_of_the_round():
    assert "function roundBalance(r" in PAGE
    for bad in ("setBalance(r.balance - r.payout)", "setBalance(r.balance);", "setBalance(r.balance, false)"):
        assert bad not in PAGE


def test_config_tells_the_page_the_scaled_pays(P):
    P.bo_set_rtp("admin", "blue-dragon", 8000)
    c = TestClient(create_app(P)).get("/api/config").json()
    g, spec = SLOT_GAMES["blue-dragon"], c["slots"]["blue-dragon"]
    sym = next(iter(g.paytable))
    assert spec["paytable"][sym]["5"] == pytest.approx(g.paytable[sym][5] * 8000 / 9410, rel=1e-3)


def test_play_through_the_api_with_key_and_move_number(P):
    c = TestClient(create_app(P))
    r = c.post("/api/signup", json={"username": "alice1", "password": "correct-horse-1", "name": "Alice", "dob": "1990-01-01", "jurisdiction": "JUR-A"})
    h = {"Authorization": "Bearer " + r.json()["token"]}
    c.post("/api/deposit", json={"amount": 100_000, "idempotency_key": "d"}, headers=h)
    body = {"game_id": "gem-mines", "stake": 100, "params": {"mines": 3}, "idempotency_key": str(uuid.uuid4())}
    a, b = (c.post("/api/play", json=body, headers=h).json() for _ in range(2))
    assert a["round_id"] == b["round_id"] and b["seq"] == 0
    assert c.post("/api/play", json={**body, "stake": 200}, headers=h).status_code == 409
    act = lambda seq, cell: c.post("/api/act", json={"round_id": a["round_id"], "action": "reveal", "params": {"cell": cell}, "seq": seq}, headers=h)
    assert act(0, 0).status_code == 200 and act(0, 0).json()["replayed"] is True
    assert act(0, 5).status_code == 409
