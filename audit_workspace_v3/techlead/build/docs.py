from build import *
L=link; fm=lambda k:G[k]
OR={"a":"(a) incomplete fix","b":"(b) caused by a fix","c":"(c) old, never seen before","d":"(d) known and left open"}
H=[z for z in items if z["sev"]=="HIGH"]
tot=f"{len(items)} findings: 0 CRITICAL, {cnt['HIGH']} HIGH, {cnt['MEDIUM']} MEDIUM, {cnt['LOW']} LOW, {cnt['INFORMATIONAL']} INFORMATIONAL"
dtot=f"{sum(dc.values())} defects ({dc['HIGH']} HIGH, {dc['MEDIUM']} MEDIUM, {dc['LOW']} LOW, {dc['INFORMATIONAL']} INFORMATIONAL) and {len(lc)} launch conditions (2 HIGH, 1 MEDIUM)"
CH=L(f"""**Severity today: HIGH, and an absolute launch blocker.** It is not CRITICAL now, because every payment is a mock.

**It becomes CRITICAL when all three are true:**
1. a real payment provider is connected, for both card purchases and payouts;
2. card-funded value can be paid out before the card payment is safe from dispute (TL3-001 open);
3. at least one of these is open: F08 (one person, many accounts), F15 or F51 (no working AML rule or case), F11 (disputes cannot be recorded or recovered).

If 1 and 2 are true but all of 3 is closed, it stays HIGH: the loss is then limited to one identified person at a time.

**Launch condition, wider than the severity rule:** no real provider while any of F01, F02, F06, F08, F11, F15, F51, F56 or TL3-001 is open.

**Why both agents' wordings were wrong**
- *Evaluator (any one of five open):* too wide. With only the price finding open, the certain loss is about 2% of turnover, which is HIGH.
- *Tester (F11 with F08 or F15):* closer, but recording a dispute weeks later does not bring back money paid out the same day. Without a waiting period the loss stands even with F11 fixed.
- *Fixing prices is not enough:* at 100 SC per package 97.3% of card spend was paid out the same day, and at 90 SC 87.6%.""")
# ---------- master
o=[f"# Final master findings, audit 3 (Tech Lead)\n\n{tot}.\nSplit: {dtot}.\n\nThe combined chain (section 1) is not counted. Paths are relative to `audit_workspace_v3/src/casino-demo/`; Tech Lead logs are in `techlead/logs/`. Evidence quoted from the agents names their own files (E = Evaluator, T = Tester). Fixes are described only; no application code was changed.\n",
"**How to read the entries.** Priority: 1 critical security, 2 financial loss, 3 ledger, 4 legal, 5 game integrity, 6 user data, 7 reliability, 8 performance, 9 maintainability, 10 cosmetic. The priority is a topic order, not a second severity. Legal impact lines are questions for qualified counsel. They assume a US sweepstakes operator serving US residents, with cash play only under a licence.\n",
"## 1. The combined chain (CHAIN-1, not counted)\n\nMany accounts of one person buy packages by card, play once at almost no cost, cash out the same day and then dispute the cards. My run over HTTP: 10 accounts of one identity spent $49,995.00 and were paid $51,086.70, with no AML case, hold or alert (`t2_chain.log`). The dispute step cannot be run; the loss of the full amount is calculated.\n\n"+CH+"\n","## 2. Index\n\n| Id | Severity | Type | Priority | Title | Source ids | Decision |\n|---|---|---|---|---|---|---|"]
for z in items: o.append(f"| {z['fm']} | {z['sev']} | {'Launch condition' if z['cl']=='LC' else 'Defect'} | {z['pr']} | {z['title']} | {', '.join(z['ids'])} | {z['dec']} |")
o.append("\n## 3. Findings\n")
for z in items:
    o.append(f"### {z['fm']} [{z['sev']}] {z['title']}\n")
    if z["cl"]=="LC": o.append("- **Type:** launch condition, not a code defect")
    o+= [f"- **Source ids:** {', '.join(z['ids'])}",f"- **Module:** {z['module']}",f"- **Code:** {z['refs']}",f"- **Description:** {L(z['desc'])}"]
    if z["corr"]: o.append(f"- **Correction to the agents' text:** {z['corr']}")
    o+= [f"- **Evidence:** {z['ev']}",f"- **Preconditions:** {z['pre']}",f"- **Evaluator:** {z['E']}",f"- **Tester:** {z['T']}",f"- **Tech Lead decision:** {z['dec']}, {z['sev']}. {L(z['why'])}",
      f"- **Business impact:** {z['bus']}",f"- **Financial impact:** {L(z['fin'])}",f"- **Security impact:** {L(z['sec'])}",f"- **Legal impact (for counsel):** {z['leg']}",f"- **Remediation (documented only):** {z['fix']}",f"- **Testing required:** {z['test']}",f"- **Verification:** {z['ver']}",f"- **Origin:** {OR[z['org']]}; earlier ids: {z['old']}",f"- **Priority:** {z['pr']}\n"]
