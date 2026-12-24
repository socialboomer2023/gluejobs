#!/bin/bash
# Installs the WINDFALL casino on a fresh Ubuntu 24.04 server. Run as root by the CloudFormation template.
# It does not start the casino: the owner first creates the admin account with "sudo casino setup".
set -euo pipefail
: "${BACKUP_BUCKET:?name of the backup bucket}" "${AWS_REGION:?AWS region}"
HERE=$(cd "$(dirname "$0")" && pwd)
CODE=$(cd "$HERE/../.." && pwd)
export DEBIAN_FRONTEND=noninteractive

apt-get install -y -q python3-venv openjdk-21-jre-headless curl
id windfall >/dev/null 2>&1 || useradd --system --home-dir /var/lib/windfall --shell /usr/sbin/nologin windfall
install -d -o windfall -g windfall -m 700 /var/lib/windfall
install -d -o root -g root -m 700 /var/backups/windfall
install -d -m 755 /etc/windfall

# The reports (Spark) need more memory than a small server has: add 3 GB of swap.
if [ ! -e /swapfile ] && [ -z "${SKIP_SWAP:-}" ]; then
  fallocate -l 3G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

python3 -m venv /opt/windfall/venv
/opt/windfall/venv/bin/python -m pip install -q --no-cache-dir -r "$CODE/casino-demo/requirements.lock.txt"
python3 -m venv /opt/windfall/cloudvenv
/opt/windfall/cloudvenv/bin/python -m pip install -q --no-cache-dir -r "$HERE/requirements.txt"

# Same rules as run_trial.bat: production rules, with the stand-ins confirmed for a closed trial without money or prizes.
cat > /etc/windfall/casino.env <<EOF
CASINO_ENV=prod
CASINO_DATA_DIR=/var/lib/windfall
CASINO_ALLOW_MOCK_PSP=1
CASINO_ALLOW_MOCK_KYC=1
CASINO_ALLOW_NO_GEO=1
CASINO_ACCEPT_SINGLE_ADMIN=1
PYTHONDONTWRITEBYTECODE=1
EOF
cat > /etc/windfall/cloud.env <<EOF
BACKUP_BUCKET=$BACKUP_BUCKET
AWS_DEFAULT_REGION=$AWS_REGION
EOF
chmod 644 /etc/windfall/*.env

install -m 644 "$HERE"/systemd/*.service "$HERE"/systemd/*.timer /etc/systemd/system/
ln -sf "$HERE/casino" /usr/local/bin/casino
chmod 755 "$HERE/casino"
systemctl daemon-reload
echo "Installed. Next: sudo casino setup"
