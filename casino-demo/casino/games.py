"""Game service with five original demo games, all provably fair.

Every round draws its random numbers from HMAC_SHA256(server_seed, f"{player_id}|{client_seed}:{nonce}").
The digest is cut into 8 chunks of 8 hex digits, each turned into a float in [0, 1).
The server publishes sha256(server_seed) before play, so any round can be recomputed later.
Production replaces this with a lab-certified RNG (GLI-19) and certified game maths.

Game              Player chooses                     Theoretical RTP
dice-over-under   target 2..96, win if roll < target    97.0%
coin-flip         heads or tails, pays 1.94x            97.0%
lucky-wheel       nothing, 20 segments                  96.0%
fruit-slots       nothing, 3 reels x 6 symbols          ~95.8%
rocket-crash      auto cash-out multiplier 1.01..100    97.0%

Video slots (casino/slots.py, 5x3 reels, 20 lines; figures from exact calculation or 2.4 million rounds, see casino/returns.py):
dragon-throne     Dragonfire Throne                     97.3%
olympus-gold      Gold of the Titans                    ~97% at stakes up to 10.00 with the Grand at its start of 5,000.00;
                                                        94.4% at 100.00. Rises as the pool grows (100% at about 10,318.00)
abyss-treasure    Abyssal Treasure                      ~95%
bingo-reels       Bingo Blast Reels                     ~95%
vault-breaker     Vault Breaker (hold & spin)           ~96.7%
solar-scarab      Solar Scarab Link (hold & spin)       ~95%

Table and instant games (casino/table_games.py): blackjack ~99% (good play), roulette 97.3%,
video-poker ~97.3% (good holds), peg-drop ~97%, gem-mines 97%.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import uuid
from datetime import datetime, timedelta

from .coins import COINS, CoinBook
from . import returns
from . import rng as rng_mod
from .compliance import ComplianceError, PlayerService
from .infra import Clock, EventBus
from .slots import SLOT_GAMES, ClassicBlitz, jackpot_seed, stream, validate_slot_params
from .money import scale, units
from .table_games import (MULTI_GAMES, PLANES, KOI, SHOOTERS, _shooter, play_baccarat, play_fish, play_peg_drop,
                          play_roulette)
from .wallet import IdempotencyConflict, LedgerError, Wallet

SCHEMA = """
CREATE TABLE IF NOT EXISTS game_rounds (
    round_id   TEXT PRIMARY KEY,
    player_id  TEXT NOT NULL,
    game_id    TEXT NOT NULL,
    stake      INTEGER NOT NULL,
    payout     INTEGER NOT NULL,
    params     TEXT NOT NULL,
    outcome    TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_game_rounds_player ON game_rounds (player_id, created_at DESC);
CREATE TABLE IF NOT EXISTS open_rounds (
    round_id   TEXT PRIMARY KEY,
    player_id  TEXT NOT NULL,
    game_id    TEXT NOT NULL,
    stake      INTEGER NOT NULL,       -- total staked so far (doubles add to it)
    params     TEXT NOT NULL,
    state      TEXT NOT NULL,          -- server-only: includes the shuffled deck / mine positions
    client_seed TEXT NOT NULL,
    nonce      INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS server_seeds (
    seed_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    seed        TEXT NOT NULL,
    seed_hash   TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    revealed_at TEXT
);
CREATE TABLE IF NOT EXISTS player_nonce (
    player_id TEXT NOT NULL,
    seed_id   INTEGER NOT NULL,
    nonce     INTEGER NOT NULL,
    PRIMARY KEY (player_id, seed_id)
);
CREATE TABLE IF NOT EXISTS game_settings (
    game_id    TEXT PRIMARY KEY,
    rtp_bp     INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS game_settings_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id    TEXT NOT NULL,
    old_bp     INTEGER NOT NULL,
    new_bp     INTEGER NOT NULL,
    changed_at TEXT NOT NULL,
    changed_by TEXT NOT NULL,
    approved_by TEXT
);
CREATE TABLE IF NOT EXISTS jackpots (
    game_id    TEXT PRIMARY KEY,
    pool       INTEGER NOT NULL,       -- current progressive pool in minor units
    last_won   INTEGER,
    last_won_at TEXT
);
-- What a round key (or a multi-step round) was used for, and the last move made in it: a repeated request is answered, not played
-- again, and a different request with the same key is refused (audit FM3-020, FM3-064).
CREATE TABLE IF NOT EXISTS round_requests (
    round_id    TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    seq         INTEGER NOT NULL DEFAULT 0,     -- moves made so far
    last_move   TEXT
);
"""

DICE_RTP = 0.97
WHEEL = [0, 1.2, 0, 2, 0, 1.2, 0, 3, 0, 1.2, 0, 2, 0, 1.2, 0, 5, 0, 1.2, 0, 1.2]   # mean 0.96
SLOT_SYMBOLS = ["cherry", "lemon", "bell", "star", "seven", "diamond"]
SLOT_THREE = {"cherry": 8, "lemon": 12, "bell": 18, "star": 25, "seven": 40, "diamond": 74}
SLOT_PAIR = 1   # first two reels match, third differs: stake back


# ---- randomness -------------------------------------------------------------
def floats(server_seed: str, client_seed: str, nonce: int) -> list[float]:
    return rng_mod.floats_from(rng_mod.digest(server_seed, "floats", client_seed, nonce))


def roll(server_seed: str, client_seed: str, nonce: int) -> float:
    """Dice roll 0.00..99.99 (kept for the original dice API and tests)."""
    return (int(rng_mod.digest(server_seed, "roll", client_seed, nonce)[:8], 16) % 10000) / 100


# ---- game maths: each returns (payout, outcome) ---------------------------------
def payout_for(stake: int, target: int) -> int:
    return (stake * int(DICE_RTP * 10000)) // (target * 100)


# RTP of the shooting games is adjustable by staff, stored as whole basis points (96.00% = 9600) so no
# floating-point rounding can creep into the hit chance. Limits: 75.00% .. 96.00%.
RTP_MIN_BP, RTP_MAX_BP, RTP_DEFAULT_BP = 7500, 9600, 9600


def rtp_max_bp(game_id: str) -> int:
    """96%, or the designed return where that is higher: a changed game can always be set back to its design."""
    return max(RTP_MAX_BP, returns.DESIGNED_BP.get(game_id, 0))



RTP = DICE_RTP  # backwards-compatible name

# Every option each game reads. Anything else is refused: options are stored with the round and copied into the event log, so an
# unchecked field let one free account fill the disk (audit FM3-012). Games not listed take no options.
GAME_OPTIONS = {
    "dice-over-under": {"target"}, "coin-flip": {"pick"}, "rocket-crash": {"cashout"}, "roulette": {"bets"}, "peg-drop": {"risk"},
    "baccarat": {"bet"}, "gem-mines": {"mines"}, "pharaoh-mines": {"mines"}, "multihand-blackjack": {"hands"},
    "pairs-blackjack": {"hands", "side"}, **{gid: {"target"} for gid in SHOOTERS},
}
MAX_OPTION_CHARS = 32
MAX_ROULETTE_BETS = 60


def _plain(v) -> bool:
    """A short scalar: options are never lists or objects (except the roulette bets and the action options below)."""
    return isinstance(v, (int, float, str)) and not (isinstance(v, int) and abs(v) > 10**12) and len(str(v)) <= MAX_OPTION_CHARS


def clean_options(game_id: str, params: dict) -> dict:
    """Return exactly the options this game uses, or refuse the round."""
    unknown = set(params) - GAME_OPTIONS.get(game_id, set())
    if unknown:
        raise ComplianceError("invalid_params", f"this game has no option {str(sorted(map(str, unknown))[0])[:40]!r}")
    if game_id == "roulette":
        bets = params.get("bets")
        if not isinstance(bets, list) or not 0 < len(bets) <= MAX_ROULETTE_BETS:
            raise ComplianceError("invalid_params", f"place 1 to {MAX_ROULETTE_BETS} bets")
        out = []
        for b in bets:
            if not isinstance(b, dict) or set(b) - {"type", "amount", "value"} or not all(v is None or _plain(v) for v in b.values()):
                raise ComplianceError("invalid_params", "a bet has a type, an amount and a value")
            out.append(dict(b))
        return {"bets": out}
    if not all(_plain(v) for v in params.values()):
        raise ComplianceError("invalid_params", "those game options are not valid")
    return dict(params)


def clean_action(action: str, params) -> dict:
    """Options of a move inside an open round: a mines cell or five video-poker holds."""
    params = params or {}
    if not isinstance(params, dict) or set(params) - {"cell", "holds"} or len(str(action)) > MAX_OPTION_CHARS:
        raise ComplianceError("invalid_params", "that action is not valid")
    if "cell" in params and not _plain(params["cell"]):
        raise ComplianceError("invalid_params", "that action is not valid")
    holds = params.get("holds")
    if holds is not None and not (isinstance(holds, list) and len(holds) <= 5 and all(isinstance(h, (bool, int)) for h in holds)):
        raise ComplianceError("invalid_params", "that action is not valid")
    return params


def play_dice(stake, params, seeds):
    target = int(params.get("target", 50))
    if not 2 <= target <= 96:          # at 97 and above a "win" would pay no more than the stake (audit FM3-088)
        raise ComplianceError("invalid_target")
    r = roll(*seeds)
    win = r < target
    return (payout_for(stake, target) if win else 0), {"roll": r, "target": target, "win": win}


def play_coin(stake, params, seeds):
    pick = params.get("pick", "heads")
    if pick not in ("heads", "tails"):
        raise ComplianceError("invalid_pick")
    side = "heads" if floats(*seeds)[0] < 0.5 else "tails"
    win = side == pick
    return (stake * 194 // 100 if win else 0), {"side": side, "pick": pick, "win": win}


def play_wheel(stake, params, seeds):
    idx = int(floats(*seeds)[0] * len(WHEEL))
    mult = WHEEL[idx]
    return scale(stake, mult), {"segment": idx, "multiplier": mult, "segments": WHEEL, "win": mult > 0}


def play_slots(stake, params, seeds):
    f = floats(*seeds)
    reels = [SLOT_SYMBOLS[int(f[i] * 6)] for i in range(3)]
    if reels[0] == reels[1] == reels[2]:
        mult = SLOT_THREE[reels[0]]
    elif reels[0] == reels[1]:
        mult = SLOT_PAIR
    else:
        mult = 0
    return stake * mult, {"reels": reels, "multiplier": mult, "win": mult > 0}


SCRATCH_SYMBOLS = ["gem", "crown", "bell", "clover", "star", "cherry", "grape", "orange", "lemon", "moon"]
SCRATCH_WEIGHTS = [1, 2, 3, 5, 8, 12, 14, 15, 20, 20]
SCRATCH_PAYS = [150, 50, 20, 10, 5, 2.5, 1.5, 0.8, 0.5, 0.35]     # x stake for 3 or more of a kind; ~95.8% over 2,000,000 rounds


def play_scratch(stake, params, seeds, factor=1.0):
    """Gilded Scratch: nine cells, three or more of the same symbol win that symbol's prize (best one counts)."""
    rng = stream(*seeds)
    total, cum = sum(SCRATCH_WEIGHTS), []
    acc = 0
    for w in SCRATCH_WEIGHTS:
        acc += w
        cum.append(acc)
    cells = []
    for _ in range(9):
        x = next(rng) * total
        cells.append(next(i for i, c in enumerate(cum) if x < c))
    best, win_sym = 0.0, None
    for i in range(len(SCRATCH_SYMBOLS)):
        if cells.count(i) >= 3 and SCRATCH_PAYS[i] > best:
            best, win_sym = SCRATCH_PAYS[i], i
    best = round(best * factor, 6)            # what is shown is what is paid (audit FM3-008)
    return scale(stake, best), {"cells": [SCRATCH_SYMBOLS[c] for c in cells], "win_symbol": SCRATCH_SYMBOLS[win_sym] if win_sym is not None else None,
                                "multiplier": best, "win": best > 0}


def play_crash(stake, params, seeds):
    try:
        cashout = round(float(params.get("cashout", 2.0)), 2)
    except (TypeError, ValueError):
        raise ComplianceError("invalid_cashout")
    if not 1.01 <= cashout <= 100:
        raise ComplianceError("invalid_cashout")
    u = floats(*seeds)[0]
    crash = max(1.0, int(DICE_RTP / (1 - u) * 100) / 100)   # P(crash >= x) = 0.97 / x
    win = crash >= cashout
    return (scale(stake, cashout) if win else 0), {"crash_point": crash, "cashout": cashout, "win": win}


GAMES = {
    "dice-over-under": ("Dice", play_dice),
    "coin-flip": ("Coin flip", play_coin),
    "lucky-wheel": ("Lucky wheel", play_wheel),
    "fruit-slots": ("Fruit slots", play_slots),
    "rocket-crash": ("Rocket crash", play_crash),
    "gilded-scratch": ("Gilded Scratch", play_scratch),
    **{gid: (g.name, (lambda g: lambda stake, params, seeds, ctx=None, factor=1.0: g.play(stake, params, seeds, ctx, factor) if isinstance(g, ClassicBlitz) else g.play(stake, params, seeds, ctx))(g))
       for gid, g in SLOT_GAMES.items()},
    "roulette": ("European Roulette", play_roulette),
    "peg-drop": ("Peg Drop", play_peg_drop),
    "baccarat": ("Baccarat", play_baccarat),
    "reef-blaster": ("Reef Blaster", play_fish),
    "sky-ace": ("Sky Ace Squadron", _shooter(PLANES)),
    "koi-catch": ("Lucky Koi Catch", _shooter(KOI)),
    **{gid: (g.name, None) for gid, g in MULTI_GAMES.items()},
}
# Games whose return the operator can set in the back office: the shooters, every blitz-engine slot and the scratch card.
# The setting is the real return: every pay is scaled by setting / designed return of that game (casino/returns.py). Without a setting a
# game runs, and is recorded, at its designed return (audit FM3-078).
ADJUSTABLE_SLOTS = tuple(gid for gid, g in SLOT_GAMES.items() if isinstance(g, ClassicBlitz))
ADJUSTABLE = tuple(SHOOTERS) + ADJUSTABLE_SLOTS + ("gilded-scratch",)
BULK_SLOTS = "@slots"                      # one change for every adjustable slot and the scratch card
GAME_ID = "dice-over-under"


MAX_WIN_STAKES = 200          # default per-round win cap, as a multiple of the jurisdiction's maximum stake
MIN_STAKE_DEFAULT = 100       # minor units (1.00): smallest stake at which every game's integer payout rounding is negligible


def finish_round(game_id: str, state: dict) -> tuple[int, dict] | None:
    """End an abandoned round with the choice that keeps what the player already has. None: nothing was played yet."""
    g, n = MULTI_GAMES[game_id], 0
    state.pop("_public", None)
    while True:
        if game_id == "video-poker":
            move, params = "draw", {"holds": [True] * 5}
        elif game_id in ("gem-mines", "pharaoh-mines", "mob-hilo"):
            if not (state["i"] if game_id == "mob-hilo" else state["revealed"]):
                return None
            move, params = "cashout", {}
        else:
            move, params = "stand", {}
        state, public, done, payout, _ = g.act(state, move, params)
        n += 1
        if done:
            return payout, public
        if n > 20:
            raise RuntimeError(f"{game_id}: the round does not end")


class GameService:
    def __init__(self, bus: EventBus, clock: Clock, wallet: Wallet, players: PlayerService, jurisdictions: dict,
                 server_seed: str | None = None, seed_key: bytes | None = None):
        self.bus, self.clock, self.wallet, self.players, self.jur = bus, clock, wallet, players, jurisdictions
        self._seed_key = seed_key               # secret outside the database: with it, server seeds are derived, not stored
        wallet.conn.executescript(SCHEMA)
        self._migrate()
        self.coins = CoinBook(wallet)
        self._book_old_pools()
        self._fixed_seed = server_seed          # tests pass a seed; production keeps it in the database
        self._load_seed()
        self._upgrade_seed_grammar()
        self._rtp: dict[str, int] = {r["game_id"]: r["rtp_bp"] for r in
                                     wallet.conn.execute("SELECT game_id, rtp_bp FROM game_settings").fetchall()}

    # ---- schema upgrades for databases from earlier builds -----------------------------
    def _migrate(self) -> None:
        cols = {r[1] for r in self.wallet.conn.execute("PRAGMA table_info(game_rounds)").fetchall()}
        for name, ddl in (("seed_hash", "TEXT"), ("nonce", "INTEGER"), ("client_seed", "TEXT"), ("rtp_bp", "INTEGER"),
                          ("coin", "TEXT DEFAULT 'cash'")):
            if name not in cols:
                self.wallet.conn.execute(f"ALTER TABLE game_rounds ADD COLUMN {name} {ddl}")
        scols = {r[1] for r in self.wallet.conn.execute("PRAGMA table_info(server_seeds)").fetchall()}
        if "grammar" not in scols:      # seeds created before the injective RNG message format (casino/rng.py) are grammar 1
            self.wallet.conn.execute("ALTER TABLE server_seeds ADD COLUMN grammar INTEGER NOT NULL DEFAULT 1")
        if not self.wallet.conn.execute("SELECT 1 FROM sqlite_master WHERE name='rtp_epoch'").fetchone():
            # Up to this round the recorded rtp_bp was the setting relative to a nominal 96%, afterwards it is the real return (FM3-078).
            # A saved setting keeps paying what it paid, now under its true name.
            with self.wallet.atomic():
                self.wallet.conn.execute("CREATE TABLE rtp_epoch (last_nominal INTEGER NOT NULL)")
                self.wallet.conn.execute("INSERT INTO rtp_epoch SELECT COALESCE(MAX(rowid),0) FROM game_rounds")
                for gid, designed in returns.DESIGNED_BP.items():
                    self.wallet.conn.execute("UPDATE game_settings SET rtp_bp=MAX(?, CAST(ROUND(rtp_bp*?/9600.0) AS INTEGER)) WHERE game_id=?",
                                             (RTP_MIN_BP, designed, gid))            # never below the allowed minimum (audit EV4-021)
        ocols = {r[1] for r in self.wallet.conn.execute("PRAGMA table_info(open_rounds)").fetchall()}
        if "coin" not in ocols:
            self.wallet.conn.execute("ALTER TABLE open_rounds ADD COLUMN coin TEXT DEFAULT 'cash'")
        if "seed_id" not in ocols:      # until now a seed could not change while a round was open, so it is the active one
            with self.wallet.atomic():        # both or neither: a round without its seed number would have its seed published (audit TS4-019)
                self.wallet.conn.execute("ALTER TABLE open_rounds ADD COLUMN seed_id INTEGER")
                self.wallet.conn.execute("UPDATE open_rounds SET seed_id=(SELECT MAX(seed_id) FROM server_seeds WHERE revealed_at IS NULL)")

    def _book_old_pools(self) -> None:
        """Jackpot pools from before they were part of the ledger are taken over once (audit FM3-036)."""
        for r in self.wallet.conn.execute("SELECT game_id, pool FROM jackpots").fetchall():
            if r["pool"] > 0 and not self.wallet.conn.execute("SELECT 1 FROM transactions WHERE txn_type LIKE 'jackpot%' AND ref_id=? LIMIT 1", (r["game_id"],)).fetchone():
                cur = r["game_id"].split("@")[1] if "@" in r["game_id"] else "USD"
                book_jackpot(self.wallet, "opening", r["game_id"], cur, r["pool"], f"open:{r['game_id']}")

    # ---- provably fair seed ---------------------------------------------------------------
    def _load_seed(self) -> None:
        if self._fixed_seed:
            self.seed_id, self.server_seed = 0, self._fixed_seed
        else:
            row = self.wallet.conn.execute(
                "SELECT * FROM server_seeds WHERE revealed_at IS NULL ORDER BY seed_id DESC LIMIT 1").fetchone()
            if not row:
                self._create_seed()
                row = self.wallet.conn.execute("SELECT * FROM server_seeds ORDER BY seed_id DESC LIMIT 1").fetchone()
            self.seed_id, self.server_seed = row["seed_id"], self._derive_seed(row["seed"])
            if not hmac.compare_digest(hashlib.sha256(self.server_seed.encode()).hexdigest(), row["seed_hash"]):
                # a wrong ledger key derives another seed than the one whose hash players were shown (audit FM3-047)
                raise LedgerError("the active server seed does not match its published hash: wrong ledger key, or a changed database")
        self.server_seed_hash = hashlib.sha256(self.server_seed.encode()).hexdigest()

    def _create_seed(self) -> None:
        if self._seed_key:      # store only a salt; the seed itself = HMAC(secret key, salt) and never touches the disk
            stored = "enc1:" + secrets.token_hex(16)
            seed = self._derive_seed(stored)
        else:
            stored = seed = secrets.token_hex(32)
        self.wallet.conn.execute("INSERT INTO server_seeds (seed, seed_hash, created_at, grammar) VALUES (?,?,?,2)",
                                 (stored, hashlib.sha256(seed.encode()).hexdigest(), self.clock.now().isoformat()))

    def start_session(self, new_seed: bool, restored: bool) -> int:
        """Called once when the server starts. A database copy taken earlier holds the old seed and old round numbers, so playing on
        from it would repeat outcomes players have already seen (audit FM3-003). Nothing inside a copied folder can prove that it is
        a copy, so EVERY start begins a new seed. Rounds still open keep their own: their cards or mines are already dealt, and
        that seed stays secret until they end. After a restore those rounds were played on once already, so they are cancelled and
        the stake returned. Returns the number cancelled."""
        n = 0
        with self.wallet.atomic():
            if restored:
                for row in self.wallet.conn.execute("SELECT * FROM open_rounds").fetchall():
                    self._uncount_play(row)
                    self._settle(self.players.get(row["player_id"]), row["game_id"], row["round_id"], row["stake"], row["stake"],
                                 json.loads(row["params"]), {"cancelled": True, "note": "database restored; stake returned"},
                                 row["client_seed"], row["nonce"], row["coin"] or "cash")
                    n += 1
            if (new_seed or restored) and not self._fixed_seed:
                self._create_seed()
                self._load_seed()
                self._reveal_retired()
        return n

    def _reveal_retired(self) -> None:
        """Publish replaced seeds once no open round depends on them."""
        self.wallet.conn.execute(
            "UPDATE server_seeds SET revealed_at=? WHERE revealed_at IS NULL AND seed_id<>? AND seed_id NOT IN "
            "(SELECT seed_id FROM open_rounds WHERE seed_id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM open_rounds WHERE seed_id IS NULL)", (self.clock.now().isoformat(), self.seed_id))

    def _upgrade_seed_grammar(self) -> None:
        """A seed that was active under the old, ambiguous RNG message format (audit FM2-001) is retired: reveal it (so every
        round made under it stays verifiable with the OLD format) and start a fresh one. If a multi-step round is still open the
        rotation is postponed and retried at the next start-up or by an admin."""
        if self._fixed_seed:
            return
        row = self.wallet.conn.execute("SELECT grammar FROM server_seeds WHERE seed_id=?", (self.seed_id,)).fetchone()
        if row and row["grammar"] < 2:
            try:
                self.rotate_seed()
            except ComplianceError:
                print("WARNING: the active server seed predates the fixed RNG format but a round is open; rotate it once no round is open.", flush=True)

    def _derive_seed(self, stored: str) -> str:
        """Seeds created before this change are stored in the clear and used as-is; new ones are 'enc1:<salt>' (audit FM-023)."""
        if not stored.startswith("enc1:"):
            return stored
        if not self._seed_key:
            raise ComplianceError("invalid_params", "the ledger key is needed to read the server seed")
        return hmac.new(self._seed_key, ("serverseed|" + stored).encode(), hashlib.sha256).hexdigest()

    OPEN_ROUND_TTL_HOURS = 24

    def expire_open_rounds(self, ttl_hours: float | None = None) -> int:
        """Finish abandoned multi-step rounds, so they cannot block seed rotation or hold funds forever (audit FM-026). The player gets
        what the round is worth (audit FM3-025): mines and hi-lo are cashed out, video poker holds every card, blackjack stands. If
        no move was made in mines or hi-lo, the stake is returned and does not count as play. Recorded with {"expired": true}."""
        ttl = self.OPEN_ROUND_TTL_HOURS if ttl_hours is None else ttl_hours
        cutoff = (self.clock.now() - timedelta(hours=ttl)).isoformat()
        n = 0
        with self.wallet.atomic():
            for row in self.wallet.conn.execute("SELECT * FROM open_rounds WHERE created_at <= ?", (cutoff,)).fetchall():
                p, coin = self.players.get(row["player_id"]), row["coin"] or "cash"
                end = finish_round(row["game_id"], json.loads(row["state"]))
                if end:
                    payout, outcome = end
                    outcome = {**outcome, "expired": True, "note": "not finished in time; ended at its current value"}
                else:
                    payout, outcome = row["stake"], {"expired": True, "refunded": True, "note": "no move was made in time; stake returned"}
                    self._uncount_play(row)
                self._settle(p, row["game_id"], row["round_id"], row["stake"], payout, json.loads(row["params"]), outcome,
                             row["client_seed"], row["nonce"], coin)
                n += 1
        return n

    def _uncount_play(self, row) -> None:
        """A stake that is simply returned was not play: it does not count toward the play-through."""
        if row["coin"] == "SC":
            self.wallet.conn.execute("UPDATE coin_state SET sc_wagered = MAX(0, sc_wagered - ?) WHERE player_id=?", (row["stake"], row["player_id"]))

    def rotate_seed(self) -> dict:
        """Reveal the current server seed (players can now recompute every round made with it) and start a new one.
        Refused while a multi-step round is open, because revealing the seed would reveal its hidden cards."""
        if self._fixed_seed:
            raise ComplianceError("invalid_params", "fixed test seed cannot be rotated")
        self.expire_open_rounds()
        with self.wallet.atomic():
            if self.wallet.conn.execute("SELECT 1 FROM open_rounds LIMIT 1").fetchone():
                raise ComplianceError("round_in_progress", "wait until no round is open, then rotate")
            old = self.seed_id, self.server_seed, self.server_seed_hash
            self.wallet.conn.execute("UPDATE server_seeds SET revealed_at=? WHERE seed_id=?",
                                     (self.clock.now().isoformat(), old[0]))
            self._load_seed()
        return {"revealed_seed_id": old[0], "revealed_seed": old[1], "seed_hash": old[2],
                "new_seed_hash": self.server_seed_hash}

    def fairness(self) -> dict:
        rows = self.wallet.conn.execute(
            "SELECT seed_id, seed_hash, created_at, revealed_at, CASE WHEN revealed_at IS NULL THEN NULL ELSE seed END seed "
            "FROM server_seeds ORDER BY seed_id DESC LIMIT 200").fetchall()
        seeds = [{**dict(r), "seed": self._derive_seed(r["seed"]) if r["seed"] else None} for r in rows]
        return {"active_seed_hash": self.server_seed_hash, "seeds": seeds,
                "method": "HMAC_SHA256(server_seed, 'v2|<purpose>|<len>:<entropy>|<nonce>[|<block>]'); entropy = '<len(player_id)>:<player_id>|<client_seed>'; purpose is floats, roll, stream or boost; nonce counts the player's rounds on this seed (reference implementation: casino/rng.py)"}

    @staticmethod
    def _entropy_seed(player_id: str, client_seed: str) -> str:
        """Per-player RNG input: 'player_id|client_seed'. Published in fairness() so rounds stay verifiable."""
        return f"{len(player_id)}:{player_id}|{client_seed}"

    def _next_nonce(self, player_id: str) -> int:
        row = self.wallet.conn.execute("SELECT nonce FROM player_nonce WHERE player_id=? AND seed_id=?",
                                       (player_id, self.seed_id)).fetchone()
        return row["nonce"] if row else 0

    def _bump_nonce(self, player_id: str, nonce: int) -> None:
        self.wallet.conn.execute(
            "INSERT INTO player_nonce VALUES (?,?,?) ON CONFLICT(player_id, seed_id) DO UPDATE SET nonce=excluded.nonce",
            (player_id, self.seed_id, nonce + 1))

    # ---- adjustable RTP (shooting games) ---------------------------------------------------
    def rtp_bp(self, game_id: str) -> int | None:
        if game_id not in ADJUSTABLE:
            return None
        return self._rtp.get(game_id, returns.DESIGNED_BP.get(game_id, RTP_DEFAULT_BP))

    def scale_factor(self, game_id: str) -> float:
        """What every pay of a slot or the scratch card is multiplied by, so that it returns what the setting says."""
        designed = returns.DESIGNED_BP[game_id]
        bp = self.rtp_bp(game_id)
        return 1.0 if bp == designed else bp / designed

    def rtp_table(self) -> list[dict]:
        return [{"game_id": g, "name": GAMES[g][0], "rtp_bp": self.rtp_bp(g), "rtp_percent": self.rtp_bp(g) / 100,
                 "designed_percent": returns.DESIGNED_BP.get(g, RTP_DEFAULT_BP) / 100,
                 "min_bp": RTP_MIN_BP, "max_bp": rtp_max_bp(g),
                 "kind": "shooter" if g in SHOOTERS else "scale"} for g in ADJUSTABLE]

    def set_rtp(self, game_id: str, rtp_bp: int, staff: str, approved_by: str | None = None) -> dict:
        if game_id == BULK_SLOTS:
            if isinstance(rtp_bp, bool) or not isinstance(rtp_bp, int) or not RTP_MIN_BP <= rtp_bp <= RTP_MAX_BP:
                raise ComplianceError("invalid_rtp", f"RTP must be between {RTP_MIN_BP / 100:.2f}% and {RTP_MAX_BP / 100:.2f}%")
            done = [self.set_rtp(g, rtp_bp, staff, approved_by) for g in ADJUSTABLE_SLOTS + ("gilded-scratch",)]
            return {"game_id": BULK_SLOTS, "rtp_bp": rtp_bp, "games": len(done), "old_bp": None}
        if game_id not in ADJUSTABLE:
            raise ComplianceError("invalid_params", "the return cannot be set for this game")
        if isinstance(rtp_bp, bool) or not isinstance(rtp_bp, int) or not RTP_MIN_BP <= rtp_bp <= rtp_max_bp(game_id):
            raise ComplianceError("invalid_rtp", f"RTP must be between {RTP_MIN_BP / 100:.2f}% and {rtp_max_bp(game_id) / 100:.2f}%")
        old = self.rtp_bp(game_id)
        now = self.clock.now().isoformat()
        with self.wallet.atomic():
            self.wallet.conn.execute(
                "INSERT INTO game_settings VALUES (?,?,?,?) ON CONFLICT(game_id) DO UPDATE SET "
                "rtp_bp=excluded.rtp_bp, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
                (game_id, rtp_bp, now, staff))
            self.wallet.conn.execute(
                "INSERT INTO game_settings_history (game_id, old_bp, new_bp, changed_at, changed_by, approved_by) VALUES (?,?,?,?,?,?)",
                (game_id, old, rtp_bp, now, staff, approved_by))
            self.wallet.emit("game.rtp_changed", {"game_id": game_id, "old_bp": old, "new_bp": rtp_bp, "by": staff})
        self._rtp[game_id] = rtp_bp          # applies from the next round; a round already settled is never touched
        return {"game_id": game_id, "old_bp": old, "rtp_bp": rtp_bp}

    def rtp_history(self, limit: int = 50) -> list[dict]:
        return [dict(r) for r in self.wallet.conn.execute(
            "SELECT * FROM game_settings_history ORDER BY id DESC LIMIT ?", (limit,)).fetchall()]

    def play(self, player_id: str, stake: int, target: int, country: str, client_seed: str = "demo",
             round_id: str | None = None) -> dict:
        """Dice shortcut used by the original API and the simulator."""
        return self.play_game(player_id, "dice-over-under", stake, {"target": target}, country, client_seed, round_id)

    def _coin_for(self, p: dict, coin: str | None) -> str:
        """Which balance a round is played on. Sweepstakes players use GC or SC; licensed-cash players use cash."""
        sweeps = self.jur[p["jurisdiction"]].get("model") == "sweepstakes"
        if coin is None:
            coin = "GC" if sweeps else "cash"
        if sweeps and coin not in COINS:
            raise ComplianceError("invalid_params", "choose Gold Coins (GC) or Sweeps Coins (SC)")
        if not sweeps and coin != "cash":
            raise ComplianceError("invalid_params", "this account does not use coins")
        return coin

    @staticmethod
    def _fingerprint(game_id, stake, coin, params, client_seed) -> str:
        return hashlib.sha256(json.dumps([game_id, stake, coin, params, client_seed], sort_keys=True).encode()).hexdigest()

    def _jk(self, coin: str) -> str:
        return "" if coin == "cash" else "@" + coin

    def play_game(self, player_id: str, game_id: str, stake: int, params: dict, country: str,
                  client_seed: str = "demo", round_id: str | None = None, coin: str | None = None) -> dict:
        if game_id not in GAMES:
            raise ComplianceError("unknown_game")
        if not isinstance(params, dict):
            raise ComplianceError("invalid_params")
        if game_id in SLOT_GAMES:
            validate_slot_params(params)
        else:
            params = clean_options(game_id, params)
        if round_id:                    # a retry with the same idempotency key returns the original round (audit FM2-022)
            prior = self._stored_round(round_id, player_id, game_id, stake, self._fingerprint(
                game_id, stake, self._coin_for(self.players.get(player_id), coin), params, str(client_seed)))
            if prior:
                return prior
        client_seed = str(client_seed)
        if not rng_mod.CLIENT_SEED_RE.fullmatch(client_seed):
            raise ComplianceError("invalid_params", "client seed: up to 64 letters, digits, '_' or '-'")
        with self.wallet.atomic():          # bet + win + round record + event: all or nothing
            p = self.players.get(player_id)
            self.players.assert_can_play(p, country)
            coin = self._coin_for(p, coin)
            cfg = self.jur[p["jurisdiction"]]
            if game_id not in cfg["allowed_games"]:
                raise ComplianceError("game_not_licensed")
            if stake <= 0 or stake > cfg["max_stake"] or stake < cfg.get("min_stake", MIN_STAKE_DEFAULT):
                # below the minimum, integer rounding of payouts pushes the effective RTP far under the stated one (audit FM-025)
                raise ComplianceError("stake_out_of_range", f"stake must be between {cfg.get('min_stake', MIN_STAKE_DEFAULT) / 100:.2f} and {cfg['max_stake'] / 100:.2f}")

            self.players.assert_loss_limit(p, coin, stake)
            keyed, round_id = bool(round_id), round_id or str(uuid.uuid4())
            if keyed or game_id in MULTI_GAMES:
                self.wallet.conn.execute("INSERT INTO round_requests (round_id, fingerprint) VALUES (?,?)",
                                         (round_id, self._fingerprint(game_id, stake, coin, params, client_seed)))
            nonce = self._next_nonce(player_id)
            # The RNG input is bound to the player: two accounts using the same client_seed (e.g. the default
            # "demo") never share a stream, so one account cannot scout outcomes for another (audit FM-001).
            entropy = self._entropy_seed(player_id, client_seed)
            if game_id in MULTI_GAMES:
                return self._start_multi(p, game_id, stake, params, client_seed, round_id, nonce, coin, entropy)
            # Validate the player's choices before any money moves.
            seeds = (self.server_seed, entropy, nonce)
            ctx, rtp_bp = None, None
            try:
                if game_id in SLOT_GAMES:
                    validate_slot_params(params)
                    ctx = _JackpotCtx(self.wallet, self._jk(coin), p["currency"] if coin == "cash" else coin, round_id, p["jurisdiction"])
                    if game_id in ADJUSTABLE_SLOTS:
                        rtp_bp = self.rtp_bp(game_id)
                        payout, outcome = GAMES[game_id][1](stake, params, seeds, ctx, self.scale_factor(game_id))
                        outcome["rtp_bp"] = rtp_bp
                    else:
                        payout, outcome = GAMES[game_id][1](stake, params, seeds, ctx)
                elif game_id == "gilded-scratch":
                    rtp_bp = self.rtp_bp(game_id)
                    payout, outcome = play_scratch(stake, params, seeds, self.scale_factor(game_id))
                    outcome["rtp_bp"] = rtp_bp
                elif game_id in SHOOTERS:
                    rtp_bp = self.rtp_bp(game_id)
                    payout, outcome = play_fish(stake, params, seeds, SHOOTERS[game_id], rtp=rtp_bp / 10000)
                    outcome["rtp_bp"] = rtp_bp
                else:
                    payout, outcome = GAMES[game_id][1](stake, params, seeds)
            except (ValueError, TypeError, KeyError, AttributeError, IndexError, OverflowError):
                raise ComplianceError("invalid_params", "those game options are not valid")

            won = payout
            payout = self._cap_payout(cfg, payout, outcome)
            if ctx and payout < won:
                ctx.keep_unpaid(won - payout)
            cur = p["currency"] if coin == "cash" else coin
            self._take(p, coin, round_id, stake, "bet")
            self._bump_nonce(player_id, nonce)
            self._pay(p, coin, round_id, payout)
            now = self.clock.now().isoformat()
            if ctx:
                ctx.commit(now)          # jackpot pools move only once the bet is accepted
            self._record_round(round_id, player_id, game_id, stake, payout, params, outcome, now,
                               self.server_seed_hash, nonce, client_seed, rtp_bp, coin)
            if coin != "cash":
                self.coins.count_round(player_id)
            rnd = {
                "round_id": round_id, "player_id": player_id, "jurisdiction": p["jurisdiction"], "game_id": game_id,
                "currency": cur, "stake": stake, "payout": payout,
                "target": outcome.get("target"), "roll": outcome.get("roll"),
                "outcome": json.dumps(outcome), "client_seed": client_seed, "nonce": nonce,
                "server_seed_hash": self.server_seed_hash, "status": "settled", "coin": coin,
            }
            self.wallet.emit("game.round", rnd)
            rnd["outcome"] = outcome
            rnd["balance"] = self.coins.balance(player_id, coin)
            return rnd

    def _record_round(self, round_id, player_id, game_id, stake, payout, params, outcome, now, seed_hash, nonce,
                      client_seed, rtp_bp, coin="cash"):
        self.wallet.conn.execute(
            "INSERT INTO game_rounds (round_id, player_id, game_id, stake, payout, params, outcome, created_at, "
            "seed_hash, nonce, client_seed, rtp_bp, coin) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (round_id, player_id, game_id, stake, payout, json.dumps(params), json.dumps(outcome), now,
             seed_hash, nonce, client_seed, rtp_bp, coin))

    # ---- one place that moves stakes and winnings, for cash and for both coins ---------------------
    def _take(self, p, coin, round_id, amount, key):
        if coin == "cash":
            cur = p["currency"]
            cash = f"player:{p['player_id']}:cash"
            self.wallet.post(idempotency_key=f"{key}:{round_id}", txn_type="bet", currency=cur, ref_id=round_id,
                             player_id=p["player_id"], jurisdiction=p["jurisdiction"],
                             legs=[(cash, -amount), (f"house:game_revenue:{cur}", amount)], no_overdraft=(cash,))
        else:
            self.coins.debit(p, coin, round_id, amount, f"{key}:{round_id}", p["jurisdiction"])

    def _pay(self, p, coin, round_id, payout):
        if not payout:
            return
        if coin == "cash":
            cur = p["currency"]
            self.wallet.post(idempotency_key=f"win:{round_id}", txn_type="win", currency=cur, ref_id=round_id,
                             player_id=p["player_id"], jurisdiction=p["jurisdiction"],
                             legs=[(f"house:game_revenue:{cur}", -payout), (f"player:{p['player_id']}:cash", payout)])
        else:
            self.coins.credit(p, coin, round_id, payout, f"win:{round_id}", p["jurisdiction"])

    # ---- multi-step games (blackjack, video poker, mines) --------------------------------
    def _bet(self, p, round_id, amount, key, coin="cash"):
        self._take(p, coin, round_id, amount, key)

    def _settled_view(self, p: dict, row) -> dict:
        """The stored answer for a round that is over."""
        coin = row["coin"] or "cash"
        return {"round_id": row["round_id"], "player_id": p["player_id"], "jurisdiction": p["jurisdiction"], "game_id": row["game_id"],
                "currency": p["currency"] if coin == "cash" else coin, "stake": row["stake"], "payout": row["payout"],
                "outcome": json.loads(row["outcome"]), "client_seed": row["client_seed"], "nonce": row["nonce"],
                "server_seed_hash": row["seed_hash"], "status": "settled", "coin": coin, "replayed": True,
                "balance": self.coins.balance(p["player_id"], coin)}

    def _request(self, round_id: str):
        return self.wallet.conn.execute("SELECT * FROM round_requests WHERE round_id=?", (round_id,)).fetchone()

    def _stored_round(self, round_id: str, player_id: str, game_id: str, stake: int, fingerprint: str) -> dict | None:
        c, req = self.wallet.conn, self._request(round_id)
        for table in ("game_rounds", "open_rounds"):
            row = c.execute(f"SELECT * FROM {table} WHERE round_id=?", (round_id,)).fetchone()
            if not row:
                continue
            # the whole request must be the same: also the coin and the options (FM3-020). The stake alone is compared for rounds from
            # earlier versions; a doubled round stores the doubled stake, so for newer ones the original request counts.
            if row["player_id"] != player_id or (req["fingerprint"] != fingerprint if req and req["fingerprint"] else row["game_id"] != game_id or row["stake"] != stake):
                raise IdempotencyConflict("that idempotency key was already used for a different round")
            p = self.players.get(player_id)
            if table == "game_rounds":
                return self._settled_view(p, row)
            return {**self._open_view(p, row, json.loads(row["state"]).get("_public"), coin=row["coin"] or "cash"), "replayed": True}
        return None

    def _offer(self, p: dict, public: dict, stake: int) -> dict:
        """Do not offer "double" when it would take the round above the maximum stake (audit FM3-063)."""
        if "double" not in (public.get("actions") or ()):
            return public
        extra = public["hands"][public["active"]]["stake"] if public.get("hands") else public["stake"]
        why = "max_stake" if stake + extra > self.jur[p["jurisdiction"]]["max_stake"] else None if self._may_stake(p) else "account"
        return {**public, "actions": [a for a in public["actions"] if a != "double"], "double_blocked": why} if why else public

    def _may_stake(self, p: dict) -> bool:
        """Finishing a round is always allowed; putting more money into it is not, once the player is excluded or suspended (audit TS4-009)."""
        return not p.get("suspended_reason") and not self.players.is_excluded(p)

    def max_win(self, p: dict) -> int:
        cfg = self.jur[p["jurisdiction"]]
        return cfg.get("max_win", cfg["max_stake"] * MAX_WIN_STAKES)

    def _cap_payout(self, cfg: dict, payout: int, outcome: dict) -> int:
        """Per-round maximum win (jurisdiction `max_win`, default 200x the maximum stake). Rare games could otherwise promise
        payouts of billions of units and drive the house account arbitrarily negative (audit FM-022)."""
        cap = cfg.get("max_win", cfg["max_stake"] * MAX_WIN_STAKES)
        if payout > cap:
            outcome["capped"] = True
            outcome["uncapped_payout"] = payout
            return cap
        return payout

    def _settle(self, p, game_id, round_id, stake, payout, params, outcome, client_seed, nonce, coin="cash"):
        payout = self._cap_payout(self.jur[p["jurisdiction"]], payout, outcome)
        cur = p["currency"] if coin == "cash" else coin
        self._pay(p, coin, round_id, payout)
        now = self.clock.now().isoformat()
        seed_id, seed_hash = self._seed_of(round_id)
        self._record_round(round_id, p["player_id"], game_id, stake, payout, params, outcome, now, seed_hash, nonce,
                           client_seed, None, coin)
        if coin != "cash":
            self.coins.count_round(p["player_id"])
        self.wallet.conn.execute("DELETE FROM open_rounds WHERE round_id=?", (round_id,))
        if seed_id != self.seed_id:
            self._reveal_retired()
        rnd = {"round_id": round_id, "player_id": p["player_id"], "jurisdiction": p["jurisdiction"], "game_id": game_id,
               "currency": cur, "stake": stake, "payout": payout, "target": None, "roll": None,
               "outcome": json.dumps(outcome), "client_seed": client_seed, "nonce": nonce,
               "server_seed_hash": seed_hash, "status": "settled", "coin": coin}
        self.wallet.emit("game.round", rnd)
        return {**rnd, "outcome": outcome, "balance": self.coins.balance(p["player_id"], coin)}

    def _seed_of(self, round_id) -> tuple[int, str]:
        """The seed a round was dealt with: its own if it was open across a restart, else the active one."""
        row = self.wallet.conn.execute("SELECT s.seed_id, s.seed_hash FROM open_rounds o JOIN server_seeds s ON s.seed_id=o.seed_id "
                                       "WHERE o.round_id=?", (round_id,)).fetchone()
        return (row["seed_id"], row["seed_hash"]) if row else (self.seed_id, self.server_seed_hash)

    def _open_view(self, p, row, public, status="open", coin="cash"):
        req = self._request(row["round_id"])
        return {"round_id": row["round_id"], "game_id": row["game_id"], "stake": row["stake"], "payout": 0, "seq": req["seq"] if req else 0,
                "status": status, "outcome": public, "coin": coin, "balance": self.coins.balance(p["player_id"], coin)}

    def _start_multi(self, p, game_id, stake, params, client_seed, round_id, nonce, coin="cash", entropy=None):
        self.expire_open_rounds()
        if self.wallet.conn.execute("SELECT 1 FROM open_rounds WHERE player_id=? AND game_id=?",
                                    (p["player_id"], game_id)).fetchone():
            raise ComplianceError("round_in_progress", "finish the round in progress first")
        g = MULTI_GAMES[game_id]
        try:
            state, public, done, payout, _ = g.start(stake, params, (self.server_seed, entropy or self._entropy_seed(p["player_id"], client_seed), nonce))
        except (ValueError, TypeError, KeyError, AttributeError, IndexError, OverflowError):
            raise ComplianceError("invalid_params", "those game options are not valid")
        self._bet(p, round_id, stake, "bet", coin)
        self._bump_nonce(p["player_id"], nonce)
        if done:
            return self._settle(p, game_id, round_id, stake, payout, params, public, client_seed, nonce, coin)
        public = self._offer(p, public, stake)
        state["_public"] = public
        self.wallet.conn.execute(
            "INSERT INTO open_rounds (round_id, player_id, game_id, stake, params, state, client_seed, nonce, created_at, coin, seed_id) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (round_id, p["player_id"], game_id, stake, json.dumps(params), json.dumps(state),
             client_seed, nonce, self.clock.now().isoformat(), coin, self.seed_id))
        return self._open_view(p, {"round_id": round_id, "game_id": game_id, "stake": stake}, public, coin=coin)

    def act(self, player_id: str, round_id: str, action: str, params: dict, country: str, seq: int | None = None) -> dict:
        """One move in an open round. `seq` is the number of moves the caller has seen: if the same move is sent again because its answer
        got lost, the stored answer comes back; any other move for an earlier position is refused (audit FM3-064)."""
        params = clean_action(action, params)
        move = json.dumps([action, params], sort_keys=True)
        with self.wallet.atomic():
            p = self.players.get(player_id)
            self.players.assert_can_play(p, country, finishing_round=True)       # a started round can always be finished (FM2-033)
            row = self.wallet.conn.execute("SELECT * FROM open_rounds WHERE round_id=? AND player_id=?",
                                           (round_id, player_id)).fetchone()
            req = self._request(round_id)
            if seq is not None and req and seq == req["seq"] - 1 and move == req["last_move"]:
                if row:
                    return {**self._open_view(p, row, json.loads(row["state"])["_public"], coin=row["coin"] or "cash"), "replayed": True}
                over = self.wallet.conn.execute("SELECT * FROM game_rounds WHERE round_id=? AND player_id=?", (round_id, player_id)).fetchone()
                if over:
                    return self._settled_view(p, over)
            if not row:
                raise ComplianceError("round_not_open", "that round is already finished")
            if seq is not None and seq != (req["seq"] if req else 0):
                raise ComplianceError("round_moved_on", "this round has moved on; reload it")
            g = MULTI_GAMES[row["game_id"]]
            try:
                state, public, done, payout, extra = g.act(json.loads(row["state"]), action, params or {})
            except (ValueError, TypeError, KeyError, AttributeError, IndexError, OverflowError):
                raise ComplianceError("invalid_params", "that action is not valid")
            stake = row["stake"]
            coin = row["coin"] or "cash"
            self.wallet.conn.execute("INSERT INTO round_requests VALUES (?, '', 1, ?) ON CONFLICT(round_id) DO UPDATE SET seq=seq+1, last_move=excluded.last_move",
                                     (round_id, move))
            if not done and "cashout" in (public.get("actions") or ()) and units(stake * public["multiplier"]) >= self.max_win(p):
                # the round is worth the most it can pay: going on could only lose, so it is paid now (audit TS4-010)
                state, public, done, payout, _ = g.act(state, "cashout", {})
                public = {**public, "max_win_reached": True}
            if extra:
                if not self._may_stake(p):
                    raise ComplianceError("self_excluded" if self.players.is_excluded(p) else "account_suspended", "you can finish this round, but not add to the stake")
                if stake + extra > self.jur[p["jurisdiction"]]["max_stake"]:
                    raise ComplianceError("stake_out_of_range")
                self.players.assert_loss_limit(p, coin, extra)
                self._bet(p, round_id, extra, f"bet{action}{stake}", coin)
                stake += extra
            if done:
                return self._settle(p, row["game_id"], round_id, stake, payout, json.loads(row["params"]), public,
                                    row["client_seed"], row["nonce"], coin)
            public = self._offer(p, public, stake)
            state["_public"] = public
            self.wallet.conn.execute("UPDATE open_rounds SET state=?, stake=? WHERE round_id=?",
                                     (json.dumps(state), stake, round_id))
            return self._open_view(p, {"round_id": round_id, "game_id": row["game_id"], "stake": stake}, public, coin=coin)

    def open_round(self, player_id: str, game_id: str) -> dict | None:
        row = self.wallet.conn.execute("SELECT * FROM open_rounds WHERE player_id=? AND game_id=?", (player_id, game_id)).fetchone()
        if not row:
            return None
        return self._open_view(self.players.get(player_id), row, json.loads(row["state"])["_public"], coin=row["coin"] or "cash")

    def jackpots(self, coin: str = "cash") -> dict:
        out = {}
        sfx = self._jk(coin if coin in COINS else "cash")
        for gid in SLOT_GAMES:
            seed = jackpot_seed(gid)
            if not seed:
                continue
            row = self.wallet.conn.execute("SELECT * FROM jackpots WHERE game_id=?", (gid + sfx,)).fetchone()
            out[gid] = {"pool": row["pool"] if row else seed, "last_won": row["last_won"] if row else None,
                        "last_won_at": row["last_won_at"] if row else None}
        return out

    SESSION_GAP_MIN = 30

    def play_session(self, player_id: str) -> dict:
        """Since when, and with what result per coin, the player has been playing without a break of half an hour (last 12 hours)."""
        now = self.clock.now()
        times = self.wallet.conn.execute("SELECT created_at, COALESCE(coin,'cash') coin, payout-stake net FROM game_rounds WHERE player_id=? AND created_at>=? "
                                         "ORDER BY created_at DESC LIMIT 20000", (player_id, (now - timedelta(hours=12)).isoformat())).fetchall()
        since, net = now, {}
        for r in times:
            at = datetime.fromisoformat(r["created_at"])
            if (since - at).total_seconds() > self.SESSION_GAP_MIN * 60:
                break
            since = at
            net[r["coin"]] = net.get(r["coin"], 0) + r["net"]
        return {"since": since.isoformat() if net else None, "minutes": round((now - since).total_seconds() / 60), "net": net}

    def history(self, player_id: str, limit: int = 20) -> list[dict]:
        rows = self.wallet.conn.execute(
            "SELECT * FROM game_rounds WHERE player_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?",
            (player_id, limit)).fetchall()
        return [{**dict(r), "params": json.loads(r["params"]), "outcome": json.loads(r["outcome"])} for r in rows]


