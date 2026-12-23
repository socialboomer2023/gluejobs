"""Terms acceptance, the player's own data, closing an account, and prize totals for tax reporting (audit FM3-037).

What the terms must say, how long records must be kept and which prizes must be reported are legal questions: this module records and
adds up, it does not decide them.
"""
from __future__ import annotations

import uuid

from .compliance import ComplianceError
from .identity import same_name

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
        with self.wallet.atomic():
            r = self._decide(staff, request_id, outcome, note)
            if r["kind"] == "erase" and outcome == "done":
                r.update(self.erase(r["player_id"]))
        return r

    RETENTION_YEARS = 5             # payments and compliance records; the lawyer must confirm the number for the real programme

    def erase(self, player_id: str) -> dict:
        """Deletes what we need not keep, at once. Name, date of birth, payments and compliance records stay for RETENTION_YEARS, because
        the law asks for them and an exclusion must still be recognised; purge_due() removes the name after that (audit TS4-011)."""
        b = self.sweeps.coins.balances(player_id)
        if b["sc_redeemable"] or b["sc_pending"] or self.wallet.player_balance(player_id) or self.wallet.balance(f"player:{player_id}:pending_withdrawal"):
            raise ComplianceError("balance_left", "this player still has Sweeps Coins or money, or a payout on its way. Settle that first: without a login they could "
                                  "never collect it")
        c = self.conn
        c.execute("UPDATE users SET username=?, salt='', pw_hash=? WHERE player_id=?", (f"deleted-{player_id[:13]}", "x" * 64, player_id))
        c.execute("DELETE FROM sessions WHERE player_id=?", (player_id,))
        c.execute("UPDATE players SET email=NULL WHERE player_id=?", (player_id,))
        for m in c.execute("SELECT method_id FROM payout_methods WHERE player_id=?", (player_id,)).fetchall():
            c.execute("UPDATE payout_methods SET token='deleted', label='deleted', status='replaced' WHERE method_id=?", (m["method_id"],))
            self.payouts.sign(m["method_id"])
        c.execute("UPDATE sweeps_redemptions SET dest_label=NULL WHERE player_id=?", (player_id,))
        return {"erased": ["sign-in name and password", "e-mail address", "payout accounts"],
                "kept": [f"name and date of birth ({self.RETENTION_YEARS} years)", "payments, play and compliance records", "event files and backups"]}

    def purge_due(self) -> int:
        """The end of the retention time of erased accounts: name and date of birth go too, unless a case or an exclusion still needs them."""
        limit = self.clock.now()
        limit = limit.replace(year=limit.year - self.RETENTION_YEARS, day=min(limit.day, 28)).isoformat()
        n = 0
        for r in self.conn.execute("SELECT DISTINCT p.* FROM privacy_requests q JOIN players p USING (player_id) WHERE q.kind='erase' AND q.status='done' "
                                   "AND q.decided_at<? AND p.name<>'(deleted)'", (limit,)).fetchall():
            if self.players.is_excluded(r) or self.players.open_cases(r["player_id"]):
                continue
            self.conn.execute("UPDATE players SET name='(deleted)', dob='1900-01-01' WHERE player_id=?", (r["player_id"],))
            n += 1
        return n

    def _decide(self, staff: str, request_id: str, outcome: str, note: str) -> dict:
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
            # (audit EV4-020)
            "sweepstakes": rows("SELECT us_state, referral_code, streak_len, streak_day FROM sweeps_players WHERE player_id=?"),
            "invited_by_somebody": bool(self.conn.execute("SELECT 1 FROM sweeps_players WHERE player_id=? AND referred_by IS NOT NULL", (player_id,)).fetchone()),
            "friends_invited": self.conn.execute("SELECT COUNT(*) FROM sweeps_players WHERE referred_by=?", (player_id,)).fetchone()[0],
            "rewards": rows("SELECT created_at, kind, gc, sc, CASE WHEN kind='referral' THEN NULL ELSE detail END detail FROM sweeps_claims WHERE player_id=? ORDER BY created_at"),
            "free_entries": rows("SELECT created_at, code, status, sc, received_on FROM sweeps_amoe WHERE player_id=? ORDER BY created_at"),
            "payment_attempts": rows("SELECT created_at, kind, amount, currency, outcome FROM payment_attempts WHERE player_id=? ORDER BY created_at"),
            "refunds_and_disputes": rows("SELECT created_at, kind, amount, gc, sc, status FROM sweeps_reversals WHERE player_id=? AND kind IN "
                                         "('refund','chargeback','payout_return') ORDER BY created_at"),
            "requests": rows("SELECT created_at, kind, status, decided_at FROM privacy_requests WHERE player_id=? ORDER BY created_at"),
        }

    # ---- tax -----------------------------------------------------------------------------------------
    def tax_report(self, year: int) -> dict:
        """Prizes paid per person and calendar year (UTC), less payouts the bank returned. The reporting threshold is a setting."""
        limit = self.sweeps.settings()["tax"]["report_from_usd"]
        rows = self.conn.execute(
            "SELECT r.player_id, p.name, p.dob, s.us_state AS state, SUM(COALESCE(r.usd_amount, r.amount)) prizes_usd, COUNT(*) payouts "
            "FROM sweeps_redemptions r JOIN players p USING (player_id) LEFT JOIN sweeps_players s USING (player_id) "
            "WHERE r.status='paid' AND substr(COALESCE(r.paying_at, r.decided_at, r.created_at),1,4)=? GROUP BY r.player_id ORDER BY prizes_usd DESC", (str(year),)).fetchall()
        people: list[dict] = []                 # two accounts of one person count together (audit EV4-017)
        for r in map(dict, rows):
            same = next((x for x in people if x["dob"] == r["dob"] and same_name(x["name"], r["name"], exact=True)), None)
            if same:
                same.update(prizes_usd=same["prizes_usd"] + r["prizes_usd"], payouts=same["payouts"] + r["payouts"], accounts=same["accounts"] + 1)
            else:
                people.append({**r, "accounts": 1})
        people.sort(key=lambda x: -x["prizes_usd"])
        return {"year": year, "threshold_usd": limit, "rows": [{**r, "over_threshold": r["prizes_usd"] >= limit} for r in people]}
