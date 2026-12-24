"""Backups in S3 and the ledger key in the SSM Parameter Store. Used by the "casino" command, as root.

    cloud_store.py save-key KEYFILE          store the key (encrypted) under the name of this server
    cloud_store.py upload FILE...            put files below backups/<server>/
    cloud_store.py list                      show the backups, newest first
    cloud_store.py fetch OBJECT DEST KEYDEST download one backup, and the ledger key that belongs to it

The key never goes into the bucket: somebody who can read the backups cannot sign with it.
"""
import os
import re
import sys
import urllib.request
from pathlib import Path

import boto3
from botocore.exceptions import ClientError

BACKUP = re.compile(r"backups/(i-[0-9a-f]+)/casino-[0-9TZ]+\.db")


def server_id() -> str:
    if os.environ.get("WINDFALL_SERVER_ID"):            # tests
        return os.environ["WINDFALL_SERVER_ID"]
    base = "http://169.254.169.254/latest/"
    ask = urllib.request.Request(base + "api/token", method="PUT", headers={"X-aws-ec2-metadata-token-ttl-seconds": "60"})
    token = urllib.request.urlopen(ask, timeout=5).read().decode()
    ask = urllib.request.Request(base + "meta-data/instance-id", headers={"X-aws-ec2-metadata-token": token})
    return urllib.request.urlopen(ask, timeout=5).read().decode()


def key_name(server: str) -> str:
    return f"/windfall/{server}/ledger-key"


def save_key(path: str) -> None:
    key, name, ssm = Path(path).read_text().strip(), key_name(server_id()), boto3.client("ssm")
    try:
        ssm.put_parameter(Name=name, Value=key, Type="SecureString", Overwrite=False,
                          Description="Signs the ledger of the WINDFALL casino. Without it the backups are useless.")
        print(f"The ledger key is stored safely as {name}.")
    except ssm.exceptions.ParameterAlreadyExists:
        if ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"] != key:
            raise SystemExit(f"STOP: {name} holds a DIFFERENT key than {path}. Nothing was changed. Ask for help before going on.")


def upload(files: list[str]) -> None:
    s3, bucket, server = boto3.client("s3"), os.environ["BACKUP_BUCKET"], server_id()
    for f in files:
        s3.upload_file(f, bucket, f"backups/{server}/{Path(f).name}")
        print(f"Saved in S3: backups/{server}/{Path(f).name}")


def listing() -> None:
    pages = boto3.client("s3").get_paginator("list_objects_v2").paginate(Bucket=os.environ["BACKUP_BUCKET"], Prefix="backups/")
    found = [o for p in pages for o in p.get("Contents", []) if BACKUP.fullmatch(o["Key"])]
    for o in sorted(found, key=lambda o: o["LastModified"], reverse=True):
        print(f"{o['LastModified']:%Y-%m-%d %H:%M} UTC  {o['Size'] / 1e6:8.1f} MB  {o['Key']}")
    if not found:
        print("No backups yet.")


def fetch(obj: str, dest: str, key_dest: str) -> None:
    m = BACKUP.fullmatch(obj)
    if not m:
        raise SystemExit('That is not the name of a backup. Copy it from "sudo casino backups", it starts with backups/')
    boto3.client("s3").download_file(os.environ["BACKUP_BUCKET"], obj, dest)
    key = boto3.client("ssm").get_parameter(Name=key_name(m[1]), WithDecryption=True)["Parameter"]["Value"]
    fd = os.open(key_dest, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(key)


def main(argv: list[str]) -> None:
    if len(argv) == 2 and argv[0] == "save-key":
        save_key(argv[1])
    elif len(argv) >= 2 and argv[0] == "upload":
        upload(argv[1:])
    elif argv == ["list"]:
        listing()
    elif len(argv) == 4 and argv[0] == "fetch":
        fetch(*argv[1:])
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (ClientError, OSError) as e:
        raise SystemExit(f"AWS did not accept this: {e}")
