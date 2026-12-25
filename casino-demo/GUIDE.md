# Sweepstakes casino trial: the one-page guide

This is the whole picture in plain language: how to start it, how to create staff logins, how to put coins on an account, and what Gold Coins and Sweeps Coins mean for players and for you.

> **Status.** This is a closed trial for a small group of real people. **Card payments, identity checks and location checks are still simulated.** No real money moves. Do not take real money until real vendors are connected and a lawyer has approved the rules.

---

## 1. How to run it after unpacking

**You need:** Windows, and Python 3.11 or newer from python.org (tick **"Add python.exe to PATH"** when installing). Java is only needed for the optional data pipeline, not for running the site.

1. **Unzip the whole zip** to a normal folder (for example `C:\casino\`). Do not run anything from inside the zip.
2. **Double-click `run_trial.bat`.**
   - First time only: it builds its own Python environment and installs what it needs. This takes a few minutes. Wait.
   - If no staff login exists yet, it asks you to create an admin (see section 2).
   - Then it sets up **two-factor sign-in** for every staff login that does not have it (see section 2). Have your phone ready.
   - Then the server starts. **Leave that window open.** Closing it stops the casino.
3. Open in your browser:
   - Players: **http://127.0.0.1:8000/**
   - Staff back office: **http://127.0.0.1:8000/backoffice**
4. To stop: click the window and press **Ctrl+C**.

**Other files**
| File | What it does |
|---|---|
| `create_staff.bat` | Adds a staff login (admin, finance, support or viewer). |
| `reset.bat` | **Deletes every account, balance and record** and starts fresh. Use between test rounds. Cannot be undone. |
| `backup.bat` | Makes a backup in the folder `backups`. Safe while the casino runs. |
| `restore.bat` | Puts a backup back. Close the casino first. |
| `run_tests.bat` | Runs the automatic tests. |

**Where your data lives:** the `demo-data` folder next to the bat files. Back it up with `backup.bat` (see "Backups" below), not by copying files.

**Friends testing from their own computers:** `127.0.0.1` only works on your PC. To let friends in you need the site behind HTTPS (a proxy such as Caddy or Cloudflare in front of it). Do not just open the port on your router. The README section "Running for real players" has the settings. Run it as **one** server process only.

---

## 2. How to create the admin logins

- Easiest: just run `run_trial.bat`. If there is no admin it asks for a username and then asks you to type a password.
- Later, to add more: double-click **`create_staff.bat`**, type a username (3+ characters), choose a role, then type the password at the prompt. **You type the password yourself; it is hidden and is never stored in any file or shown to anyone else.** Do not send passwords to anyone, including me.
- **Make two admins.** Risky actions need a second person to approve (see below). One admin cannot approve their own request. A request nobody decides within 3 days lapses.

| Role | Can do |
|---|---|
| viewer | Look at dashboards and player figures. No names, reasons, e-mail or transactions. |
| support | Also suspend a player, lift ordinary suspensions (fraud, dispute and legal ones need finance or an admin) and see the free-entry queue. |
| finance | Also credit coins, approve or reject prize redemptions, credit free-entry cards. |
| admin | Everything: settings, return (RTP) changes, approvals, audit log, releasing held redemptions. |

**Needs a second admin to approve:** large coin credits, return (RTP) changes, large refunds and coins taken back, and changes to blocked states, prize limits, coin packages, play-through, referral, sign-up bonus and VIP tiers. The requester sees "needs a second person's approval"; the other admin approves under **Withdrawals & approvals**.

**Two-factor sign-in (staff only).** Staff sign in with their password **and** a 6-digit code from an authenticator app on their phone (Google Authenticator, Microsoft Authenticator, Authy). `run_trial.bat` and `create_staff.bat` guide you: in the app choose "Enter a setup key", type the key shown in the window, then type the code the app gives you. The key is shown once. **Lost or new phone:** run `.venv\Scripts\python tools\create_staff.py --data-dir demo-data --enroll-mfa --username NAME` and type the new key into the app.

To reset a password or disable a login, open a command window in the folder and run `.venv\Scripts\python tools\create_staff.py --username NAME --reset` (asks for a new password) or `... --username NAME --disable`.

---

## 3. How to add money (coins) to an account

### While testing

**A. Like a real player: buy a package in the Store (no staff needed).**
Players open **Store**, pick a package, and get a checkout with a **TEST MODE** banner. Use these test cards (any future expiry, any 3-digit CVC, tick the 18+ box):

| Card number | Result |
|---|---|
| 4242 4242 4242 4242 | Approved |
| 5555 5555 5555 4444 | Approved |
| 4000 0000 0000 0002 | Declined |
| 4000 0000 0000 9995 | Declined (insufficient funds) |

A package gives Gold Coins plus free Sweeps Coins (for example $9.99 = 125,000 GC + 10 SC). Nothing is charged for real.

**B. Staff credit (for testing or goodwill).**
Back office, **Players**, click the player, then fill: **Coin** (GC or SC), **Amount** (in coins), **Reason**, and press **Credit player**. The player's balance updates on their screen within a few seconds, with no refresh needed.
- Amount is in coins: type `100` for 100 SC.
- Credits above 1,000 SC (or 100,000 GC) wait for a second admin to approve.
- Staff-credited SC carry the same **1x play-through** as bought coins before they can be redeemed.
- Every credit is saved in the audit log with who did it and why.

**C. Free ways players get coins:** welcome bonus (150,000 GC + 2 SC) at sign-up, daily wheel, daily streak, VIP rewards, tasks, referral, and the mail-in free entry (finance credits it when the card arrives and writes down the scan or mail-log number).

### In real production

- **Players get coins only by buying Gold Coin packages through the real card provider** (not connected yet), or by the free ways above. **Sweeps Coins can never be bought directly.**
- **There is no "add cash" button.** Staff credit is only for corrections, goodwill and promotions. Every one is audited, and large ones need two people.
- Money out is **prize redemption**, reviewed by finance (section 4).

---

## 4. Gold Coins and Sweeps Coins in plain language

### The idea in one minute
Think of an arcade with two kinds of tokens.

- **Gold Coins (GC): fun tokens.** They have **no cash value**. Players can buy them, get them free, play with them, and lose them. They can never be turned into money.
- **Sweeps Coins (SC): prize tokens.** They are **never sold**. Players get them **free**: with a Gold Coin purchase, at sign-up, daily rewards, referrals, and by sending a free mail-in request. **1 SC = $1.00** if redeemed as a prize.

So the player is buying fun tokens, and the prize tokens come as a free extra. This "no purchase necessary" structure is the legal basis of the sweepstakes model. **The free ways of getting SC must stay real and easy to use**, and the rules page and your lawyer's wording matter. Treat this as a legal structure that needs counsel, not just software.

### What a player does
1. **Signs up** and picks their US state. Blocked states (Arizona, Oregon and others) cannot join. They get 150,000 GC and 2 SC as a bonus. The 2 bonus SC are **play-only** (the player can play them, and winnings from them are redeemable, but the 2 SC themselves can't be cashed out).
2. **Plays** any game in either coin. A switch at the top changes between Gold Coins and Sweeps Coins.
3. **Gets more coins** from the Store, daily rewards, or free mail-in entry.
4. **Redeems prizes:** after playing their SC through **once (1x)**, they ask to redeem on the Prizes page, confirm, and wait for staff approval. Limits: **$3,000 a day and $15,000 a week**, plus **$2,000 more per day for each VIP tier** (weekly is 5x the daily).
   The first time, they add a **payout account in their own name**. After a card payment, prizes are paid **14 days** later at the earliest, and what was paid by card goes back to that card first.
5. VIP tier grows as they play SC, raising limits and rewards.

### What you (admin) do
- **Review redemption requests** (Prizes tab): approve or reject. Reject returns the coins to the player. A request held by an anti-money-laundering case can only be released by an admin.
- **Process free-entry cards** when the mailed card arrives: find the code, enter the day the card arrived, approve.
- **Refund a purchase or take coins back** on the player's card (Players tab). Large amounts need a second admin.
- **Compliance cases:** open one when something looks wrong. *Escalate* and *Mark reported* keep payouts on hold; a **different** admin must release a reported case.
- **Privacy & tax tab:** closed accounts, deletion requests, and prizes per person for your tax adviser.
- **Credit coins** when needed, **suspend** a player, **approve** risky changes as the second person.
- **Change settings** (Sweepstakes settings tab): blocked states, packages, limits, bonuses, VIP tiers, and the mailing address for free entries. **You must set that mailing address before real players use it.**
- **Set the game return (RTP)** between 75% and 96% for slots and the scratch card (RTP tab). The number is the real return; next to it you see what the game was designed for. Players do not see return figures; they see "Provably fair".
- **Watch the dashboard:** sales, prizes paid, coins outstanding and the money the casino owes players. These totals were checked against the ledger in the audit.

### The one rule of thumb
**GC = play for fun. SC = play for a chance at a prize. Money in = buying GC. Money out = redeeming SC. SC come free.**

---

## 5. What is real and what is still a stand-in

| Piece | Today |
|---|---|
| Games, coins, wallet, limits, back office, audit | Working and tested |
| Card payments | **Simulated** |
| Identity (KYC) | **Simulated**: everyone passes |
| Location | Player **picks** their state; no real location check |
| One account per person | Compares name and birth date only; a false name gets past it until a real identity vendor is connected |
| Refunds, card disputes, returned payouts | Built and tested against the **simulated** provider only |
| Deleting personal data | Staff press **Done** on the request: sign-in, e-mail and payout accounts are deleted at once, the name after 5 years (**lawyer must confirm** the period) |
| Prize payouts | **Simulated** |
| Rules text, blocked-state list | **Draft: lawyer must confirm** |
| Free-entry mailing address | **Placeholder: you must set it** |
| Password reset, checking the email address, sending emails | Not built (an email address can be entered) |
| Coin expiry, Mancala | Not built |

Before real money: real card/payout provider, real identity and location vendor, HTTPS, and legal sign-off.

## Backups

Before every session, double-click **`backup.bat`**.

Also keep one copy of `demo-data\ledger.key` somewhere else (a backup cannot be used without it). To go back to a backup, close the casino first, then double-click **`restore.bat`**.

Everyone is signed out and open rounds are refunded. **The casino then stays closed** until an admin signs in to the back office, reads **Overview > After the restore** and presses "Open the casino again". Please do not copy `casino.db` by hand.
