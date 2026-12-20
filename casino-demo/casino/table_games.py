"""Table and instant games: Blackjack, European Roulette, Jacks or Better, Peg Drop, Gem Mines.

All randomness comes from the same provably fair seed stream as the slots. Multi-step games
(blackjack, video poker, mines) decide everything hidden at the deal: the deck order or the mine
positions are fixed by the seed, so later player choices cannot change what the RNG produced.

Game            How it works                                         Theoretical RTP
blackjack       dealer stands on all 17s, blackjack 3:2, double      ~99% with good play (no split)
                on any first two cards
roulette        European single zero, standard payouts              97.3%
video-poker     Jacks or Better 8/5, royal flush 800x               ~97.3% with good holds
peg-drop        12 rows of pegs, ball lands in 13 slots; 3 risks    ~97%
gem-mines       5x5 grid, 1-24 mines, cash out any time              97%
baccarat        punto banco, 8 decks; banker 5% commission          98.9% banker / 98.8% player
multihand-blackjack / pairs-blackjack   6-deck shoe, up to 3 seats; pairs side bet
                                        (6/12/25 to 1, ~95.9%) and late surrender
pharaoh-mines   Gem Mines maths, Egyptian theme                       97%
reef-blaster / sky-ace / koi-catch   shooting: hit chance = 96% / fish multiplier     96%
mob-hilo        higher/lower cards, cash out any time                 97% per guess
"""
from __future__ import annotations

from math import comb

from .compliance import ComplianceError
from .money import scale, units
from .slots import stream

RANKS = "23456789TJQKA"
SUITS = "SHDC"


def shuffled_shoe(rng, decks: int) -> list[str]:
    shoe = [r + s for _ in range(decks) for s in SUITS for r in RANKS]
    for i in range(len(shoe) - 1, 0, -1):
        j = int(next(rng) * (i + 1))
        shoe[i], shoe[j] = shoe[j], shoe[i]
    return shoe[:60]                 # one round never needs more than 60 cards


def shuffled_deck(rng) -> list[str]:
    deck = [r + s for s in SUITS for r in RANKS]
    for i in range(len(deck) - 1, 0, -1):          # Fisher-Yates from the seed stream
        j = int(next(rng) * (i + 1))
        deck[i], deck[j] = deck[j], deck[i]
    return deck


# ============================================================ single-step games
RED = {1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36}


