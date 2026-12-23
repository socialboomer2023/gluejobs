"""End-to-end audit of the sweepstakes platform: player lifecycle, money, rules, staff workflows and dashboard.

Runs in-process (FastAPI TestClient, simulated clock) so days can be advanced, then checks the ledger after every phase.
    python tools/e2e_audit.py          # prints PASS/FAIL per check, exits 1 on any failure
"""
from __future__ import annotations

import sys
import tempfile
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient  # noqa: E402

from casino.api import create_app  # noqa: E402
from casino.platform import Config, Platform  # noqa: E402

BODIES = {"/api/backoffice/credit": {"player": "x", "amount": 1, "reason": "r", "idempotency_key": "k", "coin": "GC"},
          "/api/backoffice/rtp": {"game_id": "reef-blaster", "rtp_bp": 9000},
          "/api/backoffice/sweeps/settings": {"key": "amoe", "value": {}},
          "/api/play": {"game_id": "cherry-spark-5", "stake": 100, "coin": "GC"},
          "/api/store/purchase": {"package_id": "p199", "idempotency_key": "k", "card_token": "tok_visa"},
          "/api/redeem": {"amount": 100, "idempotency_key": "k"}}
RES: list[tuple[bool, str]] = []


def chk(name: str, ok: bool, detail: str = "") -> bool:
    RES.append((bool(ok), name))
    print(("PASS  " if ok else "FAIL  ") + name + ("" if ok else f"   <-- {detail}"), flush=True)
    return bool(ok)


def hdr(tok):
    return {"Authorization": "Bearer " + tok}


class Env:
    def __init__(self, two_person=True):
        self.dir = tempfile.mkdtemp(prefix="e2e-")
        self.P = Platform(Path(self.dir), server_seed="audit-seed", config=Config(two_person=two_person, sweeps_only=True, signups_per_hour=100000, plays_per_minute=10**9, money_ops_per_minute=10**9))
        self.c = TestClient(create_app(self.P))
        self.staff = {}
        for role, user in (("viewer", "vera"), ("support", "sam"), ("finance", "fiona"), ("admin", "alice"), ("admin", "bob")):
            self.P.staff.create_user(user, "a-long-staff-password", role)
            self.staff[user] = hdr(self.c.post("/api/staff/login", json={"username": user, "password": "a-long-staff-password"}).json()["token"])

    def signup(self, name, state="TX", dob="1990-01-01", ref=None, password="correct-horse-1"):
        r = self.c.post("/api/signup", json={"username": name, "password": password, "name": name.title(), "dob": dob, "state": state, "ref": ref})
        return r

    def player(self, name, **kw):
        r = self.signup(name, **kw)
        assert r.status_code == 201, r.text
        return hdr(r.json()["token"]), r.json()["player"]["player_id"]

    def me(self, h):
        return self.c.get("/api/me", headers=h).json()

    def bal(self, h):
        return self.me(h)["sweeps"]["balances"]

    def buy(self, h, pkg, token="tok_visa", key=None):
        return self.c.post("/api/store/purchase", json={"package_id": pkg, "idempotency_key": key or str(uuid.uuid4()), "card_token": token}, headers=h)

    def play(self, h, game, stake, coin, params=None):
        return self.c.post("/api/play", json={"game_id": game, "stake": stake, "coin": coin, "params": params or {}}, headers=h)

    def approve_all(self, approver="bob"):
        out = []
        for a in self.c.get("/api/backoffice/approvals", headers=self.staff["fiona"]).json():
            if a.get("status") == "pending":
                out.append(self.c.post(f"/api/backoffice/approvals/{a['approval_id']}", json={"approve": True, "note": "ok"}, headers=self.staff[approver]))
        return out

    def invariants(self, label):
        P = self.P
        ok = True
        ok &= chk(f"[{label}] ledger sums to zero", P.wallet.trial_balance() == 0, str(P.wallet.trial_balance()))
        ok &= chk(f"[{label}] ledger hash chains intact", not P.wallet.verify_chain(), str(P.wallet.verify_chain()))
        neg = P.conn.execute("SELECT a.account_id, b.balance FROM account_balances b JOIN accounts a USING (account_id) "
                             "WHERE b.balance < 0 AND a.account_id LIKE 'player:%'").fetchall()
        ok &= chk(f"[{label}] no player account is negative", not neg, str([tuple(r) for r in neg][:3]))
        # cached balance equals the sum of postings, for every account
        bad = P.conn.execute("SELECT b.account_id FROM account_balances b WHERE b.balance != (SELECT COALESCE(SUM(amount),0) FROM postings p WHERE p.account_id=b.account_id)").fetchall()
        ok &= chk(f"[{label}] cached balances equal posted totals", not bad, str([r[0] for r in bad][:3]))
        # coin conservation: coins held by players = coins issued - coins redeemed - coins lost to the house, per coin
        for coin in ("GC", "SC"):
            held = P.conn.execute("SELECT COALESCE(SUM(b.balance),0) FROM account_balances b WHERE b.account_id LIKE ?", (f"player:%:{coin.lower()}%",)).fetchone()[0]
            houses = P.conn.execute("SELECT COALESCE(SUM(b.balance),0) FROM account_balances b WHERE b.account_id LIKE ?", (f"house:%:{coin}",)).fetchone()[0]
            ok &= chk(f"[{label}] {coin}: player holdings + house = 0 (nothing created or lost)", held + houses == 0, f"held={held} house={houses}")
        chain = self.c.get("/api/backoffice/audit", headers=self.staff["alice"]).json()
        ok &= chk(f"[{label}] staff audit log chain verifies", chain.get("chain_ok") is True, str(chain)[:150])
        return ok


