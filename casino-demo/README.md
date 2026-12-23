See GUIDE.md for the one-page setup guide.
# WINDFALL casino: local end-to-end demo

A working replica of the planned real-money casino platform that runs on one laptop with no AWS
account. It exists to prove the design end to end (money movement, compliance rules, and the
PySpark data platform) before anything is built on AWS or submitted to a regulator.

Everything here uses fictional jurisdictions (`JUR-A`, `JUR-B`), a mock PSP, a mock KYC vendor
and simulated players. No real money, card data or personal data is involved.

## Play it in the browser

**Windows:** double-click `run.bat`. It creates a virtual environment, installs the requirements
(a few minutes the first time), starts the server and opens http://127.0.0.1:8000/.

**Mac or Linux:** `make install` then `make api`, and open http://127.0.0.1:8000/.

Then:

1. **Create account** (choose `JUR-A`, which uses USD with a 1,000.00 daily deposit limit). KYC runs
   instantly: an age under the licence minimum or the name "Ivan Sanctioned" is rejected.
2. **Add 1,000.00 USD** with the green button (a fake card payment; nothing is charged). A second
   1,000.00 on the same day is refused by the daily deposit limit, which is the responsible-gaming rule working.
3. **Play the games.** Four original video slots (5 reels, 20 lines, music and sound):
   - **Dragonfire Throne**: expanding dragon wilds on reels 2-4, free spins where every win is doubled.
   - **Gold of the Titans**: lightning wilds with 2x/3x multipliers and a jackpot pick (Mini, Major and a
     progressive Grand that grows by 1% of every stake on the game).
   - **Abyssal Treasure**: free spins where every pearl wild locks in place until the feature ends.
   - **Bingo Blast Reels**: a bingo card plus five number reels; lines pay at the end, a full card pays 2000x.
   - **Vault Breaker**: hold & spin. 6+ gold coins lock in for 3 respins; coins carry cash or Mini/Minor/Major,
     and filling all 15 spots pays the Grand (1000x).
   - **Solar Scarab Link**: Egyptian sun discs with the same hold & spin, plus a scarab on reel 5 that collects
     every disc on screen (and, inside the feature, every disc held).

   The lobby has a featured carousel, categories, search and animated tiles; click a tile to play.
   A game opens in a focused view: a slim top bar (back to lobby, balance, + Add, rounds, how to play,
   sound, full screen) and nothing else around it. Your recent rounds and wallet slide in from the
   🕘 button. Browser Back and Forward move between the lobby and games, the lobby keeps your scroll
   position, and a game link such as `#/game/blackjack` opens that game directly after login.
   Plus five classics: Dice, Coin flip, Lucky wheel, Fruit slots and Rocket crash. Video slots have
   AUTO x10 and a paytable; click the reels during a spin to speed it up.
   Every round moves money through the ledger and shows up in Recent rounds.
4. Try the compliance features: lower or raise your deposit limit, request a withdrawal (held for review if you
   have not wagered your deposits or any credit staff added). Location is decided by the server, not the browser.
5. **Back office** is a separate staff site at `/backoffice` with its own login (see "Running for real players"
   below): live health and alerts, money and return per game, player pages, withdrawal review, adjustable RTP for
   the shooting games, audit log, and **Run pipeline** (all 11 PySpark jobs).

`reset.bat` (or deleting `demo-data/`) wipes all accounts and starts fresh.

### Spark on Windows

The games and back office work with Python alone. The **Run ETL pipeline** button and
`run_tests.bat` also need:

- Java 17 or 21 (for example Eclipse Temurin), with `JAVA_HOME` set.
- Hadoop's `winutils.exe` and `hadoop.dll` for your Spark's Hadoop version in `C:\hadoop\bin`,
  with `HADOOP_HOME=C:\hadoop` and `C:\hadoop\bin` on `PATH`. Spark needs these to write files on Windows.

The pipeline and the `.bat` files have been checked as text only, never run on Windows by the developer. Please report what goes wrong.

## Run the tests and the batch demo

Needs Python 3.11+ and Java 17 or 21 (for Spark).

```bash
python -m venv .venv && source .venv/bin/activate
make install
make test     # unit, slot-maths, UI-flow, regression and end-to-end tests, several minutes
make demo     # simulate 3 days of traffic, then run the full ETL pipeline into demo-data/lake
make api      # browse and call the API at http://127.0.0.1:8000/docs
```

