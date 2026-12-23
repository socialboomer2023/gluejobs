# Evaluator: executive summary (round 4)

**Not ready for real money or real prizes.** 27 findings: 0 critical, 1 high, 10 medium, 11 low, 5 informational.

**What holds.** The ledger stayed balanced in every test that checked it, including two processes writing at the same time. I found no way for a player to create money or coins. Backup, restore, disputes on ordinary purchases and role separation worked. All 664 existing tests pass.

**What to fix first**
1. **Reports stop after one jackpot round (EV4-001, high).** One player on Gold of the Titans is enough: no regulator report, no nightly AML findings, no provider reconciliation. The books themselves are right; the check in the report is not.
2. **Coins can be cashed out without playing them (EV4-002, 003).** Earlier play counts for later purchases, and splitting a request avoids the AML rule. Staff review, the 14-day wait and return to card remain as barriers.
3. **Insider controls have gaps (EV4-004, 007, 008).** One admin can close a case and then pay alone; any staff login can delay tamper checks; take-backs have no daily total.
4. **Some disputes are lost (EV4-005).** If the message does not fit at arrival, the player is not stopped and staff have no screen to handle it. A warning is shown.
5. **State of residence is only what the player says (EV4-009),** and the production start check does not mention it.
6. **Cash mode is not complete (EV4-006, 011).** Keep it off.

**Before launch in any case:** real payment, identity and location vendors, lawyer-approved rules and state list, certified game maths.

**Decisions for the owner:** Is play-through meant per purchase or over a lifetime? Will cash mode be launched at all? Should closing a compliance case need two people?

**Limits of this review.** No browser was run; most test files and parts of the player page (listed in the report, section 16) were not read; vendors are simulated. Nobody has checked these results yet, and this is not a legal opinion.

Details: `AUDIT_REPORT_EVALUATOR.md`. Scripts to repeat every experiment: `scripts/`.
