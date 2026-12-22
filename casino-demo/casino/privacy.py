"""Terms acceptance, the player's own data, closing an account, and prize totals for tax reporting (audit FM3-037).

What the terms must say, how long records must be kept and which prizes must be reported are legal questions: this module records and
adds up, it does not decide them.
"""
from __future__ import annotations

import uuid

from .compliance import ComplianceError

SCHEMA = """
CREATE TABLE IF NOT EXISTS terms_acceptance (
    player_id TEXT NOT NULL, version TEXT NOT NULL, accepted_at TEXT NOT NULL, PRIMARY KEY (player_id, version));
CREATE TABLE IF NOT EXISTS privacy_requests (
    request_id TEXT PRIMARY KEY,
    player_id  TEXT NOT NULL,
    kind       TEXT NOT NULL,          -- close | erase
    status     TEXT NOT NULL,          -- open | done | cancelled
    created_at TEXT NOT NULL,
    decided_at TEXT, decided_by TEXT, note TEXT
);
CREATE INDEX IF NOT EXISTS idx_privacy_player ON privacy_requests (player_id);
"""


class PrivacyService:
    def __init__(self, conn, clock, players, wallet, sweeps, games, payouts, config):
        self.conn, self.clock, self.players, self.wallet = conn, clock, players, wallet
        self.sweeps, self.games, self.payouts, self.config = sweeps, games, payouts, config
        conn.executescript(SCHEMA)
        players.gates.append(self._gate)

    # ---- terms -------------------------------------------------------------------------------
    def check_terms(self, version: str | None) -> None:
        if self.config.require_terms and version != self.config.terms_version:
            raise ComplianceError("terms_required", "please read and accept the current terms")

    def terms_due(self, player_id: str) -> bool:
        return self.config.require_terms and not self.conn.execute(
            "SELECT 1 FROM terms_acceptance WHERE player_id=? AND version=?", (player_id, self.config.terms_version)).fetchone()

    def accept_terms(self, player_id: str, version: str) -> None:
        self.conn.execute("INSERT OR IGNORE INTO terms_acceptance (player_id, version, accepted_at) VALUES (?,?,?)",
                          (player_id, version, self.clock.now().isoformat()))

    # ---- closing -------------------------------------------------------------------------------
    def _closed(self, player_id: str) -> bool:
        return bool(self.conn.execute("SELECT 1 FROM privacy_requests WHERE player_id=? AND status IN ('open','done')", (player_id,)).fetchone())

    def _gate(self, p: dict) -> None:
        """No play and no purchases on a closed account or without the current terms. Collecting a prize does not pass this gate."""
        if self.terms_due(p["player_id"]):
            raise ComplianceError("terms_required", "please read and accept the current terms")
        if self._closed(p["player_id"]):
            raise ComplianceError("account_closed", "you closed this account; contact support")

    def close(self, player_id: str, erase: bool) -> dict:
        kind = "erase" if erase else "close"
        with self.wallet.atomic():
            row = self.conn.execute("SELECT * FROM privacy_requests WHERE player_id=? AND status='open'", (player_id,)).fetchone()
            if row and (row["kind"] == "erase" or not erase):
                return {"kind": row["kind"], "status": "open"}
            if row:
                self.conn.execute("UPDATE privacy_requests SET kind='erase' WHERE request_id=?", (row["request_id"],))
            else:
                self.conn.execute("INSERT INTO privacy_requests (request_id, player_id, kind, status, created_at) VALUES (?,?,?,'open',?)",
                                  (str(uuid.uuid4()), player_id, kind, self.clock.now().isoformat()))
        return {"kind": kind, "status": "open"}

    def requests(self) -> list[dict]:
        return [dict(r) for r in self.conn.execute(
            "SELECT r.*, u.username FROM privacy_requests r LEFT JOIN users u ON u.player_id=r.player_id "
            "ORDER BY r.status<>'open', r.created_at DESC LIMIT 200").fetchall()]

    def decide(self, staff: str, request_id: str, outcome: str, note: str) -> dict:
        if outcome not in ("done", "cancelled"):
            raise ComplianceError("invalid_params", "outcome must be 'done' or 'cancelled'")
        cur = self.conn.execute("UPDATE privacy_requests SET status=?, decided_at=?, decided_by=?, note=? WHERE request_id=? AND status='open'",
                                (outcome, self.clock.now().isoformat(), staff, note[:300], request_id))
        if cur.rowcount != 1:
            raise ComplianceError("not_pending", "no such open request")
        return dict(self.conn.execute("SELECT * FROM privacy_requests WHERE request_id=?", (request_id,)).fetchone())

    # ---- the player's own copy -------------------------------------------------------------------
    def export(self, player_id: str) -> dict:
        """Everything we hold about the player, except notes of compliance checks (telling the player could be an offence)."""
        rows = lambda sql: [dict(r) for r in self.conn.execute(sql, (player_id,)).fetchall()]
        p = self.players.get(player_id)
        user = self.conn.execute("SELECT username FROM users WHERE player_id=?", (player_id,)).fetchone()
        return {
            "profile": {"username": user[0] if user else None, **{k: p[k] for k in (
                "player_id", "name", "dob", "email", "jurisdiction", "currency", "created_at", "daily_deposit_limit", "daily_loss_limit",
                "self_excluded_until")}},
            "terms": rows("SELECT version, accepted_at FROM terms_acceptance WHERE player_id=?"),
            "ledger": rows("SELECT t.created_at, t.txn_type, t.currency, po.amount FROM transactions t JOIN postings po USING (txn_id) "
                           "WHERE t.player_id=? AND po.account_id LIKE 'player:%' ORDER BY t.created_at"),
            "rounds": rows("SELECT created_at, game_id, coin, stake, payout FROM game_rounds WHERE player_id=? ORDER BY created_at"),
            "purchases": rows("SELECT created_at, package_id, price, gc, sc, refunded, status FROM sweeps_purchases WHERE player_id=? ORDER BY created_at"),
            "redemptions": [{**r, "status": "pending_review" if r["status"] == "held" else r["status"]} for r in rows(
                "SELECT created_at, amount, usd_amount, status, dest_label FROM sweeps_redemptions WHERE player_id=? ORDER BY created_at")],
            "payments": [{**r, "status": "pending_review" if r["status"] == "held" else r["status"]} for r in rows(
                "SELECT created_at, direction, amount, currency, status FROM payments WHERE player_id=? ORDER BY created_at")],
            "payout_account": self.payouts.view(player_id),
        }

    # ---- tax -----------------------------------------------------------------------------------------
    def tax_report(self, year: int) -> dict:
        """Prizes paid per person and calendar year (UTC), less payouts the bank returned. The reporting threshold is a setting."""
        limit = self.sweeps.settings()["tax"]["report_from_usd"]
        rows = self.conn.execute(
            "SELECT r.player_id, p.name, p.dob, s.us_state AS state, SUM(COALESCE(r.usd_amount, r.amount)) prizes_usd, COUNT(*) payouts "
            "FROM sweeps_redemptions r JOIN players p USING (player_id) LEFT JOIN sweeps_players s USING (player_id) "
            "WHERE r.status='paid' AND substr(COALESCE(r.paying_at, r.decided_at, r.created_at),1,4)=? GROUP BY r.player_id ORDER BY prizes_usd DESC", (str(year),)).fetchall()
        return {"year": year, "threshold_usd": limit, "rows": [{**dict(r), "over_threshold": r["prizes_usd"] >= limit} for r in rows]}