## What is in it

| Folder | Contents | Becomes on AWS |
| --- | --- | --- |
| `casino/` | Wallet ledger, payments + mock PSP, player accounts and logins, KYC, geolocation, responsible gaming, AML case rules, all games (slot maths in `slots.py`), FastAPI app |
| `casino/web/` | The browser UI (one HTML file, no build step) | A real front end (React or similar) behind CloudFront | Services on EKS, Aurora PostgreSQL per service |
| `casino/infra.py` | SQLite, JSONL event bus, simulated clock | Aurora, Kafka on MSK + S3 sink, system time |
| `etl/jobs/` | 11 PySpark jobs, each with `run()` for tests and a Glue-compatible `main()` | AWS Glue jobs writing Iceberg tables (this folder moves into the gluejobs repo) |
| `etl/run_pipeline.py` | Runs the jobs in order and stops on a failed data-quality rule | Step Functions or MWAA |
| `simulator/` | Plays out several days of traffic through the HTTP API, including bad actors | Load and scenario tests in staging |
| `tests/` | Unit tests plus end-to-end tests that reconcile the lake against the operational systems | CI gate |
| `config/jurisdictions.json` | Per-licence rules: age, limits, cooling-off, AML thresholds, tax rate, allowed games | One config per real licence |

## Data flow

```
API -> services -> wallet ledger (double-entry, hash-chained)
                -> event bus (landing/<topic>/event_date=.../*.jsonl, ~1 in 7 events delivered twice)
PSP settlement CSVs -> landing/psp_settlement/

bronze_ingest            raw events + settlement files, nothing dropped
silver_wallet            one row per posting, dedupe, double-entry checks
silver_games             one row per settled round
silver_players           player dimension, self-exclusions, limit changes
silver_payments          latest payment state, blocked attempts, AML cases
gold_ggr                 GGR, RTP and gaming tax per day/jurisdiction/game, checked against the ledger
gold_player_balances     customer liabilities, checked against the wallet
gold_aml_features        rapid deposits, structuring, low wagering, large deposits
gold_rg_features         night play, stake escalation, limit hits, limit increases, heavy loss
recon_psp_settlement     PSP file vs ledger: missing_at_psp, missing_in_ledger, amount_mismatch
gold_regulatory_report   daily summary per jurisdiction + CSV export per licence
```

## Scenarios the end-to-end test proves

| Scenario | Expected result |
| --- | --- |
| 19-year-old signs up in JUR-B (21+) | KYC rejected, deposit refused (403), counted in the regulator report |
| Sanctions-list name signs up | KYC rejected, deposit refused |
| Verified player bets from a country outside the licence | Refused (403) |
| Player lowers their deposit limit, then asks to raise it | Decrease is instant; increase waits out cooling-off (24h in JUR-A) |
| Player self-excludes | Next bet refused; counted in the regulator report |
| Night-time player doubling stakes after losses | RG alert on each of the 3 days |
| Five deposits just under the AML threshold, fast withdrawal | Withdrawal held, rejected in back office; AML alert with 3 flags |
| Deposit over the AML threshold | AML case opened, withdrawal held until review, then paid |
| Client retries a deposit with the same idempotency key | Credited once, in the ledger and in the lake |
| Duplicate event deliveries | Present in bronze, removed in silver |
| PSP drops one transaction from its settlement file | Exactly one `missing_at_psp` break |
| Any run | Ledger trial balance 0, hash chains intact, lake balances and GGR equal the ledger |

## Moving to AWS later

1. Set `CASINO_TABLE_FORMAT=iceberg` and point jobs at the Glue catalog; `etl/common.py` already
   switches `read_table` / `write_table` to `glue_catalog.<layer>.<table>`.
2. Zip `etl/` and pass it to each Glue job as `--extra-py-files`; the job script is `etl/jobs/<job>.py`
   with `--lake_root s3://...` (and `--config_path` where needed).
3. Replace the JSONL bus with the outbox table + Kafka, and SQLite with Aurora PostgreSQL.
4. Replace the mocks (PSP, KYC, sanctions, geolocation) with vendor adapters behind the same methods.
5. Replace `config/jurisdictions.json` entries with the real licences' rules.

## Video slot maths

