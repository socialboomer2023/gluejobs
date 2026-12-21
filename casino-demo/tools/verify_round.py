"""Independent verifier for a provably-fair round (audit FM2-018). It uses only the standard library and re-implements the
PUBLISHED formula (see /api/fairness and casino/rng.py), so a player or auditor can check a round without trusting our code.

    python tools/verify_round.py --seed <revealed server seed> --player-id <id> --client-seed <seed> --nonce N --purpose floats
    python tools/verify_round.py ... --purpose stream --count 20     # first 20 numbers of a slot / table-game round

purposes: floats (coin flip, wheel, crash, fruit slots), roll (dice), stream (slots, roulette, cards, mines ...), boost (slot boost wheel).
The server seed is only revealed after a seed rotation; before that, only its SHA-256 hash is public.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac


def digest(seed: str, purpose: str, entropy: str, nonce: int, block: int | None = None) -> str:
    parts = ["v2", purpose, f"{len(entropy)}:{entropy}", str(nonce)] + ([] if block is None else [str(block)])
    return hmac.new(seed.encode(), "|".join(parts).encode(), hashlib.sha256).hexdigest()


def floats(hexd: str) -> list[float]:
    return [int(hexd[i:i + 8], 16) / 2**32 for i in range(0, 64, 8)]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seed", required=True, help="the revealed server seed")
    ap.add_argument("--player-id", required=True)
    ap.add_argument("--client-seed", required=True)
    ap.add_argument("--nonce", type=int, required=True)
    ap.add_argument("--purpose", choices=("floats", "roll", "stream", "boost"), default="floats")
    ap.add_argument("--count", type=int, default=8, help="how many numbers to print (stream/boost)")
    a = ap.parse_args()
    print("seed hash:", hashlib.sha256(a.seed.encode()).hexdigest(), "(must equal the hash published before the round)")
    entropy = f"{len(a.player_id)}:{a.player_id}|{a.client_seed}"
    if a.purpose == "roll":
        print("roll:", (int(digest(a.seed, "roll", entropy, a.nonce)[:8], 16) % 10000) / 100)
    elif a.purpose == "floats":
        print("floats:", floats(digest(a.seed, "floats", entropy, a.nonce)))
    else:
        out, block = [], 0
        while len(out) < a.count:
            out += floats(digest(a.seed, a.purpose, entropy, a.nonce, block))
            block += 1
        print(f"{a.purpose}:", out[:a.count])


if __name__ == "__main__":
    main()
