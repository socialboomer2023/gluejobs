# Back office: operations

`services/backoffice` is for operators: accounts and roles of their own, players at a glance, money movements that take two people, and an audit trail. It shares nothing with the realm of the players: another database, another key, another origin. Design: decisions 9 to 12 in `docs/superpowers/plans/2026-12-29-gateway-cashier-backoffice-web.md`.

**Do not put it on the internet.** Behind a VPN or an access proxy, on a host name of its own.

## The first operator

There is no default account. The first is made on the command line by somebody with access to the database and to `ADMIN_SEAL_KEY`:

```
NODE_ENV=production DATABASE_URL=... ADMIN_SEAL_KEY=... node --import tsx services/backoffice/src/cli.ts create --username maria.s --role superadmin
```

It asks for the password twice without showing it; for automation it reads `ADMIN_BOOTSTRAP_PASSWORD`. It prints a QR code and an `otpauth://` address for an app, once. On the development stack: `npm run admin:create -- --username maria.s --role superadmin --role finance`.

Make **two** superadmins this way, for two people who each type their own password and scan their own QR code. The console refuses to let one superadmin make the second: they would hold both. With one of them unavailable, or against one who has gone bad, use the command line (below).

## Roles

Roles and permissions are rows (`roles`, `role_permissions`), read with every request. An operator can have several.

| | superadmin | finance | risk | support | viewer |
|---|---|---|---|---|---|
| See players | x | x | x | x | x |
| Block, suspend, reactivate | | | x | x | |
| Set limits of a player | | | | x | |
| Ask for adjustments and refunds, and approve those of others | | x | | | |
| See requests | x | x | x | | x |
| Manage operators | x | | | | |
| Audit trail | x | | x | | |

A superadmin cannot move money, on purpose. Whoever is given both roles can; think twice outside development. Nobody can give a role that ranks above their own, change their own account, or remove the last superadmin.

### What takes two superadmins

A role is **sensitive** if it holds a permission `adjustment.*` or `refund.*`, `admin.manage` or `admin.approve`. It is the permissions that count and not the name of the role. Another superadmin has to approve, under Requests:

- a new operator with a sensitive role, and new sensitive permissions for an operator who is there,
- a new login for an operator with a sensitive role, and enabling one again,
- everything else that concerns a superadmin.

Nobody approves new sensitive permissions for themselves. Taking roles away and disabling an operator who is not a superadmin takes one person: it must be quick. **With one superadmin only, the console refuses what is sensitive** (`second_superadmin_required`). Somebody with access to the server does it then, on record as `cli:<user>@<host>`:

```
... cli.ts reset-credentials --username maria.s
... cli.ts set-roles --username maria.s --role finance
... cli.ts enable --username maria.s
```

On the development stack `npm run admin:reset-credentials`, `admin:set-roles` and `admin:enable`. There, with `ALLOW_SELF_APPROVAL=true`, one superadmin may go on alone; the entry in the trail then has `withoutSecondPerson: true`.

Whoever has access to the server and `ADMIN_SEAL_KEY` can therefore make operators alone. Give that access to few people, not to superadmins, and look at the `cli:` entries of the trail regularly.

### The first login

Nobody but the operator learns their password or second factor. A new operator, one with a new login ("New login" in the console: lost phone, lost password), and one who is given sensitive permissions for the first time gets a **code**. It is good for 72 hours, once, and cannot log in: with it the operator chooses a password and adds the key to their app, under "First login" on the login page.

When two superadmins decide, each of them is shown **one half**: the maker with the request, the approver with the approval. Neither can use the account; the operator needs both. Hand the halves over in person or on a channel where you know who reads it. If an operator says that their code does not work, somebody else may have used it: disable the account and look for `admin_activated` in the trail. A half that is lost cannot be shown again: ask for a new login.

## Sessions

Password, then a code (RFC 6238, each works once). 15 minutes without use or 8 hours end a session. 5 wrong attempts make an account wait for 1 minute, doubling up to an hour; 20 per address and hour, where an IPv6 network (/64) is one address. The page keeps its token in memory only: loading it again means logging in again.

## Adjustments

A manual credit or debit. It is **not a deposit**: ledger kind `adjustment`, against the account `house:adjustments`. It counts towards no limit, wager or loss of the player, in either direction, and the player's statement calls it "Adjustment by the operator".

1. An operator with `finance` asks: amount, direction, a reason from the list, a note. No personal data in the note: it stays in the audit trail for ever.
2. It is approved at once, and marked so, while the total of this operator, currency and day (UTC) is below `autoApproveBelow`: this amount, everything else that was approved at once, and everything that still waits, credits and debits together. A large amount in small parts therefore waits too. From there on another person with `finance` has to approve it within 7 days.
3. It is posted under `adjustment:<request id>`, once, however often anything is repeated.

