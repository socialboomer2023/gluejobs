import re, collections
from findings_data import F
out=["# FINAL MASTER FINDINGS - Round 2 (Tech Lead)\n"]
def band(s):
    s=s.upper()
    for k in ("CRITICAL","HIGH","MEDIUM","LOW","INFORMATIONAL"):
        if s.startswith(k): return k
cnt=collections.Counter(band(f["sev"]) for f in F)
gates=[f for f in F if "GATE" in f["sev"]]
out.append("""Authority: Tech Lead (second-round audit of the remediated WINDFALL platform). Final ids FM2-001..FM2-037. Scope: `audit_workspace_v2/src_fixed/casino-demo` (identical to the working repo `casino-demo`, verified with diff). Remediation is **documented only**; no application code was changed. Paths are relative to the casino-demo root.

**Method.** I re-read the money, ledger, RNG, compliance, API, staff and monitor code, re-ran the existing suite (266 passed excluding the slot exact-RTP file, which passed separately: 48 passed; Spark/Java tests included), and reproduced the key defects myself (scripts in `techlead/sandbox/tl_*.py`). Verification labels: EXECUTED (Tech Lead), EXECUTED (agents), CODE-READING.

**Severity scale.** CRITICAL / HIGH / MEDIUM / LOW / INFORMATIONAL. The agents used an interim 'LOW-MEDIUM'; I resolved every such item to LOW or MEDIUM with a stated rule: MEDIUM if the trigger is likely or deterministic AND it bypasses or removes a financial/legal/detective control on the production (sweepstakes) path; otherwise LOW. **READINESS GATES** (absent or mock-by-design integrations) are reported with their gate severity but are not counted as code defects.

**Priority** (1-10) follows the brief: 1 critical security exposure, 2 financial loss/monetary manipulation, 3 ledger/accounting integrity, 4 legal/regulatory, 5 game integrity, 6 user account/data protection, 7 operational reliability, 8 performance/scalability, 9 architecture, 10 cosmetic.

**Round-1 relation key.** (a) incomplete fix of a round-1 item, (b) regression/hazard introduced by a remediation, (c) new / never-seen issue.

""")
out.append(f"**Counts (defects, gates excluded from severity totals):** CRITICAL {cnt['CRITICAL']}, HIGH {cnt['HIGH']-len([g for g in gates if band(g['sev'])=='HIGH'])}, MEDIUM {cnt['MEDIUM']}, LOW {cnt['LOW']}, INFORMATIONAL {cnt['INFORMATIONAL']}; READINESS GATES {len(gates)} (FM2-003, FM2-004). Total {len(F)} final findings covering all 49 source ids (EV2-001..030 incl. reserved EV2-020; TS2-001..019) plus 10 Tech Lead ids TL2-001..TL2-010 (merged into the findings they extend; mapping in TECH_LEAD_FINAL_REVIEW.md).\n")
out.append("\n## Index\n\n| Final id | Severity | Prio | Title | Source ids | Round-1 relation |\n|---|---|---|---|---|---|")
for f in F:
    out.append(f"| {f['id']} | {f['sev']} | {f['prio']} | {f['title']} | {f['src']} | {f['rel'].split(' ')[0]} |")
out.append("")
for f in F:
    out.append(f"\n## {f['id']} - {f['title']}\n")
    out.append(f"- **Final severity:** {f['sev']}\n- **Priority category:** {f['prio']}\n- **Module:** {f['module']}\n- **Code references:** {f['refs']}\n- **Source ids (merged):** {f['src']}\n- **Round-1 relation:** {f['rel']}\n- **Description:** {f['desc']}\n- **Evidence:** {f['evid']}\n- **Evaluator position:** {f['ev_pos']}\n- **Tester position:** {f['ts_pos']}\n- **Tech Lead decision:** {f['tl']}\n- **Impact (business / financial / security / legal):** {f['impact']}\n- **Remediation (documented only):** {f['rem']}\n- **Testing required:** {f['test']}\n- **Verification status:** {f['status']}")
out.append("\n---\n## Source-id coverage check\n")
ids=[f"EV2-{i:03d}" for i in range(1,31)]+[f"TS2-{i:03d}" for i in range(1,20)]
allsrc=" ".join(f["src"] for f in F)
missing=[i for i in ids if i not in allsrc]
out.append("Missing from mapping: "+(", ".join(missing) if missing else "none")+".\n")
out.append("EV2-020 = reserved id merged into EV2-013 (FM2-024). EV2-028 = REJECTED (FM2-037). TS2-018 = folded into TS2-017 (FM2-001). Duplicate pairs merged: EV2-001=TS2-003, EV2-005=TS2-008, EV2-006=TS2-006, EV2-007=TS2-007, EV2-008=TS2-005, EV2-011=TS2-013, EV2-014=TS2-010, EV2-021=TS2-016.\n")
open("../FINAL_MASTER_FINDINGS.md","w").write("\n".join(out))
print(cnt, "gates",len(gates),"missing",missing)
