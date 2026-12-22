"""Video slot engine and four original slot games.

Everything is decided on the server from the provably fair seed stream, then sent to the browser
to animate. A round is one paid spin plus every free spin it triggers, so it settles as one bet
and one win in the ledger.

Games (all original names, themes and maths):
  dragon-throne   Dragonfire Throne      medieval fantasy; expanding dragon wilds; free spins x2
  olympus-gold    Gold of the Titans     ancient myth; multiplier wilds; Mini/Major/Grand jackpots
                                         with a progressive Grand pool shared by all players
  abyss-treasure  Abyssal Treasure       deep sea; free spins with sticky wilds
  bingo-reels     Bingo Blast Reels      bingo card + 5 number reels; 10 spins per game
  vault-breaker / solar-scarab           hold & spin coin games
  nine Vegas-classic "blitz" slots       sevens, bars, bells and cherries; 3-9 blitz scatters pay
                                         anywhere and start free spins; 94-97.5% RTP each (casino/returns.py)
"""
from __future__ import annotations

import hashlib
import hmac
from itertools import count

from . import rng as rng_mod
from .compliance import ComplianceError
from .money import scale, units

# ----------------------------------------------------------------------------------- RNG
def stream(server_seed: str, client_seed: str, nonce: int, purpose: str = "stream"):
    """Endless provably fair floats in [0, 1): HMAC over the injective message of casino/rng.py, 8 floats per block."""
    for block in count():
        d = rng_mod.digest(server_seed, purpose, client_seed, nonce, block)
        for i in range(0, 64, 8):
            yield int(d[i:i + 8], 16) / 2**32


# ----------------------------------------------------------------------------- reel model
LINES = [
    [1, 1, 1, 1, 1], [0, 0, 0, 0, 0], [2, 2, 2, 2, 2], [0, 1, 2, 1, 0], [2, 1, 0, 1, 2],
    [0, 0, 1, 2, 2], [2, 2, 1, 0, 0], [1, 0, 0, 0, 1], [1, 2, 2, 2, 1], [1, 0, 1, 2, 1],
    [1, 2, 1, 0, 1], [0, 1, 0, 1, 0], [2, 1, 2, 1, 2], [0, 1, 1, 1, 0], [2, 1, 1, 1, 2],
    [1, 1, 0, 1, 1], [1, 1, 2, 1, 1], [0, 2, 0, 2, 0], [2, 0, 2, 0, 2], [0, 2, 2, 2, 0],
]
ROWS, REELS = 3, 5


def _more_lines(n: int) -> list[list[int]]:
    """Up to 243 distinct 5x3 paths. The 20 classic lines come first, so every line count is a prefix of one list.
    The rest are taken in a fixed pseudo-random order (deterministic, so audits and replays always agree)."""
    out = [list(l) for l in LINES]
    seen = {tuple(l) for l in out}
    x = 20260101
    while len(out) < n:
        x = (x * 1103515245 + 12345) & 0x7FFFFFFF
        path, y = [], x
        for _ in range(REELS):
            path.append(y % 3)
            y //= 3
        if tuple(path) not in seen and len(set(path)) > 1:
            seen.add(tuple(path)); out.append(path)
    return out[:n]


LINES_100 = _more_lines(100)


def build_strip(weights: dict[str, int], seed: int) -> list[str]:
    """Spread symbols evenly along a strip (deterministic), so stacks are rare like real reels."""
    items = [s for s, w in weights.items() for _ in range(w)]
    # deterministic shuffle (LCG) so strips are fixed and auditable
    x = seed
    for i in range(len(items) - 1, 0, -1):
        x = (x * 1103515245 + 12345) & 0x7FFFFFFF
        j = x % (i + 1)
        items[i], items[j] = items[j], items[i]
    return items