Every spin is decided on the server from the provably fair seed stream (`casino/slots.py`), and one paid
spin plus all the free spins it triggers settles as one bet and one win in the ledger. Measured RTP over
2.4 million simulated rounds each: Abyssal Treasure ~95%, Bingo Blast Reels ~95%, Gold of the Titans ~94.2% at a stake
of 100.00. Dragonfire Throne is 97.3% (exact). The Grand jackpot is paid in full from a stake of 10.00, so Gold of the Titans
returns more at small stakes: about 97% with the pool at its start of 5,000.00, and 100% once the pool reaches about
10,318.00 (the back office shows a note then). All figures are in `casino/returns.py`; tests recompute them.
These are demo maths: a real launch needs certified game maths and a lab-tested RNG (GLI-11/GLI-19).

## Big screens, sound and Windows settings

- On a large monitor the game view scales up to fill the screen and keeps its shape, the way casino
  sites scale their fixed-shape game frames. The ⛶ button goes full screen and scales it further.
- Browsers only allow sound after your first click or key press, so the lobby music starts then.
- If Windows "Show animations" is off, the arcade roller still moves, just slower.

## Classic blitz slots

Nine original Vegas-classic slots (sevens, bars, bells and cherries, 5 reels, 20 lines). BLITZ ⚡
symbols pay anywhere on the screen, from 3 up to 9 of them, and 3 or more start free spins with a
win multiplier. The designed returns lie between 94.1% and 97.5% (exact figure per game in `casino/returns.py`).

| Game | Twist |
|---|---|
| Neon Sevens Blitz | Neon city, classic maths |
| Cherry Express | Two cherries already pay |
| Golden Bell Frenzy | Free spins ×3 |
| Diamond Dash Deluxe | Every wild doubles its line |
| Liberty Bars | Star wild expands on the middle reel |
| Frost & Flame Sevens | Wilds triple their line |
| Lucky Clover Blitz | More blitz symbols, 10+ free spins |
| Starlight Reels | Wilds on reels 2-4 fill the whole reel |
| Gold Rush Sevens | Wilds ×2 and free spins ×2 |

The lobby's arcade roller (under the featured carousel) glides two lanes of games past; hover to
pause, click to play.

## More video slots (blitz engine, original themes)

Sleigh Bell Boost (Santa wilds ×2, free spins ×3), Prairie Stampede Ultra (extra blitz symbols,
10-20 free spins), Jungle Titan Rumble (titan wilds fill reels 2-4), Canyon Charge Blitz (buffalo
wild fills the middle reel), Outlaw Bounty (wanted-poster wilds ×3), Volt Zone (storm wild fills
reel 3, wilds ×2) and Thunder of the Sky Forge (hammer wilds on reels 2 and 4, ×2). Each is about
96% RTP. Bingo Big Spin Booster adds a 2×-10× booster wheel to the bingo reels.

## Guest lobby and login pop-up (v11)

- Visitors see the whole lobby before logging in, with Log in / Sign up free buttons in the header
  and a welcome banner with trust badges.
- Clicking any game tile (or opening a `#/game/<id>` link) as a guest opens the sign-up / log-in
  pop-up on the same page. After signing up or logging in, the game they clicked opens straight away.
  Escape, the ✕ button or a click outside closes it. Logging out returns to the guest lobby.
- New slots (blitz engine, exact returns in `casino/returns.py`): Cosmo Kitty, Scrolls of the Mythic Peaks, Sunny
  Beach Bash, Wrath of the Sea King, Party Craze, Mob Kingpin, Stone Monkey Legend, Dragon Palace Quest.
- New shooters on the Reef Blaster engine (96% per target): Sky Ace Squadron (aircraft, 2x-100x)
  and Lucky Koi Catch (pond creatures, 2x-100x). Lobby has a new Fishing & arcade row.

## Casino-night look (v15)

- Dark navy and gold palette. The lobby background is a moving casino-night scene (gold, teal and red
  glows, slow light beams, rising gold coins and sparkles) drawn on one half-resolution canvas at 30 fps.
- Visible tiles float their game icon and pulse a gold border; hovering a tile wakes its full scene.
- Runs about 130 animations instead of 3,800. Slow computers are detected in the first seconds and switch
  to a lighter mode (background at 20 fps, tiles animate on hover). Background pauses during games.

## Faster lobby and end-to-end browser test (v14)

