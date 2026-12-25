# WINDFALL casino platform: project handover

**Prepared:** 23 December 2026 · **Covers:** the whole working session of 20 to 23 December 2026 · **Repository state:** branch `claude/charming-darwin-ooa1ud`, commit `e0af4fe`

This is meant to be the single source of truth for continuing the project in a new Claude session, or by another person. It was built from the repository, the git history, the audit records and the full session transcript.

**How to read the labels**

| Label | Meaning |
|---|---|
| **Fact** (or no label) | Checked in the code, git, a test run or the transcript |
| **Decision (owner)** | Said by the project owner in the session |
| **Decision (developer)** | Chosen by Claude during the work. The owner was told but may not have confirmed it explicitly |
| **Recommendation** | Suggested, not done |
| **Not verified** / **Not provided** / **Requires confirmation** | An open information gap. No guess has been filled in |

No password, key, token or private e-mail address appears in this document.

## Update of 25 December 2026

Read this first. The rest of the document describes 23 December and is still right, except for the points below.

- **Two branches.** `claude/charming-darwin-ooa1ud` is the owner's backup and source of truth: change it only when the owner asks.
  `aws-implementation` was made from it for all AWS work. Fixes of the casino itself go to both when the owner says so.
- **AWS stage 1 is live** (only in `aws-implementation`, folder `aws/`, guide `aws/GUIDE_AWS.md`): one `t3.small` server in **us-east-2 (Ohio)**,
  CloudFormation stack `windfall`, no open ports, daily backups to S3, ledger key in the Parameter Store. The owner created it, set up the admin
  account and played through `aws/connect.bat` on 24 December. They switch the server off with `stop_server.bat` or on the AWS website.
- **The AWS account** is of the "new AWS experience" kind: sign-in with an AWS Builder ID, no root user, IAM users cannot get a password.
  The owner also has an older AWS account, which is not used for the casino.
- **Fixed on 25 December:** the *Run pipeline* button in an almost empty casino, one test that failed by chance, and the two texts of
  section 12.3. Details at the end of `casino-demo/AUDIT_FIXES.md`. The number of tests is now **755**.
- **Windows:** `run_trial.bat` (21 December), `run.bat` and `connect.bat` (24 December) worked on the owner's laptop.
- **Offered, not decided:** switching the AWS server off every night; an HTTPS address for invited testers (CloudFront); after that a plan with
  prices for PostgreSQL, a test site and monitoring.

## Table of contents

