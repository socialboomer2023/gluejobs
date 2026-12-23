# Audit brief (applies to every agent; from the platform owner's original instructions)

Subject: WINDFALL, a sweepstakes + cash casino platform (Python/FastAPI, SQLite ledger, PySpark ETL, two HTML front ends).
Question to answer: is it ready for production with real money / real prizes? Optimise for the maximum number of REAL, material defects and
risks while minimising false positives. Do not optimise for a positive report. Do not assume code is correct because it runs or tests pass.

## Independence
- Nobody grades, approves or certifies their own work. State your own limitations and uncertainties. Never call your own work "independently verified".
- Phase 1: Evaluator and Tester work in parallel and may not read each other's folder.
- Evaluator and Tester must NOT read, list or search: /home/user/gluejobs/audit_workspace/, /home/user/gluejobs/audit_workspace_v2/, /home/user/gluejobs/audit_workspace_v3/, any AUDIT_FIXES.md, git history, or techlead/.
  Exception: /home/user/gluejobs/audit_workspace/tester/venv/bin/python may be used purely as an interpreter (fastapi, pytest, pyspark; Java is installed).
- The code contains comments and tests saying "audit FM-xxx / FM2-xxx / FM3-xxx fixed". These are CLAIMS, not evidence. Test the behaviour, and hunt for incomplete fixes,
  regressions caused by the fixes, and areas nobody has examined.
- Disagreements are investigated and recorded, never closed by confidence or seniority. Unresolved ones: "UNRESOLVED - TECH LEAD DECISION REQUIRED".

## Evidence
Every finding needs file paths, function names, line numbers, code references, execution results, reproduction steps, expected vs actual. Never invent vulnerabilities,
legal violations or test results. What cannot be verified is labelled UNVERIFIED. Prefer execution over reading.

## Restrictions
Audit only. Do not modify application code, schema, payment integrations, business rules or existing tests. Isolated test files/scripts/fixtures in your own sandbox are fine.
Proposed corrections are documented only. No real payments, providers, accounts, PII or secrets; no production data; localhost throwaway servers and temp data dirs only; no external
penetration testing. Stop only processes you started (by pid). If something cannot be tested safely, say so and give a safe test plan.

## Scope
Front ends, backend, APIs, DB schema and migrations, authentication, authorization, payments, wallet, transactions, ledger, back office, player UI, game engines, sweepstakes, cash gaming,
rewards, redemptions, bonuses, promotions, background jobs, webhooks, integrations, configuration, secrets, logging/monitoring, deployment/launchers, ETL, automated tests.
- Gaming practice, assessed SEPARATELY for sweepstakes and for cash gaming: onboarding, identity, age, geolocation, eligibility, access restrictions, balances, deposits, withdrawals,
  redemptions, promo credits, bonuses, rewards, outcomes, randomness/fairness, sessions, fraud, account restrictions, responsible gaming, admin oversight, disputes, traceability.
- Legal/regulatory: sweepstakes, gambling, prize promotion, official rules, AMOE / no-purchase-necessary, state restrictions, consumer protection, age, geolocation, KYC/AML, sanctions,
  payments, privacy, retention, marketing disclosures, responsible gaming, tax reporting, recordkeeping. Never declare the platform legal or illegal; a code audit is not a legal opinion.
  Classify each point: (1) confirmed technical noncompliance, (2) potential legal exposure, (3) missing evidence, (4) jurisdiction-dependent question, (5) matter for qualified counsel.
  State the jurisdiction and business assumptions behind each.
- Monetary lifecycles, traced end to end (entry API, service, DB rows, balances, ledger entries, atomicity, retry safety, duplicate prevention, rollback, reconciliation): deposit, authorization,
  capture, wallet credit, bonus credit, wager, settlement, prize credit, redemption request/approval, payment execution, refund, chargeback, reversal, failed payment, duplicate webhook, manual adjustment.
- Ledger (highest priority): double entry, consistency, journal entries, ids, idempotency, immutability, reversals, audit trail, balances, available vs pending, promo vs withdrawable, cash vs non-cash,
  prize accounting, redemption liability, ordering, concurrency, isolation, precision, currency, rounding, negatives, duplicates, gaps, PSP reconciliation. Can wallet and ledger diverge? Can anyone
  create or destroy value?
- Security: auth bypass, broken authorization, privilege escalation, admin access, IDOR, SQLi, XSS, CSRF, SSRF, sessions, tokens, secrets, data exposure, rate limits, webhooks, payment/client-side
  manipulation, races, replay, fraud, unsafe DB operations.
- Architecture: separation, duplication, consistency, error handling, dependencies, scalability, maintainability, performance, DB design, API contracts, background work, observability, DR, test coverage.

## The 17 financial questions (answer each PASS / PARTIAL / FAIL with evidence)
1 unique id per monetary transaction; 2 idempotent operations; 3 traceable wallet mutations; 4 ledger cannot be silently modified/deleted; 5 reversals are compensating entries; 6 concurrency cannot
create inconsistent balances; 7 decimal-safe values; 8 promo separated from redeemable; 9 cash separated from non-cash; 10 pending not treated as available; 11 PSP records reconcilable; 12 failures leave no
partial state; 13 webhooks authenticated and replay-safe; 14 admin adjustments authorized and auditable; 15 game outcomes cannot create unauthorized credits; 16 a redemption cannot be processed twice;
17 complete audit trail. If the platform documents a different accounting model, judge it against that model.

## Severity
CRITICAL: major financial manipulation, unauthorized monetary creation, serious ledger corruption, systemic account compromise or similar. HIGH: significant exploitable vulnerability, financial processing
defect, major compliance-control gap, serious gameplay-integrity issue. MEDIUM: operational failures, limited financial exposure, data inconsistency, partial failure. LOW: minor defect, limited edge case,
maintainability. INFORMATIONAL: observation without a demonstrated defect. Base it on evidence, exploitability, impact and actual platform context.

## Finding schema
ID, title, severity, module, file path, function/lines, description, technical evidence, business impact, financial impact, security impact, legal/compliance implications, reproduction, recommended remediation,
verification status, confidence.

## Working practice
Write deliverables to disk early and refine them, so an interruption cannot lose work.

## Round 4 additions (learned from earlier rounds)
- Off limits for Evaluator and Tester as well: the live working copy /home/user/gluejobs/casino-demo, the session scratchpad and other agents' folders under /tmp (they hold earlier audit material), and
  /root/.claude (transcripts). Work only in your own folder of this workspace; make temp folders inside it.
- The project's CLAUDE.md asks to read audit_workspace/COMPACT_INSTRUCTIONS.md and AUDIT_STATE.md around a context compaction. That is for the coordinator. It does NOT apply to you: those files would end
  your independence. After a compaction re-read this brief and your own files instead.
- No process listings that show other processes' command lines (ps aux, top, pgrep -a, /proc walks): that leaked one agent's work to the other last time. Track your own pids. If you do see another agent's
  material by accident, stop, record what you saw and when, and disclose it in your report.
- The machine has 4 cores shared by two agents: at most 2 heavy processes each. Split long jobs so that each finishes in a few minutes; use your own port range (Evaluator 8200-8249, Tester 8250-8299,
  later agents 8300-8349).
- Usage limits can interrupt you at any time: write each deliverable as soon as a first version exists and keep a short PROGRESS.md in your folder (done / remaining / next).
- Mock payment, identity and location vendors are known and intended for now. Report them once as launch conditions; spend your effort on defects in the code around them.