class SlotGame:
    """Config-driven 5x3, 20-line slot. Subclasses add their features."""

    id = name = ""
    wild = "W"
    scatter = "S"
    paytable: dict[str, dict[int, float]] = {}      # multiples of the line bet
    scatter_pay = {3: 2, 4: 10, 5: 50}                # multiples of the total stake
    free_spins = {3: 8, 4: 12, 5: 20}
    fs_multiplier = 1
    max_free_spins = 50
    reel_weights: list[dict[str, int]] = []
    lines = LINES                                    # payline layouts (a prefix of LINES_100 for other counts)

    def __init__(self):
        self.strips = [build_strip(w, 7919 * (i + 1) + len(getattr(self, 'strip_id', self.id))) for i, w in enumerate(self.reel_weights)]

    # -- spinning ------------------------------------------------------------------
    def spin_grid(self, rng) -> list[list[str]]:
        grid = []
        for strip in self.strips:
            p = int(next(rng) * len(strip))
            grid.append([strip[(p + r) % len(strip)] for r in range(ROWS)])
        return grid   # grid[reel][row]

    # -- evaluation ----------------------------------------------------------------
    def line_win(self, symbols: list[str], mults: list[int]) -> tuple[str, int, float, int]:
        """Best left-to-right win on one line: (symbol, count, line multiple, wild multiplier)."""
        best = (None, 0, 0.0, 1)
        targets = {s for s in symbols if s not in (self.wild, self.scatter)}
        candidates = list(targets) + ([self.wild] if self.wild in self.paytable else [])
        for t in candidates:
            n, wm = 0, 0
            for s, m in zip(symbols, mults):
                if s == t or (s == self.wild and t != self.scatter):
                    n += 1
                    if s == self.wild and m > 1:
                        wm += m
                else:
                    break
            pay = self.paytable.get(t, {}).get(n, 0)
            mult = wm if wm else 1
            if pay * mult > best[2] * best[3]:
                best = (t, n, pay, mult)
        return best

    def evaluate(self, grid, line_bet: float, wild_mults=None, extra_mult: int = 1) -> tuple[float, list[dict]]:
        wins, total = [], 0.0
        for li, line in enumerate(self.lines):
            syms = [grid[r][line[r]] for r in range(REELS)]
            mults = [(wild_mults or {}).get((r, line[r]), 1) for r in range(REELS)]
            sym, n, pay, wm = self.line_win(syms, mults)
            if pay:
                amount = pay * line_bet * wm * extra_mult
                total += amount
                wins.append({"line": li, "symbol": sym, "count": n, "amount": round(amount, 4),
                             "cells": [[r, line[r]] for r in range(n)], "mult": wm * extra_mult})
        return total, wins

    def scatters(self, grid) -> list[list[int]]:
        return [[r, row] for r in range(REELS) for row in range(ROWS) if grid[r][row] == self.scatter]

    # -- hooks for features ------------------------------------------------------------
    def transform(self, grid, rng, state: dict, free: bool) -> dict:
        """Modify the grid before evaluation (expanding / sticky wilds). Returns display info."""
        return {}

    def extra(self, grid, rng, stake: int, ctx) -> tuple[float, dict | None]:
        """Bonus features outside line wins (jackpots). Returns (amount, info)."""
        return 0.0, None

    # -- one paid round ------------------------------------------------------------------
    def play(self, stake: int, params: dict, seeds, ctx=None, factor: float = 1.0) -> tuple[int, dict]:
        """`factor` scales every pay (the operator's return setting; 1.0 = the game as designed)."""
        rng = stream(*seeds)
        line_bet = stake * factor / len(self.lines)
        spins, total = [], 0.0
        state: dict = {}
        fs_left, fs_awarded, free = 0, 0, False
        while True:
            grid = self.spin_grid(rng)
            info = self.transform(grid, rng, state, free)
            mult = self.fs_multiplier if free else 1
            win, wins = self.evaluate(grid, line_bet, info.get("wild_mults_map"), mult)
            sc = self.scatters(grid)
            sc_pay = self.scatter_pay.get(len(sc), 0) * stake * factor * mult
            win += sc_pay
            new_fs = self.free_spins.get(len(sc), 0)
            bonus_amt, bonus = (0.0, None) if free else self.extra(grid, rng, stake, ctx)
            win += bonus_amt
            if new_fs and fs_awarded < self.max_free_spins:
                new_fs = min(new_fs, self.max_free_spins - fs_awarded)
                fs_left += new_fs
                fs_awarded += new_fs
            info.pop("wild_mults_map", None)
            spins.append({"grid": grid, "wins": wins, "win": round(win, 4), "scatters": sc, "scatter_pay": sc_pay,
                          "free": free, "fs_awarded": new_fs if new_fs else 0, "fs_left": fs_left, "mult": mult,
                          "bonus": bonus, **info})
            total += win
            if fs_left <= 0:
                break
            fs_left -= 1
            free = True
        payout = int(total + 1e-6)  # floor to the cent (ignoring float dust)
        return payout, {"spins": spins, "free_spins": fs_awarded, "win": payout > 0, "multiplier": round(payout / stake, 2)}


# ------------------------------------------------------------------------------ the games
class DragonThrone(SlotGame):
    """Medieval fantasy. Dragon wilds land on reels 2-4 and expand to fill the reel.
    3+ castle-gate scatters award free spins where every win is doubled."""

    id, name = "dragon-throne", "Dragonfire Throne"
    wild, scatter = "W", "S"
    # W dragon, S castle gate, K king's crown, Q queen's sword, A shield, B goblet, C torch, D scroll
    paytable = {
        "K": {3: 20, 4: 85, 5: 340}, "Q": {3: 14, 4: 50, 5: 200}, "A": {3: 10, 4: 34, 5: 135},
        "B": {3: 7, 4: 20, 5: 85}, "C": {3: 4, 4: 13, 5: 50}, "D": {3: 3, 4: 10, 5: 40},
    }
    scatter_pay = {3: 2, 4: 8, 5: 40}
    free_spins = {3: 8, 4: 10, 5: 15}
    fs_multiplier = 2
    _base = {"K": 4, "Q": 5, "A": 7, "B": 9, "C": 11, "D": 12, "S": 2}
    reel_weights = [
        {**_base},
        {**_base, "W": 2},
        {**_base, "W": 2},
        {**_base, "W": 2},
        {**_base},
    ]

    def transform(self, grid, rng, state, free):
        expanded = []
        for r in (1, 2, 3):
            if self.wild in grid[r]:
                grid[r] = [self.wild] * ROWS
                expanded.append(r)
        return {"expanded": expanded}


