import sys, uuid
from pathlib import Path
import pytest
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

from casino.api import create_app          # noqa: E402
from casino.platform import Config, Platform   # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


@pytest.fixture
def P(tmp_path):
    return Platform(tmp_path, server_seed="audit-seed", config=Config(two_person=False))


@pytest.fixture
def P2p(tmp_path):
    """two-person approval ON (the default config)"""
    return Platform(tmp_path, server_seed="audit-seed", config=Config(two_person=True))


@pytest.fixture
def realseed(tmp_path):
    return Platform(tmp_path, config=Config(two_person=True))


def mk_client(plat):
    return TestClient(create_app(plat), raise_server_exceptions=False)


def staff(plat, role="admin", name=None):
    name = name or f"staff-{role}"
    try:
        plat.staff.create_user(name, "a-long-staff-password", role)
    except Exception:
        pass
    return {"Authorization": "Bearer " + plat.staff.login(name, "a-long-staff-password")["token"]}


def signup(c, name="alice", dob="1990-01-01", jur="JUR-A", state=None, nm=None):
    body = {"username": name, "password": "correct-horse", "name": nm or name.title(), "dob": dob, "jurisdiction": jur}
    if state:
        body["state"] = state
    r = c.post("/api/signup", json=body)
    assert r.status_code == 201, r.text
    return {"Authorization": "Bearer " + r.json()["token"]}, r.json()["player"]["player_id"]


def key():
    return str(uuid.uuid4())