- The lobby runs far fewer animations: tiles stay still until hovered, off-screen tiles, the hero
  banner and the roller pause, and a hidden big-win overlay no longer spins over the page.
- Shooters wait for shots already in the air to land before showing "Out of ammo".
- (Replaced) the old `tools/browser_e2e.py` is now `tools/browser_smoke.py`: hold-to-fire then release, shot timing,
  and the staff back office, with screenshots.

## Player-controlled cannon (v12)

Reef Blaster, Sky Ace Squadron and Lucky Koi Catch now play like fish-table games:
- The cannon follows the mouse or a finger. Click, tap or hold to fire (Space or the Fire button fires once).
- Every bullet is paid for when it is fired (the bet is reserved from the balance at once). With too
  little balance the cannon will not fire, AUTO stops, and an "Out of ammo" panel offers Add 1,000.00 or
  Lower bet. Bullets bounce off the walls and always land on a target; each landing settles one provably
  fair round, so payback stays 96% per target and the balance never goes below zero.
- − / + change the cannon power (bet per shot: 0.10 to 100); the barrel grows and changes colour.
- AUTO keeps firing. LOCK (or the "Lock on to" row) locks a target; bullets curve onto it and the lock
  moves to the next target of the same kind.

## Earlier additions

- Slots: Bamboo Panda Fortune, Golden Dragon Fortune, Cosmic Stars, Blue Dragon Pearl, Money Rain
  Mania, Cash Machine Classic and Lucky 777 Roll (exact returns in `casino/returns.py`).
- Reef Blaster: a fish-shooting arcade game. Each shot is one round; the hit chance is 96% divided
  by the fish's prize (2x to 100x), so every target returns 96%.
- Mob Boss Hi-Lo: guess higher or lower, cash out any time; 97% of the fair price per guess.
- Lobby tiles show each game's animated scene with theme glow; music and effects have a hall
  reverb, chord pads and fuller win sounds.

## Table and instant games

| Game | How it works | RTP |
|---|---|---|
| Blackjack | Hit, stand or double; dealer stands on all 17s; blackjack pays 3:2 | ~99% |
| European Roulette | Single zero; chips on numbers, colours, dozens and even-money bets | 97.3% |
| Video Poker | Jacks or Better 8/5; hold cards and draw once | ~97.3% |
| Peg Drop | Ball drops through 12 rows of pegs; low, medium or high risk | ~97% |
| Gem Mines | 25 tiles, pick 1-24 mines, reveal gems and cash out any time | 97% |
| Pharaoh's Tomb Mines | Gem Mines maths in an Egyptian tomb | 97% |
| Baccarat | Punto banco, 8 decks; Player 1:1, Banker 0.95:1, Tie 8:1 | 98.9% / 98.8% / 85.6% |
| Multi-Hand Blackjack | Up to 3 hands against one dealer, 6-deck shoe | ~99% |
| Pairs & Surrender Blackjack | Pairs side bet 6/12/25 to 1, late surrender for half the stake | ~99% (side bet 93.9%) |

Multi-step rounds (blackjack, video poker, mines) take the stake when the round starts and keep the
deck or mine positions on the server only. If you leave mid-hand, the round is still open when you
come back.

## Running for real players (closed trial)

This build is meant for a small, invited group. Read this section before you let anyone in.

**What is real now:** staff login with roles and a tamper-evident audit log; every back-office action needs a
staff token; players' money moves through an atomic double-entry ledger (bet, win and round record commit
together); hashed sessions; login and sign-up rate limits; the player's location comes from the server (your
proxy), never from the browser; payments are scoped per player; staff credits carry the same wagering rule as
deposits before they can be withdrawn; the fairness seed and counters survive restarts and can be revealed.

**What is still a stand-in (the app refuses to start in `CASINO_ENV=prod` until you confirm each one):**

| Stand-in | What it means | Needed before real money |
|---|---|---|
| Payment provider | `MockPSP`: cards are never charged, payouts go nowhere | A real PSP adapter with `MockPSP`'s methods, see "Connecting a real payment provider" below |
| KYC / age / sanctions | Anyone can type any date of birth | A vendor adapter in `PlayerService._kyc_check` |
| Geolocation | Real only when `CASINO_GEO_HEADER` is set to a header your proxy fills | A geolocation vendor at the proxy |
| RNG and game maths | Provably fair HMAC RNG; not lab-certified | GLI-19 / equivalent certification |
| Licence rules | `config/jurisdictions.json` is fictional | Your regulator's real limits and reports |