class TitanGold(SlotGame):
    """Ancient myth. Lightning wilds carry a 2x or 3x multiplier (several on one line add up).
    3+ golden orbs start the jackpot pick: Mini, Major or the progressive Grand.
    1% of every stake on this game grows the Grand pool, which every player shares."""

    id, name = "olympus-gold", "Gold of the Titans"
    wild, scatter = "W", "S"     # S here is the jackpot orb (it pays nothing on its own)
    paytable = {
        "Z": {3: 20, 4: 75, 5: 300}, "H": {3: 12, 4: 45, 5: 175}, "P": {3: 8, 4: 25, 5: 100},
        "T": {3: 5, 4: 15, 5: 60}, "L": {3: 4, 4: 10, 5: 38}, "V": {3: 3, 4: 8, 5: 25},
    }
    scatter_pay = {}
    free_spins = {}
    _base = {"Z": 4, "H": 5, "P": 7, "T": 9, "L": 11, "V": 12, "S": 1}
    reel_weights = [{**_base, "W": 1}, {**_base, "W": 2}, {**_base, "W": 2}, {**_base, "W": 2}, {**_base, "W": 1}]
    JACKPOTS = [("mini", 0.72, 20), ("major", 0.25, 75), ("grand", 0.03, None)]
    GRAND_SEED = 5_000_00          # 5,000.00 in minor units
    GRAND_CONTRIBUTION = 0.01
    GRAND_FULL_STAKE = 10_00       # the Grand pays in full at a stake of 10.00 or more, pro rata below

    def transform(self, grid, rng, state, free):
        mults, show = {}, []
        for r in range(REELS):
            for row in range(ROWS):
                if grid[r][row] == self.wild:
                    m = 2 if next(rng) < 0.7 else 3
                    mults[(r, row)] = m
                    show.append([r, row, m])
        return {"wild_mults_map": mults, "wild_mults": show}

    def extra(self, grid, rng, stake, ctx):
        pool = ctx.jackpot_add(self.id, int(stake * self.GRAND_CONTRIBUTION), self.GRAND_SEED) if ctx else self.GRAND_SEED
        orbs = len(self.scatters(grid))
        if orbs < 3:
            return 0.0, None
        u, acc = next(rng), 0.0
        for tier, p, mult in self.JACKPOTS:
            acc += p
            if u < acc:
                break
        if tier == "grand":
            amount = pool * min(1.0, stake / self.GRAND_FULL_STAKE)
            if ctx:
                ctx.jackpot_reset(self.id, self.GRAND_SEED, int(amount))
        else:
            amount = stake * mult
        return amount, {"jackpot": tier, "amount": round(amount, 2), "orbs": orbs}


class AbyssTreasure(SlotGame):
    """Deep-sea treasure hunt. 3+ treasure-chest scatters award 10 free spins.
    During free spins every pearl wild that lands stays locked for the rest of the feature."""

    id, name = "abyss-treasure", "Abyssal Treasure"
    wild, scatter = "W", "S"
    paytable = {
        "O": {3: 16, 4: 65, 5: 260}, "N": {3: 10, 4: 40, 5: 160}, "J": {3: 8, 4: 26, 5: 105},
        "F": {3: 5, 4: 16, 5: 65}, "C": {3: 3, 4: 9, 5: 35}, "E": {3: 2, 4: 7, 5: 25},
        "W": {5: 500},
    }
    scatter_pay = {3: 2, 4: 8, 5: 40}
    free_spins = {3: 10, 4: 12, 5: 15}
    _base = {"O": 4, "N": 5, "J": 7, "F": 9, "C": 11, "E": 12, "S": 2}
    reel_weights = [{**_base, "W": 1}, {**_base, "W": 2}, {**_base, "W": 2}, {**_base, "W": 2}, {**_base, "W": 1}]

    def transform(self, grid, rng, state, free):
        if not free:
            return {"sticky": []}
        sticky = state.setdefault("sticky", set())
        for r in range(REELS):
            for row in range(ROWS):
                if grid[r][row] == self.wild:
                    sticky.add((r, row))
        for r, row in sticky:
            grid[r][row] = self.wild
        return {"sticky": sorted([list(c) for c in sticky])}


