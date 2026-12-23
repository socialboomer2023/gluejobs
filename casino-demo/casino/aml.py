"""Real-time money-laundering and fraud rules for the coin model (audit FM3-010).

Each rule opens a case; an open case holds every payout of the player until staff decide. The figures are the sweepstakes setting
'aml' (two-person change). They are starting values: the compliance officer must set them for the real programme.
"""
from __future__ import annotations

from datetime import timedelta

DEFAULTS = {
    "purchases_24h_usd": 2000_00,       # total bought in 24 hours
    "purchases_30d_usd": 5000_00,       # total bought in 30 days
    "purchases_24h_count": 15,          # number of purchases in 24 hours
    "declined_24h_count": 5,            # refused cards in 24 hours: somebody may be testing stolen cards
    "redemptions_30d_usd": 10000_00,    # total asked for in 30 days
    "low_play_min_usd": 200_00,         # below this, buying and redeeming is not looked at
    "low_play_times": 3,                # Sweeps Coins from purchases should have been played at least this many times
}


class CoinRules:
    def __init__(self, conn, clock, players, settings):
        self.conn, self.clock, self.players, self.settings = conn, clock, players, settings

    def _since(self, player_id: str, rule: str, hours: int) -> str | None:
        """Start of the window. None if a case for this rule is already open. History that staff have judged does not count again."""
        row = self.conn.execute("SELECT status, closed_at FROM aml_cases WHERE player_id=? AND rule=? ORDER BY opened_at DESC, rowid DESC LIMIT 1",
                                (player_id, rule)).fetchone()
        if row and not row["closed_at"]:
            return None
        start = (self.clock.now() - timedelta(hours=hours)).isoformat()
        return max(start, row["closed_at"]) if row else start

    def _purchases(self, player_id: str, since: str):
        return self.conn.execute(
            "SELECT COUNT(*) n, COALESCE(SUM(price),0) usd, COALESCE(SUM(sc),0) sc FROM sweeps_purchases WHERE player_id=? AND created_at>? "
            "AND status NOT IN ('pending','failed')", (player_id, since)).fetchone()

    def after_purchase(self, player_id: str) -> None:
        c = self.settings()["aml"]
        for rule, hours, field, limit in (("cumulative_purchases", 24, "usd", c["purchases_24h_usd"]),
                                          ("cumulative_purchases_30d", 720, "usd", c["purchases_30d_usd"]),
                                          ("purchase_velocity", 24, "n", c["purchases_24h_count"])):
            since = self._since(player_id, rule, hours)
            got = self._purchases(player_id, since)[field] if since else 0
            if limit and got >= limit:
                self.players.open_case(player_id, rule, f"{hours}h {field}={got} limit={limit}")

    def after_decline(self, player_id: str) -> None:
        since, limit = self._since(player_id, "card_testing", 24), self.settings()["aml"]["declined_24h_count"]
        if since and limit:
            n = self.conn.execute("SELECT COUNT(*) FROM payment_attempts WHERE player_id=? AND outcome='declined' AND created_at>?",
                                  (player_id, since)).fetchone()[0]
            if n >= limit:
                self.players.open_case(player_id, "card_testing", f"24h declined={n}")

    def _asked(self, player_id: str, since: str) -> int:
        return int(self.conn.execute("SELECT COALESCE(SUM(amount),0) FROM sweeps_redemptions WHERE player_id=? AND created_at>? "
                                     "AND status NOT IN ('rejected','failed','returned')", (player_id, since)).fetchone()[0])

    def _played_since_buying(self, player_id: str, since: str) -> int:
        """Sweeps Coins staked since the first purchase of the window: older play says nothing about this money."""
        return int(self.conn.execute(
            "SELECT COALESCE(SUM(stake),0) FROM game_rounds WHERE player_id=? AND coin='SC' AND created_at>=(SELECT MIN(created_at) FROM sweeps_purchases "
            "WHERE player_id=? AND created_at>? AND status NOT IN ('pending','failed'))", (player_id, player_id, since)).fetchone()[0])

    def before_redemption(self, player_id: str, amount: int) -> None:
        """Runs inside the redemption's transaction, before it is decided whether the request is held."""
        c = self.settings()["aml"]
        since = self._since(player_id, "cumulative_redemptions", 720)
        if since and c["redemptions_30d_usd"]:
            total = amount + self._asked(player_id, since)
            if total >= c["redemptions_30d_usd"]:
                self.players.open_case(player_id, "cumulative_redemptions", f"30d total={total}")
        since = self._since(player_id, "low_play_redemption", 720)
        if since and c["low_play_times"] and amount + self._asked(player_id, since) >= c["low_play_min_usd"]:       # all requests together (EV4-003)
            sc, played = self._purchases(player_id, since)["sc"], self._played_since_buying(player_id, since)
            if sc >= c["low_play_min_usd"] and played < c["low_play_times"] * sc:
                self.players.open_case(player_id, "low_play_redemption", f"bought_sc={sc} played={played} redeeming={amount}")
