"""Create a back-office staff account. The password is typed here, at the prompt: never put it in a file or a chat.

    python tools/create_staff.py --username amira --role admin
    python tools/create_staff.py --username ben   --role admin        (production needs two admins)
    python tools/create_staff.py --username carla --role finance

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


def open_platform(data_dir: str) -> Platform:
    try:
        return Platform(Path(data_dir), clock=RealClock())
    except SystemExit as e:                       # signed records missing or wrong key: exit code 3, so a launcher can tell it from "no admin"
        print(e, file=sys.stderr)
        raise SystemExit(3)


def enroll_missing(P) -> int:
    """Set up an authenticator app for every active staff account without one. Returns the number still missing."""
    for name in P.staff.without_mfa():
        m = P.staff.enroll_mfa(name)
        key = " ".join(m["secret"][i:i + 4] for i in range(0, len(m["secret"]), 4))
        print(f"\nTwo-factor sign-in for staff account: {name}\n"
              "  1. On your phone open an authenticator app (Google Authenticator, Microsoft Authenticator, Authy...).\n"
              "  2. Add an account and choose to type the key yourself (\"Enter a setup key\"). Type of key: time based.\n"
              f"  3. Account name: {name}. Key (shown only now):\n\n     {key}\n", flush=True)
        for attempt in range(3):
            try:
                code = input("  4. Type the 6-digit code the app shows now: ").replace(" ", "")
            except EOFError:
                break
            if P.staff.confirm_mfa(name, code):
                P.staff.audit(f"os:{getpass.getuser()}", "staff_mfa_enrolled", {"username": name})
                print(f"  Done: {name} now signs in with the password and a code from the app.")
                break
            print("  That code does not match. Wait for the next one; the phone's clock must be set automatically.")
        if name in P.staff.without_mfa() or not P.conn.execute(
                "SELECT totp_last FROM staff_users WHERE username=?", (name,)).fetchone()[0]:
            P.staff.clear_mfa(name)                 # nobody confirmed it: do not leave the account locked
            print(f"  Not set up: {name}. Start again when you have the phone at hand.")
    return P.staff.count_without_mfa()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--username", default=None)
    ap.add_argument("--role", choices=ROLES, default="admin")
    ap.add_argument("--enroll-mfa", action="store_true", help="create (or replace) the authenticator secret for --username and print it once")
    ap.add_argument("--enroll-missing", action="store_true", help="set up two-factor sign-in, step by step, for every active account without it")
    ap.add_argument("--reactivate", action="store_true", help="with --reset: also re-enable a disabled account")
    ap.add_argument("--data-dir", default=os.environ.get("CASINO_DATA_DIR", "demo-data"))
    ap.add_argument("--reset", action="store_true", help="set a new password for an existing account")
    ap.add_argument("--disable", action="store_true", help="switch the account off and end its sessions")
    ap.add_argument("--list", action="store_true", help="show the staff accounts in this data folder; exit code 1 if there is no active admin")
    a = ap.parse_args()
    if a.enroll_missing:
        left = enroll_missing(open_platform(a.data_dir))
        raise SystemExit(1 if left else 0)
    if a.list:
        P = open_platform(a.data_dir)
        rows = P.conn.execute("SELECT username, role, active, totp_secret IS NOT NULL FROM staff_users ORDER BY username").fetchall()
        print(f"Data folder: {Path(a.data_dir).resolve()}")
        for r in rows:
            print(f"  {r[0]:<20} {r[1]:<8} {'active' if r[2] else 'DISABLED':<9} {'two-factor on' if r[3] else 'NO two-factor'}")
        if not rows:
            print("  (no staff accounts)")
        raise SystemExit(0 if any(r[1] == "admin" and r[2] for r in rows) else 1)
    if not a.username:
        a.username = input("Username for the staff account (3+ characters): ").strip()
    if not a.username:
        raise SystemExit("No username given.")
    P = open_platform(a.data_dir)
    if a.enroll_mfa:
        try:
            m = P.staff.enroll_mfa(a.username)
        except ComplianceError as e:
            raise SystemExit(str(e))
        P.staff.audit(f"os:{getpass.getuser()}", "staff_mfa_enrolled", {"username": a.username.lower()})
        print(f"Authenticator secret for {a.username} (shown once, give it to them privately):\n  {m['secret']}\n  {m['uri']}")
        raise SystemExit(0)
    if a.disable:
        admins = [r[0] for r in P.conn.execute("SELECT username FROM staff_users WHERE role='admin' AND active=1").fetchall()]
        if admins == [a.username.lower()]:
            raise SystemExit(f"{a.username} is the last active admin: nobody could approve anything any more. Create another admin first.")
        P.staff.set_active(a.username, False)
        P.staff.audit("system", "staff_disabled", {"username": a.username})
        print(f"{a.username} disabled.")
        return
    pw = getpass.getpass("Password (12+ characters): ")
    if pw != getpass.getpass("Again: "):
        raise SystemExit("Passwords differ.")
    try:
        if a.reset:
            if len(pw) < 12:
                raise SystemExit("Password must be 12+ characters.")
            name = a.username.lower()
            row = P.conn.execute("SELECT active FROM staff_users WHERE username=?", (name,)).fetchone()
            if not row:
                raise SystemExit(f"No staff account named {a.username}.")
            if not row["active"] and not a.reactivate:
                raise SystemExit("That account is disabled. Re-run with --reactivate only if you really mean to re-enable it.")
            P.staff.reset_password(name, pw)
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
