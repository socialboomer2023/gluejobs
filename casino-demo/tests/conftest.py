import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


@pytest.fixture(scope="session")
def spark():
    from etl.common import get_spark

    s = get_spark("casino-tests")
    s.sparkContext.setLogLevel("ERROR")
    yield s
    s.stop()


@pytest.fixture
def platform(tmp_path):
    from casino.platform import Config, Platform

    # two_person off here so single-user tests can use staff powers; tests of the approval flow turn it on
    return Platform(tmp_path, server_seed="unit-test-seed", config=Config(two_person=False))


def staff_headers(obj, role="admin", username=None):
    """Create a staff account directly and return its Authorization header. `obj` is a Platform or TestClient."""
    plat = getattr(getattr(obj, "app", None), "state", None)
    plat = plat.platform if plat is not None and hasattr(plat, "platform") else obj
    username = username or f"staff-{role}"
    try:
        plat.staff.create_user(username, "a-long-staff-password", role)
    except Exception:
        pass
    return {"Authorization": "Bearer " + plat.staff.login(username, "a-long-staff-password")["token"]}
