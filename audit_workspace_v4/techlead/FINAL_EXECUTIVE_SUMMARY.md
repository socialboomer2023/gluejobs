# Summary for the owner, audit round 4

**WINDFALL is not ready for real money or real prizes.** A closed trial without money and prizes is fine if you keep to the conditions below.

**What improved.** Of the 92 problems found last time, 60 are fixed, 18 are partly fixed, 13 are open and 1 came back in another form. The books are sound in normal use. We found no way for a player to create money, and the game results can be checked independently.

**What we found now.** 68 points: none critical, 3 high, 17 medium, 37 low, 11 observations.

## The three serious problems
1. **Reports stop after a jackpot game.** One round of Gold of the Titans, even with play money, stops the daily reports. The books stay right. The repair is small, and we tested that it works. (FM4-001)
2. **Restoring a backup is dangerous.** The system forgets what happened after the backup. In our test a prize of 2,000 was paid twice, and a player who had excluded themselves could play again. Nothing warned us. (FM4-002)
3. **Self-exclusion fails for many names.** Names in Chinese, Cyrillic or Arabic letters are not recognised. An excluded person can simply sign up again. (FM4-003)

## Other points worth knowing
- The hourly "Time for a break?" message does not stop play. One game went on firing by itself behind it. (FM4-018)
- One admin can get round the rule that two people must approve a payout under review. (FM4-006, FM4-016)
- Some messages from the payment provider can get lost. (FM4-007, FM4-012)
- Some screens show wins that are higher than what is paid. (FM4-017)
- A customer can end up paying a debt twice. (FM4-019)

## Conditions for the closed trial
1. No money, no prizes, nothing of value for the coins, and testers are told so before they join. The payment, identity and sanctions parts stay simulated.
2. Invited adults only, a small group known to the owner. Nobody who has excluded themselves from gambling, because exclusion can be bypassed (FM4-003, FM4-011) and the break message does not stop play (FM4-018).
3. Reachable only on the owner's computer or a private network. No public address, no tunnel (FM4-046).
4. Start it only with run_trial.bat, never with run.bat, which opens the same accounts with the trial's rules off (FM4-053). Test the launchers on that Windows computer first (FM4-054).
5. Sweepstakes mode only. Cash mode stays off.
6. Do not restore a backup into the running trial. If it is unavoidable, compare payments, exclusions and suspensions with the kept old database by hand before opening again (FM4-002).
7. Do not use the pipeline's reports, or fix FM4-001 first. The ledger itself is right.
8. A named person looks at Back office > Health every day. Staff use the second factor. A backup is made daily and kept on another disk.
9. If one admin runs the trial alone, write that down: the second-person controls are then not tested.

## What to do next
1. Repair the three serious problems and the break message.
2. Try the start files on your own Windows computer. Nobody has tested them there in four audits.
3. Before real money: real payment, identity and location partners, a game certificate, and a lawyer's opinion for each state.

This is a technical review and not a legal opinion. The full list is in `FINAL_MASTER_FINDINGS.md`, the order of work in `FINAL_REMEDIATION_ROADMAP.md`.
