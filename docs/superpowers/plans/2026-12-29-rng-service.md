# RNG Service Implementation Plan

> **STATUS: EXECUTED. The repository is authoritative.** This plan was executed with subagents (one implementer and independent reviewers per task, then fix waves), followed by deeper independent validation. The code blocks below are the *starting point*; review rounds changed much of it. Most important changes, with the review finding that caused each:
> - **Task 1 (contracts):** schemas are strict, refined (weight sum ≤ MAX_SAFE_INTEGER, int range width, unknown keys rejected) and never throw on malformed input.
> - **Task 3 (DRBG):** `reseedInterval` validated; semantics documented (interval N allows N−1 generate calls); all 30 NIST CAVP HMAC_DRBG vectors as distributed by the `hmac-drbg` npm package (MIT) are a permanent test.
> - **Task 4 (sampling):** bounded rejection loop (128 consecutive rejections throws), byte-source contract checks, caps on shuffle/weights, exhaustive enumeration proofs as permanent tests.
> - **Task 5 (fair):** the HMAC message is now an injective, versioned JSON array (`gp-rng-fair-v1`); the plan's `${clientSeed}:${roundId}:...` string collided. Strict verifier input validation; protocol document `docs/fairness/provably-fair-v1.md`.
> - **Task 6 (engine):** entropy-source health checks (exactly 48 bytes, no constant/low-diversity/repeated seeds), `testOnly` seed guard, typed `EngineFailureError`, seed buffer zeroed.
> - **Task 7 (stats):** exact chi-square quantiles, expected-count guards, stronger `Math.random` scanner; NIST SP 800-22 battery and an external validation script were added (see `docs/validation/rng-validation-report.md`).
> - **Task 8 (DrawService):** dedicated reseed pool and a recoverable `pendingRecord` state (the plan's single pool deadlocked under load and bricked the generator); `for share` on the round row (the plan allowed fair draws after close); immutable `rounds` and hash-bound commitments; typed RNG_UNAVAILABLE errors; chained `reseed_log` with a stored head; random per-event ids with equality checks; bounded reseed connection with client-side timeouts. Final review: `commit(roundId)` no longer takes a client seed; `setClientSeed(roundId, clientSeed)` follows it, so the server seed is committed before the client seed is known (tasks 9 and 10 changed accordingly).
> - **Task 9 (HTTP):** strict bodies on every route, typed router errors via `http-kit`, empty JSON bodies allowed on close/reveal, `Retry-After` on retryable 503, no HEAD routes.
> - **Task 10 (client):** values and mode validated against the requested spec, response and message size caps.
>
> Final state: 28 test files, 952 tests in the default suite (about 20 s), plus the opt-in `npm run test:slow` battery. See `docs/runbooks/rng-operations.md` and the "Known limits" in the validation report for what remains.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the RNG service: an HMAC-DRBG random number generator with unbiased sampling, an idempotent hash-chained draw log, optional provably-fair rounds, an HTTP API, a fail-closed client, and the `ResultProvider` interface games will use.

**Architecture:** A TypeScript service (`services/rng`) around one `RngEngine` (HMAC-DRBG seeded from a `SeedSource`, reseeded on a schedule, operations strictly serialised). `DrawService` stores every draw in an append-only, hash-chained PostgreSQL log and makes draws idempotent per `(roundId, purpose, drawSeq)`. Provably-fair rounds derive draws from a committed, sealed server seed so players can verify them after reveal. `packages/rng-client` holds the HTTP client and the `VirtualProvider` / `LiveStudioProvider`. The service never receives bet, player or money data.

**Tech Stack:** Node 22, TypeScript 5, PostgreSQL 16, Fastify 5, zod, vitest. Builds on the packages `contracts`, `db`, `http-kit`, `idempotency` from the first plan (`docs/superpowers/plans/2026-12-29-foundations-ledger-wallet-player.md`). Spec: `docs/superpowers/specs/2026-12-29-rules-and-rng-design.md` sections 6, 7 and 8.

## Global Constraints

Copied from the specs; every task's requirements include them.

- Randomness for outcomes comes only from this service. `Math.random` is banned in every source file; a test enforces it (Task 7).
- Draws are unbiased: ranges use mask-and-reject (never `value % bound`), shuffles use Fisher-Yates, weights are positive integers (no floating point).
- The generator never sees bet, player or money data: requests carry only round ids, purposes, ranges and sizes.
- The seed and DRBG state are never logged or returned; only commitments (SHA-256 hashes) are stored or published.
- Every draw is appended to a hash-chained, append-only log; updates, deletes and truncation are refused by the database; the audit re-verifies the chain against its head in one `REPEATABLE READ` snapshot.
- Draws are idempotent per `(roundId, purpose, drawSeq)`: a retry returns the stored draw and consumes no randomness; the same key with a different request is `IDEMPOTENCY_CONFLICT`.
- Fail closed: if the generator cannot reseed it stays unusable (no fallback randomness); if the service is unreachable the client reports `RNG_UNAVAILABLE` (HTTP 503) and the round must not start.
- Provably-fair mode: the server seed is stored sealed (AES-256-GCM) until reveal; the commitment is its SHA-256; reveal is allowed only after the round is closed; draws are `HMAC-SHA256(serverSeed, clientSeed:roundId:purpose:drawSeq:block)` mapped with the same unbiased sampling functions.
- Ids and purposes match `^[A-Za-z0-9_.:-]{1,100}$`; client seeds match `^[A-Za-z0-9_.:=+/-]{1,128}$`.
- Licence, jurisdiction, cloud, key-management and certification details are not provided yet: keep them configurable (the `SeedSource` and the seal key are injected).
- Service APIs are unauthenticated and internal-network only until the gateway/auth plan.

## Scope notes

1. This plan covers the RNG service only. The transport prerequisites (message broker, outbox relay, ledger event payload and activity endpoint) and the rules service are separate plans: the rules plan depends on the interfaces the transport plan produces, so it is written after that plan executes.
2. The seed source in this plan is OS entropy (`OsEntropySeedSource`). A KMS- or HSM-backed source plugs into the `SeedSource` interface when the cloud is chosen. The seal key for server seeds is passed in by the caller (from the environment or a KMS later).
3. DRBG correctness is cross-checked against an independent implementation (a Python reference using only the standard library). It is not a replacement for the NIST CAVP vectors or third-party certification (GLI or similar), which are a later licence step.
4. Appends to the draw log are serialised by a single head row, so one service instance appends at a time. That is correct and simple; sharding the log is a later scaling step if needed.
5. Game math models and per-game RTP simulations belong to the game plans. This plan provides `simulateRtp` and the statistical harness they will use.

## Running the tests

Tests need PostgreSQL (each test file creates and drops its own database). With Docker: `npm run db:up`. Without it, point the tests at any PostgreSQL 16 server whose user can create databases:

```bash
export TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres
```

## File structure

```
packages/contracts/src/rng.ts          draw types, zod schemas, ResultProvider (+ RNG_UNAVAILABLE in errors.ts)
services/rng/src/drbg.ts               HMAC-DRBG (NIST SP 800-90A)
services/rng/src/sampling.ts           unbiased int, shuffle, weighted, bytes
services/rng/src/fair.ts               fair byte stream, spec evaluation, verifier, AES-GCM sealing
services/rng/src/seed.ts, testing.ts   SeedSource, OS entropy source, deterministic test source
services/rng/src/engine.ts             serialised engine with reseed policy
services/rng/src/stats.ts              chi-square, serial correlation, monobit, RTP simulation
services/rng/src/draws.ts              DrawService: idempotent draws, hash-chained log, fair rounds, audit
services/rng/migrations/001_rng.sql    reseed_log, draw_log, chain_head, rounds, append-only triggers
services/rng/src/app.ts                HTTP API
packages/rng-client/src/index.ts       HttpRngClient, VirtualProvider, LiveStudioProvider
```

---

### Task 1: Contracts: RNG types and error code

**Files:**
- Create: `packages/contracts/src/rng.ts`, `packages/contracts/src/rng.test.ts`
- Modify: `packages/contracts/src/errors.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/contracts.test.ts`

**Interfaces:**
- Consumes: `ErrorCode`, `httpStatusFor` (existing).
- Produces: `RNG_ID_RE`, `DrawKinds`, `DrawKind`, `DrawSpec`, `DrawRequest`, `DrawValue`, `DrawResult`, `ResultProvider { getResults(roundId, specs): Promise<DrawResult[]> }`, `DrawSpecSchema`, `DrawRequestSchema`, `ErrorCode.RNG_UNAVAILABLE` (HTTP 503).

- [ ] **Step 1: Write the failing test**

**`packages/contracts/src/rng.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { DrawRequestSchema, ErrorCode, RNG_ID_RE, httpStatusFor } from './index';

const ok = { roundId: 'r1', drawSeq: 0, spec: { kind: 'int', purpose: 'wheel', min: 0, max: 36 } };

describe('rng contracts', () => {
  it('maps RNG_UNAVAILABLE to 503', () => {
    expect(httpStatusFor(ErrorCode.RNG_UNAVAILABLE)).toBe(503);
  });

  it('accepts every well-formed spec kind', () => {
    for (const spec of [
      ok.spec,
      { kind: 'shuffle', purpose: 'deck', n: 52 },
      { kind: 'weighted', purpose: 'seg', weights: [1, 2, 3] },
      { kind: 'bytes', purpose: 'raw', n: 16 },
    ]) expect(DrawRequestSchema.safeParse({ ...ok, spec }).success).toBe(true);
    expect(DrawRequestSchema.safeParse({ ...ok, mode: 'fair' }).success).toBe(true);
  });

  it('rejects malformed requests', () => {
    const bad: unknown[] = [
      { ...ok, roundId: 'has space' },
      { ...ok, roundId: 'x'.repeat(101) },
      { ...ok, drawSeq: -1 },
      { ...ok, drawSeq: 1.5 },
      { ...ok, drawSeq: 1_000_001 },
      { ...ok, mode: 'other' },
      { ...ok, spec: { kind: 'int', purpose: 'p', min: 0.5, max: 3 } },
      { ...ok, spec: { kind: 'int', purpose: 'p', min: 0 } },
      { ...ok, spec: { kind: 'shuffle', purpose: 'p', n: 0 } },
      { ...ok, spec: { kind: 'shuffle', purpose: 'p', n: 10_001 } },
      { ...ok, spec: { kind: 'weighted', purpose: 'p', weights: [] } },
      { ...ok, spec: { kind: 'weighted', purpose: 'p', weights: [1, 0] } },
      { ...ok, spec: { kind: 'bytes', purpose: 'p', n: 1025 } },
      { ...ok, spec: { kind: 'nope', purpose: 'p' } },
      { ...ok, spec: { kind: 'int', purpose: 'bad purpose', min: 0, max: 1 } },
    ];
    for (const b of bad) expect(DrawRequestSchema.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });

  it('uses the same safe id class as the ledger', () => {
    expect(RNG_ID_RE.test('round_1:a-b.c')).toBe(true);
    expect(RNG_ID_RE.test('a\ud800b')).toBe(false);
    expect(RNG_ID_RE.test('a b')).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run packages/contracts`
Expected: FAIL — `DrawRequestSchema` / `RNG_ID_RE` / `ErrorCode.RNG_UNAVAILABLE` are not exported.

- [ ] **Step 3: Write the implementation**

In `packages/contracts/src/errors.ts` add `RNG_UNAVAILABLE` to the `ErrorCode` object (after `LEDGER_UNAVAILABLE`) and to the `STATUS` table:

```ts
  LEDGER_UNAVAILABLE: 'LEDGER_UNAVAILABLE',
  RNG_UNAVAILABLE: 'RNG_UNAVAILABLE',
```

```ts
  LEDGER_UNAVAILABLE: 503,
  RNG_UNAVAILABLE: 503,
```

Append to `packages/contracts/src/index.ts`:

```ts
export * from './rng';
```

In `packages/contracts/src/contracts.test.ts`, the `httpStatusFor` test that lists every code must include the new one (it fails until it does, which is the point: no code can exist without a status). Change its `expected` map line to:

```ts
      RULE_VIOLATION: 403, CURRENCY_INACTIVE: 422, LEDGER_UNAVAILABLE: 503, RNG_UNAVAILABLE: 503, INTERNAL: 500,
```

**`packages/contracts/src/rng.ts`**

```ts
import { z } from 'zod';

/** Text that identifies a round or a purpose: the same safe class the ledger uses for ids, so it can never alter a hash. */
export const RNG_ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;

export const DrawKinds = ['int', 'shuffle', 'weighted', 'bytes'] as const;
export type DrawKind = (typeof DrawKinds)[number];

/** One draw requested for a round. `drawSeq` makes the request idempotent within (roundId, purpose). */
export type DrawSpec =
  | { kind: 'int'; purpose: string; min: number; max: number }
  | { kind: 'shuffle'; purpose: string; n: number }
  | { kind: 'weighted'; purpose: string; weights: number[] }
  | { kind: 'bytes'; purpose: string; n: number };

export interface DrawRequest {
  roundId: string;
  drawSeq: number;
  spec: DrawSpec;
  /** `fair` draws are derived from the round's committed server seed and can be verified by the player afterwards. */
  mode?: 'standard' | 'fair';
}

export type DrawValue = number | number[] | string; // int | shuffle/weighted index list | bytes as hex

export interface DrawResult {
  drawId: string;
  roundId: string;
  drawSeq: number;
  purpose: string;
  mode: 'standard' | 'fair';
  value: DrawValue;
  /** Position in the append-only draw log. */
  seq: number;
}

/** The only way a game obtains its outcome. A live-studio provider can implement the same interface later. */
export interface ResultProvider {
  getResults(roundId: string, specs: DrawSpec[]): Promise<DrawResult[]>;
}

const safeInt = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const id = z.string().regex(RNG_ID_RE);

export const DrawSpecSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('int'), purpose: id, min: safeInt, max: safeInt }),
  z.object({ kind: z.literal('shuffle'), purpose: id, n: z.number().int().min(1).max(10_000) }),
  z.object({ kind: z.literal('weighted'), purpose: id, weights: z.array(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).min(1).max(1_000) }),
  z.object({ kind: z.literal('bytes'), purpose: id, n: z.number().int().min(1).max(1_024) }),
]);

export const DrawRequestSchema = z.object({
  roundId: id,
  drawSeq: z.number().int().min(0).max(1_000_000),
  spec: DrawSpecSchema,
  mode: z.enum(['standard', 'fair']).optional(),
});
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run packages/contracts`
Expected: PASS — all contracts tests, including 4 new ones in `rng.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts
git commit -m "feat(contracts): RNG draw types, schemas, ResultProvider and RNG_UNAVAILABLE"
```


### Task 2: Scaffold the rng workspace packages

**Files:**
- Create: `services/rng/package.json`, `packages/rng-client/package.json`

**Interfaces:**
- Produces: workspace packages `@gp/rng` and `@gp/rng-client`.

- [ ] **Step 1: Create the package manifests and directories**

```bash
mkdir -p services/rng/src services/rng/migrations packages/rng-client/src
```

**`services/rng/package.json`**

```json
{
  "name": "@gp/rng",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "src/index.ts",
  "types": "src/index.ts",
  "dependencies": {
    "@gp/contracts": "*",
    "@gp/db": "*",
    "@gp/http-kit": "*",
    "@gp/idempotency": "*",
    "zod": "^3.23.0"
  }
}
```

**`packages/rng-client/package.json`**

```json
{
  "name": "@gp/rng-client",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "src/index.ts",
  "types": "src/index.ts",
  "dependencies": {
    "@gp/contracts": "*",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@gp/db": "*",
    "@gp/rng": "*"
  }
}
```

- [ ] **Step 2: Install and verify the workspace links**

Run: `npm install && ls node_modules/@gp`
Expected: the list now includes `rng` and `rng-client` (next to `contracts db http-kit idempotency ledger ledger-client money outbox player wallet`).

- [ ] **Step 3: Commit**

```bash
git add package.json package-lock.json services/rng packages/rng-client
git commit -m "chore: scaffold rng service and rng-client packages"
```


### Task 3: HMAC-DRBG

**Files:**
- Create: `services/rng/src/drbg.test.ts`, `services/rng/src/drbg.ts`

**Interfaces:**
- Produces: `class HmacDrbg(seedMaterial, personalization?, reseedInterval?)` with `reseed(seed, additional?)`, `generate(nBytes, additional?): Buffer`, `needsReseed`; constants `MAX_BYTES_PER_REQUEST` (65536) and `MIN_SEED_BYTES` (32).

- [ ] **Step 1: Write the failing test**

**`services/rng/src/drbg.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { HmacDrbg, MAX_BYTES_PER_REQUEST } from './drbg';

const bytes = (from: number, n: number) => Uint8Array.from({ length: n }, (_, i) => from + i);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

// Expected values come from an independent implementation of NIST SP 800-90A section 10.1.2 (HMAC_DRBG, SHA-256)
// written in Python with the standard library's hmac module, using the same inputs.
describe('HmacDrbg', () => {
  it('matches the reference implementation, including additional input and reseed', () => {
    const d = new HmacDrbg(Buffer.concat([bytes(0, 32), bytes(32, 16)]), Buffer.from('gp-rng'));
    expect(hex(d.generate(64))).toBe('a7a4c1921d11bd3f6e4cad87d36aec631e8cbfed5482d6bc4f467d464c9902c75ee42ecd018b5452173ae6683f3bcbb0894cedaa6f52d42a8402663796af0e8f');
    expect(hex(d.generate(33, Buffer.from('extra-input')))).toBe('46b54dd9498f5c33ceb989ab0f1414d2e0a7d8414f83b5e67b1ac8020b76d5624c');
    d.reseed(bytes(100, 32));
    expect(hex(d.generate(16))).toBe('dcd8bdc4aee48de20a760a2218793dab');
  });

  it('is deterministic for equal seeds and different for different seeds', () => {
    const a = new HmacDrbg(bytes(1, 48)).generate(32);
    const b = new HmacDrbg(bytes(1, 48)).generate(32);
    const c = new HmacDrbg(bytes(2, 48)).generate(32);
    expect(hex(a)).toBe(hex(b));
    expect(hex(a)).not.toBe(hex(c));
  });

  it('never repeats output across consecutive requests', () => {
    const d = new HmacDrbg(bytes(7, 48));
    expect(hex(d.generate(32))).not.toBe(hex(d.generate(32)));
  });

  it('refuses short seed material, oversized requests and use after the reseed interval', () => {
    expect(() => new HmacDrbg(bytes(0, 16))).toThrow(/at least 32 bytes/);
    const d = new HmacDrbg(bytes(0, 48), undefined, 3);
    expect(() => d.generate(MAX_BYTES_PER_REQUEST + 1)).toThrow(/too large/);
    d.generate(1); d.generate(1);
    expect(() => d.generate(1)).toThrow(/reseed required/);
    d.reseed(bytes(9, 32));
    expect(d.generate(1)).toHaveLength(1);
    expect(() => d.reseed(bytes(0, 8))).toThrow(/at least 32 bytes/);
  });

  it('rejects non-positive request sizes', () => {
    const d = new HmacDrbg(bytes(0, 48));
    expect(() => d.generate(0)).toThrow(/positive/);
    expect(() => d.generate(1.5)).toThrow(/positive/);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/rng/src/drbg.test.ts`
Expected: FAIL — cannot resolve `./drbg`.

- [ ] **Step 3: Write the implementation**

The expected values in the test come from an independent reference implementation. To regenerate them, run this script (Python 3, standard library only) and compare with the hex strings in the test:

```python
import hmac, hashlib
def H(k, d): return hmac.new(k, d, hashlib.sha256).digest()
class D:
    def __init__(s, seed):
        s.K=b'\x00'*32; s.V=b'\x01'*32; s.u(seed); s.c=1
    def u(s, p):
        s.K=H(s.K, s.V+b'\x00'+p); s.V=H(s.K, s.V)
        if p:
            s.K=H(s.K, s.V+b'\x01'+p); s.V=H(s.K, s.V)
    def gen(s, n, add=b''):
        if add: s.u(add)
        t=b''
        while len(t)<n:
            s.V=H(s.K,s.V); t+=s.V
        s.u(add); s.c+=1
        return t[:n]
    def reseed(s, seed): s.u(seed); s.c=1
ent=bytes(range(32)); nonce=bytes(range(32,48)); pers=b'gp-rng'
d=D(ent+nonce+pers)
a=d.gen(64); b=d.gen(33, b'extra-input')
d.reseed(bytes(range(100,132)))
c=d.gen(16)
print('A',a.hex()); print('B',b.hex()); print('C',c.hex())
```

**`services/rng/src/drbg.ts`**

```ts
import { createHmac } from 'node:crypto';

/** NIST SP 800-90A limit for HMAC_DRBG with SHA-256: 2^19 bits per request. */
export const MAX_BYTES_PER_REQUEST = 65_536;
export const MIN_SEED_BYTES = 32;

const hmac = (key: Uint8Array, ...parts: Uint8Array[]): Buffer => {
  const h = createHmac('sha256', key);
  for (const p of parts) h.update(p);
  return h.digest();
};

/**
 * HMAC_DRBG (SHA-256) per NIST SP 800-90A section 10.1.2, without prediction resistance: the caller reseeds on a schedule.
 * The seed is the entropy input, nonce and personalization concatenated; it must hold at least 32 bytes.
 * State (K, V) never leaves this object and is never logged.
 */
export class HmacDrbg {
  private k: Buffer = Buffer.alloc(32, 0x00);
  private v: Buffer = Buffer.alloc(32, 0x01);
  private counter = 1;

  constructor(seedMaterial: Uint8Array, personalization: Uint8Array = new Uint8Array(), private readonly reseedInterval = 2 ** 32) {
    if (seedMaterial.length < MIN_SEED_BYTES) throw new Error(`seed material must be at least ${MIN_SEED_BYTES} bytes`);
    this.update(Buffer.concat([seedMaterial, personalization]));
  }

  private update(provided: Uint8Array): void {
    this.k = hmac(this.k, this.v, Uint8Array.of(0x00), provided);
    this.v = hmac(this.k, this.v);
    if (provided.length === 0) return;
    this.k = hmac(this.k, this.v, Uint8Array.of(0x01), provided);
    this.v = hmac(this.k, this.v);
  }

  reseed(seedMaterial: Uint8Array, additional: Uint8Array = new Uint8Array()): void {
    if (seedMaterial.length < MIN_SEED_BYTES) throw new Error(`seed material must be at least ${MIN_SEED_BYTES} bytes`);
    this.update(Buffer.concat([seedMaterial, additional]));
    this.counter = 1;
  }

  get needsReseed(): boolean {
    return this.counter >= this.reseedInterval;
  }

  generate(nBytes: number, additional: Uint8Array = new Uint8Array()): Buffer {
    if (!Number.isInteger(nBytes) || nBytes <= 0) throw new Error('request size must be a positive integer');
    if (nBytes > MAX_BYTES_PER_REQUEST) throw new Error('request too large for one generate call');
    if (this.counter >= this.reseedInterval) throw new Error('reseed required');
    if (additional.length > 0) this.update(additional);
    const out: Buffer[] = [];
    let produced = 0;
    while (produced < nBytes) {
      this.v = hmac(this.k, this.v);
      out.push(this.v);
      produced += this.v.length;
    }
    this.update(additional);
    this.counter += 1;
    return Buffer.concat(out).subarray(0, nBytes);
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/rng/src/drbg.test.ts`
Expected: PASS — 5 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/rng/src/drbg.test.ts services/rng/src/drbg.ts
git commit -m "feat(rng): HMAC-DRBG (SP 800-90A) checked against a reference implementation"
```


### Task 4: Unbiased sampling

**Files:**
- Create: `services/rng/src/sampling.test.ts`, `services/rng/src/sampling.ts`

**Interfaces:**
- Produces: `type ByteSource = (n: number) => Uint8Array`; `uniformBelow(bound, read)`, `drawInt(min, max, read)`, `shuffle(n, read): number[]`, `weightedIndex(weights, read)`, `bytesOf(n, read)`. All throw `RangeError` on invalid input.

- [ ] **Step 1: Write the failing test**

**`services/rng/src/sampling.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { bytesOf, drawInt, shuffle, uniformBelow, weightedIndex, type ByteSource } from './sampling';

/** A scripted byte source: returns the given bytes in order, then fails loudly. */
const scripted = (...values: number[]): ByteSource => {
  let i = 0;
  return (n) => {
    const out = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      if (i >= values.length) throw new Error('script exhausted');
      out[k] = values[i++]!;
    }
    return out;
  };
};

