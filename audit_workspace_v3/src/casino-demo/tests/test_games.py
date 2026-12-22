"""Unit tests: game fairness and maths."""
from casino.games import RTP, payout_for, roll


def test_roll_is_reproducible_from_revealed_seeds():
    assert roll("server", "client", 7) == roll("server", "client", 7)
    assert 0 <= roll("server", "client", 7) < 100


def test_long_run_rtp_matches_configured_rtp():
    # 200k rounds at target 50: the return must sit within 1 percentage point of 97%.
    stake, n, returned = 1000, 200_000, 0
    for nonce in range(n):
        if roll("rtp-check", "c", nonce) < 50:
            returned += payout_for(stake, 50)
    assert abs(returned / (stake * n) - RTP) < 0.01


def test_roll_distribution_is_uniform_enough():
    buckets = [0] * 10
    for nonce in range(100_000):
        buckets[int(roll("u", "c", nonce) // 10)] += 1
    assert max(buckets) - min(buckets) < 0.06 * 10_000
