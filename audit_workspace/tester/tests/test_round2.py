"""Round-2 additions (new TS-037..)"""
import pytest
from conftest import mk_client, signup, key, staff, Platform, Config


def test_ts037_ui_default_client_seed_gives_identical_streams(realseed):
    """The shipped UI never sends client_seed; API default is 'demo' for EVERY player => same outcomes per nonce for all UI players."""
    P = realseed
    c = mk_client(P)
    ha, pa = signup(c, "uia", jur="US-SWEEPS", state="TX")
    hb, pb = signup(c, "uib", jur="US-SWEEPS", state="TX")
    ra = [c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}, "coin": "GC"}, headers=ha).json() for _ in range(20)]
    rb = [c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}, "coin": "GC"}, headers=hb).json() for _ in range(20)]
    assert [r["client_seed"] for r in ra] == ["demo"] * 20
    assert [r["outcome"]["side"] for r in ra] == [r["outcome"]["side"] for r in rb], "two independent players got different streams"


def test_ts037_html_never_sends_client_seed():
    html = open("casino/web/index.html", encoding="utf8").read()
    assert "client_seed" not in html