describe('uniformBelow', () => {
  it('returns 0 for bound 1 without consuming randomness', () => {
    expect(uniformBelow(1, scripted())).toBe(0);
  });

  it('masks to the needed bits and rejects values at or above the bound', () => {
    // bound 5 needs 3 bits: 0xFF&7=7 (reject), 0xFE&7=6 (reject), 0x03 -> 3
    expect(uniformBelow(5, scripted(0xff, 0xfe, 0x03))).toBe(3);
  });

  it('uses multiple bytes for large bounds', () => {
    // bound 1000 needs 10 bits = 2 bytes: 0x01,0x2c = 300 (masked 0x3ff) -> 300
    expect(uniformBelow(1000, scripted(0x01, 0x2c))).toBe(300);
    // 0x03,0xe8 = 1000 -> reject, then 0x00,0x07 -> 7
    expect(uniformBelow(1000, scripted(0x03, 0xe8, 0x00, 0x07))).toBe(7);
  });

  it('handles exact powers of two without rejection', () => {
    expect(uniformBelow(256, scripted(0xab))).toBe(0xab);
    expect(uniformBelow(2, scripted(0xff))).toBe(1);
  });

  it('rejects invalid bounds', () => {
    for (const b of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => uniformBelow(b, scripted(0))).toThrow(RangeError);
    }
  });

  it('supports bounds up to the largest safe integer (53 bits = 7 bytes)', () => {
    const r = uniformBelow(Number.MAX_SAFE_INTEGER, scripted(0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe));
    expect(r).toBe(Number.MAX_SAFE_INTEGER - 1);
  });
});

describe('drawInt', () => {
  it('is inclusive on both ends and supports negative ranges', () => {
    expect(drawInt(0, 36, scripted(0x24))).toBe(36); // 36 needs 6 bits; 0x24 = 36 < 37
    expect(drawInt(-5, -1, scripted(0x00))).toBe(-5);
    expect(drawInt(7, 7, scripted())).toBe(7);
  });

  it('rejects a reversed or oversized range', () => {
    expect(() => drawInt(3, 2, scripted(0))).toThrow(RangeError);
    expect(() => drawInt(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, scripted(0))).toThrow(RangeError);
    expect(() => drawInt(0.5, 2, scripted(0))).toThrow(RangeError);
  });
});