### 1. Create staff accounts (on the server, passwords typed at the prompt)

    python tools/create_staff.py --username amira --role admin
    python tools/create_staff.py --username ben   --role admin
    python tools/create_staff.py --username carla --role finance

Roles: `viewer` (read) < `support` (suspend players) < `finance` (review withdrawals, credit players) < `admin`
(RTP, seed rotation, pipeline, approvals, audit log). Production refuses to start with fewer than **two active admins** (or with `CASINO_TWO_PERSON=0`) unless
`CASINO_ACCEPT_SINGLE_ADMIN=1` accepts the risk, as `run_trial.bat` does for a closed trial: RTP changes and credits above
`CASINO_CREDIT_APPROVAL_THRESHOLD` (default 1,000.00) need a second admin to approve.

### 2. Settings (environment variables)

| Variable | Meaning |
|---|---|
| `CASINO_ENV` | Must be exactly `dev` or `prod` (anything else refuses to start). **Defaults to `prod`** (fail closed): start-up safety checks on, API docs hidden, HSTS header. Set `CASINO_ENV=dev` for a local demo (`run.bat` and `make api` do) |
| `CASINO_ALLOW_MOCK_PSP=1`, `CASINO_ALLOW_MOCK_KYC=1` | You confirm those two are stand-ins (a no-money trial) |
| `CASINO_ALLOW_NO_GEO=1` | You confirm location is NOT checked (no proxy/CDN available). Fine for friends, not for a licence |
| `CASINO_GEO_HEADER=CF-IPCountry` | (needs `CASINO_TRUST_PROXY=1` as well) Header your proxy/CDN sets to the visitor's country. It MUST overwrite any copy sent by the client |
| `CASINO_TRUST_PROXY=1` | Use `X-Forwarded-For` for rate limits (only behind your own proxy) |
| `CASINO_TRUSTED_PROXY_HOPS=1` | Number of proxies in front of the app; the client address is that many entries from the right of `X-Forwarded-For` |
| `CASINO_PLAYS_PER_MINUTE=600`, `CASINO_MONEY_OPS_PER_MINUTE=20` | Per-player throttles on rounds and on deposits/withdrawals/purchases/redemptions (raise only for load tests such as `tools/stress_test.py`) |
| `CASINO_REQUIRE_STAFF_MFA` | Staff must sign in with an authenticator code (default on in `prod`, off in `dev`). Enrol with `python tools/create_staff.py --enroll-mfa --username NAME`; the app refuses to start in prod while an active staff account has none |
| `CASINO_ALLOW_MULTI_WRITER=1` | Overrides the single-writer lock (by default a second process on the same data folder refuses to start). Only for a multi-writer database; with SQLite it re-opens double-payout races |
| `CASINO_LEDGER_KEY` | Secret that keys the ledger hash chain. If unset, a random key is created in `<data dir>/ledger.key`. Back it up separately from the database |
| `CASINO_ADOPT_LEGACY=1` | For ONE start only: accept a database from before signed records existed. Without it the app refuses to start when a signed record is missing |
| `CASINO_ONE_ACCOUNT_PER_PERSON`, `CASINO_REQUIRE_PAYOUT_METHOD`, `CASINO_RETURN_TO_SOURCE`, `CASINO_REQUIRE_TERMS` | On in `prod`, off in `dev`: one account per person (name + date of birth), prizes only to an account in the player's own name, card money goes back to the card first, players must accept the rules |
| `CASINO_PURCHASE_HOLD_DAYS` | Days after a card payment before a prize can be paid (14 in `prod`, 0 in `dev`) |
| `CASINO_TERMS_VERSION` | Name of the present rules text. Change it when the text changes: every player is asked to accept again |
| `CASINO_PSP_WEBHOOK_SECRET` | Secret (16+ characters) that signs the payment provider's messages to `/api/psp/webhook`. Required once the provider is real |
| `CASINO_GEO_REGION_HEADER` | Header your proxy/CDN sets to the visitor's state. With it, blocked states are enforced by location and not only by what the player typed |
| `CASINO_ANCHOR_FILE` | Outside record of the ledger's end (default `<data dir>/anchors.jsonl`). An old database copy put back by hand is refused at start. Put it where the casino's own account can only add lines: next to the database it does not stop somebody who can edit both |
| `CASINO_CASH_REVIEW_FROM` (100000 in `prod`) | Cash withdrawals from this amount (minor units, so 1,000.00) wait for staff review |
| `CASINO_ALLOW_MODE_CHANGE=1` | Open data that was used with `CASINO_ENV=prod` in `dev` anyway. Without it the app refuses, so that the demo launcher cannot switch off the trial's rules |
| `CASINO_TWO_PERSON=1` (default) | Second-admin approval for RTP changes and large credits |
| `CASINO_ACCEPT_SINGLE_ADMIN=1` | Start in prod with fewer than two admins, or without two-person approval. Closed trials only |
| `CASINO_APPROVAL_TTL_HOURS` (72) | A request nobody decided in this time lapses |
| `CASINO_ALERT_WEBHOOK` | Slack-style webhook for alerts |
| `CASINO_ALERT_EMAIL_TO`, `CASINO_SMTP_HOST/PORT/USER/PASS/FROM` | Email alerts |
| `CASINO_DATA_DIR` | Where the database and event files live (back this up) |

