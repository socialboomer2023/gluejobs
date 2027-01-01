# Run everything on a Windows laptop

> **How far this is proven:** the workflow [windows-smoke.yml](../../.github/workflows/windows-smoke.yml) runs the commands of this page on Windows. It was green for commit `054f8a3`: start, demo data, smoke test, a second start, `admin:create` in PowerShell 7, reset, and a part of the tests, with PostgreSQL 17.12. For the version that you have, look at its latest run. **Nobody has run on Windows yet:** the way with Docker Desktop, the `winget` commands, Windows PowerShell 5.1, Ctrl+C and closing the window, the pages in a browser, and typing a password at the prompt.

You get the site for players, the admin console, and all services behind them, on your machine only, with money that is worth nothing.

## 1. What you need

| | Why | How (PowerShell) |
|---|---|---|
| Windows 10 or 11, 8 GB memory | | |
| Node.js 22 LTS | runs everything | `winget install OpenJS.NodeJS.LTS` (check: `node --version` says v22 or later) |
| Git | gets the code | `winget install Git.Git` |
| **One of these two** | the database | |
| a) Docker Desktop with WSL 2 | starts PostgreSQL for you | `winget install Docker.DockerDesktop`, then restart Windows and start Docker Desktop |
| b) PostgreSQL 16 | without Docker | `winget install --interactive PostgreSQL.PostgreSQL.16`. The installer asks for a password: remember it |

For b), do not leave out `--interactive`: `winget` otherwise installs silently and never asks you for a password. If you want no questions, give the password yourself (it stays in the history of PowerShell):

```powershell
winget install PostgreSQL.PostgreSQL.16 --override "--mode unattended --unattendedmodeui minimal --superpassword YOUR-PASSWORD"
```

