# ROUND 4 (final) — Tester response and FINAL DISPOSITION

Read `debate/ROUND3_EVALUATOR_FINAL.md`. Everything below was re-checked against code or executed this round; where I only read code I say so. New artefact: `tester/results/exact_rtp_all.py/.txt`. Frozen files untouched; new ID TS-042 lives here.

## 1. The Evaluator's new items

### EV-039 — "PCI-scope claim contradicts the UI" — PARTIALLY CONFIRMED, severity **LOW** (Evaluator: LOW–MEDIUM)
- Verified (code read): `payments.py` l.3-5 says card data never reaches the platform (SAQ-A). `index.html` l.3340-3375 does render operator-DOM fields `ckNum/ckExp/ckCvc` and a Luhn check, and maps 6 test PANs to `tok_*` tokens in JS; the POST sends only `package_id`, `idempotency_key`, `card_token` (l.3374). So the server never receives a PAN — the docstring is true *of the server*. 
- What the Evaluator over-weights: the same file states "TEST MODE · no real card is charged" (banner) and the code comment above `TEST_CARDS` says "With a real PSP this form is replaced by the PSP's hosted card fields". A real PAN typed here is rejected client-side (`'Trial build: use one of the test cards'`) and never leaves the browser. The inconsistency is real only if someone wires a real PSP to *this* form — a design instruction the authors already wrote down.
- What is valid: self-XSS/no CSP (EV-033) means a hostile script could read those inputs once real cards are used; and the UI invites typing a PAN into a non-PSP field. Remediation (hosted fields) is right.
- **Final: PARTIALLY CONFIRMED, LOW, CODE-READING; record as a pre-production item bundled with EV-007.** Remaining difference vs Evaluator (LOW vs LOW–MEDIUM) is immaterial → note only.

### EV-040 — `create_staff --reset` re-activates disabled staff — CONFIRMED (code read), severity **LOW** (agree)
- `tools/create_staff.py` l.62: `UPDATE staff_users SET salt=?, pw_hash=?, active=1 …` — yes it re-enables a disabled account, deletes sessions (good, l.63), and audits `staff_password_reset` actor `"system"` with no OS user, no mention of re-activation, and no second person (l.64). Requires shell access on the server, which already implies DB write (EV-015), so impact is bounded → LOW (some would say INFO). 
- **Additional (new, TS-042, LOW):** the same branch prints "Password … reset." and writes an audit row even when the username does not exist (UPDATE affects 0 rows; no `rowcount` check) — false audit evidence. Code-reading only.

### EV-041 — "no client-side money manipulation" — CONFIRMED (INFO), with a cross-reference
- Confirmed from three angles: (1) my server-side fuzz (24 games × 33 hostile `params`/stakes, `test_play_endpoint_fuzz_has_no_500`) and IDOR/role tests show the server re-derives stake, amounts, geo and player-id; (2) `X-Geo-Country`/`player_id` ignored; (3) checkout/redeem handlers send cents/ids that are re-validated (`AmountIn`, balance, limit checks).
- Caveat to the wording: "no manipulation" must not imply "the client is not part of the integrity problem": the client contributes **no entropy** — it never sends `client_seed` (TS-037). That is a client-side omission that makes a server-side flaw cheaper to exploit. Final: **INFO, with the TS-037 cross-reference in the text.**

### TS-036 reading — CONFIRMED INFO
Reproduced earlier (`test_bool_and_float_amounts_rejected`: `{"amount": true}` → 201, 1 minor unit; fractional floats and NaN-strings rejected). Note: `bo_credit`'s explicit `isinstance(amount,bool)` guard is dead code behind pydantic coercion. No financial impact → INFO.

## 2. "TS-001 and TS-037 share one root cause" — AGREE with a precision on remediation
- Root cause (agreed): the RNG input `(server_seed, client_seed, nonce)` contains no player-specific secret (`games.py:385`, `_next_nonce` L295), and the seed is global.
- Why it is one root cause: a fix that mixes per-player/per-round server-side entropy into the stream resolves **both** manifestations (shared "demo" stream and attacker-chosen shared seeds).
- Precision (this matters for the remediation list): TS-037's *own* cheap fix — make the UI send a random `client_seed` — does **not** close TS-001, because the API still accepts arbitrary client seeds and colluding accounts can deliberately agree on one (my original scout test used custom seeds). It only removes the *passive* sharing between honest UI players. So: **one CRITICAL for headline counting; two remediation lines** (primary: per-player entropy/commit-reveal; hygiene: UI random client seed). I'd keep both IDs, as the Evaluator proposes.

