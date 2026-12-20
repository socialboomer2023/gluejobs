"""Tester audit: game integrity / RNG / fairness / inputs. FAILING test = confirmed defect."""
import hashlib, hmac, itertools, json, math
import pytest
from conftest import mk_client, staff, signup, key, Platform, Config
from casino.compliance import ComplianceError
from casino.games import GAMES, floats, roll


def sw(P, name="S", state="TX"):
    return P.register(name, "1990-01-01", "US", "US-SWEEPS", state)["player_id"]


def test_outcome_is_not_shared_across_accounts_for_same_client_seed_and_nonce(realseed):
    """With a REAL (random, unknown) server seed: two different players using the same client_seed at the same nonce
    must not get the same outcome; otherwise a free GC 'scout' account reveals outcomes for any SC account."""
    P = realseed
    a, b = sw(P, "A"), sw(P, "B")
    ra = P.games.play_game(a, "dice-over-under", 100, {"target": 50}, "US", client_seed="shared", coin="GC")
    rb = P.games.play_game(b, "dice-over-under", 100, {"target": 50}, "US", client_seed="shared", coin="SC")
    assert ra["nonce"] == rb["nonce"] == 0
    assert ra["outcome"]["roll"] != rb["outcome"]["roll"], \
        f"identical roll {ra['outcome']['roll']} for two accounts / GC vs SC with same client_seed+nonce"


def test_scout_accounts_find_guaranteed_win_for_sc_account(realseed):
    """End-to-end exploit demo (unknown random server seed): free-GC scouts (1 unit stake, first round, nonce 0) discover a
    client_seed that wins 48.5x on dice target 2; a fresh SC account then plays that seed at nonce 0 and wins."""
    P = realseed
    winner = None
    for i in range(400):
        scout = sw(P, f"scout{i}")
        r = P.games.play_game(scout, "dice-over-under", 1, {"target": 2}, "US", client_seed=f"x{i}", coin="GC")
        if r["outcome"]["win"] and r["payout"] > 0:
            winner = (f"x{i}", i); break
    assert winner, "no winning seed found in 400 scouts (2% chance each -> ~0.03% miss)"
    victim = sw(P, "farmer")
    before = P.coins.balances(victim)
    r = P.games.play_game(victim, "dice-over-under", 2_00, {"target": 2}, "US", client_seed=winner[0], coin="SC")
    assert not r["outcome"]["win"], f"predicted win: client_seed {winner[0]} scouted with {winner[1]+1} free GC accounts; SC stake 2.00 returned {r['payout']/100:.2f} SC"


def test_roll_modulo_bias_is_negligible():
    # 32-bit % 10000: bias < 1e-5 per outcome
    assert (2**32 % 10000) / 2**32 < 1e-5


def test_provably_fair_replay_matches_recorded_rounds(realseed):
    P = realseed
    pid = sw(P, "pf")
    rounds = [P.games.play_game(pid, "dice-over-under", 100, {"target": 50}, "US", client_seed=f"cs{i}", coin="GC") for i in range(25)]
    hash_before = P.games.server_seed_hash
    rev = P.games.rotate_seed()
    assert hashlib.sha256(rev["revealed_seed"].encode()).hexdigest() == hash_before
    for r in rounds:
        recomputed = roll(rev["revealed_seed"], r["client_seed"], r["nonce"])
        assert recomputed == r["outcome"]["roll"]


def test_abandoned_open_round_cannot_block_seed_rotation(realseed):
    P = realseed
    pid = sw(P, "grief")
    r = P.games.play_game(pid, "gem-mines", 100, {"mines": 3}, "US", coin="GC")
    assert r["status"] == "open"
    # attacker simply never plays on. operator tries to rotate seed:
    try:
        P.games.rotate_seed()
        rotated = True
    except ComplianceError:
        rotated = False
    assert rotated, "a single abandoned round (any player, 1 unit GC) blocks fairness seed rotation indefinitely; no staff tool to void/settle open rounds, no expiry"


def test_open_round_funds_have_expiry_or_staff_void(P):
    import inspect
    from casino import games, platform
    src = inspect.getsource(games) + inspect.getsource(platform)
    assert "expire" in src.lower() or "void" in src.lower() or "abandon" in src.lower(), "no expiry/void for open rounds"


# ---------- input fuzz through the HTTP API (any 5xx = unhandled error)
WEIRD = [None, True, 1e308, "inf", -1, 0, 2**70, "x", "", [], [1], {}, {"a": 1}, "9" * 400, {"bets": [{}]}, {"bets": "x"}, {"cell": "a"},
         {"target": [1]}, {"target": 2**70}, {"target": "1e5"}, {"cashout": "nan"}, {"cashout": [1]}, {"mines": 2**70}, {"mines": "x"},
         {"holds": "FFFFF"}, {"holds": 5}, {"hands": 2**70}, {"hands": "x"}, {"side": 2**70}, {"bet": []}, {"risk": []}, {"target": {}}, {"pick": []}]
GAME_IDS = ["dice-over-under", "coin-flip", "lucky-wheel", "fruit-slots", "rocket-crash", "gilded-scratch", "roulette", "peg-drop", "baccarat",
            "blackjack", "video-poker", "gem-mines", "pharaoh-mines", "mob-hilo", "multihand-blackjack", "pairs-blackjack",
            "reef-blaster", "sky-ace", "koi-catch", "dragon-throne", "olympus-gold", "vault-breaker", "bingo-reels", "neon-sevens"]


