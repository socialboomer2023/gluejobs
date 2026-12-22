"""Plays out several days of casino traffic through the HTTP API.

Personas
- regular players in both jurisdictions: deposit, play in the daytime, sometimes withdraw
- underage and sanctioned sign-ups: must be rejected at KYC and blocked from depositing
- geo-blocked attempt: a verified player tries to bet from a country outside the licence
- self-excluder: plays, self-excludes, then tries to bet again
- limit setter: lowers the deposit limit, hits it, asks for an increase that waits out cooling-off
- loss chaser: night play, stake escalation, repeated deposits, limit hits (RG alert expected)
- structurer: many deposits just under the AML threshold, then a fast withdrawal (AML alert expected)
- large depositor: one deposit over the AML threshold; withdrawal held until a back-office review
- client retries with the same idempotency key, a declined card, and one PSP settlement break

python -m simulator.simulate --data_dir demo-data
"""
from __future__ import annotations

import argparse
import json
import random
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from casino.api import create_app
from casino.infra import Clock
from casino.platform import Platform

COUNTRY = {"JUR-A": "AA", "JUR-B": "BB"}


class Sim:
    def __init__(self, data_dir: Path, seed: int):
        self.rng = random.Random(seed)
        self.clock = Clock(datetime(2026, 1, 5, 8, 0, tzinfo=timezone.utc))
        self.platform = Platform(data_dir, clock=self.clock, duplicate_every=7, server_seed=f"seed-{seed}")
        self.c = TestClient(create_app(self.platform, legacy_api=True))   # simulator only; never enabled in production
        self.log: dict = {"personas": {}, "expect": {}, "http_status": {}}

    # ---- thin API wrappers ---------------------------------------------------
    def _note(self, r):
        self.log["http_status"][str(r.status_code)] = self.log["http_status"].get(str(r.status_code), 0) + 1
        return r

    def register(self, name, dob, jur):
        return self._note(self.c.post("/players", json={"name": name, "dob": dob, "country": COUNTRY[jur],
                                                       "jurisdiction": jur}))

    def deposit(self, pid, amount, jur, key=None, token="tok_visa"):
        return self._note(self.c.post("/payments/deposits", json={"player_id": pid, "amount": amount, "card_token": token},
                                      headers={"Idempotency-Key": key or str(uuid.uuid4()), "X-Geo-Country": COUNTRY[jur]}))

    def withdraw(self, pid, amount, jur):
        return self._note(self.c.post("/payments/withdrawals", json={"player_id": pid, "amount": amount},
                                      headers={"Idempotency-Key": str(uuid.uuid4()), "X-Geo-Country": COUNTRY[jur]}))

    def bet(self, pid, stake, target, country):
        return self._note(self.c.post("/games/dice/rounds", json={"player_id": pid, "stake": stake, "target": target},
                                      headers={"X-Geo-Country": country}))

    def balance(self, pid):
        return self.c.get(f"/players/{pid}").json()["balance"]

    def at(self, day: int, hour: int, minute: int = 0):
        self.clock.set(datetime(2026, 1, 5 + day, hour, minute, tzinfo=timezone.utc))

    def play_session(self, pid, jur, rounds, stake_range=(100, 1000), escalate=False):
        stake = self.rng.randint(*stake_range) // 10 * 10
        for _ in range(rounds):
            if self.balance(pid) < stake:
                break
            r = self.bet(pid, stake, self.rng.choice([10, 25, 50, 75, 90]), COUNTRY[jur])
            self.clock.advance(seconds=self.rng.randint(5, 40))
            if escalate and r.status_code == 201 and r.json()["payout"] == 0:
                stake = min(stake * 2, 20000)  # doubling after each loss: classic chasing

    # ---- scenario --------------------------------------------------------------
    def run(self, players_per_jurisdiction: int, days: int) -> dict:
        regulars = []
        self.at(0, 8)
        for jur in ("JUR-A", "JUR-B"):
            for i in range(players_per_jurisdiction):
                r = self.register(f"Player {jur} {i}", f"{self.rng.randint(1960, 2000)}-0{self.rng.randint(1, 9)}-15", jur)
                regulars.append((r.json()["player_id"], jur))
                self.clock.advance(minutes=1)
        self.log["personas"]["regulars"] = [p for p, _ in regulars]

        # KYC rejections
        under = self.register("Young Player", "2006-06-01", "JUR-B").json()   # 19, JUR-B needs 21
        sanc = self.register("Ivan Sanctioned", "1980-01-01", "JUR-A").json()
        self.log["personas"].update(underage=under["player_id"], sanctioned=sanc["player_id"])
        self.log["expect"]["blocked_deposit_status"] = [
            self.deposit(under["player_id"], 5000, "JUR-B").status_code,
            self.deposit(sanc["player_id"], 5000, "JUR-A").status_code]

        # Special personas, all in JUR-A unless noted
        excl = self.register("Sam Excluder", "1985-03-03", "JUR-A").json()["player_id"]
        limiter = self.register("Lee Limits", "1979-07-07", "JUR-A").json()["player_id"]
        chaser = self.register("Chris Chaser", "1992-02-02", "JUR-B").json()["player_id"]
        struct = self.register("Sid Structurer", "1975-05-05", "JUR-A").json()["player_id"]
        big = self.register("Bea Bigdeposit", "1968-08-08", "JUR-A").json()["player_id"]
        self.log["personas"].update(self_excluder=excl, limit_setter=limiter, loss_chaser=chaser,
                                    structurer=struct, large_depositor=big)
        # Structurer and large depositor raise limits on day 0; increases wait 24h cooling-off.
        self._note(self.c.post(f"/players/{struct}/deposit-limit", json={"daily_deposit_limit": 2_000_000}))
        self._note(self.c.post(f"/players/{big}/deposit-limit", json={"daily_deposit_limit": 2_000_000}))

        for day in range(days):
            # Regular daytime play
            self.at(day, 10)
            for pid, jur in regulars:
                if day == 0 or self.rng.random() < 0.6:
                    self.deposit(pid, self.rng.choice([2000, 5000, 10000, 20000]), jur)
                self.play_session(pid, jur, self.rng.randint(10, 40))
                self.clock.advance(minutes=3)
            # Some regulars cash out at end of day, after wagering through their deposits
            self.at(day, 20)
            for pid, jur in self.rng.sample(regulars, k=max(1, len(regulars) // 4)):
                bal = self.balance(pid)
                if bal > 1000:
                    self.withdraw(pid, bal // 2, jur)

            if day == 0:
                self.at(0, 12)
                self.deposit(excl, 10000, "JUR-A")
                self.play_session(excl, "JUR-A", 10)
                self._note(self.c.post(f"/players/{excl}/self-exclusion", json={"days": 180}))

                # Geo-blocked attempt by a JUR-A regular from country BB
                pid = next(p for p, j in regulars if j == "JUR-A")
                self.log["expect"]["geo_block_status"] = self.bet(pid, 100, 50, "BB").status_code

                # Limit setter: lower to 30.00, deposit 20 ok, 20 more blocked, ask for 500.00
                self._note(self.c.post(f"/players/{limiter}/deposit-limit", json={"daily_deposit_limit": 3000}))
                self.deposit(limiter, 2000, "JUR-A")
                self.log["expect"]["limit_block_status"] = self.deposit(limiter, 2000, "JUR-A").status_code
                self._note(self.c.post(f"/players/{limiter}/deposit-limit", json={"daily_deposit_limit": 50000}))
                self.log["expect"]["limit_still_blocked_status"] = self.deposit(limiter, 2000, "JUR-A").status_code

                # Idempotent retry and a declined card
                pid0, jur0 = regulars[0]
                key = str(uuid.uuid4())
                self.deposit(pid0, 7700, jur0, key=key)
                self.deposit(pid0, 7700, jur0, key=key)  # network retry: must not double-credit
                self.log["expect"]["retried_deposit"] = {"player_id": pid0, "key": key, "amount": 7700}
                self.log["expect"]["declined_status"] = self.deposit(pid0, 5000, jur0, token="tok_decline").status_code

            if day == 1:
                self.at(1, 9)
                self.log["expect"]["excluded_bet_status"] = self.bet(excl, 100, 50, "AA").status_code
                # Limit setter's increase has passed its 24h cooling-off by now (requested day 0 ~12:00)
                self.at(1, 13)
                self.log["expect"]["limit_after_cooloff_status"] = self.deposit(limiter, 20000, "JUR-A").status_code

                # Structurer: five deposits of 1,800.00 (90% of the 2,000.00 threshold) within a few hours
                for h in range(5):
                    self.at(1, 14 + h)
                    self.deposit(struct, 180000, "JUR-A")
                self.play_session(struct, "JUR-A", 5, stake_range=(500, 500))
                self.at(1, 20)
                w = self.withdraw(struct, 800000, "JUR-A").json()
                self.log["expect"]["structurer_withdrawal"] = w
                self._note(self.c.post(f"/backoffice/withdrawals/{w['payment_id']}/review", json={"approve": False}))

                # Large depositor: 2,500.00 over the threshold -> case; withdrawal held, then approved
                self.at(1, 15)
                self.deposit(big, 250000, "JUR-A")
                self.play_session(big, "JUR-A", 30, stake_range=(5000, 5000))
                self.at(1, 21)
                w = self.withdraw(big, min(100000, self.balance(big)), "JUR-A").json()
                self.log["expect"]["large_depositor_withdrawal_initial"] = w["status"]
                r = self._note(self.c.post(f"/backoffice/withdrawals/{w['payment_id']}/review?aml_override=true", json={"approve": True}))
                self.log["expect"]["large_depositor_withdrawal_final"] = r.json()["status"]

            # Loss chaser plays at night, every night, chasing losses
            self.at(day, 1)
            for n in range(3):
                r = self.deposit(chaser, 20000, "JUR-B")
                self.play_session(chaser, "JUR-B", 25, stake_range=(200, 200), escalate=True)
            if day == 0:
                self._note(self.c.post(f"/players/{chaser}/deposit-limit", json={"daily_deposit_limit": 200000}))

        # Settlement: PSP drops one regular deposit from its file -> one reconciliation break
        dropped = self.platform.conn.execute(
            "SELECT payment_id FROM payments WHERE direction='deposit' AND status='completed' ORDER BY created_at LIMIT 1"
        ).fetchone()[0]
        self.platform.psp.inject_missing_from_settlement(dropped)
        self.platform.psp.export_settlement_files(self.platform.lake)
        self.log["expect"]["recon_break_payment_id"] = dropped

        self.log["expect"]["ledger_health"] = self.c.get("/backoffice/ledger/health").json()
        return self.log


def simulate(data_dir: Path, seed: int = 42, players_per_jurisdiction: int = 15, days: int = 3) -> dict:
    sim = Sim(Path(data_dir), seed)
    log = sim.run(players_per_jurisdiction, days)
    log["platform"] = sim.platform
    return log


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data_dir", default="demo-data")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--players", type=int, default=15)
    ap.add_argument("--days", type=int, default=3)
    a = ap.parse_args()
    if Path(a.data_dir).exists() and any(Path(a.data_dir).iterdir()):
        raise SystemExit(f"{a.data_dir} is not empty; pick a new --data_dir")
    log = simulate(Path(a.data_dir), a.seed, a.players, a.days)
    log.pop("platform")
    print(json.dumps({"personas": {k: v for k, v in log["personas"].items() if k != "regulars"},
                      "regular_players": len(log["personas"]["regulars"]), "expect": log["expect"],
                      "http_status": log["http_status"]}, indent=2, default=str))


if __name__ == "__main__":
    main()