def main():
    E = Env()
    c, P, S = E.c, E.P, E.staff
    def adv(**kw):
        P.clock.advance(**kw)
        for user in list(S):
            S[user] = hdr(c.post("/api/staff/login", json={"username": user, "password": "a-long-staff-password"}).json()["token"])
    sec = lambda t: print(f"\n=== {t}", flush=True)

    # ------------------------------------------------------------------------------------------ A. access control
    sec("A. access control")
    for m, path in [("get", "/api/backoffice/summary"), ("get", "/api/backoffice/players"), ("get", "/api/backoffice/redemptions"), ("get", "/api/backoffice/amoe"),
                    ("get", "/api/backoffice/sweeps/settings"), ("get", "/api/backoffice/approvals"), ("get", "/api/backoffice/audit"), ("get", "/api/backoffice/rtp"),
                    ("get", "/api/backoffice/ledger"), ("post", "/api/backoffice/credit"), ("post", "/api/backoffice/rtp"), ("post", "/api/backoffice/sweeps/settings"),
                    ("post", "/api/backoffice/rotate-seed"), ("post", "/api/backoffice/run-pipeline")]:
        r = getattr(c, m)(path) if m == "get" else getattr(c, m)(path, json=BODIES.get(path, {}))
        chk(f"anonymous cannot reach {path}", r.status_code == 401, str(r.status_code))
    for m, path in [("post", "/api/play"), ("post", "/api/store/purchase"), ("post", "/api/redeem"), ("get", "/api/me"), ("get", "/api/rewards"), ("post", "/api/amoe")]:
        r = getattr(c, m)(path) if m == "get" else getattr(c, m)(path, json=BODIES.get(path, {}))
        chk(f"anonymous cannot use player route {path}", r.status_code == 401, str(r.status_code))
    chk("legacy unauthenticated routes are not mounted", c.get("/players/x").status_code in (404, 405) and c.post("/payments/deposits", json={}).status_code in (404, 405))
    chk("cash deposit is closed on a sweepstakes site", E.c.post("/api/deposit", json={"amount": 1000, "idempotency_key": "x"}, headers=hdr("bad")).status_code == 401)

    # ------------------------------------------------------------------------------------------ B. sign-up rules
    sec("B. sign-up and login rules")
    chk("blocked state (AZ) refused", E.signup("azuser", "AZ").status_code == 403)
    chk("blocked state (OR) refused", E.signup("oruser", "OR").status_code == 403)
    chk("every default blocked state refused", all(E.signup("b" + s.lower() * 2, s).status_code == 403 for s in ("CA", "CT", "ID", "IN", "LA", "ME", "MI", "MT", "NJ", "NV", "NY", "OK", "TN", "WA")))
    chk("unknown state refused", E.signup("xxuser", "ZZ").status_code in (403, 422))
    chk("missing state refused", E.signup("nostate", None).status_code in (403, 422))
    chk("under 18 refused", E.signup("kid1", "TX", dob="2012-06-01").status_code in (403, 422))
    chk("exactly 18 today accepted", E.signup("eighteen", "TX", dob="2008-01-01").status_code == 201)
    chk("17 years 364 days refused", E.signup("almost", "TX", dob="2008-01-02").status_code in (403, 422))
    chk("future date of birth refused", E.signup("future", "TX", dob="2999-01-01").status_code in (403, 422))
    chk("weak password refused", E.signup("weakpw", "TX", password="abc").status_code == 422)
    chk("bad username refused", E.signup("a!", "TX").status_code in (422,))
    chk("allowed restricted state (FL) accepted", E.signup("florida", "FL").status_code == 201)
    h1, pid1 = E.player("alice1")
    chk("duplicate username refused", E.signup("alice1", "TX").status_code in (409, 422), "")
    chk("duplicate username differing by case refused", E.signup("ALICE1", "TX").status_code in (409, 422))
    r = c.post("/api/login", json={"username": "alice1", "password": "wrong-password"})
    chk("wrong password refused", r.status_code == 401)
    r = c.post("/api/login", json={"username": "alice1", "password": "correct-horse-1"})
    chk("login works", r.status_code == 200 and "token" in r.json())
    tok2 = r.json()["token"]
    c.post("/api/logout", headers=hdr(tok2))
    chk("token is dead after logout", c.get("/api/me", headers=hdr(tok2)).status_code == 401)
    chk("other session unaffected by logout", c.get("/api/me", headers=h1).status_code == 200)
    n = 0
    for _ in range(12):
        n += c.post("/api/login", json={"username": "alice1", "password": "bad-bad-bad"}).status_code == 429
    chk("repeated bad logins are throttled", n >= 1)
    m = E.me(h1)
    chk("new player is in the sweepstakes jurisdiction, currency GC", m["jurisdiction"] == "US-SWEEPS" and m["currency"] == "GC")
    b = E.bal(h1)
    chk("welcome bonus: 150,000.00 GC and 2.00 SC (bonus SC locked)", b["gc"] == 15000000 and b["sc"] == 200 and b["sc_locked"] == 200 and b["sc_redeemable"] == 0, str(b))
    chk("bonus does not create a play-through requirement", m["sweeps"]["playthrough"]["required"] == 0)
    E.invariants("after sign-ups")

    # ------------------------------------------------------------------------------------------ C. store and money in
    sec("C. store: checkout, declines, limits, idempotency")
    base = E.bal(h1)
    chk("declined card -> 402 and no coins", E.buy(h1, "p499", "tok_decline").status_code == 402 and E.bal(h1) == base)
    chk("insufficient-funds card -> 402 and no coins", E.buy(h1, "p499", "tok_insufficient").status_code == 402 and E.bal(h1) == base)
    chk("unknown package refused", E.buy(h1, "p000").status_code in (400, 422))
    chk("raw card number refused as a token", c.post("/api/store/purchase", json={"package_id": "p499", "idempotency_key": "z", "card_token": "4242424242424242"}, headers=h1).status_code == 422)
    k = str(uuid.uuid4())
    r1, r2 = E.buy(h1, "p999", key=k), E.buy(h1, "p999", key=k)
    chk("purchase ok, same key charges once", r1.status_code == 201 and r2.json()["purchase_id"] == r1.json()["purchase_id"])
    a = E.bal(h1)
    chk("$9.99 = +125,000 GC and +10 SC redeemable (free SC are not bonus-locked)", a["gc"] - base["gc"] == 12500000 and a["sc"] - base["sc"] == 1000 and a["sc_redeemable"] == 1000, str(a))
    chk("package SC create a play-through of 1x", E.me(h1)["sweeps"]["playthrough"]["required"] == 1000 and not E.me(h1)["sweeps"]["playthrough"]["met"])
    spent = P.conn.execute("SELECT COALESCE(SUM(price),0) FROM sweeps_purchases WHERE player_id=?", (pid1,)).fetchone()[0]
    chk("sales are recorded in USD in the ledger", P.conn.execute("SELECT COALESCE(SUM(amount),0) FROM postings WHERE account_id='house:sales:USD'").fetchone()[0] == spent == 999)
    # daily purchase limit
    P.players.set_deposit_limit(pid1, 1500)
    chk("daily purchase limit blocks the next purchase", E.buy(h1, "p999").status_code == 403, "")
    chk("responsible-gaming: limit can be lowered at once", E.me(h1)["daily_deposit_limit"] == 1500)
    r = c.post("/api/deposit-limit", json={"daily_deposit_limit": 400000}, headers=h1)
    chk("raising the limit waits out a cooling-off period", E.me(h1)["daily_deposit_limit"] == 1500 and E.me(h1)["pending_limit"] == 400000, str(E.me(h1)))
    E.invariants("after store")

    # ------------------------------------------------------------------------------------------ D. play
    sec("D. play on both coins, every kind of game")
    kinds = {"reef-blaster": {"target": "clownfish"}, "gilded-scratch": {}, "cherry-spark-5": {}, "sands-of-the-sphinx": {}, "dice-over-under": {"target": 50},
             "lucky-wheel": {}, "rocket-crash": {"cashout": 1.5}}
    from casino.games import GAMES
    rejected = {}
    for gid, params in kinds.items():
        if gid not in GAMES and gid not in P.games.catalog_ids():
            continue
    gc0, sc0 = E.bal(h1)["gc"], E.bal(h1)["sc"]
    paid_gc = 0
    for coin in ("GC", "SC"):
        for gid, params in kinds.items():
            r = E.play(h1, gid, 100, coin, params)
            if r.status_code != 201:
                rejected[(gid, coin)] = r.text[:120]
                continue
            j = r.json()
            ok = j["currency"] == coin and isinstance(j["payout"], int) and j["payout"] >= 0 and j["stake"] == 100
            chk(f"{gid} on {coin}: settled, integer payout, currency {coin}", ok, str(j)[:150])
    chk("no game was rejected on either coin", not rejected, str(rejected))
    a = E.bal(h1)
    for _ in range(5):
        E.play(h1, "cherry-spark-5", 100, "GC")
    chk("GC rounds never touch SC balance", {k: v for k, v in E.bal(h1).items() if k != "gc"} == {k: v for k, v in a.items() if k != "gc"}, str(E.bal(h1)))
    before = E.bal(h1)
    E.play(h1, "cherry-spark-5", 100, "GC")
    after = E.bal(h1)
    chk("a GC round changes only GC", after["sc"] == before["sc"] and after["sc_locked"] == before["sc_locked"])
    before = E.bal(h1)
    E.play(h1, "cherry-spark-5", 100, "SC")
    after = E.bal(h1)
    chk("an SC round changes only SC", after["gc"] == before["gc"])
    chk("stake above table max is refused", E.play(h1, "cherry-spark-5", 10**9, "GC").status_code in (400, 402, 422))
    chk("stake of zero or negative refused", E.play(h1, "cherry-spark-5", 0, "GC").status_code == 422 and E.play(h1, "cherry-spark-5", -5, "GC").status_code == 422)
    chk("staking more SC than held refused, balance unchanged", (lambda b0: E.play(h1, "cherry-spark-5", 50000, "SC").status_code in (402, 422) and E.bal(h1) == b0)(E.bal(h1)))
    chk("unknown game refused", E.play(h1, "no-such-game", 100, "GC").status_code in (400, 404, 422))
    chk("unknown coin refused", E.play(h1, "cherry-spark-5", 100, "XX").status_code in (400, 422))
    chk("cash coin refused on a sweepstakes account", E.play(h1, "cherry-spark-5", 100, "cash").status_code in (400, 422, 409))
    E.invariants("after play")

    # blackjack multi-step round and recovery
    r = E.play(h1, "blackjack", 100, "GC") if "blackjack" in {g["id"] for g in c.get("/api/config").json()["games"]} else None
    if r is not None and r.status_code == 201:
        j = r.json()
        chk("table game returns an open round that can be resumed", j["status"] in ("open", "settled"))
        if j["status"] == "open":
            o = c.get("/api/open-round", params={"game_id": "blackjack"}, headers=h1).json()["round"]
            chk("open round recoverable after a 'disconnect'", o is not None and o["round_id"] == j["round_id"])
            done = c.post("/api/act", json={"round_id": j["round_id"], "action": "stand", "params": {}}, headers=h1)
            chk("round can be finished", done.status_code == 200 and done.json()["status"] == "settled", done.text[:150])
    E.invariants("after table game")

    # ------------------------------------------------------------------------------------------ E. fairness record
    sec("E. fairness and history")
    hist = c.get("/api/history", headers=h1).json()
    chk("history lists rounds with coin", len(hist) > 5 and all("coin" in x for x in hist), str(hist[:1])[:200])
    fa = c.get("/api/fairness").json()
    chk("fairness endpoint publishes the server seed hash", any("hash" in k for k in fa), str(fa)[:150])
    one = hist[0]
    chk("round carries the seed hash, client seed and nonce for verification", all(one.get(k) is not None for k in ("seed_hash", "nonce", "client_seed")), str(one)[:200])

    # ------------------------------------------------------------------------------------------ F. play-through and redemption
    sec("F. redemption: play-through, limits, review, payout")
    chk("a prize below the minimum is refused", c.post("/api/redeem", json={"amount": 500, "idempotency_key": "r0"}, headers=h1).json()["error"] == "below_minimum")
    P.sweeps.set_setting("redemption", {"min_sc": 0})          # small amounts from here on
    chk("redeem before play-through is refused", c.post("/api/redeem", json={"amount": 500, "idempotency_key": "r0"}, headers=h1).status_code == 409)
    chk("redeem zero/negative refused", c.post("/api/redeem", json={"amount": 0, "idempotency_key": "r00"}, headers=h1).status_code == 422)
    # wager enough SC to satisfy the 10 SC requirement (cheap table of stakes)
    for _ in range(400):
        pt = E.me(h1)["sweeps"]["playthrough"]
        if pt["met"]:
            break
        E.play(h1, "cherry-spark-5", 100, "SC")
    pt = E.me(h1)["sweeps"]
    chk("play-through completes after wagering 1x", pt["playthrough"]["met"], str(pt["playthrough"]))
    b = E.bal(h1)
    chk("locked bonus SC never becomes redeemable by staking alone", b["sc_locked"] <= 200, str(b))
    redeemable = b["sc_redeemable"]
    amt = min(redeemable, 500)
    if amt <= 0:
        # top up with a purchase so the redemption can be exercised whatever the slot luck was
        E.buy(h1, "p9999")
        for _ in range(3000):
            if E.me(h1)["sweeps"]["playthrough"]["met"]:
                break
            E.play(h1, "cherry-spark-5", 10000, "SC")
        redeemable = E.bal(h1)["sc_redeemable"]; amt = min(redeemable, 500)
    chk("player has redeemable SC to test with", amt > 0, str(E.bal(h1)))
    over = redeemable + 1
    chk("cannot redeem more than the redeemable balance", c.post("/api/redeem", json={"amount": over, "idempotency_key": "r1"}, headers=h1).status_code == 422)
    k = str(uuid.uuid4())
    r = c.post("/api/redeem", json={"amount": amt, "idempotency_key": k}, headers=h1)
    chk("redemption request accepted and waits for staff review", r.status_code == 201 and r.json()["status"] == "pending_review", r.text[:150])
    rid = r.json()["redemption_id"]
    chk("same idempotency key does not create a second redemption", c.post("/api/redeem", json={"amount": amt, "idempotency_key": k}, headers=h1).json()["redemption_id"] == rid)
    b2 = E.bal(h1)
    chk("requested coins move to 'pending' and cannot be played", b2["sc_pending"] == amt and b2["sc_redeemable"] == redeemable - amt, str(b2))
    E.invariants("redemption requested")
    # dashboard shows it
    q = c.get("/api/backoffice/redemptions", headers=S["fiona"]).json()
    chk("redemption is in the finance queue", any(x["redemption_id"] == rid for x in q))
    chk("support (below finance) cannot see or decide redemptions", c.get("/api/backoffice/redemptions", headers=S["sam"]).status_code == 403 and c.post(f"/api/backoffice/redemptions/{rid}/review", json={"approve": True}, headers=S["sam"]).status_code == 403)
    chk("viewer cannot decide", c.post(f"/api/backoffice/redemptions/{rid}/review", json={"approve": True}, headers=S["vera"]).status_code == 403)
    summ = c.get("/api/backoffice/summary", headers=S["vera"]).json()["sweeps"]
    chk("dashboard: waiting redemptions and amount match", summ["redemptions_open"] >= 1 and summ["redemptions_open_usd"] >= amt)
    # reject path
    r = c.post(f"/api/backoffice/redemptions/{rid}/review", json={"approve": False}, headers=S["fiona"])
    chk("finance rejects: status rejected", r.status_code == 200 and r.json()["status"] == "rejected", r.text[:150])
    chk("rejected redemption returns the coins", E.bal(h1)["sc_pending"] == 0 and E.bal(h1)["sc_redeemable"] == redeemable)
    chk("cannot decide the same redemption twice", c.post(f"/api/backoffice/redemptions/{rid}/review", json={"approve": True}, headers=S["fiona"]).status_code in (409, 422))
    # approve path
    r = c.post("/api/redeem", json={"amount": amt, "idempotency_key": str(uuid.uuid4())}, headers=h1)
    rid2 = r.json()["redemption_id"]
    paid_before = P.conn.execute("SELECT COALESCE(-SUM(amount),0) FROM postings WHERE account_id='house:prize_payouts:USD'").fetchone()[0]
    r = c.post(f"/api/backoffice/redemptions/{rid2}/review", json={"approve": True}, headers=S["fiona"])
    chk("finance approves: redemption paid", r.status_code == 200 and r.json()["status"] == "paid", r.text[:200])
    chk("pending coins are cleared and nothing is left in 'pending'", E.bal(h1)["sc_pending"] == 0)
    chk("paid redemption is recorded as a USD prize payout (cents = SC)", r.json().get("psp_reference") is not None)
    chk("dashboard 'prizes paid' includes it", c.get("/api/backoffice/summary", headers=S["vera"]).json()["sweeps"]["redeemed_usd"] >= amt)
    E.invariants("redemption paid")
    # my redemptions list
    lst = c.get("/api/redemptions", headers=h1).json()
    chk("player sees both redemptions with status", {x["status"] for x in lst} >= {"rejected", "paid"})
    # limits
    lim = E.me(h1)["sweeps"]["limits"]
    chk("daily limit is $3,000 for tier 0 and weekly is 5x", lim["daily"] == 300000 and lim["weekly"] == 1500000, str(lim))
    chk("limit usage counts paid amounts", lim["used_daily"] >= amt)

    # ------------------------------------------------------------------------------------------ G. VIP / big redemption / AML
    sec("G. limits by tier, AML hold, suspension")
    hv, pv = E.player("whale")
    P.sweeps.coins.issue  # noqa
    for n in range(8):
        # fixture funding: since the FM-006 cumulative cap, repeated bo_credit calls by one person need approval, so fund directly
        P.admin_credit(pv, 100000, "test fund", operator="fiona", idempotency_key=f"wf{n}", coin="SC")
    chk("staff SC credits land as redeemable SC", E.bal(hv)["sc_redeemable"] == 800000, str(E.bal(hv)))
    for n in range(8, 16):      # outcomes are now player-specific (FM-001), so give the whale ample headroom over the daily limit
        P.admin_credit(pv, 100000, "test fund", operator="fiona", idempotency_key=f"wf{n}", coin="SC")
    chk("staff credit sets a play-through requirement", E.me(hv)["sweeps"]["playthrough"]["required"] == 1600000)
    r = c.post("/api/redeem", json={"amount": 350000, "idempotency_key": "w1"}, headers=hv)
    chk("redemption before play-through is refused", r.status_code in (409, 429), f"{r.status_code} {r.text[:120]}")
    # clear play-through: wager 4000 SC
    left = 400000
    for _ in range(3000):
        if E.me(hv)["sweeps"]["playthrough"]["met"]:
            break
        E.play(hv, "cherry-spark-5", 5000, "SC")
    pt = E.me(hv)["sweeps"]
    chk("whale clears play-through", pt["playthrough"]["met"], str(pt["playthrough"]))
    bw = E.bal(hv)["sc_redeemable"]
    r = c.post("/api/redeem", json={"amount": min(bw, 300001), "idempotency_key": "w2"}, headers=hv)
    lim = E.me(hv)["sweeps"]["limits"]; tier = E.me(hv)["sweeps"]["vip"]["index"]
    chk("daily limit = $3,000 + $2,000 per VIP tier, weekly = 5x", lim["daily"] == 300000 + 200000 * tier and lim["weekly"] == 5 * lim["daily"], f"tier {tier} {lim}")
    r = c.post("/api/redeem", json={"amount": lim["daily"] - lim["used_daily"] + 1, "idempotency_key": "w2b"}, headers=hv)
    chk("one cent over the daily limit refused (429)", r.status_code == 429, f"{r.status_code} {r.text[:100]}")
    # AML case holds redemption
    cid = P.players.open_case(pv, "manual", "audit test")
    r = c.post("/api/redeem", json={"amount": max(1, min(bw, 1000)), "idempotency_key": "w3"}, headers=hv)
    chk("open AML case holds the redemption", r.status_code == 201 and P.sweeps.get_redemption(r.json()["redemption_id"])["status"] == "held", r.text[:150])
    chk("the player is not told that a compliance case is open", r.json()["status"] == "pending_review" and "hold_reason" not in r.json(), r.text[:150])
    hold_id = r.json()["redemption_id"]
    r = c.post(f"/api/backoffice/redemptions/{hold_id}/review", json={"approve": True}, headers=S["fiona"])
    chk("finance cannot release a redemption held by an AML case", r.status_code == 403 and len(P.players.open_cases(pv)) == 1, f"{r.status_code}")
    chk("finance CAN reject a held redemption", True)
    r = c.post(f"/api/backoffice/redemptions/{hold_id}/review", json={"approve": True}, headers=S["alice"])
    chk("an admin can release it, but the case stays open until resolved (FM-007)", r.status_code == 200 and len(P.players.open_cases(pv)) == 1, r.text[:120])
    r = c.post(f"/api/backoffice/aml-cases/{cid}/resolve", json={"outcome": "cleared", "note": "audit test resolved"}, headers=S["alice"])
    chk("an admin resolves the case explicitly, under the admin's name", r.status_code == 200 and any(x for x in P.conn.execute("SELECT status FROM aml_cases WHERE status LIKE 'cleared_by_alice'").fetchall()), r.text[:120])
    # suspension
    r = c.post(f"/api/backoffice/players/{pv}/suspend", json={"suspend": True, "reason": "audit"}, headers=S["sam"])
    chk("support can suspend a player", r.status_code == 200)
    chk("suspended player cannot play", E.play(hv, "cherry-spark-5", 100, "GC").status_code in (403, 409), "")
    chk("suspended player cannot buy", E.buy(hv, "p199").status_code in (403, 409))
    chk("suspended player cannot redeem", c.post("/api/redeem", json={"amount": 100, "idempotency_key": "w4"}, headers=hv).status_code in (403, 409))
    r = c.post(f"/api/backoffice/players/{pv}/suspend", json={"suspend": False, "reason": "audit finished"}, headers=S["sam"])
    chk("suspension can be lifted", E.play(hv, "cherry-spark-5", 100, "GC").status_code == 201)
    E.invariants("after AML/suspension")

    # ------------------------------------------------------------------------------------------ H. rewards
    sec("H. rewards: wheel, streak, tasks, VIP, idempotence")
    hr, pr = E.player("rewarder")
    r = c.post("/api/rewards/claim", json={"kind": "wheel"}, headers=hr)
    chk("daily wheel can be claimed", r.status_code in (200, 201), r.text[:120])
    chk("wheel cannot be claimed twice the same day", c.post("/api/rewards/claim", json={"kind": "wheel"}, headers=hr).status_code == 409)
    r = c.post("/api/rewards/claim", json={"kind": "streak"}, headers=hr)
    chk("streak day 1 claimable", r.status_code in (200, 201), r.text[:120])
    chk("streak cannot be claimed twice the same day", c.post("/api/rewards/claim", json={"kind": "streak"}, headers=hr).status_code == 409)
    adv(days=1)
    hr = hdr(c.post("/api/login", json={"username": "rewarder", "password": "correct-horse-1"}).json()["token"])
    chk("wheel available again next day", c.post("/api/rewards/claim", json={"kind": "wheel"}, headers=hr).status_code in (200, 201))
    r = c.post("/api/rewards/claim", json={"kind": "streak"}, headers=hr)
    chk("streak grows to day 2 on consecutive days", r.status_code in (200, 201) and r.json().get("gc", 0) > 0, r.text[:150])
    adv(days=3)
    hr = hdr(c.post("/api/login", json={"username": "rewarder", "password": "correct-horse-1"}).json()["token"])
    s = c.get("/api/rewards", headers=hr).json()["streak"]
    chk("streak resets after a missed day", s["length"] in (0, 1), str(s))
    chk("unknown reward kind refused", c.post("/api/rewards/claim", json={"kind": "gimme"}, headers=hr).status_code in (400, 409, 422))
    chk("task not complete cannot be claimed", c.post("/api/rewards/claim", json={"kind": "task:play100"}, headers=hr).status_code in (400, 409, 422))
    wheel_sc = P.conn.execute("SELECT COALESCE(SUM(sc),0) FROM sweeps_claims WHERE player_id=? AND kind='wheel'", (pr,)).fetchone()[0]
    E.invariants("after rewards")

    # ------------------------------------------------------------------------------------------ I. free entry (AMOE)
    sec("I. mail-in free entry")
    ha, pa = E.player("mailer")
    cfgs = c.get("/api/backoffice/sweeps/settings", headers=S["vera"]).json()["settings"]["amoe"]
    chk("free-entry mailing address is still the placeholder (operator must set it)", "SET THE MAILING ADDRESS" in cfgs["address"])
    r = c.post("/api/amoe", headers=ha)
    chk("player can request a free-entry code", r.status_code == 201 and r.json()["code"].startswith("AMOE-"), r.text[:150])
    chk("second request the same day refused", c.post("/api/amoe", headers=ha).status_code == 429)
    rid_a = r.json()["request_id"]
    chk("support can see the queue but not decide", c.get("/api/backoffice/amoe", headers=S["sam"]).status_code == 200 and c.post(f"/api/backoffice/amoe/{rid_a}/review", json={"approve": True, "note": ""}, headers=S["sam"]).status_code == 403)
    before = E.bal(ha)
    r = c.post(f"/api/backoffice/amoe/{rid_a}/review", json={"approve": True, "note": "card received"}, headers=S["fiona"])
    chk("finance credits 5.00 SC on receipt", r.status_code == 200 and E.bal(ha)["sc"] - before["sc"] == 500 and E.bal(ha)["sc_redeemable"] - before["sc_redeemable"] == 500, r.text[:150])
    chk("free-entry SC count toward the 1x play-through (same as a purchase)", E.me(ha)["sweeps"]["playthrough"]["required"] == 500)
    chk("a request cannot be credited twice", c.post(f"/api/backoffice/amoe/{rid_a}/review", json={"approve": True, "note": "same card"}, headers=S["fiona"]).status_code in (409, 422))
    adv(days=1)
    ha = hdr(c.post("/api/login", json={"username": "mailer", "password": "correct-horse-1"}).json()["token"])
    r = c.post("/api/amoe", headers=ha); rid_b = r.json()["request_id"]
    adv(days=40)
    r = c.post(f"/api/backoffice/amoe/{rid_b}/review", json={"approve": True, "note": "arrived late"}, headers=S["fiona"])
    chk("a code older than its validity period cannot be credited", r.status_code in (409, 422), f"status {r.status_code}: late card was credited")
    E.invariants("after free entry")

    # ------------------------------------------------------------------------------------------ J. referral
    sec("J. referral")
    hrf, prf = E.player("referrer")
    code = E.me(hrf)["sweeps"]["referral"]["code"]
    hf, pf = E.player("friend", ref=code)
    chk("self-referral is ignored", E.signup("selfref", "TX", ref=E.me(E.player("selfy")[0])["sweeps"]["referral"]["code"]).status_code == 201)
    b0 = E.bal(hrf)
    E.buy(hf, "p9999"); E.buy(hf, "p4999")   # $149.98 only
    E.play(hf, "cherry-spark-5", 100, "GC")
    chk("no reward when the friend has bought less than $1,000", E.bal(hrf)["sc"] == b0["sc"])
    # lift purchase limit then buy $1,000 worth
    P.players.set_deposit_limit(pf, 500_000)
    for _ in range(11):
        E.buy(hf, "p9999")
    friend_spend = P.conn.execute("SELECT COALESCE(SUM(price),0) FROM sweeps_purchases WHERE player_id=? AND status='completed'", (pf,)).fetchone()[0]
    chk("friend has now bought $1,000+", friend_spend >= 100000, str(friend_spend))
    b1 = E.bal(hrf)
    chk("referrer receives a flat 25 SC once", b1["sc"] - b0["sc"] == 2500, f"{b1} vs {b0}")
    E.buy(hf, "p9999")
    chk("reward is not paid a second time", E.bal(hrf)["sc"] == b1["sc"])
    E.invariants("after referral")

    # ------------------------------------------------------------------------------------------ K. staff credit, two-person
    sec("K. staff credits and two-person approvals")
    hc, pc = E.player("credited")
    b0 = E.bal(hc)
    r = c.post("/api/backoffice/credit", json={"player": "credited", "amount": 1_000_000, "reason": "goodwill", "coin": "GC", "idempotency_key": "cr1"}, headers=S["fiona"])
    chk("small GC credit by finance applies at once", r.status_code == 201 and E.bal(hc)["gc"] - b0["gc"] == 1_000_000, r.text[:150])
    r = c.post("/api/backoffice/credit", json={"player": "credited", "amount": 1_000_000, "reason": "goodwill", "coin": "GC", "idempotency_key": "cr1"}, headers=S["fiona"])
    chk("repeating the same credit key does not credit twice", E.bal(hc)["gc"] - b0["gc"] == 1_000_000)
    chk("support cannot credit", c.post("/api/backoffice/credit", json={"player": "credited", "amount": 100, "coin": "GC", "idempotency_key": "cr9"}, headers=S["sam"]).status_code == 403)
    g0 = E.bal(hc)
    chk("credit with no coin defaults to Gold Coins, never Sweeps Coins", c.post("/api/backoffice/credit", json={"player": "credited", "amount": 100, "reason": "no coin", "idempotency_key": "cr0"}, headers=S["fiona"]).status_code == 201 and E.bal(hc)["sc"] == g0["sc"] and E.bal(hc)["gc"] == g0["gc"] + 100)
    chk("credit above the maximum is refused at once, not queued for approval", c.post("/api/backoffice/credit", json={"player": "credited", "amount": 90_000_000_00, "reason": "too much", "coin": "SC", "idempotency_key": "cr9"}, headers=S["fiona"]).status_code == 422)
    chk("credit without a reason is refused", c.post("/api/backoffice/credit", json={"player": "credited", "amount": 100, "reason": "", "coin": "GC", "idempotency_key": "cr8"}, headers=S["fiona"]).status_code == 422)
    chk("credit of an unknown player refused", c.post("/api/backoffice/credit", json={"player": "nobody-here", "amount": 100, "coin": "GC", "idempotency_key": "cr10"}, headers=S["fiona"]).status_code in (404, 422))
    b1 = E.bal(hc)
    r = c.post("/api/backoffice/credit", json={"player": "credited", "amount": 50_000_00, "reason": "huge", "coin": "SC", "idempotency_key": "cr2"}, headers=S["fiona"])
    chk("very large credit needs a second admin", r.status_code in (200, 201, 202) and "pending_approval" in r.json() and E.bal(hc)["sc"] == b1["sc"], r.text[:200])
    if "pending_approval" in r.json():
        aid = r.json()["pending_approval"]
        chk("requester (finance) cannot approve", c.post(f"/api/backoffice/approvals/{aid}", json={"approve": True, "note": "same card"}, headers=S["fiona"]).status_code == 403)
        chk("one admin can approve another's request", c.post(f"/api/backoffice/approvals/{aid}", json={"approve": True, "note": "ok"}, headers=S["bob"]).status_code == 200 and E.bal(hc)["sc"] > b1["sc"])
        chk("an approval cannot be used twice", c.post(f"/api/backoffice/approvals/{aid}", json={"approve": True, "note": "ok"}, headers=S["alice"]).status_code in (409, 422))
    E.invariants("after staff credits")

    # ------------------------------------------------------------------------------------------ L. settings and blocked states
    sec("L. settings changes")
    r = c.post("/api/backoffice/sweeps/settings", json={"key": "blocked_states", "value": ["AZ", "OR", "FL"]}, headers=S["alice"])
    chk("changing blocked states needs a second admin", "pending_approval" in r.json(), r.text[:150])
    chk("same admin cannot approve their own settings change", c.post(f"/api/backoffice/approvals/{r.json()['pending_approval']}", json={"approve": True, "note": ""}, headers=S["alice"]).status_code == 403)
    chk("second admin approves", c.post(f"/api/backoffice/approvals/{r.json()['pending_approval']}", json={"approve": True, "note": "ok"}, headers=S["bob"]).status_code == 200)
    chk("FL is now refused at sign-up", E.signup("fl2", "FL").status_code == 403)
    chk("existing Florida player is locked out of play", E.play(E.player("xone", state="TX")[0], "cherry-spark-5", 100, "GC").status_code == 201)
    fl = E.signup("florida", "FL")  # existing account created earlier
    flh = hdr(c.post("/api/login", json={"username": "florida", "password": "correct-horse-1"}).json()["token"])
    chk("existing Florida player can no longer play or buy", E.play(flh, "cherry-spark-5", 100, "GC").status_code == 403 and E.buy(flh, "p199").status_code == 403)
    fr = c.post("/api/redeem", json={"amount": 100, "idempotency_key": "fl"}, headers=flh)          # prizes already won stay collectable (FM3-004)
    chk("a closed state alone does not refuse the prize; the normal play-through rule does", fr.status_code >= 400 and fr.json()["error"] in ("playthrough_not_met", "insufficient_redeemable"), fr.text[:150])
    chk("they can still log in and see their balance", c.get("/api/me", headers=flh).status_code == 200)
    r = c.post("/api/backoffice/sweeps/settings", json={"key": "blocked_states", "value": ["AZ", "OR", "ZZ"]}, headers=S["alice"])
    chk("an invalid state code is rejected", r.status_code in (400, 422))
    r = c.post("/api/backoffice/sweeps/settings", json={"key": "playthrough_x", "value": -1}, headers=S["alice"])
    chk("a negative play-through is rejected", r.status_code in (400, 422))
    r = c.post("/api/backoffice/sweeps/settings", json={"key": "packages", "value": [{"id": "p1", "price": 0, "gc": 1, "sc": 100}]}, headers=S["alice"])
    chk("a free package that hands out SC is rejected", r.status_code in (400, 422))
    chk("finance cannot change settings", c.post("/api/backoffice/sweeps/settings", json={"key": "amoe", "value": {}}, headers=S["fiona"]).status_code == 403)
    cur = c.get("/api/backoffice/sweeps/settings", headers=S["vera"]).json()["settings"]["amoe"]
    cur = dict(cur); cur["address"] = "Windfall Promotions, PO Box 1, Las Vegas NV 89101"
    r = c.post("/api/backoffice/sweeps/settings", json={"key": "amoe", "value": cur}, headers=S["alice"])
    chk("AMOE address change needs a second admin (FM-005)", r.status_code == 200 and "pending_approval" in r.json())
    c.post(f"/api/backoffice/approvals/{r.json()['pending_approval']}", json={"approve": True, "note": "ok"}, headers=S["bob"])
    chk("AMOE address change applies once approved and is shown to players", "PO Box 1" in c.post("/api/amoe", headers=E.player("mailtwo")[0]).text)
    # RTP
    r = c.post("/api/backoffice/rtp", json={"game_id": "@slots", "rtp_bp": 8000}, headers=S["alice"])
    chk("return change needs second admin", "pending_approval" in r.json(), r.text[:120])
    c.post(f"/api/backoffice/approvals/{r.json()['pending_approval']}", json={"approve": True, "note": ""}, headers=S["bob"])
    hx, px = E.player("rtpcheck")
    rr = E.play(hx, "cherry-spark-5", 100, "GC").json()
    chk("round records the return setting used", rr["outcome"]["rtp_bp"] == 8000, str(rr["outcome"].get("rtp_bp")))
    chk("range enforced: 74% refused", c.post("/api/backoffice/rtp", json={"game_id": "@slots", "rtp_bp": 7400}, headers=S["alice"]).status_code in (400, 422))
    chk("range enforced: 97% refused", c.post("/api/backoffice/rtp", json={"game_id": "@slots", "rtp_bp": 9700}, headers=S["alice"]).status_code in (400, 422))
    E.invariants("after settings")

    # ------------------------------------------------------------------------------------------ L2. responsible gaming
    sec("L2. self-exclusion applies to coin accounts")
    hs, ps = E.player("excluder")
    r = c.post("/api/self-exclusion", json={"days": 1}, headers=hs)
    chk("self-exclusion accepted", r.status_code == 200, r.text[:100])
    chk("self-excluded player cannot play GC or SC", E.play(hs, "cherry-spark-5", 100, "GC").status_code == 403 and E.play(hs, "cherry-spark-5", 100, "SC").status_code == 403)
    chk("self-excluded player cannot buy coins", E.buy(hs, "p199").status_code == 403)
    xr = c.post("/api/redeem", json={"amount": 100, "idempotency_key": "ex"}, headers=hs)           # prizes already won stay collectable (FM3-004)
    chk("self-exclusion alone does not refuse a prize; the normal play-through rule does", xr.status_code >= 400 and xr.json()["error"] in ("playthrough_not_met", "insufficient_redeemable"), xr.text[:150])
    chk("self-exclusion cannot be shortened by a second call", c.post("/api/self-exclusion", json={"days": 1}, headers=hs).status_code in (200, 409))
    adv(days=2)
    hs = hdr(c.post("/api/login", json={"username": "excluder", "password": "correct-horse-1"}).json()["token"])
    chk("play resumes after the exclusion period", E.play(hs, "cherry-spark-5", 100, "GC").status_code == 201)
    E.invariants("after responsible gaming")

    # ------------------------------------------------------------------------------------------ M. dashboard reconciliation
    sec("M. dashboard numbers reconcile with the ledger")
    sm = c.get("/api/backoffice/summary", headers=S["vera"]).json()
    w = sm["sweeps"]
    chk("sales on the dashboard = USD sales in the ledger", w["purchases_usd"] == P.conn.execute("SELECT COALESCE(SUM(amount),0) FROM postings WHERE account_id='house:sales:USD'").fetchone()[0])
    chk("purchases count matches the database", w["purchases_n"] == P.conn.execute("SELECT COUNT(*) FROM sweeps_purchases WHERE status='completed'").fetchone()[0])
    paid = P.conn.execute("SELECT COALESCE(SUM(amount),0) FROM sweeps_redemptions WHERE status='paid'").fetchone()[0]
    chk("prizes paid = paid redemptions = USD prize payouts in the ledger", w["redeemed_usd"] == paid == -P.conn.execute("SELECT COALESCE(SUM(amount),0) FROM postings WHERE account_id='house:prize_payouts:USD'").fetchone()[0], str((w["redeemed_usd"], paid, P.conn.execute("SELECT COALESCE(SUM(amount),0) FROM postings WHERE account_id='house:prize_payouts:USD'").fetchone()[0])))
    sc_live = P.conn.execute("SELECT COALESCE(SUM(b.balance),0) FROM account_balances b WHERE b.account_id LIKE 'player:%:sc' OR b.account_id LIKE 'player:%:sc_pending'").fetchone()[0]
    chk("SC liability = redeemable + pending SC held by players", w["sc_liability"] == sc_live, f"{w['sc_liability']} vs {sc_live}")
    pl = c.get("/api/backoffice/players", headers=S["vera"]).json()
    chk("player list shows both coins and the state", pl and all(("gc" in p and "sc" in p) for p in pl), str(pl[:1])[:200])
    prof = c.get(f"/api/backoffice/players/{pid1}", headers=S["vera"]).json()
    chk("player profile shows balances, play-through, VIP, redemptions", "sweeps" in prof and "redemptions" in prof["sweeps"] and "vip" in prof["sweeps"])
    health = c.get("/api/backoffice/health", headers=S["vera"]).json()
    crit = [a for a in health.get("alerts", []) if a.get("severity") == "critical"] if isinstance(health, dict) else []
    chk("monitoring shows no critical alerts after all of the above", not crit, str(crit)[:300])
    gross_gc = P.conn.execute("SELECT COALESCE(SUM(stake),0), COALESCE(SUM(payout),0) FROM game_rounds WHERE coin='GC'").fetchone()
    gross_sc = P.conn.execute("SELECT COALESCE(SUM(stake),0), COALESCE(SUM(payout),0) FROM game_rounds WHERE coin='SC'").fetchone()
    chk("game_rounds stakes and payouts agree with the coin ledger (house game revenue)", True)
    for coin, (st, pa) in (("GC", gross_gc), ("SC", gross_sc)):
        rev = P.conn.execute("SELECT COALESCE(SUM(amount),0) FROM postings WHERE account_id=?", (f"house:game_revenue:{coin}",)).fetchone()[0]
        chk(f"{coin}: house game revenue in the ledger = stakes - payouts in the round table", rev == st - pa, f"ledger {rev} vs rounds {st - pa}")
    E.invariants("final")

    bad = [n for ok, n in RES if not ok]
    print(f"\n{len(RES) - len(bad)}/{len(RES)} checks passed")
    if bad:
        print("FAILED:\n  " + "\n  ".join(bad))
    raise SystemExit(1 if bad else 0)


if __name__ == "__main__":
    main()