(Taken from the [package](https://github.com/microsoft/winget-pkgs/tree/master/manifests/p/PostgreSQL/PostgreSQL/16) and the [options of the installer](https://www.enterprisedb.com/docs/supported-open-source/postgresql/installing/command_line_parameters/); not run by us.)

Open a **new** PowerShell window after installing, so that it finds the programs. Kafka is not needed: events stay in memory.

## 2. Get the code

```powershell
git config --global core.longpaths true
cd $HOME
git clone <address of the repository> gluejobs
cd gluejobs
git checkout claude/exciting-albattani-ifc6py
npm install
```

`npm install` may end with a line such as "1 high severity vulnerability". That is a list of known weaknesses in packages that we use, not a sign that something is wrong on your laptop, and everything works all the same. What we know of is in the [README](../../README.md#known-follow-ups). Do not run `npm audit fix --force`: it installs versions that nobody has tried here.

Only for b), PostgreSQL without Docker: tell the stack where it is. Replace `YOUR-PASSWORD`; characters such as `@ : / #` in it must be written as `%40 %3A %2F %23`.

```powershell
Set-Content .env.local "DATABASE_ADMIN_URL=postgres://postgres:YOUR-PASSWORD@localhost:5432/postgres"
```

## 3. Start

```powershell
npm run dev:up
```

This makes random secrets (`.env.local`), creates nine databases whose names begin with `gp_dev_`, starts the services and the pages, and loads demo data. At the end it shows the addresses and, **once**, the user names and passwords of three demo accounts. The passwords are also in `C:\Users\you\.gp-dev\dev-credentials.txt`, outside of the repository: `notepad $HOME\.gp-dev\dev-credentials.txt`.

**Who can read these files?** On Windows only the rights of the folder count; the programs here cannot set any for a single file (they do on Linux and macOS). Your user folder is closed to other normal accounts of the laptop, though not to its administrators. `.env.local` is in the repository, so clone below your user folder and not to a place such as `C:\src`, which other accounts can usually read. The web server of the stack answers only this laptop, and hands out neither file nor the logs.

Leave this window open: the stack runs in it. **Ctrl+C** stops it. Later, start it with `npm run dev:stack` (or `dev:up` again; it changes nothing that is there).

| | Address |
|---|---|
| Site for players | http://localhost:5173/ |
| Admin console | http://localhost:5173/admin/ |

## 4. Be a player

1. Open http://localhost:5173/ and choose **Create an account**. The password needs 12 characters.
2. The lobby shows your **player id**. It is unique, and it is what an operator needs to find you. Copy it.
3. **Deposit**: click a test card on the right, it fills in the form. Never enter a real card; the site refuses it.

   | Card | What happens |
   |---|---|
   | 4242 4242 4242 4242 | approved |
   | 5555 5555 5555 4444 | approved (Mastercard) |
   | 4000 0000 0000 0002 | declined |
   | 4000 0000 0000 9995 | declined, not enough money |
   | 4000 0000 0000 0069 | declined, expired |
   | 4000 0000 0000 0077 | approved after some seconds |

   Any date in the future and any three digits will do.
4. **Lobby → Play**: choose a chip, click places on the table, **Place bets**, and wait for the ball. A chip on a line between numbers covers both.
   **Blackjack** has a table with five seats (choose chips, then a seat; whoever does not decide in time stands) and one just for you: **Deal**, then decide. There, *How to check that this hand is fair* shows the fingerprint of the server's seed before the cards.
   **Baccarat** also has two tables: choose a chip, click places on the table, **Place bets** (or **Deal** at the one just for you). At the table with others the dealer shuffles one shoe for many rounds; *How the cards of this shoe are bound* shows its fingerprint before you bet, and the scoreboard what has come so far. A whole shoe takes more than half an hour.
   **Crazy Time (demo)** is a money wheel, and the name is only a working title: choose a chip, click what the wheel should stop at, **Place bets**. After the last bet the slot above the wheel names one kind that is multiplied, then the wheel stops. At a bonus the show goes on below or beside it; what you point at there is for fun and changes nothing. A round takes about half a minute, with a bonus up to a minute.
   The dealer at these tables is a picture of what the server has already told: decisions never wait for it. **Skip animation** shows every card at once, and so does a Windows without animation effects (*Settings, Accessibility, Visual effects*). **Sound** is off until you switch it on.
   Is there no blackjack, baccarat or wheel in the lobby? Your demo data is from before: run `npm run dev:up` once more.

## 5. Be an operator

Use another browser or a private window, so that you can see both sides at once.

1. Open http://localhost:5173/admin/ and log in as `demo.admin` with the password from `.gp-dev\dev-credentials.txt`.
2. Paste the player id (or type the user name) into the search.
3. Under **Add or remove money**: amount, reason, a note of at least 10 characters, **Add money**.
   - It happens at once while everything that you have added and removed today, together, is below 100.00. Watch the balance on the player's table change.
   - From 100.00 on, in one amount or in several, it waits under **Requests** until somebody approves it. In this development stack you may approve your own. To see the real rule, log in as `demo.approver` in a third window and approve it there.
4. **Audit trail** shows all of it.

The player sees such a credit as "Adjustment by the operator" and not as a deposit: see [the runbook](../runbooks/backoffice-operations.md#adjustments).

### An admin account of your own

In a second PowerShell window, while the stack runs or after it has run once:

```powershell
npm run admin:create -- --username your.name --role superadmin --role finance
```

It asks for a password, twice, and does not show it. `superadmin` manages operators, `finance` moves money; one person can have both. Add `--totp` for a second factor: it shows a QR code for an app such as Microsoft Authenticator, once.

Should your shell get the options wrong, call it directly:

```powershell
node --import tsx tools/dev-stack/src/admin.ts create --username your.name --role superadmin --role finance
```

You can also add operators in the console, under **Operators**. You get a code to hand over, and never their password: they open **First login** on the login page and choose one. In production an operator who can move money takes a second superadmin; as soon as this stack has two, you see that here too, only that you may approve your own requests.

## 6. Check it, start over, stop

```powershell
npm run dev:smoke    # second window, while the stack runs: plays an evening through and checks the books
npm run dev:reset    # with the stack stopped: deletes the development databases, nothing else
```

For the tests in a browser, with b) or any other PostgreSQL 16:

```powershell
$env:TEST_DATABASE_ADMIN_URL = "postgres://postgres:YOUR-PASSWORD@localhost:5432/postgres"
npx playwright install chromium   # once
npm run test:e2e
npm test                          # all other tests, some minutes
```

The workflow runs only a part of `npm test` on Windows: the web, gateway, cashier, back office and stack. Of the older tests at least one, in `services/rng`, makes symbolic links, for which Windows needs its developer mode or an administrator.

## When something does not work

| What you see | What to do |
|---|---|
| `Docker is not running` | Start Docker Desktop, wait until it says "running", try again. Or use b). |
| `docker compose failed` | Docker Desktop → Settings → General → "Use the WSL 2 based engine". `wsl --update` in a PowerShell as administrator. |
| `PostgreSQL does not let us in` | Wrong password or port in `.env.local`. Is the service running? `Get-Service postgresql*` |
| `password authentication failed` with Docker, after deleting `.env.local` | The old database still has the old password: `docker compose -p gp-dev down --volumes` deletes it with everything in it, then `npm run dev:up`. |
| `port ... is in use` | Is the stack running in another window? Otherwise find the program: `Get-NetTCPConnection -LocalPort 8080 \| Select-Object OwningProcess`, or take another port with a line in `.env.local`, such as `GP_PORT_GATEWAY=8085`. The names are `GP_PORT_` and `LEDGER WALLET PLAYER RNG RULES RGS CASHIER GATEWAY GATEWAY_INTERNAL BACKOFFICE WEB`. |
| the same, and no program has the port | Windows can reserve ranges: `netsh interface ipv4 show excludedportrange protocol=tcp`. Take a port outside. |
| Windows Firewall asks about Node.js | You may decline. Everything listens on this machine only. |
| `running scripts is disabled on this system` | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, or use `cmd`, or write `npm.cmd` instead of `npm`. |
| errors about long paths while cloning | `git config --global core.longpaths true`, and clone directly below your user folder. |
| migrations or scripts complain about strange characters | Line endings. `.gitattributes` asks for LF; if an editor changed them: `git add --renormalize .` and look at `git status`. |
| "No table is open" or "No currency is set up yet" | The demo data is missing: `npm run dev:seed` in a second window. |
| `.env.local` was deleted | `npm run dev:reset` says what to do. With Docker: `docker compose -p gp-dev down --volumes`. With b): write the line with `DATABASE_ADMIN_URL` from step 2 again, then `npm run dev:reset`. The old databases are useless without the old file. |
| the demo passwords are lost | They cannot be looked up. Stop the stack, `npm run dev:reset`, `npm run dev:up`. |
| anything else | The logs are in `.dev\logs`. More detail with `LOG_LEVEL=info` in `.env.local`. |

## What this is not

A development stack. One person can approve their own requests, no second factor is asked for, the card is a dummy, and limits are placeholders. The services refuse to start with any of these settings in production. What is missing before real players may come is listed in the [README](../../README.md#before-production).
