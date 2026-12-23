"""Double-entry wallet ledger.

Rules
- Amounts are integers in minor units (cents). No floats anywhere near money.
- Every transaction is a set of postings that sums to zero.
- Balances are derived from postings, never stored or edited.
- Every transaction has an idempotency key; a replay returns the original transaction.
- Each account's postings form a hash chain so tampering is detectable.
- Everything a business action writes (ledger legs, payment rows, the game round, the event outbox) goes
  into ONE database transaction via `Wallet.atomic()`: it all commits or none of it does.
- Events are written to an `outbox` table in that same transaction and relayed to the bus after the commit.
  A crash between commit and relay is repaired by `flush_outbox()` at start-up (at-least-once, stable event_id).
"""
from __future__ import annotations

import hashlib
import hmac
import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager

from .infra import Clock, EventBus

HOUSE_ACCOUNTS = ("house:psp_clearing", "house:game_revenue", "house:admin_adjustments")

SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    account_id TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL,
    kind       TEXT NOT NULL,
    currency   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transactions (
    txn_id          TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    txn_type        TEXT NOT NULL,
    ref_id          TEXT,
    player_id       TEXT,
    jurisdiction    TEXT,
    currency        TEXT NOT NULL,
    created_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS postings (
    posting_id TEXT PRIMARY KEY,
    txn_id     TEXT NOT NULL REFERENCES transactions(txn_id),
    account_id TEXT NOT NULL REFERENCES accounts(account_id),
    amount     INTEGER NOT NULL,
    seq        INTEGER NOT NULL,
    prev_hash  TEXT NOT NULL,
    hash       TEXT NOT NULL,
    UNIQUE (account_id, seq)
);
-- _load() fetches a transaction's legs by txn_id after every post; without this it scanned every posting ever made
CREATE INDEX IF NOT EXISTS idx_postings_txn ON postings (txn_id);
CREATE INDEX IF NOT EXISTS idx_accounts_owner ON accounts (owner_id);
-- Running balance per account, updated in the same transaction as the postings. It is a cache of
-- SUM(postings.amount): reading a balance is O(1) instead of scanning an account's whole history
-- (the house revenue account holds every bet ever placed, so the scan made each shot slower than the last).
-- The postings and their hash chain stay the source of truth; trial_balance() and verify_chain() still
-- read them directly.
CREATE TABLE IF NOT EXISTS account_balances (
    account_id TEXT PRIMARY KEY,
    balance    INTEGER NOT NULL
);
-- Signed facts about the ledger itself, e.g. how many postings predate keyed hashing (audit FM2-005).
CREATE TABLE IF NOT EXISTS ledger_meta (
    name  TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    mac   TEXT NOT NULL
);
-- Signed head of every account's chain: lets verify_chain() notice a truncated tail (audit FM-017).
CREATE TABLE IF NOT EXISTS chain_heads (
    account_id TEXT PRIMARY KEY,
    seq        INTEGER NOT NULL,
    hash       TEXT NOT NULL,
    mac        TEXT NOT NULL
);
-- The ledger is append-only at the database level too (audit FM-017). An attacker with DDL rights can drop these triggers,
-- which is exactly what the keyed hash chain and signed heads are there to catch.
CREATE TRIGGER IF NOT EXISTS postings_no_update BEFORE UPDATE ON postings BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS postings_no_delete BEFORE DELETE ON postings BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS transactions_no_update BEFORE UPDATE ON transactions BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS transactions_no_delete BEFORE DELETE ON transactions BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TABLE IF NOT EXISTS outbox (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    topic     TEXT NOT NULL,
    payload   TEXT NOT NULL,
    published INTEGER NOT NULL DEFAULT 0
);
"""


def chain_digest(key, hv: int, prev: str, txn_id: str, account_id: str, amount: int, seq: int, meta: tuple) -> str:
    if hv == 0:
        return hashlib.sha256(f"{prev}|{txn_id}|{account_id}|{amount}|{seq}".encode()).hexdigest()
    # version 1 signs type, currency, reference, player and key; version 2 also the date and the jurisdiction (audit FM3-039).
    # Text is length-prefixed in version 2, so no two different rows can produce the same message.
    if hv == 1:
        msg = "|".join(["v1", prev, txn_id, account_id, str(amount), str(seq), *[str(m) for m in meta[:5]]])
    else:
        msg = "v2|" + "|".join(f"{len(str(x))}:{x}" for x in (prev, txn_id, account_id, amount, seq, *meta))
    return hmac.new(key, msg.encode(), hashlib.sha256).hexdigest()


def head_mac(key, account_id: str, seq: int, h: str) -> str:
    return hmac.new(key, f"head|{account_id}|{seq}|{h}".encode(), hashlib.sha256).hexdigest()


def meta_mac(key, name: str, value: str) -> str:
    return hmac.new(key, f"meta|{name}|{value}".encode(), hashlib.sha256).hexdigest()


def verify_chains(conn, key: bytes | None) -> list[str]:
    """Return the accounts whose ledger state does not verify: a changed/removed/reordered posting, edited transaction metadata,
    a truncated tail, a forged head, a keyed chain downgraded to the legacy unkeyed format, an emptied account, or a cached
    balance that no longer equals the sum of its postings. Version-1 hashes are keyed, so recomputing them needs the secret.

    The whole check runs inside ONE read transaction (a consistent snapshot in WAL mode), so a monitor connection verifying
    while another connection is committing sees a coherent ledger and cannot raise a false alarm (audit FM2-007)."""
    own = not conn.in_transaction
    if own:
        conn.execute("BEGIN")
    try:
        return _verify_snapshot(conn, key)
    finally:
        if own:
            conn.execute("COMMIT")


def _verify_snapshot(conn, key: bytes | None) -> list[str]:
    bad = []
    cutoff = None
    if key:
        meta = conn.execute("SELECT value, mac FROM ledger_meta WHERE name='legacy_cutoff'").fetchone()
        if not meta or not hmac.compare_digest(meta["mac"], meta_mac(key, "legacy_cutoff", meta["value"])):
            bad.append("ledger_meta")                        # cutoff missing or forged: the downgrade guard cannot be trusted
        else:
            cutoff = int(meta["value"])
    sums = {r[0]: r[1] for r in conn.execute("SELECT account_id, COALESCE(SUM(amount),0) FROM postings GROUP BY account_id")}
    cached = {r[0]: r[1] for r in conn.execute("SELECT account_id, balance FROM account_balances")}
    heads = {r["account_id"]: r for r in conn.execute("SELECT * FROM chain_heads")}
    accounts = [r[0] for r in conn.execute("SELECT account_id FROM accounts")]
    for acct in sorted(set(accounts) | set(heads)):
        prev, last_seq, last_hash, ok, last_hv = "GENESIS", 0, None, True, 0
        rows = conn.execute(
            "SELECT p.rowid AS rid, p.*, t.txn_type, t.currency, t.ref_id, t.player_id, t.idempotency_key, t.created_at, t.jurisdiction FROM postings p "
            "LEFT JOIN transactions t USING (txn_id) WHERE p.account_id=? ORDER BY p.seq", (acct,)).fetchall()
        for r in rows:
            if r["hv"] >= 1 and not key:
                ok = False
                break                                                  # cannot verify keyed hashes without the key
            if key and r["hv"] < last_hv:
                ok = False                                             # keyed rows followed by legacy ones: a downgrade
                break
            if key and cutoff is not None and r["hv"] == 0 and r["rid"] > cutoff:
                ok = False                                             # written after keyed hashing started, yet unkeyed
                break
            expect = chain_digest(key, r["hv"], prev, r["txn_id"], acct, r["amount"], r["seq"],
                                  (r["txn_type"], r["currency"], r["ref_id"], r["player_id"], r["idempotency_key"], r["created_at"], r["jurisdiction"]))
            if r["prev_hash"] != prev or r["hash"] != expect or r["seq"] != last_seq + 1:
                ok = False
                break
            prev, last_seq, last_hash, last_hv = r["hash"], r["seq"], r["hash"], r["hv"]
        if ok and key and acct in heads:
            h = heads[acct]
            ok = (hmac.compare_digest(h["mac"], head_mac(key, acct, h["seq"], h["hash"])) and h["seq"] == last_seq
                  and (h["hash"] == last_hash if last_seq > 0 else True))       # also catches an emptied account
        elif ok and key and rows and rows[-1]["hv"] >= 1:
            ok = False                                                 # keyed postings but no signed head
        if ok and sums.get(acct, 0) != cached.get(acct, 0) and (acct in cached or acct in sums):
            ok = False                                                 # cached balance drifted from the postings
        if not ok:
            bad.append(acct)
    n, last = conn.execute("SELECT COUNT(*), COALESCE(MAX(rowid),0) FROM postings").fetchone()
    if n != last:                    # rows are only ever added: a gap means some were deleted, whatever the signed ends say (audit TS4-007)
        bad.append(f"postings: {last - n} row(s) missing")
    return bad


class InsufficientFunds(Exception):
    pass


class LedgerError(Exception):
    pass


class IdempotencyConflict(LedgerError):
    """The same idempotency key was used again with a different request (audit FM-018)."""


class Wallet:
    def __init__(self, conn: sqlite3.Connection, bus: EventBus, clock: Clock, ledger_key: bytes | None = None,
                 adopt_legacy: bool = False):
        self.conn = conn
        self.bus = bus
        self.clock = clock
        # Secret that keys the hash chain. It must NOT live in the database: whoever can edit the database can recompute an
        # unkeyed chain, but not a keyed one. Without a key the legacy unkeyed chain (version 0) is written (tests only).
        self._key = ledger_key
        self._hv = 2 if ledger_key else 0
        self._lock = threading.RLock()
        self._depth = 0
        conn.executescript(SCHEMA)
        if "hv" not in {r[1] for r in conn.execute("PRAGMA table_info(postings)").fetchall()}:
            # ALTER is not blocked by the triggers; existing rows stay version 0 (legacy unkeyed hashes)
            conn.execute("ALTER TABLE postings ADD COLUMN hv INTEGER NOT NULL DEFAULT 0")
        if "uid" not in {r[1] for r in conn.execute("PRAGMA table_info(outbox)").fetchall()}:
            # row numbers start again after a restore, so an id made from them repeats and the pipeline drops the new event
            conn.execute("ALTER TABLE outbox ADD COLUMN uid TEXT")
        if "created_at" not in {r[1] for r in conn.execute("PRAGMA table_info(outbox)").fetchall()}:
            conn.execute("ALTER TABLE outbox ADD COLUMN created_at TEXT")
        # Balances are a cache of the postings. A missing row (older database, lost table) is worked out again; it is no sign of tampering.
        conn.execute("INSERT INTO account_balances SELECT a.account_id, COALESCE((SELECT SUM(p.amount) FROM postings p WHERE p.account_id=a.account_id),0) "
                     "FROM accounts a WHERE a.account_id NOT IN (SELECT account_id FROM account_balances)")
        self.end = self._new_end = None        # (row number, hash) of the last posting this process committed; the monitor looks for it
        if self._key:
            self._check_cutoff(adopt_legacy)
        self.flush_outbox()

    def _check_cutoff(self, adopt_legacy: bool) -> None:
        """The signed 'legacy_cutoff' says how many postings predate keyed hashing; every later one must be keyed (audit FM2-005).
        It is written once, when a ledger is new. It is never re-created over existing postings: doing that silently let anyone
        with write access to the database delete it, rewrite history without the key and have the next start sign the forgery
        (audit FM3-002). A genuinely old database is adopted only when the operator says so (CASINO_ADOPT_LEGACY=1)."""
        row = self.conn.execute("SELECT value, mac FROM ledger_meta WHERE name='legacy_cutoff'").fetchone()
        if row:
            if not hmac.compare_digest(row["mac"], meta_mac(self._key, "legacy_cutoff", row["value"])):
                raise LedgerError("the ledger was signed with a different key, or its signed record was changed. Check ledger.key / "
                                  "CASINO_LEDGER_KEY; nothing was written")
            gone = self.conn.execute(
                "SELECT account_id FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM chain_heads h WHERE h.account_id=a.account_id) "
                "AND EXISTS (SELECT 1 FROM postings p WHERE p.account_id=a.account_id AND p.hv>=1) LIMIT 1").fetchone()
            if gone:
                raise LedgerError(f"the signed end record of ledger account {gone[0]} is missing: somebody changed the database. "
                                  "Restore a backup and investigate")
            return
        last = self.conn.execute("SELECT COALESCE(MAX(rowid),0) FROM postings").fetchone()[0]
        if last and not adopt_legacy:
            raise LedgerError("the ledger's signed record is missing although postings exist. Either somebody removed it, or this "
                              "database comes from a version without signatures. If you are sure it is an old database, start once "
                              "with CASINO_ADOPT_LEGACY=1; otherwise restore a backup and investigate")
        self.conn.execute("INSERT INTO ledger_meta VALUES ('legacy_cutoff', ?, ?)",
                          (str(last), meta_mac(self._key, "legacy_cutoff", str(last))))

    def _digest(self, hv, prev, txn_id, account_id, amount, seq, meta):
        return chain_digest(self._key, hv, prev, txn_id, account_id, amount, seq, meta)

    def _head_mac(self, account_id, seq, h):
        return head_mac(self._key, account_id, seq, h)

    # ---- atomic units of work ---------------------------------------------
    @contextmanager
    def atomic(self):
        """One database transaction. Nested use joins the outer one. Events are relayed only after COMMIT."""
        with self._lock:
            if self._depth > 0:
                yield
                return
            self.conn.execute("BEGIN IMMEDIATE")
            self._depth = 1
            try:
                yield
                self.conn.execute("COMMIT")
                self.end = self._new_end or self.end
            except BaseException:
                self._depth, self._new_end = 0, None
                if self.conn.in_transaction:
                    self.conn.execute("ROLLBACK")
                raise
            self._depth = 0
            self.flush_outbox()

    def emit(self, topic: str, payload: dict) -> None:
        """Queue an event in the outbox. Inside atomic() it commits with the business data."""
        with self._lock:
            self.conn.execute("INSERT INTO outbox (topic, payload, uid, created_at) VALUES (?,?,?,?)",
                              (topic, json.dumps(payload), uuid.uuid4().hex, self.clock.now().isoformat()))
            if self._depth == 0:
                self.flush_outbox()

    def flush_outbox(self) -> None:
        with self._lock:
            if self._depth > 0:
                return
            rows = self.conn.execute("SELECT id, topic, payload, uid, created_at FROM outbox WHERE published=0 ORDER BY id").fetchall()
            for r in rows:
                try:
                    self.bus.publish(r["topic"], json.loads(r["payload"]), event_id=f"ob-{r['uid'] or r['id']}", at=r["created_at"])
                except Exception as exc:        # the business data is already committed; retry on the next flush
                    print(f"WARNING: event relay failed ({exc}); {len(rows)} event(s) stay queued in the outbox", flush=True)
                    return
                self.conn.execute("DELETE FROM outbox WHERE id=?", (r["id"],))

    # ---- accounts -------------------------------------------------------
    def ensure_account(self, account_id: str, owner_id: str, kind: str, currency: str) -> None:
        self.conn.execute(
            "INSERT OR IGNORE INTO accounts VALUES (?,?,?,?)", (account_id, owner_id, kind, currency)
        )

    def open_player_accounts(self, player_id: str, currency: str) -> None:
        for kind in ("cash", "pending_withdrawal"):
            self.ensure_account(f"player:{player_id}:{kind}", player_id, kind, currency)
        for acct in HOUSE_ACCOUNTS:
            self.ensure_account(f"{acct}:{currency}", "house", acct.split(":")[1], currency)

    def _ensure_balance_row(self, account_id: str) -> None:
        # First touch of an account (or a database from before this table existed): seed from the postings.
        if self.conn.execute("SELECT 1 FROM account_balances WHERE account_id=?", (account_id,)).fetchone():
            return
        self.conn.execute(
            "INSERT OR IGNORE INTO account_balances SELECT ?, COALESCE(SUM(amount),0) FROM postings WHERE account_id=?",
            (account_id, account_id),
        )

    def balance(self, account_id: str) -> int:
        self._ensure_balance_row(account_id)
        row = self.conn.execute("SELECT balance FROM account_balances WHERE account_id=?", (account_id,)).fetchone()
        return int(row["balance"])

    def recompute_balance(self, account_id: str) -> int:
        """Slow path straight from the postings, for audits and tests."""
        row = self.conn.execute(
            "SELECT COALESCE(SUM(amount),0) AS b FROM postings WHERE account_id=?", (account_id,)
        ).fetchone()
        return int(row["b"])

    def player_balance(self, player_id: str) -> int:
        return self.balance(f"player:{player_id}:cash")

    # ---- transactions ---------------------------------------------------
    def post(
        self,
        *,
        idempotency_key: str,
        txn_type: str,
        currency: str,
        legs: list[tuple[str, int]],
        ref_id: str | None = None,
        player_id: str | None = None,
        jurisdiction: str | None = None,
        no_overdraft: tuple[str, ...] = (),
    ) -> dict:
        if sum(a for _, a in legs) != 0:
            raise LedgerError(f"unbalanced transaction {txn_type}: {legs}")
        if any(a == 0 for _, a in legs):
            raise LedgerError("zero-amount leg")

        with self.atomic():
            existing = self.conn.execute(
                "SELECT txn_id FROM transactions WHERE idempotency_key=?", (idempotency_key,)
            ).fetchone()
            if existing:
                prior = self._load(existing["txn_id"], replayed=True)
                same = (prior["txn_type"] == txn_type and prior["currency"] == currency and prior["player_id"] == player_id
                        and sorted((r["account_id"], r["amount"]) for r in prior["postings"]) == sorted(legs))
                if not same:
                    raise IdempotencyConflict(f"idempotency key {idempotency_key!r} was already used for a different request")
                return prior
            for account_id, _ in legs:
                row = self.conn.execute("SELECT currency FROM accounts WHERE account_id=?", (account_id,)).fetchone()
                if row and row["currency"] != currency:
                    raise LedgerError(f"account {account_id} is in {row['currency']}, not {currency}")

            for acct in no_overdraft:
                delta = sum(a for acc, a in legs if acc == acct)
                if self.balance(acct) + delta < 0:
                    raise InsufficientFunds(acct)

            txn_id = str(uuid.uuid4())
            now = self.clock.now().isoformat()
            self.conn.execute(
                "INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)",
                (txn_id, idempotency_key, txn_type, ref_id, player_id, jurisdiction, currency, now),
            )
            for account_id, amount in legs:
                self._ensure_balance_row(account_id)   # seeds from postings *before* this leg is added
                last = self.conn.execute(
                    "SELECT seq, hash, hv FROM postings WHERE account_id=? ORDER BY seq DESC LIMIT 1",
                    (account_id,),
                ).fetchone()
                seq = (last["seq"] + 1) if last else 1
                prev_hash = last["hash"] if last else "GENESIS"
                digest = self._digest(self._hv, prev_hash, txn_id, account_id, amount, seq,
                                      (txn_type, currency, ref_id, player_id, idempotency_key, now, jurisdiction))
                cur = self.conn.execute(
                    "INSERT INTO postings (posting_id, txn_id, account_id, amount, seq, prev_hash, hash, hv) VALUES (?,?,?,?,?,?,?,?)",
                    (str(uuid.uuid4()), txn_id, account_id, amount, seq, prev_hash, digest, self._hv),
                )
                self._new_end = (cur.lastrowid, digest)
                if self._hv and self._end_is_signed(account_id, last):
                    self.conn.execute("INSERT OR REPLACE INTO chain_heads VALUES (?,?,?,?)",
                                      (account_id, seq, digest, self._head_mac(account_id, seq, digest)))
                self.conn.execute(
                    "UPDATE account_balances SET balance = balance + ? WHERE account_id=?", (amount, account_id)
                )
            txn = self._load(txn_id)
            self.emit("wallet.transaction", txn)
        return txn

    def _end_is_signed(self, account_id: str, last) -> bool:
        """Sign a new end only if the previous end was still the one we signed. If newest rows were deleted, the old signature stays and
        the damage remains visible for good, instead of being covered by the next ordinary entry (audit FM3-052)."""
        head = self.conn.execute("SELECT seq, hash FROM chain_heads WHERE account_id=?", (account_id,)).fetchone()
        if not head:
            return last is None or last["hv"] == 0          # a new account, or one from before signatures
        return bool(last) and head["seq"] == last["seq"] and head["hash"] == last["hash"]

    def _load(self, txn_id: str, replayed: bool = False) -> dict:
        t = self.conn.execute("SELECT * FROM transactions WHERE txn_id=?", (txn_id,)).fetchone()
        legs = self.conn.execute(
            "SELECT account_id, amount FROM postings WHERE txn_id=? ORDER BY account_id", (txn_id,)
        ).fetchall()
        out = dict(t)
        out["postings"] = [dict(r) for r in legs]
        if replayed:
            out["replayed"] = True
        return out

    # ---- integrity --------------------------------------------------------
    def verify_chain(self) -> list[str]:
        """Accounts whose hash chain does not verify (see verify_chains)."""
        return verify_chains(self.conn, self._key)

    def trial_balance(self) -> int:
        """Sum of every posting. Must always be zero."""
        return int(self.conn.execute("SELECT COALESCE(SUM(amount),0) FROM postings").fetchone()[0])

    def dump(self) -> str:
        rows = self.conn.execute("SELECT account_id, SUM(amount) b FROM postings GROUP BY 1").fetchall()
        return json.dumps({r[0]: r[1] for r in rows}, indent=2)