o.append("## 4. Mapping of all 106 agent ids\n\nTS3-007 also covers EV3-031 in part ("+fm("F31")+"). TS3-011 was rated MEDIUM by both agents and sits inside a HIGH group.\n\n| Agent id | Final id | Final severity | Decision |\n|---|---|---|---|")
mp={i:z for z in items for i in z["ids"]}
for i in want: o.append(f"| {i} | {mp[i]['fm']} | {mp[i]['sev']} | {mp[i]['dec']} |")
o.append(f"\nScript check (`techlead/build/build.py`): 106 of 106 ids mapped, each once, in 78 groups; 14 new Tech Lead findings; {len(items)} in total. Severities add up to {sum(cnt.values())}.")
(W/"FINAL_MASTER_FINDINGS.md").write_text("\n".join(o)+"\n")
# ---------- remediation
c1,c2=Counter(v[0] for v in FM.values()),Counter(v[0] for v in FM2.values()); ST=["FIXED","PARTIALLY FIXED","NOT FIXED","REGRESSED","NOT APPLICABLE"]
def titles(p,pre):
    t={}
    for l in Path(p).read_text().splitlines():
        m=re.match(rf"## {pre}-(\d+) - (.*)",l)
        if m: t[int(m[1])]=m[2]
    return t
R0=V.parent; t1=titles(R0/"audit_workspace/techlead/FINAL_MASTER_FINDINGS.md","FM"); t2=titles(R0/"audit_workspace_v2/techlead/FINAL_MASTER_FINDINGS.md","FM2"); assert len(t1)==58 and len(t2)==37
o=["# Remediation verification, audit 3 (Tech Lead)\n\nI checked every earlier finding against the current snapshot. `AUDIT_FIXES.md` was read as a list of claims, not as evidence. 'Read' means checked in the code but not run. Main logs: `t14_remed.log`, `t13_sample.log`, `t8_race.log`, `t3_ledger.log`.\n","## 1. Counts\n\n| Status | Round 1 (58) | Round 2 (37) | Total (95) |\n|---|---|---|---|"]
for s in ST: o.append(f"| {s} | {c1[s]} | {c2[s]} | {c1[s]+c2[s]} |")
o.append("\n- **NOT APPLICABLE** is used for three old entries that were praise, observations or withdrawn.\n- **NOT FIXED** covers items that need a decision, a vendor or counsel, and a few low items never worked on.\n- **REGRESSED** means the fix solved the first problem but created a new one in the same control.\n")
for nm,X,t in (("Round 1","FM",t1),("Round 2","FM2",t2)):
    o.append(f"## {'2' if X=='FM' else '3'}. {nm} findings\n\n| Id | Title | Status | Evidence now | Open as |\n|---|---|---|---|---|")
    for k,v in (FM if X=="FM" else FM2).items(): o.append(f"| {X}-{k:03d} | {t[k].replace('|','/')[:120]} | {v[0]} | {v[1]} | {L(v[2]) or '-'} |")
    o.append("")
o.append("## 4. Where the round 3 findings come from\n\n| Class | Count | Final ids |\n|---|---|---|")
for k,v in OR.items(): o.append(f"| {v} | {org[k]} | {', '.join(z['fm'] for z in items if z['org']==k)} |")
o.append(f"| **Total** | **{sum(org.values())}** | |\n\nThis is my judgement from the code and the earlier reports. Some findings fit two classes; I chose the main one.\n\n**What this says about the fixing process**\n- {org['a']} of today's {len(items)} findings are earlier fixes that solved the reported example but not the whole class. Ledger tampering is the clearest case: three audits, and four ways round the check are still open.\n- {org['b']} findings were created by fixes. Each fix needs a test for what it might break, not only for what it repairs.\n- {org['c']} findings were there all along, so more are likely to exist.")
(W/"REMEDIATION_VERIFICATION.md").write_text("\n".join(o)+"\n")
