"""Checks of the AWS files without an AWS account.   pip install pytest pyyaml boto3 "moto[s3,ssm]"; python -m pytest aws/tests"""
import json
import re
import subprocess
import sys
from pathlib import Path

import boto3
import pytest
import yaml
from moto import mock_aws

AWS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(AWS / "server"))
import cloud_store as cs          # noqa: E402

NAME = "casino-20261224T041805719091Z.db"


class Loader(yaml.SafeLoader):
    pass


Loader.add_multi_constructor("!", lambda l, tag, n: {tag: l.construct_scalar(n) if isinstance(n, yaml.ScalarNode)
                             else l.construct_sequence(n, deep=True) if isinstance(n, yaml.SequenceNode) else l.construct_mapping(n, deep=True)})
TEMPLATE = (AWS / "windfall-stage1.yaml").read_text()
RES = yaml.load(TEMPLATE, Loader)["Resources"]


@pytest.fixture()
def cloud(monkeypatch):
    for k, v in {"AWS_ACCESS_KEY_ID": "test", "AWS_SECRET_ACCESS_KEY": "test", "AWS_DEFAULT_REGION": "us-east-1", "BACKUP_BUCKET": "wf-test",
                 "WINDFALL_SERVER_ID": "i-0a1"}.items():
        monkeypatch.setenv(k, v)
    with mock_aws():
        boto3.client("s3").create_bucket(Bucket="wf-test")
        yield


def test_nothing_is_open_to_the_internet():
    assert "SecurityGroupIngress" not in RES["Firewall"]["Properties"]
    assert not [n for n, r in RES.items() if r["Type"] == "AWS::EC2::SecurityGroupIngress"]
    assert all(RES["BackupBucket"]["Properties"]["PublicAccessBlockConfiguration"].values())
    assert "--host 127.0.0.1" in (AWS / "server/systemd/windfall.service").read_text()


def test_the_server_can_not_delete_backups_and_its_disk_is_encrypted():
    actions = json.dumps(RES["ServerRole"]["Properties"]["Policies"])
    assert "Delete" not in actions and '"*"' not in actions and "s3:*" not in actions
    assert RES["Server"]["Properties"]["BlockDeviceMappings"][0]["Ebs"]["Encrypted"] is True
    assert RES["BackupBucket"]["DeletionPolicy"] == "Retain"


def test_first_start_script_is_valid_and_reports_a_failure(tmp_path):
    text = RES["Server"]["Properties"]["UserData"]["Fn::Base64"]["Sub"][0]
    out = tmp_path / "signal"
    for a, b in {"${Ready}": f"file://{out}", "${Branch}": "x", "${RepositoryUrl}": "/no/such/place", "${Bucket}": "b", "${AWS::Region}": "us-east-1"}.items():
        text = text.replace(a, b)
    assert "${" not in text
    text = text.replace("/var/log/windfall-install.log", str(tmp_path / "log")).replace("/opt/windfall", str(tmp_path / "opt")) \
               .replace("/tmp/signal.json", str(tmp_path / "s.json")).replace("apt-get", "true").replace("curl -s", "true")
    (tmp_path / "u.sh").write_text(text)
    subprocess.run(["bash", str(tmp_path / "u.sh")], check=True, timeout=60)
    s = json.loads((tmp_path / "s.json").read_text())
    assert s["Status"] == "FAILURE" and "/no/such/place" in s["Reason"] and len(s["Reason"]) <= 900


def test_backup_and_key_come_back_on_another_server(cloud, tmp_path, monkeypatch, capsys):
    (tmp_path / NAME).write_bytes(b"db"); (tmp_path / "ledger.key").write_text("secret-key\n")
    cs.main(["save-key", str(tmp_path / "ledger.key")]); cs.main(["save-key", str(tmp_path / "ledger.key")])
    cs.main(["upload", str(tmp_path / NAME)])
    monkeypatch.setenv("WINDFALL_SERVER_ID", "i-0b2")
    cs.main(["list"])
    obj = f"backups/i-0a1/{NAME}"
    assert obj in capsys.readouterr().out
    cs.main(["fetch", obj, str(tmp_path / "got.db"), str(tmp_path / "got.key")])
    assert (tmp_path / "got.db").read_bytes() == b"db" and (tmp_path / "got.key").read_text() == "secret-key"
    assert (tmp_path / "got.key").stat().st_mode & 0o077 == 0
    p = boto3.client("ssm").get_parameter(Name="/windfall/i-0a1/ledger-key")["Parameter"]
    assert p["Type"] == "SecureString" and p["Value"] != "secret-key"
    assert "ledger" not in str(boto3.client("s3").list_objects_v2(Bucket="wf-test")["Contents"])


def test_a_different_key_never_replaces_the_stored_one(cloud, tmp_path):
    (tmp_path / "a").write_text("one"); (tmp_path / "b").write_text("two")
    cs.main(["save-key", str(tmp_path / "a")])
    with pytest.raises(SystemExit, match="DIFFERENT"):
        cs.main(["save-key", str(tmp_path / "b")])


@pytest.mark.parametrize("name", ["backups/../x", "x.db", "backups/i-0a1/anchors.jsonl", ""])
def test_only_real_backup_names_are_fetched(cloud, tmp_path, name):
    with pytest.raises(SystemExit):
        cs.main(["fetch", name, str(tmp_path / "d"), str(tmp_path / "k")])


def test_no_account_data_in_the_files():
    for f in AWS.rglob("*"):
        if f.is_file() and "__pycache__" not in str(f):
            t = f.read_text(errors="ignore")
            assert not re.search(r"AKIA[0-9A-Z]{16}|arn:aws:iam::\d{12}|BEGIN [A-Z ]*PRIVATE KEY", t), f
