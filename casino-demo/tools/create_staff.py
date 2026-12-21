"""Create a back-office staff account. The password is typed here, at the prompt: never put it in a file or a chat.

    python tools/create_staff.py --username amira --role admin
    python tools/create_staff.py --username ben   --role finance

Roles: viewer < support < finance < admin. Make at least TWO admins: RTP changes and large credits need a
second admin to approve (CASINO_TWO_PERSON=1, the default).
Run it on the server, with the same CASINO_DATA_DIR the casino uses. It also resets a password (--reset) and
can switch an account off (--disable).
"""
import argparse
import getpass
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from casino.compliance import ComplianceError          # noqa: E402
from casino.infra import RealClock                      # noqa: E402
from casino.platform import Platform                    # noqa: E402
from casino.staff import ROLES, _hash                   # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--username", default=None)
    ap.add_argument("--role", choices=ROLES, default="admin")
    ap.add_argument("--enroll-mfa", action="store_true", help="create (or replace) the authenticator secret for --username and print it once")
    ap.add_argument("--reactivate", action="store_true", help="with --reset: also re-enable a disabled account")
    ap.add_argument("--data-dir", default=os.environ.get("CASINO_DATA_DIR", "demo-data"))
    ap.add_argument("--reset", action="store_true", help="set a new password for an existing account")
    ap.add_argument("--disable", action="store_true", help="switch the account off and end its sessions")
    ap.add_argument("--list", action="store_true", help="show the staff accounts in this data folder; exit code 1 if there is no active admin")
    a = ap.parse_args()
    if a.list:
        P = Platform(Path(a.data_dir), clock=RealClock())
        rows = P.conn.execute("SELECT username, role, active FROM staff_users ORDER BY username").fetchall()
        print(f"Data folder: {Path(a.data_dir).resolve()}")
        for r in rows:
            print(f"  {r[0]:<20} {r[1]:<8} {'active' if r[2] else 'DISABLED'}")
        if not rows:
            print("  (no staff accounts)")
        raise SystemExit(0 if any(r[1] == "admin" and r[2] for r in rows) else 1)
    if not a.username:
        a.username = input("Username for the staff account (3+ characters): ").strip()
    if not a.username:
        raise SystemExit("No username given.")
    P = Platform(Path(a.data_dir), clock=RealClock())
    if a.enroll_mfa:
        try:
            m = P.staff.enroll_mfa(a.username)
        except ComplianceError as e:
            raise SystemExit(str(e))
        P.staff.audit(f"os:{getpass.getuser()}", "staff_mfa_enrolled", {"username": a.username.lower()})
        print(f"Authenticator secret for {a.username} (shown once, give it to them privately):\n  {m['secret']}\n  {m['uri']}")
        raise SystemExit(0)
    if a.disable:
        P.staff.set_active(a.username, False)
        P.staff.audit("system", "staff_disabled", {"username": a.username})
        print(f"{a.username} disabled.")
        return
    pw = getpass.getpass("Password (12+ characters): ")
    if pw != getpass.getpass("Again: "):
        raise SystemExit("Passwords differ.")
    try:
        if a.reset:
            import secrets
            if len(pw) < 12:
                raise SystemExit("Password must be 12+ characters.")
            name = a.username.lower()
            row = P.conn.execute("SELECT active FROM staff_users WHERE username=?", (name,)).fetchone()
            if not row:
                raise SystemExit(f"No staff account named {a.username}.")
            if not row["active"] and not a.reactivate:
                raise SystemExit("That account is disabled. Re-run with --reactivate only if you really mean to re-enable it.")
            salt = secrets.token_hex(16)
            P.conn.execute("UPDATE staff_users SET salt=?, pw_hash=?, active=1 WHERE username=?", (salt, _hash(pw, salt), name))
            P.conn.execute("DELETE FROM staff_sessions WHERE username=?", (name,))
            operator = f"os:{getpass.getuser()}"          # who ran the tool on the server, not an anonymous 'system'
            P.staff.audit(operator, "staff_password_reset", {"username": name, "reactivated": not row["active"]})
            print(f"Password for {a.username} reset" + (" and the account re-enabled." if not row["active"] else "."))
        else:
            P.staff.create_user(a.username, pw, a.role)
            print(f"Created {a.role} account {a.username} (saved in {Path(a.data_dir).resolve()}). Staff accounts now: {P.staff.count()}. Sign in at /backoffice")
    except ComplianceError as e:
        raise SystemExit(str(e))


if __name__ == "__main__":
    main()
