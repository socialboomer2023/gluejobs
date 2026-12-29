# Validation of the random number generator

Date: 2026-12-29. Subject: `services/rng`.

| Commit | What it stands for here |
|---|---|
| `9b77173` | battery and generator used for the tables in section 3.3 (sets `sp800-22-a` and `sp800-22-b`, 1000-seed repetition) |
| `ece5bdf` | generator and tests used for sections 2 and 4 |
| `e0c2194` | test code of the two-stage rule (slow test, proportion rule, battery split into steps), used for the two runs at the end of section 3.3, which are recorded in the same commit. The generator was the one of `ece5bdf` |

No commit after `ece5bdf` up to the date of this report changed an output of the generator (DRBG, sampler, engine).

**This is engineering evidence produced by the developers. It is not a certification, and no test laboratory was involved.** What was not validated is listed in [section 5](#5-what-was-not-validated).

## 1. Result

| Layer | Check | Result |
|---|---|---|
| A | NIST CAVP HMAC_DRBG vectors (SHA-256) as distributed by the `hmac-drbg` npm package (MIT) | 30 of 30 |
| B | SP 800-22 battery against NIST's examples | 14 of 16 small examples, and all 9 results known to us for the first 10^6 digits of e; the 2 others contradict the document's own formula (section 3.1) |
| B | Battery on the generator, 100 seeds, set `sp800-22-a` (the default) | **29 of 30 pass proportions within the limit; one below it: 96 of 100 (needed: 97)**; all 30 uniformity checks passed |
| B | Repetition with 100 new seeds, set `sp800-22-b` | 30 of 30 proportions, 30 of 30 uniformity checks |
| B | Repetition of the one failed check with 1000 new seeds | 995 of 1000 passed (needed: 981) |
| C | `ent`, 100 MB, seeds `validation-1` / `os` | 7.999998 bits per byte for both; chi-square p = 0.80 / 0.21 |
| C | `rngtest` (FIPS 140-2), 2000 blocks | 2 / 4 blocks failed; in 39,999 blocks 24 / 31, about 31 are expected |
| C | `dieharder`, 28 test runs, 61 p-values per seed | PASSED 61 / 59, WEAK 0 / 2, FAILED 0 / 0; both WEAK tests PASSED on a new sample |
| C | 10 million roulette draws, `int(0, 36)` | chi-square p = 0.18 / 0.13 |

Nothing here points to a defect of the generator. That is a statement about gross defects: the samples of layer B are too small to show small ones (section 3.4). The one result outside its limit is discussed in section 3.3; it was the reason `npm run test:slow` was red with the single-stage rule; the two-stage rule of section 3.3 resolves it.

## 2. Layer A: known-answer vectors

`services/rng/src/drbg.nist.test.ts` checks the 30 vectors that the npm package `hmac-drbg@1.0.1` distributes as NIST CAVP data (provenance and licence: `services/rng/test-vectors/README.md`). They could not be compared with a download from NIST, whose sites are not reachable from the build environment. Flipping one bit of a nonce makes the check fail, as it should.

The vectors do not cover reseeding and personalization. For those, `drbg.test.ts` pins values from an independent Python implementation (`hmac_drbg_reference.py`), which itself reproduces the 30 vectors.

## 3. Layer B: NIST SP 800-22

`services/rng/src/nist80022.ts` implements 8 of the 15 tests, with 10 p-values: frequency, block frequency, runs, longest run of ones, cumulative sums (2), serial (2), approximate entropy and spectral. **Not implemented:** matrix rank, both template matching tests, Maurer's universal test, linear complexity, both random excursions tests. dieharder (section 4) covers matrix ranks.

### 3.1 Is the battery itself right?

Every expected value in `nist80022.test.ts` was computed by an independent NumPy/SciPy implementation (`gen_sp800_22_reference.py`); the TypeScript results agree to at least 7 decimals. The special functions agree with 50-digit reference values to a relative error below 1e-8.

The table compares both with the values printed in SP 800-22 Rev. 1a. **The document could not be opened from the build environment. The "NIST" column is from memory** (part of it from the task description) and should be checked against the PDF once. Agreement to within 0.000001 in 23 places is hardly possible by accident, though.

| Example | NIST | Computed |
|---|---|---|
| frequency, 1011010101 | 0.527089 | 0.527089 |
| block frequency, 0110011010, M=3 | 0.801252 | 0.801252 |
| runs, 1001101011 | 0.147232 | 0.147232 |
| longest run, 128 bits | 0.180609 | 0.180609 |
| serial, 0011011101, m=3 | 0.808792, 0.670320 | 0.808792, 0.670320 |
| approximate entropy, 0100110101, m=3 | 0.261961 | 0.261961 |
| cumulative sums, 1011010111 | 0.411659 | 0.411659 |
| **spectral, 1001010011** | **0.029523** | **0.468160** |
| pi, 100 bits: frequency, block frequency (M=10), runs | 0.109599, 0.706438, 0.500798 | the same |
| pi, 100 bits: approximate entropy (m=2), cumulative sums | 0.235301; 0.219194, 0.114866 | the same |
| **pi, 100 bits: spectral** | **0.168669** | **0.646355** |
| e, 10^6 bits: frequency, block frequency (M=128), runs | 0.953749, 0.211072, 0.561917 | the same |
| e, 10^6 bits: longest run, cumulative sums | 0.718945; 0.669887, 0.724266 | 0.718945; 0.669886, 0.724265 |
| e, 10^6 bits: spectral, approximate entropy (m=10), serial (m=16) | 0.847187, 0.700073, 0.766182 | the same |

The Python implementation also reproduces the 9 corresponding values for the first 10^6 digits of pi.

**The two spectral examples.** The document's formula counts the peaks below sqrt(n ln 20) among the first n/2. For 1001010011 that threshold is 5.473 and the largest peak is 4.472, so all 5 are below it, which gives 0.468160. The printed 0.029523 needs a count of 4. For the 100 digits of pi, 48 of 50 peaks are below; the printed value needs 46. The code follows the formula. For 10^6 digits of e and of pi it gives NIST's results.

The code uses the variance n x 0.95 x 0.05 / 4 of SP 800-22 Rev. 1a. Later literature suggests refinements of this variance. That statement is from memory and **was not verified** against the papers; it matters for anyone comparing this test with a newer implementation.

**A known inaccuracy of the document.** Its class probabilities for the longest-run test with blocks of 10,000 bits differ from the exact ones by up to 0.0016. The battery uses the document's values, because NIST's results are based on them. The effect at 10^6 bits, by simulation: a perfect generator fails 1.06% of the time instead of 1%.

### 3.2 Negative controls

All-zero, alternating and 75%-ones sequences fail every test that can detect them; 51% ones fail the frequency test.

### 3.3 The generator, 100 seeds per stream

Streams (`nist80022-streams.ts`): `bytes`, the raw output; `int`, one byte per draw of `int(0, 255)`; `shuffle`, 26 bits per `shuffle(52)` from the order and parity of neighbouring cards. 1,000,000 bits per seed for the first two, 262,144 for `shuffle` (a million would take 17 s per seed).

The runs of this section used the battery and generator as committed in `9b77173`; the first one started before the last edits to other files, which do not change any output. The rules were written down before the first run: at least 0.99 - 3 sqrt(0.99 x 0.01 / 100) = 0.9602 of the sequences pass (in practice 97 of 100), and the p-values are uniform over 10 bins with p >= 0.0001.

**Seed set `sp800-22-a`** (the default), `npm run test:slow`:

| Test | bytes: passed / uniformity p | int | shuffle |
|---|---|---|---|
| frequency | 97 / 0.455937 | 99 / 0.816537 | 99 / 0.401199 |
| block frequency (M=128) | 100 / 0.419021 | 100 / 0.334538 | 98 / 0.096578 |
| runs | 97 / 0.851383 | 99 / 0.025193 | 100 / 0.350485 |
| longest run of ones | 100 / 0.137282 | **96 / 0.108791** | 99 / 0.851383 |
| cumulative sums (forward) | 98 / 0.366918 | 99 / 0.834308 | 99 / 0.759756 |
| cumulative sums (reverse) | 99 / 0.971699 | 99 / 0.554420 | 99 / 0.657933 |
| serial 1 | 98 / 0.554420 | 97 / 0.616305 | 99 / 0.816537 |
| serial 2 | 99 / 0.383827 | 98 / 0.275709 | 99 / 0.455937 |
| approximate entropy (m=10) | 99 / 0.213309 | 97 / 0.181557 | 98 / 0.779188 |
| spectral (DFT) | 99 / 0.637119 | 100 / 0.554420 | 99 / 0.494392 |

The longest-run test on the `int` stream passed for 96 of 100 seeds, **below the limit**. A perfect generator has 4 or more failures in 100 with probability 1.8%; among 30 such proportions, at least one is expected in about 4 runs out of 10. That estimate and the procedure for this case (new seeds, report both, change neither limit nor seeds) were also written down before the run.

**Repetition 1, seed set `sp800-22-b`**, `SEED_SET=sp800-22-b npm run test:slow`:

| Test | bytes: passed / uniformity p | int | shuffle |
|---|---|---|---|
| frequency | 100 / 0.474986 | 98 / 0.834308 | 99 / 0.514124 |
| block frequency (M=128) | 100 / 0.191687 | 100 / 0.191687 | 100 / 0.739918 |
| runs | 97 / 0.798139 | 98 / 0.275709 | 99 / 0.494392 |
| longest run of ones | 100 / 0.455937 | 99 / 0.759756 | 99 / 0.350485 |
| cumulative sums (forward) | 100 / 0.474986 | 98 / 0.023545 | 100 / 0.514124 |
| cumulative sums (reverse) | 97 / 0.474986 | 98 / 0.637119 | 98 / 0.946308 |
| serial 1 | 99 / 0.137282 | 100 / 0.334538 | 99 / 0.657933 |
| serial 2 | 97 / 0.213309 | 100 / 0.137282 | 98 / 0.595549 |
| approximate entropy (m=10) | 99 / 0.085587 | 100 / 0.474986 | 99 / 0.657933 |
| spectral (DFT) | 100 / 0.514124 | 99 / 0.040108 | 99 / 0.401199 |

**Repetition 2, the same test on 1000 new seeds**, `npx tsx services/rng/scripts/longest-run-followup.ts int`. Rule, fixed before the run: at least 981 pass and the p-values are uniform. A generator with a true pass rate of 0.96 would meet it with probability 0.00014.

| Stream | Passed of 1000 | Uniformity p |
|---|---|---|
| int | 995 | 0.410 |
| bytes (for comparison) | 985 | 0.156 |

Neither repetition shows the deviation again, so chance is the most plausible explanation. The default seeds were kept: replacing them because of the outcome would hide this result. With the single-stage rule in force at that time the slow test was therefore red; since commit `e0c2194` it is green, for the reason given next.

**Resolution: the two-stage proportion rule (added afterwards).** The red result came from the acceptance rule, not from the generator: applying the single interval p_hat +- 3 sigma (97 of 100) to 30 proportions at once makes a perfect generator fail at least one in about 43% of runs. NIST section 4.2.1 recommends investigating a failed proportion with a further independent sample, and `nist80022.slow.test.ts` now does exactly that, without changing the engine, p_hat, the 3 sigma rule, the uniformity check or the stage 1 seed labels (the earlier evidence above stays as it was):

- Stage 1: the 100-seed proportion per (stream, test, p-value), at least 97 of 100.
- Stage 2, only for a proportion below that limit: the same test on the same stream with 1000 fresh seeds (`stage2:<stream>:<test>:<i>`, same stream length), at least 0.99 - 3 sqrt(0.99 x 0.01 / 1000) = 0.98056, so 981 of 1000. The proportion is accepted iff stage 1 or stage 2 passes; each trigger is logged with its counts.
- Negative control (normal suite, `nist80022-proportion.test.ts`): a 55%-ones stream built from the engine, reduced to 20 sequences (limit 19) and 100 stage 2 sequences, fails both stages and so the proportion; a correct stream passes, also when stage 1 is forced to 18 of 20 and stage 2 rescues it.

Runs of `npm run test:slow` with the two-stage rule (the engine is deterministic, so a second run with the default seeds would repeat the first exactly; the second run therefore uses set `sp800-22-b`):

| Run | Seeds | Result | Stage 2 triggers | Wall time |
|---|---|---|---|---|
| 1 | `sp800-22-a` (default) | pass, 3 of 3 | 1: int / longest run of ones, stage 1 96 of 100 (needed 97), stage 2 991 of 1000 (needed 981), accepted | 2006 s (partly while an unrelated duplicate run was started and stopped on the same machine) |
| 2 | `sp800-22-b` (`SEED_SET`) | pass, 3 of 3 | none | 815 s |

So the 96 of 100 observation is resolved by the independent 1000-seed sample (991 of 1000 here, 995 of 1000 in repetition 2 above), and the slow suite is green for the correct generator.

### 3.4 What the battery can and cannot detect

**It detects gross defects. It is not sensitive to small deviations.** The two-stage rule accepts a proportion when *either* stage passes, so it can only be more lenient than its first stage, which has just 100 sequences. Exact binomial probabilities (SciPy) for a test whose true pass rate is q (a correct generator has q = 0.99):

| True pass rate q | Stage 1 passes (at least 97 of 100) | Stage 2 passes, if it is run (at least 981 of 1000) | Accepted overall | Rejected |
|---|---|---|---|---|
| 0.99 | 0.9816 | 0.9967 | 0.99994 | 0.00006 |
| 0.98 | 0.859 | 0.469 | 0.925 | 0.075 |
| 0.97 | 0.647 | 0.020 | 0.654 | 0.346 |
| 0.96 | 0.429 | 0.00014 | 0.430 | 0.570 |
| 0.95 | 0.258 | 0.0000003 | 0.258 | 0.742 |
| 0.90 | 0.0078 | below 10^-23 | 0.0078 | 0.992 |

So a generator that fails one test four times as often as it should (q = 0.96) still gets a green run in 43% of the cases. Reliable detection needs a pass rate of about 0.90 or less in one test, or a smaller deviation that shows in many of the 30 proportions together. (An earlier version of this report said that a generator with q = 0.96 "fails both stages". That was wrong: it looked at stage 2 alone.)

**False failures of a correct generator**, for a run with new seeds (the default seeds always give the same result):

| Source | Probability per run |
|---|---|
| 30 proportions, both stages missed: 1 - (1 - 0.01837 x 0.00329)^30 | 0.18% |
| the same, with the 1.06% failure rate of the longest-run test (section 3.1) in its 3 proportions / assumed in all 30 | 0.20% / 0.41% |
| 30 uniformity checks at 0.0001 each | 0.30%; 0.40% with the exact distribution of the statistic for 100 values in 10 bins |
| **Total** | **about 0.5%** (0.48% to 0.81% for the combinations above) |

The totals treat the 30 results as independent and the p-values as continuous. Neither is exactly true, so take them as an order of magnitude: roughly one red run in 200 without any defect.

**Compared with certification.** Test laboratories use much larger samples, more tests and a review of the source code. Smaller deviations than this battery can show are covered here only by other means: the known-answer vectors and exhaustive enumeration for the algorithm (sections 2 and 5) and the larger samples of section 4.

## 4. Layer C: independent test programs

```
services/rng/scripts/external-validation.sh validation-1    # reproducible
services/rng/scripts/external-validation.sh os              # seeded by the operating system, not reproducible
```

Each run writes 2 GB of generator output with `export-random.ts` and tests that: `ent` on the first 100 MB; `rngtest` on the first 5 MB and the first 100 MB; `dieharder` with all tests its author marks "Good", except number 17 (it reads 8 GB). The numbers of some tests in dieharder 3.31.1 are not those of the task description: squeeze is 13, lagged sum 203. Tests 5 to 7 are marked "Suspect" and 14 "Do Not Use".

dieharder reads the sample as a stream (`-g 200`), not as a file (`-g 201`): it reads a short file again from the start, but stops with an error at the end of a stream. So no test saw the same data twice. Different tests do share data, so their p-values are not independent; `sts_monobit` and `sts_serial` 1 are even the same statistic.

How to read it: dieharder says WEAK for a p-value below 0.005 or above 0.995, 1% of all p-values of a perfect generator, so 0.6 per run. Good random data also fails FIPS 140-2 now and then: `rngtest` rejected 612 of 799,999 blocks (0.077%) from `/dev/urandom` on the same machine. That corresponds to 1.5 of 2000 and 31 of 39,999.

WEAK results of `os`: `sts_serial` 4 (p = 0.99981709) and `diehard_runs` (p = 0.99663288). Both tests PASSED completely on a new, independent sample.

While the script was developed, it was also run with the seed `dev`: chi-square p = 0.67 (`ent`), 1 of 2000 and 27 of 39,999 blocks failed, wheel p = 0.86, dieharder PASSED 59, WEAK 2 (`diehard_craps`, p = 0.99941185; `sts_serial` 8, p = 0.99704501), FAILED 0. In the repetition on new data both PASSED.

### Output for `validation-1`

Trimmed: `ent`'s remarks on compression, `ent -b`, and the speed lines of `rngtest`.

```
=== Versions, 2026-12-29T12:57:26Z, commit ece5bdf, seed 'validation-1'
node v22.24.0, openssl 3.5.10
dieharder version 3.31.1
rngtest 5
dieharder	3.31.1.4-1.1build1
ent	1.2debian-3
rng-tools5	5-4.1

=== Sample: export-random.ts 2000000000 validation-1
f92d964c311312d1276826e6406143ae65341451ec93147aff2365bcf6c62bcc  -

=== ent, first 100,000,000 bytes
Entropy = 7.999998 bits per byte.

Chi square distribution for 100000000 samples is 235.91, and randomly
would exceed this value 79.88 percent of the times.

Arithmetic mean value of data bytes is 127.5095 (127.5 = random).
Monte Carlo value for Pi is 3.141271566 (error 0.01 percent).
Serial correlation coefficient is 0.000054 (totally uncorrelated = 0.0).

=== rngtest -c 2000 (FIPS 140-2, blocks of 20,000 bits)
rngtest: FIPS 140-2 successes: 1998
rngtest: FIPS 140-2 failures: 2
rngtest: FIPS 140-2(2001-10-10) Monobit: 0
rngtest: FIPS 140-2(2001-10-10) Poker: 1
rngtest: FIPS 140-2(2001-10-10) Runs: 1
rngtest: FIPS 140-2(2001-10-10) Long run: 0
rngtest: FIPS 140-2(2001-10-10) Continuous run: 0

=== rngtest -c 39999 (FIPS 140-2, blocks of 20,000 bits)
rngtest: FIPS 140-2 successes: 39975
rngtest: FIPS 140-2 failures: 24
rngtest: FIPS 140-2(2001-10-10) Monobit: 5
rngtest: FIPS 140-2(2001-10-10) Poker: 4
rngtest: FIPS 140-2(2001-10-10) Runs: 11
rngtest: FIPS 140-2(2001-10-10) Long run: 5
rngtest: FIPS 140-2(2001-10-10) Continuous run: 0

=== Roulette wheel: 10,000,000 draws of int(0, 36)
draws 10000000, count per number 268803..271487 (expected 270270.3)
chi-square 43.6571, df 36, p = 0.178079, pass at 0.001
Entropy = 5.209450 bits per byte.
(the maximum for 37 values is log2(37) = 5.209453)

=== dieharder: test | ntuple | tsamples | psamples | p-value | assessment
dab_dct | 256 | 50000 | 1 | 0.48042815 | PASSED [-d 206]
sts_runs | 2 | 100000 | 100 | 0.97080690 | PASSED [-d 101]
sts_serial | 1 | 100000 | 100 | 0.83023807 | PASSED [-d 102]
sts_serial | 2 | 100000 | 100 | 0.87643780 | PASSED [-d 102]
sts_serial | 3 | 100000 | 100 | 0.31622689 | PASSED [-d 102]
sts_serial | 3 | 100000 | 100 | 0.50521428 | PASSED [-d 102]
sts_serial | 4 | 100000 | 100 | 0.42433384 | PASSED [-d 102]
sts_serial | 4 | 100000 | 100 | 0.44103178 | PASSED [-d 102]
sts_serial | 5 | 100000 | 100 | 0.29071865 | PASSED [-d 102]
sts_serial | 5 | 100000 | 100 | 0.85964956 | PASSED [-d 102]
sts_serial | 6 | 100000 | 100 | 0.68168553 | PASSED [-d 102]
sts_serial | 6 | 100000 | 100 | 0.85943628 | PASSED [-d 102]
sts_serial | 7 | 100000 | 100 | 0.27475473 | PASSED [-d 102]
sts_serial | 7 | 100000 | 100 | 0.50061219 | PASSED [-d 102]
sts_serial | 8 | 100000 | 100 | 0.86282882 | PASSED [-d 102]
sts_serial | 8 | 100000 | 100 | 0.96472228 | PASSED [-d 102]
sts_serial | 9 | 100000 | 100 | 0.60094664 | PASSED [-d 102]
sts_serial | 9 | 100000 | 100 | 0.78812517 | PASSED [-d 102]
sts_serial | 10 | 100000 | 100 | 0.57859154 | PASSED [-d 102]
sts_serial | 10 | 100000 | 100 | 0.85815554 | PASSED [-d 102]
sts_serial | 11 | 100000 | 100 | 0.39275424 | PASSED [-d 102]
sts_serial | 11 | 100000 | 100 | 0.99041194 | PASSED [-d 102]
sts_serial | 12 | 100000 | 100 | 0.24319776 | PASSED [-d 102]
sts_serial | 12 | 100000 | 100 | 0.33418296 | PASSED [-d 102]
sts_serial | 13 | 100000 | 100 | 0.31218998 | PASSED [-d 102]
sts_serial | 13 | 100000 | 100 | 0.45089625 | PASSED [-d 102]
sts_serial | 14 | 100000 | 100 | 0.16524138 | PASSED [-d 102]
sts_serial | 14 | 100000 | 100 | 0.58570745 | PASSED [-d 102]
sts_serial | 15 | 100000 | 100 | 0.02054804 | PASSED [-d 102]
sts_serial | 15 | 100000 | 100 | 0.64446006 | PASSED [-d 102]
sts_serial | 16 | 100000 | 100 | 0.11089883 | PASSED [-d 102]
sts_serial | 16 | 100000 | 100 | 0.47530669 | PASSED [-d 102]
rgb_bitdist | 2 | 100000 | 100 | 0.67216459 | PASSED [-d 200 -n 2]
rgb_bitdist | 8 | 100000 | 100 | 0.58428759 | PASSED [-d 200 -n 8]
sts_monobit | 1 | 100000 | 100 | 0.83023807 | PASSED [-d 100]
dab_filltree | 32 | 15000000 | 1 | 0.78535032 | PASSED [-d 207]
dab_filltree | 32 | 15000000 | 1 | 0.78661778 | PASSED [-d 207]
dab_monobit2 | 12 | 65000000 | 1 | 0.92858257 | PASSED [-d 209]
diehard_runs | 0 | 100000 | 100 | 0.10613125 | PASSED [-d 15]
diehard_runs | 0 | 100000 | 100 | 0.72773461 | PASSED [-d 15]
dab_filltree2 | 0 | 5000000 | 1 | 0.83447317 | PASSED [-d 208]
dab_filltree2 | 1 | 5000000 | 1 | 0.31339266 | PASSED [-d 208]
diehard_craps | 0 | 200000 | 100 | 0.24897623 | PASSED [-d 16]
diehard_craps | 0 | 200000 | 100 | 0.66992686 | PASSED [-d 16]
diehard_operm5 | 0 | 1000000 | 100 | 0.95325096 | PASSED [-d 1]
rgb_lagged_sum | 0 | 1000000 | 100 | 0.90003916 | PASSED [-d 203 -n 0]
rgb_lagged_sum | 3 | 1000000 | 100 | 0.40481011 | PASSED [-d 203 -n 3]
dab_bytedistrib | 0 | 51200000 | 1 | 0.25672581 | PASSED [-d 205]
diehard_squeeze | 0 | 100000 | 100 | 0.08482281 | PASSED [-d 13]
rgb_kstest_test | 0 | 10000 | 1000 | 0.05551078 | PASSED [-d 204]
diehard_2dsphere | 2 | 8000 | 100 | 0.38807559 | PASSED [-d 11]
diehard_3dsphere | 3 | 4000 | 100 | 0.41483077 | PASSED [-d 12]
diehard_rank_6x8 | 0 | 100000 | 100 | 0.64243495 | PASSED [-d 3]
rgb_permutations | 5 | 100000 | 100 | 0.92530640 | PASSED [-d 202 -n 5]
diehard_birthdays | 0 | 100 | 100 | 0.71186100 | PASSED [-d 0]
diehard_bitstream | 0 | 2097152 | 100 | 0.74174566 | PASSED [-d 4]
diehard_rank_32x32 | 0 | 40000 | 100 | 0.41602711 | PASSED [-d 2]
diehard_parking_lot | 0 | 12000 | 100 | 0.16555261 | PASSED [-d 10]
diehard_count_1s_byt | 0 | 256000 | 100 | 0.67521843 | PASSED [-d 9]
diehard_count_1s_str | 0 | 256000 | 100 | 0.20381760 | PASSED [-d 8]
rgb_minimum_distance | 2 | 10000 | 1000 | 0.83690479 | PASSED [-d 201 -n 2]
p-values: 61, PASSED 61, WEAK 0, FAILED 0
```

### Output for `os`

```
=== Versions, 2026-12-29T13:02:15Z, commit ece5bdf, seed 'os'
node v22.24.0, openssl 3.5.10
dieharder version 3.31.1
rngtest 5
dieharder	3.31.1.4-1.1build1
ent	1.2debian-3
rng-tools5	5-4.1

=== Sample: export-random.ts 2000000000 os
73731bb47d3837291036c3052d27b8b3ffe1bd3a0d10c16ed57204718c927602  -

=== ent, first 100,000,000 bytes
Entropy = 7.999998 bits per byte.

Chi square distribution for 100000000 samples is 272.75, and randomly
would exceed this value 21.25 percent of the times.

Arithmetic mean value of data bytes is 127.5027 (127.5 = random).
Monte Carlo value for Pi is 3.141537726 (error 0.00 percent).
Serial correlation coefficient is 0.000033 (totally uncorrelated = 0.0).

=== rngtest -c 2000 (FIPS 140-2, blocks of 20,000 bits)
rngtest: FIPS 140-2 successes: 1996
rngtest: FIPS 140-2 failures: 4
rngtest: FIPS 140-2(2001-10-10) Monobit: 0
rngtest: FIPS 140-2(2001-10-10) Poker: 0
rngtest: FIPS 140-2(2001-10-10) Runs: 1
rngtest: FIPS 140-2(2001-10-10) Long run: 3
rngtest: FIPS 140-2(2001-10-10) Continuous run: 0

=== rngtest -c 39999 (FIPS 140-2, blocks of 20,000 bits)
rngtest: FIPS 140-2 successes: 39968
rngtest: FIPS 140-2 failures: 31
rngtest: FIPS 140-2(2001-10-10) Monobit: 7
rngtest: FIPS 140-2(2001-10-10) Poker: 3
rngtest: FIPS 140-2(2001-10-10) Runs: 9
rngtest: FIPS 140-2(2001-10-10) Long run: 13
rngtest: FIPS 140-2(2001-10-10) Continuous run: 0

=== Roulette wheel: 10,000,000 draws of int(0, 36)
draws 10000000, count per number 269109..271808 (expected 270270.3)
chi-square 45.5317, df 36, p = 0.132593, pass at 0.001
Entropy = 5.209450 bits per byte.
(the maximum for 37 values is log2(37) = 5.209453)

=== dieharder: test | ntuple | tsamples | psamples | p-value | assessment
dab_dct | 256 | 50000 | 1 | 0.89612826 | PASSED [-d 206]
sts_runs | 2 | 100000 | 100 | 0.73237011 | PASSED [-d 101]
sts_serial | 1 | 100000 | 100 | 0.55864399 | PASSED [-d 102]
sts_serial | 2 | 100000 | 100 | 0.71516976 | PASSED [-d 102]
sts_serial | 3 | 100000 | 100 | 0.62770272 | PASSED [-d 102]
sts_serial | 3 | 100000 | 100 | 0.82350333 | PASSED [-d 102]
sts_serial | 4 | 100000 | 100 | 0.80191105 | PASSED [-d 102]
sts_serial | 4 | 100000 | 100 | 0.99981709 | WEAK [-d 102]
sts_serial | 5 | 100000 | 100 | 0.61256873 | PASSED [-d 102]
sts_serial | 5 | 100000 | 100 | 0.64360519 | PASSED [-d 102]
sts_serial | 6 | 100000 | 100 | 0.43103356 | PASSED [-d 102]
sts_serial | 6 | 100000 | 100 | 0.95539647 | PASSED [-d 102]
sts_serial | 7 | 100000 | 100 | 0.34961164 | PASSED [-d 102]
sts_serial | 7 | 100000 | 100 | 0.73021819 | PASSED [-d 102]
sts_serial | 8 | 100000 | 100 | 0.73303700 | PASSED [-d 102]
sts_serial | 8 | 100000 | 100 | 0.85058264 | PASSED [-d 102]
sts_serial | 9 | 100000 | 100 | 0.03204377 | PASSED [-d 102]
sts_serial | 9 | 100000 | 100 | 0.05182283 | PASSED [-d 102]
sts_serial | 10 | 100000 | 100 | 0.11426080 | PASSED [-d 102]
sts_serial | 10 | 100000 | 100 | 0.81558013 | PASSED [-d 102]
sts_serial | 11 | 100000 | 100 | 0.06320573 | PASSED [-d 102]
sts_serial | 11 | 100000 | 100 | 0.26801035 | PASSED [-d 102]
sts_serial | 12 | 100000 | 100 | 0.33487414 | PASSED [-d 102]
sts_serial | 12 | 100000 | 100 | 0.74502700 | PASSED [-d 102]
sts_serial | 13 | 100000 | 100 | 0.22420695 | PASSED [-d 102]
sts_serial | 13 | 100000 | 100 | 0.75035007 | PASSED [-d 102]
sts_serial | 14 | 100000 | 100 | 0.51024580 | PASSED [-d 102]
sts_serial | 14 | 100000 | 100 | 0.76648290 | PASSED [-d 102]
sts_serial | 15 | 100000 | 100 | 0.95461671 | PASSED [-d 102]
sts_serial | 15 | 100000 | 100 | 0.96941262 | PASSED [-d 102]
sts_serial | 16 | 100000 | 100 | 0.47339725 | PASSED [-d 102]
sts_serial | 16 | 100000 | 100 | 0.82477718 | PASSED [-d 102]
rgb_bitdist | 2 | 100000 | 100 | 0.45497558 | PASSED [-d 200 -n 2]
rgb_bitdist | 8 | 100000 | 100 | 0.91526813 | PASSED [-d 200 -n 8]
sts_monobit | 1 | 100000 | 100 | 0.55864399 | PASSED [-d 100]
dab_filltree | 32 | 15000000 | 1 | 0.13861563 | PASSED [-d 207]
dab_filltree | 32 | 15000000 | 1 | 0.30151426 | PASSED [-d 207]
dab_monobit2 | 12 | 65000000 | 1 | 0.75683107 | PASSED [-d 209]
diehard_runs | 0 | 100000 | 100 | 0.09662946 | PASSED [-d 15]
diehard_runs | 0 | 100000 | 100 | 0.99663288 | WEAK [-d 15]
dab_filltree2 | 0 | 5000000 | 1 | 0.33313865 | PASSED [-d 208]
dab_filltree2 | 1 | 5000000 | 1 | 0.95929269 | PASSED [-d 208]
diehard_craps | 0 | 200000 | 100 | 0.20798998 | PASSED [-d 16]
diehard_craps | 0 | 200000 | 100 | 0.26509172 | PASSED [-d 16]
diehard_operm5 | 0 | 1000000 | 100 | 0.85581804 | PASSED [-d 1]
rgb_lagged_sum | 0 | 1000000 | 100 | 0.62453854 | PASSED [-d 203 -n 0]
rgb_lagged_sum | 3 | 1000000 | 100 | 0.47233356 | PASSED [-d 203 -n 3]
dab_bytedistrib | 0 | 51200000 | 1 | 0.91213270 | PASSED [-d 205]
diehard_squeeze | 0 | 100000 | 100 | 0.69200273 | PASSED [-d 13]
rgb_kstest_test | 0 | 10000 | 1000 | 0.82510249 | PASSED [-d 204]
diehard_2dsphere | 2 | 8000 | 100 | 0.83542788 | PASSED [-d 11]
diehard_3dsphere | 3 | 4000 | 100 | 0.58558901 | PASSED [-d 12]
diehard_rank_6x8 | 0 | 100000 | 100 | 0.94089592 | PASSED [-d 3]
rgb_permutations | 5 | 100000 | 100 | 0.35794542 | PASSED [-d 202 -n 5]
diehard_birthdays | 0 | 100 | 100 | 0.43139206 | PASSED [-d 0]
diehard_bitstream | 0 | 2097152 | 100 | 0.33542862 | PASSED [-d 4]
diehard_rank_32x32 | 0 | 40000 | 100 | 0.85474479 | PASSED [-d 2]
diehard_parking_lot | 0 | 12000 | 100 | 0.53133973 | PASSED [-d 10]
diehard_count_1s_byt | 0 | 256000 | 100 | 0.13276027 | PASSED [-d 9]
diehard_count_1s_str | 0 | 256000 | 100 | 0.06515856 | PASSED [-d 8]
rgb_minimum_distance | 2 | 10000 | 1000 | 0.46627094 | PASSED [-d 201 -n 2]
p-values: 61, PASSED 59, WEAK 2, FAILED 0

=== dieharder again for tests with WEAK or FAILED, on a new sample, seed 'os'
sts_serial | 1 | 100000 | 100 | 0.83979456 | PASSED [-d 102]
sts_serial | 2 | 100000 | 100 | 0.19446834 | PASSED [-d 102]
sts_serial | 3 | 100000 | 100 | 0.26162051 | PASSED [-d 102]
sts_serial | 3 | 100000 | 100 | 0.50126909 | PASSED [-d 102]
sts_serial | 4 | 100000 | 100 | 0.10858730 | PASSED [-d 102]
sts_serial | 4 | 100000 | 100 | 0.77360936 | PASSED [-d 102]
sts_serial | 5 | 100000 | 100 | 0.52821205 | PASSED [-d 102]
sts_serial | 5 | 100000 | 100 | 0.82409524 | PASSED [-d 102]
sts_serial | 6 | 100000 | 100 | 0.19344926 | PASSED [-d 102]
sts_serial | 6 | 100000 | 100 | 0.29369975 | PASSED [-d 102]
sts_serial | 7 | 100000 | 100 | 0.41271581 | PASSED [-d 102]
sts_serial | 7 | 100000 | 100 | 0.50735800 | PASSED [-d 102]
sts_serial | 8 | 100000 | 100 | 0.49304459 | PASSED [-d 102]
sts_serial | 8 | 100000 | 100 | 0.85922434 | PASSED [-d 102]
sts_serial | 9 | 100000 | 100 | 0.60182795 | PASSED [-d 102]
sts_serial | 9 | 100000 | 100 | 0.85432026 | PASSED [-d 102]
sts_serial | 10 | 100000 | 100 | 0.76143092 | PASSED [-d 102]
sts_serial | 10 | 100000 | 100 | 0.94519591 | PASSED [-d 102]
sts_serial | 11 | 100000 | 100 | 0.27791956 | PASSED [-d 102]
sts_serial | 11 | 100000 | 100 | 0.87297657 | PASSED [-d 102]
sts_serial | 12 | 100000 | 100 | 0.23842547 | PASSED [-d 102]
sts_serial | 12 | 100000 | 100 | 0.84139113 | PASSED [-d 102]
sts_serial | 13 | 100000 | 100 | 0.15559809 | PASSED [-d 102]
sts_serial | 13 | 100000 | 100 | 0.79250611 | PASSED [-d 102]
sts_serial | 14 | 100000 | 100 | 0.76090590 | PASSED [-d 102]
sts_serial | 14 | 100000 | 100 | 0.96622897 | PASSED [-d 102]
sts_serial | 15 | 100000 | 100 | 0.11116148 | PASSED [-d 102]
sts_serial | 15 | 100000 | 100 | 0.38204146 | PASSED [-d 102]
sts_serial | 16 | 100000 | 100 | 0.36034469 | PASSED [-d 102]
sts_serial | 16 | 100000 | 100 | 0.56022347 | PASSED [-d 102]
diehard_runs | 0 | 100000 | 100 | 0.85443994 | PASSED [-d 15]
diehard_runs | 0 | 100000 | 100 | 0.88142046 | PASSED [-d 15]
```

## 5. What was not validated

- **Certification.** No laboratory (GLI, iTech Labs, BMM, eCOGRA) has examined the generator, its source code or its use in games. A regulated market requires that.
- **The entropy source.** No SP 800-90B assessment of the operating system's source was made. Statistical tests cannot replace it: the generator's output looks perfect for any seed, also for a predictable one. The seed checks in `engine.ts` catch only dead or stuck sources.
- **The seeds of the deterministic runs** are known. Those runs test the algorithm, not unpredictability.
- Side channels, memory disclosure, and the deployment (hosts, access rights, key management, database).
- The 7 SP 800-22 tests listed in section 3 and dieharder's test 17.
- Games: mapping of draws to outcomes, return to player.
- Statistical tests cannot see a tiny bias in ranges far wider than the sample. For the sampler this is covered by exhaustive enumeration in `sampling.test.ts`.