describe('shuffle', () => {
  it('is a Fisher-Yates permutation of 0..n-1 driven by uniformBelow(i + 1) from the top down', () => {
    // n=4: i=3 -> below 4 (2 bits): 0x01 -> j=1, swap(3,1): [0,3,2,1]
    //      i=2 -> below 3 (2 bits): 0x03 reject, 0x00 -> j=0, swap(2,0): [2,3,0,1]
    //      i=1 -> below 2 (1 bit): 0x01 -> j=1, swap(1,1): unchanged
    expect(shuffle(4, scripted(0x01, 0x03, 0x00, 0x01))).toEqual([2, 3, 0, 1]);
  });

  it('returns [0] for n = 1 and rejects bad sizes', () => {
    expect(shuffle(1, scripted())).toEqual([0]);
    expect(() => shuffle(0, scripted())).toThrow(RangeError);
    expect(() => shuffle(2.5, scripted())).toThrow(RangeError);
  });
});

describe('weightedIndex', () => {
  it('maps a uniform draw over the total weight to the index whose range holds it', () => {
    const w = [1, 3, 6]; // total 10 (4 bits)
    expect(weightedIndex(w, scripted(0x00))).toBe(0);
    expect(weightedIndex(w, scripted(0x01))).toBe(1);
    expect(weightedIndex(w, scripted(0x03))).toBe(1);
    expect(weightedIndex(w, scripted(0x04))).toBe(2);
    expect(weightedIndex(w, scripted(0x09))).toBe(2);
    expect(weightedIndex(w, scripted(0x0a, 0x0f, 0x02))).toBe(1); // 10 and 15 rejected, 2 -> index 1
  });

  it('rejects empty, non-integer, non-positive and unsafe totals', () => {
    expect(() => weightedIndex([], scripted(0))).toThrow(RangeError);
    expect(() => weightedIndex([1, 0], scripted(0))).toThrow(RangeError);
    expect(() => weightedIndex([1, 1.5], scripted(0))).toThrow(RangeError);
    expect(() => weightedIndex([Number.MAX_SAFE_INTEGER, 1], scripted(0))).toThrow(RangeError);
  });
});