class BingoReels:
    """Bingo-slot hybrid. A paid game deals a 5x5 bingo card (free centre) and runs 10 spins of
    five number reels, one per column (B 1-15, I 16-30, N 31-45, G 46-60, O 61-75). Each number
    that is on the card gets daubed; a star joker daubs the best open cell in its column.
    After 10 spins, completed lines (5 rows, 5 columns, 2 diagonals) pay; a full card pays the top prize."""

    id, name = "bingo-reels", "Bingo Blast Reels"
    SPINS = 10
    JOKER = 0.03
    PAY = {0: 0, 1: 0.75, 2: 2, 3: 5, 4: 15, 5: 40, 6: 100, 7: 250, 8: 500}  # x total stake
    BLACKOUT = 2000

    def play(self, stake: int, params: dict, seeds, ctx=None) -> tuple[int, dict]:
        rng = stream(*seeds)
        card = []
        for c in range(5):
            pool = list(range(c * 15 + 1, c * 15 + 16))
            col = []
            for _ in range(5):
                col.append(pool.pop(int(next(rng) * len(pool))))
            card.append(col)                      # card[col][row]
        daub = [[False] * 5 for _ in range(5)]
        daub[2][2] = True                         # free centre
        spins = []
        for _ in range(self.SPINS):
            balls, marks = [], []
            for c in range(5):
                if next(rng) < self.JOKER:
                    open_rows = [r for r in range(5) if not daub[c][r]]
                    row = self._best_row(daub, c, open_rows) if open_rows else None
                    balls.append("J")
                else:
                    n = c * 15 + 1 + int(next(rng) * 15)
                    balls.append(n)
                    row = card[c].index(n) if n in card[c] and not daub[c][card[c].index(n)] else None
                if row is not None:
                    daub[c][row] = True
                    marks.append([c, row])
            spins.append({"balls": balls, "marks": marks})
        lines = self._lines(daub)
        full = all(all(col) for col in daub)
        mult = self.BLACKOUT if full else self.PAY.get(len(lines), self.PAY[8])
        payout = scale(stake, mult)
        return payout, {"card": card, "spins": spins, "lines": lines, "blackout": full, "multiplier": mult,
                        "win": payout > 0}

    @staticmethod
    def _lines(d):
        out = []
        for r in range(5):
            if all(d[c][r] for c in range(5)):
                out.append({"kind": "row", "i": r})
        for c in range(5):
            if all(d[c]):
                out.append({"kind": "col", "i": c})
        if all(d[i][i] for i in range(5)):
            out.append({"kind": "diag", "i": 0})
        if all(d[i][4 - i] for i in range(5)):
            out.append({"kind": "diag", "i": 1})
        return out

    @staticmethod
    def _best_row(d, c, open_rows):
        # the joker picks the open cell whose row is closest to completion
        return max(open_rows, key=lambda r: sum(d[x][r] for x in range(5)))


class BingoBoost(BingoReels):
    """Bingo Big Spin Booster: 11 spins per card, and any card with 2 or more lines spins the booster
    wheel, which multiplies the line win by 2x to 10x."""
    id, name = "bingo-boost", "Bingo Big Spin Booster"
    SPINS = 11
    WHEEL = [2, 3, 2, 5, 2, 3, 10, 2]
    PAY = {0: 0, 1: 0.25, 2: 0.31, 3: 0.82, 4: 2.6, 5: 6.8, 6: 17, 7: 41, 8: 82}
    BLACKOUT = 500

    def play(self, stake, params, seeds, ctx=None):
        payout, o = super().play(stake, params, seeds, ctx)
        o["boost"] = None
        if len(o["lines"]) >= 2 and not o["blackout"]:
            rng = stream(seeds[0], seeds[1], seeds[2], purpose="boost")
            i = int(next(rng) * len(self.WHEEL))
            x = self.WHEEL[i]
            o["boost"] = {"wheel": self.WHEEL, "index": i, "x": x}
            o["multiplier"] = round(o["multiplier"] * x, 4)
            payout = scale(stake, o["multiplier"])
            o["win"] = payout > 0
        return payout, o


