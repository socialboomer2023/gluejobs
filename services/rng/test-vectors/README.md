# Test vectors of the rng service

| File | What it is |
|---|---|
| `hmac-drbg-sha256-nist.json` | NIST CAVP known-answer vectors for HMAC_DRBG (third-party data, see below) |
| `hmac_drbg_reference.py` | independent Python implementation of HMAC_DRBG; checks itself against the NIST file and prints the reseed and personalization values pinned in `src/drbg.test.ts` |
| `fair_reference.py` | independent Python implementation of the provably-fair protocol; prints the vectors pinned in `src/fair.test.ts` |
| `gen_special_functions.py` | reference values for `src/special.test.ts` and `src/stats.test.ts` (needs mpmath and SciPy) |
| `gen_sp800_22_reference.py` | independent implementation of the SP 800-22 tests; prints the p-values pinned in `src/nist80022.test.ts` (needs NumPy, SciPy and mpmath) |

## hmac-drbg-sha256-nist.json

**Provenance.** Copied verbatim from `test/fixtures/hmac-drbg-nist.json` of the npm package `hmac-drbg@1.0.1` (Fedor Indutny, MIT licence). The package describes the data as NIST vectors; the original is the NIST CAVP response data for HMAC_DRBG with SHA-256, no prediction resistance. The file was not compared with a download from NIST itself.

SHA-256 of the file: `5179177ba49720ff9b2a9263ebcbbe375833fe87a60ef8fd760b13ad0ca13f2e`

**Content.** 30 vectors, each with a 32-byte `entropy`, a 16-byte `nonce`, no personalization (`pers` is null), two `add` entries (additional input of the two generate calls, null = none; 15 vectors use it, 15 do not) and the 128 `expected` bytes.

**How they are applied** (`src/drbg.nist.test.ts`): instantiate with `entropy || nonce`, then call generate for 128 bytes once per `add` entry, in order. The output of the last call must equal `expected`.

**Not covered:** reseeding (with or without additional input) and personalization strings. Those are checked in `src/drbg.test.ts` against `hmac_drbg_reference.py`.

### Licence of the vector file

This software is licensed under the MIT License.

Copyright Fedor Indutny, 2017.

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the
following conditions:

The above copyright notice and this permission notice shall be included
in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
USE OR OTHER DEALINGS IN THE SOFTWARE.