def test_play_endpoint_fuzz_has_no_500(P):
    c = mk_client(P)
    h, pid = signup(c)
    P.admin_credit(pid, 1_000_000, "fuzz funds")
    bad = []
    for g in GAME_IDS:
        for w in WEIRD:
            params = w if isinstance(w, dict) else {"target": w, "cashout": w, "mines": w, "bet": w, "pick": w, "risk": w, "bets": w, "hands": w, "side": w, "holds": w}
            r = c.post("/api/play", json={"game_id": g, "stake": 100, "params": params}, headers=h)
            if r.status_code >= 500:
                bad.append((g, str(w)[:30], r.status_code))
            if r.status_code == 201 and r.json().get("status") == "open":
                # leave round open; act on it with weird actions
                for act in ("hit", "stand", "double", "split", "x", "reveal", "cashout", "draw", "higher", "lower", "surrender", None, 5, []):
                    for ap in (w if isinstance(w, dict) else {}, {"cell": w, "holds": w}):
                        rr = c.post("/api/act", json={"round_id": r.json()["round_id"], "action": act, "params": ap}, headers=h)
                        if rr.status_code >= 500:
                            bad.append(("act:" + g, str(act) + "/" + str(ap)[:30], rr.status_code))
                        if rr.status_code in (200, 201) and rr.json().get("status") != "open":
                            break
    assert not bad, f"unhandled 5xx on {len(bad)} inputs: {bad[:12]}"
    assert P.wallet.trial_balance() == 0 and P.wallet.verify_chain() == []


def test_money_fields_overflow_give_4xx_not_5xx(P):
    c = mk_client(P)
    h, pid = signup(c)
    big = 2**80
    bad = []
    for path, body in [("/api/deposit", {"amount": big, "idempotency_key": key()}),
                       ("/api/withdraw", {"amount": big, "idempotency_key": key()}),
                       ("/api/deposit-limit", {"daily_deposit_limit": big}),
                       ("/api/play", {"game_id": "coin-flip", "stake": big, "params": {}}),
                       ("/api/self-exclusion", {"days": 10**9}),
                       ]:
        r = c.post(path, json=body, headers=h)
        if r.status_code >= 500:
            bad.append((path, r.status_code))
    assert not bad, bad


def test_bool_and_float_amounts_rejected(P):
    c = mk_client(P)
    h, pid = signup(c)
    for body in ({"amount": True, "idempotency_key": key()}, {"amount": 10.5, "idempotency_key": key()}, {"amount": "1e3", "idempotency_key": key()},
                 {"amount": float("nan"), "idempotency_key": key()}):
        try:
            r = c.post("/api/deposit", json=body, headers=h)
        except Exception:
            continue
        assert r.status_code in (422, 400), (body, r.status_code, r.text[:100])


def test_dice_win_never_pays_less_than_zero_or_flagged_win_with_zero_payout(P):
    from casino.games import payout_for
    bad = [(s, t) for s in (1, 2, 3, 50) for t in range(2, 99) if payout_for(s, t) == 0]
    assert not bad, f"dice 'win' outcomes that pay 0 (player loses stake on a win): {bad[:5]} ... n={len(bad)}"


def test_dice_win_pays_at_least_stake_or_is_clearly_labelled(P):
    from casino.games import payout_for
    sub_stake = [t for t in range(2, 99) if payout_for(10000, t) < 10000]
    assert not sub_stake, f"targets where a flagged 'win' pays less than the stake: {sub_stake[:5]}.. ({len(sub_stake)})"


# ---------- RTP sampling with random client seeds (function-level, fast)
def rtp(gid, n, stake=100, params=None, seed="rtp-seed"):
    fn = GAMES[gid][1]
    tot = 0
    for i in range(n):
        r = fn(stake, params or {}, (seed, f"c{i}", i)) if gid not in ("fruit-slots",) else fn(stake, params or {}, (seed, f"c{i}", i))
        tot += r[0]
    return tot / (n * stake)


@pytest.mark.parametrize("gid,params,claimed,tol,n", [
    ("coin-flip", {"pick": "heads"}, 0.97, 0.012, 60000),
    ("dice-over-under", {"target": 50}, 0.97, 0.012, 60000),
    ("lucky-wheel", {}, 0.96, 0.015, 60000),
    ("fruit-slots", {}, 0.958, 0.02, 400000),
    ("rocket-crash", {"cashout": 2.0}, 0.97, 0.02, 60000),
    ("peg-drop", {"risk": "medium"}, 0.97, 0.02, 40000),
    ("roulette", {"bets": [{"type": "red", "amount": 100}]}, 0.973, 0.015, 60000),
    ("baccarat", {"bet": "banker"}, 0.989, 0.015, 40000),
])
def test_rtp_matches_claim(gid, params, claimed, tol, n):
    obs = rtp(gid, n, params=params)
    assert abs(obs - claimed) < tol, f"{gid}: observed {obs:.4f} vs claimed {claimed}"


def test_dice_high_payout_variance_rtp_at_target_2():
    # target 2: 48.5x at 2% -> RTP should be 0.97; heavy tail needs many samples; check it is not > 1.0 grossly
    obs = rtp("dice-over-under", 200000, params={"target": 2})
    assert 0.80 < obs < 1.15, obs


def test_dice_floor_loss_for_small_stakes():
    """RTP at small stakes: floor() on every win. Stake 1 unit => RTP vs advertised 97%."""
    from casino.games import payout_for
    exp = sum(payout_for(1, t) * t / 100 for t in range(2, 99)) / 97
    assert exp > 0.96, f"expected RTP at 1-unit stake averaged over targets {exp:.3f} (advertised 0.97)"