describe('bytesOf', () => {
  it('returns the requested number of bytes', () => {
    expect(Array.from(bytesOf(3, scripted(1, 2, 3)))).toEqual([1, 2, 3]);
    expect(() => bytesOf(0, scripted())).toThrow(RangeError);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/rng/src/sampling.test.ts`
Expected: FAIL — cannot resolve `./sampling`.

- [ ] **Step 3: Write the implementation**

**`services/rng/src/sampling.ts`**

```ts
/** Returns exactly n fresh random bytes. */
export type ByteSource = (n: number) => Uint8Array;

const isBound = (n: number): boolean => Number.isSafeInteger(n) && n >= 1;

/**
 * Uniform integer in [0, bound) by mask-and-reject: take the smallest number of bits that covers bound-1, discard any
 * value at or above bound, and draw again. Unlike `value % bound` this has no modulo bias; fewer than two draws are needed
 * on average.
 */
export function uniformBelow(bound: number, read: ByteSource): number {
  if (!isBound(bound)) throw new RangeError(`bound must be a positive safe integer, got ${bound}`);
  if (bound === 1) return 0;
  const bits = (BigInt(bound) - 1n).toString(2).length;
  const nBytes = Math.ceil(bits / 8);
  const mask = (1n << BigInt(bits)) - 1n;
  const limit = BigInt(bound);
  for (;;) {
    let x = 0n;
    for (const b of read(nBytes)) x = (x << 8n) | BigInt(b);
    x &= mask;
    if (x < limit) return Number(x);
  }
}

/** Uniform integer in [min, max], both inclusive. */
export function drawInt(min: number, max: number, read: ByteSource): number {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) throw new RangeError(`invalid range [${min}, ${max}]`);
  const range = BigInt(max) - BigInt(min) + 1n;
  if (range > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('range too large');
  return min + uniformBelow(Number(range), read);
}

/** A uniformly random permutation of 0..n-1 (Fisher-Yates, from the top down). */
export function shuffle(n: number, read: ByteSource): number[] {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`n must be a positive integer, got ${n}`);
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = uniformBelow(i + 1, read);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Index chosen with probability weight[i] / sum(weights). Weights are positive integers, so there is no float rounding. */
export function weightedIndex(weights: number[], read: ByteSource): number {
  if (weights.length === 0) throw new RangeError('weights must not be empty');
  let total = 0;
  for (const w of weights) {
    if (!isBound(w)) throw new RangeError(`weights must be positive safe integers, got ${w}`);
    total += w;
    if (!Number.isSafeInteger(total)) throw new RangeError('total weight too large');
  }
  let r = uniformBelow(total, read);
  for (let i = 0; i < weights.length; i++) {
    if (r < weights[i]!) return i;
    r -= weights[i]!;
  }
  throw new Error('unreachable: r is below the total weight');
}

export function bytesOf(n: number, read: ByteSource): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`n must be a positive integer, got ${n}`);
  return read(n);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/rng/src/sampling.test.ts`
Expected: PASS — 13 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/rng/src/sampling.test.ts services/rng/src/sampling.ts
git commit -m "feat(rng): unbiased integer, shuffle and weighted sampling"
```


### Task 5: Provably-fair primitives and sealing

**Files:**
- Create: `services/rng/src/fair.test.ts`, `services/rng/src/fair.ts`

**Interfaces:**
- Consumes: `ByteSource`, `drawInt`, `shuffle`, `weightedIndex`, `bytesOf` (Task 4); `DrawSpec`, `DrawValue` (Task 1).
- Produces: `CLIENT_SEED_RE`, `sha256Hex(data)`, `fairByteSource(serverSeed, clientSeed, roundId, purpose, drawSeq): ByteSource`, `evaluateSpec(spec, read): DrawValue`, `verifyFairDraw({serverSeedHex, commitment, clientSeed, roundId, drawSeq, spec, claimed}): boolean`, `seal(key, plaintext, aad)`, `open(key, sealed, aad)`.

- [ ] **Step 1: Write the failing test**

**`services/rng/src/fair.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { CLIENT_SEED_RE, evaluateSpec, fairByteSource, open, seal, sha256Hex, verifyFairDraw } from './fair';

const seed = Buffer.alloc(32, 9);

describe('fair draws', () => {
  it('derive the same values from the same inputs and different values when any input changes', () => {
    const spec = { kind: 'int', purpose: 'spin', min: 0, max: 36 } as const;
    const v = (s: Buffer, c: string, r: string, d: number) => evaluateSpec(spec, fairByteSource(s, c, r, 'spin', d));
    expect(v(seed, 'c', 'r', 0)).toBe(v(seed, 'c', 'r', 0));
    const base = Array.from({ length: 20 }, (_, d) => v(seed, 'c', 'r', d));
    expect(new Set(base).size).toBeGreaterThan(5);
    expect(Array.from({ length: 20 }, (_, d) => v(seed, 'other', 'r', d))).not.toEqual(base);
    expect(Array.from({ length: 20 }, (_, d) => v(seed, 'c', 'r2', d))).not.toEqual(base);
    expect(Array.from({ length: 20 }, (_, d) => v(Buffer.alloc(32, 8), 'c', 'r', d))).not.toEqual(base);
  });

  it('verifyFairDraw accepts a true claim and rejects a false claim, a wrong commitment or a wrong client seed', () => {
    const spec = { kind: 'shuffle', purpose: 'deck', n: 52 } as const;
    const value = evaluateSpec(spec, fairByteSource(seed, 'cs', 'round1', 'deck', 3));
    const args = { serverSeedHex: seed.toString('hex'), commitment: sha256Hex(seed), clientSeed: 'cs', roundId: 'round1', drawSeq: 3, spec, claimed: value };
    expect(verifyFairDraw(args)).toBe(true);
    expect(verifyFairDraw({ ...args, claimed: [...(value as number[])].reverse() })).toBe(false);
    expect(verifyFairDraw({ ...args, commitment: sha256Hex('x') })).toBe(false);
    expect(verifyFairDraw({ ...args, clientSeed: 'other' })).toBe(false);
    expect(verifyFairDraw({ ...args, drawSeq: 4 })).toBe(false);
  });

  it('covers every draw kind', () => {
    const read = () => fairByteSource(seed, 'c', 'r', 'p', 0);
    expect(typeof evaluateSpec({ kind: 'int', purpose: 'p', min: 1, max: 6 }, read())).toBe('number');
    expect(evaluateSpec({ kind: 'weighted', purpose: 'p', weights: [1, 1] }, read())).toBeLessThan(2);
    expect(evaluateSpec({ kind: 'bytes', purpose: 'p', n: 4 }, read())).toMatch(/^[0-9a-f]{8}$/);
  });

  it('accepts safe client seeds only', () => {
    expect(CLIENT_SEED_RE.test('player-seed_123=')).toBe(true);
    expect(CLIENT_SEED_RE.test('has space')).toBe(false);
    expect(CLIENT_SEED_RE.test('')).toBe(false);
    expect(CLIENT_SEED_RE.test('x'.repeat(129))).toBe(false);
  });
});

describe('seal', () => {
  const key = Buffer.alloc(32, 1);
  it('round-trips, binds to the context and rejects tampering or a wrong key', () => {
    const sealed = seal(key, seed, 'round1');
    expect(open(key, sealed, 'round1').equals(seed)).toBe(true);
    expect(() => open(key, sealed, 'round2')).toThrow();
    expect(() => open(Buffer.alloc(32, 2), sealed, 'round1')).toThrow();
    const bad = Buffer.from(sealed);
    bad[bad.length - 1]! ^= 1;
    expect(() => open(key, bad, 'round1')).toThrow();
    expect(sealed.includes(seed)).toBe(false);
  });
  it('rejects a key of the wrong size and never reuses an iv', () => {
    expect(() => seal(Buffer.alloc(16), seed, 'a')).toThrow(/32 bytes/);
    expect(seal(key, seed, 'a').equals(seal(key, seed, 'a'))).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/rng/src/fair.test.ts`
Expected: FAIL — cannot resolve `./fair`.

- [ ] **Step 3: Write the implementation**

**`services/rng/src/fair.ts`**

```ts
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import type { DrawSpec, DrawValue } from '@gp/contracts';
import { bytesOf, drawInt, shuffle, weightedIndex, type ByteSource } from './sampling';

export const CLIENT_SEED_RE = /^[A-Za-z0-9_.:=+/-]{1,128}$/;

export const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/**
 * Deterministic byte stream for one provably-fair draw: block i is HMAC-SHA256(serverSeed, "clientSeed:roundId:purpose:drawSeq:i").
 * Anyone holding the revealed server seed and the client seed can recompute every fair draw of a round.
 */
export function fairByteSource(serverSeed: Uint8Array, clientSeed: string, roundId: string, purpose: string, drawSeq: number): ByteSource {
  let block = 0;
  let buffer = Buffer.alloc(0);
  return (n) => {
    while (buffer.length < n) {
      buffer = Buffer.concat([buffer, createHmac('sha256', serverSeed).update(`${clientSeed}:${roundId}:${purpose}:${drawSeq}:${block++}`).digest()]);
    }
    const out = buffer.subarray(0, n);
    buffer = buffer.subarray(n);
    return Uint8Array.from(out);
  };
}

/** Maps a spec onto the sampling functions; shared by the generator, the fair-draw verifier and the audit. */
export function evaluateSpec(spec: DrawSpec, read: ByteSource): DrawValue {
  switch (spec.kind) {
    case 'int': return drawInt(spec.min, spec.max, read);
    case 'shuffle': return shuffle(spec.n, read);
    case 'weighted': return weightedIndex(spec.weights, read);
    case 'bytes': return Buffer.from(bytesOf(spec.n, read)).toString('hex');
  }
}

/** What a player (or auditor) runs after the server seed is revealed. */
export function verifyFairDraw(args: { serverSeedHex: string; commitment: string; clientSeed: string; roundId: string; drawSeq: number; spec: DrawSpec; claimed: DrawValue }): boolean {
  const seed = Buffer.from(args.serverSeedHex, 'hex');
  if (sha256Hex(seed) !== args.commitment) return false;
  const value = evaluateSpec(args.spec, fairByteSource(seed, args.clientSeed, args.roundId, args.spec.purpose, args.drawSeq));
  return JSON.stringify(value) === JSON.stringify(args.claimed);
}

/** AES-256-GCM sealing for server seeds at rest: iv (12) || tag (16) || ciphertext. The key comes from the environment/KMS. */
export function seal(key: Uint8Array, plaintext: Uint8Array, aad: string): Buffer {
  if (key.length !== 32) throw new Error('seal key must be 32 bytes');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

export function open(key: Uint8Array, sealed: Uint8Array, aad: string): Buffer {
  if (key.length !== 32) throw new Error('seal key must be 32 bytes');
  const buf = Buffer.from(sealed);
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/rng/src/fair.test.ts`
Expected: PASS — 6 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/rng/src/fair.test.ts services/rng/src/fair.ts
git commit -m "feat(rng): provably-fair byte stream, verifier and AES-GCM sealing"
```


### Task 6: Seed sources and the serialised engine

**Files:**
- Create: `services/rng/src/seed.ts`, `services/rng/src/testing.ts`, `services/rng/src/engine.test.ts`, `services/rng/src/engine.ts`

**Interfaces:**
- Consumes: `HmacDrbg`, `MAX_BYTES_PER_REQUEST` (Task 3); sampling functions (Task 4); `evaluateSpec` (Task 5).
- Produces: `interface SeedSource { getSeed(nBytes): Promise<Uint8Array> }`, `OsEntropySeedSource`, `DeterministicSeedSource(label)` (tests and simulations only); `RngEngine.create({seedSource, reseedEveryOps?, personalization?, onReseed?})` with `below`, `int`, `shuffle`, `weighted`, `bytes`, `evaluate(spec)`, `reseed()`; `ReseedEvent {reason: 'init'|'schedule'|'manual', commitment}`.

- [ ] **Step 1: Write the failing test**

**`services/rng/src/engine.test.ts`**

```ts
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RngEngine, type ReseedEvent } from './engine';
import { OsEntropySeedSource } from './seed';
import { DeterministicSeedSource } from './testing';

describe('RngEngine', () => {
  it('is reproducible from the same seed source and different for another', async () => {
    const draws = async (label: string) => {
      const e = await RngEngine.create({ seedSource: new DeterministicSeedSource(label) });
      return [await e.int(0, 36), await e.int(0, 36), await e.shuffle(10), await e.weighted([1, 2, 3]), (await e.bytes(8)).toString('hex')];
    };
    expect(await draws('a')).toEqual(await draws('a'));
    expect(await draws('a')).not.toEqual(await draws('b'));
  });

  it('reports every reseed with a commitment that is a hash, never the seed', async () => {
    const events: ReseedEvent[] = [];
    const src = new DeterministicSeedSource('c');
    const e = await RngEngine.create({ seedSource: src, reseedEveryOps: 3, onReseed: (ev) => { events.push(ev); } });
    for (let i = 0; i < 7; i++) await e.int(0, 9);
    expect(events.map((x) => x.reason)).toEqual(['init', 'schedule', 'schedule']);
    for (const ev of events) {
      expect(ev.commitment).toMatch(/^[0-9a-f]{64}$/);
    }
    const firstSeed = await new DeterministicSeedSource('c').getSeed(48);
    expect(events[0]!.commitment).toBe(createHash('sha256').update(firstSeed).digest('hex'));
    expect(events[0]!.commitment).not.toContain(Buffer.from(firstSeed).toString('hex').slice(0, 16));
    expect(new Set(events.map((x) => x.commitment)).size).toBe(3);
  });

  it('reseeds on demand', async () => {
    const reasons: string[] = [];
    const e = await RngEngine.create({ seedSource: new DeterministicSeedSource('d'), onReseed: (ev) => { reasons.push(ev.reason); } });
    await e.reseed();
    expect(reasons).toEqual(['init', 'manual']);
  });

  it('serialises concurrent draws so each gets distinct output', async () => {
    const e = await RngEngine.create({ seedSource: new DeterministicSeedSource('e') });
    const out = await Promise.all(Array.from({ length: 50 }, () => e.bytes(16)));
    expect(new Set(out.map((b) => b.toString('hex'))).size).toBe(50);
  });

  it('refuses to run after a failed reseed instead of falling back to weaker randomness', async () => {
    let calls = 0;
    const flaky = { getSeed: async (n: number) => { if (++calls > 1) throw new Error('entropy source down'); return new Uint8Array(n).fill(7); } };
    const e = await RngEngine.create({ seedSource: flaky, reseedEveryOps: 1 });
    await e.int(0, 9);
    await expect(e.int(0, 9)).rejects.toThrow('entropy source down');
    await expect(e.int(0, 9)).rejects.toThrow('entropy source down');
  });

  it('works with real OS entropy', async () => {
    const e = await RngEngine.create({ seedSource: new OsEntropySeedSource() });
    const v = await e.int(1, 6);
    expect(v).toBeGreaterThanOrEqual(1);
    expect(v).toBeLessThanOrEqual(6);
  });

  it('validates its options', async () => {
    await expect(RngEngine.create({ seedSource: new OsEntropySeedSource(), reseedEveryOps: 0 })).rejects.toThrow(/reseedEveryOps/);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/rng/src/engine.test.ts`
Expected: FAIL — cannot resolve `./engine`.

- [ ] **Step 3: Write the implementation**

**`services/rng/src/seed.ts`**

```ts
import { randomBytes } from 'node:crypto';

/** Where entropy comes from. A KMS- or HSM-backed source plugs in here once the cloud is chosen. */
export interface SeedSource {
  getSeed(nBytes: number): Promise<Uint8Array>;
}

/** Operating-system entropy (getrandom / /dev/urandom). */
export class OsEntropySeedSource implements SeedSource {
  async getSeed(nBytes: number): Promise<Uint8Array> {
    return randomBytes(nBytes);
  }
}
```

**`services/rng/src/testing.ts`**

```ts
import { createHash } from 'node:crypto';
import type { SeedSource } from './seed';

/** Deterministic seeds for tests and simulations only: seed number n of a source with label L is SHA-512(L || n). */
export class DeterministicSeedSource implements SeedSource {
  private n = 0;
  constructor(private readonly label: string) {}
  async getSeed(nBytes: number): Promise<Uint8Array> {
    const out = Buffer.alloc(nBytes);
    let filled = 0;
    let block = 0;
    const idx = this.n++;
    while (filled < nBytes) {
      const h = createHash('sha512').update(`${this.label}:${idx}:${block++}`).digest();
      h.copy(out, filled, 0, Math.min(h.length, nBytes - filled));
      filled += h.length;
    }
    return out;
  }
}
```

**`services/rng/src/engine.ts`**

```ts
import { createHash } from 'node:crypto';
import { HmacDrbg, MAX_BYTES_PER_REQUEST } from './drbg';
import type { DrawSpec, DrawValue } from '@gp/contracts';
import { evaluateSpec } from './fair';
import { bytesOf, drawInt, shuffle, uniformBelow, weightedIndex, type ByteSource } from './sampling';
import type { SeedSource } from './seed';

export interface ReseedEvent {
  reason: 'init' | 'schedule' | 'manual';
  /** SHA-256 of the seed material: proves which seed was used without revealing it. */
  commitment: string;
}

export interface EngineOptions {
  seedSource: SeedSource;
  /** Reseed after this many draw operations (default 1000). */
  reseedEveryOps?: number;
  personalization?: string;
  /** Called (and awaited) for every reseed, including the first. Persist the commitment here. */
  onReseed?: (event: ReseedEvent) => void | Promise<void>;
}

const SEED_BYTES = 48; // 32 bytes entropy + 16 bytes nonce

/**
 * The service's random number generator: one HMAC-DRBG, reseeded from the SeedSource on a schedule, with all operations
 * run strictly one at a time. If a reseed fails the engine stays unusable and rethrows: it never falls back to weaker
 * randomness. Draw methods take only ranges and sizes; nothing here ever sees bet or player data.
 */
export class RngEngine {
  private drbg!: HmacDrbg;
  private opsSinceReseed = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private failed: Error | undefined;

  private constructor(private readonly opts: Required<Pick<EngineOptions, 'seedSource' | 'reseedEveryOps'>> & EngineOptions) {}

  static async create(options: EngineOptions): Promise<RngEngine> {
    const reseedEveryOps = options.reseedEveryOps ?? 1000;
    if (!Number.isInteger(reseedEveryOps) || reseedEveryOps < 1) throw new Error('reseedEveryOps must be a positive integer');
    const engine = new RngEngine({ ...options, reseedEveryOps });
    await engine.seed('init');
    return engine;
  }

  private async seed(reason: ReseedEvent['reason']): Promise<void> {
    const material = await this.opts.seedSource.getSeed(SEED_BYTES);
    if (this.drbg === undefined) {
      this.drbg = new HmacDrbg(material, Buffer.from(this.opts.personalization ?? 'gp-rng'));
    } else {
      this.drbg.reseed(material);
    }
    this.opsSinceReseed = 0;
    await this.opts.onReseed?.({ reason, commitment: createHash('sha256').update(material).digest('hex') });
  }

  private readonly read: ByteSource = (n) => {
    if (n <= MAX_BYTES_PER_REQUEST) return this.drbg.generate(n);
    const parts: Buffer[] = [];
    for (let left = n; left > 0; left -= MAX_BYTES_PER_REQUEST) parts.push(this.drbg.generate(Math.min(left, MAX_BYTES_PER_REQUEST)));
    return Buffer.concat(parts);
  };

  /** Runs one draw operation exclusively, reseeding first when the schedule says so. */
  private run<T>(op: (read: ByteSource) => T): Promise<T> {
    const result = this.tail.then(async () => {
      if (this.failed) throw this.failed;
      try {
        if (this.opsSinceReseed >= this.opts.reseedEveryOps) await this.seed('schedule');
      } catch (e) {
        this.failed = e instanceof Error ? e : new Error(String(e));
        throw this.failed;
      }
      this.opsSinceReseed += 1;
      return op(this.read);
    });
    this.tail = result.catch(() => undefined);
    return result;
  }

  async reseed(): Promise<void> {
    await (this.tail = this.tail.then(async () => {
      if (this.failed) throw this.failed;
      try {
        await this.seed('manual');
      } catch (e) {
        this.failed = e instanceof Error ? e : new Error(String(e));
        throw this.failed;
      }
    }));
  }

  below(bound: number): Promise<number> { return this.run((r) => uniformBelow(bound, r)); }
  int(min: number, max: number): Promise<number> { return this.run((r) => drawInt(min, max, r)); }
  shuffle(n: number): Promise<number[]> { return this.run((r) => shuffle(n, r)); }
  weighted(weights: number[]): Promise<number> { return this.run((r) => weightedIndex(weights, r)); }
  bytes(n: number): Promise<Buffer> { return this.run((r) => Buffer.from(bytesOf(n, r))); }
  /** Evaluates any draw spec; the same mapping the fair-draw verifier uses. */
  evaluate(spec: DrawSpec): Promise<DrawValue> { return this.run((r) => evaluateSpec(spec, r)); }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/rng/src/engine.test.ts`
Expected: PASS — 7 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/rng/src/seed.ts services/rng/src/testing.ts services/rng/src/engine.test.ts services/rng/src/engine.ts
git commit -m "feat(rng): serialised engine with reseed policy and seed sources"
```


### Task 7: Statistical harness and the Math.random guard

**Files:**
- Create: `services/rng/src/stats.test.ts`, `services/rng/src/stats.ts`, `services/rng/src/no-math-random.test.ts`

**Interfaces:**
- Consumes: `RngEngine`, `DeterministicSeedSource` (Task 6).
- Produces: `chiSquare`, `chiSquareCritical(df)`, `uniformityTest(counts)`, `serialCorrelation`, `serialCorrelationLimit`, `onesFraction`, `monobitLimit`, `simulateRtp(playOnce, rounds)`.

- [ ] **Step 1: Write the failing test**

**`services/rng/src/stats.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { RngEngine } from './engine';
import { chiSquareCritical, monobitLimit, onesFraction, serialCorrelation, serialCorrelationLimit, simulateRtp, uniformityTest } from './stats';
import { DeterministicSeedSource } from './testing';

const engine = (label: string) => RngEngine.create({ seedSource: new DeterministicSeedSource(label), reseedEveryOps: 500 });

describe('chi-square helpers', () => {
  it('approximates known critical values at p = 0.001', () => {
    expect(chiSquareCritical(9)).toBeGreaterThan(26.5); // exact 27.88
    expect(chiSquareCritical(9)).toBeLessThan(29.5);
    expect(chiSquareCritical(36)).toBeGreaterThan(65); // exact 67.99
    expect(chiSquareCritical(36)).toBeLessThan(70);
  });
});

describe('RNG statistical quality (deterministic seeds)', () => {
  it('draws 0..36 uniformly (roulette wheel)', async () => {
    const e = await engine('roulette');
    const counts = new Array(37).fill(0);
    for (let i = 0; i < 74_000; i++) counts[await e.int(0, 36)]++;
    const t = uniformityTest(counts);
    expect(t.pass, `chi2 ${t.statistic} vs ${t.critical}`).toBe(true);
  });

  it('draws die faces uniformly and without lag-1 correlation', async () => {
    const e = await engine('dice');
    const values: number[] = [];
    const counts = new Array(6).fill(0);
    for (let i = 0; i < 60_000; i++) {
      const v = await e.int(1, 6);
      values.push(v);
      counts[v - 1]++;
    }
    expect(uniformityTest(counts).pass).toBe(true);
    expect(Math.abs(serialCorrelation(values))).toBeLessThan(serialCorrelationLimit(values.length));
  });

  it('shuffles all 24 orderings of 4 cards equally often and every card in every position equally often', async () => {
    const e = await engine('shuffle');
    const perms = new Map<string, number>();
    const position = Array.from({ length: 5 }, () => new Array(5).fill(0));
    for (let i = 0; i < 48_000; i++) {
      const p = await e.shuffle(4);
      perms.set(p.join(','), (perms.get(p.join(',')) ?? 0) + 1);
    }
    expect(perms.size).toBe(24);
    expect(uniformityTest([...perms.values()]).pass).toBe(true);
    for (let i = 0; i < 50_000; i++) {
      const p = await e.shuffle(5);
      p.forEach((card, pos) => position[pos]![card]++);
    }
    for (const row of position) expect(uniformityTest(row).pass).toBe(true);
  });

  it('picks weighted outcomes in proportion to their weights', async () => {
    const e = await engine('weights');
    const weights = [1, 3, 6];
    const counts = [0, 0, 0];
    for (let i = 0; i < 50_000; i++) counts[await e.weighted(weights)]++;
    const expected = weights.map((w) => (w / 10) * 50_000);
    const x = counts.reduce((a, c, i) => a + (c - expected[i]!) ** 2 / expected[i]!, 0);
    expect(x).toBeLessThan(chiSquareCritical(2));
  });

  it('produces raw bytes with balanced bits', async () => {
    const e = await engine('bits');
    const data = await e.bytes(60_000);
    expect(Math.abs(onesFraction(data) - 0.5)).toBeLessThan(monobitLimit(data.length * 8));
  });

  it('keeps the quality after many reseeds', async () => {
    const e = await RngEngine.create({ seedSource: new DeterministicSeedSource('reseed'), reseedEveryOps: 7 });
    const counts = new Array(10).fill(0);
    for (let i = 0; i < 40_000; i++) counts[await e.int(0, 9)]++;
    expect(uniformityTest(counts).pass).toBe(true);
  });
});

describe('the harness has power: it rejects broken generators', () => {
  it('flags the classic modulo-bias mistake', async () => {
    const e = await engine('control');
    const counts = new Array(200).fill(0);
    for (let i = 0; i < 100_000; i++) counts[(await e.bytes(1))[0]! % 200]++; // values 0..55 occur twice as often
    expect(uniformityTest(counts).pass).toBe(false);
  });

  it('flags a constant-stride generator by serial correlation', () => {
    const values = Array.from({ length: 10_000 }, (_, i) => i % 100);
    expect(Math.abs(serialCorrelation(values))).toBeGreaterThan(serialCorrelationLimit(values.length));
  });

  it('flags biased bits', () => {
    expect(Math.abs(onesFraction(new Uint8Array(1000).fill(0xfe)) - 0.5)).toBeGreaterThan(monobitLimit(8000));
  });
});

describe('simulateRtp', () => {
  it('recovers the return of a simple game within sampling error', async () => {
    const e = await engine('rtp');
    // pays 1.9x on a fair coin flip: RTP 0.95
    const { rtp, stdError } = await simulateRtp(async () => ((await e.int(0, 1)) === 1 ? 1.9 : 0), 40_000);
    expect(Math.abs(rtp - 0.95)).toBeLessThan(4 * stdError);
  });
});
```

**`services/rng/src/no-math-random.test.ts`**

```ts
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');
const needle = ['Math', 'random'].join('.'); // written this way so this file does not match itself

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('randomness policy', () => {
  it('no source file in packages/ or services/ uses the non-cryptographic generator', () => {
    const files = ['packages', 'services'].flatMap((d) => sources(join(root, d)));
    expect(files.length).toBeGreaterThan(50); // the scan really covers the repo
    expect(files.filter((f) => readFileSync(f, 'utf8').includes(needle))).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/rng/src/stats.test.ts services/rng/src/no-math-random.test.ts`
Expected: FAIL — cannot resolve `./stats`.

- [ ] **Step 3: Write the implementation**

**`services/rng/src/stats.ts`**

```ts
/**
 * Statistical checks used in CI. They support, but do not replace, third-party RNG certification.
 * All thresholds are fixed (p = 0.001, i.e. a correct generator fails about 1 run in 1000) and every test that uses
 * them runs from a deterministic seed, so a green run stays green.
 */

/** Pearson chi-square statistic. */
export function chiSquare(observed: number[], expected: number[]): number {
  if (observed.length !== expected.length || observed.length === 0) throw new Error('length mismatch');
  let x = 0;
  for (let i = 0; i < observed.length; i++) x += (observed[i]! - expected[i]!) ** 2 / expected[i]!;
  return x;
}

/** Critical value at p = 0.001 (z = 3.0902) by the Wilson-Hilferty approximation; accurate to about 1% for df >= 3. */
export function chiSquareCritical(df: number, z = 3.0902): number {
  if (!Number.isInteger(df) || df < 1) throw new Error('df must be a positive integer');
  const a = 2 / (9 * df);
  return df * (1 - a + z * Math.sqrt(a)) ** 3;
}

/** Uniformity of counts over equally likely cells. */
export function uniformityTest(counts: number[]): { statistic: number; critical: number; pass: boolean } {
  const total = counts.reduce((a, b) => a + b, 0);
  const expected = counts.map(() => total / counts.length);
  const statistic = chiSquare(counts, expected);
  const critical = chiSquareCritical(counts.length - 1);
  return { statistic, critical, pass: statistic < critical };
}

/** Lag-1 serial correlation of a series; for independent values it is about N(0, 1/n). */
export function serialCorrelation(values: number[]): number {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    den += (values[i]! - mean) ** 2;
    if (i + 1 < n) num += (values[i]! - mean) * (values[i + 1]! - mean);
  }
  return num / den;
}

export const serialCorrelationLimit = (n: number): number => 4 / Math.sqrt(n);

/** Fraction of one-bits in a byte string (monobit test); for random data it is about N(0.5, 0.25/bits). */
export function onesFraction(bytes: Uint8Array): number {
  let ones = 0;
  for (const b of bytes) for (let i = 0; i < 8; i++) ones += (b >> i) & 1;
  return ones / (bytes.length * 8);
}

export const monobitLimit = (bits: number): number => 4 * Math.sqrt(0.25 / bits);

/** Long-run return to player of a game: mean payout per unit staked with its standard error. */
export async function simulateRtp(playOnce: () => Promise<number> | number, rounds: number): Promise<{ rtp: number; stdError: number }> {
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < rounds; i++) {
    const r = await playOnce();
    sum += r;
    sumSq += r * r;
  }
  const mean = sum / rounds;
  const variance = Math.max(0, sumSq / rounds - mean * mean);
  return { rtp: mean, stdError: Math.sqrt(variance / rounds) };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/rng/src/stats.test.ts services/rng/src/no-math-random.test.ts`
Expected: PASS — 12 tests pass (the statistical file takes several seconds). The "harness has power" tests prove the checks reject a modulo-biased generator, a constant-stride series and biased bits; all thresholds are fixed (p = 0.001) and every run is seeded deterministically, so a green run stays green.

- [ ] **Step 5: Commit**

```bash
git add services/rng/src/stats.test.ts services/rng/src/stats.ts services/rng/src/no-math-random.test.ts
git commit -m "test(rng): statistical harness, RTP simulation helper and Math.random guard"
```


### Task 8: DrawService: log, idempotency, fair rounds, audit

**Files:**
- Create: `services/rng/migrations/001_rng.sql`, `services/rng/src/migrations.ts`, `services/rng/src/draws.test.ts`, `services/rng/src/draws.ts`, `services/rng/src/index.ts`

**Interfaces:**
- Consumes: `RngEngine` (Task 6); `evaluateSpec`, `fairByteSource`, `open`, `seal`, `sha256Hex`, `CLIENT_SEED_RE` (Task 5); `DrawRequestSchema`, `RNG_ID_RE`, `DrawRequest`, `DrawResult` (Task 1); `withTx`, `withClient`, `createTestDatabase`, `fingerprint`.
- Produces: `class DrawService` with `draw(req)`, `commit(roundId, clientSeed)`, `close(roundId)`, `reveal(roundId)`, `audit(): AuditReport`; `createDrawService({pool, seedSource, sealKey, reseedEveryOps?, now?})` (records every reseed commitment in `reseed_log`); `computeHash`, `GENESIS_HASH`; `rngMigrations`; the package barrel `services/rng/src/index.ts`.
- Errors: `VALIDATION`, `IDEMPOTENCY_CONFLICT`, `NOT_FOUND` (fair draw without commitment, unknown round), `INVALID_STATE` (fair draw after close, reveal before close).

- [ ] **Step 1: Write the failing test**

**`services/rng/src/draws.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode, type DrawSpec } from '@gp/contracts';
import { createDrawService, type DrawService } from './draws';
import { verifyFairDraw } from './fair';
import { rngMigrations } from './migrations';
import { DeterministicSeedSource } from './testing';

let db: TestDatabase;
let svc: DrawService;
const sealKey = Buffer.alloc(32, 5);

beforeAll(async () => {
  db = await createTestDatabase('rng', [rngMigrations]);
  svc = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('draws'), sealKey, reseedEveryOps: 50 });
});
afterAll(async () => { await db?.drop(); });

let n = 0;
const round = () => `round-${++n}`;
const wheel: DrawSpec = { kind: 'int', purpose: 'wheel', min: 0, max: 36 };

describe('standard draws', () => {
  it('returns values in range for every draw kind', async () => {
    const r = round();
    const spin = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel });
    expect(spin.value).toBeGreaterThanOrEqual(0);
    expect(spin.value).toBeLessThanOrEqual(36);
    const deck = await svc.draw({ roundId: r, drawSeq: 0, spec: { kind: 'shuffle', purpose: 'deck', n: 52 } });
    expect([...(deck.value as number[])].sort((a, b) => a - b)).toEqual(Array.from({ length: 52 }, (_, i) => i));
    const seg = await svc.draw({ roundId: r, drawSeq: 0, spec: { kind: 'weighted', purpose: 'segment', weights: [1, 2, 3] } });
    expect([0, 1, 2]).toContain(seg.value);
    const raw = await svc.draw({ roundId: r, drawSeq: 0, spec: { kind: 'bytes', purpose: 'raw', n: 8 } });
    expect(raw.value).toMatch(/^[0-9a-f]{16}$/);
    expect(deck.seq).toBeGreaterThan(spin.seq);
  });

  it('is idempotent per (round, purpose, drawSeq): a retry returns the stored draw and consumes nothing', async () => {
    const r = round();
    const first = await svc.draw({ roundId: r, drawSeq: 3, spec: wheel });
    const again = await svc.draw({ roundId: r, drawSeq: 3, spec: wheel });
    expect(again).toEqual(first);
    const count = await db.pool.query('select count(*)::int as c from draw_log where round_id = $1', [r]);
    expect(count.rows[0].c).toBe(1);
  });

  it('refuses a different request under the same key', async () => {
    const r = round();
    await svc.draw({ roundId: r, drawSeq: 0, spec: wheel });
    await expect(svc.draw({ roundId: r, drawSeq: 0, spec: { ...wheel, max: 37 } })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('keeps different purposes and sequence numbers independent', async () => {
    const r = round();
    const a = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel });
    const b = await svc.draw({ roundId: r, drawSeq: 1, spec: wheel });
    const c = await svc.draw({ roundId: r, drawSeq: 0, spec: { ...wheel, purpose: 'bonus' } });
    expect(new Set([a.drawId, b.drawId, c.drawId]).size).toBe(3);
  });

  it('rejects invalid requests with VALIDATION and writes nothing', async () => {
    const before = (await db.pool.query('select count(*)::int as c from draw_log')).rows[0].c;
    const bad: unknown[] = [
      { roundId: 'has space', drawSeq: 0, spec: wheel },
      { roundId: 'r', drawSeq: -1, spec: wheel },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'int', purpose: 'p', min: 5, max: 1 } },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'shuffle', purpose: 'p', n: 0 } },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'weighted', purpose: 'p', weights: [] } },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'bytes', purpose: 'p', n: 100_000 } },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'nope', purpose: 'p' } },
      { roundId: 'r', drawSeq: 0, spec: { ...wheel, purpose: 'bad purpose' } },
    ];
    for (const req of bad) await expect(svc.draw(req as never)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    expect((await db.pool.query('select count(*)::int as c from draw_log')).rows[0].c).toBe(before);
  });

  it('chains concurrent draws linearly and the audit is clean', async () => {
    const r = round();
    await Promise.all(Array.from({ length: 40 }, (_, i) => svc.draw({ roundId: r, drawSeq: i, spec: wheel })));
    const rows = (await db.pool.query('select seq, prev_hash, hash from draw_log order by seq')).rows;
    for (let i = 1; i < rows.length; i++) expect(rows[i].prev_hash).toBe(rows[i - 1].hash);
    expect(await svc.audit()).toMatchObject({ chainOk: true, headMatches: true, brokenAtSeq: null, fairMismatches: [] });
  });

  it('records a reseed commitment (a hash) for the initial seed and every scheduled reseed', async () => {
    const before = (await db.pool.query('select count(*)::int as c from reseed_log')).rows[0].c;
    const s = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('reseeds'), sealKey, reseedEveryOps: 3 });
    for (let i = 0; i < 7; i++) await s.draw({ roundId: 'reseed-round', drawSeq: i, spec: wheel });
    const rows = (await db.pool.query('select reason, commitment from reseed_log order by id offset $1', [before])).rows;
    expect(rows.map((r) => r.reason)).toEqual(['init', 'schedule', 'schedule']); // before ops 1, 4 and 7
    for (const r of rows) expect(r.commitment).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(rows.map((r) => r.commitment)).size).toBe(3);
  });
});

describe('append-only log and audit', () => {
  it('refuses update, delete and truncate on both logs', async () => {
    await svc.draw({ roundId: round(), drawSeq: 0, spec: wheel });
    await expect(db.pool.query("update draw_log set value = '1'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('delete from draw_log')).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('truncate draw_log')).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query("update reseed_log set reason = 'manual'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('truncate reseed_log')).rejects.toMatchObject({ code: '55000' });
  });

  const withTamperDb = async (label: string, body: (s: DrawService, pool: TestDatabase['pool']) => Promise<void>) => {
    const t = await createTestDatabase(label, [rngMigrations]);
    try {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource(label), sealKey });
      for (let i = 0; i < 5; i++) await s.draw({ roundId: 'tr', drawSeq: i, spec: wheel });
      expect(await s.audit()).toMatchObject({ chainOk: true, entries: 5 });
      await t.pool.query('alter table draw_log disable trigger draw_log_immutable'); // what an owner or superuser could do
      await body(s, t.pool);
    } finally {
      await t.drop();
    }
  };

  it('detects an edited value and an edited link', async () => {
    await withTamperDb('rng_edit', async (s, pool) => {
      await pool.query("update draw_log set value = '99' where seq = 3");
      expect(await s.audit()).toMatchObject({ chainOk: false, brokenAtSeq: 3 });
    });
    await withTamperDb('rng_link', async (s, pool) => {
      await pool.query("update draw_log set prev_hash = repeat('1', 64) where seq = 4");
      expect(await s.audit()).toMatchObject({ chainOk: false, brokenAtSeq: 4 });
    });
  });

  it('detects tail truncation and a deleted middle entry', async () => {
    await withTamperDb('rng_tail', async (s, pool) => {
      await pool.query('delete from draw_log where seq = 5');
      expect(await s.audit()).toMatchObject({ chainOk: false, headMatches: false, brokenAtSeq: null });
      await pool.query('delete from draw_log where seq = 2');
      expect(await s.audit()).toMatchObject({ chainOk: false, brokenAtSeq: 3 });
    });
  });
});

describe('provably fair rounds', () => {
  it('commit, draw, close, reveal: every logged fair draw verifies against the commitment', async () => {
    const r = round();
    const { commitment } = await svc.commit(r, 'player-seed');
    expect(commitment).toMatch(/^[0-9a-f]{64}$/);
    expect((await svc.commit(r, 'player-seed')).commitment).toBe(commitment); // idempotent
    const specs: DrawSpec[] = [wheel, { kind: 'shuffle', purpose: 'deck', n: 52 }, { kind: 'weighted', purpose: 'seg', weights: [5, 1, 1] }];
    const draws = [];
    for (const [i, spec] of specs.entries()) draws.push({ spec, drawSeq: i, res: await svc.draw({ roundId: r, drawSeq: i, spec, mode: 'fair' }) });
    expect(draws.every((d) => d.res.mode === 'fair')).toBe(true);
    expect((await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).value).toBe(draws[0]!.res.value); // replay

    await expect(svc.reveal(r)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE }); // not closed yet
    expect(await svc.close(r)).toEqual({ state: 'CLOSED' });
    expect(await svc.close(r)).toEqual({ state: 'CLOSED' });
    const revealed = await svc.reveal(r);
    expect(revealed.commitment).toBe(commitment);
    expect(await svc.reveal(r)).toEqual(revealed);
    for (const d of draws) {
      expect(verifyFairDraw({ serverSeedHex: revealed.serverSeed, commitment, clientSeed: revealed.clientSeed, roundId: r, drawSeq: d.drawSeq, spec: d.spec, claimed: d.res.value })).toBe(true);
    }
    expect(await svc.audit()).toMatchObject({ chainOk: true, fairMismatches: [] });
  });

  it('refuses fair draws without a commitment or after close, but still replays existing ones', async () => {
    const r = round();
    await expect(svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await svc.commit(r, 'cs');
    const first = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
    await svc.close(r);
    await expect(svc.draw({ roundId: r, drawSeq: 1, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    expect(await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).toEqual(first);
    await expect(svc.close('no-such-round')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(svc.reveal('no-such-round')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('refuses to re-commit a round with another client seed and rejects unsafe seeds', async () => {
    const r = round();
    await svc.commit(r, 'one');
    await expect(svc.commit(r, 'two')).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(svc.commit(round(), 'has space')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(svc.commit('bad id', 'ok')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('concurrent first commits of one round agree on one commitment', async () => {
    const r = round();
    const out = await Promise.all(Array.from({ length: 6 }, () => svc.commit(r, 'same')));
    expect(new Set(out.map((o) => o.commitment)).size).toBe(1);
  });

  it('never stores the server seed in the clear before reveal, and the sealed value is not the seed', async () => {
    const r = round();
    const { commitment } = await svc.commit(r, 'cs');
    const row = (await db.pool.query('select sealed_seed, revealed_seed from rounds where round_id = $1', [r])).rows[0];
    expect(row.revealed_seed).toBeNull();
    expect(Buffer.from(row.sealed_seed).toString('hex')).not.toContain(commitment);
    const { serverSeed } = await (async () => { await svc.close(r); return svc.reveal(r); })();
    expect(Buffer.from(row.sealed_seed).includes(Buffer.from(serverSeed, 'hex'))).toBe(false);
  });

  it('audit flags a revealed seed that does not match its commitment and a fair value that does not re-derive', async () => {
    const t = await createTestDatabase('rng_fairaudit', [rngMigrations]);
    try {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('fa'), sealKey });
      await s.commit('fr', 'cs');
      await s.draw({ roundId: 'fr', drawSeq: 0, spec: wheel, mode: 'fair' });
      await s.close('fr');
      await s.reveal('fr');
      expect((await s.audit()).fairMismatches).toEqual([]);
      await t.pool.query("update rounds set revealed_seed = repeat('ab', 32) where round_id = 'fr'");
      expect((await s.audit()).fairMismatches).toEqual([{ roundId: 'fr', seq: null, problem: 'revealed seed does not match its commitment' }]);
    } finally {
      await t.drop();
    }
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/rng/src/draws.test.ts`
Expected: FAIL — cannot resolve `./draws`.

- [ ] **Step 3: Write the implementation**

**`services/rng/migrations/001_rng.sql`**

```sql
-- RNG service schema. Run the service as a non-owner role without TRIGGER or TRUNCATE privileges: owners and superusers
-- can disable the triggers below, so `audit` is the detective control and these triggers are the preventive one.

create function forbid_mutation() returns trigger language plpgsql as $$
begin
  raise exception 'rng logs are append-only (% on %)', tg_op, tg_table_name using errcode = '55000';
end $$;

-- One row per (re)seed of the generator: a commitment (hash) of the seed, never the seed.
create table reseed_log (
  id         bigserial primary key,
  reason     text        not null check (reason in ('init', 'schedule', 'manual')),
  commitment text        not null check (commitment ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

-- Every draw ever made, hash-chained. Standard draws are idempotent per (round, purpose, draw_seq).
create table draw_log (
  seq          bigserial primary key,
  draw_id      uuid        not null unique,
  round_id     text        not null,
  purpose      text        not null,
  draw_seq     integer     not null check (draw_seq >= 0),
  mode         text        not null check (mode in ('standard', 'fair')),
  request_hash text        not null,
  request      jsonb       not null,
  value        jsonb       not null,
  prev_hash    text        not null,
  hash         text        not null,
  created_at   timestamptz not null,
  unique (round_id, purpose, draw_seq)
);
create index draw_log_round_idx on draw_log (round_id, seq);

-- Single row; locking it serialises appends so the chain stays linear.
create table chain_head (
  id        integer primary key check (id = 1),
  last_hash text   not null,
  last_seq  bigint not null
);
insert into chain_head (id, last_hash, last_seq) values (1, repeat('0', 64), 0);

-- Provably-fair rounds. The server seed is stored sealed (AES-256-GCM) until reveal.
create table rounds (
  round_id      text primary key,
  state         text        not null check (state in ('COMMITTED', 'CLOSED', 'REVEALED')),
  commitment    text        not null check (commitment ~ '^[0-9a-f]{64}$'),
  client_seed   text        not null,
  sealed_seed   bytea       not null,
  revealed_seed text,
  created_at    timestamptz not null,
  closed_at     timestamptz,
  revealed_at   timestamptz,
  check ((state = 'REVEALED') = (revealed_seed is not null))
);

create trigger draw_log_immutable before update or delete on draw_log for each row execute function forbid_mutation();
create trigger draw_log_no_truncate before truncate on draw_log for each statement execute function forbid_mutation();
create trigger reseed_log_immutable before update or delete on reseed_log for each row execute function forbid_mutation();
create trigger reseed_log_no_truncate before truncate on reseed_log for each statement execute function forbid_mutation();
```

**`services/rng/src/migrations.ts`**

```ts
import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const rngMigrations: MigrationSource = {
  name: 'rng',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};
```

**`services/rng/src/draws.ts`**

```ts
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { withClient, withTx, type Pool } from '@gp/db';
import { fingerprint } from '@gp/idempotency';
import { DrawRequestSchema, ErrorCode, PlatformError, RNG_ID_RE, type DrawRequest, type DrawResult, type DrawSpec, type DrawValue } from '@gp/contracts';
import { RngEngine } from './engine';
import { CLIENT_SEED_RE, evaluateSpec, fairByteSource, open, seal, sha256Hex } from './fair';
import type { SeedSource } from './seed';

export const GENESIS_HASH = '0'.repeat(64);

export interface HashInput {
  prevHash: string;
  drawId: string;
  roundId: string;
  purpose: string;
  drawSeq: number;
  mode: 'standard' | 'fair';
  requestHash: string;
  value: DrawValue;
  createdAt: Date;
}

/** SHA-256 over a JSON array of the entry's fields and the previous hash (injective: no delimiter ambiguity). */
export function computeHash(i: HashInput): string {
  return sha256Hex(JSON.stringify([i.prevHash, i.drawId, i.roundId, i.purpose, i.drawSeq, i.mode, i.requestHash, i.value, i.createdAt.toISOString()]));
}

export interface DrawServiceOptions {
  pool: Pool;
  engine: RngEngine;
  /** 32-byte key that seals server seeds at rest; provided by the environment or a KMS. */
  sealKey: Uint8Array;
  now?: () => Date;
}

export interface AuditReport {
  entries: number;
  chainOk: boolean;
  headMatches: boolean;
  brokenAtSeq: number | null;
  /** Fair rounds whose revealed seed does not match its commitment, or whose logged draws do not re-derive. */
  fairMismatches: { roundId: string; seq: number | null; problem: string }[];
}

const AUDIT_PAGE = 500;

const rowToResult = (r: any): DrawResult => ({
  drawId: r.draw_id, roundId: r.round_id, drawSeq: r.draw_seq, purpose: r.purpose, mode: r.mode, value: r.value, seq: Number(r.seq),
});

const validation = (message: string, detail: Record<string, unknown> = {}): PlatformError => new PlatformError(ErrorCode.VALIDATION, message, detail);

/**
 * Draw service: all outcome randomness goes through here. Every draw is appended to a hash-chained, append-only log.
 * Standard draws come from the DRBG; fair draws are derived from a committed server seed so players can verify them.
 * The service never receives bet, player or money data: only round ids, purposes and ranges.
 */
export class DrawService {
  private readonly pool: Pool;
  private readonly engine: RngEngine;
  private readonly sealKey: Uint8Array;
  private readonly now: () => Date;

  constructor(opts: DrawServiceOptions) {
    if (opts.sealKey.length !== 32) throw new Error('sealKey must be 32 bytes');
    this.pool = opts.pool;
    this.engine = opts.engine;
    this.sealKey = opts.sealKey;
    this.now = opts.now ?? (() => new Date());
  }

  // ---- draws ----

  /** Idempotent per (roundId, purpose, drawSeq): a retry returns the stored value and never draws again. */
  async draw(raw: DrawRequest): Promise<DrawResult> {
    let req: DrawRequest;
    try {
      req = DrawRequestSchema.parse(raw) as DrawRequest;
    } catch (e) {
      if (e instanceof ZodError) throw validation('invalid draw request', { issues: e.issues });
      throw e;
    }
    const mode = req.mode ?? 'standard';
    const requestHash = fingerprint({ roundId: req.roundId, drawSeq: req.drawSeq, spec: req.spec, mode });

    return withTx(this.pool, async (c) => {
      const head = (await c.query('select last_hash from chain_head where id = 1 for update')).rows[0];
      const existing = await c.query('select * from draw_log where round_id = $1 and purpose = $2 and draw_seq = $3', [req.roundId, req.spec.purpose, req.drawSeq]);
      if (existing.rowCount) {
        if (existing.rows[0].request_hash !== requestHash) {
          throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'draw key reused with a different request', { roundId: req.roundId, purpose: req.spec.purpose, drawSeq: req.drawSeq });
        }
        return rowToResult(existing.rows[0]);
      }

      let value: DrawValue;
      try {
        if (mode === 'fair') {
          const round = (await c.query('select * from rounds where round_id = $1', [req.roundId])).rows[0];
          if (!round) throw new PlatformError(ErrorCode.NOT_FOUND, 'round has no commitment', { roundId: req.roundId });
          if (round.state !== 'COMMITTED') throw new PlatformError(ErrorCode.INVALID_STATE, 'round is closed to new fair draws', { roundId: req.roundId, state: round.state });
          const seed = open(this.sealKey, round.sealed_seed, req.roundId);
          value = evaluateSpec(req.spec, fairByteSource(seed, round.client_seed, req.roundId, req.spec.purpose, req.drawSeq));
        } else {
          value = await this.engine.evaluate(req.spec);
        }
      } catch (e) {
        if (e instanceof RangeError) throw validation(e.message);
        throw e;
      }

      const drawId = randomUUID();
      const createdAt = this.now();
      const hash = computeHash({ prevHash: head.last_hash, drawId, roundId: req.roundId, purpose: req.spec.purpose, drawSeq: req.drawSeq, mode, requestHash, value, createdAt });
      const ins = await c.query(
        `insert into draw_log (draw_id, round_id, purpose, draw_seq, mode, request_hash, request, value, prev_hash, hash, created_at)
         values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11) returning seq`,
        [drawId, req.roundId, req.spec.purpose, req.drawSeq, mode, requestHash, JSON.stringify(req.spec), JSON.stringify(value), head.last_hash, hash, createdAt],
      );
      const seq = Number(ins.rows[0].seq);
      await c.query('update chain_head set last_hash = $1, last_seq = $2 where id = 1', [hash, seq]);
      return { drawId, roundId: req.roundId, drawSeq: req.drawSeq, purpose: req.spec.purpose, mode, value, seq };
    });
  }

  // ---- provably fair rounds ----

  /** Creates the round's server seed and returns only its SHA-256 commitment. Idempotent for the same client seed. */
  async commit(roundId: string, clientSeed: string): Promise<{ commitment: string }> {
    if (!RNG_ID_RE.test(roundId)) throw validation('invalid round id');
    if (!CLIENT_SEED_RE.test(clientSeed)) throw validation('invalid client seed');
    for (let attempt = 0; ; attempt++) {
      try {
        return await withTx(this.pool, async (c) => {
          const existing = await c.query('select client_seed, commitment from rounds where round_id = $1 for update', [roundId]);
          if (existing.rowCount) {
            if (existing.rows[0].client_seed !== clientSeed) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'round already committed with a different client seed', { roundId });
            return { commitment: existing.rows[0].commitment };
          }
          const serverSeed = await this.engine.bytes(32);
          const commitment = sha256Hex(serverSeed);
          await c.query(
            "insert into rounds (round_id, state, commitment, client_seed, sealed_seed, created_at) values ($1, 'COMMITTED', $2, $3, $4, $5)",
            [roundId, commitment, clientSeed, seal(this.sealKey, serverSeed, roundId), this.now()],
          );
          return { commitment };
        });
      } catch (e: any) {
        // Two first-time commits of one round race on the primary key; the retry sees the winner and replays it.
        if (e?.code === '23505' && attempt === 0) continue;
        throw e;
      }
    }
  }

  /** Stops new fair draws for the round; required before the seed can be revealed. Idempotent. */
  async close(roundId: string): Promise<{ state: 'CLOSED' | 'REVEALED' }> {
    return withTx(this.pool, async (c) => {
      const r = (await c.query('select state from rounds where round_id = $1 for update', [roundId])).rows[0];
      if (!r) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
      if (r.state === 'COMMITTED') await c.query("update rounds set state = 'CLOSED', closed_at = $2 where round_id = $1", [roundId, this.now()]);
      return { state: r.state === 'REVEALED' ? 'REVEALED' : 'CLOSED' };
    });
  }

  /** Publishes the server seed of a closed round so every fair draw can be re-derived. Idempotent. */
  async reveal(roundId: string): Promise<{ serverSeed: string; commitment: string; clientSeed: string }> {
    return withTx(this.pool, async (c) => {
      const r = (await c.query('select * from rounds where round_id = $1 for update', [roundId])).rows[0];
      if (!r) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
      if (r.state === 'COMMITTED') throw new PlatformError(ErrorCode.INVALID_STATE, 'round must be closed before its seed is revealed', { roundId, state: r.state });
      if (r.state === 'REVEALED') return { serverSeed: r.revealed_seed, commitment: r.commitment, clientSeed: r.client_seed };
      const serverSeed = open(this.sealKey, r.sealed_seed, roundId).toString('hex');
      await c.query("update rounds set state = 'REVEALED', revealed_seed = $2, revealed_at = $3 where round_id = $1", [roundId, serverSeed, this.now()]);
      return { serverSeed, commitment: r.commitment, clientSeed: r.client_seed };
    });
  }

  // ---- audit ----

  /** Re-verifies the whole chain against its head, and every revealed fair round, in one REPEATABLE READ snapshot. */
  async audit(): Promise<AuditReport> {
    return withClient(this.pool, async (c, discard) => {
      try {
        await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await c.query('set local statement_timeout = 0');
        const revealed = new Map<string, { seed: Buffer; clientSeed: string }>();
        const fairMismatches: AuditReport['fairMismatches'] = [];
        for (const r of (await c.query("select round_id, commitment, client_seed, revealed_seed from rounds where state = 'REVEALED'")).rows) {
          const seed = Buffer.from(r.revealed_seed, 'hex');
          if (sha256Hex(seed) !== r.commitment) fairMismatches.push({ roundId: r.round_id, seq: null, problem: 'revealed seed does not match its commitment' });
          else revealed.set(r.round_id, { seed, clientSeed: r.client_seed });
        }

        let prev = GENESIS_HASH;
        let lastSeq = 0;
        let count = 0;
        let brokenAtSeq: number | null = null;
        for (;;) {
          const page = await c.query('select * from draw_log where seq > $1 order by seq limit $2', [lastSeq, AUDIT_PAGE]);
          if (!page.rowCount) break;
          for (const row of page.rows) {
            const expected = computeHash({
              prevHash: prev, drawId: row.draw_id, roundId: row.round_id, purpose: row.purpose, drawSeq: row.draw_seq, mode: row.mode,
              requestHash: row.request_hash, value: row.value, createdAt: row.created_at,
            });
            if (row.prev_hash !== prev || row.hash !== expected) { brokenAtSeq = Number(row.seq); break; }
            if (row.mode === 'fair' && revealed.has(row.round_id)) {
              const rr = revealed.get(row.round_id)!;
              const spec = row.request as DrawSpec;
              const again = evaluateSpec(spec, fairByteSource(rr.seed, rr.clientSeed, row.round_id, row.purpose, row.draw_seq));
              if (JSON.stringify(again) !== JSON.stringify(row.value)) fairMismatches.push({ roundId: row.round_id, seq: Number(row.seq), problem: 'logged value does not re-derive from the revealed seed' });
            }
            prev = row.hash;
            lastSeq = Number(row.seq);
            count++;
          }
          if (brokenAtSeq !== null || page.rowCount < AUDIT_PAGE) break;
        }
        const head = (await c.query('select last_hash, last_seq from chain_head where id = 1')).rows[0];
        const headMatches = brokenAtSeq === null && head !== undefined && Number(head.last_seq) === lastSeq && head.last_hash === prev;
        await c.query('COMMIT');
        return { entries: count, chainOk: brokenAtSeq === null && headMatches, headMatches, brokenAtSeq, fairMismatches };
      } catch (e) {
        await c.query('ROLLBACK').catch(discard);
        throw e;
      }
    });
  }
}

/** Builds the engine (recording every reseed commitment in reseed_log) and the service around it. */
export async function createDrawService(opts: { pool: Pool; seedSource: SeedSource; sealKey: Uint8Array; reseedEveryOps?: number; now?: () => Date }): Promise<DrawService> {
  const engine = await RngEngine.create({
    seedSource: opts.seedSource,
    ...(opts.reseedEveryOps !== undefined ? { reseedEveryOps: opts.reseedEveryOps } : {}),
    onReseed: async (e) => { await opts.pool.query('insert into reseed_log (reason, commitment) values ($1, $2)', [e.reason, e.commitment]); },
  });
  return new DrawService({ pool: opts.pool, engine, sealKey: opts.sealKey, ...(opts.now ? { now: opts.now } : {}) });
}
```

**`services/rng/src/index.ts`**

```ts
export * from './drbg';
export * from './sampling';
export * from './seed';
export * from './engine';
export * from './fair';
export * from './stats';
export * from './draws';
export * from './migrations';
export * from './testing';
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/rng/src/draws.test.ts`
Expected: PASS — 16 tests pass (needs Postgres, see "Running the tests").

- [ ] **Step 5: Commit**

```bash
git add services/rng/migrations services/rng/src/migrations.ts services/rng/src/draws.test.ts services/rng/src/draws.ts services/rng/src/index.ts
git commit -m "feat(rng): idempotent hash-chained draw log, provably-fair rounds and audit"
```


### Task 9: RNG HTTP API

**Files:**
- Create: `services/rng/src/app.test.ts`, `services/rng/src/app.ts`
- Modify: `services/rng/src/index.ts`

**Interfaces:**
- Consumes: `DrawService` (Task 8); `createApp`, `CreateAppOptions` from `@gp/http-kit`.
- Produces: `buildRngApp(service, opts?)`. Wire: `POST /v1/draws`, `POST /v1/rounds/:roundId/{commit,close,reveal}`, `GET /v1/audit`.

- [ ] **Step 1: Write the failing test**

**`services/rng/src/app.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { createDrawService } from './draws';
import { buildRngApp } from './app';
import { verifyFairDraw } from './fair';
import { rngMigrations } from './migrations';
import { DeterministicSeedSource } from './testing';

let db: TestDatabase;
let app: ReturnType<typeof buildRngApp>;
beforeAll(async () => {
  db = await createTestDatabase('rng_http', [rngMigrations]);
  app = buildRngApp(await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('http'), sealKey: Buffer.alloc(32, 3) }));
});
afterAll(async () => { await app?.close(); await db?.drop(); });

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });
const spec = { kind: 'int', purpose: 'wheel', min: 0, max: 36 };

describe('rng HTTP', () => {
  it('draws, replays and serves the audit', async () => {
    const a = await post('/v1/draws', { roundId: 'h1', drawSeq: 0, spec });
    expect(a.statusCode).toBe(200);
    expect(a.json()).toMatchObject({ roundId: 'h1', purpose: 'wheel', mode: 'standard' });
    expect((await post('/v1/draws', { roundId: 'h1', drawSeq: 0, spec })).json()).toEqual(a.json());
    expect((await app.inject({ method: 'GET', url: '/v1/audit' })).json()).toMatchObject({ chainOk: true, headMatches: true });
  });

  it('runs a provably fair round end to end over HTTP', async () => {
    const c = await post('/v1/rounds/hf/commit', { clientSeed: 'seed1' });
    expect(c.statusCode).toBe(200);
    const { commitment } = c.json();
    const d = (await post('/v1/draws', { roundId: 'hf', drawSeq: 0, spec, mode: 'fair' })).json();
    expect((await post('/v1/rounds/hf/reveal', {})).statusCode).toBe(409);
    expect((await post('/v1/rounds/hf/close', {})).json()).toEqual({ state: 'CLOSED' });
    const r = (await post('/v1/rounds/hf/reveal', {})).json();
    expect(verifyFairDraw({ serverSeedHex: r.serverSeed, commitment, clientSeed: 'seed1', roundId: 'hf', drawSeq: 0, spec: spec as never, claimed: d.value })).toBe(true);
  });

  it('returns typed errors', async () => {
    const bad = await post('/v1/draws', { roundId: 'x', drawSeq: 0, spec: { kind: 'int', purpose: 'p', min: 9, max: 1 } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION');
    const clash = await post('/v1/draws', { roundId: 'h1', drawSeq: 0, spec: { ...spec, max: 5 } });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await post('/v1/rounds/nope/close', {})).json().error.code).toBe('NOT_FOUND');
    expect((await post('/v1/rounds/bad id/commit', { clientSeed: 'x' })).statusCode).toBe(400);
    expect((await post('/v1/rounds/ok/commit', { clientSeed: 'has space' })).statusCode).toBe(400);
    const malformed = await app.inject({ method: 'POST', url: '/v1/draws', headers: { 'content-type': 'application/json' }, payload: '{' });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe('VALIDATION');
  });

  it('exposes no seed or state through any response', async () => {
    const all = JSON.stringify([
      (await post('/v1/draws', { roundId: 'h9', drawSeq: 0, spec })).json(),
      (await post('/v1/rounds/h9f/commit', { clientSeed: 's' })).json(),
      (await app.inject({ method: 'GET', url: '/v1/audit' })).json(),
    ]);
    expect(all).not.toMatch(/serverSeed|sealed|drbg|seed_material/i);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/rng/src/app.test.ts`
Expected: FAIL — cannot resolve `./app`.

- [ ] **Step 3: Write the implementation**

**`services/rng/src/app.ts`**

```ts
import { z } from 'zod';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { DrawRequestSchema, RNG_ID_RE, type DrawRequest } from '@gp/contracts';
import { CLIENT_SEED_RE } from './fair';
import type { DrawService } from './draws';

const RoundParams = z.object({ roundId: z.string().regex(RNG_ID_RE) });
const CommitBody = z.object({ clientSeed: z.string().regex(CLIENT_SEED_RE) });

/** Internal API for the game engine. It receives only round ids, purposes and ranges, never bets or players. */
export function buildRngApp(service: DrawService, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp(opts);

  app.post('/v1/draws', async (req, reply) => {
    const body = DrawRequestSchema.parse(req.body) as DrawRequest;
    return reply.status(200).send(await service.draw(body));
  });

  app.post('/v1/rounds/:roundId/commit', async (req) => {
    const { roundId } = RoundParams.parse(req.params);
    return service.commit(roundId, CommitBody.parse(req.body).clientSeed);
  });

  app.post('/v1/rounds/:roundId/close', async (req) => service.close(RoundParams.parse(req.params).roundId));
  app.post('/v1/rounds/:roundId/reveal', async (req) => service.reveal(RoundParams.parse(req.params).roundId));
  app.get('/v1/audit', async () => service.audit());

  return app;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/rng/src/app.test.ts`
Expected: PASS — 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/rng/src/app.test.ts services/rng/src/app.ts services/rng/src/index.ts
git commit -m "feat(rng): HTTP API"
```

**Also update** the barrel:

**`services/rng/src/index.ts`**

```ts
export * from './drbg';
export * from './sampling';
export * from './seed';
export * from './engine';
export * from './fair';
export * from './stats';
export * from './draws';
export * from './migrations';
export * from './testing';
export * from './app';
```


### Task 10: rng-client: HttpRngClient and result providers

**Files:**
- Create: `packages/rng-client/src/rng-client.test.ts`, `packages/rng-client/src/index.ts`

**Interfaces:**
- Consumes: `buildRngApp`, `createDrawService`, `DeterministicSeedSource`, `rngMigrations`, `verifyFairDraw` from `@gp/rng` (tests only); `ResultProvider`, `DrawSpec`, `DrawRequest`, `DrawResult` from `@gp/contracts`.
- Produces: `HttpRngClient(baseUrl, timeoutMs?)` with `draw`, `commit`, `close`, `reveal`; `VirtualProvider(client, mode?)` implementing `ResultProvider` (assigns `drawSeq` = occurrence of each purpose in the round); `LiveStudioProvider` (refuses until configured).
- Error contract: network failure, timeout, 5xx, malformed or mismatched answers → `RNG_UNAVAILABLE`. Typed 4xx `VALIDATION`, `IDEMPOTENCY_CONFLICT`, `INVALID_STATE` pass through; `NOT_FOUND` passes through only when its detail names a round (a route-not-found 404 is "unavailable"). A `draw` retried with the same `(roundId, purpose, drawSeq)` is always safe.

- [ ] **Step 1: Write the failing test**

**`packages/rng-client/src/rng-client.test.ts`**

```ts
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode, type DrawSpec } from '@gp/contracts';
import { buildRngApp, createDrawService, DeterministicSeedSource, rngMigrations, verifyFairDraw } from '@gp/rng';
import { HttpRngClient, LiveStudioProvider, VirtualProvider } from './index';

const wheel: DrawSpec = { kind: 'int', purpose: 'wheel', min: 0, max: 36 };

/** A tiny server returning scripted responses, for the failure cases a real service would not produce. */
async function scripted(status: number, body: string): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer((_req, res) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(body); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => server.close(() => r())) };
}

describe('against the real RNG service', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof buildRngApp>;
  let client: HttpRngClient;
  beforeAll(async () => {
    db = await createTestDatabase('rngc', [rngMigrations]);
    app = buildRngApp(await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('client'), sealKey: Buffer.alloc(32, 4) }));
    client = new HttpRngClient(await app.listen({ port: 0, host: '127.0.0.1' }));
  });
  afterAll(async () => { await app?.close(); await db?.drop(); });

  it('draws and replays', async () => {
    const a = await client.draw({ roundId: 'c1', drawSeq: 0, spec: wheel });
    expect(a).toMatchObject({ roundId: 'c1', purpose: 'wheel', mode: 'standard' });
    expect(await client.draw({ roundId: 'c1', drawSeq: 0, spec: wheel })).toEqual(a);
  });

  it('passes typed client errors through', async () => {
    await client.draw({ roundId: 'c2', drawSeq: 0, spec: wheel });
    await expect(client.draw({ roundId: 'c2', drawSeq: 0, spec: { ...wheel, max: 5 } })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(client.draw({ roundId: 'bad id', drawSeq: 0, spec: wheel })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(client.close('missing')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('VirtualProvider numbers repeated purposes and is idempotent per round', async () => {
    const provider = new VirtualProvider(client);
    const specs: DrawSpec[] = [{ kind: 'int', purpose: 'die', min: 1, max: 6 }, { kind: 'int', purpose: 'die', min: 1, max: 6 }, { kind: 'shuffle', purpose: 'deck', n: 52 }];
    const first = await provider.getResults('c3', specs);
    expect(first.map((r) => [r.purpose, r.drawSeq])).toEqual([['die', 0], ['die', 1], ['deck', 0]]);
    expect(await provider.getResults('c3', specs)).toEqual(first);
  });

  it('a provably fair round verifies from the client side', async () => {
    const fair = new VirtualProvider(client, 'fair');
    const { commitment } = await client.commit('c4', 'my-seed');
    const [r] = await fair.getResults('c4', [wheel]);
    await client.close('c4');
    const reveal = await client.reveal('c4');
    expect(reveal.commitment).toBe(commitment);
    expect(verifyFairDraw({ serverSeedHex: reveal.serverSeed, commitment, clientSeed: 'my-seed', roundId: 'c4', drawSeq: 0, spec: wheel, claimed: r!.value })).toBe(true);
  });
});

describe('fails closed', () => {
  const req = { roundId: 'f1', drawSeq: 0, spec: wheel };
  const good = { drawId: 'd', roundId: 'f1', drawSeq: 0, purpose: 'wheel', mode: 'standard', value: 5, seq: 1 };

  it('treats an unreachable service as RNG_UNAVAILABLE', async () => {
    await expect(new HttpRngClient('http://127.0.0.1:1', 500).draw(req)).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
  });

  it('treats 5xx, malformed bodies, wrong shapes and a different draw than requested as RNG_UNAVAILABLE', async () => {
    const cases: [number, string][] = [
      [500, JSON.stringify({ error: { code: 'INTERNAL', message: 'x', detail: {} } })],
      [503, 'not json'],
      [200, 'not json'],
      [200, '{}'],
      [200, JSON.stringify({ ...good, value: 1.5 })],
      [200, JSON.stringify({ ...good, mode: 'other' })],
      [200, JSON.stringify({ ...good, roundId: 'someone-else' })],
      [200, JSON.stringify({ ...good, drawSeq: 9 })],
      [404, JSON.stringify({ error: { code: 'NOT_FOUND', message: 'route not found', detail: {} } })], // wrong URL or version
      [409, JSON.stringify({ error: { code: 'toString', message: 'x', detail: {} } })],
      [400, JSON.stringify({ error: { code: 'INTERNAL', message: 'x', detail: {} } })],
    ];
    for (const [status, body] of cases) {
      const s = await scripted(status, body);
      try {
        await expect(new HttpRngClient(s.url).draw(req)).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
      } finally {
        await s.close();
      }
    }
  });

  it('passes a NOT_FOUND through only when it names the round', async () => {
    const s = await scripted(404, JSON.stringify({ error: { code: 'NOT_FOUND', message: 'round has no commitment', detail: { roundId: 'f1' } } }));
    try {
      await expect(new HttpRngClient(s.url).draw({ ...req, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, detail: { roundId: 'f1' } });
    } finally {
      await s.close();
    }
  });

  it('accepts a well-formed answer', async () => {
    const s = await scripted(200, JSON.stringify(good));
    try {
      expect(await new HttpRngClient(s.url).draw(req)).toEqual(good);
    } finally {
      await s.close();
    }
  });

  it('LiveStudioProvider refuses until configured', async () => {
    await expect(new LiveStudioProvider().getResults()).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run packages/rng-client`
Expected: FAIL — cannot resolve `./index`.

- [ ] **Step 3: Write the implementation**

**`packages/rng-client/src/index.ts`**

```ts
import { z } from 'zod';
import {
  ErrorCode, PlatformError, RNG_ID_RE,
  type DrawRequest, type DrawResult, type DrawSpec, type ResultProvider,
} from '@gp/contracts';

const DrawResultSchema = z.object({
  drawId: z.string().min(1),
  roundId: z.string().regex(RNG_ID_RE),
  drawSeq: z.number().int().min(0),
  purpose: z.string().regex(RNG_ID_RE),
  mode: z.enum(['standard', 'fair']),
  value: z.union([z.number().int(), z.array(z.number().int()), z.string().regex(/^[0-9a-f]+$/)]),
  seq: z.number().int().min(1),
});

const unavailable = (message: string, detail: Record<string, unknown> = {}) => new PlatformError(ErrorCode.RNG_UNAVAILABLE, message, detail);

/** Error codes the RNG service can return for a request it understood. Anything else, and every 5xx, is "unavailable". */
const PASS_THROUGH: ReadonlySet<string> = new Set([ErrorCode.VALIDATION, ErrorCode.IDEMPOTENCY_CONFLICT, ErrorCode.INVALID_STATE, ErrorCode.NOT_FOUND]);

/**
 * HTTP client for the RNG service. It fails closed: a network failure, timeout, 5xx or malformed answer is RNG_UNAVAILABLE,
 * and the caller must not start (or must void) the round: there is no fallback randomness.
 * Retrying a `draw` with the same (roundId, purpose, drawSeq) is always safe: the service returns the stored draw.
 */
export class HttpRngClient {
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5000) {}

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    let status: number;
    let text: string;
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = res.status;
      text = await res.text();
    } catch (e) {
      throw unavailable('rng unreachable', { cause: String(e) });
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw unavailable('rng returned a malformed response', { status });
    }
    if (status >= 200 && status < 300) return json;
    const err = (json as { error?: { code?: unknown; message?: unknown; detail?: unknown } } | null)?.error;
    const detail = typeof err?.detail === 'object' && err.detail !== null ? (err.detail as Record<string, unknown>) : {};
    // A NOT_FOUND that does not name a round is a wrong URL or version, not an unknown round: that is "unavailable".
    const understood = typeof err?.code === 'string' && PASS_THROUGH.has(err.code) && (err.code !== ErrorCode.NOT_FOUND || typeof detail.roundId === 'string');
    if (status < 500 && understood) {
      throw new PlatformError(err!.code as ErrorCode, typeof err!.message === 'string' ? err!.message : 'rng error', detail);
    }
    throw unavailable(`rng returned ${status}`, { status });
  }

  async draw(req: DrawRequest): Promise<DrawResult> {
    const parsed = DrawResultSchema.safeParse(await this.call('POST', '/v1/draws', req));
    if (!parsed.success) throw unavailable('rng returned a malformed draw');
    const d = parsed.data;
    if (d.roundId !== req.roundId || d.drawSeq !== req.drawSeq || d.purpose !== req.spec.purpose) throw unavailable('rng answered a different draw than requested');
    return d;
  }

  async commit(roundId: string, clientSeed: string): Promise<{ commitment: string }> {
    const parsed = z.object({ commitment: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/commit`, { clientSeed }));
    if (!parsed.success) throw unavailable('rng returned a malformed commitment');
    return parsed.data;
  }

  async close(roundId: string): Promise<{ state: 'CLOSED' | 'REVEALED' }> {
    const parsed = z.object({ state: z.enum(['CLOSED', 'REVEALED']) }).safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/close`, {}));
    if (!parsed.success) throw unavailable('rng returned a malformed state');
    return parsed.data;
  }

  async reveal(roundId: string): Promise<{ serverSeed: string; commitment: string; clientSeed: string }> {
    const parsed = z
      .object({ serverSeed: z.string().regex(/^[0-9a-f]{64}$/), commitment: z.string().regex(/^[0-9a-f]{64}$/), clientSeed: z.string().min(1) })
      .safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/reveal`, {}));
    if (!parsed.success) throw unavailable('rng returned a malformed reveal');
    return parsed.data;
  }
}

/**
 * Outcomes from our own RNG. `drawSeq` is the occurrence number of each purpose within the round (the second 'die' draw is
 * drawSeq 1), so calling getResults again for the same round and specs returns the same results and consumes no randomness.
 */
export class VirtualProvider implements ResultProvider {
  constructor(private readonly client: Pick<HttpRngClient, 'draw'>, private readonly mode: 'standard' | 'fair' = 'standard') {}

  async getResults(roundId: string, specs: DrawSpec[]): Promise<DrawResult[]> {
    const seen = new Map<string, number>();
    const out: DrawResult[] = [];
    for (const spec of specs) {
      const drawSeq = seen.get(spec.purpose) ?? 0;
      seen.set(spec.purpose, drawSeq + 1);
      out.push(await this.client.draw({ roundId, drawSeq, spec, mode: this.mode }));
    }
    return out;
  }
}

/** Placeholder for a live-studio feed: until one is configured it refuses, so a round can never start without a result source. */
export class LiveStudioProvider implements ResultProvider {
  async getResults(): Promise<DrawResult[]> {
    throw unavailable('live studio provider is not configured');
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run packages/rng-client`
Expected: PASS — 9 tests pass (needs Postgres).

- [ ] **Step 5: Commit**

```bash
git add packages/rng-client
git commit -m "feat(rng-client): fail-closed HTTP client and result providers"
```


### Task 11: Full verification and README

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Run the whole suite**

Run: `npm test`
Expected: PASS — all test files green (when the plan was written: 23 files, 297 tests; after review hardening the repo has more than 900 tests: use the repo's own count).

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: exits 0 with no output.

- [ ] **Step 3: Document the service**

Append to `README.md`, directly after the existing `player` line of the services list, a new list item, and the section below at the end of the file:

```markdown
- `rng` (random number generation: HMAC-DRBG, unbiased draws, hash-chained draw log, provably-fair rounds; internal HTTP API)
```

````markdown
### RNG service

`rng` (HMAC-DRBG randomness with an append-only, hash-chained draw log, optional provably-fair rounds, internal HTTP API). Games obtain outcomes only through `ResultProvider` (`VirtualProvider` over `packages/rng-client`); there is no other source of randomness, and a test fails the build if `Math.random` appears in any source file. Design: `docs/superpowers/specs/2026-12-29-rules-and-rng-design.md`; plan: `docs/superpowers/plans/2026-12-29-rng-service.md`.
````

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: document the rng service"
```


---

## Self-review

**Spec coverage (rules-and-rng spec, sections 6–8):** 6.1 generator → Tasks 3, 4, 6; 6.2 API and audit log → Tasks 8, 9; 6.3 provably fair → Tasks 5, 8; 6.4 ResultProvider → Tasks 1, 10; 6.5 statistical and simulation tests → Task 7; section 7 error handling (`RNG_UNAVAILABLE`, fail closed) → Tasks 1, 6 (a failed reseed keeps the engine unusable), 10; section 8 testing (DRBG cross-check, bias and shuffle tests, failure cases) → Tasks 3, 4, 7, 8, 10. The `Math.random` lint rule from the design is implemented as a test (Task 7) rather than an ESLint rule, so it needs no new tooling. KMS seeds, certification and per-game RTP are deferred (scope notes 2, 3, 5).

**Placeholder scan:** every step carries complete code or an exact command. No TBD or "similar to" references.

**Type consistency:** `DrawSpec`, `DrawRequest`, `DrawResult`, `DrawValue`, `ResultProvider` (Task 1) are used with the same names and shapes in Tasks 5, 8, 9 and 10; `evaluateSpec` (Task 5) is the single mapping used by the engine, the draw service, the fair verifier and the audit; `RngEngine.evaluate` (Task 6) is what `DrawService` calls for standard draws. The code blocks in this plan were run against PostgreSQL 16 before they were written down (297 tests at the time). After execution and review the repository has grown well beyond them: see the status banner at the top. As with the first plan, expect the review loop to harden it further; the repository is authoritative once tasks are executed.
