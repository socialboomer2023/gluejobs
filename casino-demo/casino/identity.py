"""Recognising the same person behind a second sign-up (audit FM3-005, FM3-046).

This compares what the player typed: name and date of birth. It stops the same person from simply signing up again after an exclusion
or for a second bonus. It cannot see through a false name or date of birth: that needs the identity vendor, whose stable person
reference should then be compared here first.
"""
from __future__ import annotations

import difflib


def _key(name: str) -> str:
    from .compliance import _name_key
    return _name_key(name)


def name_parts(name: str) -> list[str]:
    return sorted(_key(name).split())


def same_name(a: str, b: str, exact: bool = False) -> bool:
    """Same words in any order, an extra middle name or initial, or (unless `exact`) a small spelling difference."""
    x, y = name_parts(a), name_parts(b)
    if not x or not y:
        return False
    if x == y or "".join(_key(a).split()) == "".join(_key(b).split()):        # also where only the spaces differ
        return True
    long_x, long_y = {w for w in x if len(w) > 1}, {w for w in y if len(w) > 1}
    if min(len(long_x), len(long_y)) >= 2 and (long_x <= long_y or long_y <= long_x):
        return True
    return not exact and len(x) == len(y) and all(difflib.SequenceMatcher(None, p, q).ratio() >= 0.75 for p, q in zip(x, y)) \
        and difflib.SequenceMatcher(None, " ".join(x), " ".join(y)).ratio() >= 0.88


def accounts_of(conn, name: str, dob: str) -> list[dict]:
    """Existing accounts of what is probably the same person: same date of birth and a matching name."""
    return [dict(r) for r in conn.execute("SELECT * FROM players WHERE dob=?", (dob,)).fetchall() if same_name(name, r["name"])]