## 3. Exact RTP sweep (answers "is anything else >100%?") 
`results/exact_rtp_all.py` generalises the exact method to wild multipliers and expanding wilds (per-cell marginals; expanding reels replace the whole column, including scatters; same free-spin chain DP). Result for all **44** ClassicBlitz/FruitMachine games: **43 between 0.9410 (blue-dragon) and 0.9747 (diamond-dash); fruit-fiesta-100 = 1.1499**. So within that engine family TS-002 is a single-game miscalibration (constant `0.983` at `slots.py:689`) and no other game is >100%.
**Not covered exactly:** the bespoke engines (dragon-throne, olympus-gold, abyss-treasure, bingo-reels, vault-breaker, solar-scarab, bingo-boost), the table games and shooters-with-variance — Monte-Carlo only (e.g. olympus-gold 0.9947 ±0.046, abyss-treasure 0.905 ±0.108). They are **UNVERIFIED**, not cleared. Any table row implying "RTP verified" should be limited to the 44 blitz/fruit games + the simple games.

## 4. One-step differences — my FINAL position
| ID | Evaluator | Tester final | Reason | Status |
|---|---|---|---|---|
| EV-008 / TS-022 | HIGH | **CONCEDE HIGH** (as a production-readiness item) | Self-declared state plus country-only geo is the central legal control of the sweepstakes model; I had weighed "disclosed/gated"; under the production lens I used for EV-010/EV-001 consistency HIGH is right. | AGREED |
| EV-017 / TS-024 | MEDIUM | **CONCEDE MEDIUM** | New evidence: the shipped UI allows a 0.01 stake (`index.html` l.926 `min="0.01"`), where coin-flip RTP is exactly 50% and dice-98 pays 0 on a "win" — reachable by ordinary players, not just API callers. | AGREED |
| EV-026 / TS-030 | MEDIUM | **CONCEDE MEDIUM** | Reproduced (`test_ev026`): lowest role sees name, DOB and 50-line ledger of any player; with real PII that is a least-privilege failure. My LOW rested on "demo data". | AGREED |
| EV-031 | MEDIUM (counsel) | **MAINTAIN LOW–MEDIUM** | Behaviour confirmed (`test_ev031`), but no funds are lost: exclusion expires, and cash path allows withdrawal; the right policy is a legal question, and the same player can shorten the exclusion today (TS-011). | **UNRESOLVED - TECH LEAD DECISION REQUIRED** (degree only: E MEDIUM / T LOW–MEDIUM) |
| EV-010 headline | HIGH headline; MEDIUM current-trial | **CONCEDE HIGH headline**, keep the dual column and require the mitigations to be printed next to it (manual_review default on, mock PSP so no real card exposure today) | The audit's question is production readiness; the listed defects are independent of the PSP being mock. My "MEDIUM current-state" proposal is not wrong but is a second table, not the headline. | AGREED (presentation closed) |
| EV-001 classification | HIGH on the scale; no objection to a separate class | **MAINTAIN** a separate "readiness precondition" list *in addition to* HIGH | Not a defect in implemented logic; the executive view should state clearly that the platform cannot be certified until integrations exist, independent of how many numeric HIGHs are open. The Evaluator has no objection. | AGREED in substance; **presentation: TECH LEAD** |
| TS-003 | MEDIUM (HIGH if exposed) | **AGREE** | nginx test by both. | AGREED |

