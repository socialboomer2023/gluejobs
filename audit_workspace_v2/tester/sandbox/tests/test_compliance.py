"""Unit tests: KYC, geolocation, responsible gaming and AML rules."""
import pytest

from casino.compliance import ComplianceError


def test_underage_by_jurisdiction(platform):
    # 19 years old on 2026-01-01: allowed in JUR-A (18+), rejected in JUR-B (21+)
    a = platform.register("Teen A", "2006-06-01", "AA", "JUR-A")
    b = platform.register("Teen B", "2006-06-01", "BB", "JUR-B")
    assert a["kyc_status"] == "verified"
    assert (b["kyc_status"], b["kyc_reason"]) == ("rejected", "underage")


def test_sanctions_match_is_rejected_and_cannot_deposit(platform):
    p = platform.register("Olga Blocked", "1970-01-01", "AA", "JUR-A")
    assert p["kyc_reason"] == "sanctions_match"
    with pytest.raises(ComplianceError, match="kyc_not_verified"):
        platform.payments.deposit(p["player_id"], 1000, "tok_visa", "AA", "k")


def test_geo_block(platform):
    pid = platform.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    with pytest.raises(ComplianceError, match="geo_blocked"):
        platform.payments.deposit(pid, 1000, "tok_visa", "BB", "k")


def test_limit_decrease_is_immediate_increase_waits_for_cooling_off(platform):
    pid = platform.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    platform.players.set_deposit_limit(pid, 2000)
    platform.payments.deposit(pid, 2000, "tok_visa", "AA", "k1")
    with pytest.raises(ComplianceError, match="deposit_limit_exceeded"):
        platform.payments.deposit(pid, 1, "tok_visa", "AA", "k2")
    platform.players.set_deposit_limit(pid, 10_000)
    platform.clock.advance(hours=23)  # still inside JUR-A's 24h cooling-off
    assert platform.players.get(pid)["daily_deposit_limit"] == 2000
    platform.clock.advance(hours=2)
    assert platform.players.get(pid)["daily_deposit_limit"] == 10_000


def test_self_exclusion_blocks_play_and_deposits(platform):
    pid = platform.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    platform.payments.deposit(pid, 5000, "tok_visa", "AA", "k1")
    platform.players.self_exclude(pid, 30)
    with pytest.raises(ComplianceError, match="self_excluded"):
        platform.games.play(pid, 100, 50, "AA")
    with pytest.raises(ComplianceError, match="self_excluded"):
        platform.payments.deposit(pid, 100, "tok_visa", "AA", "k2")


def test_withdrawal_after_low_wagering_is_held_and_funds_ring_fenced(platform):
    pid = platform.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    platform.payments.deposit(pid, 10_000, "tok_visa", "AA", "k1")
    w = platform.payments.request_withdrawal(pid, 9_000, "AA", "w1")
    assert w["status"] == "held"
    assert platform.wallet.player_balance(pid) == 1_000           # can no longer be wagered
    assert platform.wallet.balance(f"player:{pid}:pending_withdrawal") == 9_000
    platform.payments.review_withdrawal(w["payment_id"], approve=False)
    assert platform.wallet.player_balance(pid) == 10_000


def test_large_deposit_opens_aml_case(platform):
    pid = platform.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    platform.players.set_deposit_limit(pid, 1_000_000)
    platform.clock.advance(hours=25)
    platform.payments.deposit(pid, 250_000, "tok_visa", "AA", "k1")
    assert [c["rule"] for c in platform.players.open_cases(pid)] == ["large_deposit"]