class HoldSpinGame(SlotGame):
    """Hold-and-spin base: 6+ coin symbols lock in place and start 3 respins. Every new coin resets the
    respins to 3. Coins carry a cash value (a multiple of the total stake) or a fixed jackpot;
    filling all 15 positions adds the Grand. A round still settles as one bet and one win."""

    coin, collector = "C", None
    scatter = "_"                 # no free-spin scatter in these games
    scatter_pay, free_spins = {}, {}
    TRIGGER, RESPINS, LAND = 6, 3, 0.05
    VALUES = [(0.5, 30), (1, 28), (2, 18), (3, 10), (5, 7), (8, 4), (10, 2), (15, 1), ("mini", 1.2), ("minor", 0.5), ("major", 0.1)]
    JP = {"mini": 10, "minor": 25, "major": 100, "grand": 1000}
    SCARAB_P = 0.0                # chance that a coin landing in the feature is a collector

    def mult(self, v):
        return self.JP.get(v, v) if isinstance(v, str) else v

    def draw_value(self, rng):
        total = sum(w for _, w in self.VALUES)
        u, acc = next(rng) * total, 0.0
        for v, w in self.VALUES:
            acc += w
            if u < acc:
                return v
        return self.VALUES[0][0]

    def feature(self, rng, coins):
        held = {(r, row): v for r, row, v in coins}
        respins, steps = self.RESPINS, []
        while respins > 0 and len(held) < ROWS * REELS:
            new = []
            for r in range(REELS):
                for row in range(ROWS):
                    if (r, row) in held or next(rng) >= self.LAND:
                        continue
                    if self.SCARAB_P and next(rng) < self.SCARAB_P:
                        v = round(sum(self.mult(x) for x in held.values()), 2)   # collects everything held
                        new.append([r, row, v, "collector"])
                    else:
                        v = self.draw_value(rng)
                        new.append([r, row, v])
                    held[(r, row)] = v
            respins = self.RESPINS if new else respins - 1
            steps.append({"new": new, "respins": respins})
        full = len(held) == ROWS * REELS
        total = sum(self.mult(v) for v in held.values()) + (self.JP["grand"] if full else 0)
        return {"start": coins, "steps": steps, "full": full, "coins": len(held), "total_mult": round(total, 2)}

    def play(self, stake: int, params: dict, seeds, ctx=None) -> tuple[int, dict]:
        rng = stream(*seeds)
        grid = self.spin_grid(rng)
        win, wins = self.evaluate(grid, stake / len(LINES))
        coins = [[r, row, self.draw_value(rng)] for r in range(REELS) for row in range(ROWS) if grid[r][row] == self.coin]
        collect = None
        if self.collector and coins and self.collector in grid[REELS - 1]:
            collect = round(sum(self.mult(v) for _, _, v in coins), 2)
            win += collect * stake
        hold = None
        if len(coins) >= self.TRIGGER:
            hold = self.feature(rng, coins)
            win += hold["total_mult"] * stake
        payout = units(win)
        spin = {"grid": grid, "wins": wins, "win": round(win, 4), "scatters": [], "scatter_pay": 0, "free": False,
                "fs_awarded": 0, "fs_left": 0, "mult": 1, "bonus": None, "coins": coins, "collect": collect}
        return payout, {"spins": [spin], "hold": hold, "free_spins": 0, "win": payout > 0,
                        "multiplier": round(payout / stake, 2), "jackpots": self.JP}


class VaultBreaker(HoldSpinGame):
    """Bank-vault heist. Gold coins carry cash or Mini/Minor/Major jackpots; 6+ start Hold & Spin;
    fill the screen for the Grand."""

    id, name = "vault-breaker", "Vault Breaker"
    LAND = 0.056
    # W vault door, C gold coin, D diamond, K key, V cash, B dynamite, R ring, H watch
    paytable = {
        "D": {3: 51, 4: 193, 5: 794}, "K": {3: 32, 4: 113, 5: 454}, "V": {3: 20, 4: 68, 5: 260},
        "B": {3: 14, 4: 40, 5: 159}, "R": {3: 8, 4: 25, 5: 102}, "H": {3: 6, 4: 20, 5: 80},
    }
    _base = {"D": 4, "K": 5, "V": 7, "B": 9, "R": 11, "H": 12, "C": 9}
    reel_weights = [{**_base}, {**_base, "W": 2}, {**_base, "W": 2}, {**_base, "W": 2}, {**_base}]


class SolarScarab(HoldSpinGame):
    """Egyptian sun discs. A golden scarab on reel 5 collects every sun disc on screen.
    6+ discs start Hold & Spin, where a landing scarab collects the value of every disc held."""

    id, name = "solar-scarab", "Solar Scarab Link"
    collector = "X"
    SCARAB_P = 0.08
    # W eye wild, C sun disc, X scarab collector, K cat, Q cobra, A camel, B palm, L beads, M moon
    paytable = {
        "K": {3: 34, 4: 128, 5: 513}, "Q": {3: 21, 4: 77, 5: 299}, "A": {3: 14, 4: 43, 5: 171},
        "B": {3: 9, 4: 25, 5: 103}, "L": {3: 5, 4: 17, 5: 68}, "M": {3: 5, 4: 14, 5: 51},
    }
    _base = {"K": 4, "Q": 5, "A": 7, "B": 9, "L": 11, "M": 12, "C": 8}
    reel_weights = [{**_base}, {**_base, "W": 2}, {**_base, "W": 2}, {**_base, "W": 2}, {**_base, "X": 1}]


