# Tester: coverage gaps (audit round 4)

| Not tested | Why | Safe test plan |
|---|---|---|
| Real payment, identity and location vendors | only simulated ones exist | vendor sandboxes with test cards; repeat t1, t5 and t10 against them, including late, repeated and out-of-order messages |
| Real settlement files and a real break in them | simulated provider writes them from the same database | feed files with missing, extra and different amounts into a test lake |
| Pipeline after a restore and after late events | only the event files were compared (TS4-013, TS4-014) | run the pipeline on both states and compare report totals with the ledger |
| Jackpot win economics in the ledger with a real Grand win | no Grand win was forced; only contributions were compared with the pool | fixed seed that wins the Grand, at full and part stake and above the win limit |
| Exact return of the feature slots (hold and spin, free spins, bingo) | too many states; simulated only | exact calculation per feature, or 100M+ rounds per game; independent game laboratory |
| Double and split after exclusion in multi-hand and pairs blackjack | only the single-hand game was run | same test for each game |
| Long load, many players, memory growth | two agents shared 4 cores | tools/stress_test.py on a separate machine for some hours |
| Windows launchers (.bat) | no Windows here; read only | clean Windows machine, with and without Python, port in use, interrupted install |
| Databases really made by earlier versions | none available without off-limits material; the older shape was built by removing columns | keep one sample database per release and start each new version on it |
| Interrupted restore, full disk during a backup | not reached | small test volume; kill the tool at each step |
| Multi-day flows on the real clock (streaks, monthly bonus, year change for the tax report) | only partly, with the simulated clock | run a simulated year and check every reward once |
| Shooting games through the page at high fire rate; touch and mobile layout; accessibility | one shot per game was fired | browser script holding the trigger for minutes; device tests |
| Screens of the back office in depth (each button and dialog) | all tabs opened, not every action clicked | scripted walk through each action with each role |
| Security of the host, TLS, proxy and network; penetration test | outside the allowed scope | independent penetration test before launch |
| Legal conclusions | not a technical question | counsel per state or licence |

## Limits of this work

- GUIDE.md, simulator/simulate.py, most existing tests and the older browser tools were only searched or partly read.
- Items listed as UNVERIFIED in the findings file come from reading only.
- One person's view: no finding has been checked by anybody else yet.
