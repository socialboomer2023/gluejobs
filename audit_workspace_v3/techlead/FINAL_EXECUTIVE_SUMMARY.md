# Executive summary, audit 3 (Tech Lead)

## Decision

**NOT READY FOR PRODUCTION** with real money or real prizes, in either mode.

**A closed trial with no money and no prizes is acceptable** if the conditions below are met.

## Why

The money engine works well: entries balance, nothing was paid twice under attack, and results come only from the server. What is missing are the controls around it: who the player is, where they are, whether the money is safe to pay out, and proof that records were not changed. The current build cannot lose real money, because payments are simulated.

- 92 findings: 0 CRITICAL, 13 HIGH, 45 MEDIUM, 31 LOW, 3 INFORMATIONAL.
- 89 defects (11 HIGH, 44 MEDIUM, 31 LOW, 3 INFORMATIONAL) and 3 launch conditions (2 HIGH, 1 MEDIUM).
- 14 findings are new. One changes the plan: there is no waiting period between a card purchase and a payout.

## The HIGH findings in plain words

| Id | What it means | Type |
|---|---|---|
| FM3-001 | The biggest coin package pays out more than it costs. A player can take a certain profit of about $109 a day. | Defect |
| FM3-002 | Someone with access to the database file can invent money, and all checks say the books are fine after the next start. | Defect |
| FM3-003 | After restoring a backup, the games repeat results players have already seen, so they can bet on known outcomes. | Defect |
| FM3-004 | Players who exclude themselves, or whose state becomes blocked, cannot collect prizes they already won. | Defect |
| FM3-005 | An excluded or banned person can open a new account at once with the same name and birth date. | Defect |
| FM3-006 | One person with one free account can make the site almost unusable by logging in repeatedly. | Defect |
| FM3-007 | There is no way to record a refund or card dispute, and staff cannot take back a wrong credit. | Defect |
| FM3-008 | If staff lower a game's return, the prizes shown to players stay the same but less is paid. | Defect |
| FM3-009 | The player's state is whatever they type in. | Launch condition |
| FM3-010 | The money-laundering checks cannot trigger in sweepstakes mode. | Defect |
| FM3-011 | Payments, identity, sanctions and location checks are stand-ins. | Launch condition |
| FM3-012 | One free account can fill the disk and stop the site. | Defect |
| FM3-013 | Card purchases can be turned into payouts the same day, before a card dispute can appear. | Defect |

**Together they are worse.** One person with ten accounts put in $49,995 and was paid $51,087 the same day, and nothing raised an alarm. With real cards they could then dispute every payment. This becomes CRITICAL once real payments are connected and those gaps are still open.

## Ratings

Scale: Good, Fair, Weak, Not ready.

| Area | Rating | Why |
|---|---|---|
| Technical | Fair | Sound core; one lock for everything; Windows start untested |
| Financial | Weak | Loss-making package, instant cash-out, no refunds or disputes |
| Security | Weak | Two easy ways to stop the site; login and staff roles are sound |
| Legal and compliance | Not ready | Identity, state, AML and free entry incomplete; needs counsel |
| Ledger | Fair | Correct arithmetic and races; changes can be hidden |
| Gaming | Fair | Fair number generation; repeats after a restore; no certification |
| **Sweepstakes mode** | **Not ready** | All HIGH findings apply |
| **Cash mode** | **Not ready** | Needs a licence, and has automatic payouts with no ceiling and wrong tax and activity reports |

## Compared with the earlier audits

Of 95 earlier findings, 30 are fixed, 36 partly fixed, 24 not fixed (mostly decisions or vendors), 2 regressed, and 3 needed no fix. All three earlier CRITICAL findings are fixed.

## Conditions for a closed no-money trial

1. Invited people only, clearly told that coins have no value. No prizes of any kind.
2. Not open to the public internet: one account is enough to stop the site.
3. Leave the game return at 96%.
4. Do not restore a backup into a running trial without starting a new seed first. The system refuses a new seed while any table round is open, for up to 24 hours.
5. Keep a copy of `ledger.key` in a separate place, and limit who can open the data folder.
6. Two different people as admins, with two-factor sign-in on (`run_trial.bat` turns it off).
7. Start with a fresh data folder, in a path without `#` or `%`. Test that a backup can really be restored.
8. Test all five launchers once on the owner's Windows computer.

## Not checked

Real vendors, Windows, large volumes, game certification and the law. The 14 new findings were checked only by me.