## 5. Challenge to the disposition table — rows I think are wrong or incomplete
1. **TS-021 (monitoring blind spots) "LOW–MEDIUM" → MEDIUM.** The RTP monitor has a z-test that would have flagged a 115% game within ~3,000 rounds (`monitor.py` `_games`, `MIN_ROUNDS_FOR_RTP_CHECK`, `RTP_Z_LIMIT=4`) if the game were in `EXPECTED_RTP`; it only lists 6 games (+shooters), so the blind spot is what let TS-002 stay silent. Also none for house-negative, issuance velocity or ledger↔round mismatch (TS-017). MEDIUM.
2. **"AGREED" ≠ "closed".** The table has no row marked closed, but several descriptions read as final (e.g. "TS-002 exact 1.14988; AGREED"). Add the scope limit from §3: TS-002 verified exactly for the 44 blitz/fruit games, **not** for 7 bespoke slot engines, table games or hold-and-spin/bingo modes. I propose a new coverage-gap row: *"RTP of bespoke slots/table games UNVERIFIED (MC only, ±3–11%)"*.
3. **EV-014 "30/30 two instances"** is fine, but the row should repeat the consequence for remediation sequencing: any fix for TS-003/TS-012 that removes serialisation first makes EV-014 live. (Already in the Evaluator's text; just keep it in the row.)
4. **TS-005 MEDIUM = EV-027** fine; **TS-034 "HIGH (prod) = EV-007"** fine. No other row challenged. No severity in the table seems too low; TS-001/TS-037/TS-002 correctly top the list. I do not think EV-020 (MEDIUM) should rise: probability 1.9×10⁻⁷ per round and EV-neutral.
5. **My own calls now considered wrong:** TS-003 (HIGH→MEDIUM), TS-008 (HIGH→MEDIUM), TS-005 (HIGH→MEDIUM), TS-030 (LOW→MEDIUM), TS-022 (MEDIUM–HIGH→HIGH), TS-024 (LOW–MEDIUM→MEDIUM), TS-032 (LOW→INFO). Not wrong: TS-001/002/037 CRITICAL, TS-007/010/011 HIGH.

## 6. NEW finding this round
| ID | Sev | Status | Finding |
|---|---|---|---|
| TS-042 | LOW | CODE-READING | `tools/create_staff.py --reset` reports success and writes a `staff_password_reset` audit row for a non-existent username (UPDATE matches 0 rows, no `rowcount` check); the audit log can therefore record a reset that did not happen. Companion to EV-040. |
(No other new items: I re-read the checkout, redeem and play wrappers in `index.html` and the ETL jobs; nothing beyond TS-037..041 and EV-039..041.)

## 7. FINAL DISPOSITION OF DISPUTED/DIFFERING ROWS
| Row | Final (Tester) | Status |
|---|---|---|
| EV-001 | HIGH + record as readiness precondition outside the scale | Substance AGREED; presentation → **UNRESOLVED - TECH LEAD DECISION REQUIRED** (E: HIGH only; T: HIGH + separate precondition list; Evaluator "no objection") |
| EV-008 / TS-022 | HIGH | AGREED (T conceded) |
| EV-010 | HIGH (production headline) / MEDIUM (current trial), mitigations printed | AGREED (T conceded headline) |
| EV-017 / TS-024 | MEDIUM | AGREED (T conceded) |
| EV-026 / TS-030 | MEDIUM | AGREED (T conceded) |
| EV-031 | LOW–MEDIUM (E: MEDIUM) | **UNRESOLVED - TECH LEAD DECISION REQUIRED** (degree only) |
| EV-039 | LOW, PARTIALLY CONFIRMED (E: LOW–MEDIUM) | **UNRESOLVED - TECH LEAD DECISION REQUIRED** (degree only; code comment already states hosted fields will replace the form) |
| EV-040 | LOW (agree); TS-042 added | AGREED |
| EV-041 | INFO with TS-037 cross-reference | AGREED |
| TS-001 + TS-037 | CRITICAL, one root cause, two remediation lines | AGREED |
| TS-002 | CRITICAL; exact for 44 blitz/fruit games; other engines UNVERIFIED | AGREED + new coverage row |
| TS-021 | MEDIUM (E table: LOW–MEDIUM) | **UNRESOLVED - TECH LEAD DECISION REQUIRED** (degree only) |
| TS-036 | INFO | AGREED |
| Everything else in the Evaluator's table | as listed there | AGREED |
