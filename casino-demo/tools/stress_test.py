"""Stress test: many simulated players fire shots (and other games) at a running server, then the ledger is checked.

Run the server first (run.bat, or `uvicorn casino.api:app --port 8000`), then in another terminal:

    python tools/stress_test.py --players 8 --plays 300
    python tools/stress_test.py --players 8 --plays 300 --db demo-data/casino.db    # also reconciles every balance

It creates throw-away accounts named stress-<random>-N, deposits play money, and mimics rapid fire
(shots sent back to back, like holding the mouse down). It reports the time per shot, then checks that
the ledger still sums to zero, no hash chain is broken, and (with --db) every cached balance equals the
sum of its postings and every player's balance equals deposits + payouts - stakes.
Needs: httpx (already in requirements.txt).
"""
import argparse
import random
import sqlite3
import statistics
import string
import threading
import time

import httpx

GAMES = [("reef-blaster", {"target": "clownfish"}), ("reef-blaster", {"target": "shark"}), ("sky-ace", {"target": "balloon"}),
         ("koi-catch", {"target": "shrimp"}), ("dice-over-under", {"target": 50})]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--players", type=int, default=8)
    ap.add_argument("--plays", type=int, default=300, help="plays per player")
    ap.add_argument("--stake", type=int, default=100, help="stake in cents")
    ap.add_argument("--staff-user", help="staff login, to read the ledger health endpoint (password is asked)")
    ap.add_argument("--geo", help="country header value your proxy would add, e.g. AA (only if CASINO_GEO_HEADER is set)")
    ap.add_argument("--geo-header", default="CF-IPCountry")
    ap.add_argument("--db", help="path to casino.db for a full balance reconciliation (same machine only)")
    a = ap.parse_args()
    extra = {a.geo_header: a.geo} if a.geo else {}
    tag = "".join(random.choices(string.ascii_lowercase, k=5))
    lat, errors, lock = [], {}, threading.Lock()

    def player(i):
        c = httpx.Client(base_url=a.url, timeout=120)
        r = c.post("/api/signup", json={"username": f"stress-{tag}-{i}", "password": "stress-password-1", "name": "Stress " + tag, "dob": f"{1960 + i // 28}-01-{i % 28 + 1:02}",
                                        "accepted_terms": c.get("/api/config").json().get("terms_version")})
        r.raise_for_status()
        h = {"Authorization": "Bearer " + r.json()["token"], **extra}
        c.post("/api/deposit", json={"amount": 100_000, "idempotency_key": f"{tag}-{i}"}, headers=h)
        for k in range(a.plays):
            g, params = random.choice(GAMES)
            t = time.perf_counter()
            x = c.post("/api/play", json={"game_id": g, "stake": a.stake, "params": params}, headers=h)
            with lock:
                lat.append((time.perf_counter() - t) * 1000)
                if x.status_code != 201:
                    errors[x.status_code] = errors.get(x.status_code, 0) + 1
            if k % 10 == 0:
                c.get("/api/history", headers=h)

    ts = [threading.Thread(target=player, args=(i,)) for i in range(a.players)]
    t0 = time.time()
    [t.start() for t in ts]
    [t.join() for t in ts]
    el = time.time() - t0
    lat.sort()
    print(f"{len(lat)} plays in {el:.1f}s ({len(lat)/el:.0f}/s) | per play: avg {statistics.mean(lat):.0f} ms, "
          f"p95 {lat[int(len(lat)*.95)]:.0f} ms, max {lat[-1]:.0f} ms | non-201 responses: {errors or 'none'}")
    ok = True
    if a.staff_user:
        import getpass
        sc = httpx.Client(base_url=a.url, timeout=60)
        t = sc.post("/api/staff/login", json={"username": a.staff_user, "password": getpass.getpass("Staff password: ")})
        t.raise_for_status()
        h = sc.get("/api/backoffice/ledger", headers={"Authorization": "Bearer " + t.json()["token"]}).json()
        ok = h["trial_balance"] == 0 and not h["broken_chains"]
        print("ledger health:", h, "->", "OK" if ok else "PROBLEM")
    else:
        print("(pass --staff-user NAME to also check the ledger through the back office; --db checks it directly)")
    if a.db:
        db = sqlite3.connect(a.db)
        bad = db.execute("""SELECT account_id FROM account_balances b WHERE balance !=
                            (SELECT COALESCE(SUM(amount),0) FROM postings p WHERE p.account_id=b.account_id)""").fetchall()
        neg = db.execute("SELECT COUNT(*) FROM account_balances WHERE account_id LIKE 'player:%:cash' AND balance<0").fetchone()[0]
        rows = db.execute("""SELECT p.player_id,
            COALESCE((SELECT SUM(payout-stake) FROM game_rounds WHERE player_id=p.player_id),0) +
            COALESCE((SELECT SUM(amount) FROM postings po JOIN transactions t USING(txn_id)
                      WHERE po.account_id='player:'||p.player_id||':cash' AND t.txn_type NOT IN ('bet','win')),0),
            (SELECT balance FROM account_balances WHERE account_id='player:'||p.player_id||':cash') FROM players p""").fetchall()
        wrong = [r for r in rows if r[1] != r[2]]
        print(f"cached balance != ledger: {len(bad)} | negative player balances: {neg} | players whose balance != deposits+payouts-stakes: {len(wrong)}")
        ok = ok and not bad and not neg and not wrong
    print("RESULT:", "PASS" if ok and not errors else "CHECK ABOVE")


if __name__ == "__main__":
    main()
