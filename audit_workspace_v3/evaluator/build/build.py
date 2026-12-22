import re
from collections import Counter
from findings import F
from sections import *
E="/home/user/gluejobs/audit_workspace_v3/evaluator/"
c=Counter(x["sev"] for x in F)
def rtp():
    big=open(E+"evidence/e06_rtp_2400k.log").read()
    claim={"dragon-throne":"~96%","olympus-gold":"~96%","abyss-treasure":"~94.5%","bingo-reels":"~95%","bingo-boost":"~96% (page)","vault-breaker":"~96%","solar-scarab":"~95%"}
    rows=["| Bespoke game | Stated | Simulated, 2.4M rounds (95% interval) |","|---|---|---|"]
    for l in big.splitlines():
        m=re.match(r"(\S+)\s+RTP\s+([\d.]+)% \+-([\d.]+)",l)
        if m and m[1] in claim: rows.append(f"| {m[1]} | {claim[m[1]]} | {m[2]}% ± {m[3]} |")
    return "\n".join(rows)
o=[HEAD.format(H=c["HIGH"],M=c["MEDIUM"],L=c["LOW"],I=c["INFORMATIONAL"]),ARCH.replace("{RTP}",rtp()),SWEEP,LIFE,SEC,LEGAL]
o.append("## 13. Critical defect register\n\nNo CRITICAL findings. These HIGH findings block any real-money or real-prize launch:\n\n| ID | Title | Evidence |\n|---|---|---|")
for x in F:
    if x["sev"]=="HIGH": o.append(f"| {x['id']} | {x['title']} | {x['ver']} |")
o.append("\n## 14. Findings\n\n| ID | Severity | Title |\n|---|---|---|"); o+= [f"| {x['id']} | {x['sev']} | {x['title']} |" for x in F]
for x in F:
    o.append(f"\n### {x['id']}: {x['title']}\n")
    for k,l in (("sev","Severity"),("module","Module"),("files","File path"),("loc","Function / lines"),("desc","Description"),("evid","Technical evidence"),("biz","Business impact"),("fin","Financial impact"),("sec","Security impact"),("legal","Legal / compliance"),("repro","Reproduction"),("fix","Recommended remediation"),("ver","Verification status"),("conf","Confidence")): o.append(f"- **{l}:** {x[k]}")
o.append("\n## 15. The 17 financial questions\n\n| # | Question | Answer | Evidence |\n|---|---|---|---|"); o+=[f"| {i} | {a} | **{b}** | {d} |" for i,(a,b,d) in enumerate(Q,1)]
k=Counter(q[1] for q in Q); o.append(f"\nTotal: {k['PASS']} PASS, {k['PARTIAL']} PARTIAL, {k['FAIL']} FAIL.\n"); o.append(STR)
open(E+"AUDIT_REPORT_EVALUATOR.md","w").write("\n".join(o))
ex=f"""# Evaluator executive summary: WINDFALL

**Verdict: not ready for real money or real prizes.** {len(F)} findings: 0 CRITICAL, {c['HIGH']} HIGH, {c['MEDIUM']} MEDIUM, {c['LOW']} LOW, {c['INFORMATIONAL']} INFORMATIONAL.
Financial questions: {k['PASS']} PASS, {k['PARTIAL']} PARTIAL, {k['FAIL']} FAIL.

## What works

The core wallet held up. Every transaction balances, bets and wins commit together, no test produced an overdraft, and two people cannot both decide the same payout. Staff roles were enforced on all 17 routes I called. All 368 existing tests pass, yet none of them catches the main problems below.

## What blocks launch

| Problem | What I saw | ID |
|---|---|---|
| The $99.99 package loses money | 400 simulated accounts made about $99 a day each on average, after the required play | EV3-001, 002 |
| Tampering can be hidden without the key | A 100.00 deposit became 99,990.00 and every check passed after a restart. A staff credit was erased from the audit log and the log still read "intact" | EV3-003, 004 |
| A backup restore makes games predictable | 12 of 12 roulette numbers repeated after a restore; betting them won 420 SC | EV3-005 |
| A slow payment provider can lead to double payment | The 15-minute wait did not apply; the player was refunded and paid | EV3-006 |
| Self-exclusion fails both ways | A new account with the same name and birth date plays at once; the excluded account cannot redeem its own prizes | EV3-007, 008 |
| Customers can see they are under investigation | The API returned "open_aml_case" and a staff note about law enforcement | EV3-009 |
| One account can stall the site | Shots went from about 4 ms to 2-3 seconds during repeated valid logins | EV3-010 |
| No refunds, chargebacks or provider notifications | Not built | EV3-011 |
| Slots can pay less than their paytable | At the 75% setting a win shown as 5.70 paid 4.45 | EV3-012 |
| Sweepstakes controls are not real yet | State is self-declared, the free-entry address is a placeholder, AML rules cannot trigger, identity and payments are mocks | EV3-013 to 016 |

## What I would do first

1. Reprice the packages and track play-through per grant.
2. Make missing ledger or audit metadata a hard failure, and rotate the game seed after every restore.
3. Fix the payout waiting period, and cover the "approved" state in the resolver.
4. Move password hashing out of the global lock and limit all logins.
5. Separate "may play" from "may redeem", match identities, and hide compliance reasons from players.
6. Integrate real payment, identity and location providers, build refunds and chargebacks, then audit again.

## How sure I am

Most findings were reproduced by running the code; those from reading alone are marked. The payment provider is a mock, so EV3-006 depends on how a real one behaves. EV3-003 and EV3-004 need write access to the database file, and EV3-005 needs a restore to happen, which is why none is rated CRITICAL. I did not drive a browser. Legal points are flagged for counsel and are not legal conclusions.

Full report: `AUDIT_REPORT_EVALUATOR.md`. Scripts: `experiments/`. Logs: `evidence/`.
"""
open(E+"EVALUATOR_EXECUTIVE_SUMMARY.md","w").write(ex); print(c,k,len("\n".join(o)))