#### Connecting a real payment provider

Write a class with the methods of `MockPSP` in `casino/payments.py`. The comments there are the contract; the points that cost money when wrong:

- `charge`, `payout`, `refund`: send our reference as the provider's **idempotency key**. Raise `ComplianceError("psp_declined", ...)` only for a clear refusal;
  let every other error through, so that the payment stays "unconfirmed" and is looked up later.
- `payout` receives `destination` (`bank` or `card` with the provider's token) and must refuse to pay without one.
- `verify_destination(token, holder)` must confirm that the account belongs to that person.
- `cancel` returns `True` only when the provider **confirms** that the money did not and will not move. Everything else is `False`.
- `lookup` returns what the provider really did for a reference.

Messages from the provider (disputes, returned payouts, late confirmations) arrive at `POST /api/psp/webhook`. The adapter translates them to:

    X-Webhook-Signature: t=<unix time>,v1=<hex HMAC-SHA256 of "<t>.<body>">
    {"id": "...", "type": "dispute.opened", "data": {"merchant_ref": "...", "reference": "...", "amount": 999, "currency": "USD"}}

Types: `charge.succeeded`, `payout.paid`, `payout.returned`, `refund.succeeded`, `dispute.opened`, `dispute.won`, `dispute.lost`. Each id is applied once.
A message that does not fit our records is kept and raises an alert. Cash-mode disputes and refunds are booked too; what the player cannot cover becomes a debt that staff can settle on the player card. Messages that fit nothing are listed under **Withdrawals & approvals**.

### 3. Put it behind HTTPS

Run one process (`python -m uvicorn casino.api:app --host 127.0.0.1 --port 8000 --no-proxy-headers`, never several workers: SQLite is
single-writer) behind Caddy, nginx or a CDN that terminates TLS and sets the geo header. Do not expose port 8000.
Open `/backoffice` for staff; keep it off the public internet or behind your VPN / IP allow-list if you can.

### 4. Back office

- **Overview**: alerts (ledger doesn't balance, cached balance mismatch, hash chain broken, slow shots, error spike,
  low disk, stuck payments, a game's return outside the statistically expected range, a changed staff log, a jackpot pool that differs from the
  ledger, prizes waiting for review, unusually many free entries), live shots per minute and time
  per shot, database size, disk.
- **Money & games**: deposits, withdrawals; stakes, GGR and player liability per coin; observed vs expected return per game (checked only
  after 3,000 rounds, at 4 standard errors, so normal swings do not alarm), biggest wins.
- **Players**: search, balance, ledger, rounds, limits, suspend / reinstate, credit.
- **Withdrawals & approvals**: held withdrawals, AML cases, pending second-person approvals.
- **Prizes & free entry**: where each prize goes, its waiting period and what the player bought; search for free-entry codes and enter the day the card arrived.
- **Privacy & tax**: closed accounts and deletion requests ("Done" on a deletion request deletes the sign-in, e-mail and payout accounts at once and the name after 5 years; counsel must confirm that period), and prizes per person and year.
- **Player card**: open a compliance case, refund a purchase, take coins back, see other accounts of the same person.
- **RTP**: Reef Blaster, Sky Ace Squadron and Lucky Koi Catch, 75.00% to 96.00% in steps of 0.01%. Each target's hit
  chance is RTP divided by its prize, so every target pays back the set percentage. A change applies from the next
  shot; every round records the RTP it was played at.
- **Audit & fairness**: every staff action (hash-chained), seed rotation (reveals the old seed so players can verify).

Running the data pipeline pauses all play for 30 to 60 seconds, so do it when nobody is playing.

### 5. Before inviting people

    python tools/stress_test.py --players 8 --plays 300 --geo AA --staff-user NAME --db demo-data/casino.db
    python tools/browser_smoke.py --staff-user amira --staff-pass ... --second-staff-user ben --second-staff-pass ...

Back up before every session with `python tools/backup_db.py --data-dir demo-data --out backups/` (safe while running) and keep `ledger.key`
somewhere else. To go back: stop the server, then `python tools/backup_db.py --data-dir demo-data --restore backups/casino-....db`. Do not copy
`casino.db` by hand: only this tool marks the copy, so that open rounds are refunded and everyone is signed out.

**After a restore the casino stays closed.** The tool compares the replaced database with the backup, puts exclusions, limits, suspensions and staff switch-offs
back, and lists payments made in between. An admin settles them with the provider and reads the list on **Overview > After the restore**, then opens the casino.
On Windows, `backup.bat` and `restore.bat` do the same. After the trial, run the stress test again against the database
the players built up.

## Sweepstakes mode (default in closed trial)

With `CASINO_ENV=prod` the site runs as a **sweepstakes casino** (turn off with `CASINO_SWEEPS_ONLY=0` for the old cash model).

- **Two coins.** Gold Coins (GC) are play-only and are sold in packages. Sweeps Coins (SC) are never sold; they come free with packages, as the sign-up bonus, from rewards, from the daily wheel, referrals, staff credits and the mail-in free entry. 1 SC = $1 when redeemed.
- **Sign-up bonus** is 150,000 GC + 2 SC. The bonus SC can be played but can never be redeemed; winnings from them can.
- **Play-through 1x** on redeemable SC (purchases, staff credits, rewards) before any redemption; a changed rule counts for coins given from then on. Minimum 10 SC and 5 open requests per player (not for players who are leaving). Daily limit $3,000 + $2,000 per VIP tier, weekly = 5x daily.
- **Redemptions** go to the back office (Prizes & free entry): finance approves or rejects (rejected coins return). Open AML cases hold them automatically.
- **Free entry (AMOE):** player gets a code, mails a card, staff credit 5 SC on receipt and note where the card can be found. Above 250 SC per staff member in 24 hours a second admin approves. **Set the mailing address in Back office > Sweepstakes settings > amoe before inviting anyone.**
- **Blocked states:** AZ, OR and states that ban sweepstakes (CA CT ID IN LA ME MI MT NJ NV NY OK TN WA at the time of writing, 19 Dec 2026). The state is self-declared (no geolocation vendor yet), so this is not hard enforcement. Laws change; have counsel confirm and replace the draft rules text.
- **Settings:** every number (packages, VIP, rewards, limits, blocked states) is editable in the back office; the risky ones need a second admin.
- **Placeholders to confirm:** package prices and free SC, VIP thresholds and rewards, wheel and streak prizes are modelled on industry practice, not on a verified copy of any operator.
- **Not covered yet:** coin expiry; the Spark reconciliation covers cash mode only (sweeps purchases and redemptions are in their own tables and events); real payment, KYC and geolocation are still mocks.
- Use a fresh `demo-data` folder: accounts made in the old cash model are not sweepstakes players.
- Browser test of the production rules (own server, temporary data): `node tools/browser_preproduction.js`.
- Browser test: `python tools/browser_sweeps.py --staff-user A --staff-pass P` against a running server.

## Fruit machines (5, 20, 30, 40 and 100 lines)

Five original fruit slots on the blitz engine: Cherry Spark 5, Sunny Orchard 20 (2x sunflower wilds), Harvest Moon Fruits 30 (expanding middle-reel wild), Inferno Orchard 40 (expanding wilds on reels 2-4) and Fruit Fiesta 100 (extra stars, up to 12 free spins). Cherries, lemons, oranges, plums, grapes, watermelons and sevens pay left to right; star scatters pay anywhere (3 to 9) and 3+ start free spins. The line bet is stake / lines, so return is the same at every line count: about 95-96.5% each, measured over 1,000,000 simulated rounds (the top win is large, so a few thousand rounds swing a lot). They are licensed in every jurisdiction in config/jurisdictions.json, play on GC and SC, and use the same provably fair stream and ledger as the other slots. Test: `python tools/browser_fruit.py`.

## More themed slots and the scratch card

Six more original video slots (Sands of the Sphinx, Sunwing Ascent, Iron Horse Inferno, Penalty Kings, Genie's Wish Wheel, Throne of the Netherworld) reuse an already-measured blitz configuration with new names and art. Gilded Scratch is a nine-cell scratch card: three or more of a symbol win its prize (0.35x to 150x), about 95.8% over 2,000,000 simulated cards. Not built: a Mancala board game (it is a skill game against an opponent, which needs a legal decision first).

Return figures are not shown to players: game screens show "Provably fair" instead. Do not display a "certified" badge until an independent test lab has certified the games. Players can still verify every round from the server-seed hash and the revealed seed.

## Return settings (back office > RTP)

Every blitz-engine slot (fruit machines and themed slots), the scratch card and the three shooters have a return setting between 75% and 96%, two-admin approval when two_person is on, and an audit trail. The **All slots + scratch card** row changes them together. A setting is the real return: every pay is multiplied by setting / designed return of that game (`casino/returns.py`, 94.1% to 97.5%). The default is the designed value, nothing changes until you change it, and a game can always be set back to its design. Players are not shown these figures. Table games, hold-and-spin, bingo and the progressive jackpot slot are not adjustable. The setting used is stored on every round.

## Jackpot pool in the ledger

The Grand pool of Gold of the Titans is money set aside for the players, in the account `house:jackpot_pool:<USD|GC|SC>`: `jackpot_seed` (first start), `jackpot_contribution` (1% of each stake), `jackpot_win` (the prize leaves the pool; the player is paid through the round as before) and `jackpot_restart` (what the house adds to begin again at 5,000.00). A pool from an older database is booked once as `jackpot_opening`. The monitor compares the pool on screen with the ledger.

## Repeated requests

A key (`idempotency_key`) stands for one request: the same request gets the first answer again, a different one with that key is refused (409). Every round has a key, and every move inside a round carries `seq`, the number of moves already made, so a lost answer can be asked for again without playing twice.

## Store checkout (test mode)

Clicking Buy opens a checkout: package summary, card form, 18+ confirmation and a Pay button; nothing is charged before that. The browser checks the card number and sends only a PSP token (`tok_visa`, `tok_decline`, `tok_insufficient`), never the number. Test cards: 4242 4242 4242 4242 (approved), 4000 0000 0000 0002 (declined), 4000 0000 0000 9995 (insufficient funds). One idempotency key per checkout, so a double-click charges once. With a real PSP, replace the card fields with the PSP's hosted fields. Browser test: `python tools/browser_checkout.py`.

## Stress test (checks the ledger under load)

With the server running, in another terminal:

    python tools/stress_test.py --players 8 --plays 300 --db demo-data/casino.db

It creates throw-away players, fires rapid shots and other games, prints the time per play, then checks the
ledger sums to zero, no hash chain is broken, and every balance equals deposits + payouts - stakes.
Per-play time should stay flat (a few ms) however many rounds the database holds. Leave out `--db` if the
server is on another machine (the ledger-health check still runs). The throw-away accounts stay in the
database; use `reset.bat` for a clean start afterwards.

## End-to-end audit

`python tools/e2e_audit.py` runs 291 checks in-process (sign-up rules, store, play on GC and SC, redemption review, daily/weekly limits, AML hold, suspension, self-exclusion, rewards, free entry, referral, staff credits and approvals, settings, dashboard totals against the ledger) and ends with the ledger, hash-chain, negative-balance and coin-conservation invariants after every phase. `tools/browser_redeem.py` checks the redemption screen and the staff queue in a real browser.

`python tools/sweeps_pipeline_check.py` (needs Java) runs the PySpark pipeline over sweepstakes data: every coin purchase and every paid redemption is matched against the PSP settlement file, and the regulatory report counts Sweeps Coin play only (Gold Coins have no cash value).