# ------------------------------------------------------------------ Vegas-classic "blitz" slots
class ClassicBlitz(SlotGame):
    """Vegas-classic 5x3, 20 lines: sevens, bars, bells and cherries.
    BLITZ scatters pay anywhere on the screen, from 3 up to 9 of them, and 3 or more also start
    free spins with a win multiplier. Variants add multiplier wilds or an expanding wild."""

    wild, scatter = "W", "S"
    # W wild, S blitz scatter, R red seven, G premium seven, T triple bar, D double bar, O bar, L bell, H cherry
    wild_mult = 1               # every wild multiplies the line it is on
    expand_reels: tuple = ()    # wilds on these reels fill the whole reel
    max_free_spins = 40
    base_weights = {"R": 3, "G": 4, "T": 6, "D": 8, "O": 10, "L": 11, "H": 12}
    wild_w, scatter_w = 2, 2

    def __init__(self):
        b = dict(self.base_weights)
        self.reel_weights = [{**b, "W": self.wild_w if 0 < i < 4 or not self.expand_reels else 0, "S": self.scatter_w}
                             for i in range(REELS)]
        self.reel_weights = [{k: v for k, v in w.items() if v} for w in self.reel_weights]
        super().__init__()

    def transform(self, grid, rng, state, free):
        out = {}
        if self.expand_reels:
            ex = [r for r in self.expand_reels if self.wild in grid[r]]
            for r in ex:
                grid[r] = [self.wild] * ROWS
            out["expanded"] = ex
        if self.wild_mult > 1:
            cells = [[r, row, self.wild_mult] for r in range(REELS) for row in range(ROWS) if grid[r][row] == self.wild]
            if cells:
                out["wild_mults"] = cells
                out["wild_mults_map"] = {(r, row): m for r, row, m in cells}
        return out


def _nice(x: float) -> float:
    return round(x, 1) if x < 10 else float(round(x))


def _classic(gid, title, pays, scat, fs, fsm, scale=1.0, **kw):
    """`scale` tunes every pay by the same factor, which moves the RTP by that factor."""
    pays = {k: {n: _nice(v * scale) for n, v in t.items()} for k, t in pays.items()}
    scat = {n: _nice(v * scale) for n, v in scat.items()}
    attrs = {"id": gid, "name": title, "paytable": pays, "scatter_pay": scat, "free_spins": fs, "fs_multiplier": fsm, **kw}
    return type("".join(w.title() for w in gid.split("-")), (ClassicBlitz,), attrs)


