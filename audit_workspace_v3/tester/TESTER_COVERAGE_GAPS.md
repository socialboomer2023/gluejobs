# Tester: coverage gaps and limits

| Not tested, or only partly | Why | Safe test plan |
|---|---|---|
| Real PSP, KYC, sanctions, geolocation, e-mail/webhook alert delivery | Only mocks exist; no external calls allowed | Vendor sandboxes: duplicate, late, out-of-order and lost responses; cancel-after-capture; signed webhook replay |
| Refund, chargeback, inbound webhooks | No code exists (TS3-005) | Test when built |
| Windows launchers (.bat) and the Windows writer lock | Linux only; read, not run | Clean Windows VM: first run, busy port, path with spaces and '&', missing Python, reset while running |
| run-pipeline button through the API | Runs Spark inside the server; the jobs were run directly instead, on small sweepstakes data | Throwaway server, measure how long play stops |
| ETL correctness beyond three findings; Glue/Iceberg mode | Time; no AWS | Rebuild every gold table independently from the ledger over a large mixed data set |
| Tight returns for free-spin, hold & spin, bingo and blackjack games | Shared CPU: 300,000 rounds. Abyssal Treasure (92.1 +-3.6) and Bingo Booster (93.3 +-2.3) are inconclusive against the ~95% design | 50-100 million rounds with a compiled port, or exact Markov calculation; independent lab |
| Optimal-strategy return for video poker and hi-lo | Strategy solver not written | Exact enumeration of all deals and holds |
| Statistical randomness batteries | The construction was checked, not the output distribution | Dieharder / TestU01 on the stream; lab certification |
| Load and long soak | 4 shared cores; TS3-027 timings show a trend only | Dedicated host, 1M+ rounds, 50+ players, staff pages open |
| Disk full, power loss, WAL corruption | Only SIGKILL was used | Small loop-mounted volume; VM power cut |
| Whether filling the disk really stops the site (TS3-009) | Growth rate measured, disk not filled | Run against a 1 GB volume |
| TLS, real proxy header stripping, multi-hop X-Forwarded-For, slow-body attacks | Not set up; only header logic was tested | nginx/Caddy test bed |
| Mobile, touch, Firefox/WebKit, accessibility | Chromium desktop only | Playwright device matrix |
| Every game in the browser with SC, at limits, and all branches | One GC round per game at 1.00 | Scripted decision paths, both coins, minimum and maximum stake |
| Back-office approval flow in the browser with two staff | Tested through services and API only | Two browser contexts, two-person mode on |
| Dependency vulnerabilities | No advisory lookup made | pip-audit on the lock file |
| Legal conclusions | Not a legal opinion | US sweepstakes and gaming counsel |

## Limits on independence and method
- The Evaluator's script text was exposed to me once through a process listing, after my findings were written (details at the top of the findings file). I left out anything I recognised there and had not already recorded; the Tech Lead should credit such points to the Evaluator only.
- I both wrote and ran my tests; nobody has reviewed them.
- Tamper and restore findings assume access to the database file or a restore event. Process-race findings (TS3-024) bypass the production single-writer lock, which the staff tool also does not take.
- The capped-jackpot test forces the win and sets the pool by hand; the reset logic itself is unmodified.
