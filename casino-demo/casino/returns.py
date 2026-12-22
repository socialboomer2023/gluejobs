"""What every game is designed to pay back (audit FM3-060, FM3-065, FM3-078).

DESIGNED_BP holds, in basis points (9410 = 94.10%), the exact return of every game whose return staff can set: each blitz-engine slot
(full enumeration, tests/test_slot_rtp_exact.py) and the scratch card. The operator's setting is a real return: a game set to 80% has
every pay multiplied by 80% / its designed return. The three shooters need no entry: their hit chance is the setting itself.

OTHER gives (lowest, highest) for the remaining games. Lowest None = depends on how well the player plays, so only "too much" can be
noticed. The hold-and-spin, bingo and sticky-wild slots are measured over 2.4 million rounds, with that measurement's error as range.
Real play needs maths certified by a test laboratory; these figures are for monitoring and documentation.
"""
from __future__ import annotations

DESIGNED_BP = {
    "neon-sevens": 9579, "cherry-express": 9518, "bell-frenzy": 9541, "diamond-dash": 9747, "liberty-bars": 9633,
    "frost-flame": 9577, "clover-blitz": 9661, "starlight-reels": 9508, "gold-rush-7s": 9744, "cash-machine": 9603,
    "lucky-777": 9591, "sleigh-boost": 9602, "prairie-stampede": 9686, "jungle-titan": 9727, "canyon-charge": 9691,
    "outlaw-bounty": 9551, "volt-zone": 9663, "sky-forge": 9709, "bamboo-panda": 9487, "golden-dragon": 9728,
    "cosmic-stars": 9612, "blue-dragon": 9410, "money-rain": 9575, "cosmo-kitty": 9473, "mythic-scrolls": 9629,
    "beach-bash": 9651, "sea-king": 9671, "party-craze": 9611, "mob-kingpin": 9687, "stone-monkey": 9689, "dragon-palace": 9683,
    "cherry-spark-5": 9580, "sunny-orchard-20": 9689, "harvest-moon-30": 9563, "inferno-orchard-40": 9553,
    "fruit-fiesta-100": 9636, "sands-of-the-sphinx": 9487, "sunwing-ascent": 9727, "iron-horse-inferno": 9551,
    "penalty-kings": 9691, "genies-wish-wheel": 9661, "netherworld-throne": 9709, "whisker-syndicate": 9473,
    "midnight-platform": 9663, "coin-storm-frenzy": 9575, "strip-roller-sevens": 9603, "nebula-drift": 9612,
    "gilded-scratch": 9600,
}
OTHER = {
    "dice-over-under": (0.97, 0.97), "coin-flip": (0.97, 0.97), "lucky-wheel": (0.96, 0.96), "fruit-slots": (0.9583, 0.9583),
    "rocket-crash": (0.97, 0.97), "roulette": (0.973, 0.973), "peg-drop": (0.9704, 0.9728),
    "gem-mines": (0.9625, 0.97), "pharaoh-mines": (0.9625, 0.97),              # 97% before rounding down to a cent
    "dragon-throne": (0.9729, 0.9729),                                         # exact
    "abyss-treasure": (0.935, 0.965), "bingo-reels": (0.943, 0.957), "bingo-boost": (0.930, 0.947), "vault-breaker": (0.957, 0.978),
    "solar-scarab": (0.947, 0.961),
    "olympus-gold": (0.941, 1.0),       # 94.1% + the Grand: +2.9% at stakes up to 10.00 with the pool at its start, less above, more as it grows
    "blackjack": (None, 0.998), "multihand-blackjack": (None, 0.998), "pairs-blackjack": (None, 0.998), "video-poker": (None, 0.973),
    "baccarat": (None, 0.9894), "mob-hilo": (None, 0.97),
}
TOLERANCE = 0.005            # pays are rounded down to whole cents; a difference this small is never an alarm


def expected(game_id: str) -> tuple[float | None, float | None]:
    """(lowest, highest) designed return, before any setting by the operator."""
    if game_id in DESIGNED_BP:
        return DESIGNED_BP[game_id] / 10000, DESIGNED_BP[game_id] / 10000
    if game_id in ("reef-blaster", "sky-ace", "koi-catch"):
        return 0.96, 0.96
    return OTHER.get(game_id, (None, None))