_P = lambda r, g, t, d, o, l, h, w=None: {k: v for k, v in {"W": w, "R": r, "G": g, "T": t, "D": d, "O": o, "L": l, "H": h}.items() if v}
_FS = lambda a, b, c: {3: a, 4: b, 5: c, 6: c, 7: c, 8: c, 9: c}
CLASSIC_GAMES = [
    _classic("neon-sevens", "Neon Sevens Blitz",
             _P({3: 30, 4: 120, 5: 600}, {3: 20, 4: 70, 5: 260}, {3: 12, 4: 40, 5: 140}, {3: 8, 4: 25, 5: 80},
                {3: 5, 4: 15, 5: 50}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 12), 2, scale=1.888),
    _classic("cherry-express", "Cherry Express",
             _P({3: 25, 4: 100, 5: 400}, {3: 16, 4: 60, 5: 200}, {3: 10, 4: 30, 5: 100}, {3: 7, 4: 20, 5: 60},
                {3: 4, 4: 12, 5: 40}, {3: 3, 4: 8, 5: 30}, {2: 2, 3: 5, 4: 15, 5: 60}),
             {3: 1, 4: 4, 5: 12, 6: 40, 7: 120, 8: 400, 9: 2000}, _FS(8, 10, 15), 2, scale=1.443,
             base_weights={"R": 3, "G": 4, "T": 6, "D": 8, "O": 10, "L": 11, "H": 15}),
    _classic("bell-frenzy", "Golden Bell Frenzy",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 60, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 6, 4: 18, 5: 70}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 3, scale=1.644),
    _classic("diamond-dash", "Diamond Dash Deluxe",
             _P({3: 25, 4: 100, 5: 500}, {3: 15, 4: 60, 5: 220}, {3: 10, 4: 30, 5: 110}, {3: 6, 4: 20, 5: 70},
                {3: 4, 4: 12, 5: 40}, {3: 3, 4: 8, 5: 30}, {2: 1, 3: 2, 4: 6, 5: 20}, {3: 40, 4: 200, 5: 1000}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.309, wild_mult=2),
    _classic("liberty-bars", "Liberty Bars",
             _P({3: 30, 4: 120, 5: 500}, {3: 20, 4: 70, 5: 250}, {3: 14, 4: 45, 5: 160}, {3: 9, 4: 28, 5: 90},
                {3: 6, 4: 18, 5: 55}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.704, expand_reels=(2,)),
    _classic("frost-flame", "Frost & Flame Sevens",
             _P({3: 25, 4: 100, 5: 500}, {3: 25, 4: 100, 5: 500}, {3: 10, 4: 30, 5: 110}, {3: 6, 4: 20, 5: 70},
                {3: 4, 4: 12, 5: 40}, {3: 3, 4: 8, 5: 30}, {2: 1, 3: 2, 4: 6, 5: 20}, {3: 50, 4: 250, 5: 1500}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(5, 7, 10), 2, scale=1.682, wild_mult=3, wild_w=1),
    _classic("clover-blitz", "Lucky Clover Blitz",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 6, 5: 20, 6: 60, 7: 200, 8: 750, 9: 3000}, _FS(10, 12, 15), 2, scale=1.175, scatter_w=3),
    _classic("starlight-reels", "Starlight Reels",
             _P({3: 30, 4: 110, 5: 450}, {3: 18, 4: 60, 5: 220}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.941, expand_reels=(1, 2, 3), wild_w=1),
    _classic("gold-rush-7s", "Gold Rush Sevens",
             _P({3: 30, 4: 120, 5: 600}, {3: 18, 4: 65, 5: 240}, {3: 10, 4: 30, 5: 110}, {3: 7, 4: 20, 5: 70},
                {3: 4, 4: 12, 5: 40}, {3: 3, 4: 8, 5: 30}, {2: 1, 3: 2, 4: 6, 5: 20}, {3: 40, 4: 200, 5: 1000}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(8, 10, 12), 2, scale=1.211, wild_mult=2),
    _classic("cash-machine", "Cash Machine Classic",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}, {3: 40, 4: 200, 5: 1000}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.082, wild_mult=2),
    _classic("lucky-777", "Lucky 777 Roll",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 12), 3, scale=1.802, expand_reels=(2,)),
]

# Themed video slots on the same engine (front end swaps the symbols for each theme)
VIDEO_BLITZ_GAMES = [
    _classic("sleigh-boost", "Sleigh Bell Boost",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}, {3: 40, 4: 200, 5: 1000}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 3, scale=1.03, wild_mult=2),
    _classic("prairie-stampede", "Prairie Stampede Ultra",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(10, 15, 20), 2, scale=0.691, scatter_w=3),
    _classic("jungle-titan", "Jungle Titan Rumble",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.963, expand_reels=(1, 2, 3), wild_w=1),
    _classic("canyon-charge", "Canyon Charge Blitz",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 12), 3, scale=1.567, expand_reels=(2,)),
    _classic("outlaw-bounty", "Outlaw Bounty",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}, {3: 50, 4: 250, 5: 1500}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.339, wild_mult=3, wild_w=1),
    _classic("volt-zone", "Volt Zone",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.054, wild_mult=2, expand_reels=(2,)),
    _classic("sky-forge", "Thunder of the Sky Forge",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(8, 10, 12), 2, scale=1.462, wild_mult=2, expand_reels=(1, 3), wild_w=1),
    _classic("bamboo-panda", "Bamboo Panda Fortune",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}, {3: 40, 4: 200, 5: 1000}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(8, 10, 15), 2, scale=1.034, wild_mult=2),
    _classic("golden-dragon", "Golden Dragon Fortune",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 3, scale=1.71, expand_reels=(1, 2, 3), wild_w=1),
    _classic("cosmic-stars", "Cosmic Stars",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(8, 10, 12), 2, scale=1.314, scatter_w=3),
    _classic("blue-dragon", "Blue Dragon Pearl",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}, {3: 50, 4: 250, 5: 1500}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.434, wild_mult=3, wild_w=1),
    _classic("money-rain", "Money Rain Mania",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(8, 10, 12), 2, scale=0.862, wild_mult=2, expand_reels=(2,)),
    _classic("cosmo-kitty", "Cosmo Kitty",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}, {3: 40, 4: 200, 5: 1000}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(8, 10, 12), 2, scale=1.032, wild_mult=2),
    _classic("mythic-scrolls", "Scrolls of the Mythic Peaks",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 3, scale=1.586, expand_reels=(1, 3)),
    _classic("beach-bash", "Sunny Beach Bash",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(10, 12, 15), 2, scale=0.915, scatter_w=3),
    _classic("sea-king", "Wrath of the Sea King",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}, {3: 50, 4: 250, 5: 1500}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.451, wild_mult=3, wild_w=1),
    _classic("party-craze", "Party Craze",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(8, 10, 12), 2, scale=0.907, wild_mult=2, expand_reels=(2,)),
    _classic("mob-kingpin", "Mob Kingpin",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}, {3: 40, 4: 200, 5: 1000}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 3, scale=1.04, wild_mult=2),
    _classic("stone-monkey", "Stone Monkey Legend",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 10), 2, scale=1.958, expand_reels=(1, 2, 3), wild_w=1),
    _classic("dragon-palace", "Dragon Palace Quest",
             _P({3: 30, 4: 110, 5: 500}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 35, 5: 120}, {3: 8, 4: 22, 5: 75},
                {3: 5, 4: 14, 5: 45}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}),
             {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}, _FS(6, 8, 12), 3, scale=1.564, expand_reels=(2,)),
]


# ------------------------------------------------------------------ fruit machines (5 to 100 lines)
class FruitMachine(ClassicBlitz):
    """Classic fruit machine on the blitz engine: cherries, lemons, oranges, plums, grapes, watermelons and
    lucky sevens pay left to right on 5, 20, 30, 40 or 100 lines; star scatters pay anywhere and start free spins.
    The line bet is stake / lines, so the return is the same at every line count."""
    max_free_spins = 40