- **Cap:** one operator can ask for at most `dailyCapPerAdmin` per currency and day (UTC), credits and debits together, waiting requests included.
- **The maker must still be allowed to ask** when somebody approves. If they have been disabled or have lost the role, the request can only be rejected.
- **Blocked, suspended or excluded players:** a credit needs a reason for the exception, or is refused altogether (`ALLOW_CREDIT_OVERRIDE=false`). The status counts as it is at the approval. Debits are always possible.
- **A debit cannot make a balance negative.** The ledger refuses it, and there is no setting for it.

| State | |
|---|---|
| `PENDING` | Waits for a decision |
| `APPROVED` | Decided, being posted. If it stays like this, the ledger or the cashier does not answer; the worker goes on trying |
| `EXECUTED` | Posted |
| `FAILED` | Refused for good, see `failure`, for example `insufficient_funds` |
| `REJECTED`, `EXPIRED` | Nothing happened |

What the house account has given and taken: `GET /v1/balances/<currency>/house:adjustments` at the ledger. Compare it regularly with the requests:

```sql
select currency, sum(case direction when 'credit' then amount else -amount end) from requests where kind = 'adjustment' and state = 'EXECUTED' group by 1;
```

## Settings

Besides the [common ones](gateway-operations.md#settings-of-every-service):

| Variable | Default | |
|---|---|---|
| `ADMIN_JWT_KEY` | required | Not that of the gateway |
| `ADMIN_SEAL_KEY` | required | 64 hexadecimal digits. Lost: every second factor must be set up again |
| `ADMIN_2FA` | `required` | `optional` **dev** |
| `ALLOW_SELF_APPROVAL` | `false` | `true` **dev**. Such approvals are marked `selfApproved` |
| `ALLOW_CREDIT_OVERRIDE` | `true` | |
| `ADJUSTMENT_CURRENCIES` | none | `{"EUR":{"autoApproveBelow":"5000","dailyCapPerAdmin":"100000"}}`, minor units. Not named: no adjustments |
| `ADJUSTMENT_REASONS` | a short list | `[{"code":"goodwill","label":"Goodwill"}]` |
| `ALLOWED_ORIGINS`, `TRUSTED_PROXIES` | required, 0 | A wrong number of proxies puts wrong addresses into the audit trail |
| `PLAYER_URL` ... `CASHIER_URL`, `GATEWAY_INTERNAL_URL` | required | |
| `INTERNAL_PORT` | none | A second listener with the [metrics](gateway-operations.md#metrics), for services only. **Never publish it.** Without it there are none |

## Audit trail

`admin_audit` holds logins and failed logins, refusals for lack of rights, every search for players, every look at a player, every request and decision, and every change to operators, with person, address, request id, before and after. It is written in the transaction of the change; for changes that other services make (status, limits) there is one entry before and one after.

A **search** is recorded with its kind (name, e-mail, player id), its length, the players that it showed, and a keyed hash of the text: the same search has the same value, but nobody can read it. The key is made of `ADMIN_SEAL_KEY`.

**Guessing does not fill the trail.** Per hour it takes 20 entries for unknown names together, and 3 for each operator who has to wait after too many attempts. The rest is counted, and an hour later one entry `login_failed_sum` says how many there were. A large number there is an attack: the log of the proxy has the addresses.

A user name that nobody has is recorded as `unknown` and never as it was typed: people type passwords into the wrong field. Versions before 2026-12-30 wrote it down. Those entries (`login_failed` without an `actor_id`) cannot be removed without breaking the chain; in a development database that matters, start over with `npm run dev:reset`. Only development databases should have such entries.

Check the chain every day: `cli.ts verify-audit` (exit code 1 if it is broken), `npm run admin:verify-audit`, or "Check the chain" in the console.

**If it is broken:** change nothing. Take a copy of the database, find the first broken entry (`brokenAt`), compare with a backup. The service itself cannot change entries, so somebody has had direct access.

The chain has no secret. The owner of the database can write it anew from the beginning without this check noticing. Copy `admin_audit_head` regularly to a place that this owner cannot change; nothing does that yet.

## Incidents

- **An operator's login is stolen:** disable the account (ends the sessions at once); `select * from admin_audit where actor_id = '...' order by seq desc`; their waiting requests can no longer be approved, reject them; take back what was executed with adjustments in the other direction.
- **A wrong credit:** a debit with the reason `duplicate` or `technical_error`. Nothing is ever deleted.
- **A winning that the engine could not pay** ([game engine runbook](rgs-operations.md)): an adjustment with the reason `unpaid_win` and the bet id in the note. The round stays open in the engine all the same.

## Not ready for production

No alarms for unusual patterns (small credits to many players, day after day), no regular review of rights, no single sign-on, no hardware keys, no export for a regulator, no archive. The values of the development stack (100.00 without a second person, 10 000.00 a day) are placeholders.