1. [Project and conversation context](#1-project-and-conversation-context)
2. [Work completed so far](#2-work-completed-so-far)
3. [End-to-end technical implementation](#3-end-to-end-technical-implementation)
4. [Git and repository information](#4-git-and-repository-information)
5. [Architecture, design and workflows](#5-architecture-design-and-workflows)
6. [Configuration, credentials and environment](#6-configuration-credentials-and-environment)
7. [Errors, troubleshooting and lessons learned](#7-errors-troubleshooting-and-lessons-learned)
8. [Decisions and their rationale](#8-decisions-and-their-rationale)
9. [Documentation, references and links](#9-documentation-references-and-links)
10. [Current status and outstanding activities](#10-current-status-and-outstanding-activities)
11. [Step-by-step continuation guide](#11-step-by-step-continuation-guide)
12. [Information gaps and items requiring verification](#12-information-gaps-and-items-requiring-verification)
13. [Master prompt for a fresh Claude session](#13-master-prompt-for-a-fresh-claude-session)

Appendices: [A. API routes](#appendix-a-api-routes) · [B. Database tables](#appendix-b-database-tables) · [C. Source files](#appendix-c-source-files) · [D. Commit history](#appendix-d-commit-history) · [E. Findings of all four audits](#appendix-e-findings-of-all-four-audits) · [F. Complete change record](#appendix-f-complete-change-record) · [G. The owner's requests](#appendix-g-the-owners-requests-in-order) · [H. The audit instruction, verbatim](#appendix-h-the-audit-instruction-verbatim)

## The one-page version

- **What it is:** WINDFALL, a casino platform with a sweepstakes mode (Gold Coins and Sweeps Coins) and an older cash mode. Python/FastAPI server, SQLite double-entry ledger, two HTML pages (players, staff), PySpark reports, 73 games.
- **What happened:** the owner uploaded the code as a zip. It went through **four independent three-agent audits**, and every round was followed by fixes. In between, the owner ran it on a Windows laptop and reported problems.
- **Where it stands:** all authorized fixes are done, tested and pushed. Nothing is in progress and no casino code is uncommitted.
- **Verdict:** **not ready for real money or real prizes.** Payments, identity, sanctions and location are simulated. A small closed trial without money or prizes is acceptable under the conditions in [section 10.6](#106-conditions-for-the-closed-trial).
- **Next step:** the owner updates the laptop and starts `run_trial.bat`. The present versions of the Windows files have not been run on Windows.
- **Trap for a new session:** the casino is **not on the default branch `main`**. Everything is on `claude/charming-darwin-ooa1ud`.

---

# 1. Project and conversation context

## 1.1 Purpose

WINDFALL is meant to become a real casino platform. The present build proves the design on one laptop: how money moves, which rules protect players and the operator, and how reports are made. Cloud hosting (AWS) and real vendors come later.

The session's own goal was set by the owner's first message (complete text in [Appendix H](#appendix-h-the-audit-instruction-verbatim)): find out where the platform is strong, where it is vulnerable, where its financial and ledger logic can fail, where its operation may create legal exposure, and what must be fixed before production. After each audit the owner authorized fixes step by step.

## 1.2 Business background

| Term | Meaning |
|---|---|
| **Gold Coins (GC)** | Play-only coins. Sold in packages, also given free. No cash value, can never become money |
| **Sweeps Coins (SC)** | Prize coins. Never sold. Come free with packages, sign-up, rewards, referrals and a mail-in request. 1 SC = 1.00 USD when redeemed |
| **Redemption** | A player asks to turn SC into a prize. Staff review it |
| **AMOE** | "Alternative method of entry": the free mail-in way to get SC. The legal idea of a sweepstakes ("no purchase necessary") rests on it being real |
| **Play-through** | SC must be played once (1x) before they can be redeemed |
| **Cash mode** | The older model with deposits and withdrawals in money. Off by default in production |
| **RTP / return** | Share of stakes paid back to players in the long run |
| **GGR** | Gross gaming revenue: stakes minus payouts |
| **KYC / AML / RG** | Identity checks / anti-money-laundering / responsible gaming |
| **PSP** | Payment service provider (card company side) |
| **Double-entry ledger** | Every movement is a set of entries that adds up to zero, so money cannot appear or vanish |
| **Two-person rule** | One staff member asks, a different admin approves |

Business requirements visible in the code and conversation: sweepstakes model as default, US states can be blocked, adults only, staff back office with roles, adjustable game returns, prize review, and reports for a regulator.

## 1.3 Technical requirements

- Run on one Windows laptop with a double-click, no build step.
- Money as integers in cents. Nothing may create or destroy value.
- Game results decided on the server and checkable by the player afterwards.
- Every staff action logged. Risky ones need a second admin.
- Data pipeline deployable later as AWS Glue jobs.
- Safe defaults: without settings, the app behaves as production and refuses to start until each stand-in is confirmed.

## 1.4 Expected outcome

A platform that can be shown in a closed trial now, and connected to real vendors and AWS later, with a known and documented list of what is missing.

## 1.5 How the conversation went

| When (UTC) | What happened |
|---|---|
| 20 Dec, 18:09 | Zip and audit instruction received. Round 1 audit starts |
| 20 Dec, 18:20 to 18:29 | The owner was surprised by automatic context compaction at 400k tokens and set it to 1M. The compaction rules were saved in the repo |
| 20 Dec, 19:17 | **Round 1 verdict:** not ready. 58 findings, 2 critical |
| 20 Dec, 19:27 to 21:15 | Fixes: critical, high, medium, low, one batch after another, each released by a "yes" |
| 20 to 21 Dec | Round 2 audit, interrupted once by a usage limit |
| 21 Dec, 01:18 | **Round 2 verdict:** not ready. 37 findings, 1 critical, caused by an incomplete fix of round 1 |
| 21 Dec, 01:22 to 02:13 | Fixes of round 2 |
| 21 Dec, 03:41 to 07:19 | Windows set-up guide. The owner runs the casino on the laptop and reports: port 8000 busy, a confusing "out of ammo" banner, refused bets (HTTP 422), stop-and-go in Reef Blaster. All fixed |
| 22 Dec, 01:36 to 06:44 | **Round 3 verdict:** not ready. 92 findings, 0 critical, 13 high |
| 22 Dec, 06:45 to 22:53 | Fixes in three stages: before the trial, before production, short term. Round 3 reports published on request |
| 22 Dec, 23:01 to 23 Dec | **Round 4 verdict:** not ready. 68 findings, 0 critical, 3 high |
| 23 Dec, 04:10 to 07:10 | Round 4 findings fixed (63 of 68). Reports published on request |
| 23 Dec, 07:22 | This handover requested |

Discussions that changed the direction:
- **"Before that guide me step by step how I can … run this from my Windows laptop"** made Windows a real target. Two Linux-only problems were found while writing the guide.
- **Real play testing by the owner** found faults that automated tests had missed (bets below the minimum stake, the speed limit that stopped the shooter).
- **The owner asked what is missing besides payments and identity**, and asked to *list only*. The list is in [section 10.4](#104-what-is-missing-for-real-production).
- **AWS details will follow later.** Until then the work goes on without them.

## 1.6 Scope, assumptions, dependencies, constraints

**In scope so far:** audit, fixes, tests, documents, Windows launchers. **Out of scope so far:** real vendors, AWS, replacing SQLite, continuous integration, penetration and load tests by outsiders, legal opinions, game certification.

**Assumptions**
- The operator is a US sweepstakes business. This was assumed by the Tech Lead; target states and a licence were **not provided**.
- One server process on one machine.
- The jurisdictions `JUR-A`, `JUR-B` and `US-SWEEPS` in `config/jurisdictions.json` are examples, not real licences.

**Dependencies:** a payment provider, an identity/sanctions vendor, a location source, a game laboratory, a lawyer, a tax adviser, and AWS access.

**Standing constraints (owner, still in force)**
1. No real financial transactions, live payment providers, real accounts, real personal data or production data. No destructive tests on production, no unauthorized outside penetration testing. Never expose secrets.
2. Never declare the platform legally compliant because its code passed tests.
3. Do not delete existing tests.
4. After an audit, wait for explicit authorization before fixing.
5. Audit rounds follow the instruction in Appendix H: real separate agents, no self-grading, Tech Lead last.
6. The repository stays public for now; the owner will take care of that later. Audit material with weaknesses is pushed only when the owner says so.
7. No passwords or keys in chat or in the repository, also when AWS comes.
8. Push only to `claude/charming-darwin-ooa1ud`. No pull request unless asked.
9. When a context compaction happens, follow `CLAUDE.md` (see [section 6.5](#65-instructions-for-claude-inside-the-repository)).

**Known limitations:** one process and one database file, no failover, English only, a front end of two large HTML files with inline script, no password reset, no e-mail sending.

---

# 2. Work completed so far

Each activity below states what, why, how, the outcome and the next step. The exact change list per finding is in [Appendix F](#appendix-f-complete-change-record).

## 2.1 Audit method (used four times)

**What.** Three roles as separate subagents: *Evaluator* and *Tester* work in parallel on a read-only snapshot, then debate; a *clerk* merges the record without judging; a fresh *Tech Lead* decides.

**Why.** The owner demanded independence and evidence, not one opinion.

**How.** One folder per round (`audit_workspace`, `_v2`, `_v3`, `_v4`):

```mermaid
flowchart LR
  S[Read-only snapshot] --> E[Evaluator]
  S --> T[Tester, independent first]
  E --> V[Tester validates the Evaluator]
  T --> V
  V --> D[Debate: 4 rounds]
  D --> C[Clerk: consolidated list]
  C --> L[Tech Lead: rulings, new findings, check of earlier fixes]
  L --> R[Final report to the owner]
  R -->|explicit yes| F[Fixes with tests]
  F --> S
```

Reports were frozen with SHA-256 checksums from round 3 on. Finding IDs: `EV`/`TS` for the agents, `FM` (round 1), `FM2`, `FM3`, `FM4` for the final lists.

**Outcome**

| Round | Snapshot | Findings | Critical | High | Medium | Low | Info |
|---|---|---|---|---|---|---|---|
| 1 | uploaded zip | 58 (one left to counsel) | 2 | 12 | 29 | 10 | 4 |
| 2 | `4c0b379` | 37 | 1 | 1 + 2 launch gates | 16 | 13 | 4 |
| 3 | `8fdfe9b` | 92 | 0 | 13 | 45 | 31 | 3 |
| 4 | `2c395c0` | 68 | 0 | 3 | 17 | 37 | 11 |

Every verdict was "not ready for production". The rounds got wider, not worse: the critical count went 2, 1, 0, 0.

**Incidents, recorded honestly**
- Rounds 2, 3 and 4 were interrupted by usage limits and resumed; no phase was marked complete early.
- In round 3 the Tester saw an Evaluator command line in a process listing after writing its own findings. It reported this itself, and the Tech Lead gave agreement between the two no extra weight.
- Agent identifiers are in `audit_workspace/AUDIT_STATE.md`. Those agents cannot be resumed from a new session.

**Next step.** A fifth audit is sensible after real vendors are connected in test mode (recommendation).

## 2.2 Round 1 fixes (20 December)

| Item | Why | What was done | Outcome |
|---|---|---|---|
| FM-001 (critical) | All accounts shared one stream of random numbers. A second account could copy a scout account's winning rounds | The player ID became part of the random input | Fixed, but **incomplete**: see FM2-001 |
| FM-002 (critical) | Fruit Fiesta 100 paid back 114.99% | Pay scale 0.983 to 0.83 in `casino/slots.py` | Exact return 96.4% |
| FM-003 | A user name could run script in the back office | JSON-string helper `ja()` for inline handlers, user names limited to `[a-z0-9._-]` | Fixed |
| FM-004 | One half-open request froze the site | Request body is read before the global lock | Fixed |
| FM-005 to 008 | Approval gaps, credit splitting, money-laundering holds, self-exclusion could be shortened | Two-person rule for all settings, cumulative credit caps, cases closed only by an admin, exclusions extend only | Fixed, refined in later rounds |
| FM-009 | Payments could hang for ever | Resolver that asks the provider what happened | Fixed |
| Medium and low | Ledger could be edited, weak passwords, open defaults, and more | Keyed hash chain, append-only triggers, `CASINO_ENV=prod` as default, event outbox, security headers, speed limits | See Appendix F |

At first nothing could be pushed: GitHub answered 403 until the owner installed the Claude GitHub App.

## 2.3 Round 2 fixes (21 December)

- **FM2-001 (critical):** a player-chosen seed containing `:` made one round reveal a later one. New module `casino/rng.py` builds messages that cannot collide. Older seeds are retired and revealed at the next start.
- **FM2-002 (high):** two processes could pay the same withdrawal twice. Status changes became compare-and-set, provider calls idempotent, and a lock allows one process per data folder.
- Medium and low items: signed audit log, staff two-factor sign-in, purchase resolver, backup tool, independent round checker `tools/verify_round.py`, atomic sign-up.
- **Not done then:** duplicate identities, package prices, jackpot pool outside the ledger. All three were handled in round 3 work as far as code can.

## 2.4 Windows and play testing (21 December)

| Reported or found | Cause | Fix | Commit |
|---|---|---|---|
| Crash at start on Windows (found while writing the guide) | `fcntl` exists only on Linux | `msvcrt.locking` on Windows | `2c9b91e` |
| `[Errno 10048]` when the owner started it | Port 8000 was in use | Launcher checks the port, `CASINO_PORT` | `004ae12` |
| "Out of ammo" looked like a bug | Balance really was zero; the text was written for cash mode | Text names the coin, offers the Store or Gold Coins | `301251a` |
| Fish table: `POST /api/play` 422 | Server minimum stake 1.00, page still offered 0.10 to 0.50 | Page starts at 1.00, test added | `e494f00` |
| Reef Blaster stopped and started again | The developer's own speed limit of 240 rounds a minute; the game fires up to 316 | Limit 600, the game pauses and keeps AUTO on, settings cached; new `tools/lag_probe.py` | `8fdfe9b` |

The owner confirmed by log output that the server started on Windows on 21 December, including the Windows lock. Later launcher changes have not been confirmed on Windows.

## 2.5 Round 3 fixes (22 December)

1. **Before the trial** (`7c594c1`): options per game, login floods, signed records checked at start, new seed at every start, restore command, package prices ($49.99 gives 50 SC, $99.99 gives 100 SC), two-factor in `run_trial.bat`.
2. **Before production** (`a226368`): one account per person, payout account in the player's own name, 14 days' wait, money back to the paying card first, refunds and disputes, signed provider messages, live money-laundering rules, loss limit, reality check, own-data download, account closing, tax list, anchors file.
3. **Short term** (`2c395c0`): safe repeated requests, approval expiry, return setting as real return, limits for prizes and free entries, more alerts, jackpot pool booked in the ledger.

The last change **introduced** the top finding of round 4: the new jackpot entries stopped the reports.

## 2.6 Round 4 fixes (23 December, commit `f0f331a`)

63 of 68 findings fixed. Main points:

| Area | Result |
|---|---|
| Reports | Jackpot entries no longer stop the pipeline. Withdrawals are reported on the day they were paid |
| Restore | New `casino/recovery.py`: the replaced database is compared with the backup, protections are put back, and the casino stays closed until an admin has checked it |
| Identity | Names in all scripts are compared, one spelling of birth dates, impossible data refused, similar names open a case |
| Payouts | Second person past a case, however the amount is split; no payout to a card that returned money |
| Provider messages | Early or unfitting messages are kept, retried and shown to staff; cash disputes are booked; debts can be settled |
| Tampering | Staff accounts and payout accounts are signed; missing last rows are noticed; database refuses nonsense values |
| Player page | No amount above the win limit; the break message stops autoplay, automatic fire and keys; no pre-filled birth date; password to close an account |
| Back office | Cards for restore check, provider messages, debt settlement |
| Windows | `backup.bat`, `restore.bat`, language-independent port check, install from the lock file, `run.bat` does not open trial data |

**Not fixed, on purpose:** FM4-054 (Windows never tried by the developer; files changed as text only), FM4-059 (return setting visible in play answers), FM4-060 (exclusion lengths), FM4-061 (one process, one file), FM4-062 (vendors, certification, counsel).

**Last test results (23 December)**

| Check | Result |
|---|---|
| Automated tests | 751 in 20 files, all pass. Confirmed for this handover in a fresh clone with a new environment: all 751 passed, and the three checks below passed there too |
| `tools/e2e_audit.py` | 291 of 291 (or 289 of 289, see 3.6) |
| `tools/sweeps_pipeline_check.py` | PASS |
| `tools/browser_preproduction.js` | 68 of 68 |
| Upgrade of a database made by `2c395c0` | Worked, ledger balanced, returns unchanged |
| `tools/lag_probe.py` | 200 shots, median 6.5 ms, slowest 16 ms |

**Pending validation:** Windows launchers as they are now, the pipeline on Windows, and the Python browser tools (never run here).

---

# 3. End-to-end technical implementation

## 3.1 Prerequisites

| Need | For | Version |
|---|---|---|
| Python | everything | 3.11 or newer. Tested here with 3.13.18 |
| Git | getting the code | any recent. Here 2.43.0 |
| Java | only pipeline and Spark tests | 17 or 21. Tested here with OpenJDK 21.0.13 |
| `winutils.exe`, `hadoop.dll`, `HADOOP_HOME` | pipeline on Windows only | must match Spark's Hadoop version. **Not verified** which exact one |
| Node.js and Playwright | only the browser check and one unit test that runs page code | Node 22.23.5, Playwright 1.63.0 used here |
| Authenticator app | staff sign-in | any TOTP app |

Python packages (exact tested versions in `casino-demo/requirements.lock.txt`): fastapi 0.168.3, uvicorn 0.58.0, starlette 1.11.2, pydantic 2.14.4, httpx 0.29.0, pyspark 4.3.0, py4j 0.10.9.9, pytest 9.2.0. Minimum versions are in `requirements.txt`.

## 3.2 Folder structure

```text
gluejobs/                      repository root
├── CLAUDE.md                  rule for Claude about context compaction
├── README.md, test*.py, Jenkinsfile*.txt    older, unrelated CI experiments (2023/24)
├── casino-demo/               THE PRODUCT
│   ├── casino/                server: ledger, payments, games, staff, API
│   │   └── web/               index.html (players), backoffice.html (staff)
│   ├── config/jurisdictions.json   rules per licence
│   ├── etl/                   PySpark pipeline: common.py, run_pipeline.py, jobs/
│   ├── simulator/             plays several days of traffic
│   ├── tests/                 pytest files
│   ├── tools/                 staff accounts, backup, checks
│   ├── *.bat                  Windows launchers
│   ├── README.md, GUIDE.md    technical / plain-language guide
│   ├── AUDIT_FIXES.md         what was changed for which finding
│   └── demo-data/             created at run time, never in git
├── audit_workspace/           round 1, plus AUDIT_STATE.md and COMPACT_INSTRUCTIONS.md
├── audit_workspace_v2/        round 2
├── audit_workspace_v3/        round 3
└── audit_workspace_v4/        round 4: written reports only
```

`demo-data/` holds `casino.db` (the database), `ledger.key` (the signing key), `anchors.jsonl` (outside record of the ledger's end) and `lake/` (event files and reports). A description of every source file is in [Appendix C](#appendix-c-source-files).

## 3.3 Install and run on Windows

Open **Command Prompt**. First time:

```bat
cd %USERPROFILE%\Documents
git clone --branch claude/charming-darwin-ooa1ud https://github.com/socialboomer2023/gluejobs.git
cd gluejobs\casino-demo
```

Later updates, inside the `gluejobs` folder:

```bat
git pull
```

Then double-click `run_trial.bat`. It:
1. creates `.venv` and installs the packages (several minutes the first time);
2. asks for an admin name and password if there is none (12+ characters, typed hidden);
3. sets up two-factor sign-in for staff who lack it;
4. starts the server on http://127.0.0.1:8000/ (players) and http://127.0.0.1:8000/backoffice (staff).

Leave the window open. Stop with Ctrl+C.

| File | Purpose |
|---|---|
| `run_trial.bat` | Production rules with confirmed stand-ins. **Use this one** |
| `run.bat` | Open demo in `dev` mode. Refuses data that was used by the trial |
| `create_staff.bat` | Add staff |
| `backup.bat`, `restore.bat` | Back up, put a backup back |
| `reset.bat` | Deletes all accounts and balances after you type YES |
| `run_tests.bat` | Runs the tests |

If port 8000 is busy, open Command Prompt in the folder and run:

```bat
set CASINO_PORT=8001
run_trial.bat
```

## 3.4 Install and run on Linux or Mac

```bash
git clone --branch claude/charming-darwin-ooa1ud https://github.com/socialboomer2023/gluejobs.git
cd gluejobs/casino-demo
python3 -m venv .venv && . .venv/bin/activate
python -m pip install -r requirements.lock.txt
make api                 # demo mode at http://127.0.0.1:8000/, API docs at /docs
```

Closed-trial mode by hand:

```bash
export CASINO_DATA_DIR=$PWD/demo-data
python tools/create_staff.py --username NAME --role admin
python tools/create_staff.py --enroll-mfa --username NAME
export CASINO_ENV=prod CASINO_ALLOW_MOCK_PSP=1 CASINO_ALLOW_MOCK_KYC=1 CASINO_ALLOW_NO_GEO=1 CASINO_ACCEPT_SINGLE_ADMIN=1
python -m uvicorn casino.api:app --host 127.0.0.1 --port 8000 --no-proxy-headers
```

**Expected:** "Application startup complete". **Check:** `curl http://127.0.0.1:8000/healthz` answers green while the database works. Without the confirmations the app refuses to start and lists every missing item; that is intended.

## 3.5 Using it

Create a player (user name 3 to 32 of letters, digits, `.`, `_`, `-`; password 10+; adult birth date; a state that is not blocked). The player receives 150,000 GC and 2 locked SC. Buy a package with a test card; nothing is charged:

| Card | Result |
|---|---|
| 4242 4242 4242 4242 | approved |
| 5555 5555 5555 4444 | approved |
| 4000 0000 0000 0002 | declined |
| 4000 0000 0000 9995 | declined, insufficient funds |

These are the published test numbers of the simulated checkout, not real cards.

## 3.6 Tests and checks

From `casino-demo/` with the environment active. The whole suite in sequence takes many minutes; run files in parallel instead:

```bash
mkdir -p /tmp/bt
ls tests/test_*.py | xargs -n1 basename | sed 's/.py$//' | \
  xargs -P4 -I{} sh -c 'python -m pytest -q -W ignore -p no:cacheprovider tests/{}.py --basetemp=/tmp/bt/{} > /tmp/bt_{}.txt 2>&1'
tail -qn1 /tmp/bt_test_*.txt
```

`--basetemp` must be different per file, or parallel runs delete each other's folders. The parent folder must exist.

```bash
python tools/e2e_audit.py                 # expect: 291/291 checks passed
python tools/sweeps_pipeline_check.py     # expect: PIPELINE CHECK PASS (needs Java)
PYTHON=$(which python) node tools/browser_preproduction.js 8131 /tmp/shots   # expect: 68/68 checks passed
```

The audit script plays one random blackjack hand. If it is an instant 21, two follow-up checks are skipped and the result reads 289/289. That is also a pass. What matters is that both numbers are equal.

The browser check starts its own server with a temporary data folder. The output folder is optional and receives screenshots. For speed, with a casino running in trial mode:

```bash
python tools/lag_probe.py --url http://127.0.0.1:8000
```

It creates one throw-away player. Longest test files here: exact returns about 3 minutes, more games and end-to-end about 2 minutes, reports about 2 minutes.

## 3.7 Data pipeline

```bash
make demo        # simulates 3 days in demo-sim-data, then runs all 11 jobs
python -m etl.run_pipeline --lake_root demo-data/lake --config_path config/jurisdictions.json
```

Admins can also press **Run pipeline** in the back office. Play pauses for 30 to 60 seconds. Results go to `lake/gold`. A failed critical data-quality rule stops the run and raises an error.

## 3.8 Backup and restore

```bash
python tools/backup_db.py --data-dir demo-data --out backups
```

This is safe while the server runs. **The key is not in the backup.** Keep a copy of `demo-data/ledger.key` elsewhere; without it a backup is useless.

To restore, stop the server, then:

```bash
python tools/backup_db.py --data-dir demo-data --restore backups/casino-....db
```

Start the casino. It is closed for play and payments. An admin opens **Overview > After the restore**, lets the system ask the provider about open payments, reads the list, writes a note and presses **Open the casino again**. With two-person approval on, a second admin approves.

## 3.9 Deployment

The only deployment so far is the owner's laptop. There is no cloud environment, no build artefact and no automatic release. For a public address the README demands: one process, a proxy or CDN with HTTPS, trusted headers for country and state, back office behind a VPN or address list. **AWS details: not provided.**

---

# 4. Git and repository information

## 4.1 Facts

| Item | Value |
|---|---|
| Platform | GitHub |
| Repository | https://github.com/socialboomer2023/gluejobs |
| Visibility | **Public** (checked 23 December 2026) |
| Default branch | `main`, commit `8916a93` of 18 June 2024. Contains **no** casino code |
| Working branch | `claude/charming-darwin-ooa1ud`, commit `e0af4fe903e9d0d59c283005cf2702a50d1829e5`, 40 commits ahead of `main` |
| Other remote branch | `dev`, commit `c7fdeaf` of January 2024, older CI experiments |
| Local-only branch | `audit-round3-local` in the session's container, commit `2066635`. Its content is part of the working branch, nothing is lost |
| Pull requests | Numbers 1 to 13, all closed, all `dev` into `main` from 2023/24. **None for the casino work** |
| CI | Two Jenkins files at the root from 2024 that upload `.py` files to an S3 bucket. Not connected to the casino. Whether a Jenkins server still listens is **not verified** |

## 4.2 Key commits

| Commit | Content |
|---|---|
| `6a62c2e` | First audit workspace and reports |
| `45d6288` … `fc8c8d3` | Round 1, critical and high fixes |
| `45ddff6`, `df94547`, `dd5c42d`, `4c0b379` | Round 1: medium fixes in three batches, then the low ones |
| `6dafd88` | Round 2 audit |
| `83d5280`, `da67064`, `f19378c`, `7697293` | Round 2 fixes |
| `2c9b91e` … `8fdfe9b` | Windows and play-test fixes |
| `2066635`, `104fbd0` | Round 3 audit and publication |
| `7c594c1`, `a226368`, `2c395c0` | Round 3 fixes: trial, before production, short term |
| `f0f331a` | Round 4 fixes (47 files, +2,855 / −275 lines) |
| `e0af4fe` | Round 4 reports (28 files) |

The complete list is in [Appendix D](#appendix-d-commit-history).

**Files added by `f0f331a`:** `casino/recovery.py`, `tests/test_round4_restore.py`, `tests/test_round4_rules.py`, `backup.bat`, `restore.bat`. **Deleted:** none.

## 4.3 Not committed

No casino code is uncommitted. About 450 MB of round 4 working copies, scripts and test data exist only in the session's container under `audit_workspace_v4/` and will disappear with it. They are hidden from git there through `.git/info/exclude`, a local file that does not travel with a clone.

Because of this, **some evidence paths in the round 4 reports** (such as `logs/t8_fm3.log`) **point to files that are not in the repository**. The findings and rulings themselves are complete.

## 4.4 Commands

```bash
git clone --branch claude/charming-darwin-ooa1ud https://github.com/socialboomer2023/gluejobs.git
git pull                                   # newest version
git log --oneline main..HEAD               # everything done in this project
git show f0f331a --stat                    # files of one change
git diff 2c395c0 f0f331a -- casino-demo    # what round 4 fixed, line by line
git add casino-demo                        # stage product code only, never "git add ."
git commit
git push -u origin claude/charming-darwin-ooa1ud
```

Use `git add casino-demo` on purpose: it keeps audit working files out.

## 4.5 Branching and merging

One long-lived working branch, one commit per batch of fixes, no force-push, no rebase of pushed history. Commit messages end with the attribution lines that the session's harness supplies.

**Outstanding (owner's decision):** the work was never merged to `main`. A merge makes the casino visible on the default branch. Suggested only when the owner wants it.

To make the repository private: GitHub, **Settings > General > Danger Zone > Change visibility**. Copies others already made stay with them. Afterwards `git pull` on the laptop needs a GitHub sign-in, and the Claude GitHub App must still list the repository.

---

# 5. Architecture, design and workflows

## 5.1 Overview

```mermaid
flowchart TB
  P[Player browser: index.html] -->|HTTPS in real use| X[Proxy or CDN: TLS, country and state headers]
  B[Staff browser: backoffice.html] --> X
  V[Payment provider messages] -->|signed POST /api/psp/webhook| X
  X --> API[FastAPI: casino/api.py]
  API --> PL[Platform: wires services together]
  PL --> G[GameService]
  PL --> SW[SweepsService and coins]
  PL --> PAY[Payments, payouts, disputes]
  PL --> C[Players, KYC, AML, limits]
  PL --> ST[Staff, approvals, audit log]
  PL --> M[Monitor, alerts]
  PL --> R[Recovery after a restore]
  G --> W[Wallet: double-entry ledger]
  SW --> W
  PAY --> W
  PAY --> PSP[MockPSP, simulated]
  C --> KYC[Mock identity and sanctions]
  W --> DB[(SQLite: casino.db)]
  W --> O[Outbox] --> L[Event files in lake/]
  L --> ETL[PySpark: bronze, silver, gold]
  ETL --> REP[Reports and CSV per licence]
  W --> A[anchors.jsonl: outside record]
```

Locally the browser talks to the server directly; proxy and HTTPS exist only as a described requirement.

## 5.2 Components

| Component | Responsibility | Rules that must stay true |
|---|---|---|
| `casino/api.py` | Routes, sign-in checks, global lock, limits, error codes | Request body is read before the lock. Password hashing and long checks run outside it |
| `casino/platform.py` | Settings, start-up checks, two-person flow, all `bo_…` staff actions | Refuses to start on any unconfirmed stand-in |
| `casino/wallet.py` | Ledger | Entries sum to zero; rows cannot be changed or deleted; each has a keyed hash |
| `casino/games.py`, `slots.py`, `table_games.py`, `returns.py`, `rng.py` | 73 games, win limit, designed returns, randomness | All randomness comes from `rng.py` |
| `casino/coins.py`, `sweeps.py` | GC and SC, store, rewards, free entry, prizes | Bonus SC are never redeemable; play-through is counted per grant |
| `casino/payments.py`, `payouts.py`, `disputes.py` | Cash payments, payout accounts, refunds, disputes, provider messages | Never pay blindly twice; ask the provider first |
| `casino/compliance.py`, `identity.py`, `aml.py`, `privacy.py` | Accounts, same-person check, limits, exclusion, cases, own data | An open or reported case blocks payouts |
| `casino/staff.py` | Roles, two-factor, audit log, approvals | Nobody approves their own request |
| `casino/monitor.py`, `anchors.py`, `recovery.py` | Alerts, outside record, check after a restore | A restored casino opens only after a check |

## 5.3 One round of play

```mermaid
sequenceDiagram
  participant U as Player page
  participant A as API
  participant G as GameService
  participant W as Ledger
  U->>A: POST /api/play (game, stake, coin, idempotency_key)
  A->>A: session, speed limit, global lock
  A->>G: play_game
  G->>G: exclusion, suspension, state, limits, options
  G->>G: HMAC-SHA256(server seed, v2 | purpose | entropy | nonce)
  G->>W: one transaction: bet, win, round, event
  W-->>G: committed
  G-->>A: outcome, payout (limited to the largest win)
  A-->>U: 201 with outcome, stake, payout, new balance
```

The server seed's hash is published before play, the seed itself after it is replaced. A player can then check a round with `tools/verify_round.py`. Games with several steps keep the hidden part on the server; each move carries `seq`, the number of moves made, so a lost answer can be asked for again.

**Win limit:** 200 times the largest stake, per round. With a largest stake of 500.00 that is 100,000.00.

## 5.4 Money in and out (sweepstakes)

```mermaid
flowchart TD
  B1[Buy a package] --> B2{Limits, age box, state}
  B2 --> B3[Provider charge with our reference]
  B3 -->|clear yes| B4[GC and SC booked]
  B3 -->|clear no| B5[Attempt recorded]
  B3 -->|unclear| B6[Pending, resolver asks later]
  B4 --> R1[Play SC once]
  R1 --> R2[Request a prize, at least 10 SC]
  R2 --> R3{Own payout account? 14 days since card payment? Case open?}
  R3 -->|all fine| R4[Finance reviews]
  R3 -->|case or large sum| R5[Second admin needed]
  R4 --> R6[Pay: card money first back to the card]
  R5 --> R6
  R6 -->|bank sends it back| R7[Returned to the player, card marked]
  B4 -->|dispute or refund| D1[Coins taken back, shortfall becomes a debt]
```

## 5.5 Two-person approvals

A request is stored signed, shows the present and the proposed value, lapses after 72 hours, and becomes invalid if the setting changed meanwhile or the requester left. Needed for: credits above 1,000.00 (also in small parts within 24 hours), take-backs of that size, return changes, all sweepstakes settings, stuck payments, payouts past a case, and more than 250 SC of free entries per staff member in 24 hours. Whoever credited a player may not approve that player's prize.

## 5.6 Sign-in and access

| Who | How |
|---|---|
| Player | Password (PBKDF2, 600,000 rounds), random session token, only its hash stored. Token is kept in the browser's `localStorage` |
| Staff | Separate accounts, password plus authenticator code, separate tokens that player routes never accept |
| Provider | HMAC-SHA256 signature with time stamp, each message once |

Roles build on each other: `viewer` (figures only) < `support` (suspend, see cases without "reported") < `finance` (credits, prizes, refunds) < `admin` (settings, approvals, log). The role per route is in [Appendix A](#appendix-a-api-routes).

## 5.7 Data pipeline

```mermaid
flowchart LR
  EV[Event files] --> BR[bronze_ingest]
  SF[Provider settlement CSV] --> BR
  BR --> SV[silver: wallet, games, players, payments]
  SV --> GG[gold_ggr]
  SV --> GB[gold_player_balances]
  SV --> GA[gold_aml_features]
  SV --> GR[gold_rg_features]
  SV --> RC[recon_psp_settlement]
  GG --> RR[gold_regulatory_report]
  RC --> RR
  GA -->|alerts become cases| APP[Back office]
```

About one event in seven can be delivered twice on purpose, to prove that duplicates are removed. A payment difference marks the day "not reconciled" and does not hide the report.

## 5.8 From this build to AWS (plan, nothing built)

| Now | Planned target named in the code and README |
|---|---|
| SQLite | Aurora PostgreSQL |
| Event files and outbox | Kafka on Amazon MSK, S3 |
| Local PySpark | AWS Glue jobs, Iceberg tables (`CASINO_TABLE_FORMAT=iceberg`) |
| `run_pipeline.py` | Step Functions or MWAA |
| One process | Services on EKS |
| HTML files | A front end behind CloudFront |

Moving to several processes needs: a database with row locks, a shared store for speed limits, and a replacement for the in-process lock.

---

# 6. Configuration, credentials and environment

## 6.1 Environment variables

"Prod" is the default when `CASINO_ENV` is not set.

| Variable | Default | Purpose |
|---|---|---|
| `CASINO_ENV` | `prod` | Exactly `dev` or `prod` |
| `CASINO_DATA_DIR` | `demo-data` | Database, key and event files |
| `CASINO_PORT` | 8000 | Read by the `.bat` files only |
| `CASINO_LEDGER_KEY` | random key in `ledger.key` | **Secret.** Signs ledger, log, approvals |
| `CASINO_ANCHOR_FILE` | `<data>/anchors.jsonl` | Outside record. Should be on another system |
| `CASINO_ADOPT_LEGACY` | off | One start only: accept a database from before signatures |
| `CASINO_ALLOW_MODE_CHANGE` | off | Open trial data in `dev` anyway |
| `CASINO_ALLOW_MULTI_WRITER` | off | Switches off the one-process lock. Do not use with SQLite |
| `CASINO_ALLOW_MOCK_PSP`, `CASINO_ALLOW_MOCK_KYC` | off | Confirm that payments / identity are simulated |
| `CASINO_ALLOW_NO_GEO` | off | Confirm that location is not checked |
| `CASINO_GEO_HEADER` | none | Country header set by your proxy, for example `CF-IPCountry` |
| `CASINO_GEO_REGION_HEADER` | none | State header set by your proxy |
| `CASINO_TRUST_PROXY`, `CASINO_TRUSTED_PROXY_HOPS` | off, 1 | Use `X-Forwarded-For`, number of proxies |
| `CASINO_SWEEPS_ONLY` | on in prod | Cash mode off |
| `CASINO_TWO_PERSON` | on | Second admin for risky actions |
| `CASINO_ACCEPT_SINGLE_ADMIN` | off | Allow fewer than two admins. Closed trial only |
| `CASINO_APPROVAL_TTL_HOURS` | 72 | When a request lapses |
| `CASINO_CREDIT_APPROVAL_THRESHOLD` | 100000 | In cents, so 1,000.00 |
| `CASINO_CASH_REVIEW_FROM` | 100000 in prod, else 0 | Cash withdrawals that wait for review, daily total; also the first one of a player |
| `CASINO_REQUIRE_STAFF_MFA` | on in prod | Authenticator code for staff |
| `CASINO_ONE_ACCOUNT_PER_PERSON`, `CASINO_REQUIRE_PAYOUT_METHOD`, `CASINO_RETURN_TO_SOURCE`, `CASINO_REQUIRE_TERMS` | on in prod | Rules for real players |
| `CASINO_PURCHASE_HOLD_DAYS` | 14 in prod, else 0 | Wait between card payment and prize |
| `CASINO_TERMS_VERSION` | `draft-1` | Change it when the rules text changes |
| `CASINO_PSP_WEBHOOK_SECRET` | none | **Secret**, 16+ characters, signs provider messages |
| `CASINO_PLAYS_PER_MINUTE`, `CASINO_MONEY_OPS_PER_MINUTE`, `CASINO_SIGNUPS_PER_HOUR` | 600, 20, 20 | Speed limits |
| `CASINO_ALERT_WEBHOOK` | none | **Treat as secret.** Slack-style alert address |
| `CASINO_ALERT_EMAIL_TO`, `CASINO_SMTP_HOST`, `_PORT`, `_USER`, `_PASS`, `_FROM` | none | Alert e-mails. `_PASS` is a **secret** |
| `CASINO_TABLE_FORMAT` | local files | `iceberg` on AWS |

## 6.2 Secrets: where they belong

| Secret | Where it is now | Where it must come from later |
|---|---|---|
| Ledger key | `demo-data/ledger.key` on the owner's laptop. **Losing it makes the data unusable** | A secret store, for example AWS Secrets Manager |
| Staff passwords | Only as hashes in the database | Typed at the prompt, never written down in chat |
| Authenticator keys | Masked in the database, on the phones of the staff | Enrol again when a phone is lost |
| Provider, SMTP, webhook secrets | None exist yet | Vendor accounts; secret store |
| AWS access | **Not provided** | The owner will share details later, never keys in chat |

A scan before each publication found no secrets in the repository. Test programs contain made-up passwords for temporary databases.

## 6.3 Business settings

Editable in **Back office > Sweepstakes settings**, defaults in `casino/sweeps.py`. Money in cents, coins in hundredths.

| Setting | Default |
|---|---|
| Blocked states | AZ CA CT ID IN LA ME MI MT NJ NV NY OK OR TN WA (draft). Per the code comment, AZ and OR were chosen by the operator, the other 14 come from the gambling.com tracker of 19 December 2026 |
| VIP tiers | 8, from Iron to Diamond, by SC played (`VIP_TIERS` in `casino/sweeps.py`) |
| Sign-up bonus | 150,000 GC + 2 SC (locked) |
| Packages | $1.99: 25,000 GC · $4.99: 60,000 GC + 5 SC · $9.99: 125,000 + 10 · $19.99: 260,000 + 20 · $49.99: 700,000 + 50 · $99.99: 1,500,000 + 100 |
| Play-through | 1x |
| Prizes | at least 10 SC, 5 open requests, $3,000 a day + $2,000 per VIP tier, weekly 5x daily, staff review on, fee 0 |
| Free entry | 5 SC, one a day, code valid 14 days, **mailing address not set** |
| Money-laundering alerts | purchases $2,000 in 24 h or $5,000 in 30 days, 15 purchases or 5 declined cards in 24 h, prizes $10,000 in 30 days, little play from $200 |
| Tax list | from $600 a year |
| Referral | 25 SC after the friend bought for $1,000 |
| Minimum age | 18 |
| After exclusion or blocked state | already won prizes can still be collected |

Rules per licence (age, stake limits, tax, permitted games) are in `config/jurisdictions.json`.

## 6.4 Endpoints

| Address | Use |
|---|---|
| `http://127.0.0.1:8000/` | Players |
| `http://127.0.0.1:8000/backoffice` | Staff |
| `http://127.0.0.1:8000/healthz` | Is it alive (answers 503 without a database) |
| `http://127.0.0.1:8000/docs` | API documentation, only in `dev` |
| `/api/psp/webhook` | Provider messages |

## 6.5 Instructions for Claude inside the repository

- `CLAUDE.md`: read `audit_workspace/COMPACT_INSTRUCTIONS.md` and then `audit_workspace/AUDIT_STATE.md` right before or after a context compaction, and not at other times.
- `COMPACT_INSTRUCTIONS.md`: what a compaction summary must keep.
- `AUDIT_STATE.md`: running notes of all phases.

## 6.6 Cloud session specifics

These applied to the container of this session and may differ in a new one:
- Python for tests came from `audit_workspace/tester/venv`, which is **not in git**. Create a new environment as in [3.4](#34-install-and-run-on-linux-or-mac).
- Helper scripts lived in a temporary folder and are gone. Section 3.6 replaces them.
- GitHub works through REST with `gh api` only; `gh pr` and `gh issue` were refused.
- Node Playwright and Chromium were pre-installed. The Python browser tools need the Python Playwright package, which was not installed.
- Network access is limited to an allowed list of hosts.

---

# 7. Errors, troubleshooting and lessons learned

## 7.1 Problems and solutions

| Symptom | Cause | Solution | Status |
|---|---|---|---|
| `git push` answered 403 | Claude GitHub App not installed on the repository | The owner installed it: https://github.com/apps/claude/installations/select_target | Solved |
| Start fails with a list of problems | Production rules, a stand-in is not confirmed | Read the list. Use `run_trial.bat` or set the named variables | Intended |
| `[Errno 10048]` or "Port … is already used" | Another program or an old casino window | Close it, or `set CASINO_PORT=8001`. To find it: `netstat -ano \| findstr :8000`, then `tasklist /FI "PID eq NUMBER"` | Solved |
| "Another process is already running" | Two servers on one data folder | Close the other window | Intended |
| `run.bat` refuses the data folder | That data was used by the trial | Use `run_trial.bat` | Intended since round 4 |
| Start refused: signed record missing or other key | `ledger.key` lost or replaced, or the database was edited | Put the right key back. **Do not delete anything first.** Only for databases from before signatures: one start with `CASINO_ADOPT_LEGACY=1` | Intended |
| Start refused: database older than its outside record | An old `casino.db` was copied by hand | Use `restore.bat` or the backup tool | Intended |
| Casino closed after a restore | Safety stop | Back office, **Overview > After the restore** | Intended |
| Staff cannot sign in | Code missing, phone lost, or clock wrong | `python tools/create_staff.py --data-dir demo-data --enroll-mfa --username NAME` | Works |
| HTTP 422 when playing | Stake below 1.00, or an option the game does not know | Fixed in the page. Reload with Ctrl+F5 after an update | Solved |
| HTTP 429 | Speed limit | 600 rounds a minute, see `CASINO_PLAYS_PER_MINUTE` | Solved |
| Reef Blaster stutters | Was the speed limit. Can also be a slow disk or graphics | Run `tools/lag_probe.py` on that computer | Solved here; the laptop's result was **not provided** |
| "Out of ammo" | The chosen coin is used up | Buy a package or switch to Gold Coins | Intended |
| Reports stop with a data-quality error | Until round 4: jackpot entries. Otherwise a real difference | Update. Then read the rule named in the message | Solved |
| `aml_case_open` | An open case holds the payout | An admin decides the case | Intended |
| `debt_open` | Player owes something for a dispute | Settle on the player's page first | Intended |
| 409 on a repeated request | Same key, different content | Use a new key for a new request | Intended |
| Tests: `FileNotFoundError` under the temp folder | Parent of `--basetemp` missing | Create it | Solved |
| Tests change each other in parallel | Same `--basetemp` | One folder per file | Solved |

## 7.2 Approaches that did not work

| Tried | Why it failed | Do instead |
|---|---|---|
| Adding only the player ID to the random input (round 1) | Text fields without lengths can be shifted; a `:` in the seed was enough | One module that builds messages nobody can shift |
| Leaving the payout race open because the lock hid it | Two processes paid twice | Change a status only if it still has the expected value |
| Lifetime totals for play-through | Old play paid for new coins | Count per grant |
| Trusting numbers in tests with wide limits (70% to 130%) | A game with 115% return passed | Exact calculation per slot |
| Fixing the reported example only | 28 of 68 round 4 findings were earlier fixes that stopped at the example | Test the whole class |
| Changing the ledger without running the pipeline check | The jackpot entries stopped the reports | Run all checks in 3.6 after money changes |
| Changing a server rule without the page | Every fish-table bet was refused | Search both pages for each rule |
| A tight speed limit | It stopped honest players | Measure the fastest legal play first |
| Hiding all case details from support staff | Existing work of support needs them | Hide only that a case was reported |
| Reading Windows text output (`LISTENING`) | Translated on some systems | Let Python try the port |

## 7.3 Lessons

1. For each fix, ask what it could break. Seven findings of round 4 came from fixes.
2. Write a test first, and see it fail on the old code.
3. Say openly what was not fixed. Ten round 3 items had been left out silently.
4. Real play by the owner finds what tests miss.
5. Count test files. On 23 December two of the 20 files, `test_games` and `test_recon` (8 tests), were missing from the closing check. The owner was told 743 tests; the complete number is 751. Both files were run afterwards and passed.

## 7.4 Remaining risks

- The key and the outside record lie next to the database by default. Somebody with full access to that computer can still change both.
- A false name still gets past the one-account rule.
- All payment handling was tested only against a simulation written by the same developer.
- The round 4 fixes themselves have not been audited by independent agents.
- The public reports describe weaknesses that are still open.

---

# 8. Decisions and their rationale

## 8.1 Decided by the owner

| Decision | When |
|---|---|
| Audit by separate agents, no fixes without a yes | 20 Dec |
| Late compaction, with rules saved in the repository | 20 Dec |
| Fix all severities after rounds 1, 2 and 4; round 3 in three stages | 20 to 23 Dec |
| Keep the repository public for now | 22 Dec |
| Publish round 3 and round 4 reports | 22 and 23 Dec |
| AWS later, continue without it | 22 Dec |

## 8.2 Technical decisions by the developer

| Decision | Alternatives | Reason |
|---|---|---|
| Keep SQLite and one process for the trial | PostgreSQL now | Enough for a small group; the owner has no hosting yet |
| Settings fail closed (`prod` by default) | `dev` by default | A forgotten setting must not open the site |
| Keyed hashes, append-only triggers, outside record | Plain hashes | Plain hashes can be recomputed by an attacker |
| New random seed at every start | Keep the seed | A restored backup must not repeat known results |
| Closed after every restore | Only a warning | Prizes could be paid twice |
| Similar names open a case, same names are refused | Refuse both | Different people with similar names were shut out |
| Win limit stays, the page says what it does | Lower the stakes | Stakes are a business decision |
| Return setting stays in the play answers | Hide it | Players need it to check a round |
| Return figures are not displayed, "Provably fair" is | Display them | Games are not certified. Counsel should confirm |
| No "certified" badge | – | No laboratory has tested the games |

## 8.3 Values chosen by the developer, to be confirmed

| Value | Chosen |
|---|---|
| Wait after a card payment | 14 days |
| Smallest prize request / open requests | 10 SC / 5 |
| Free entries per staff member before a second admin | 250 SC in 24 h |
| Approval lapses | 72 h |
| Cash review | from 1,000.00 |
| Name deleted after closing | 5 years |
| Highest dice target | 96 |
| Money-laundering alert sums | see 6.3 |
| Excluded players may collect prizes already won | yes |

## 8.4 Pending decisions of the owner

1. Permanent self-exclusion and a longer minimum? Now 1 day to 3,650 days.
2. Show returns to everybody, or hide them everywhere?
3. Are the values in 8.3 right? Several need a lawyer.
4. Made-up near misses in the jackpot animation: keep them? The page now says that the spin has already decided the result.
5. Largest stake: lower it where the win limit reduces the return?
6. Gold of the Titans favours players once the pool passes about 10,318.00. Change the game?
7. Make the repository private, and when?
8. Merge into `main`?
9. Is cash mode ever wanted? If not, it can be removed.

## 8.5 Recommended, not done

Automatic test runs for each change (CI), a separate test site, an outside penetration test and load test, a database with several writers, key and outside record on another system, password reset and e-mail confirmation, script moved out of the HTML files to tighten the content policy, a fifth audit after vendors are connected.

---

# 9. Documentation, references and links

## 9.1 In the repository

| Path | Content and use |
|---|---|
| `casino-demo/GUIDE.md` | Plain-language guide for the owner and staff. **Read first** |
| `casino-demo/README.md` | Technical guide: settings, vendor contract, back office |
| `casino-demo/AUDIT_FIXES.md` | What was changed for each finding, and what was not. Also in Appendix F |
| `audit_workspace*/techlead/FINAL_EXECUTIVE_SUMMARY.md` | Short verdict per round |
| `audit_workspace*/techlead/FINAL_MASTER_FINDINGS.md` | All findings with evidence |
| `audit_workspace*/techlead/FINAL_REMEDIATION_ROADMAP.md` | Order of work |
| `audit_workspace_v2` to `_v4` `/techlead/REMEDIATION_VERIFICATION.md` | Which older findings were really fixed |
| `audit_workspace_v3/BRIEF.md`, `_v4/BRIEF.md` | Shared rules for the agents, reusable for a new round |
| `audit_workspace/AUDIT_STATE.md` | Running notes |

The reports describe the code **before** the fixes that followed them.

## 9.2 Links

| Link | Why it matters |
|---|---|
| https://github.com/socialboomer2023/gluejobs | The repository |
| https://github.com/socialboomer2023/gluejobs/tree/claude/charming-darwin-ooa1ud/casino-demo | The product on the working branch |
| https://github.com/apps/claude/installations/select_target | Install or check Claude's GitHub access |
| https://code.claude.com/docs/en/claude-code-on-the-web | How cloud sessions and their network rules work |
| https://www.python.org/downloads/ | Python for Windows, tick "Add python.exe to PATH" |
| https://git-scm.com/download/win | Git for Windows |

Named without a link in the session: GLI-11 and GLI-19 (laboratory standards for games and online gaming systems), RFC 6238 (authenticator codes), Eclipse Temurin (Java). No tutorials or outside articles were given to the owner. No vendor documentation was used, because no vendor has been chosen.

---

# 10. Current status and outstanding activities

## 10.1 Status

| Area | Status |
|---|---|
| Four audits | Complete, reports published |
| Fixes for all authorized findings | Complete, pushed |
| Automated checks | All pass on Linux |
| Windows, present version | **Not verified** |
| Anything in progress | Nothing |
| Production readiness | **Not ready** |

## 10.2 Not started

Real vendors, AWS, database change, CI, password reset and e-mail, outside tests, certification, legal and tax opinions, fifth audit.

## 10.3 Outstanding tasks by priority

| # | Task | Who | Depends on |
|---|---|---|---|
| 1 | Update the laptop, start `run_trial.bat`, report any message | Owner | – |
| 2 | Try `backup.bat` and `restore.bat` with test data | Owner | 1 |
| 3 | Copy `ledger.key` to a safe second place | Owner | 1 |
| 4 | Create a second admin with `create_staff.bat` | Owner | 1 |
| 5 | Answer the decisions in [8.4](#84-pending-decisions-of-the-owner) and confirm [8.3](#83-values-chosen-by-the-developer-to-be-confirmed) | Owner, lawyer | – |
| 6 | Correct two outdated texts, see [12.3](#123-known-mistakes-in-the-documents). **Done on 25 December** | Claude | – |
| 7 | Make the repository private | Owner | before the casino is online |
| 8 | Choose the vendors and get test accounts | Owner | 5 |
| 9 | Share AWS account structure (no keys in chat) | Owner | – |
| 10 | Write vendor adapters and test them in test mode | Claude | 8 |
| 11 | CI: run all checks for each change | Claude, after a yes | – |
| 12 | Move to PostgreSQL, hosting, secret store, monitoring | Claude, after a yes | 9 |
| 13 | Password reset, e-mail confirmation, player messages | Claude, after a yes | an e-mail service |
| 14 | Fifth audit | Owner's go | 10 |
| 15 | Penetration test, load test, certification, legal sign-off | Outside companies | 10, 12 |

**Immediate:** 1 to 6. **Medium term:** 7 to 11. **Long term:** 12 to 15.

## 10.4 What is missing for real production

This is the list the owner asked for on 22 December, updated.

1. Real payment, identity/age/sanctions and location providers.
2. A legal opinion per state, licences if needed, final rules and privacy texts.
3. Certification of games and random numbers.
4. A tax adviser for prize reporting and withholding.
5. A real mailing address for free entry and somebody who processes the cards.
6. AWS hosting: domain, HTTPS, firewall, secret store, test site, releases.
7. A database for more than one server.
8. Automatic backups with practised restores; outside record on another system. *The restore procedure itself is now built.*
9. Monitoring with somebody on call.
10. An outside security test and a load test.
11. Password reset, e-mail confirmation, messages to players.
12. A customer support process.
13. Deletion of personal data. ***Built since then**, the period of 5 years needs a lawyer.*
14. Small findings of round 3 and the jackpot pool in the ledger. ***Done.***
15. Another audit with the vendors in test mode. *A fourth audit was done, but without vendors.*

## 10.5 Blockers

Real money is blocked by items 1 to 3 above, whatever the state of the code. AWS work is blocked by missing account information.

## 10.6 Conditions for the closed trial

From the round 4 Tech Lead. The right column says what the fixes changed.

| Condition | Now |
|---|---|
| No money, no prizes, and testers are told so first | Unchanged |
| Invited adults only, nobody who has excluded themselves from gambling | Unchanged. The bypasses found are fixed, but false names still work |
| Only on the owner's computer or a private network | Unchanged |
| Start only with `run_trial.bat` | `run.bat` now refuses the trial's data |
| Sweepstakes mode only | Default |
| Do not restore into a running trial | Restore is now checked, but still stop the server first |
| Do not use the pipeline's reports | The fault is fixed; on Windows the pipeline is not verified |
| A named person looks at the back office every day, two-factor on, daily backup on another disk | Unchanged |
| One admin alone: write down that the two-person rules are not tested | Unchanged |

---

# 11. Step-by-step continuation guide

## Step 1. Open the right code

**Why:** the default branch does not contain the casino.

```bash
git clone --branch claude/charming-darwin-ooa1ud https://github.com/socialboomer2023/gluejobs.git
cd gluejobs
git log -1 --oneline
```

**Expected:** `e0af4fe Publish the reports of audit round 4`, or something newer.

**In a new Claude cloud session:** choose the repository `socialboomer2023/gluejobs` **and** this branch. The session may be given its own new branch; then it must start from this one:

```bash
git fetch origin claude/charming-darwin-ooa1ud
git log -1 --oneline FETCH_HEAD
```

**If `casino-demo` is missing**, you are on `main`. Check out the branch. **If access is denied**, check the Claude GitHub App (link in 9.2).

## Step 2. Read, in this order

1. This document.
2. `casino-demo/GUIDE.md`
3. `casino-demo/README.md`
4. The end of `casino-demo/AUDIT_FIXES.md`
5. For details of a finding, `audit_workspace_v4/techlead/FINAL_MASTER_FINDINGS.md`.

**Check:** you can say what GC and SC are, why a restored casino is closed, and which five findings are open.

## Step 3. Set up and get a clean test result

**Why:** every later change is compared with this.

Follow [3.4](#34-install-and-run-on-linux-or-mac) for the environment and [3.6](#36-tests-and-checks) for all checks.

**Expected:** 755 tests in 20 files pass (751 before 25 December); 291 of 291 (sometimes 289 of 289); PIPELINE CHECK PASS; 68 of 68.

**If something fails before you changed anything:** compare `pip list` with `requirements.lock.txt`; check `java -version`; make sure each run has its own `--basetemp`; look at `CASINO_…` variables left in your shell (`env | grep CASINO`).

## Step 4. Owner: update and start on Windows

**Why:** the present launchers were never run on Windows.

1. Close the casino window.
2. In Command Prompt:

```bat
cd %USERPROFILE%\Documents\gluejobs
git pull
```

3. Double-click `casino-demo\run_trial.bat`. Have the phone ready.
4. Open http://127.0.0.1:8000/ and press Ctrl+F5.

**Expected:** "Application startup complete". Old accounts and balances are still there.

**Check:** play a round, open the back office, look at Overview for alerts.

**If it stops with a message:** delete nothing, copy the whole text to Claude. If the folder is elsewhere, use your own path.

## Step 5. Owner: practise backup and restore

1. Double-click `backup.bat` while the casino runs. **Expected:** a new file in `backups`.
2. Copy that file and `demo-data\ledger.key` to another disk.
3. Close the casino, double-click `restore.bat`, enter the file name, type YES.
4. Start `run_trial.bat`, sign in to the back office, do the check under **Overview > After the restore**.

**Expected:** closed before the check, open afterwards. **If not:** the replaced database is kept in a folder; send the message to Claude.

## Step 6. Clear up the small open points

**Done on 25 December, skip this step.** Correct the two texts in [12.3](#123-known-mistakes-in-the-documents). Run `tests/test_trial_fixes.py` afterwards, because it checks some texts and launchers. Commit with `git add casino-demo`.

## Step 7. Ask the owner for the decisions

Use the list in [8.4](#84-pending-decisions-of-the-owner). Ask only what is needed for the next task.

## Step 8. How to make any change safely

1. Get the owner's yes for what is changed.
2. Write a test that shows the problem, see it fail.
3. Change the code. Look for the same rule in `casino/`, both HTML files, the tools and the pipeline.
4. Run the test, then all checks of 3.6.
5. For database changes: make data with the last commit, open it with the new code, check balances and the ledger.
6. Add a line to `AUDIT_FIXES.md`, also for what was *not* done.
7. Commit product code only and push.

```bash
git add casino-demo
git commit
git push -u origin claude/charming-darwin-ooa1ud
```

**If the push is rejected:** fetch and merge, never force. **If it answers 403:** see 7.1.

## Step 9. Connect a real payment provider (when chosen)

**Why:** the largest blocker.
1. Write a class with the methods of `MockPSP` in `casino/payments.py`: `charge`, `payout`, `refund`, `verify_destination`, `cancel`, `lookup`. The rules are in the README under "Connecting a real payment provider".
2. Send our reference as the provider's idempotency key. Treat only a clear refusal as a refusal; everything unclear stays "unconfirmed".
3. Translate the provider's messages to the signed format of `/api/psp/webhook`.
4. Replace the card form by the provider's hosted fields. The server must never see a card number.
5. Store the keys through a secret store or a secured environment setting, never in chat or git.
6. Test only in the provider's **test mode**: declined card, timeout, dispute, refund, returned payout, late message.

**Expected:** the app starts without `CASINO_ALLOW_MOCK_PSP`. **Check:** reconciliation shows no differences. **If payments stay "pending":** look at `lookup` first.

Identity: the check is in `PlayerService._kyc_check` in `casino/compliance.py`. Location: `CASINO_GEO_HEADER` and `CASINO_GEO_REGION_HEADER`, filled by a trusted proxy that overwrites what the visitor sends.

## Step 10. AWS (when the owner shares the account structure)

1. Collect: account layout, region, domain, budget, who has access. **Not provided so far.**
2. Write a plan first and get a yes. Mapping in [5.8](#58-from-this-build-to-aws-plan-nothing-built).
3. Order: PostgreSQL behind the ledger with row locks, shared store for limits, secret store for the ledger key, HTTPS and location headers, test site, monitoring, then the Glue jobs.
4. Run the race tests with several processes before the one-process lock is lifted.

## Step 11. Fifth audit (after vendors, on the owner's go)

Use Appendix H and `audit_workspace_v4/BRIEF.md`. Create `audit_workspace_v5` with a read-only snapshot, the same phases, IDs `EV5`, `TS5`, `FM5`. Ask before publishing results.

---

# 12. Information gaps and items requiring verification

## 12.1 Not verified

| Item | State |
|---|---|
| Launchers `run.bat`, `run_trial.bat`, `create_staff.bat`, `backup.bat`, `restore.bat`, `reset.bat`, `run_tests.bat` in their present form | An earlier `run_trial.bat` started the server on the owner's laptop on 21 December. The present versions were read, not run |
| README, `AUDIT_FIXES.md` and some audit texts say Windows was "never" tried | True for developer and auditors only |
| PySpark on Windows | Never tried. Matching `winutils` version not determined |
| Result of `lag_probe.py` on the laptop | Not provided |
| Python browser tools (`browser_smoke`, `_sweeps`, `_checkout`, `_redeem`, `_fruit`, `_scratch`) | Edited, not run |
| Alert delivery by Slack or e-mail to a real service | Not tested with a real service |
| Behaviour behind a real proxy or CDN | Only tested with headers set by hand |
| More than a small group of players | No outside load test |
| Round 4 fixes | Tested by the developer, not independently audited |
| Blocked-state list, rules text, tax and alert sums | Drafts. Counsel must confirm |
| Whether the 2024 Jenkins jobs still run | Requires confirmation by the owner |

## 12.2 Not provided

Target states and licence, company and mailing address, chosen vendors, AWS account details, domain, budget, launch date, number of expected players, name of the person responsible for daily checks, a lawyer's or tax adviser's opinion.

## 12.3 Known mistakes in the documents

**Both corrected on 25 December.**

| Where | Problem |
|---|---|
| `GUIDE.md`, section 5, "Deleting personal data" | Still says nothing is deleted. Since round 4, "Done" deletes sign-in, e-mail and payout accounts, and the name after 5 years |
| `README.md`, "Not covered yet" in the sweepstakes section | Says the Spark reconciliation covers cash mode only. `tools/sweeps_pipeline_check.py` shows that purchases and prizes are reconciled |

## 12.4 Discussed, not done

- Coin expiry and a Mancala game: named as not built.
- Relaxing how often the database forces data to disk, in case the laptop's disk is slow. Offered on 21 December, not needed so far, and it would cost some crash safety.
- Reviewing old accounts for abuse of the random-number faults of rounds 1 and 2. Only relevant if there were real players; there were none.
- Accounting against a bank statement (FM-020) and how to book Sweeps Coins as a liability: needs an accountant.

---

# 13. Master prompt for a fresh Claude session

Start a new session with the repository `socialboomer2023/gluejobs` and the branch `claude/charming-darwin-ooa1ud`. Attach this document. Then paste:

```text
You are taking over an existing project, the WINDFALL casino platform. The attached
handover document is the single source of truth for everything that happened before.

FIRST, before changing anything:
1. Read the complete handover document, first "Update of 25 December 2026", then all of it, including sections 7, 8, 10, 11 and 12. Do not skim.
2. Make sure you have the right code. The product is in the folder casino-demo on the branch
   claude/charming-darwin-ooa1ud of https://github.com/socialboomer2023/gluejobs.
   The default branch main does NOT contain it. If your session has its own branch,
   start it from that branch and tell me which branch you push to.
3. Compare the document with the repository (git log, git status). If they differ, the
   repository is right about the code; tell me the difference.
4. Read casino-demo/GUIDE.md, casino-demo/README.md and the end of casino-demo/AUDIT_FIXES.md.
5. Set up the environment and run all checks of section 3.6 to get a baseline. Run independent
   parts in parallel, each with its own temporary folder. Expected: 755 tests in 20 files,
   291/291 (or 289/289), PIPELINE CHECK PASS, 68/68. Report real numbers, also if something fails.

THEN tell me briefly, in plain words: what the project is, where it stands, the exact point
where the last session stopped, what is open, and which task you suggest next.

RULES THAT STAY IN FORCE:
- No real payments, live payment providers, real accounts, real personal data or production
  data. Never expose secrets. Never ask me to paste passwords or keys into the chat.
- Never call the platform legally compliant because tests pass. It is not ready for real money.
- Do not delete existing tests. If a rule changes and a test must change, say so.
- Do not repeat finished work. The four audits and their fixes are done.
- Do not change decisions of section 8 without discussing them with me first.
- If I ask for a list or an audit, do not fix anything until I say yes.
- Push only to the agreed branch, never force-push, no pull request unless I ask.
  Stage product code with "git add casino-demo", never "git add .".
- The repository is public. Ask me before you publish anything that describes open weaknesses.
- Follow CLAUDE.md in the repository about context compaction.
- Do not start subagents unless I ask. If I ask for an audit, use the instruction in Appendix H.

HOW TO WORK:
- For each change: a test that fails first, then the fix, then all checks. Look for the same
  rule in the server, both HTML pages, the tools and the reports. Test the whole class of a
  problem, not only the example.
- Separate facts, assumptions and recommendations. Mark what you could not verify.
- I am not a programmer and use a Windows laptop. Use short, plain sentences, give complete
  commands for Command Prompt, and say what I should see.
- Ask me only when a decision is really mine or information is missing. Otherwise continue.
- Keep AUDIT_FIXES.md, README.md and GUIDE.md up to date, in the same detail as before, and
  write down what was not done.

If I give no other task, continue with section 10.3 in order: help me with the Windows start
(step 4 of section 11), then ask me about the open points in "Update of 25 December 2026".
```

---

# Appendix A. API routes

Read from the code. "Staff" without a role means any staff account that is signed in. The role is the lowest one that may use the route; the action itself can ask for a second admin.

| Method | Path | Who |
|---|---|---|
| GET | `/` | everybody |
| GET | `/backoffice` | everybody |
| GET | `/healthz` | everybody |
| POST | `/api/client-log` | everybody |
| GET | `/api/config` | everybody |
| GET | `/api/fairness` | everybody |
| POST | `/api/signup` | everybody |
| POST | `/api/login` | everybody |
| POST | `/api/change-password` | player |
| POST | `/api/logout-everywhere` | player |
| POST | `/api/logout` | player |
| GET | `/api/me` | player |
| POST | `/api/deposit` | player |
| POST | `/api/withdraw` | player |
| POST | `/api/play` | player |
| POST | `/api/act` | player |
| GET | `/api/play-session` | player |
| GET | `/api/open-round` | player |
| GET | `/api/jackpots` | everybody |
| POST | `/api/store/purchase` | player |
| GET | `/api/rewards` | player |
| POST | `/api/rewards/claim` | player |
| GET | `/api/amoe` | player |
| POST | `/api/amoe` | player |
| POST | `/api/redeem` | player |
| GET | `/api/redemptions` | player |
| GET | `/api/history` | player |
| POST | `/api/deposit-limit` | player |
| POST | `/api/loss-limit` | player |
| POST | `/api/self-exclusion` | player |
| GET | `/api/payout-method` | player |
| POST | `/api/payout-method` | player |
| POST | `/api/accept-terms` | player |
| GET | `/api/my-data` | player |
| POST | `/api/close-account` | player |
| POST | `/api/psp/webhook` | provider, signed |
| POST | `/api/staff/login` | everybody |
| POST | `/api/staff/logout` | staff |
| GET | `/api/staff/me` | staff |
| GET | `/api/backoffice/summary` | staff |
| GET | `/api/backoffice/health` | staff |
| GET | `/api/backoffice/players` | staff: viewer |
| GET | `/api/backoffice/players/{player_id}` | staff: viewer |
| POST | `/api/backoffice/players/{player_id}/suspend` | staff: support |
| POST | `/api/backoffice/credit` | staff: finance |
| POST | `/api/backoffice/debit` | staff: finance |
| POST | `/api/backoffice/purchases/{purchase_id}/refund` | staff: finance |
| POST | `/api/backoffice/players/{player_id}/aml-case` | staff: support |
| GET | `/api/backoffice/privacy-requests` | staff: admin |
| POST | `/api/backoffice/privacy-requests/{request_id}` | staff: admin |
| GET | `/api/backoffice/tax-report` | staff: finance |
| GET | `/api/backoffice/sweeps/settings` | staff: viewer |
| POST | `/api/backoffice/sweeps/settings` | staff: admin |
| GET | `/api/backoffice/redemptions` | staff: finance |
| POST | `/api/backoffice/redemptions/{rid}/review` | staff: finance |
| GET | `/api/backoffice/amoe` | staff: support |
| POST | `/api/backoffice/amoe/{request_id}/review` | staff: finance |
| POST | `/api/backoffice/withdrawals/{payment_id}/review` | staff: finance |
| GET | `/api/backoffice/stuck-payments` | staff: finance |
| POST | `/api/backoffice/stuck-payments/resolve` | staff: admin |
| GET | `/api/backoffice/provider-messages` | staff: finance |
| POST | `/api/backoffice/provider-messages/retry` | staff: finance |
| POST | `/api/backoffice/provider-messages/close` | staff: finance |
| POST | `/api/backoffice/players/{player_id}/settle-debt` | staff: finance |
| GET | `/api/backoffice/recovery` | staff: finance |
| POST | `/api/backoffice/recovery/settle` | staff: admin |
| POST | `/api/backoffice/recovery/open` | staff: admin |
| GET | `/api/backoffice/aml-cases` | staff: support |
| POST | `/api/backoffice/aml-cases/{case_id}/resolve` | staff: admin |
| GET | `/api/backoffice/rtp` | staff: viewer |
| POST | `/api/backoffice/rtp` | staff: admin |
| GET | `/api/backoffice/approvals` | staff: finance |
| POST | `/api/backoffice/approvals/{approval_id}` | staff: admin |
| GET | `/api/backoffice/audit` | staff |
| POST | `/api/backoffice/rotate-seed` | staff: admin |
| GET | `/api/backoffice/ledger` | staff |
| POST | `/api/backoffice/run-pipeline` | staff: admin |

**Games (73):** `abyss-treasure`, `baccarat`, `bamboo-panda`, `beach-bash`, `bell-frenzy`, `bingo-boost`, `bingo-reels`, `blackjack`, `blue-dragon`, `canyon-charge`, `cash-machine`, `cherry-express`, `cherry-spark-5`, `clover-blitz`, `coin-flip`, `coin-storm-frenzy`, `cosmic-stars`, `cosmo-kitty`, `diamond-dash`, `dice-over-under`, `dragon-palace`, `dragon-throne`, `frost-flame`, `fruit-fiesta-100`, `fruit-slots`, `gem-mines`, `genies-wish-wheel`, `gilded-scratch`, `gold-rush-7s`, `golden-dragon`, `harvest-moon-30`, `inferno-orchard-40`, `iron-horse-inferno`, `jungle-titan`, `koi-catch`, `liberty-bars`, `lucky-777`, `lucky-wheel`, `midnight-platform`, `mob-hilo`, `mob-kingpin`, `money-rain`, `multihand-blackjack`, `mythic-scrolls`, `nebula-drift`, `neon-sevens`, `netherworld-throne`, `olympus-gold`, `outlaw-bounty`, `pairs-blackjack`, `party-craze`, `peg-drop`, `penalty-kings`, `pharaoh-mines`, `prairie-stampede`, `reef-blaster`, `rocket-crash`, `roulette`, `sands-of-the-sphinx`, `sea-king`, `sky-ace`, `sky-forge`, `sleigh-boost`, `solar-scarab`, `starlight-reels`, `stone-monkey`, `strip-roller-sevens`, `sunny-orchard-20`, `sunwing-ascent`, `vault-breaker`, `video-poker`, `volt-zone`, `whisker-syndicate`

---

# Appendix B. Database tables

SQLite, created and upgraded by the services at start. There is no separate migration tool. `mac` columns hold signatures.

| Table | Columns |
|---|---|
| `account_balances` | account_id, balance |
| `accounts` | account_id, owner_id, kind, currency |
| `aml_cases` | case_id, player_id, rule, detail, status, opened_at, closed_at, ref_id, reported_by |
| `approvals` | approval_id, kind, payload, summary, requested_by, requested_at, status, decided_by, decided_at, note, mac |
| `audit_head` | id, last_id, hash, legacy_cutoff, mac |
| `audit_log` | id, ts, staff, action, detail, prev_hash, hash, hv |
| `case_payouts` | ref, player_id, staff, amount, created_at |
| `cash_debts` | debt_id, player_id, amount, settled, currency, ref_id, reason, created_at |
| `chain_heads` | account_id, seq, hash, mac |
| `coin_grants` | grant_key, player_id, ref_id, amount, x, start, need, taken, freed |
| `coin_state` | player_id, sc_required, sc_wagered, gc_wagered, rounds |
| `game_rounds` | round_id, player_id, game_id, stake, payout, params, outcome, created_at, seed_hash, nonce, client_seed, rtp_bp, coin |
| `game_settings` | game_id, rtp_bp, updated_at, updated_by |
| `game_settings_history` | id, game_id, old_bp, new_bp, changed_at, changed_by, approved_by |
| `jackpots` | game_id, pool, last_won, last_won_at |
| `ledger_meta` | name, value, mac |
| `open_rounds` | round_id, player_id, game_id, stake, params, state, client_seed, nonce, created_at, coin, seed_id |
| `outbox` | id, topic, payload, published, uid, created_at |
| `payment_attempts` | attempt_id, player_id, kind, amount, currency, outcome, reason, ref_id, created_at |
| `payments` | payment_id, player_id, jurisdiction, direction, amount, currency, status, psp_reference, created_at, idempotency_key, hold_reason, decided_by, decided_at, paying_at, hold_until, dest_kind, dest_ref, source_ref |
| `payout_methods` | method_id, player_id, kind, token, label, status, created_at, usable_from, mac |
| `player_nonce` | player_id, seed_id, nonce |
| `players` | player_id, name, dob, country, jurisdiction, currency, kyc_status, kyc_reason, daily_deposit_limit, pending_limit, pending_limit_at, self_excluded_until, created_at, suspended_reason, suspended_kind, daily_loss_limit, pending_loss_limit, pending_loss_limit_at, email |
| `postings` | posting_id, txn_id, account_id, amount, seq, prev_hash, hash, hv |
| `privacy_requests` | request_id, player_id, kind, status, created_at, decided_at, decided_by, note |
| `psp_cancelled` | merchant_ref, direction |
| `psp_events` | event_id, type, body_hash, body, received_at, result, detail |
| `psp_ledger` | psp_reference, merchant_ref, direction, amount, currency, settled_at |
| `restore_hold` | id, restored_at, backup_made, previous, readable, report |
| `round_requests` | round_id, fingerprint, seq, last_move |
| `round_stakes` | round_id, locked, free |
| `rtp_epoch` | last_nominal |
| `server_seeds` | seed_id, seed, seed_hash, created_at, revealed_at, grammar |
| `sessions` | token, player_id, expires_at |
| `staff_credits` | id, staff, approved_by, player_id, norm_amount, created_at, kind |
| `staff_login_failures` | id, username, address, at |
| `staff_sessions` | token_hash, username, expires_at |
| `staff_users` | username, salt, pw_hash, role, active, created_at, totp_secret, totp_last, mac |
| `sweeps_amoe` | request_id, player_id, code, status, sc, created_at, decided_at, decided_by, note, received_on |
| `sweeps_claims` | player_id, kind, period, gc, sc, detail, created_at |
| `sweeps_players` | player_id, us_state, referral_code, referred_by, streak_len, streak_day, created_at |
| `sweeps_purchases` | purchase_id, player_id, package_id, price, gc, sc, status, psp_reference, created_at, idempotency_key, source_ref, refunded |
| `sweeps_redemptions` | redemption_id, player_id, amount, status, hold_reason, psp_reference, created_at, decided_at, decided_by, idempotency_key, paying_at, hold_until, dest_kind, dest_ref, dest_label, group_id, fee_pct, usd_amount |
| `sweeps_reversals` | reversal_id, kind, target_id, player_id, amount, gc, sc, gc_short, sc_short, status, provider_ref, reason, by_staff, created_at, decided_at, sc_settled |
| `sweeps_settings` | key, value |
| `terms_acceptance` | player_id, version, accepted_at |
| `transactions` | txn_id, idempotency_key, txn_type, ref_id, player_id, jurisdiction, currency, created_at |
| `users` | username, player_id, salt, pw_hash, iters |

Two more tables appear only when needed: `run_mode` (mode, first_used), written when a production start is recorded, and `backup_info`, the signed mark inside a backup.

---

# Appendix C. Source files

Descriptions are the first sentences of each file's own documentation.

| File | Lines | Purpose |
|---|---|---|
| `AUDIT_FIXES.md` | 343 | Change record per finding |
| `GUIDE.md` | 152 | Plain-language guide |
| `Makefile` | 25 | Shortcuts for Linux and Mac |
| `README.md` | 427 | Technical guide |
| `backup.bat` | 17 | Windows launcher |
| `casino/__init__.py` | 0 | Package marker |
| `casino/aml.py` | 79 | Real-time money-laundering and fraud rules for the coin model (audit FM3-010). Each rule opens a case; an open case holds every payout of the player until staff decide. The figures are the sweepstakes setting 'aml' (two-person change) |
| `casino/anchors.py` | 93 | An outside record of the ledger's end, so that putting an OLDER copy of the database back is noticed (audit FM3-048). Every signed value inside the database is genuine in an old copy too |
| `casino/api.py` | 1173 | HTTP API (FastAPI). In production each service has its own API behind the gateway; here one app exposes them all so the demo runs as a single process. Run: uvicorn casino.api:app --reload (uses ./demo-data) Docs: http://127.0.0.1:8000/docs |
| `casino/auth.py` | 153 | Accounts and sessions for the web UI. Passwords are stored as PBKDF2-SHA256 hashes with a per-user salt. Sessions are random bearer tokens with an expiry; only their SHA-256 is stored. Production would use a managed identity service (e.g |
| `casino/coins.py` | 255 | The two play currencies of the sweepstakes model, kept in the same double-entry ledger as everything else. GC Gold Coins play only, no cash value. account player:<id>:gc SC Sweeps Coins redeemable for prizes after 1x play |
| `casino/compliance.py` | 390 | Player accounts plus the compliance services: KYC, geolocation, responsible gaming (RG) and AML. The vendors (KYC provider, sanctions screening, geolocation) are mocks with deterministic rules so tests are repeatable |
| `casino/disputes.py` | 520 | Money that comes back: refunds, card disputes (chargebacks), returned payouts, and the payment provider's signed messages (audit FM3-007) |
| `casino/games.py` | 970 | Game service with five original demo games, all provably fair. Every round draws its random numbers from HMAC_SHA256(server_seed, f"{player_id}\|{client_seed}:{nonce}") |
| `casino/identity.py` | 37 | Recognising the same person behind a second sign-up (audit FM3-005, FM3-046). This compares what the player typed: name and date of birth. It stops the same person from simply signing up again after an exclusion or for a second bonus |
| `casino/infra.py` | 138 | Infrastructure stand-ins for the local demo |
| `casino/money.py` | 19 | Money arithmetic helpers. Amounts are integers in minor units (cents). Multipliers in the paytables are written as decimals (1.2, 2.5, 8.1) |
| `casino/monitor.py` | 469 | Live operations monitoring: request metrics, system health, ledger integrity, per-game return checks and alerts. Design notes - Request timings come from the API middleware (`Metrics`), kept in memory for the last 15 minutes |
| `casino/payments.py` | 566 | Payments: deposits, withdrawals and a mock payment service provider (PSP). The platform only ever receives a PSP token (`tok_...`); the server never sees a card number |
| `casino/payouts.py` | 201 | Where prize and withdrawal money goes: the player's verified payout account, the way back to the paying card, and the waiting period after a card purchase (audit FM3-043, FM3-013) |
| `casino/platform.py` | 939 | Wires the services together. One object = one running casino. |
| `casino/privacy.py` | 174 | Terms acceptance, the player's own data, closing an account, and prize totals for tax reporting (audit FM3-037) |
| `casino/recovery.py` | 350 | After an official restore: nothing is played or paid until people have checked what happened since the backup (audit FM4 restore). A backup is older than the world |
| `casino/returns.py` | 46 | What every game is designed to pay back (audit FM3-060, FM3-065, FM3-078) |
| `casino/rng.py` | 40 | The ONE place where provably-fair randomness is derived (audit FM2-001) |
| `casino/security.py` | 60 | Small security helpers: login rate limiting and token hashing. |
| `casino/slots.py` | 747 | Video slot engine and four original slot games. Everything is decided on the server from the provably fair seed stream, then sent to the browser to animate |
| `casino/staff.py` | 474 | Back-office staff: separate accounts, roles, sessions, a tamper-evident audit log and two-person approvals |
| `casino/sweeps.py` | 936 | Sweepstakes model: coin store, free entry (AMOE), rewards, VIP, referrals and prize redemptions |
| `casino/table_games.py` | 573 | Table and instant games: Blackjack, European Roulette, Jacks or Better, Peg Drop, Gem Mines. All randomness comes from the same provably fair seed stream as the slots |
| `casino/wallet.py` | 433 | Double-entry wallet ledger. Rules - Amounts are integers in minor units (cents). No floats anywhere near money. - Every transaction is a set of postings that sums to zero. - Balances are derived from postings, never stored or edited |
| `casino/web/backoffice.html` | 373 | Staff page |
| `casino/web/index.html` | 3636 | Player page |
| `config/jurisdictions.json` | 273 | Rules per licence |
| `create_staff.bat` | 42 | Windows launcher |
| `etl/__init__.py` | 0 | Package marker |
| `etl/common.py` | 143 | Shared helpers for every ETL job. Each job exposes `run(spark, lake_root)` for local runs and tests, and `main()` which reads Glue job arguments, so the same file deploys unchanged as an AWS Glue PySpark job |
| `etl/jobs/__init__.py` | 0 | Package marker |
| `etl/jobs/bronze_ingest.py` | 60 | Bronze: land raw events and PSP settlement files as-is, with lineage columns. Nothing is dropped or deduplicated here; bronze is the replayable record of what arrived. Glue: streaming job from MSK, or a batch job over the S3 landing prefix. |
| `etl/jobs/gold_aml_features.py` | 90 | Gold: AML features and batch scenarios per player. Real-time rules in the payment service catch single events (large deposit, low wagering before withdrawal). These batch scenarios catch patterns across time that one event cannot show. |
| `etl/jobs/gold_ggr.py` | 44 | Gold: gross gaming revenue (GGR) per day, jurisdiction, game and currency, with gaming tax. GGR = stakes - payouts |
| `etl/jobs/gold_player_balances.py` | 41 | Gold: player balances derived from the ledger postings (cash, pending withdrawal and, for sweepstakes players, GC / SC). Customer liability = cash + pending withdrawal + redeemable SC + SC pending redemption |
| `etl/jobs/gold_regulatory_report.py` | 77 | Gold: daily regulatory summary per jurisdiction, exported as CSV per licence. Each regulator prescribes its own file format; the demo produces one generic summary that a per-regulator formatter would map to the official layout. |
| `etl/jobs/gold_rg_features.py` | 64 | Gold: responsible gaming (RG) markers per player per day, and a simple rule-based risk score |
| `etl/jobs/recon_psp_settlement.py` | 59 | Finance reconciliation: PSP settlement files vs. payments in the ledger |
| `etl/jobs/silver_games.py` | 31 | Silver: one row per settled game round. |
| `etl/jobs/silver_payments.py` | 45 | Silver: latest state of each payment, blocked payment attempts, and AML cases. |
| `etl/jobs/silver_players.py` | 49 | Silver: player dimension (current state) plus RG and AML event tables. Production would keep the player dimension as SCD Type 2; the demo keeps current state. |
| `etl/jobs/silver_wallet.py` | 49 | Silver: one row per ledger posting, deduplicated and checked for double-entry balance. Glue/Iceberg: MERGE INTO silver.wallet_postings ON posting key, so replays are idempotent. |
| `etl/run_pipeline.py` | 61 | Runs every job in dependency order (the local stand-in for Step Functions / Airflow). python -m etl.run_pipeline --lake_root demo-data/lake --config_path config/jurisdictions.json |
| `requirements.txt` | 5 |  |
| `reset.bat` | 30 | Windows launcher |
| `restore.bat` | 23 | Windows launcher |
| `run.bat` | 44 | Windows launcher |
| `run_tests.bat` | 27 | Windows launcher |
| `run_trial.bat` | 83 | Windows launcher |
| `simulator/__init__.py` | 0 | Package marker |
| `simulator/simulate.py` | 221 | Plays out several days of casino traffic through the HTTP API |
| `tests/conftest.py` | 37 | Shared test fixtures |
| `tests/test_audit_fixes.py` | 1761 | Regression tests for audit findings FM-001 (RNG shared across accounts) and FM-002 (Fruit Fiesta 100 RTP > 100%). |
| `tests/test_compliance.py` | 67 | Unit tests: KYC, geolocation, responsible gaming and AML rules. |
| `tests/test_end_to_end.py` | 128 | End-to-end: simulate 3 days of traffic through the API, run the full PySpark pipeline, then prove the lake agrees with the operational systems and every compliance scenario surfaced. |
| `tests/test_games.py` | 23 | Unit tests: game fairness and maths. |
| `tests/test_more_games.py` | 189 | Themed video slots, bingo booster, baccarat, multi-hand and pairs blackjack, Pharaoh mines. |
| `tests/test_preproduction_fixes.py` | 722 | Regression tests for the "Before production" items of the round 3 audit (FM3-*): payouts, compliance, identity, free entry, game rules and tamper checks |
| `tests/test_preproduction_payments.py` | 362 | Payout accounts, waiting period, return to source, refunds, disputes, provider messages and staff take-backs (FM3-043, 013, 007). |
| `tests/test_preproduction_reports.py` | 104 | Report items (FM3-029, 045, 050, 054, 010 batch part, 007 in the reconciliation). |
| `tests/test_recon.py` | 78 | FM-016: PSP reconciliation must catch duplicate PSP movements and treat serious breaks as critical failures. |
| `tests/test_round4_restore.py` | 442 | Round 4 audit: official restore, provider messages, cash disputes, names and dates of birth, jackpot games in the reports. |
| `tests/test_round4_rules.py` | 579 | Round 4 audit: play-through, money-laundering rules, two-person payouts, tamper detection, win limit, staff, privacy, start-up rules. |
| `tests/test_security_ops.py` | 415 | Security, wallet integrity, adjustable RTP, staff roles/approvals and monitoring. |
| `tests/test_shortterm_games.py` | 422 | Regression tests for the "Short-term" items of the round 3 audit (FM3-*): repeated requests, returns, table limits and the jackpot pool. Staff, alerts and settings are in test_shortterm_staff.py. |
| `tests/test_shortterm_staff.py` | 392 | Regression tests for the "Short-term" items of the round 3 audit (FM3-*): staff approvals and roles, free-entry and redemption limits, settings, alerts and checks that must not hold up the players. Games are in test_shortterm_games.py. |
| `tests/test_slot_rtp_exact.py` | 80 | Exact (analytic) RTP of every ClassicBlitz / FruitMachine slot, so a mis-calibrated pay scale cannot ship again |
| `tests/test_sweeps.py` | 460 | Sweepstakes model: Gold Coins, Sweeps Coins, store, free entry, rewards, VIP, referrals and redemptions. |
| `tests/test_trial_fixes.py` | 513 | Regression tests for the fixes made before the trial session (round 3 audit, FM3-*). |
| `tests/test_ui_flow.py` | 115 | The web UI's flow through the HTTP API: sign up, log in, add $1000, play every game. |
| `tests/test_video_slots.py` | 243 | The four video slots: determinism, ledger settlement, progressive jackpot and RTP. |
| `tests/test_wallet.py` | 76 | Unit tests: ledger invariants. |
| `tools/backup_db.py` | 162 | Consistent online backup of the casino database, and the way back (audit FM2-006, FM3-003, FM3-058) |
| `tools/browser_checkout.py` | 29 | Checks the test checkout in a browser: no one-click charge, validation, decline, approval, charged once, no card number sent. |
| `tools/browser_fruit.py` | 43 | Opens each fruit machine and themed slot in a browser, plays on GC and SC, checks paytable, line count and balances. |
| `tools/browser_preproduction.js` | 145 | Browser check of both pages with its own server |
| `tools/browser_redeem.py` | 41 | Browser check of the redemption screen: confirmation step, nothing sent before confirm, one request, balances move, staff queue shows it. python tools/browser_redeem.py --url http://127.0.0.1:8000 --staff-user A --staff-pass P |
| `tools/browser_scratch.py` | 26 | Plays the Gilded Scratch card in a browser on GC and SC. |
| `tools/browser_smoke.py` | 153 | Browser smoke test: the original lag symptom (hold-to-fire, then let go) and the staff back office |
| `tools/browser_sweeps.py` | 93 | Browser test of the sweepstakes player site + back office. python tools/browser_sweeps.py --url http://127.0.0.1:8000 --staff-user A --staff-pass P --second-staff-user B --second-staff-pass Q Creates throw-away players |
| `tools/create_staff.py` | 130 | Create a back-office staff account. The password is typed here, at the prompt: never put it in a file or a chat |
| `tools/e2e_audit.py` | 536 | End-to-end audit of the sweepstakes platform: player lifecycle, money, rules, staff workflows and dashboard. Runs in-process (FastAPI TestClient, simulated clock) so days can be advanced, then checks the ledger after every phase |
| `tools/lag_probe.py` | 110 | Is the casino slow on THIS machine? Measures what a player's shots actually cost, without a browser. 1 |
| `tools/stress_test.py` | 97 | Stress test: many simulated players fire shots (and other games) at a running server, then the ledger is checked |
| `tools/sweeps_pipeline_check.py` | 38 | Runs the PySpark pipeline over a small sweepstakes data set and checks that PSP reconciliation matches every purchase and redemption and that the regulatory report counts SC (not GC). Needs Java. python tools/sweeps_pipeline_check.py |
| `tools/verify_round.py` | 50 | Independent verifier for a provably-fair round (audit FM2-018) |

---

# Appendix D. Commit history

Working branch, newest first, everything that is not in `main`.

| Commit | Date | Message |
|---|---|---|
| `e0af4fe` | 2026-12-23 | Publish the reports of audit round 4 |
| `f0f331a` | 2026-12-23 | Fix the findings of audit round 4 |
| `2c395c0` | 2026-12-22 | Fix the short-term list of audit round 3 and book the jackpot pool in the ledger |
| `a226368` | 2026-12-22 | Fix the "before production" findings of the third audit |
| `9147ac0` | 2026-12-22 | Update audit state notes |
| `104fbd0` | 2026-12-22 | Publish the round 3 audit reports |
| `7c594c1` | 2026-12-22 | Fix the audit items required before the trial session |
| `2066635` | 2026-12-22 | Round 3 audit complete: Tech Lead rulings and remediation verification |
| `1c5d6d9` | 2026-12-22 | Round 3 audit: consolidated record |
| `1ae3e39` | 2026-12-22 | Round 3 audit: debate round 4 |
| `b6bc110` | 2026-12-22 | Round 3 audit: debate round 3 |
| `30a64ba` | 2026-12-22 | Round 3 audit: debate round 2 |
| `cc8076f` | 2026-12-22 | Round 3 audit: phase 1 reports, validation, debate round 1 |
| `8595927` | 2026-12-22 | Start round 3 audit workspace |
| `8fdfe9b` | 2026-12-21 | Fix Reef Blaster stop-start: raise per-player rate limit, keep AUTO on when throttled, cache blocked-state check; add lag_probe tool |
| `e494f00` | 2026-12-21 | UI: respect the 1.00 minimum stake (fish table sent 0.10-0.50 and got HTTP 422) |
| `301251a` | 2026-12-21 | Reef Blaster out-of-ammo banner: coin-aware wording and actions for sweepstakes accounts |
| `004ae12` | 2026-12-21 | Launchers: detect a busy port and allow CASINO_PORT |
| `2c9b91e` | 2026-12-21 | Make the single-writer lock work on Windows; keep the closed-trial launcher usable with staff MFA default |
| `7697293` | 2026-12-21 | Fix round-2 low findings: atomic signup, play idempotency, sanctions normalisation, finishing open rounds, ETL gate, read-path side effects |
| `f19378c` | 2026-12-21 | Fix round-2 mediums batch B: stuck purchases, keyed append-only staff audit log, per-player monitor, staff MFA, round verifier, backup tool |
| `da67064` | 2026-12-21 | Fix round-2 mediums batch A: ledger downgrade guard, snapshot chain verification, resolver grace period and PSP cancel, AMOE segregation, redemption AML re-check, approver sees proposed values |
| `83d5280` | 2026-12-21 | Fix round-2 critical/high: injective RNG message format (FM2-001), compare-and-set payouts, PSP idempotency, single-writer lock (FM2-002), env allow-list, ledger-key guard |
| `6dafd88` | 2026-12-21 | Round 2 audit complete: Tech Lead reports and remediation verification |
| `118e192` | 2026-12-21 | Round 2 audit debate record and state |
| `23ad052` | 2026-12-21 | Record round 2 interruption in audit state |
| `4acd349` | 2026-12-20 | Round 2 audit workspace and state notes |
| `4c0b379` | 2026-12-20 | Fix LOW findings: event outbox + atomic registration, CSP, strict money inputs, staff reset rules, claim error handling, per-player throttles |
| `dd5c42d` | 2026-12-20 | Fix medium findings batch 3: PSP recon breaks, liability reporting, max win, seed at rest, exact-RTP tests, house-negative alert, dependency lock |
| `df94547` | 2026-12-20 | Fix medium findings batch 2: proxy-safe rate limits, auth hardening, viewer PII masking, fail-closed defaults, password change |
| `45ddff6` | 2026-12-20 | Fix medium findings batch 1: ledger tamper-evidence, idempotency binding, payment attempt history, min stake, round expiry, payout re-checks |
| `fc8c8d3` | 2026-12-20 | Adapt simulator and e2e audit script to the FM-001..009 fixes; update notes |
| `9fb78d1` | 2026-12-20 | Fix FM-006 (cumulative credit caps, segregation of duties) and FM-009 (stuck payment resolver); add regression tests |
| `7702489` | 2026-12-20 | Update audit state notes |
| `e7bb199` | 2026-12-20 | Fix FM-004 (request-body handling outside global lock), FM-007 (AML holds), FM-008 (extend-only self-exclusion); add regression tests |
| `a657a8c` | 2026-12-20 | Update audit state notes |
| `9e4cf97` | 2026-12-20 | Fix FM-003 (back-office XSS) and FM-005 (two-person approval gaps, grant caps); add regression tests |
| `62595d5` | 2026-12-20 | Update audit state notes |
| `45d6288` | 2026-12-20 | Fix FM-001 (per-player RNG entropy) and FM-002 (Fruit Fiesta 100 pay scale); add regression tests |
| `6a62c2e` | 2026-12-20 | Add independent multi-agent platform audit workspace and reports |

`main` ends with `8916a93` (18 June 2024, "Removed the test file for testing"). Earlier commits are CI experiments of 2023/24.

---

# Appendix E. Findings of all four audits

Final lists by the Tech Lead. For rounds 1 to 3 the table shows the finding, not its present state. The state of each older finding was checked in round 4 (`audit_workspace_v4/techlead/REMEDIATION_VERIFICATION.md`), and what was fixed after that is in Appendix F.


## Round 1 (58 findings)

| Finding | Severity | Title |
|---|---|---|
| FM-001 | CRITICAL | Identical outcomes across accounts: nonce is per-player, server seed global, client_seed defaults to 'demo' (UI never sends one) |
| FM-002 | CRITICAL | Fruit Fiesta 100 pays ~115% RTP at default settings; unmonitored; test band accepts 70-130% |
| FM-003 | HIGH | Stored XSS: player-chosen username executes JavaScript in the staff back office (privilege escalation player -> staff) |
| FM-004 | HIGH | One unauthenticated half-open POST freezes the whole platform (global asyncio lock held while the request body is read) |
| FM-005 | HIGH | Two-person approval bypassed: a single admin can mint Sweeps Coins through unguarded sweeps settings |
| FM-006 | HIGH | Finance segregation-of-duties gap: sub-threshold credits unlimited in number; the same user can mint credit and approve the payout |
| FM-007 | HIGH | AML hold control defeated: one approval clears ALL open cases; a rejection 'escalates' (closes) cases so they stop blocking; finance (not admin) can release AML-held cash |
| FM-008 | HIGH | Self-exclusion can be shortened or cancelled immediately by the excluded player |
| FM-009 | HIGH | Payouts can get stuck in 'paying' / pending with no recovery path (PSP failure or crash between steps) |
| FM-010 | HIGH (GATE) | Production integrations absent: PSP, KYC, sanctions, geolocation are mocks; no RNG certification (READINESS GATE) |
| FM-011 | HIGH (GATE) | No refund / chargeback / auth-capture / webhook handling (READINESS GATE) |
| FM-012 | HIGH (GATE) | Player location and US state are self-declared; geo = country header only (READINESS GATE) |
| FM-013 | HIGH | Redemption payout has no destination/ownership binding; UI claims a 'verified payout account' |
| FM-014 | HIGH | Purchase -> 1x play -> cash-out loop with no automated AML/velocity/chargeback hold |
| FM-015 | MEDIUM | Non-CAS payout approval: double PSP payout possible beyond a single process; deposit/redemption limit races |
| FM-016 | MEDIUM | PSP reconciliation is circular, warning-only and misses duplicate payouts |
| FM-017 | MEDIUM | Ledger tamper-evidence is weaker than claimed: unkeyed recomputable hash chain, no DB-level immutability, transaction metadata outside the hash, tail truncation undetected |
| FM-018 | MEDIUM | Idempotency weaknesses: payload not bound to key; no key on /api/play; global keys on staff credits |
| FM-019 | MEDIUM | Failed payment attempts are deleted; PSP-success/ledger-failure leaves 'pending' with no audit trail |
| FM-020 | MEDIUM | No bank/clearing reconciliation; SC liability not recognised in the accounting model; no player-fund safeguarding model |
| FM-021 | MEDIUM | gold.player_balances pivots only cash/pending_withdrawal - SC/GC liabilities invisible to reporting |
| FM-022 | MEDIUM | No max-win/bankroll controls; progressive jackpot pool not ledgered; house account can go negative |
| FM-023 | MEDIUM | RNG server seed stored in plaintext in the database; single global seed predicts all outcomes to anyone who can read the DB |
| FM-024 | MEDIUM | Operator-adjustable, undisclosed RTP combined with a 'Provably fair' banner; no certification |
| FM-025 | MEDIUM | Small-stake rounding: effective RTP below stated; a 'win' can pay 0; no minimum stake |
| FM-026 | MEDIUM | Open multi-step rounds never expire; they block seed rotation and hold player funds |
| FM-027 | MEDIUM | Test suite coexists with critical defects: accepts 117% RTP, no concurrency / cross-account RNG tests |
| FM-028 | MEDIUM | Monitoring blind spots: RTP monitor covers 6 of ~73 games; no house-negative, issuance-velocity or round<->ledger alerts |
| FM-029 | MEDIUM | ETL: circular cross-checks, unauthenticated event files, SC mixed with USD in regulatory totals |
| FM-030 | MEDIUM | AML ETL feature wager_to_deposit_ratio sums stakes across all currencies including GC |
| FM-031 | MEDIUM | In-memory rate limits; leftmost X-Forwarded-For trusted; username-keyed lockout enables targeted DoS; shared limiter state behind a proxy |
| FM-032 | MEDIUM | Authentication weaknesses: no MFA, 8-char password minimum, PBKDF2-200k, long sessions, username enumeration (signup, timing) |
| FM-033 | MEDIUM | Viewer role can read PII (name, DOB, full ledger); PII stored in plaintext |
| FM-034 | MEDIUM | Insecure defaults and destructive tooling: CASINO_ENV defaults to dev; make demo/reset.bat wipe the default data folder |
| FM-035 | MEDIUM | Deployment/DR/migrations/supply chain: SQLite single writer, unpinned dependencies, no CI, no lockfile, ad-hoc ALTER migrations |
| FM-036 | MEDIUM | Bonus farming / multi-accounting: no identity uniqueness, mock KYC |
| FM-037 | MEDIUM | Self-excluded / suspended / region-blocked players cannot redeem their own Sweeps Coins (cash path allows withdrawal) |
| FM-038 | MEDIUM | Thin responsible-gaming tooling (limits, reality checks, loss limits, cool-offs) |
| FM-039 | MEDIUM | AMOE (free-entry) lacks evidence and independent control |
| FM-040 | MEDIUM | Approving a held withdrawal/redemption does not re-check suspension |
| FM-041 | MEDIUM | Withdrawal hold reason not persisted; reviewer queue omits suspension/AML status |
| FM-042 | MEDIUM | Package economics: SC per dollar >1 on large packages (p4999: 51 SC/$49.99; p9999: 105 SC/$99.99) gives a structurally negative house margin at normal RTP |
| FM-043 | MEDIUM | No player password change, reset, recovery, or session revocation |
| FM-044 | UNRATED - COUNSEL | Sweepstakes structure items: SC ~ price, AMOE, age floor, state list, rules text (COUNSEL) |
| FM-045 | LOW | Wallet.post has no currency validation; trial balance sums currencies |
| FM-046 | LOW | Compliance side effects and events published outside the money transaction; register() publishes before enrollment |
| FM-047 | LOW | Player name rendered unescaped (self-XSS); no CSP; session token in localStorage |
| FM-048 | LOW | Unhandled 500s on malformed inputs (level:abc; 2^70 deposit-limit) |
| FM-049 | LOW | PCI-scope claim (SAQ-A) vs mock checkout collecting PAN/expiry/CVC in the operator's DOM |
| FM-050 | LOW | create_staff --reset re-activates disabled staff, audits as 'system', no second person; reports success for non-existent usernames |
| FM-051 | LOW | redemption.fee_pct unvalidated: 100 wedges payout after PSP row; >100 negative payout |
| FM-052 | LOW | No request-body size limit (5 MB accepted) |
| FM-053 | LOW | _claim swallows every exception as 'already claimed' |
| FM-054 | INFORMATIONAL | Withdrawal wagering requirement is 1x on gross bets (design choice) |
| FM-055 | INFORMATIONAL | Boolean accepted as amount (coerced to 1); bo_credit bool guard unreachable |
| FM-056 | INFORMATIONAL | Verified strengths and positive observations (EV-037, corrected: monitor RTP covers 6 games) |
| FM-057 | INFORMATIONAL | Front-end money logic reviewed: no client-side manipulation path found |
| FM-058 | LOW | No velocity/throttle on gameplay and financial endpoints (amplifier for bot exploitation) |

## Round 2 (37 findings)

| Finding | Severity | Title |
|---|---|---|
| FM2-001 | CRITICAL | RNG message grammars are ambiguous: floats() and stream() hash overlapping strings, so a player can pre-compute a later round (money creation) |
| FM2-002 | HIGH | Payout / approval state transitions are read-check-write with no compare-and-set: two processes (or instances) pay the same withdrawal or redemption twice; the sweeps path leaves no trace in the ledger |
| FM2-003 | HIGH (READINESS GATE; MEDIUM as code defect) | No chargeback / refund / reversal / clawback and no PSP webhook handling (mock-by-design / absent integration) |
| FM2-004 | HIGH (READINESS GATE; MEDIUM as code defect) | Age, identity, US state and location are self-declared or mocked; reward and AMOE claims bypass request geolocation |
| FM2-005 | MEDIUM | Ledger tamper-evidence can be downgraded: hv=0 rows are accepted without the key, cached balances and emptied accounts are not verified |
| FM2-006 | MEDIUM | ledger.key lifecycle: stored beside the DB, silently regenerated if missing, doubles as the server-seed root, no backup/DR path |
| FM2-007 | MEDIUM | Monitor chain verification raises false CRITICAL 'hash chain broken' alerts under write load |
| FM2-008 | MEDIUM | Two-person approval shows the approver only a one-line summary: the proposed value of a sweepstakes setting is never displayed |
| FM2-009 | MEDIUM | An unconfirmed coin purchase stays 'pending' forever (customer may be charged with no coins); stuck purchases and stuck redemptions are invisible to monitoring |
| FM2-010 | MEDIUM | Stuck-payment resolver treats 'PSP has no record' as 'not paid' and returns the funds, with no age/in-flight guard and no PSP-side cancel |
| FM2-011 | MEDIUM | AMOE approval mints redeemable SC outside the segregation-of-duties rules: the same finance user can approve the free-entry request and then the player's redemption |
| FM2-012 | MEDIUM | A redemption in pending_review is not re-checked against AML cases opened after the request; finance can release it |
| FM2-013 | MEDIUM | Staff audit log is an unkeyed SHA-256 chain with no append-only protection; tail deletion is undetectable; approvals are mutable; the approver of a cash withdrawal is not stored on the payment |
| FM2-014 | MEDIUM | No identity de-duplication: unlimited free accounts farm signup/AMOE/reward coins; locked bonus is convertible to redeemable SC through winnings |
| FM2-015 | MEDIUM | Package economics: p4999 / p9999 carry 51 / 105 SC, redeemable at about $1 each after a single 1x bet |
| FM2-016 | MEDIUM | Check-then-act limits outside the DB transaction: daily deposit, purchase and redemption limits and the AMOE per-day cap can be doubled across processes; same-key concurrent request returns 500 |
| FM2-017 | MEDIUM | Any CASINO_ENV value other than exactly 'prod' silently disables start-up checks, docs/HSTS gating and the sweepstakes-only switch |
| FM2-018 | MEDIUM | Published fairness method does not describe most games; every game is labelled 'provably fair' and no verifier or cross-stream test exists |
| FM2-019 | MEDIUM | No per-player outcome/win-rate anomaly monitoring; ETL AML features cover cash only, so sweepstakes (SC) players are not monitored |
| FM2-020 | MEDIUM (pre-production control; LOW as code defect) | Back-office staff: password-only login (no MFA), tokens in browser storage, CSP allows 'unsafe-inline' script |
| FM2-021 | LOW | Signup creates the player, accounts and bonus coins BEFORE the credentials are validated: weak/invalid input leaves an orphan player holding 150,000 GC + 2.00 SC |
| FM2-022 | LOW | Idempotent replay at the service level returns the first record without comparing the request; /api/play has no idempotency key; staff-chosen keys share the global ledger key space |
| FM2-023 | LOW | Admin credit tooling: credit-only (no debit/reversal), credits to suspended players, omitted idempotency key generates a random key (double credit on retry) |
| FM2-024 | LOW | Progressive jackpot pool is an off-ledger counter (and pool is reduced by uncapped win); public pool makes the Grand positive-EV above ~10,166 SC |
| FM2-025 | LOW | GET /api/me can mint a referral reward (side effect on a read); streak update outside the claim transaction |
| FM2-026 | LOW | Small gaps: redemption fee difference not booked, AML case closed outside the money transaction, /api/open-round unthrottled |
| FM2-027 | LOW | Cash-model withdrawal controls are thin (no destination binding, no limits, lifetime wagering test, auto-pay when no hold) |
| FM2-028 | LOW | Scale and deployment traps: global lock, inline ETL, in-process limiters (memory keys never expire; behind a proxy without trust_proxy every client shares one address) |
| FM2-029 | LOW | ETL data-quality gate checks only cash_balance >= 0; negative pending or SC balances pass |
| FM2-030 | LOW | Bespoke slot engines (hold & spin, bingo, abyss, dragon-throne) have no exact-RTP tests; loose bands remain |
| FM2-031 | LOW | Sanctions screen is an exact lowercase match against a 2-name mock list (whitespace/diacritic bypass) |
| FM2-032 | LOW | Unhandled exceptions return HTTP 500: unknown payment id on withdrawal review; /api/client-log with a JSON list body (unauthenticated) |
| FM2-033 | LOW | A self-excluded or newly blocked player cannot finish an open multi-step round; the stake is forfeited after the TTL |
| FM2-034 | INFORMATIONAL | Trial balance sums all currencies; no account-type model |
| FM2-035 | INFORMATIONAL | silver_payments ordering by event_ts desc, status_rank may reorder equal-rank statuses |
| FM2-036 | INFORMATIONAL (COUNSEL) | Regulatory report counts SC as money per jurisdiction |
| FM2-037 | INFORMATIONAL / REJECTED | RTPS JS map is dead data (TS2-019, informational); EV2-028 'UI advertises static RTP' REJECTED/WITHDRAWN |

## Round 3 (92 findings)

| Finding | Severity | Title |
|---|---|---|
| FM3-001 | HIGH | $99.99 package pays more than it costs |
| FM3-002 | HIGH | Ledger forged without the key, accepted after a start |
| FM3-003 | HIGH | Restore replays seen random numbers |
| FM3-004 | HIGH | Excluded or blocked players cannot redeem |
| FM3-005 | HIGH | New account bypasses exclusion and per-person limits |
| FM3-006 | HIGH | Repeated valid logins stall the site |
| FM3-007 | HIGH | No refund, chargeback or webhook |
| FM3-008 | HIGH | Paytable unchanged when the return is lowered |
| FM3-009 | HIGH | State is self-declared |
| FM3-010 | HIGH | AML rules inert in sweepstakes mode |
| FM3-011 | HIGH | PSP, KYC, sanctions and geo are mocks (launch condition) |
| FM3-012 | HIGH | Oversized game options fill the disk |
| FM3-013 | HIGH | Card purchases can be cashed out at once: no waiting period and no return to the paying card |
| FM3-014 | MEDIUM | Play-through can be pre-paid |
| FM3-015 | MEDIUM | Audit log erased and re-chained |
| FM3-016 | MEDIUM | Payout grace period measured from the request |
| FM3-017 | MEDIUM | Compliance notes returned to the player |
| FM3-018 | MEDIUM | Prod starts with a placeholder free-entry address |
| FM3-019 | MEDIUM | 'approved' payout stranded by a crash |
| FM3-020 | MEDIUM | Mismatched idempotency keys accepted |
| FM3-021 | MEDIUM | Redemption fee read at payout |
| FM3-022 | MEDIUM | Rejecting one withdrawal clears another's AML case |
| FM3-023 | MEDIUM | 'Reported' case releases funds; one person can do both steps |
| FM3-024 | MEDIUM | Excluded player can double |
| FM3-025 | MEDIUM | Winning open rounds forfeited after 24 h |
| FM3-026 | MEDIUM | Staff and proxy login lock-outs |
| FM3-027 | MEDIUM | Free-entry approvals uncapped, one person |
| FM3-028 | MEDIUM | VIP grants escape the ceiling; bad settings accepted |
| FM3-029 | MEDIUM | Pipeline stops before the regulator report |
| FM3-030 | MEDIUM | Event ids reused after a restore |
| FM3-031 | MEDIUM | Back office blind in sweepstakes mode |
| FM3-032 | MEDIUM | Rewards, free entry and sign-up skip geo |
| FM3-033 | MEDIUM | Mail-in codes expire on review date |
| FM3-034 | MEDIUM | Staff tools can fork the audit chain |
| FM3-035 | MEDIUM | Cash payouts automatic with no ceiling |
| FM3-036 | MEDIUM | Win cap undisclosed; takes jackpot money |
| FM3-037 | MEDIUM | RG, tax, privacy and recovery functions missing |
| FM3-038 | MEDIUM | Integrity scans block play |
| FM3-039 | MEDIUM | Dates and jurisdiction unsigned; approvals rewritable |
| FM3-040 | MEDIUM | Nobody can open an AML case |
| FM3-041 | MEDIUM | Free-entry queue hides newer codes after 200 |
| FM3-042 | MEDIUM | Tiny redemptions hide later requests by other players |
| FM3-043 | MEDIUM | No payout destination exists |
| FM3-044 | MEDIUM | Unconfirmed purchase shown as approved |
| FM3-045 | MEDIUM | Regulator report overstates active players |
| FM3-046 | MEDIUM | Sign-up bonus farming |
| FM3-047 | MEDIUM | Wrong ledger key accepted at start |
| FM3-048 | MEDIUM | Rollback with old signed heads undetected |
| FM3-049 | MEDIUM | Double-click credits twice |
| FM3-050 | MEDIUM | RG markers mix coins; limit hits unseen |
| FM3-051 | MEDIUM | Open round blocks seed rotation |
| FM3-052 | MEDIUM | Deleted newest rows forgotten after a write |
| FM3-053 | MEDIUM | A full disk damages an event file for good and stops all reporting afterwards |
| FM3-054 | MEDIUM | Gaming tax is worked out per game with losses ignored, so it does not match the reported revenue |
| FM3-055 | MEDIUM | The read-only staff role can recover hidden player names and read suspension notes and free-entry codes |
| FM3-056 | MEDIUM | Anyone can slow the site with the public configuration page |
| FM3-057 | MEDIUM | The only purchase limit can be raised by the player to any amount after 24 hours |
| FM3-058 | MEDIUM | A '#' in the folder name makes backups empty while they report success, and breaks monitoring |
| FM3-059 | LOW | Broken audit chain raises no alert |
| FM3-060 | LOW | Only 9 of 73 games have a two-sided check |
| FM3-061 | LOW | Malformed Unicode gives 500 |
| FM3-062 | LOW | Empty name and year-1 birth dates accepted |
| FM3-063 | LOW | Double offered, then refused |
| FM3-064 | LOW | Round actions not idempotent; page sends no key |
| FM3-065 | LOW | Stated returns wrong for some games |
| FM3-066 | LOW | Page text contradicts the server |
| FM3-067 | LOW | Docs and test tools drifted |
| FM3-068 | LOW | Search text unescaped (self-inflicted only) |
| FM3-069 | LOW | Stale approvals; suspended player credited |
| FM3-070 | LOW | Double-click sends two deposits or withdrawals |
| FM3-071 | LOW | Payout reported on the request date |
| FM3-072 | LOW | Partial settings change resets other fields |
| FM3-073 | LOW | Prod starts with two-person control off or one admin |
| FM3-074 | LOW | AML case lost in a crash |
| FM3-075 | LOW | False tamper alarm after an upgrade |
| FM3-076 | LOW | GC balance labelled SC |
| FM3-077 | LOW | Operational security gaps (part a: MEDIUM) |
| FM3-078 | LOW | Recorded return differs from actual |
| FM3-079 | LOW | No constraints or tamper evidence on other tables |
| FM3-080 | LOW | Staff action and audit row saved separately |
| FM3-081 | LOW | Cash model live for old accounts in sweepstakes-only prod |
| FM3-082 | LOW | Stale approval overwrites a newer setting |
| FM3-083 | LOW | A slow alert service freezes the game while staff look at the health page |
| FM3-084 | LOW | Support staff can lift a fraud suspension alone and without a reason |
| FM3-085 | LOW | Windows launchers have untested weak points |
| FM3-086 | LOW | Raising the play-through multiplier applies to coins already cleared |
| FM3-087 | LOW | No alert when redemptions wait |
| FM3-088 | LOW | A winning 98% dice bet pays back less than the stake |
| FM3-089 | LOW | Requests by staff who have left can still be approved |
| FM3-090 | INFORMATIONAL | Grand jackpot share depends on stake |
| FM3-091 | INFORMATIONAL | Play replies expose the hidden return setting |
| FM3-092 | INFORMATIONAL | Jackpot gives players an edge above a pool of about 10,318 |

## Round 4 (68 findings)

| Finding | Severity | Title | State on 23 December |
|---|---|---|---|
| FM4-001 | HIGH | ETL stops after an olympus-gold round, or with an old jackpot pool | Fixed in `f0f331a` |
| FM4-002 | HIGH | After an official restore: paid prizes and withdrawals can be paid again; exclusions, suspensions, cases, limits, closures and staff switch-offs are gone; the event files keep what the ledger lost | Fixed in `f0f331a` |
| FM4-003 | HIGH | Names in non-Latin letters, blank names and '-' never match, so exclusion, suspension and duplicate checks do nothing; a non-Latin sanctions entry rejects every player with an empty name key | Fixed in `f0f331a` |
| FM4-004 | MEDIUM | Play-through compared as lifetime totals: old play pays for coins bought later; also after a refund | Fixed in `f0f331a` |
| FM4-005 | MEDIUM | Low-play AML rule avoided by splitting the request or by earlier play | Fixed in `f0f331a` |
| FM4-006 | MEDIUM | One admin clears a compliance case, then pays a large prize alone; also by reject and ask again | Fixed in `f0f331a` |
| FM4-007 | MEDIUM | Provider messages that arrive too early or whose amount does not fit are used up and cannot be worked on | Fixed in `f0f331a` |
| FM4-008 | MEDIUM | Cash chargebacks, provider-side refunds and returned cash payouts are never booked | Fixed in `f0f331a` |
| FM4-009 | MEDIUM | Production starts without a trusted source for the player's state | Fixed in `f0f331a` |
| FM4-010 | MEDIUM | Nightly AML finding opens a case only once per player and rule, for ever | Fixed in `f0f331a` |
| FM4-011 | MEDIUM | Another spelling of the birth date defeats self-exclusion, suspension and one account per person | Fixed in `f0f331a` |
| FM4-012 | MEDIUM | Late charge confirmation for a failed purchase is ignored without an alert | Fixed in `f0f331a` |
| FM4-013 | MEDIUM | A prize returned by a closed card goes to the same card again | Fixed in `f0f331a` |
| FM4-014 | MEDIUM | Rows can be changed unnoticed with file access: newest ledger or staff-log rows (with old signed heads put back); role, payout account and play-through values | Fixed; key and outside record should still move to another system |
| FM4-015 | MEDIUM | The fixed win limit lowers the return at high stakes; Mines goes on after the limit is reached | Fixed as far as the page and game end go; the limit itself is an owner decision |
| FM4-016 | MEDIUM | One admin pays past an open or reported case: split payments, reported status ignored, older approval still valid | Fixed in `f0f331a` |
| FM4-017 | MEDIUM | Prize and cash-out amounts are shown that are never paid | Fixed in `f0f331a` |
| FM4-018 | MEDIUM | The 'Time for a break?' message does not stop play: autoplay, the SPACE key and Reef Blaster's AUTO go on behind it | Fixed in `f0f331a` |
| FM4-019 | MEDIUM | Debt of a lost dispute cannot be settled | Fixed in `f0f331a` |
| FM4-020 | MEDIUM | Cash mode: large payouts go out without review, and old cash accounts stay open | Fixed in `f0f331a` |
| FM4-021 | LOW | Polling the summary delays the staff-log check and the outside record | Fixed in `f0f331a` |
| FM4-022 | LOW | Staff take-backs have no total limit | Fixed in `f0f331a` |
| FM4-023 | LOW | Cash withdrawals ignore 'return to source' | Fixed in `f0f331a` |
| FM4-024 | LOW | Crash between start anchor and commit blocks the next start | Fixed in `f0f331a` |
| FM4-025 | LOW | Closed account cannot collect less than 10 SC | Fixed in `f0f331a` |
| FM4-026 | LOW | Free-entry coins credited to a self-excluded or closed account | Fixed in `f0f331a` |
| FM4-027 | LOW | Referral reward stays after the friend's purchases are refunded | Fixed in `f0f331a` |
| FM4-028 | LOW | Take-back without a grant reference uses today's play-through factor | Fixed in `f0f331a` |
| FM4-029 | LOW | Tax list counts per account, not per person | Fixed in `f0f331a` |
| FM4-030 | LOW | Regulator report says 'reconciled' while payments are missing at the provider | Fixed in `f0f331a` |
| FM4-031 | LOW | Pipeline page can hide responsible-gaming alerts | Fixed in `f0f331a` |
| FM4-032 | LOW | Own-data file is incomplete; deletion is a manual decision | Fixed in `f0f331a` |
| FM4-033 | LOW | Upgrade can put a saved return below the allowed minimum | Fixed in `f0f331a` |
| FM4-034 | LOW | Tests, tools and texts promise more than they check | Fixed in `f0f331a` |
| FM4-035 | LOW | Live database and event files are readable by other local accounts | Fixed in `f0f331a` |
| FM4-036 | LOW | Sign-up opens with the birth date 1990-01-01 filled in | Fixed in `f0f331a` |
| FM4-037 | LOW | Self-excluded player can double an open blackjack hand | Fixed in `f0f331a` |
| FM4-038 | LOW | Deletion request can be marked done, nothing is deleted | Fixed in `f0f331a` |
| FM4-039 | LOW | Failed staff sign-ins are not in the staff log and raise no alert | Fixed in `f0f331a` |
| FM4-040 | LOW | Events relayed late are reported on the wrong day | Fixed in `f0f331a` |
| FM4-041 | LOW | AML rule skipped after a crash right after booking | Fixed in `f0f331a` |
| FM4-042 | LOW | Waiting period ignores card purchases made after the prize request | Fixed in `f0f331a` |
| FM4-043 | LOW | Partly lost dispute removes the whole sale from the summary | Fixed in `f0f331a` |
| FM4-044 | LOW | Refund message with another amount is booked at our amount | Fixed in `f0f331a` |
| FM4-045 | LOW | Interrupted upgrade reveals the seed of a round that is still open | Fixed in `f0f331a` |
| FM4-046 | LOW | X-Forwarded-For is trusted from local connections | Fixed in `f0f331a` |
| FM4-047 | LOW | New authenticator secret reuses the same mask | Fixed in `f0f331a` |
| FM4-048 | LOW | Different people with similar names are refused as the same person | Fixed in `f0f331a` |
| FM4-049 | LOW | Referral reward not paid while the referrer is suspended | Fixed in `f0f331a` |
| FM4-050 | LOW | A round cancelled by a restore still counts as play-through | Fixed in `f0f331a` |
| FM4-051 | LOW | Grand jackpot shown in full at stakes that pay only a part | Fixed in `f0f331a` |
| FM4-052 | LOW | A hand-made mark lets an old database copy pass the start check | Fixed in `f0f331a` |
| FM4-053 | LOW | The demo launcher opens the trial's data with the production rules off | Fixed in `f0f331a` |
| FM4-054 | LOW | Windows: the pipeline and the launchers have untested weak points | Open: never run on Windows by the developer |
| FM4-055 | LOW | A staff action is saved even when its log entry fails | Fixed in `f0f331a` |
| FM4-056 | LOW | Impossible sign-up data is accepted; broken text gives error 500 | Fixed in `f0f331a` |
| FM4-057 | LOW | Database backstops: nonsense rows accepted, false alarm after an upgrade | Fixed in `f0f331a` |
| FM4-058 | INFORMATIONAL | Support staff read detail and reported status of compliance cases | Fixed in `f0f331a` |
| FM4-059 | INFORMATIONAL | Return of the games: not shown on the page, but the play answer and history contain the setting | Open: owner's decision |
| FM4-060 | INFORMATIONAL | Self-exclusion from 1 day, never permanent | Open: owner's decision |
| FM4-061 | INFORMATIONAL | One process, one lock, one SQLite file | Open: long term |
| FM4-062 | INFORMATIONAL | Launch conditions: simulated payment, identity, sanctions and location vendors; draft rules; uncertified maths | Open: needs outside companies |
| FM4-063 | INFORMATIONAL | Search box runs typed markup | Fixed in `f0f331a` |
| FM4-064 | INFORMATIONAL | Jackpot pick is a show; near misses are made up by the page | Text corrected; keeping the animation is an owner decision |
| FM4-065 | INFORMATIONAL | A huge offset gives error 500 on two staff lists | Fixed in `f0f331a` |
| FM4-066 | INFORMATIONAL | Closing an account needs no password | Fixed in `f0f331a` |
| FM4-067 | INFORMATIONAL | Hourly reality check exists only in the page's memory | Fixed in `f0f331a` |
| FM4-068 | INFORMATIONAL | The staff tool can switch off the last admin | Fixed in `f0f331a` |

---

# Appendix F. Complete change record

Copy of `casino-demo/AUDIT_FIXES.md` at commit `f0f331a`. Later sections replace earlier ones: something listed as "not done" in an early round may be done in a later one.

### Audit fixes applied (user-authorized: FM-001, FM-002, FM-003, FM-005)

Pristine audited source remains untouched in `audit_workspace/src_original/casino-demo`.

#### FM-001: outcomes shared across accounts
- `casino/games.py`: RNG input is now `HMAC_SHA256(server_seed, "<player_id>|<client_seed>:<nonce>")` for single-step and multi-step games (new `_entropy_seed`). `fairness()["method"]` documents it. Stored `client_seed` is unchanged, so rounds stay verifiable.
- Not covered: colluding accounts can no longer share a stream, but the plaintext seed in the DB (FM-023), per-player nonces and the other findings are unchanged. Rotate the server seed after deploying. Rounds recorded before this change cannot be replayed with the new formula.
- `tests/test_security_ops.py:144`: the test that pre-computes a winning seed now uses `_entropy_seed` (formula change only).

#### FM-002: Fruit Fiesta 100 RTP
- `casino/slots.py:689`: pay scale 0.983 -> 0.83. Exact enumeration: RTP 1.1499 -> 0.9636 (siblings 0.94-0.97; README claim 95-96.5% now true).
- Not done: `monitor.py` EXPECTED_RTP still covers only 6 games; the loose 0.7-1.3 band in `tests/test_video_slots.py` is unchanged. Exact-RTP check added in new test.

#### Tests
- New: `tests/test_audit_fixes.py` (cross-account independence, verifiability, exact RTP of Fruit Fiesta 100).
- Full suite (excl. Spark e2e): all pass after the one test adaptation above. Spark e2e not re-run.
- The Tester's exploit tests that asserted the defect (identical streams, scout wins) now show the defect gone.


#### FM-003: stored XSS in the back office
- Root cause: `esc()` writes `&#39;` for a quote, but inline `onclick="credit('${esc(name)}')"` is decoded by the browser BEFORE the JS runs, so a username like `x');...//` broke out of the string.
- `casino/web/backoffice.html`: new `ja()` helper (JSON string literal, then attribute-escaped); all 17 inline-handler arguments now use `${ja(x)}` instead of `'${esc(x)}'`.
- `casino/auth.py`: usernames restricted to `[a-z0-9._-]{3,32}` (defence in depth; applies to new accounts only; existing accounts in a live DB should be reviewed).
- `casino/web/index.html`: `ME.name` is now escaped in the player UI pill (self-XSS).
- Not done: no Content-Security-Policy (the back office relies on inline script/handlers); full move to `addEventListener` + CSP is still recommended.

#### FM-005: two-person approval gaps
- `casino/platform.py`: `TWO_PERSON_SETTINGS = frozenset(sweeps.DEFAULTS)`: every sweepstakes setting (incl. wheel, tasks, streak, amoe, age_min) needs a second admin; new settings are covered automatically. Audit entries for setting changes now record old and new values.
- `casino/sweeps.py`: hard ceilings on any single free grant (`MAX_SC_GRANT` 100.00 SC, `MAX_GC_GRANT` 1,000,000.00 GC) in settings validation.
- Not done (other findings): sub-threshold finance credits (FM-006), role separation for payouts, issuance-rate alerts (FM-028).
- `two_person=False` still lets one admin change everything; keep it on in any real deployment.

#### Tests (updated)
- `tests/test_audit_fixes.py`: 27 tests (RNG, RTP, XSS encoding executed in node, username validation, two-person coverage, caps, audit values).
- `tests/test_sweeps.py::test_http_signup_play_store_redeem` was outcome-dependent on the old shared seed; it now derives the expected balance from the round result.
- Full suite excl. Spark e2e: all pass after these adaptations. Spark e2e not re-run.

#### FM-004: one half-open POST froze the whole platform
- `casino/api.py` `serialize` middleware now reads the full request body BEFORE taking the global lock (10 s timeout -> 408, >1,000,000 bytes -> 413, client disconnect handled) and exempts `/healthz` from the lock. Verified live against uvicorn with the Tester's probe: `/healthz` 0.0036 s while a half-open POST is pending (was an 8 s timeout).
- Also closes TS-028 (no body-size limit). Not covered: slow *headers* are handled by the server/proxy, not by this code; a reverse proxy with request timeouts is still recommended.
- The lock itself remains (SQLite single-writer); it is still the only thing masking EV-014 (double payout across processes), so do not run multiple workers.

#### FM-007: AML hold control defeated
- `casino/payments.py`: approving or rejecting a withdrawal no longer closes all AML cases. Approving while any case is open raises `aml_case_open` unless `aml_override=True`; the API grants that only to admins (finance still cannot release an AML-held cash withdrawal). Rejecting closes only the automatic `low_wagering_before_withdrawal` case for that request (funds are returned; the ratio is re-checked on each request); all other cases stay open.
- `casino/sweeps.py`: releasing a held redemption no longer closes cases.
- `casino/compliance.py`: `escalated` cases still block (`open_cases` includes them); new `resolve_case` is the only way to close a case (`cleared_by_<staff>` / `reported_by_<staff>`), exposed as admin-only `POST /api/backoffice/aml-cases/{id}/resolve` with a mandatory note, audited. Monitor counts open+escalated.
- Back office: admins get [clear] / [mark reported] links on a player's open cases.
- Behaviour change to be aware of: after an override-approved payout the case stays open and holds that player's later withdrawals until an admin resolves it.

#### FM-008: self-exclusion could be shortened
- `casino/compliance.py` `self_exclude`: extend-only (`until = max(new, current)`). No path lifts an exclusion; an expired one can be replaced. Any "revoke exclusion" feature should be a deliberate, staff-approved, cooling-off flow.

#### Tests
- `tests/test_audit_fixes.py` now has 36 tests (adds half-open/oversize requests against a live uvicorn thread, extend-only exclusion, AML override/case semantics, API roles). `tests/test_sweeps.py` AML test updated for the new semantics.

#### FM-006: finance segregation of duties
- `casino/platform.py`: unapproved staff credits are now capped cumulatively, not per call. In any rolling 24 h, one staff member's unapproved credits and one player's unapproved credits (any staff) may total at most `credit_approval_threshold` (1,000.00; GC on sweepstakes counted at 1/100); anything beyond that needs a second admin (the existing approval flow, which already blocks self-approval). Approved credits do not consume the cap. New `staff_credits` table (created automatically) records maker and approver.
- Segregation of duties: whoever credited a player (or approved a credit to them) cannot approve that player's cash withdrawal or redemption (`segregation_of_duties`). Rejecting is still allowed (it only returns funds). Applies when `two_person` is on.
- Not done: a per-staff hard daily ceiling even with approvals, reason taxonomy, issuance-rate alerts (FM-028), identity uniqueness / multi-account (FM-036).

#### FM-009: stuck payouts and deposits
- Unexpected PSP failures no longer surface as a bare 500 with a silent stuck row: deposits stay `pending`, payouts stay `paying` (funds stay ring-fenced) and the caller gets `payment_unconfirmed` / `payout_unconfirmed`.
- New resolver (`PaymentService.resolve_stuck`, `SweepsService.resolve_stuck`, `Platform.bo_resolve_stuck`): asks the PSP what actually happened (`psp.lookup(merchant_ref, direction)`; a real adapter must implement it against the provider's status API) and books it with the SAME idempotency keys as the normal path: PSP paid -> booked as paid; PSP has no payout -> compensating reversal returns funds (status `failed`); deposit charged -> credited; not charged -> `failed`. More than one PSP record, or an amount/currency mismatch -> refused for manual handling. Never retries a payout blindly.
- API: `GET /api/backoffice/stuck-payments` (finance), `POST /api/backoffice/stuck-payments/resolve` (admin); with `two_person` on it needs a second admin's approval (approval kind `stuck_payment`) and is audited.
- Also: `fee_pct` is validated to 0-50 (TS-016: a 100% fee wedged a payout).
- Not done: sweeps *purchases* stuck in `pending` after a PSP charge are not covered by the resolver; no back-office UI for the stuck queue yet (API only); no automatic timeout/scheduler; the MockPSP lookup stands in for a real provider status API.

#### Tests
- `tests/test_audit_fixes.py`: 50 tests (adds credit-splitting caps, segregation of duties, stuck withdrawal/deposit/redemption resolution in both PSP outcomes, idempotency, ambiguity refusal, maker-checker).

#### Collateral updates (needed by the fixes above)
- `casino/api.py`: simulator-only legacy review route takes `?aml_override=true` (refused in prod); `simulator/simulate.py` uses it for the large-depositor release. Spark e2e: 13 passed.
- `tools/e2e_audit.py` (the 286-check audit script): fixture funding now uses `admin_credit` (FM-006 caps repeated `bo_credit`); AMOE setting change goes through second-admin approval (FM-005); AML release no longer closes the case, an explicit admin resolve does (FM-007); whale funding raised because outcomes are now player-specific (FM-001). Result: 288/288 checks pass (two checks added).
- Final status: pytest 214 passed (excl. Spark e2e) + Spark e2e 13 passed + e2e_audit 288/288.

---
### Medium findings, batch 1 (ledger, payments, game rounds)

#### FM-017 ledger tamper-evidence, FM-018 idempotency, FM-045 currency (casino/wallet.py, platform.py, monitor.py)
- Append-only at the DB: triggers refuse UPDATE/DELETE on `postings` and `transactions`.
- Keyed hash chain (HMAC-SHA256, version 1): the key is `CASINO_LEDGER_KEY` or a random `<data_dir>/ledger.key` (0600) created on first start; it must be kept out of the database and backed up separately (losing it makes new-format chains unverifiable). The hash now also covers transaction metadata (type, currency, ref, player, idempotency key). Legacy rows (`hv=0`) still verify with the old formula, so existing databases keep working; new rows are version 1.
- Signed per-account chain heads (`chain_heads`) detect a truncated tail and forged heads.
- The monitor shares the same verifier (`verify_chains`) instead of a second, unkeyed copy.
- Residual risk: someone with both database write access AND the key (or DDL rights plus the key) can still rewrite history; the key must be protected like any signing secret, and an off-box anchor (periodic signed head export) is still recommended.
- FM-018: reusing an idempotency key with a different type/amount/player/legs now raises `IdempotencyConflict` (HTTP 409) instead of silently returning the old transaction. A true replay still returns the original. Still open: no idempotency key on `/api/play` (rounds), staff-supplied credit keys share the global key space.
- FM-045: a posting whose currency differs from its account's currency is refused.

#### FM-019 failed payments (casino/payments.py, sweeps.py)
- Declined/unconfirmed deposits and purchases are recorded in a permanent `payment_attempts` table (player, kind, amount, outcome, reason, ref; no card data) instead of being deleted.

#### FM-025 minimum stake (casino/games.py)
- Stakes below 1.00 (`min_stake` per jurisdiction, default 100 minor units) are refused; below that, integer payout rounding pushed effective RTP far under the stated one.

#### FM-026 open rounds (casino/games.py)
- Abandoned multi-step rounds forfeit after 24 h (`OPEN_ROUND_TTL_HOURS`; payout 0, stake kept, recorded as `{"expired": true}`) when seed rotation or a new multi-step round is attempted, so they no longer block rotation. Policy choice: forfeiture rather than refund, since a refund would let a player void a losing hand. Tell players about it in the rules. There is no background sweeper yet.

#### FM-040 / FM-041 payouts (casino/payments.py, sweeps.py, api.py, back office)
- Approving a held withdrawal/redemption re-checks suspension and refuses (rejecting is still allowed).
- The hold reason is persisted on the payment (`hold_reason`, added by an automatic ALTER for old databases) and the back-office queue now shows hold reason, suspension and the number of open AML cases.

#### Tests / collateral
- `tests/test_audit_fixes.py`: 65 tests. Two existing tamper tests now DROP the append-only trigger first (they simulate an attacker with DDL rights) and still require the chain to flag it. Two sweeps tests use stakes of 1.00 (the new minimum).
- Status: pytest 242 passed (incl. Spark e2e) and `tools/e2e_audit.py` 288/288.

---
### Medium findings, batch 2 (authentication, access control, defaults)

#### FM-031 rate limits / proxy trust (casino/api.py, platform.py)
- `X-Forwarded-For` is read from the RIGHT: the client address is the Nth entry from the right, N = `CASINO_TRUSTED_PROXY_HOPS` (default 1). Forged leftmost entries no longer let a client dodge limits.
- Login lockout is keyed by username AND address, so a stranger cannot lock a victim (or a staff member) out from their own address; a looser per-username ceiling (100 per 15 min; 50 for staff) still slows distributed guessing.
- Not done: limiter state is still in-memory per process (needs a shared store such as Redis before running more than one process).

#### FM-032 authentication (casino/auth.py)
- Player passwords: 10+ characters (was 8); new hashes use PBKDF2 600,000 iterations; older accounts verify with their stored count (`iters` column, added automatically) and are re-hashed on their next successful login.
- Login does the hash work for unknown usernames, removing the timing difference.
- Not done: staff MFA/TOTP, breached-password screening, signup `username_taken` still reveals which usernames exist (inherent to username-based signup; use email-based signup with enumeration-safe responses in production).

#### FM-033 viewer role (casino/api.py)
- The read-only `viewer` role now gets masked names (`A*** S***`), year-only date of birth, and no transaction list/recent rounds; `support` and above keep full detail. Not done: PII is still stored in plaintext in the database (encryption at rest / field-level encryption is a deployment decision).

#### FM-034 insecure defaults (platform.py, Makefile, run.bat, reset.bat, README)
- `Config.from_env()` now defaults to `CASINO_ENV=prod` (fail closed; start-up checks on, docs hidden). Local demos must set `CASINO_ENV=dev` (`run.bat` and `make api` do).
- `make demo` simulates into its own `demo-sim-data` folder instead of wiping the folder `make api` uses; `make clean` and `reset.bat` now ask before deleting.

#### FM-043 player account security (casino/auth.py, api.py)
- `POST /api/change-password` (verifies the old password, enforces the minimum, revokes every other session) and `POST /api/logout-everywhere`. Not done: password reset / recovery (needs a verified email or phone, which signup does not collect) and a button for these in the player UI.

#### Tests
- `tests/test_audit_fixes.py`: 73 tests. Status: pytest 250 passed (incl. Spark e2e), `tools/e2e_audit.py` 288/288.

---
### Medium findings, batch 3 (reconciliation, reporting, game economics, monitoring)

#### FM-016 PSP reconciliation (etl/jobs/recon_psp_settlement.py)
- Adds break types `duplicate_at_psp` (two different PSP references for one payment), `direction_mismatch`, `currency_mismatch` (besides missing/amount). Everything except `missing_at_psp` (possibly just settlement lag) is now a CRITICAL data-quality failure that stops the pipeline; `missing_at_psp` stays a warning. Tests (`tests/test_recon.py`) cover clean, duplicate payout, unknown PSP record, and lag.
- Still circular in one respect: the "our side" is built from our own events; a true bank-statement/clearing reconciliation (FM-020) is separate and not done.

#### FM-021 / FM-030 gold tables
- `gold.player_balances` now pivots GC, redeemable SC, locked SC and SC pending redemption, and `customer_liability` includes redeemable + pending SC (GC and locked SC reported but not counted).
- AML `wagered` / `wager_to_deposit_ratio` count cash rounds only (GC/SC stakes no longer inflate it). FM-029's currency mixing in the regulatory report is per-jurisdiction by design (a sweepstakes jurisdiction only has SC), so it was left as is; its "GGR vs ledger" check is still partly circular.

#### FM-022 max win (casino/games.py)
- Every round's payout is capped at `max_win` per jurisdiction (default 200 x the maximum stake); capped rounds are flagged `capped`/`uncapped_payout` in the outcome. Not done: the progressive jackpot pool is still not in the ledger, and when a jackpot win is capped the pool is still reduced by the uncapped amount; the house account can still go negative (alerted, see below).

#### FM-023 server seed at rest (casino/games.py)
- New server seeds are `HMAC(ledger key, salt)`; only `enc1:<salt>` is stored, so a database copy no longer reveals upcoming outcomes. Existing plaintext seeds keep working and are replaced at the next rotation (rotate the seed after deploying). The key file/env var must therefore be protected like a signing key and backed up separately.

#### FM-027 / FM-028 tests and monitoring
- New `tests/test_slot_rtp_exact.py`: exact RTP of all 47 classic-blitz/fruit slots must be 90-99% (this would have caught the 114.99% game; ~90 s). Bespoke slot engines, table games, hold & spin, bingo are still only sampled.
- Monitor: new table-free critical alert `house_negative:<game>` when any game's observed return is significantly above 100% (z > 4 after 3,000 rounds), regardless of whether it has an expected-RTP entry.
- Not done: house-negative balance, issuance-velocity and round-to-ledger reconciliation alerts.

#### FM-035 supply chain
- `requirements.lock.txt` pins the exact tested versions. Not done (needs your decision): CI (the repo has Jenkinsfiles), migration tooling to replace ad-hoc ALTERs, and a multi-writer database.

#### Not done in this batch, and why
- FM-020 (bank reconciliation / SC liability accounting / fund safeguarding) and FM-024 (RTP disclosure and certification): business/legal/accounting decisions.
- FM-036 (multi-accounting): needs real identity verification (document uniqueness, device signals); a name+DOB check is trivially evaded.
- FM-037, FM-038, FM-039, FM-042, FM-044: product, legal or business policy (redemption rights for restricted players, responsible-gaming feature set, AMOE evidence process, package pricing, sweepstakes structure) - for you and counsel.
- FM-015: the double-payout race is only live if the global lock is removed or several processes share one database; documented, not coded (needs compare-and-set status transitions plus a multi-writer database).
- FM-029 (partly), FM-046, FM-047 (CSP), FM-048 and the LOW/INFO items are untouched.

#### Tests
- Status: pytest 307 passed (incl. Spark e2e and the exact-RTP suite), `tools/e2e_audit.py` 288/288.

---
### LOW and INFO items

- **FM-046** compliance events (registration, KYC result, limits, exclusion, suspension, AML cases) now go through the wallet outbox. `Platform.register` runs player creation, accounts and sweepstakes enrolment in ONE transaction, so a failed enrolment leaves no player row and publishes no event.
- **FM-047** `Content-Security-Policy` header on every page and API response (self-only sources, no plugins, no framing, no base tag, forms only to self). It still allows inline script/style because both pages use them; moving them to files and dropping `'unsafe-inline'` is the remaining work. The player session token is still in `localStorage` (cookie-based sessions would need CSRF protection); the player-name escaping was done in batch 1.
- **FM-048 / FM-055** money fields are strict integers (JSON `true`, floats and strings are refused) with an upper bound of 10^12 minor units; malformed VIP/claim kinds return 4xx instead of 500.
- **FM-049** the payments docstring no longer overstates SAQ-A: it says hosted PSP fields are required and the demo checkout form is a stand-in.
- **FM-050** `tools/create_staff.py --reset` fails for unknown usernames, refuses to touch a disabled account unless `--reactivate` is given, and audits as `os:<operator>` instead of `system`.
- **FM-051 / FM-052** already fixed earlier (fee limit; request-body cap).
- **FM-053** `_claim` only turns a duplicate-key error into "already claimed"; other database faults surface.
- **FM-058** per-player throttles: 240 rounds/actions per minute and 20 money operations per minute (`CASINO_PLAYS_PER_MINUTE`, `CASINO_MONEY_OPS_PER_MINUTE`). `tools/stress_test.py` needs these raised.
- **FM-054 / FM-056 / FM-057** informational (design choice, strengths, front-end review): nothing to change.
- Status: pytest 314 passed, `tools/e2e_audit.py` 288/288 (it now runs with the throttles lifted).

---
### Round 2 audit: critical and high findings (FM2-001, FM2-002) + closed-trial companions

#### FM2-001 CRITICAL: ambiguous RNG message format (casino/rng.py, games.py, slots.py, api.py)
- New `casino/rng.py` is the ONE place randomness is derived. Message: `v2|<purpose>|<len>:<entropy>|<nonce>[|<block>]` with purpose in {floats, roll, stream, boost} and the entropy length-prefixed, so no player-chosen value can shift field boundaries; the mapping is injective (property-tested). `floats()`, `roll()`, `stream()` and the slot `:boost` wheel (formerly an aliasable `entropy + ":boost"`) all use it. The entropy itself is `<len(pid)>:<pid>|<client_seed>`.
- Secondary defence: client seeds are limited to `[A-Za-z0-9_-]{0,64}` (API 422, service `invalid_params`).
- The published `/api/fairness` method string describes the new format; reference implementation in `casino/rng.py`.
- Seeds created before this change are marked grammar 1 and are retired automatically at the next start-up (revealed, so old rounds stay verifiable under the OLD format; a new seed is created). If a multi-step round is open the rotation is postponed with a warning; rotate once no round is open. Rounds made before the change can no longer be replayed with the new published formula.
- Forensics still advisable: review accounts/redemptions made before this fix for large first-round wins on high-multiplier bets.
- Not done: an independent RNG review/certification; multi-block previews were never executed by the auditors.

#### FM2-002 HIGH: payout/approval races (payments.py, sweeps.py, platform.py)
- Compare-and-set transitions: withdrawal `held -> approved|rejected`, `approved -> paying`, `paying -> paid|failed`, deposit `pending -> completed|failed`, redemption `pending_review|held -> approved|rejected`, `approved -> paying`, `paying -> paid|failed`. A second caller (another thread, process or instance) gets `not_held` / `not_pending` before any PSP call or refund. Reject claims the row and posts the refund in ONE database transaction.
- The PSP interface is idempotent per merchant reference (a duplicate payout/charge returns the first PSP reference; a different amount for the same reference is refused). A real adapter must send the payment id as the provider's idempotency key.
- Daily deposit limit, store-purchase limit and redemption limits are checked and recorded in ONE transaction (in-flight deposits/purchases count), so two processes cannot both spend the same allowance.
- Single-writer lock: `Config.from_env()` (the production path) refuses to start a second process on the same data folder (`CASINO_ALLOW_MULTI_WRITER=1` overrides). Verified live: second uvicorn exits with an explanatory message; the first keeps serving.
- Evidence: the thread-race test (`test_fm2_002_threads_racing_approve_and_reject`) fails on the pre-fix snapshot and passes now. The single-process sequential checks pass on both.
- Still true: SQLite remains a single-writer database; a real multi-writer deployment needs a database with row locking, plus PSP-side idempotency and automatic (scheduled) reconciliation.

#### Companions from the Tech Lead's "ready only after critical fixes" list
- `CASINO_ENV` must be exactly `dev` or `prod` (a typo such as `production` used to disable every production safeguard).
- A missing `ledger.key` is no longer replaced silently when the database already holds keyed data (the platform refuses to start); a brand-new data folder or a legacy unkeyed one still creates a key.

#### Not done (readiness gates or medium findings; need decisions or integrations)
- FM2-003 chargebacks/refunds/webhooks and FM2-004 real identity/age/geolocation: integrations with a PSP and KYC vendor.
- FM2-007 (keyed-chain `hv=0` downgrade), FM2-005/008/009/010 etc. and all other medium/low round-2 findings.

#### Tests
- `tests/test_audit_fixes.py`: 99 tests. Status: pytest 329 passed (incl. Spark e2e and the exact-RTP suite), `tools/e2e_audit.py` 288/288.

---
### Round 2 audit: medium findings, batch A (ledger verification, resolver, approvals)

- **FM2-005 ledger downgrade (wallet.py):** `ledger_meta` stores a signed `legacy_cutoff` (the last posting that predates keyed hashing). Every posting after it must be keyed; keyed rows may not be followed by legacy rows; a forged cutoff, a missing signed head, an emptied account or a cached balance that differs from the sum of its postings all make `verify_chain()` report the account. Existing unkeyed databases are adopted at first start with a key and keep verifying.
- **FM2-007 false monitor alarms (wallet.py):** the whole chain check runs in one read transaction (a snapshot), so a monitor connection verifying while another connection commits sees a coherent ledger. The regression test (250 plays with a concurrent verifier) shows 123 false alarms on the pre-fix code and 0 now.
- **FM2-008 approver sees the value (platform.py, back office):** a setting-change request now carries `current` and `value`, its summary reads `change sweepstakes setting 'x': <old> -> <new>` (clipped), and the approval card shows both.
- **FM2-010 stuck-payment resolver (payments.py, sweeps.py):** "the PSP has no record" is only acted on after 15 minutes (`too_recent` otherwise) and after the reference is cancelled at the PSP (`psp.cancel`, new `psp_cancelled` table in the mock; a real adapter must call the provider's void/cancel API). A late execution of a cancelled reference is refused.
- **FM2-011 AMOE segregation (platform.py):** approving a free-entry request is logged (`staff_credits.kind='amoe'`), so the same person cannot then approve that player's redemption. AMOE does not consume the staff-credit cap.
- **FM2-012 redemption AML re-check (sweeps.py, api.py):** approving a `pending_review` redemption now re-checks AML cases opened after the request; with an open case it needs an admin (`aml_override`), as for cash withdrawals. The case stays open.
- Status: pytest 338 passed, `tools/e2e_audit.py` 288/288.

---
### Round 2 audit: medium findings, batch B

- **FM2-009 stuck purchases (sweeps.py, platform.py, api.py, monitor.py):** an unconfirmed coin purchase is now reported as `payment_unconfirmed` (it used to surface as a raw error) and stays `pending`; new `stuck_purchases()` / `resolve_stuck_purchase()` (PSP charged -> coins issued through the same path and idempotency keys as a normal purchase; no charge -> after 15 min and a PSP-side cancel, marked `failed`). The back-office stuck queue and `/api/backoffice/stuck-payments/resolve` accept `kind=purchase`; the monitor's "stuck payments" alert counts stuck purchases and redemptions.
- **FM2-013 staff audit log and approvals (staff.py, payments.py):** audit rows are now HMAC-keyed (legacy rows adopted via a signed cutoff), the log and the approvals table are append-only by trigger (a decided approval and its request fields cannot change), and a signed head detects a deleted tail or emptied log. `payments.decided_by/decided_at` record who approved or rejected a held withdrawal.
- **FM2-019 per-player monitoring (monitor.py):** the monitor lists players (per coin) with 20+ rounds who won at least 2x their stakes with 50.00+ net profit (warning for SC/cash, info for GC).
- **FM2-020 staff MFA (staff.py, platform.py, api.py, back office, tools/create_staff.py):** RFC 6238 authenticator codes (verified against the RFC vectors), one-time use per 30 s step, secret stored masked with a key-derived mask. `CASINO_REQUIRE_STAFF_MFA` (default on in prod): unenrolled staff cannot sign in and prod refuses to start while any active staff account lacks it. Enrol with `tools/create_staff.py --enroll-mfa --username NAME`; the sign-in form has a code field. Not done: recovery codes, per-device trust, MFA for the player side.
- **FM2-018 verifier (tools/verify_round.py):** standard-library-only re-implementation of the published formula so players and auditors can check any round after the seed is revealed.
- **FM2-006 key lifecycle (tools/backup_db.py):** consistent online backup with an integrity check; the ledger key is deliberately not copied and must be backed up separately. (Silent key regeneration was fixed in the round-2 critical/high batch.)
- Not done: FM2-014 identity de-duplication (needs real KYC: document uniqueness, device signals), FM2-015 package economics (business decision), FM2-003/004 gates; the low/informational round-2 items.
- Status: pytest 354 passed, `tools/e2e_audit.py` 288/288.

---
### Round 2 audit: low findings

- **FM2-021 signup atomicity (api.py, auth.py):** credentials are validated BEFORE anything is created (`validate_credentials`), and the player, bonus coins and login are created in ONE transaction, so a late failure leaves no orphan player or bonus.
- **FM2-022 idempotency (api.py, games.py):** `/api/play` accepts an optional `idempotency_key`; a retry returns the original round (`replayed: true`) instead of playing and charging twice; the same key with a different game/stake is a 409. Staff credit keys are now namespaced (`staffcredit:<key>`) so they cannot collide with system ledger keys. Not done: other service-level replays still return the first record without comparing every field.
- **FM2-023 credit tooling:** the credit API now requires an idempotency key (a retry without one used to credit twice) and refuses suspended players. Still credit-only: there is no debit/reversal tool.
- **FM2-025 read-path side effect (api.py):** `/api/me` no longer pays referral rewards; they are paid when the friend's first round or purchase happens.
- **FM2-026 (partly):** `/api/open-round` is throttled. Not done: booking the redemption-fee difference, and moving AML-case closure inside the money transaction.
- **FM2-028 limiter memory (security.py):** expired keys are reclaimed. Not done: scale traps that need infrastructure (shared limiter store, multi-writer database, ETL off the request path).
- **FM2-029 ETL gate (gold_player_balances.py):** the quality gate also rejects negative pending-withdrawal, GC, redeemable-SC, locked-SC and pending-redemption balances. (No dedicated Spark test was added for this.)
- **FM2-031 sanctions screen (compliance.py):** names are normalised (accents, case, punctuation, repeated spaces, word order) before matching. Still a two-name mock list; a real screening vendor is required.
- **FM2-032 unhandled 500s:** an unknown payment id returns 404; `/api/client-log` accepts any JSON body.
- **FM2-033 open rounds (compliance.py, games.py):** `act()` lets a player finish an ALREADY OPEN round after self-excluding or after their state became blocked (KYC, suspension and location still apply); nothing new can be started.
- Not done: FM2-024 (jackpot pool is still an off-ledger counter and is reduced by an uncapped win), FM2-027 (cash-model withdrawal controls), FM2-030 (exact-RTP tests for the bespoke slot engines), and the informational items FM2-034..037.
- Status: pytest 362 passed, `tools/e2e_audit.py` 288/288.

---
### Windows compatibility fix
- The single-writer lock used `fcntl`, which does not exist on Windows (the app would have crashed at start-up there). It now uses `msvcrt.locking` on Windows. This path could not be run in the Linux build environment, so it is untested on a real Windows machine.
- `run_trial.bat` sets `CASINO_REQUIRE_STAFF_MFA=0` so the closed-trial first login works (staff two-factor is on by default in `prod`).
- `run_trial.bat` / `run.bat` check whether the port is free (default 8000, override with `set CASINO_PORT=8001`) and print the owning process id instead of a bind error.
- Reef Blaster "Out of ammo" banner: for sweepstakes accounts it now names the coin, offers "Open the Store" instead of the cash-model "Add 1,000.00", and offers "Play with Gold Coins" when the Gold Coin balance still covers a shot.
- **Regression fixed (found by manual UI testing):** the minimum stake (1.00, FM-025) made Reef Blaster spam HTTP 422 because the UI still offered bets of 0.10-0.50 (and defaulted to 0.50 on Sweeps Coins). The bet steps now start at 1.00, the stake field minimum is 1, the default after switching to SC is 1.00, the shooter's `stakeC()` never sends less than 1.00, and the error text names the real range.

---
### Lag investigation (Reef Blaster "stops, then starts again")

Measured, not guessed (Linux build box; scripts in the session scratchpad):
- **Server cost per shot is tiny:** about 1.2 ms of service time (one database commit per round), 3.5 ms median / 6.5 ms p99 round trip over real HTTP, `/api/history` 2.4 ms. Not the cause on this box.
- **Background monitor does not freeze gameplay:** a full ledger verification took 148 ms for 18k postings and 666 ms for 89k postings, but the longest stall seen by other threads was 21 ms. The monitor's regular checks cost about 21 ms.
- **Headless-browser run (AUTO fire, 100 s):** no frame over 100 ms, one 53 ms long task. Shots per 10 s varied between 12 and 37 because the game itself caps bullets in flight at 10 and slows firing when 12 results are queued.
- **CONFIRMED CAUSE:** my own per-player speed limit (FM-058, 240 rounds/minute). The UI fires once per 190 ms while the button is held or AUTO is on (up to 316 shots/min; a 60 fps display fires faster than the 30 fps headless browser did, which reached 222/min). Replaying the UI cadence against the real server: shot 241 at 45.7 s was refused with 429 ("too many attempts, try again in 1 minute"), 76 of 395 shots were refused in 75 s, and the UI switched AUTO off and stopped firing until the player clicked again.
- **Another non-bug pause:** when the balance is low, the game reserves each bullet's stake and waits ("Waiting for your shots to land...") until results come back.

Fixes: the default limit is now 600/minute (`CASINO_PLAYS_PER_MINUTE`); when the server does say "too many requests" the shooter pauses for 3 s and keeps AUTO on instead of switching it off; the per-round blocked-state check no longer deep-copies every setting on each shot (about a quarter of the per-round CPU). New `tools/lag_probe.py` measures disk commit time and shot round trips on the player's own machine. Not testable here: Windows disk/antivirus commit cost, GPU rendering on a real display, and sound playback.

---
### Fixes before the trial session (round 3 audit, "Immediate" list)
Each has a regression test in `tests/test_trial_fixes.py`; the tests were first run against the audited version, where they failed.
- **FM3-012 / game options:** every game accepts only the options it uses; roulette bets only type, amount and value; `/api/play` and `/api/act` bodies are limited to 16 kB. Old tests that sent options no game reads were corrected.
- **FM3-006, FM3-056 / login floods:** password hashing runs outside the global lock with a cap on parallel hashes; all sign-in attempts are counted (20 per account and address, 120 per address, per 15 minutes), before the slow check, so parallel guesses cannot outrun the limit; 10 sessions per player. `/api/config` is cached. Measured live with 20 clients: a shot takes about 56 ms (audit: about 7 s).
- **FM3-002, FM3-015, FM3-047 / signed records:** the app and every staff tool refuse to start when the ledger or audit signature records are missing or were made with another key, or when the server seed does not match its published hash. `CASINO_ADOPT_LEGACY=1` adopts a pre-signature database, once and on purpose. Stray spaces around `CASINO_LEDGER_KEY` are ignored. Audit entries and their signature are written together, and a deleted entry is no longer covered by the next one (FM3-052).
- **FM3-003 / restore:** every server start begins a new seed; rounds open across a restart keep theirs, which is published once they end. A restored backup also signs everybody out and refunds open rounds. Not covered: a data folder copied by hand gets a new seed, but its open rounds stay open.
- **FM3-058 / backup and monitoring:** folder names with `#`, `%` and `?` work; a backup is compared with its source table by table; `--restore` added and tested live. Event ids are random, so events after a restore are not dropped as duplicates (FM3-030).
- **FM3-053 / event files:** a half-written line is removed and the event sent again.
- **FM3-001 / packages:** $49.99 now carries 50 SC and $99.99 carries 100 SC. A package whose SC could be turned into more than its price cannot be saved, and one saved earlier is not sold.
- **FM3-008 / paytables:** the published slot and scratch prizes follow the return setting; the page fetches them again when a game or paytable is opened. The wrong sentence in the shooter help is gone.
- **FM3-026 / staff sign-in:** being asked for the code no longer counts as a failure, success clears earlier mistakes, 20 failures per address instead of 5. `CASINO_GEO_HEADER` without `CASINO_TRUST_PROXY` is refused in prod. Two-factor is on in `run_trial.bat`, with step-by-step set-up (`create_staff.py --enroll-missing`).
- **FM3-085 / Windows launchers:** Windows line endings (kept by `.gitattributes`), an interrupted install is noticed and finished, settings do not leak into the command window, `reset.bat` deletes nothing while the casino runs. NOT run on Windows: checked as text only.

---
### Fixes before production (round 3 audit, roadmap section 2)
Everything here runs against the MOCK payment and identity vendors. It does not make the platform ready for real money, and it is not a statement of legal compliance.
Tests: `tests/test_preproduction_fixes.py`, `test_preproduction_payments.py`, `test_preproduction_reports.py`, and `tools/browser_preproduction.js` for both web pages.

- **FM3-005, FM3-046 / one person (identity.py, compliance.py):** a second sign-up with a matching name and the same birth date is refused with a neutral message; exclusion covers every account of the person. False names still get past it.
- **FM3-043, FM3-013 / where prizes go (payouts.py):** payout account in the player's own name (password needed, a changed one waits 24 hours), card money returns to the card first, 14 days' wait after a card payment.
- **FM3-007 / money that comes back (disputes.py):** refunds, disputes, returned payouts, signed provider messages applied once, staff debit. Coins already used become a debt held back from later prizes.
- **FM3-016, 019, 021, 044 / payout states:** no refund unless the provider confirms that no money moved; the fee is fixed when the prize is requested; messages say what really happened.
- **FM3-010, 040, 022, 023, 017 / compliance (aml.py):** coin rules for totals, speed, declined cards and little play; staff can open cases; a reported case stays on hold until another admin releases it; players no longer see that a review exists.
- **FM3-004 / prizes of excluded players and closed states:** prizes already won can be collected. Setting `wind_down`; counsel must confirm. The play-through is not waived.
- **FM3-018, 033, 041 / free entry:** the arrival date decides, search and paging for staff, the store stays closed with real payments until the mailing address is set.
- **FM3-036, 025 / games:** the page shows the capped prize; an unfinished round ends at its present value instead of being lost. The cap and the rule are published.
- **FM3-057, 037 / player protection:** operator maximum for the daily purchase limit, loss limit, hourly reality check, acceptance of the rules, own-data download, account closing, yearly prize list.
- **FM3-039, 048, 052, 034 / tamper checks (anchors.py):** date and licence are signed too, approvals are signed, and an old copy of the database is refused at start.
- **FM3-029, 045, 050, 053, 054 / reports:** a payment difference marks the report "not reconciled" instead of stopping it; players counted once; tax on the daily net; refunds and disputes included; new alerts become cases.
- **FM3-032 / location:** checked at sign-up as well; state header supported. A location vendor is still missing.
- **Older tests changed because the rule changed (none deleted):** expired rounds, ledger row version 2, sign-up location, hidden hold status, the $5,000 maximum, Sweeps Coins counted in the AML table, prizes of excluded players.
- **Not done, needs others:** the real vendors (FM3-011, FM3-009), legal opinions per state, game and random-number certification. Not run here: Windows launchers and the Python browser tools (their sign-up was updated).

---
### Short-term fixes (round 3 audit, roadmap section 3, and the jackpot pool)
Still against the MOCK payment and identity vendors; not a statement of legal compliance and not clearance for real money.
Tests: `tests/test_shortterm_games.py`, `tests/test_shortterm_staff.py`, and new checks in `tools/browser_preproduction.js`.

- **FM3-020, 064, 049, 070 / repeated requests:** a key stands for one exact request (a different amount, game or player with it is refused, 409); every round has a key, every move a number (`seq`), so a lost answer can be asked for again. Buttons on both pages lock and keep their key until the server has answered.
- **FM3-027 / free entry:** a note is always needed; above 250 SC per staff member in 24 hours a second admin approves; an alert above 1,000 SC in total.
- **FM3-028, 072, 082 / settings:** VIP grants and tasks have ceilings, a partial change keeps the other fields, an approval made for an older version of a setting is refused.
- **FM3-069, 089 / approvals:** a request lapses after 72 hours (`CASINO_APPROVAL_TTL_HOURS`), and when its requester is no longer active; suspension is checked again when a credit is approved.
- **FM3-073 / start in prod:** refused with fewer than two active admins or without two-person approval, unless `CASINO_ACCEPT_SINGLE_ADMIN=1`. `run_trial.bat` sets it, for a closed trial only.
- **FM3-055, 084 / roles:** viewers get no names, reasons, codes or transactions and cannot search by name; lifting a suspension needs a reason, and one for fraud, disputes or legal reasons needs finance or an admin.
- **FM3-031, 042, 059, 060, 083, 087 / monitoring:** figures per coin, a two-sided check for all games of pure chance (upper limit for games of skill), alerts for a changed staff log, waiting prizes, many free entries and a jackpot difference; a slow alert service no longer holds up the page. Prizes: minimum 10 SC, 5 open requests per player, paged queue.
- **FM3-038, 056 / speed:** ledger, staff-log and health scans run outside the global lock.
- **FM3-063, 065, 066, 076, 088 / game and page texts:** Double is hidden above the maximum stake, the stated returns are the exact or simulated ones (`casino/returns.py`), a balance carries the coin of its round, dice targets end at 96.
- **FM3-078 / return setting:** the setting is now the real return of the game (before, it was a share of a nominal 96%). Saved settings are converted once so that players keep getting what they got.
- **FM3-086 / play-through:** a changed multiplier counts for coins given from then on.
- **Jackpot pool (FM2-024):** the Grand pool is an account of the main ledger; an existing pool is booked once at the first start. Known and unchanged: Gold of the Titans returns more at small stakes, because the Grand is paid in full from a stake of 10.00. Above a pool of about 10,318.00 the best return passes 100%; the back office then shows a note. Changing that is a decision about the game.
- **Older tests changed because the rule changed (none deleted):** small prizes in tests switch the minimum off, free-entry approvals carry a note, reinstating carries a reason, one-admin starts say so, viewers see "held" instead of the reason, paytables follow the real return.
- Not run here: the Windows launchers and the Python browser tools (both were edited).

---
### Fixes after audit round 4
Still against the MOCK payment, identity and location vendors. Not a statement of legal compliance and not clearance for real money.
Tests: `tests/test_round4_restore.py`, `tests/test_round4_rules.py`, and new checks in `tools/browser_preproduction.js`, `tools/e2e_audit.py` and `tools/sweeps_pipeline_check.py`.

- **FM4-001 / reports:** jackpot entries in the ledger no longer stop the pipeline.
- **FM4-002, 050, 052 / restore (recovery.py):** the replaced database is compared with the backup; protections are put back, payments since then are listed, and the casino stays closed until an admin has settled and checked them. The restore mark is signed. Cancelled rounds do not count as play-through.
- **FM4-003, 011, 048, 056 / who is who:** names in every script and one spelling of birth dates; impossible names and dates are refused; similar names open a case instead of a refusal.
- **FM4-004, 028 / play-through:** counted per grant of coins, with the factor of that grant.
- **FM4-005, 010, 041 / money-laundering rules:** split requests and earlier play no longer avoid the low-play rule; nightly findings can open a new case; rules skipped by a crash are caught up.
- **FM4-006, 016, 020, 022 / second person:** needed for payouts of players with a recent, open or reported case, however the amount is split; large cash payouts wait for review; take-backs have a daily total.
- **FM4-007, 008, 012, 019, 043, 044 / provider messages (disputes.py):** early or unfitting messages are kept, tried again and shown to staff; cash disputes, refunds and late charges are booked; debts can be settled.
- **FM4-013, 023, 025, 042 / payouts:** not to a card that returned the money, cash goes back to its source first, small remainders of closed accounts can be collected, later card purchases count for the waiting period.
- **FM4-014, 047, 055, 057 / tampering:** staff accounts and payout accounts are signed, missing last rows are noticed, a staff action and its log entry stand or fall together, the database refuses nonsense values.
- **FM4-015, 017, 051, 064 / amounts on the page:** nothing above the win limit is shown, the Grand is shown for the chosen stake, Mines and Hi-Lo cash out at the limit, the rules say that the return is lower where the limit applies, and the page says that the spin has already decided the jackpot pick.
- **FM4-018, 036, 063, 066, 067 / player page:** the break message stops autoplay, automatic fire and keys, and a reload does not restart the hour; no birth date is filled in; typed search text is not run; closing an account needs the password.
- **FM4-009, 046, 053 / start:** production needs a trusted source for the state; forwarded addresses are ignored unless set up; `run.bat` does not open the trial's data.
- **FM4-021, 024, 030, 031, 035, 039, 040, 058, 065, 068 / operations:** staff-log checks on time, a crash at start does not block the next one, honest "reconciled", nothing hidden in the pipeline page, private data folder, failed staff sign-ins logged, events and withdrawals on the right day, support does not see that a case was reported, the last admin cannot be switched off.
- **FM4-026, 027, 029, 032, 033, 037, 038, 045, 049 / accounts and games:** no free-entry coins for excluded players, referral rewards follow refunds, tax list per person, complete own-data file, deletion really deletes, no double for excluded players, safe upgrades.
- **Older tests changed because the rule changed (none deleted):** production settings carry a state header, closing an account sends the password, a restore is opened by an admin first.
- **Not fixed, on purpose or because others are needed:** real vendors and certified maths (FM4-062), one process with one SQLite file (FM4-061), Windows never tried (FM4-054; launchers edited as text), the return setting stays in the play answers because players need it to check a round (FM4-059), the shortest and longest exclusion period (FM4-060). The last two are the owner's decision.


---

# Appendix G. The owner's requests, in order

Times in UTC. Long pasted texts are described in brackets.

| Time | Request |
|---|---|
| 2026-12-20 18:09 | (Zip with the code, and the audit instruction in Appendix H) |
| 2026-12-20 18:20 | "why did u force me to autocompact wahts going on here" |
| 2026-12-20 18:22 | "so why is it at 400k tokens not 1 mil i dont want to autocompact unless i need to near 1 mil" |
| 2026-12-20 18:29 | (Rules for context compaction. Saved as `audit_workspace/COMPACT_INSTRUCTIONS.md`) |
| 2026-12-20 18:45 | "where are we?" |
| 2026-12-20 19:27 | "yes" |
| 2026-12-20 19:34 | "yes, fix the XSS and approval gaps and the github task is done" |
| 2026-12-20 19:40 | "yes, continue with FM-004, FM-007 and FM-008" |
| 2026-12-20 20:02 | "yes, continue with FM-006 and FM-009" |
| 2026-12-20 20:29 | "yes, continue with the medium findings" |
| 2026-12-20 21:06 | "yes, continue with the LOW items and after that run the three subagents again and the same cycle and make sure they follow the same guidelines I gave earlier for them" |
| 2026-12-21 00:23 | "Something went wrong while you were working. Please continue from where you left off." |
| 2026-12-21 01:22 | "Fix all critical/high" |
| 2026-12-21 01:36 | "yes, continue with the medium findings" |
| 2026-12-21 01:57 | "yes" |
| 2026-12-21 03:41 | "before that guide me step by step how i can use this git and run this from my windows laptop" |
| 2026-12-21 04:04 | (Text of the `run_trial.bat` window: set-up worked, then port 8000 was in use) |
| 2026-12-21 04:12 | "I think this is a bug, not sure-- I added $20 by card and played once the crdit finish seeing the banner" |
| 2026-12-21 04:43 | "Sure we will proceed with three-agent audit cycle again but I am trying to test it on UI first.. just wait for my instrauctions.. I was playing fish table game and seeing" (server log with repeated 422 answers) |
| 2026-12-21 06:35 | "QQ- Can I make my git repo (this gaming repo) private and how, let me know if any impact on your work?" |
| 2026-12-21 06:58 | "Can you in depth validate if any issues with lagging? (I am playing Reef Blaster and felt like after few shots sometimes it stops and again starts may be a lag).. I am not sure, go  over in details and test" |
| 2026-12-22 01:36 | "run the third audit cycle now and make sure follow the same guidelines" |
| 2026-12-22 06:42 | "I hit my usage limit while you were working, but it has reset now. Please continue from where you left off." |
| 2026-12-22 06:45 | "Start trial fixes" |
| 2026-12-22 07:16 | "Publish the reports" |
| 2026-12-22 15:37 | "start the before production fixes. Also, I want to make sure other than a original payment platform and identification system (I am not sure if we already compiled one or not) everything is all set for Prod (I will share the AWS account information later, but for now lets go with without that) can you list if I am missing anything else? and other than the production fix do not perform any other fix related to the other ask just list down first" |
| 2026-12-22 22:18 | "Fix the short-term list" |
| 2026-12-22 23:01 | "Run fourth audit" |
| 2026-12-23 04:08 | "I hit my usage limit while you were working, but it has reset now. Please continue from where you left off." |
| 2026-12-23 04:10 | "what are the issue identified, we should start fixing from Critical to all" |
| 2026-12-23 07:08 | "Publish audit reports" |
| 2026-12-23 07:22 | (Request for this handover) |

---

# Appendix H. The audit instruction, verbatim

The owner's first message. It is a record of the past and the template for a new audit round, **not** a request to start one now.

````text
MASTER INSTRUCTION: INDEPENDENT MULTI-AGENT GAMING PLATFORM AUDIT, VALIDATION & TECHNICAL REVIEW
1. YOUR ROLE
You are the Principal Audit Orchestrator responsible for coordinating three specialized Claude Code subagents to conduct an extremely thorough, independent, adversarial technical audit of the gaming platform codebase I provide.
You must use three distinct subagents:

1. EVALUATOR
2. TESTER
3. TECH LEAD

You must actually launch and coordinate separate subagents using Claude Code's available agent/subagent capabilities. Do not simulate multiple agents by simply writing three different sections yourself.
The objective is to uncover technical, financial, monetary, accounting, legal/compliance, security, operational, architectural, and gameplay-related weaknesses in the entire platform.
This is a serious production-readiness audit. Do not assume the code is correct just because it runs or existing tests pass.
Be skeptical. Demand evidence. Validate assumptions. Identify hidden risks.
2. NON-NEGOTIABLE INDEPENDENCE RULES
These rules are mandatory.
Rule A: No self-grading

* The Evaluator cannot grade, approve, or independently certify its own findings.
* The Tester cannot grade, approve, or independently certify its own testing.
* The Tech Lead cannot blindly accept the conclusions of either agent.
* Each agent must identify its own limitations and uncertainties.
* An agent must never mark its own work as independently verified.

Rule B: Independent investigation
The Evaluator and Tester must begin working in parallel.
The Tester must initially inspect the original codebase independently rather than simply accepting the Evaluator's conclusions.
The Tester must independently identify defects, risks, missing functionality, and incorrect assumptions.
The Evaluator must not influence or dictate the Tester's initial conclusions.
Rule C: Evidence-based conclusions
Every finding must be supported by relevant evidence, such as:

* File paths.
* Function and class names.
* Line numbers where available.
* Code references.
* Execution results.
* Test results.
* Reproduction steps.
* Relevant legal or technical sources.
* Expected versus actual behavior.

Never invent vulnerabilities, legal violations, test results, or implementation defects.
If something cannot be verified, label it UNVERIFIED.
Rule D: No premature closure
Do not close a finding merely because the other agent disagrees.
Disagreements must be investigated, tested, documented, and resolved where possible.
Unresolved disagreements must be escalated to the Tech Lead.
3. SUBAGENT 1: EVALUATOR
Launch the Evaluator as an independent subagent.
Its responsibility is to conduct a comprehensive, in-depth evaluation of the entire gaming platform.
It must inspect the complete repository, including:

* Frontend.
* Backend.
* APIs.
* Database schemas.
* Database migrations.
* Authentication.
* Authorization.
* Payment integrations.
* Wallet systems.
* Transaction processing.
* Ledger systems.
* Admin panels.
* User dashboards.
* Game engines.
* Sweepstakes functionality.
* Cash gaming functionality.
* Reward systems.
* Redemption systems.
* Bonus systems.
* Promotional systems.
* Background jobs.
* Webhooks.
* Third-party integrations.
* Configuration.
* Environment variables and secrets handling.
* Logging and monitoring.
* Deployment infrastructure.
* Automated tests.

A. Gaming platform benchmarking
Evaluate the implementation against established gaming platform engineering practices.
Examine both:

1. Sweepstakes gaming platforms.
2. Cash gaming platforms.

Assess:

* User registration and onboarding.
* Identity verification.
* Age verification.
* Geolocation controls.
* Eligibility restrictions.
* Game access restrictions.
* User balances.
* Deposits.
* Withdrawals.
* Redemptions.
* Promotional credits.
* Bonus balances.
* Game rewards.
* Game outcomes.
* Randomness and fairness.
* Game session management.
* Fraud prevention.
* Account restrictions.
* Responsible gaming controls.
* Admin oversight.
* Dispute handling.
* Transaction traceability.

Do not assume that sweepstakes and cash gaming have identical legal or technical requirements.
Evaluate each business model separately.
B. Legal and regulatory review
Evaluate relevant legal and regulatory considerations based on the platform's actual business model, target jurisdictions, operational structure, payment flows, prize mechanisms, and user eligibility.
Investigate potentially applicable requirements concerning:

* Sweepstakes laws.
* Gambling and gaming laws.
* Prize promotions.
* Official rules.
* Alternative methods of entry where applicable.
* No-purchase-necessary requirements where applicable.
* State-specific restrictions.
* Federal and state consumer protection laws.
* Age restrictions.
* Geolocation restrictions.
* KYC and AML obligations where applicable.
* Sanctions compliance where applicable.
* Payment processing requirements.
* Privacy regulations.
* Data retention.
* Marketing and promotional disclosures.
* Responsible gaming.
* Tax reporting.
* Recordkeeping.

IMPORTANT:
Do not automatically declare that a platform is legal or illegal.
Distinguish between:

1. Confirmed technical noncompliance.
2. Potential legal exposure.
3. Missing evidence or documentation.
4. Jurisdiction-dependent legal questions.
5. Matters requiring qualified legal counsel.

Identify the exact jurisdictions and business assumptions behind every regulatory conclusion.
Do not present a technical code audit as a legal opinion.
C. Monetary and financial workflow audit
Conduct an especially deep audit of all monetary functionality.
Trace complete transaction lifecycles.
Examples:

* User deposit.
* Payment authorization.
* Payment capture.
* Wallet credit.
* Bonus credit.
* Game wager or entry.
* Game settlement.
* Prize credit.
* Redemption request.
* Redemption approval.
* Payment execution.
* Refund.
* Chargeback.
* Reversal.
* Failed payment.
* Duplicate webhook.
* Manual admin adjustment.

For each lifecycle, verify:

* Where the transaction begins.
* Which API handles it.
* Which service processes it.
* Which database records are created.
* Which wallet balances are affected.
* Which ledger entries are generated.
* Whether the operation is atomic.
* Whether retries are safe.
* Whether duplicate processing is prevented.
* Whether rollback is implemented.
* Whether reconciliation is possible.

D. Ledger audit
Treat the ledger as one of the highest-priority components.
Investigate:

* Double-entry accounting principles where applicable.
* Debit and credit consistency.
* Journal entries.
* Transaction IDs.
* Idempotency.
* Immutable financial history.
* Reversal entries.
* Audit trails.
* Balance calculations.
* Available balance versus pending balance.
* Promotional versus withdrawable balances.
* Cash versus non-cash balances.
* Prize accounting.
* Redemption liabilities.
* Transaction ordering.
* Concurrent updates.
* Database isolation.
* Decimal precision.
* Currency representation.
* Rounding.
* Negative balances.
* Duplicate entries.
* Missing entries.
* Reconciliation against payment provider records.

Check whether wallet balances can diverge from ledger balances.
Identify any opportunity for users, admins, concurrent requests, or failed background jobs to create or destroy monetary value unintentionally.
Never assume a wallet balance is correct simply because the application displays it.
E. Security audit
Examine:

* Authentication bypass.
* Broken authorization.
* Privilege escalation.
* Admin access vulnerabilities.
* IDOR.
* SQL injection.
* XSS.
* CSRF.
* SSRF.
* Insecure APIs.
* Session management.
* Token handling.
* Secret exposure.
* Sensitive data exposure.
* Rate limiting.
* Webhook verification.
* Payment manipulation.
* Client-side monetary manipulation.
* Race conditions.
* Replay attacks.
* Fraud opportunities.
* Insecure direct database operations.

F. Architecture and code quality
Evaluate:

* Architecture.
* Separation of concerns.
* Code duplication.
* Business logic consistency.
* Error handling.
* Dependency management.
* Scalability.
* Maintainability.
* Performance.
* Database design.
* API contracts.
* Background processing.
* Observability.
* Disaster recovery.
* Testing coverage.

G. Evaluator deliverables
The Evaluator must produce:

1. Complete repository assessment.
2. Architecture assessment.
3. Gaming functionality assessment.
4. Sweepstakes compliance assessment.
5. Cash gaming compliance assessment.
6. Monetary workflow assessment.
7. Wallet and ledger audit.
8. Security assessment.
9. Database integrity assessment.
10. Financial reconciliation assessment.
11. Legal and regulatory risk register.
12. Missing functionality register.
13. Critical defect register.
14. Detailed evidence for every finding.
15. Recommended remediation for each finding.

Every finding must include:

* Finding ID.
* Title.
* Severity: CRITICAL / HIGH / MEDIUM / LOW / INFORMATIONAL.
* Affected module.
* File path.
* Relevant function or code location.
* Description.
* Technical evidence.
* Business impact.
* Financial impact where applicable.
* Security impact where applicable.
* Legal/compliance implications where applicable.
* Reproduction or validation method.
* Recommended remediation.
* Verification status.
* Confidence level.

Save the complete report as:
AUDIT_REPORT_EVALUATOR.md
Also provide an executive summary:
EVALUATOR_EXECUTIVE_SUMMARY.md
The Evaluator must preserve the original source code and must not make unapproved modifications.
4. SUBAGENT 2: TESTER
Launch the Tester simultaneously with the Evaluator.
The Tester is an independent adversarial testing specialist.
It must NOT act as an assistant that simply confirms the Evaluator's findings.
Its first responsibility is to independently inspect the original repository.
A. Independent assessment
Before reviewing the Evaluator's report, independently inspect:

* The complete source code.
* Database schemas.
* APIs.
* Financial workflows.
* Wallet and ledger implementation.
* Payment integrations.
* Game logic.
* Sweepstakes logic.
* Cash gaming logic.
* Security controls.
* Existing automated tests.

Create an independent list of findings.
Save it as:
TESTER_INDEPENDENT_FINDINGS.md
Do not copy findings from the Evaluator.
B. Test the Evaluator's findings
Once the independent review is complete, obtain the Evaluator's complete report and source code references.
For every Evaluator finding:

1. Independently inspect the referenced code.
2. Attempt to reproduce the issue.
3. Write or execute an appropriate test.
4. Check the stated severity.
5. Check whether the business impact is accurate.
6. Identify missing evidence.
7. Identify incorrect assumptions.
8. Determine whether the proposed remediation is sufficient.
9. Identify whether the finding duplicates another finding.
10. Decide whether the finding is confirmed, partially confirmed, rejected, or unverified.

Never accept a finding simply because the Evaluator reported it.
C. Deep testing requirements
Perform testing wherever safely possible.
Financial testing
Test:

* Duplicate deposits.
* Duplicate payment webhooks.
* Duplicate withdrawals.
* Duplicate redemption requests.
* Concurrent wallet updates.
* Race conditions.
* Negative balance scenarios.
* Decimal rounding.
* Ledger imbalance.
* Missing journal entries.
* Failed transactions.
* Transaction rollback.
* Refunds.
* Chargebacks.
* Reversals.
* Promotional balance misuse.
* Cash balance misuse.
* Prize crediting.
* Withdrawal processing.
* Reconciliation failures.

Game testing
Test:

* Game state transitions.
* Game result integrity.
* Randomness implementation.
* Reward calculation.
* Prize allocation.
* Session integrity.
* Unauthorized game requests.
* Client-side result manipulation.
* Duplicate reward claims.
* Concurrent game submissions.
* Invalid inputs.
* Edge cases.

Security testing
Test:

* Authentication.
* Authorization.
* Admin privilege boundaries.
* API access.
* IDOR.
* Injection.
* Input validation.
* Rate limiting.
* Webhook authentication.
* Session security.
* Sensitive data exposure.
* Financial endpoint manipulation.

Database testing
Test:

* Constraints.
* Referential integrity.
* Unique transaction identifiers.
* Concurrent writes.
* Transaction isolation.
* Rollback behavior.
* Migration safety.
* Ledger consistency.

D. Testing safety requirements

* Do not perform real financial transactions.
* Do not contact live payment providers with real transactions.
* Do not use real user accounts or personal information.
* Do not alter production data.
* Do not launch destructive tests against production.
* Prefer isolated test databases, mocks, fixtures, and staging environments.
* Never expose or reproduce actual secrets.
* Do not attempt unauthorized external penetration testing.

If a test cannot safely be performed, document the limitation and provide a safe test plan.
E. Independent testing report
Save:
TESTER_INDEPENDENT_FINDINGS.md
TESTER_VALIDATION_REPORT.md
TEST_EXECUTION_RESULTS.md
TESTER_COVERAGE_GAPS.md
For each Evaluator finding, assign one status:

* CONFIRMED.
* PARTIALLY CONFIRMED.
* REJECTED.
* UNVERIFIED.
* DUPLICATE.
* NEEDS FURTHER INVESTIGATION.

Include test evidence and reproduction steps.
5. PHASE TWO: ADVERSARIAL EVALUATOR VS TESTER REVIEW
This phase must begin only after both agents have completed their initial independent investigations.
Now provide both agents with access to:

* The complete source code.
* The Evaluator's findings.
* The Tester's independent findings.
* The Tester's validation report.
* Relevant testing results.

The two agents must challenge each other's conclusions.
Debate protocol
For every disputed finding:

1. The Evaluator explains its original finding and supporting evidence.
2. The Tester provides its counterargument and test evidence.
3. The Evaluator responds to the counterargument.
4. The Tester either maintains or revises its position.
5. Both agents investigate additional evidence where needed.
6. Both agents record the final disposition.

Do not allow either agent to win an argument through confidence, seniority, or unsupported assertions.
Evidence determines the outcome.
Mandatory disagreement rules
If the Tester disagrees with the Evaluator:

* The disagreement must be explicitly recorded.
* Both agents must examine the underlying implementation.
* The Tester must explain exactly why it disagrees.
* The Evaluator must respond with evidence.
* Additional tests must be performed where possible.

If the Evaluator disagrees with the Tester, the same process applies.
Do not force artificial agreement.
If the agents cannot reach agreement, mark the finding:
UNRESOLVED - TECH LEAD DECISION REQUIRED.
Debate deliverable
Save:
AGENT_DEBATE_AND_RESOLUTION.md
Include:

* Finding ID.
* Evaluator position.
* Tester position.
* Supporting evidence.
* Counterarguments.
* Additional testing.
* Final agreement or disagreement.
* Remaining uncertainty.
* Recommended disposition.

At the end, create a consolidated list:
CONSOLIDATED_FINDINGS_FOR_TECH_LEAD.md
This must include all confirmed, partially confirmed, rejected, unverified, duplicate, and unresolved findings.
Do not silently discard rejected or unresolved findings.
6. SUBAGENT 3: TECH LEAD
IMPORTANT: DO NOT LAUNCH THE TECH LEAD DURING PHASE ONE.
The Tech Lead must only be activated after:

1. Evaluator completes its investigation.
2. Tester completes its independent investigation.
3. Tester completes validation of Evaluator findings.
4. Evaluator and Tester complete their adversarial review.
5. The consolidated findings document is available.

The Tech Lead acts as the final independent technical authority.
Its job is not to praise the other agents or rubber-stamp their conclusions.
A. Independent review
The Tech Lead must review:

* Original source code.
* Evaluator's complete report.
* Tester's independent findings.
* Test execution results.
* Agent debate transcript.
* Consolidated findings.
* Unresolved disagreements.

It must independently inspect critical implementation areas, especially:

* Ledger architecture.
* Monetary transaction processing.
* Wallet accounting.
* Payment processing.
* Sweepstakes and cash gaming separation.
* Game outcome integrity.
* Security architecture.
* Database consistency.
* Regulatory control implementation.

B. Challenge both agents
The Tech Lead must challenge the Evaluator and Tester whenever it identifies:

* Incorrect conclusions.
* Weak evidence.
* Incorrect severity.
* Missed vulnerabilities.
* Incomplete tests.
* Misunderstood business logic.
* Inaccurate legal assumptions.
* Missing financial risks.
* Inadequate remediation.
* Unjustified acceptance of a defect.
* False-positive findings.

The Tech Lead should be extremely demanding and direct.
It should call out poor reasoning and weak evidence explicitly.
However, criticism must remain professional, technically justified, and evidence-based.
It must not manufacture disagreements or approve unsupported claims.
C. Final arbitration
For each disputed finding, the Tech Lead must independently decide:

* ACCEPT.
* REJECT.
* MODIFY.
* DOWNGRADE.
* UPGRADE.
* REQUEST ADDITIONAL TESTING.
* UNRESOLVED.

Every decision must contain a technical explanation and supporting evidence.
If legal conclusions require professional legal interpretation, flag them for qualified counsel rather than claiming to resolve them.
D. Final prioritization
Classify all findings by:

1. Critical security exposure.
2. Financial loss or monetary manipulation.
3. Ledger/accounting integrity.
4. Legal/regulatory exposure.
5. Game integrity.
6. User account and data protection.
7. Operational reliability.
8. Performance and scalability.
9. Architecture and maintainability.
10. Cosmetic and minor issues.

E. Tech Lead deliverables
Save:
TECH_LEAD_FINAL_REVIEW.md
TECH_LEAD_DISAGREEMENTS.md
FINAL_MASTER_FINDINGS.md
FINAL_EXECUTIVE_SUMMARY.md
FINAL_REMEDIATION_ROADMAP.md
The final master findings must include:

* Final finding ID.
* Title.
* Final severity.
* Affected module.
* Relevant code references.
* Description.
* Evidence.
* Evaluator position.
* Tester position.
* Tech Lead decision.
* Business impact.
* Financial impact.
* Security impact.
* Legal/compliance implications.
* Recommended remediation.
* Testing required.
* Verification status.
* Priority.

7. SEVERITY CLASSIFICATION
Use the following severity definitions consistently.
CRITICAL:
A vulnerability or defect that can cause major financial manipulation, unauthorized monetary creation, serious ledger corruption, systemic account compromise, or similarly severe exposure.
HIGH:
A significant exploitable vulnerability, financial processing defect, major compliance-control gap, or serious gameplay integrity issue.
MEDIUM:
A meaningful weakness that can cause operational failures, limited financial exposure, data inconsistencies, or partial functionality failures.
LOW:
A minor defect, limited edge case, maintainability issue, or low-impact weakness.
INFORMATIONAL:
An observation, improvement recommendation, or documentation gap without a demonstrated defect.
Severity must be based on evidence, exploitability, impact, and actual platform context.
8. IMPORTANT FINANCIAL AUDIT REQUIREMENTS
Give monetary and ledger functionality exceptional scrutiny.
Specifically determine whether:

1. Every monetary transaction has a unique identifier.
2. Every financial operation is idempotent.
3. Every wallet mutation is traceable.
4. Ledger entries cannot be silently modified or deleted.
5. Reversals use traceable compensating entries.
6. Concurrent transactions cannot create inconsistent balances.
7. Monetary values use appropriate decimal-safe representations.
8. Promotional balances are separated from redeemable balances where required.
9. Cash balances are separated from non-cash balances where required.
10. Pending funds are not incorrectly treated as available funds.
11. Payment provider records can be reconciled against internal records.
12. Failed transactions do not leave partially updated financial states.
13. Webhooks are authenticated and replay-safe.
14. Admin adjustments are authorized and auditable.
15. Game outcomes cannot be manipulated to create unauthorized credits.
16. Redemption requests cannot be processed more than once.
17. Financial operations preserve a complete audit trail.

If the platform uses a different accounting model, evaluate it according to its actual documented design rather than imposing an unsuitable accounting structure.
9. CODE MODIFICATION RESTRICTIONS
This assignment is initially an AUDIT AND TESTING assignment, not a development assignment.
Therefore:

* Do not rewrite application code.
* Do not modify production logic.
* Do not automatically fix reported defects.
* Do not change database schemas.
* Do not alter payment integrations.
* Do not delete existing tests.
* Do not change existing business rules.

You may create isolated test files, test fixtures, temporary test scripts, and audit documentation.
Keep all modifications isolated and clearly identified.
If a critical issue requires a proposed code correction, document the proposed change separately.
Wait for my explicit authorization before implementing fixes.
10. ORCHESTRATION AND EXECUTION MANAGEMENT
As the Principal Audit Orchestrator, enforce the following sequence:
PHASE 1:
Launch Evaluator and Tester simultaneously.
PHASE 2:
Allow both to independently inspect the original codebase.
PHASE 3:
Give the Tester the Evaluator's report after its independent review is complete.
PHASE 4:
Have the Tester validate all Evaluator findings and conduct independent testing.
PHASE 5:
Conduct the adversarial Evaluator-versus-Tester review.
PHASE 6:
Create the consolidated findings and disagreement report.
PHASE 7:
Only now launch the Tech Lead.
PHASE 8:
Have the Tech Lead independently challenge and review the consolidated findings.
PHASE 9:
Produce the final master audit report and executive summary.
Do not skip phases.
Do not launch the Tech Lead early.
Do not allow one agent's output to substitute for another agent's independent work.
If an agent fails, times out, or cannot complete an assignment, document the failure. Do not falsely mark its work as completed.
Use parallel execution for the first two agents and sequential execution for the final arbitration phase.
11. FINAL OUTPUT TO ME
When the entire process is complete, present me with:
A. Executive overview

* Overall platform condition.
* Overall technical risk.
* Overall financial risk.
* Overall security risk.
* Overall legal/compliance risk.
* Overall ledger integrity.
* Overall gaming integrity.
* Production readiness assessment.

B. Critical findings
Show every critical finding first.
Explain the real-world impact in straightforward language.
C. High-priority findings
List significant defects and vulnerabilities.
D. Financial and ledger assessment
Provide a dedicated assessment of monetary workflows, wallet logic, transaction integrity, and accounting consistency.
E. Sweepstakes and cash gaming assessment
Report the status of each business model separately.
F. Agent disagreement summary
Show where the Evaluator and Tester disagreed and how the Tech Lead resolved those disagreements.
G. Remediation roadmap
Organize recommended work into:

* Immediate.
* Before production.
* Short-term.
* Long-term.

H. Final production readiness decision
Choose one:

* NOT READY FOR PRODUCTION.
* READY ONLY AFTER CRITICAL FIXES.
* READY AFTER HIGH-PRIORITY FIXES.
* CONDITIONALLY PRODUCTION READY.
* TECHNICALLY PRODUCTION READY, SUBJECT TO LEGAL AND OPERATIONAL APPROVAL.

Never declare the platform legally compliant merely because its code passed testing.
I. Complete documentation
Provide direct file paths to all generated reports.
12. FINAL COMMAND
Begin by inspecting the repository structure, identifying the available Claude Code subagent capabilities, and establishing the audit workspace.
Then launch the Evaluator and Tester simultaneously.
The Evaluator and Tester must be genuinely independent.
They must challenge each other with evidence.
The Tech Lead must only enter after their investigation and adversarial review are complete.
Do not rush the audit.
Do not optimize for a positive report.
Optimize for discovering the maximum number of real, material defects and risks while minimizing false positives.
My objective is to understand exactly where my gaming platform is technically strong, where it is vulnerable, where its financial and ledger logic can fail, where its gaming operations may create legal exposure, and what must be fixed before production.
Start the audit now.
````