def _fruit(gid, title, n_lines, scale, **kw):
    pays = _P({3: 30, 4: 120, 5: 600}, {3: 18, 4: 65, 5: 240}, {3: 12, 4: 40, 5: 140}, {3: 8, 4: 25, 5: 80},
              {3: 5, 4: 15, 5: 50}, {3: 4, 4: 10, 5: 35}, {2: 1, 3: 3, 4: 8, 5: 25}, kw.pop("wild_pay", None))
    pays = {k: {n: _nice(v * scale) for n, v in t.items()} for k, t in pays.items()}
    scat = {n: _nice(v * scale) for n, v in {3: 2, 4: 5, 5: 15, 6: 50, 7: 150, 8: 500, 9: 2500}.items()}
    attrs = {"id": gid, "name": title, "paytable": pays, "scatter_pay": scat, "free_spins": _FS(*kw.pop("fs", (6, 8, 10))),
             "fs_multiplier": kw.pop("fsm", 2), "lines": LINES_100[:n_lines], "n_lines": n_lines, **kw}
    return type("".join(w.title() for w in gid.split("-")), (FruitMachine,), attrs)


FRUIT_GAMES = [
    _fruit("cherry-spark-5", "Cherry Spark 5", 5, 1.905),
    _fruit("sunny-orchard-20", "Sunny Orchard 20", 20, 1.056, wild_mult=2, wild_pay={3: 40, 4: 200, 5: 1000}),
    _fruit("harvest-moon-30", "Harvest Moon Fruits 30", 30, 1.784, expand_reels=(2,)),
    _fruit("inferno-orchard-40", "Inferno Orchard 40", 40, 1.90, expand_reels=(1, 2, 3), wild_w=1),
    _fruit("fruit-fiesta-100", "Fruit Fiesta 100", 100, 0.83, scatter_w=3, fs=(8, 10, 12)),
]


# ------------------------------------------------------------------ more themed video slots
def _like(base_id: str, gid: str, title: str):
    """A new theme on an already-calibrated blitz configuration: same pay structure and return, new name and art."""
    base = next(c for c in CLASSIC_GAMES + VIDEO_BLITZ_GAMES if c.id == base_id)
    return type("".join(w.title() for w in gid.split("-")), (base,), {"id": gid, "name": title, "strip_id": base.id})


THEME_GAMES = [
    _like("bamboo-panda", "sands-of-the-sphinx", "Sands of the Sphinx"),
    _like("jungle-titan", "sunwing-ascent", "Sunwing Ascent"),
    _like("outlaw-bounty", "iron-horse-inferno", "Iron Horse Inferno"),
    _like("canyon-charge", "penalty-kings", "Penalty Kings"),
    _like("clover-blitz", "genies-wish-wheel", "Genie's Wish Wheel"),
    _like("sky-forge", "netherworld-throne", "Throne of the Netherworld"),
    _like("cosmo-kitty", "whisker-syndicate", "Whisker Syndicate"),
    _like("volt-zone", "midnight-platform", "Midnight Platform"),
    _like("money-rain", "coin-storm-frenzy", "Coin Storm Frenzy"),
    _like("cash-machine", "strip-roller-sevens", "Strip Roller Sevens"),
    _like("cosmic-stars", "nebula-drift", "Nebula Drift"),
]


SLOT_GAMES = {g.id: g for g in (DragonThrone(), TitanGold(), AbyssTreasure(), BingoReels(), VaultBreaker(), SolarScarab(), BingoBoost(), *(c() for c in CLASSIC_GAMES), *(c() for c in VIDEO_BLITZ_GAMES), *(c() for c in FRUIT_GAMES), *(c() for c in THEME_GAMES))}


def jackpot_seed(game_id: str) -> int:
    return TitanGold.GRAND_SEED if game_id == TitanGold.id else 0


def validate_slot_params(params: dict) -> None:
    if params:
        raise ComplianceError("invalid_params", "slot games take no options")


def slot_specs(factors: dict | None = None) -> dict:
    """What the browser needs to draw the paytables and win lines (the maths stays on the server). `factors` holds the return
    setting of adjustable games (setting / design): the published prizes are the ones really paid (audit FM3-008)."""
    factors = factors or {}
    out = {}
    for gid, g in SLOT_GAMES.items():
        if isinstance(g, BingoReels):
            out[gid] = {"type": "bingo", "spins": g.SPINS, "pay": {str(k): v for k, v in g.PAY.items() if k},
                        "blackout": g.BLACKOUT, "wheel": getattr(g, "WHEEL", None)}
            continue
        f = factors.get(gid, 1.0)
        scaled = lambda t: t if f == 1.0 else {n: v * f for n, v in t.items()}
        spec = {"type": "reels", "lines": g.lines, "paytable": {k: scaled(t) for k, t in g.paytable.items()}, "scatter_pay": scaled(g.scatter_pay),
                "free_spins": g.free_spins, "fs_multiplier": g.fs_multiplier}
        if isinstance(g, HoldSpinGame):
            spec.update({"type": "hold", "jackpots": g.JP, "trigger": g.TRIGGER, "respins": g.RESPINS})
        if isinstance(g, TitanGold):
            spec["jackpots"] = {t: m for t, _, m in g.JACKPOTS if m} | {"grand_full_stake": g.GRAND_FULL_STAKE}
        out[gid] = spec
    return out
