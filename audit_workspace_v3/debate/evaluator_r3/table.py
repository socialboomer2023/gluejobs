import sys; sys.path.insert(0,"/home/user/gluejobs/audit_workspace_v3/evaluator/build")
from collections import Counter
S={"H":"HIGH","M":"MEDIUM","L":"LOW","I":"INFORMATIONAL"}
# id | title | related | mine | tester | evidence | preconditions | flag
EV="""001|$99.99 package pays more than it costs|dup TS3-001|H|H|executed, calculated|Default prices and limits; staff approve payout
002|Play-through can be pre-paid|dup TS3-002|H|H|executed|Surplus SC wagering
003|Ledger forged without the key, accepted after a start|rel TS3-022, 023, 044|H|H|executed|Database write access; a later app or tool start
004|Audit log erased and re-chained|rel TS3-023, 044|H|H|executed|Database write access; a start before the next audit row
005|Restore replays seen random numbers|dup TS3-003; rel TS3-039|H|H|executed|Restore with the seed still active
006|Payout grace period measured from the request|dup TS3-015|M|M|executed, PSP simulated|PSP timeout, late execution, cancel wrongly reported as done
007|Excluded or blocked players cannot redeem|dup TS3-018|H|H|executed|Player holds redeemable SC
008|New account bypasses exclusion and per-person limits|dup TS3-006; rel TS3-013|H|H|executed|None
009|Compliance notes returned to the player|rel EV3-051|M|M|executed|Suspended or rejected player; AML text needs an existing case
010|Repeated valid logins stall the site|rel TS3-027|H|H|executed|One valid account
011|No refund, chargeback or webhook|dup TS3-005|H|H|read, executed|Real PSP
012|Paytable unchanged when the return is lowered|rel TS3-040|H|H|executed|Two admins lower the setting; no effect at 96%
013|State is self-declared|dup TS3-007 (part)|H|H|executed|None
014|Prod starts with a placeholder free-entry address|rel EV3-054, 057|M|M|executed|Operator skips the documented step
015|AML rules inert in sweepstakes mode|dup TS3-008, TS3-011|H|H|executed|Default packages
016|PSP, KYC, sanctions and geo are mocks (launch condition)|-|H|H|read, executed|Known and acknowledged at start-up
017|'approved' payout stranded by a crash|dup TS3-004|M|M|executed|Crash in a millisecond window
018|Mismatched idempotency keys accepted|rel TS3-010, 034|M|M|executed|Client reuses a key
019|Redemption fee read at payout|dup TS3-016|M|M|executed|Fee changed while a request is open
020|Rejecting one withdrawal clears another's AML case|-|M|M|executed|Cash account, two held withdrawals
021|'Reported' case releases funds; one person can do both steps|-|M|M|executed|An AML case exists
022|Excluded player can double|dup TS3-017|M|M|executed|Open round at exclusion
023|Winning open rounds forfeited after 24 h|dup TS3-019|M|M|executed|Round left open or player suspended
024|Oversized game options fill the disk|dup TS3-009|H|H|executed on a 60 MB volume|One free account
025|Staff and proxy login lock-outs|rel TS3-038 a, e|M|M|executed|Shared address, or proxy header not trusted
026|Free-entry approvals uncapped, one person|dup TS3-025|M|M|executed|Finance role; a second person pays out
027|VIP grants escape the ceiling; bad settings accepted|dup TS3-036; rel TS3-038 c|M|M|executed|Two admins approve
028|Pipeline stops before the regulator report|-|M|M|executed|Open PSP break, chargeback row, or no round ever
029|Event ids reused after a restore|dup TS3-028|M|M|executed|Restore with the lake kept
030|Back office blind in sweepstakes mode|dup TS3-026, TS3-029|M|M|executed|Sweepstakes mode
031|Rewards, free entry and sign-up skip geo|dup TS3-007 (part)|M|M|executed|Geo header configured
032|Mail-in codes expire on review date|rel EV3-054|M|M|executed|Review later than 14 days
033|Staff tools can fork the audit chain|dup TS3-024|M|M|executed, race forced|Tool and server write together
034|Cash payouts automatic with no ceiling|-|M|M|executed, balance seeded|Cash account, 1x wagered
035|Win cap undisclosed; takes jackpot money|dup TS3-020; rel TS3-041|M|M|executed, pool set by hand|Win above 100,000.00
036|RG, tax, privacy and recovery functions missing|-|M|M|read|None
037|Integrity scans block play|dup TS3-027|M|M|executed|Viewer role; long history
038|Dates and jurisdiction unsigned; approvals rewritable|dup TS3-022|M|M|executed|Database write access
039|Broken audit chain raises no alert|rel TS3-044|L|L|executed|Tampering or a fork
040|Only 9 of 73 games have a two-sided check|-|L|L|executed|None
041|Malformed Unicode gives 500|-|L|L|executed|None
042|Empty name and year-1 birth dates accepted|-|L|L|executed|None
043|Double offered, then refused|dup TS3-033|L|L|executed|Stake above half the maximum
044|Round actions not idempotent; page sends no key|dup TS3-034|L|L|executed, read|Lost reply
045|Stated returns wrong for some games|rel TS3-040|L|L|calculated, simulated|None
046|Page text contradicts the server|dup TS3-042|L|L|read; part in a browser|None
047|Docs and test tools drifted|rel TS3-042|L|L|executed, read|None
048|Search text unescaped (self-inflicted only)|-|L|L|executed by Tester, read by me|User types the markup
049|Grand jackpot share depends on stake|rel TS3-043|I|I|calculated|Stake above 10.00
050|Stale approvals; suspended player credited|dup TS3-037; rel TS3-047|L|L|executed|Old or outdated request
051|Nobody can open an AML case|rel EV3-015|M|M|read, executed|Default packages and only sweepstakes accounts
052|Double-click sends two deposits or withdrawals|rel TS3-030|L|L|executed in a browser|Cash account
053|Payout reported on the request date|-|L|L|executed|Cash withdrawal held, then paid
054|Free-entry queue hides newer codes after 200|rel EV3-032|M|-|executed|200 older codes still issued
055|Tiny redemptions hide other players' requests|-|M|-|executed|2.00 redeemable SC
056|No payout destination exists|rel EV3-011, 016|M|-|read, executed|Real PSP
057|Partial settings change resets other fields|rel EV3-014|L|-|executed|Change sent through the API with missing fields
058|Prod starts with two-person control off or one admin|-|L|-|executed|Operator setting
059|Play replies expose the hidden return setting|rel EV3-012|I|-|executed|None"""
TS="""001|$99.99 package pays more than it costs|dup EV3-001|H|H|executed, calculated|As EV3-001
002|Play-through banked|dup EV3-002|H|H|executed|As EV3-002
003|Restore replays random numbers|dup EV3-005|H|H|executed|As EV3-005
004|'approved' payout stranded|dup EV3-017|M|M|executed|As EV3-017
005|No refund, chargeback or debit path|dup EV3-011|H|H|read, executed|Real PSP
006|Exclusion bypassed by a new account|dup EV3-008|H|H|executed|None
007|State self-declared; geo skipped|dup EV3-013, EV3-031|H|H|executed|None
008|No real-time AML rule can fire|dup EV3-015|H|H|executed|Default packages
009|Any player can fill the disk|dup EV3-024|H|H|executed|One free account
010|Unconfirmed purchase shown as approved|rel EV3-018|M|M|executed (API by me, browser by Tester)|PSP timeout, then retry
011|Batch AML flags every redeemer|dup EV3-015 (part)|M|M|executed|Sweepstakes mode
012|Regulator report overstates active players|-|M|M|executed|Player uses more than one game
013|Sign-up bonus farming|rel EV3-008|M|M|executed by Tester|Many accounts; staff approve payouts
014|AML case lost in a crash|rel EV3-017|L|L|executed|Crash in a millisecond window; cash account
015|Grace period from request date|dup EV3-006|M|M|executed|As EV3-006
016|Redemption fee not stored|dup EV3-019|M|M|executed|As EV3-019
017|Excluded player can double|dup EV3-022|M|M|executed|As EV3-022
018|Excluded players cannot redeem|dup EV3-007|H|H|executed|As EV3-007
019|Winning open rounds forfeited|dup EV3-023|M|M|executed|As EV3-023
020|Win cap undisclosed|dup EV3-035|M|M|executed|As EV3-035
021|Wrong ledger key accepted at start|-|M|M|executed|Mistyped key or trailing whitespace
022|INSERT OR REPLACE bypass; unsigned fields|dup EV3-038|M|M|executed|Database write access
023|Rollback with old signed heads undetected|rel EV3-003, 004, TS3-044|M|M|executed|Write access and an older copy
024|Staff tool can fork the audit chain|dup EV3-033|M|M|executed, race forced|As EV3-033
025|Free-entry approvals uncapped|dup EV3-026|M|M|executed|As EV3-026
026|Money figures empty or mixed|dup EV3-030|M|M|executed|Sweepstakes mode
027|Back-office pages freeze play|dup EV3-037|M|M|executed|As EV3-037
028|Event ids reused after a restore|dup EV3-029|M|M|executed|As EV3-029
029|No screen for stuck payments|dup EV3-030 (part)|M|M|read; browser by Tester|A stuck payment
030|Double-click credits twice|rel EV3-052|M|M|executed in a browser|Finance user double-clicks
031|RG markers mix coins; limit hits unseen|rel EV3-015|M|M|executed|Sweepstakes mode
032|False tamper alarm after an upgrade|-|L|L|executed|Database older than the balance cache
033|Double offered, then refused|dup EV3-043|L|L|executed|As EV3-043
034|Play idempotency incomplete|dup EV3-044; rel EV3-018|L|L|executed, read|Retry
035|GC balance labelled SC|-|L|L|read; browser by Tester|Coin switched with a round open
036|VIP grants outside the ceiling|dup EV3-027|M|M|executed|Two admins
037|Suspended players receive credits|dup EV3-050|L|L|executed (credit); read (free entry)|Suspension after the request
038|Operational security gaps (part a: MEDIUM)|rel EV3-025, 027|L|L|executed in part, read|Varies by part
039|Open round blocks seed rotation|rel EV3-005|M|M|executed, modelled|Any open table round
040|Recorded return differs from actual|rel EV3-012, 045|L|L|calculated|None
041|No constraints or tamper evidence on other tables|rel EV3-035|L|L|read; executed by Tester|Database write access
042|Wrong messages and launcher details|dup EV3-046; rel EV3-047|L|L|read; part in a browser|None
043|Jackpot gives players an edge above a pool of about 10,318|rel EV3-049|I|I|calculated|Pool above the threshold
044|Deleted newest rows forgotten after a write|rel EV3-003, 004, 039|M|M|executed|Write access; row still newest on every account it touched
045|Staff action and audit row saved separately|rel EV3-017|L|L|executed|Crash or audit write error
046|Cash model live for old accounts in sweepstakes-only prod|rel EV3-034|L|M|executed|Leftover cash accounts AND location checking off
047|Stale approval overwrites a newer setting|rel EV3-050|L|L|executed|Two overlapping requests"""
rows=[("EV3-"+l.split("|")[0],*l.split("|")[1:]) for l in EV.splitlines()]+[("TS3-"+l.split("|")[0],*l.split("|")[1:]) for l in TS.splitlines()]
ids=[r[0] for r in rows]; need=[f"EV3-{i:03d}" for i in range(1,60)]+[f"TS3-{i:03d}" for i in range(1,48)]
assert ids==need and all(len(r)==7 for r in rows),[r for r in rows if len(r)!=7]
out=["| Id | Title | Duplicate / related | My final | Tester current | Status | Agreement | Evidence | Preconditions |","|---|---|---|---|---|---|---|---|---|"]
for i,t,rel,m,te,ev,pre in rows:
    st="CONFIRMED" if te!="-" else "NEW, UNCHECKED BY TESTER"
    if i=="EV3-016": st="CONFIRMED, launch condition"
    ag="Agreed" if m==te else "Awaiting Tester's check" if te=="-" else "**UNRESOLVED - TECH LEAD DECISION REQUIRED**"
    out.append(f"| {i} | {t} | {rel} | {S[m]} | {S.get(te,'none')} | {st} | {ag} | {ev} | {pre} |")
dup=[r for r in rows if r[0][0]=="T" and r[2].startswith("dup")]; dist=[r for r in rows if r not in dup]
c=lambda R,k=3:{S[x]:sum(r[k]==x for r in R) for x in S}
info=dict(rows=len(rows),ev=c([r for r in rows if r[0][0]=="E"]),ts=c([r for r in rows if r[0][0]=="T"]),dist=(len(dist),c(dist)),dups=len(dup),tester_ts=c([r for r in rows if r[0][0]=="T"],4))
if __name__=="__main__": print(info)
