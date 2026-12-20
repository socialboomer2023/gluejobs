"""Money arithmetic helpers. Amounts are integers in minor units (cents).

Multipliers in the paytables are written as decimals (1.2, 2.5, 8.1). Multiplying an integer stake by a
float and truncating can be one cent short (100 * 1.15 = 114.99999999999999 -> 114). These helpers do
the multiplication exactly, and round DOWN to a whole minor unit (the usual house convention).
"""
from __future__ import annotations

from decimal import ROUND_FLOOR, Decimal


def scale(stake: int, mult) -> int:
    """stake x multiplier, exact for any multiplier written with up to 6 decimals, floored to whole cents."""
    return int((Decimal(stake) * Decimal(str(mult))).to_integral_value(rounding=ROUND_FLOOR))


def units(x: float) -> int:
    """Floor an accumulated float amount, ignoring float noise (2.9999999999 counts as 3)."""
    return int(Decimal(repr(round(x, 6))).to_integral_value(rounding=ROUND_FLOOR))