def roulette_wins(bet: dict, n: int) -> bool:
    t, v = bet["type"], bet.get("value")
    if t == "straight":
        return n == int(v)
    if n == 0:
        return False
    return {"red": n in RED, "black": n not in RED, "odd": n % 2 == 1, "even": n % 2 == 0,
            "low": n <= 18, "high": n >= 19,
            "dozen": (n - 1) // 12 + 1 == int(v or 0), "column": (n - 1) % 3 + 1 == int(v or 0)}[t]


ROULETTE_PAYS = {"straight": 36, "red": 2, "black": 2, "odd": 2, "even": 2, "low": 2, "high": 2, "dozen": 3, "column": 3}


def play_roulette(stake, params, seeds):
    bets = params.get("bets") or []
    if not bets or len(bets) > 60:
        raise ComplianceError("invalid_params", "place at least one bet")
    total = 0
    for b in bets:
        if b.get("type") not in ROULETTE_PAYS or int(b.get("amount", 0)) <= 0:
            raise ComplianceError("invalid_params", "unknown bet")
        if b["type"] == "straight" and not 0 <= int(b.get("value", -1)) <= 36:
            raise ComplianceError("invalid_params", "number must be 0-36")
        if b["type"] in ("dozen", "column") and int(b.get("value", 0)) not in (1, 2, 3):
            raise ComplianceError("invalid_params", "dozen/column must be 1-3")
        total += int(b["amount"])
    if total != stake:
        raise ComplianceError("invalid_params", "bets must add up to the stake")
    n = int(next(stream(*seeds)) * 37)
    results, payout = [], 0
    for b in bets:
        won = roulette_wins(b, n)
        pay = int(b["amount"]) * ROULETTE_PAYS[b["type"]] if won else 0
        payout += pay
        results.append({**b, "won": won, "pay": pay})
    color = "green" if n == 0 else "red" if n in RED else "black"
    return payout, {"number": n, "color": color, "bets": results, "win": payout > 0, "multiplier": round(payout / stake, 2)}


PEG_ROWS = 12
PEG_TABLES = {     # slot 0..12; symmetric
    "low": [10, 3, 1.6, 1.4, 1.1, 0.95, 0.5, 0.95, 1.1, 1.4, 1.6, 3, 10],
    "medium": [33, 11, 4, 2, 1.1, 0.55, 0.3, 0.55, 1.1, 2, 4, 11, 33],
    "high": [170, 24, 8.1, 2, 0.7, 0.17, 0.17, 0.17, 0.7, 2, 8.1, 24, 170],
}


def peg_rtp(risk: str) -> float:
    return sum(comb(PEG_ROWS, k) * m for k, m in enumerate(PEG_TABLES[risk])) / 2 ** PEG_ROWS


def play_peg_drop(stake, params, seeds):
    risk = params.get("risk", "medium")
    if risk not in PEG_TABLES:
        raise ComplianceError("invalid_params", "risk must be low, medium or high")
    rng = stream(*seeds)
    path = [1 if next(rng) < 0.5 else 0 for _ in range(PEG_ROWS)]
    slot = sum(path)
    mult = PEG_TABLES[risk][slot]
    return scale(stake, mult), {"path": path, "slot": slot, "risk": risk, "multiplier": mult, "win": mult >= 1}


# ---------------- baccarat (punto banco, 8 decks)
BAC_VAL = {r: (0 if r in "TJQK" else 1 if r == "A" else int(r)) for r in RANKS}
BAC_PAYS = {"player": 2.0, "banker": 1.95, "tie": 9.0}      # returns incl. stake; banker 5% commission


def bac_total(cards):
    return sum(BAC_VAL[c[0]] for c in cards) % 10


def baccarat_coup(rng):
    shoe = [r + s for _ in range(8) for s in SUITS for r in RANKS]
    draw = lambda: shoe.pop(int(next(rng) * len(shoe)))
    p, b = [draw(), draw()], [draw(), draw()]
    pt, bt = bac_total(p), bac_total(b)
    if pt < 8 and bt < 8:                       # no natural
        third = None
        if pt <= 5:
            third = draw()
            p.append(third)
        t3 = BAC_VAL[third[0]] if third else None
        bt = bac_total(b)
        if third is None:
            draw_b = bt <= 5
        else:
            draw_b = (bt <= 2 or (bt == 3 and t3 != 8) or (bt == 4 and t3 in (2, 3, 4, 5, 6, 7))
                      or (bt == 5 and t3 in (4, 5, 6, 7)) or (bt == 6 and t3 in (6, 7)))
        if draw_b:
            b.append(draw())
    pt, bt = bac_total(p), bac_total(b)
    return p, b, pt, bt, "player" if pt > bt else "banker" if bt > pt else "tie"


def play_baccarat(stake, params, seeds):
    bet = params.get("bet")
    if bet not in BAC_PAYS:
        raise ComplianceError("invalid_params", "bet on player, banker or tie")
    p, b, pt, bt, winner = baccarat_coup(stream(*seeds))
    if winner == bet:
        payout = scale(stake, BAC_PAYS[bet])
    elif winner == "tie":
        payout = stake                            # player and banker bets push on a tie
    else:
        payout = 0
    return payout, {"player": p, "banker": b, "player_total": pt, "banker_total": bt, "winner": winner, "bet": bet,
                    "win": payout > stake, "push": payout == stake}


# ---------------- Reef Blaster (fish-shooting arcade): one shot = one round
FISH = {"clownfish": 2, "pufferfish": 3, "turtle": 5, "shark": 10, "whale": 20, "sea-dragon": 50, "kraken": 100}
FISH_RTP = 0.96


PLANES = {"balloon": 2, "helicopter": 3, "biplane": 5, "fighter": 10, "bomber": 20, "ufo": 50, "sky-dragon": 100}
KOI = {"shrimp": 2, "goldfish": 3, "frog": 5, "turtle": 10, "koi": 20, "crab-king": 50, "pond-dragon": 100}
SHOOTERS = {"reef-blaster": FISH, "sky-ace": PLANES, "koi-catch": KOI}


def _shooter(table):
    def play(stake, params, seeds):
        return play_fish(stake, params, seeds, table)
    return play


def play_fish(stake, params, seeds, table=FISH, rtp=FISH_RTP):
    """Pick a target; the hit chance is 96% divided by its multiplier, so every target returns 96%."""
    target = params.get("target")
    if target not in table:
        raise ComplianceError("invalid_params", "pick a target to shoot")
    m = table[target]
    roll = next(stream(*seeds))
    hit = roll < rtp / m
    return (stake * m if hit else 0), {"target": target, "multiplier": m, "hit": hit, "chance": round(rtp / m, 4),
                                       "roll": round(roll, 6), "win": hit}


# ============================================================ multi-step games
class MultiStepGame:
    """start() deals and may finish at once; act() applies one player action.
    Both return (state, public_view, done, payout, extra_stake)."""
    id = name = ""

    def start(self, stake, params, seeds):
        raise NotImplementedError

    def act(self, state, action, params):
        raise NotImplementedError


# ---------------- blackjack
def hand_value(cards: list[str]) -> tuple[int, bool]:
    total, aces = 0, 0
    for c in cards:
        r = c[0]
        if r == "A":
            total, aces = total + 11, aces + 1
        elif r in "TJQK":
            total += 10
        else:
            total += int(r)
    while total > 21 and aces:
        total, aces = total - 10, aces - 1
    return total, aces > 0          # (value, soft)


def is_blackjack(cards):
    return len(cards) == 2 and hand_value(cards)[0] == 21


class Blackjack(MultiStepGame):
    id, name = "blackjack", "Blackjack"

    def view(self, s, done):
        p, d = s["player"], s["dealer"]
        out = {"player": p, "player_total": hand_value(p)[0], "stake": s["stake"], "doubled": s["doubled"],
               "dealer": d if done else [d[0], "??"], "dealer_total": hand_value(d)[0] if done else hand_value([d[0]])[0],
               "actions": [] if done else (["hit", "stand"] + (["double"] if len(p) == 2 else [])),
               "result": s.get("result")}
        return out

    def start(self, stake, params, seeds):
        deck = shuffled_deck(stream(*seeds))
        s = {"deck": deck, "pos": 4, "player": [deck[0], deck[2]], "dealer": [deck[1], deck[3]], "stake": stake,
             "base": stake, "doubled": False}
        pbj, dbj = is_blackjack(s["player"]), is_blackjack(s["dealer"])
        if pbj or dbj:
            s["result"] = "push" if pbj and dbj else "blackjack" if pbj else "dealer_blackjack"
            payout = stake if pbj and dbj else scale(stake, 2.5) if pbj else 0
            return s, self.view(s, True), True, payout, 0
        return s, self.view(s, False), False, 0, 0

    def _draw(self, s, who):
        s[who].append(s["deck"][s["pos"]])
        s["pos"] += 1

    def _finish(self, s):
        p = hand_value(s["player"])[0]
        if p > 21:
            s["result"] = "bust"
            return s, self.view(s, True), True, 0, 0
        while hand_value(s["dealer"])[0] < 17:          # stands on all 17s
            self._draw(s, "dealer")
        d = hand_value(s["dealer"])[0]
        if d > 21 or p > d:
            s["result"], payout = "win", s["stake"] * 2
        elif p == d:
            s["result"], payout = "push", s["stake"]
        else:
            s["result"], payout = "lose", 0
        return s, self.view(s, True), True, payout, 0

    def act(self, s, action, params):
        if action == "hit":
            self._draw(s, "player")
            if hand_value(s["player"])[0] >= 21:
                return self._finish(s)
            return s, self.view(s, False), False, 0, 0
        if action == "stand":
            return self._finish(s)
        if action == "double" and len(s["player"]) == 2:
            s["doubled"], s["stake"] = True, s["stake"] * 2
            self._draw(s, "player")
            st, v, done, pay, _ = self._finish(s)
            return st, v, done, pay, s["base"]
        raise ComplianceError("invalid_action", f"cannot {action} now")


# ---------------- video poker (Jacks or Better 8/5)
VP_PAYS = [("royal_flush", 800), ("straight_flush", 50), ("four_kind", 25), ("full_house", 8), ("flush", 5),
           ("straight", 4), ("three_kind", 3), ("two_pair", 2), ("jacks_or_better", 1)]
VP_PAY = dict(VP_PAYS)


def poker_rank(cards: list[str]) -> str | None:
    vals = sorted((RANKS.index(c[0]) + 2 for c in cards), reverse=True)
    suits = {c[1] for c in cards}
    counts = sorted(((vals.count(v), v) for v in set(vals)), reverse=True)
    flush = len(suits) == 1
    uniq = sorted(set(vals))
    straight = len(uniq) == 5 and (uniq[-1] - uniq[0] == 4 or uniq == [2, 3, 4, 5, 14])
    if straight and flush:
        return "royal_flush" if uniq[0] == 10 else "straight_flush"
    if counts[0][0] == 4:
        return "four_kind"
    if counts[0][0] == 3 and counts[1][0] == 2:
        return "full_house"
    if flush:
        return "flush"
    if straight:
        return "straight"
    if counts[0][0] == 3:
        return "three_kind"
    if counts[0][0] == 2 and counts[1][0] == 2:
        return "two_pair"
    if counts[0][0] == 2 and counts[0][1] >= 11:
        return "jacks_or_better"
    return None


class VideoPoker(MultiStepGame):
    id, name = "video-poker", "Jacks or Better"

    def start(self, stake, params, seeds):
        deck = shuffled_deck(stream(*seeds))
        s = {"deck": deck, "hand": deck[:5], "stake": stake}
        return s, {"hand": s["hand"], "rank": poker_rank(s["hand"]), "actions": ["draw"], "paytable": VP_PAYS}, False, 0, 0

    def act(self, s, action, params):
        if action != "draw":
            raise ComplianceError("invalid_action", "choose cards to hold, then draw")
        holds = params.get("holds") or [False] * 5
        if len(holds) != 5:
            raise ComplianceError("invalid_params", "holds needs 5 true/false values")
        nxt, hand = 5, []
        for c, h in zip(s["hand"], holds):
            if h:
                hand.append(c)
            else:
                hand.append(s["deck"][nxt])
                nxt += 1
        s["final"], s["holds"] = hand, [bool(h) for h in holds]
        rank = poker_rank(hand)
        payout = s["stake"] * VP_PAY.get(rank, 0)
        return s, {"hand": s["hand"], "final": hand, "holds": s["holds"], "rank": rank, "actions": [],
                   "paytable": VP_PAYS}, True, payout, 0


# ---------------- gem mines
class GemMines(MultiStepGame):
    id, name = "gem-mines", "Gem Mines"
    CELLS, EDGE = 25, 0.97

    def mult(self, mines: int, k: int) -> float:
        m = self.EDGE
        for i in range(k):
            m *= (self.CELLS - i) / (self.CELLS - mines - i)
        return int(m * 100) / 100           # floor to 2 decimals (never above the fair price)

    def view(self, s, done):
        k = len(s["revealed"])
        return {"mines": s["n"], "revealed": s["revealed"], "multiplier": self.mult(s["n"], k) if k else 1.0,
                "next_multiplier": self.mult(s["n"], k + 1) if k < self.CELLS - s["n"] else None,
                "mine_cells": s["mines"] if done else None, "hit": s.get("hit"),
                "actions": [] if done else (["reveal", "cashout"] if k else ["reveal"])}

    def start(self, stake, params, seeds):
        n = int(params.get("mines", 3))
        if not 1 <= n <= 24:
            raise ComplianceError("invalid_params", "mines must be 1-24")
        rng = stream(*seeds)
        cells = list(range(self.CELLS))
        mines = []
        for _ in range(n):
            mines.append(cells.pop(int(next(rng) * len(cells))))
        s = {"n": n, "mines": sorted(mines), "revealed": [], "stake": stake}
        return s, self.view(s, False), False, 0, 0

    def act(self, s, action, params):
        if action == "cashout":
            if not s["revealed"]:
                raise ComplianceError("invalid_action", "reveal at least one tile first")
            return s, self.view(s, True), True, units(s["stake"] * self.mult(s["n"], len(s["revealed"]))), 0
        if action != "reveal":
            raise ComplianceError("invalid_action", f"cannot {action}")
        cell = int(params.get("cell", -1))
        if not 0 <= cell < self.CELLS or cell in s["revealed"]:
            raise ComplianceError("invalid_params", "pick a hidden tile")
        if cell in s["mines"]:
            s["hit"] = cell
            return s, self.view(s, True), True, 0, 0
        s["revealed"].append(cell)
        if len(s["revealed"]) == self.CELLS - s["n"]:          # every gem found: auto cash out
            return s, self.view(s, True), True, units(s["stake"] * self.mult(s["n"], len(s["revealed"]))), 0
        return s, self.view(s, False), False, 0, 0


# ---------------- blackjack with several seats, a pairs side bet and surrender
PAIR_PAYS = {"perfect": 25, "colored": 12, "mixed": 6}      # to 1


def pair_kind(a: str, b: str) -> str | None:
    if a[0] != b[0]:
        return None
    if a[1] == b[1]:
        return "perfect"
    return "colored" if (a[1] in "HD") == (b[1] in "HD") else "mixed"


class BlackjackPro(MultiStepGame):
    """Up to 3 hands against one dealer. The total stake is split evenly across the hands; with a
    pairs side bet, `side` cents of each hand's share go on the pairs bet. Late surrender returns half
    the hand's stake. Dealer stands on all 17s and peeks for blackjack."""
    MAX_HANDS, SURRENDER, SIDE = 3, False, False

    def __init__(self, gid, name, max_hands, surrender, side):
        self.id, self.name, self.MAX_HANDS, self.SURRENDER, self.SIDE = gid, name, max_hands, surrender, side

    def view(self, s, done):
        d = s["dealer"]
        hands = [{"cards": h["cards"], "total": hand_value(h["cards"])[0], "stake": h["stake"], "doubled": h["doubled"],
                  "result": h.get("result"), "pair": h.get("pair"), "side": h["side"], "side_win": h.get("side_win", 0)}
                 for h in s["hands"]]
        acts = []
        if not done:
            h = s["hands"][s["active"]]
            acts = ["hit", "stand"]
            if len(h["cards"]) == 2:
                acts.append("double")
                if self.SURRENDER:
                    acts.append("surrender")
        return {"hands": hands, "active": None if done else s["active"],
                "dealer": d if done else [d[0], "??"], "dealer_total": hand_value(d)[0] if done else hand_value([d[0]])[0],
                "actions": acts, "result": s.get("result"), "side_total": sum(h.get("side_win", 0) for h in s["hands"])}

    def start(self, stake, params, seeds):
        n = int(params.get("hands", 1))
        side = int(params.get("side", 0)) if self.SIDE else 0
        if not 1 <= n <= self.MAX_HANDS or stake % n:
            raise ComplianceError("invalid_params", f"play 1-{self.MAX_HANDS} hands with a stake that splits evenly")
        share = stake // n
        if side < 0 or side >= share:
            raise ComplianceError("invalid_params", "the side bet must be smaller than each hand's stake")
        deck = shuffled_shoe(stream(*seeds), 6)
        hands = [{"cards": [deck[i], deck[n + 1 + i]], "stake": share - side, "base": share - side, "side": side,
                  "doubled": False} for i in range(n)]
        s = {"deck": deck, "pos": 2 * n + 2, "hands": hands, "dealer": [deck[n], deck[2 * n + 1]], "active": 0}
        for h in hands:
            kind = pair_kind(*h["cards"])
            h["pair"] = kind
            h["side_win"] = side * (PAIR_PAYS[kind] + 1) if side and kind else 0
        if is_blackjack(s["dealer"]):                       # dealer peeks: round ends now
            for h in hands:
                h["result"] = "push" if is_blackjack(h["cards"]) else "dealer_blackjack"
            return self._settle(s, dealer_done=True)
        for h in hands:
            if is_blackjack(h["cards"]):
                h["result"] = "blackjack"
        return self._advance(s)

    def _advance(self, s):
        while s["active"] < len(s["hands"]) and s["hands"][s["active"]].get("result"):
            s["active"] += 1
        if s["active"] >= len(s["hands"]):
            return self._settle(s)
        return s, self.view(s, False), False, 0, 0

    def _settle(self, s, dealer_done=False):
        live = [h for h in s["hands"] if not h.get("result")]
        if live and not dealer_done:
            while hand_value(s["dealer"])[0] < 17:
                s["dealer"].append(s["deck"][s["pos"]])
                s["pos"] += 1
        d = hand_value(s["dealer"])[0]
        payout = 0
        for h in s["hands"]:
            r = h.get("result")
            if r is None:
                p = h["total_cache"] = hand_value(h["cards"])[0]
                r = h["result"] = "win" if d > 21 or p > d else "push" if p == d else "lose"
            payout += {"blackjack": int(h["stake"] * 2.5), "win": h["stake"] * 2, "push": h["stake"],
                       "surrender": h["stake"] // 2}.get(r, 0) + h.get("side_win", 0)
        s["result"] = ",".join(h["result"] for h in s["hands"])
        return s, self.view(s, True), True, payout, 0

    def act(self, s, action, params):
        h = s["hands"][s["active"]]
        if action == "hit":
            h["cards"].append(s["deck"][s["pos"]])
            s["pos"] += 1
            v = hand_value(h["cards"])[0]
            if v > 21:
                h["result"] = "bust"
            elif v == 21:
                h["result"] = None
                s["active"] += 1
                return self._advance_keep(s)
            return self._advance(s) if h.get("result") else (s, self.view(s, False), False, 0, 0)
        if action == "stand":
            s["active"] += 1
            return self._advance_keep(s)
        if action == "double" and len(h["cards"]) == 2:
            h["doubled"], h["stake"] = True, h["stake"] * 2
            h["cards"].append(s["deck"][s["pos"]])
            s["pos"] += 1
            if hand_value(h["cards"])[0] > 21:
                h["result"] = "bust"
            s["active"] += 1
            st, v, done, pay, _ = self._advance_keep(s)
            return st, v, done, pay, h["base"]
        if action == "surrender" and self.SURRENDER and len(h["cards"]) == 2:
            h["result"] = "surrender"
            return self._advance(s)
        raise ComplianceError("invalid_action", f"cannot {action} now")

    def _advance_keep(self, s):
        """Move past hands that are already finished (bust, blackjack, surrendered)."""
        while s["active"] < len(s["hands"]) and s["hands"][s["active"]].get("result"):
            s["active"] += 1
        if s["active"] >= len(s["hands"]):
            return self._settle(s)
        return s, self.view(s, False), False, 0, 0


class PharaohMines(GemMines):
    """Same maths as Gem Mines in an Egyptian tomb: find golden ankhs, avoid the cursed traps."""
    id, name = "pharaoh-mines", "Pharaoh's Tomb Mines"


class HiLo(MultiStepGame):
    """Mob Boss Hi-Lo: a card is shown; guess whether the next is higher-or-equal or lower-or-equal.
    Each right guess multiplies the stake by 97% / chance (cards are drawn with replacement, so the
    chance is exact). Cash out after any right guess; a wrong guess loses the stake."""
    id, name = "mob-hilo", "Mob Boss Hi-Lo"
    EDGE, MAX = 0.97, 40

    @staticmethod
    def rank(c):
        return RANKS.index(c[0]) + 2            # 2..14

    def odds(self, card):
        r = self.rank(card)
        return {"higher": (15 - r) / 13, "lower": (r - 1) / 13}

    def view(self, s, done):
        cur = s["cards"][s["i"]]
        od = self.odds(cur)
        return {"card": cur, "history": s["cards"][:s["i"] + 1], "multiplier": s["mult"], "steps": s["i"],
                "next": {k: int(self.EDGE / p * 100) / 100 for k, p in od.items()}, "chance": od,
                "lost": s.get("lost", False), "actions": [] if done else (["higher", "lower"] + (["cashout"] if s["i"] else []))}

    def start(self, stake, params, seeds):
        rng = stream(*seeds)
        cards = [RANKS[int(next(rng) * 13)] + SUITS[int(next(rng) * 4)] for _ in range(self.MAX + 1)]
        s = {"cards": cards, "i": 0, "mult": 1.0, "stake": stake}
        return s, self.view(s, False), False, 0, 0

    def act(self, s, action, params):
        if action == "cashout":
            if not s["i"]:
                raise ComplianceError("invalid_action", "make at least one guess first")
            return s, self.view(s, True), True, units(s["stake"] * s["mult"]), 0
        if action not in ("higher", "lower"):
            raise ComplianceError("invalid_action", f"cannot {action}")
        cur, nxt = self.rank(s["cards"][s["i"]]), self.rank(s["cards"][s["i"] + 1])
        p = self.odds(s["cards"][s["i"]])[action]
        s["i"] += 1
        ok = nxt >= cur if action == "higher" else nxt <= cur
        if not ok:
            s["lost"] = True
            return s, self.view(s, True), True, 0, 0
        s["mult"] = int(s["mult"] * self.EDGE / p * 100) / 100
        if s["i"] >= self.MAX:
            return s, self.view(s, True), True, units(s["stake"] * s["mult"]), 0
        return s, self.view(s, False), False, 0, 0


MULTI_GAMES = {g.id: g for g in (HiLo(), Blackjack(), VideoPoker(), GemMines(), PharaohMines(),
                                      BlackjackPro("multihand-blackjack", "Multi-Hand Blackjack", 3, False, False),
                                      BlackjackPro("pairs-blackjack", "Pairs & Surrender Blackjack", 1, True, True))}
