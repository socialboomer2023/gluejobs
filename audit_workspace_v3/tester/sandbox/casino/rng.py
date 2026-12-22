"""The ONE place where provably-fair randomness is derived (audit FM2-001).

Every game, and every extra derivation inside a game (the slot "boost" wheel), hashes a message built by `message()`:

    v2 | <purpose> | <len>:<entropy> | <nonce> [| <block>]

- `purpose` comes from a fixed list and never contains '|', so different uses can never produce the same message;
- the entropy (player id + client seed) is length-prefixed, so no value a player chooses can shift the field boundaries;
- nonce and block are plain integers.

The mapping from (purpose, entropy, nonce, block) to the message is injective, which `tests/test_audit_fixes.py` checks by
property test. Before this module, floats() hashed "<entropy>:<nonce>" and stream() hashed "<entropy>:<nonce>:<block>", so a
client seed containing ':' made an earlier round's result reveal a later round's randomness.
"""
from __future__ import annotations

import hashlib
import hmac
import re

PURPOSES = ("floats", "roll", "stream", "boost")
CLIENT_SEED_RE = re.compile(r"[A-Za-z0-9_-]{0,64}")          # secondary defence; the encoding above is the real fix


def message(purpose: str, entropy: str, nonce: int, block: int | None = None) -> bytes:
    if purpose not in PURPOSES:
        raise ValueError(f"unknown RNG purpose {purpose!r}")
    e = str(entropy)
    parts = ["v2", purpose, f"{len(e)}:{e}", str(int(nonce))]
    if block is not None:
        parts.append(str(int(block)))
    return "|".join(parts).encode()


def digest(server_seed: str, purpose: str, entropy: str, nonce: int, block: int | None = None) -> str:
    return hmac.new(server_seed.encode(), message(purpose, entropy, nonce, block), hashlib.sha256).hexdigest()


def floats_from(hexdigest: str) -> list[float]:
    return [int(hexdigest[i:i + 8], 16) / 2**32 for i in range(0, 64, 8)]
