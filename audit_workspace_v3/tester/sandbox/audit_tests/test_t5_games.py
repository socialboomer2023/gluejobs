import json, pytest
from h import *
from casino import table_games as T, games as G, slots as S

def _open_bj(P, pid, stake, **kw):
    for i in range(80):
        r = P.games.play_game(pid, "blackjack", stake, {}, "AA", **kw)
        if r["status"] == "open": return r

def test_repro_double_offered_then_refused_above_half_max_stake(tmp_path):
    P = plat(tmp_path); pid = cash(P, 100_000_00); r = _open_bj(P, pid, 300_00); assert "double" in r["outcome"]["actions"]
    raises("stake_out_of_range", P.games.act, pid, r["round_id"], "double", {}, "AA")

def test_repro_retry_after_double_conflicts(tmp_path):
    P = plat(tmp_path); c = api(P); _, h, pid = signup(c)
    for i in range(80):
        b = {"game_id": "multihand-blackjack", "stake": 300, "params": {"hands": 3}, "idempotency_key": f"q{i}"}; r = c.post("/api/play", headers=h, json=b).json()
        if r["status"] == "open" and "double" in r["outcome"]["actions"]: break
    c.post("/api/act", headers=h, json={"round_id": r["round_id"], "action": "double"}); r2 = c.post("/api/play", headers=h, json=b); print(r2.status_code, r2.json()); assert r2.status_code == 409

def test_repro_idempotency_ignores_coin_and_params(tmp_path):
    P = plat(tmp_path); c = api(P); _, h, pid = signup(c); b = {"game_id": "coin-flip", "stake": 100, "idempotency_key": "z"}
    a = c.post("/api/play", headers=h, json={**b, "coin": "GC", "params": {"pick": "heads"}}); d = c.post("/api/play", headers=h, json={**b, "coin": "SC", "params": {"pick": "tails"}})
    print(d.status_code, d.json()["coin"], d.json()["outcome"]["pick"]); assert d.status_code == 201 and d.json()["coin"] == "GC" and d.json()["outcome"]["pick"] == "heads"

def test_repro_win_cap_contradicts_displayed_amounts(tmp_path):
    P = plat(tmp_path); pid = cash(P, 10_000_00); r = P.games.play_game(pid, "gem-mines", 5_00, {"mines": 10}, "AA"); st = json.loads(P.conn.execute("SELECT state FROM open_rounds").fetchone()[0])
    for cell in [i for i in range(25) if i not in st["mines"]][:14]: v = P.games.act(pid, r["round_id"], "reveal", {"cell": cell}, "AA")
    shown = int(v["stake"] * v["outcome"]["multiplier"]); w = P.games.act(pid, r["round_id"], "cashout", {}, "AA")
    print(f"button shows 'Cash out {shown/100:,.2f}', paid {w['payout']/100:,.2f}"); assert w["payout"] == 100_000_00 < shown
    ui = (Path(__file__).resolve().parent.parent/"casino"/"web"/"index.html").read_text(); assert "capped" not in ui and "maximum win" not in ui.lower() and "max win" not in ui.lower()
    cfg = api(P).get("/api/config").text; assert "max_win" not in cfg

def test_repro_capped_jackpot_destroys_the_excess(tmp_path):
    P = plat(tmp_path); pid = cash(P, 100_000_00); P.conn.execute("INSERT INTO jackpots (game_id,pool) VALUES ('olympus-gold', 15000000)")
    g = S.SLOT_GAMES["olympus-gold"]; orig = g.extra
    def forced(grid, rng, stake, ctx): amt = float(ctx._pool(g.id, 0)); ctx.jackpot_reset(g.id, g.GRAND_SEED, int(amt)); return amt, {"jackpot": "grand", "amount": amt, "orbs": 5}
    g.extra = forced
    try: r = P.games.play_game(pid, "olympus-gold", 10_00, {}, "AA")
    finally: g.extra = orig
    pool = P.conn.execute("SELECT pool FROM jackpots").fetchone()[0]; print("advertised pool 150,000.00; paid", r["payout"]/100, "pool now", pool/100); assert r["payout"] == 100_000_00 and pool == 5_000_00

def test_repro_jackpot_pool_is_not_in_the_ledger_and_unprotected(tmp_path):
    P = plat(tmp_path); pid = cash(P, 100_000_00); [P.games.play_game(pid, "olympus-gold", 500_00, {}, "AA") for _ in range(5)]
    assert not P.conn.execute("SELECT 1 FROM accounts WHERE account_id LIKE '%jackpot%'").fetchone()
    P.conn.execute("UPDATE jackpots SET pool=9000000"); assert P.wallet.verify_chain() == [] and P.games.jackpots()["olympus-gold"]["pool"] == 9000000

def test_repro_dice_98_wins_lose_money(tmp_path):
    assert G.payout_for(100, 98) == 98      # a "win" returns less than the stake

def test_control_rng_no_cross_reuse(tmp_path):
    from casino import rng; import random
    seen = {}; r = random.Random(1); alphabet = "|:0123456789a-_"
    for _ in range(200000):
        key = (r.choice(rng.PURPOSES), G.GameService._entropy_seed("".join(r.choices("ab1:|", k=r.randint(0,4))), "".join(r.choices(alphabet, k=r.randint(0,5)))), r.randint(0, 30), r.choice([None, 0, 1, 11]))
        # entropy tuples can only collide if (player, seed) map to the same string
        m = rng.message(*key); assert seen.setdefault(m, key) == key

def test_control_failed_round_reveals_nothing(tmp_path):
    P = plat(tmp_path); pid = cash(P, 50); 
    try: P.games.play_game(pid, "roulette", 100, {"bets": [{"type": "red", "amount": 100}]}, "AA"); assert 0
    except Exception as e: assert "InsufficientFunds" in type(e).__name__ and "number" not in str(e)
    assert P.games._next_nonce(pid) == 0

def test_control_act_after_settle_and_double_cashout(tmp_path):
    P = plat(tmp_path); pid = cash(P, 100_00); r = P.games.play_game(pid, "gem-mines", 1_00, {"mines": 1}, "AA"); st = json.loads(P.conn.execute("SELECT state FROM open_rounds").fetchone()[0])
    P.games.act(pid, r["round_id"], "reveal", {"cell": (st["mines"][0]+1)%25}, "AA"); P.games.act(pid, r["round_id"], "cashout", {}, "AA"); raises("round_not_open", P.games.act, pid, r["round_id"], "cashout", {}, "AA"); invariants(P)