def book_jackpot(wallet: Wallet, kind: str, game_id: str, cur: str, amount: int, key: str, jurisdiction: str | None = None) -> None:
    """Move money between the house's game revenue and the jackpot pool. The pool is owed to the players, so it is a liability account
    of its own and not part of the revenue (audit FM3-036). Positive = into the pool."""
    account, revenue = f"house:jackpot_pool:{cur}", f"house:game_revenue:{cur}"
    wallet.ensure_account(account, "house", "jackpot_pool", cur)
    wallet.ensure_account(revenue, "house", "game_revenue", cur)
    wallet.post(idempotency_key=f"jackpot-{key}", txn_type=f"jackpot_{kind}", currency=cur, ref_id=game_id, jurisdiction=jurisdiction,
                legs=[(revenue, -amount), (account, amount)])


class _JackpotCtx:
    """Buffers progressive jackpot changes for one round; committed after the bet is posted."""

    def __init__(self, wallet, suffix, currency, round_id, jurisdiction):
        self.wallet, self.conn, self.changes, self.sfx = wallet, wallet.conn, {}, suffix
        self.currency, self.round_id, self.jurisdiction = currency, round_id, jurisdiction

    def _pool(self, game_id, seed):
        game_id = game_id + self.sfx
        if game_id in self.changes:
            return self.changes[game_id]["pool"]
        row = self.conn.execute("SELECT pool FROM jackpots WHERE game_id=?", (game_id,)).fetchone()
        return row["pool"] if row else seed

    def jackpot_add(self, game_id: str, amount: int, seed: int) -> int:
        pool = self._pool(game_id, seed) + amount
        c = self.changes.setdefault(game_id + self.sfx, {"won": None, "added": 0, "seed": seed})
        c["pool"], c["added"] = pool, c["added"] + amount
        return pool

    def keep_unpaid(self, unpaid: int) -> None:
        """The win was cut to the maximum per round: that part of the jackpot was not paid, so it stays in the pool (audit FM3-036)."""
        for c in self.changes.values():
            if c["won"]:
                back = min(c["won"], unpaid)
                c["won"] -= back
                c["pool"] = max(c["seed"], c["before"] - c["won"])
                unpaid -= back

    def jackpot_reset(self, game_id: str, seed: int, won: int) -> None:
        pool = self._pool(game_id, seed)
        # a part-stake Grand leaves the rest of the pool in place; a full Grand resets to the seed
        left = pool - won
        added = self.changes.get(game_id + self.sfx, {"added": 0})["added"]
        self.changes[game_id + self.sfx] = {"pool": max(seed, left) if left > 0 else seed, "won": won, "seed": seed, "before": pool, "added": added}

    def commit(self, now: str) -> None:
        for gid, c in self.changes.items():
            row = self.conn.execute("SELECT pool FROM jackpots WHERE game_id=?", (gid,)).fetchone()
            # the first start of a pool, 1% of the stake, the prize, and what the house adds to start again: each its own ledger entry
            before = row["pool"] if row else c["seed"]
            won = c["won"] or 0
            for kind, amount in (("seed", 0 if row else c["seed"]), ("contribution", c["added"]), ("win", -won),
                                 ("restart", c["pool"] - (before + c["added"] - won))):
                if amount:
                    book_jackpot(self.wallet, kind, gid, self.currency, amount, f"{kind}:{gid}:{self.round_id}", self.jurisdiction)
            self.conn.execute(
                "INSERT INTO jackpots (game_id, pool) VALUES (?, ?) ON CONFLICT(game_id) DO UPDATE SET pool=excluded.pool",
                (gid, c["pool"]))
            if c["won"]:
                self.conn.execute("UPDATE jackpots SET last_won=?, last_won_at=? WHERE game_id=?", (c["won"], now, gid))
