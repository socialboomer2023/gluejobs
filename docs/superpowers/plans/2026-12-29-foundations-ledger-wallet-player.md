# Foundations, Ledger, Wallet and Player Implementation Plan

> **STATUS: EXECUTED. The repository is authoritative.** This plan was executed with subagents, each task followed by independent review, and a final whole-branch review. Review rounds hardened the code beyond what the code blocks below show. Treat the code blocks as the *starting point*, not the final state; read the repo for the final code. The sections that changed most:
> - **Task 3 (idempotency):** `canonicalJson` now throws on non-plain values (Date, Map, Set, undefined, NaN, cycles, the reserved `$bigint` key) instead of colliding.
> - **Task 4 (contracts):** canonical, int64-bounded `AmountString`; `accountAllowsNegative` fails closed; `PostEntryBody` validates account ids, currency, duplicates and zero-sum; `LedgerEntryJsonSchema` validates ledger responses; entry text fields are restricted to `^[A-Za-z0-9_.:@/=+-]+$`.
> - **Task 5 (db/outbox):** advisory-locked migrations, `withClient`/`withTx` destroy broken clients and survive a lost connection, pool statement/lock/connect timeouts, hardened `createTestDatabase`.
> - **Task 6 (ledger):** audit is anchored to `chain_heads` and runs in one `REPEATABLE READ` snapshot with keyset paging; hash material is a JSON array; `balances.allow_negative` CHECK backstop; currency-match trigger.
> - **Task 8 (HTTP/client):** typed 4xx errors, fail-closed client with strict response validation, every ambiguous failure is `LEDGER_UNAVAILABLE`.
> - **Task 9 (wallet):** **one closing ledger key per bet, `close:<betId>`** (kind `settle`/`refund`/`expire`), with the wallet adopting whatever the ledger recorded, replaces the separate `settle:`/`refund:`/`expire:` keys shown below, which could double-close after a crash. Added: reaper failure isolation, a recovery queue for reserves that land after the reaper gave up (`reserve_unconfirmed_until`), PENDING grace, replays that do not depend on the currency being active.
> - **Task 11 (player):** self-exclusion cool-off marker with a configurable minimum period, indexed UUID lookups, append-only status history.
>
> Final state: 13 test files, all passing, `tsc --noEmit` clean. See the "Known follow-ups" section of `README.md` for what is deliberately left for later plans.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the financial core of the gaming platform: shared packages, an append-only double-entry ledger service, a seamless-wallet service (reserve, settle, refund, reaper, reconciliation) and a minimal player service, all multi-currency.

**Architecture:** TypeScript monorepo (npm workspaces) of small services that own their own PostgreSQL databases and talk over typed HTTP contracts. Only the ledger service writes ledger tables; the wallet calls it with idempotency keys. State changes publish events through a transactional outbox. Spec: `docs/superpowers/specs/2026-12-29-gaming-platform-design.md`.

**Tech Stack:** Node 22, TypeScript 5, npm workspaces, PostgreSQL 16 (`pg`), Fastify 5, zod, vitest, fast-check.

## Global Constraints

Copied from the spec; every task's requirements include them.

- Money is `bigint` minor units plus a currency code. No floating point anywhere. Amounts travel over JSON as decimal strings.
- The `ledger` service is the only writer of ledger tables. Other services use the `LedgerClient` contract.
- Every money call carries an idempotency key; replays return the original result; the same key with a different payload is `IDEMPOTENCY_CONFLICT`.
- Reserve, settle and refund form a state machine, with a reaper that recovers stuck reservations.
- Each service uses the transactional outbox for events and owns its own database; no cross-service joins.
- Service boundaries are typed contracts in `packages/contracts`.
- The ledger is append-only and hash-chained, per currency. Entries are single-currency and must balance to zero.
- Player and pot accounts never go negative; house and external accounts may.
- The money path fails closed: if the ledger is unreachable, the wallet refuses the operation (`LEDGER_UNAVAILABLE`).
- Randomness comes only from the RNG service (not built yet). Do not use `Math.random` in any money or game path.
- Licence, jurisdiction, cloud, KYC and payment details are not provided yet. Keep them out of this plan.

## Scope notes and refinements to the spec

These are deliberate and are also recorded in section 14 of the spec.

1. The Kafka-compatible broker is not added to docker-compose yet. The outbox publishes through a `Publisher` interface, and the broker is added with the first consumer.
2. Wallet `transfer` (pots and rake) and withdrawals are deferred to the poker and cashier plans. This plan provides deposit, reserve, settle and refund.
3. Reservations have two extra internal states, `PENDING` (before the ledger write is confirmed) and `REJECTED` (insufficient funds), so a crash between the wallet and the ledger can never lose or duplicate money.
4. Rules and RNG services come in the next plan. The wallet depends on a `RulesClient` interface and ships with an allow-all stub.
5. Service-to-service auth and mTLS are out of scope; the services are for an internal network only until the cloud details are known.
6. Runtime dependencies (`pg`, `fastify`, `zod`) live in the root `package.json` for now.

## Running the tests

Tests need PostgreSQL. Each test file creates and drops its own database.

```bash
npm run db:up                      # docker compose up -d postgres (listens on localhost:5432, password "postgres")
```

If you already have a Postgres server, point the tests at it instead (the user needs `CREATEDB`):

```bash
export TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres
```

## File structure

```
package.json, tsconfig.json, vitest.config.ts, docker-compose.yml, .gitignore
packages/money           integer minor-unit money type
packages/idempotency     canonical request fingerprint
packages/contracts       error codes, account ids, ledger types, wire format
packages/db              pool, transactions, migrations, per-test databases
packages/outbox          transactional outbox and drainer
packages/http-kit        Fastify app with typed error responses
packages/ledger-client   HTTP LedgerClient
services/ledger          append-only ledger, audit, HTTP API
services/wallet          reservations, settle/refund, reaper, reconciliation, HTTP API
services/player          player accounts and status history
```

---

### Task 1: Workspace scaffold

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `docker-compose.yml`, `.gitignore`
- Create: `packages/*/package.json`, `services/*/package.json`

**Interfaces:**
- Produces: workspace packages importable as `@gp/<name>` (e.g. `@gp/money`), each resolving to its `src/index.ts`.

- [ ] **Step 1: Create the root files**

**`package.json`**

```json
{
  "name": "gameplatform",
  "private": true,
  "type": "module",
  "workspaces": [
    "packages/*",
    "services/*"
  ],
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "db:up": "docker compose up -d postgres"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "@types/pg": "^8.11.0",
    "fast-check": "^3.23.0",
    "tsx": "^4.19.0",
    "typescript": "^5.6.0",
    "vitest": "^2.1.0"
  },
  "dependencies": {
    "fastify": "^5.0.0",
    "pg": "^8.13.0",
    "zod": "^3.23.0"
  }
}
```

**`tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": false,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["packages/*/src", "services/*/src", "packages/*/test", "services/*/test"]
}
```

**`vitest.config.ts`**

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{packages,services}/*/{src,test}/**/*.test.ts'],
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});
```

**`docker-compose.yml`**

```yaml
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_PASSWORD: postgres
    ports:
      - "5432:5432"
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 2s
      timeout: 3s
      retries: 15
```

**`.gitignore`**

```
node_modules/
dist/
*.log
.env
```

- [ ] **Step 2: Create the workspace package manifests**

```bash
mkdir -p packages/{money,contracts,db,idempotency,outbox,http-kit,ledger-client}/src packages/outbox/migrations services/{ledger,wallet,player}/{src,migrations}
for p in money contracts db idempotency outbox http-kit ledger-client; do
  printf '{\n  "name": "@gp/%s",\n  "version": "0.0.0",\n  "private": true,\n  "type": "module",\n  "main": "src/index.ts",\n  "types": "src/index.ts"\n}\n' "$p" > "packages/$p/package.json"
done
for s in ledger wallet player; do
  printf '{\n  "name": "@gp/%s",\n  "version": "0.0.0",\n  "private": true,\n  "type": "module",\n  "main": "src/index.ts",\n  "types": "src/index.ts"\n}\n' "$s" > "services/$s/package.json"
done
```

- [ ] **Step 3: Install and verify the workspace links**

Run: `npm install && ls node_modules/@gp`
Expected: lists `contracts db http-kit idempotency ledger ledger-client money outbox player wallet`.

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts docker-compose.yml .gitignore packages services
git commit -m "chore: set up TypeScript monorepo workspace"
```


### Task 2: Money package

**Files:**
- Create: `packages/money/src/money.test.ts`, `packages/money/src/index.ts`

**Interfaces:**
- Produces: `money(amount: bigint, currency): Money`, `add`, `sub`, `negate`, `isZero`, `isNegative`, `eq`, `parseMinor`, `serialize`, `deserialize`, `format(m, exponent)`, `fromMajor(text, exponent, currency)`, `isCurrencyCode`, `MoneyError`.

- [ ] **Step 1: Write the failing test**

**`packages/money/src/money.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { MoneyError, add, deserialize, eq, format, fromMajor, isNegative, isZero, money, negate, serialize, sub } from './index';

describe('money', () => {
  it('creates immutable bigint minor-unit values', () => {
    const m = money(1050n, 'USD');
    expect(m.amount).toBe(1050n);
    expect(Object.isFrozen(m)).toBe(true);
  });

  it('rejects non-bigint amounts and bad currency codes', () => {
    expect(() => money(10 as unknown as bigint, 'USD')).toThrow(MoneyError);
    expect(() => money(10n, 'usd')).toThrow(MoneyError);
    expect(() => money(10n, '')).toThrow(MoneyError);
  });

  it('rejects amounts outside the signed 64-bit range', () => {
    expect(() => money(9_223_372_036_854_775_808n, 'USD')).toThrow(MoneyError);
    expect(() => money(-9_223_372_036_854_775_808n, 'USD')).toThrow(MoneyError);
  });

  it('adds and subtracts within one currency', () => {
    expect(add(money(5n, 'USD'), money(7n, 'USD')).amount).toBe(12n);
    expect(sub(money(5n, 'USD'), money(7n, 'USD')).amount).toBe(-2n);
  });

  it('refuses to mix currencies', () => {
    expect(() => add(money(5n, 'USD'), money(7n, 'GC'))).toThrow(/currency mismatch/);
    expect(() => sub(money(5n, 'USD'), money(7n, 'GC'))).toThrow(/currency mismatch/);
  });

  it('negates and compares', () => {
    expect(negate(money(5n, 'USD')).amount).toBe(-5n);
    expect(isNegative(money(-1n, 'USD'))).toBe(true);
    expect(isZero(money(0n, 'USD'))).toBe(true);
    expect(eq(money(5n, 'USD'), money(5n, 'USD'))).toBe(true);
    expect(eq(money(5n, 'USD'), money(5n, 'GC'))).toBe(false);
  });

  it('round-trips through the JSON form', () => {
    const m = money(-123456789012345678n, 'GC');
    const json = serialize(m);
    expect(json).toEqual({ amount: '-123456789012345678', currency: 'GC' });
    expect(deserialize(JSON.parse(JSON.stringify(json)))).toEqual(m);
  });

  it('rejects malformed serialized amounts', () => {
    expect(() => deserialize({ amount: '1.5', currency: 'USD' })).toThrow(MoneyError);
    expect(() => deserialize({ amount: '', currency: 'USD' })).toThrow(MoneyError);
  });

  it('formats minor units for display', () => {
    expect(format(money(1050n, 'USD'), 2)).toBe('10.50 USD');
    expect(format(money(-5n, 'USD'), 2)).toBe('-0.05 USD');
    expect(format(money(7n, 'JPY'), 0)).toBe('7 JPY');
  });

  it('parses major-unit strings exactly, never via floats', () => {
    expect(fromMajor('10.5', 2, 'USD').amount).toBe(1050n);
    expect(fromMajor('0.07', 2, 'USD').amount).toBe(7n);
    expect(fromMajor('-3', 2, 'USD').amount).toBe(-300n);
    expect(() => fromMajor('1.234', 2, 'USD')).toThrow(MoneyError);
    expect(() => fromMajor('abc', 2, 'USD')).toThrow(MoneyError);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run packages/money`
Expected: FAIL — cannot resolve `./index`.

- [ ] **Step 3: Write the implementation**

**`packages/money/src/index.ts`**

```ts
export type CurrencyCode = string;

export interface Money {
  readonly amount: bigint;
  readonly currency: CurrencyCode;
}

export interface MoneyJson {
  amount: string;
  currency: CurrencyCode;
}

export class MoneyError extends Error {}

const CURRENCY_RE = /^[A-Z][A-Z0-9_]{1,9}$/;
const MAX_AMOUNT = 9_223_372_036_854_775_807n; // Postgres bigint max

export function isCurrencyCode(code: string): boolean {
  return CURRENCY_RE.test(code);
}

export function money(amount: bigint, currency: CurrencyCode): Money {
  if (typeof amount !== 'bigint') throw new MoneyError('amount must be a bigint of minor units');
  if (!isCurrencyCode(currency)) throw new MoneyError(`invalid currency code: ${currency}`);
  if (amount > MAX_AMOUNT || amount < -MAX_AMOUNT) throw new MoneyError('amount out of 64-bit range');
  return Object.freeze({ amount, currency });
}

function assertSame(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new MoneyError(`currency mismatch: ${a.currency} vs ${b.currency}`);
}

export const add = (a: Money, b: Money): Money => (assertSame(a, b), money(a.amount + b.amount, a.currency));
export const sub = (a: Money, b: Money): Money => (assertSame(a, b), money(a.amount - b.amount, a.currency));
export const negate = (a: Money): Money => money(-a.amount, a.currency);
export const isZero = (a: Money): boolean => a.amount === 0n;
export const isNegative = (a: Money): boolean => a.amount < 0n;
export const eq = (a: Money, b: Money): boolean => a.currency === b.currency && a.amount === b.amount;

export function parseMinor(text: string): bigint {
  if (!/^-?\d+$/.test(text)) throw new MoneyError(`invalid minor-unit amount: "${text}"`);
  return BigInt(text);
}

export const serialize = (m: Money): MoneyJson => ({ amount: m.amount.toString(), currency: m.currency });
export const deserialize = (j: MoneyJson): Money => money(parseMinor(j.amount), j.currency);

export function format(m: Money, exponent: number): string {
  const negative = m.amount < 0n;
  const digits = (negative ? -m.amount : m.amount).toString().padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent);
  const frac = exponent > 0 ? `.${digits.slice(digits.length - exponent)}` : '';
  return `${negative ? '-' : ''}${whole}${frac} ${m.currency}`;
}

export function fromMajor(text: string, exponent: number, currency: CurrencyCode): Money {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new MoneyError(`invalid major-unit amount: "${text}"`);
  const [, sign, whole, frac = ''] = match;
  if (frac.length > exponent) throw new MoneyError(`too many decimal places for exponent ${exponent}: "${text}"`);
  const minor = BigInt(whole + frac.padEnd(exponent, '0'));
  return money(sign === '-' ? -minor : minor, currency);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run packages/money`
Expected: PASS — 10 tests pass.

- [ ] **Step 5: Commit**

```bash
git add packages/money
git commit -m "feat(money): integer minor-unit money type"
```


### Task 3: Idempotency fingerprint

**Files:**
- Create: `packages/idempotency/src/idempotency.test.ts`, `packages/idempotency/src/index.ts`

**Interfaces:**
- Produces: `canonicalJson(value): string`, `fingerprint(value): string` (SHA-256 hex over sorted-key JSON; bigint-safe).

- [ ] **Step 1: Write the failing test**

**`packages/idempotency/src/idempotency.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { canonicalJson, fingerprint } from './index';

describe('fingerprint', () => {
  it('is independent of object key order', () => {
    expect(fingerprint({ a: 1, b: { c: 2, d: 3 } })).toBe(fingerprint({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it('distinguishes different payloads', () => {
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });

  it('handles bigint without losing precision and without colliding with numbers', () => {
    const big = 9_007_199_254_740_993n;
    expect(canonicalJson({ n: big })).toContain('9007199254740993');
    expect(fingerprint({ n: 5n })).not.toBe(fingerprint({ n: 5 }));
    expect(fingerprint({ n: 5n })).not.toBe(fingerprint({ n: '5' }));
  });

  it('keeps array order significant', () => {
    expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]));
  });

  it('treats undefined object properties as absent', () => {
    expect(fingerprint({ a: 1, b: undefined })).toBe(fingerprint({ a: 1 }));
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run packages/idempotency`
Expected: FAIL — cannot resolve `./index`.

- [ ] **Step 3: Write the implementation**

**`packages/idempotency/src/index.ts`**

```ts
import { createHash } from 'node:crypto';

/** Deterministic JSON: sorted keys, bigint tagged so it never collides with number or string. */
export function canonicalJson(value: unknown): string {
  if (typeof value === 'bigint') return `{"$bigint":"${value.toString()}"}`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** SHA-256 over canonical JSON; used to detect an idempotency key being reused with a different payload. */
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run packages/idempotency`
Expected: PASS — 5 tests pass.

- [ ] **Step 5: Commit**

```bash
git add packages/idempotency
git commit -m "feat(idempotency): canonical request fingerprint"
```


### Task 4: Contracts package

**Files:**
- Create: `packages/contracts/src/{contracts.test.ts,errors.ts,accounts.ts,ledger.ts,player.ts,index.ts}`

**Interfaces:**
- Produces: `ErrorCode`, `PlatformError(code, message, detail)`, `httpStatusFor`; `playerAccount(playerId, sub)`, `isValidAccountId`, `accountAllowsNegative`, `HOUSE_WAGERS`, `HOUSE_PAYOUTS`, `HOUSE_RAKE`, `EXTERNAL_DEPOSITS`, `EXTERNAL_WITHDRAWALS`, `PLAYER_ID_RE`; ledger types `PostEntryRequest`, `LedgerEntry`, `PostResult`, `AccountBalance`, `LedgerClient`; wire helpers `PostEntryBody`, `entryToJson`, `entryFromJson`, `requestToJson`; `PLAYER_STATUSES`, `PlayerStatus`, `CurrencyKind`.

- [ ] **Step 1: Write the failing test**

**`packages/contracts/src/contracts.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import {
  ErrorCode, accountAllowsNegative, entryFromJson, entryToJson, httpStatusFor, isValidAccountId, playerAccount,
} from './index';

describe('accounts', () => {
  it('builds and validates account ids', () => {
    expect(playerAccount('p1', 'cash')).toBe('player:p1:cash');
    expect(() => playerAccount('bad:id', 'cash')).toThrow();
    expect(isValidAccountId('house:wagers')).toBe(true);
    expect(isValidAccountId('house:jackpot:j-1')).toBe(true);
    expect(isValidAccountId('pot:round_9')).toBe(true);
    expect(isValidAccountId('external:deposits')).toBe(true);
    expect(isValidAccountId('player:p1:other')).toBe(false);
    expect(isValidAccountId('nonsense')).toBe(false);
  });

  it('only counterparty accounts may go negative', () => {
    expect(accountAllowsNegative('player:p1:cash')).toBe(false);
    expect(accountAllowsNegative('pot:r1')).toBe(false);
    expect(accountAllowsNegative('house:payouts')).toBe(true);
    expect(accountAllowsNegative('external:deposits')).toBe(true);
  });
});

describe('wire format', () => {
  it('round-trips ledger entries with bigint amounts', () => {
    const entry = {
      id: 'e1', seq: 3, client: 'wallet', idempotencyKey: 'k', kind: 'k', ref: null, currency: 'USD',
      postings: [{ accountId: 'house:wagers', amount: 9_007_199_254_740_993n }, { accountId: 'player:p:cash', amount: -9_007_199_254_740_993n }],
      prevHash: 'a', hash: 'b', createdAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    expect(entryFromJson(JSON.parse(JSON.stringify(entryToJson(entry))))).toEqual(entry);
  });

  it('maps error codes to HTTP status', () => {
    expect(httpStatusFor(ErrorCode.INSUFFICIENT_FUNDS)).toBe(409);
    expect(httpStatusFor(ErrorCode.LEDGER_UNAVAILABLE)).toBe(503);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run packages/contracts`
Expected: FAIL — cannot resolve `./index`.

- [ ] **Step 3: Write the implementation**

**`packages/contracts/src/errors.ts`**

```ts
export const ErrorCode = {
  VALIDATION: 'VALIDATION',
  NOT_FOUND: 'NOT_FOUND',
  INSUFFICIENT_FUNDS: 'INSUFFICIENT_FUNDS',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  INVALID_STATE: 'INVALID_STATE',
  RULE_VIOLATION: 'RULE_VIOLATION',
  CURRENCY_INACTIVE: 'CURRENCY_INACTIVE',
  LEDGER_UNAVAILABLE: 'LEDGER_UNAVAILABLE',
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export class PlatformError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'PlatformError';
  }
}

const STATUS: Record<ErrorCode, number> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  INSUFFICIENT_FUNDS: 409,
  IDEMPOTENCY_CONFLICT: 409,
  INVALID_STATE: 409,
  RULE_VIOLATION: 403,
  CURRENCY_INACTIVE: 422,
  LEDGER_UNAVAILABLE: 503,
  INTERNAL: 500,
};

export const httpStatusFor = (code: ErrorCode): number => STATUS[code];
```

**`packages/contracts/src/accounts.ts`**

```ts
export type PlayerSubAccount = 'cash' | 'bonus' | 'reserved';

export const PLAYER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const HOUSE_WAGERS = 'house:wagers';
export const HOUSE_PAYOUTS = 'house:payouts';
export const HOUSE_RAKE = 'house:rake';
export const EXTERNAL_DEPOSITS = 'external:deposits';
export const EXTERNAL_WITHDRAWALS = 'external:withdrawals';

export const playerAccount = (playerId: string, sub: PlayerSubAccount): string => {
  if (!PLAYER_ID_RE.test(playerId)) throw new Error(`invalid player id: ${playerId}`);
  return `player:${playerId}:${sub}`;
};

const ACCOUNT_RES = [
  /^player:[A-Za-z0-9_-]{1,64}:(cash|bonus|reserved)$/,
  /^house:[a-z_]+(:[A-Za-z0-9_-]{1,64})?$/,
  /^pot:[A-Za-z0-9_-]{1,64}$/,
  /^external:(deposits|withdrawals)$/,
];

export const isValidAccountId = (id: string): boolean => ACCOUNT_RES.some((re) => re.test(id));

/** Player and pot accounts may never go negative; house and external accounts are counterparties and may. */
export const accountAllowsNegative = (id: string): boolean => !(id.startsWith('player:') || id.startsWith('pot:'));
```

**`packages/contracts/src/ledger.ts`**

```ts
import { z } from 'zod';

export interface PostingInput {
  accountId: string;
  amount: bigint;
}

export interface PostEntryRequest {
  client: string;
  idempotencyKey: string;
  kind: string;
  ref?: string | null;
  currency: string;
  postings: PostingInput[];
}

export interface LedgerEntry {
  id: string;
  seq: number;
  client: string;
  idempotencyKey: string;
  kind: string;
  ref: string | null;
  currency: string;
  postings: PostingInput[];
  prevHash: string;
  hash: string;
  createdAt: Date;
}

export interface PostResult {
  entry: LedgerEntry;
  replayed: boolean;
}

export interface AccountBalance {
  accountId: string;
  balance: bigint;
}

/** What other services use to talk to the ledger. Only the ledger service writes ledger tables. */
export interface LedgerClient {
  post(req: PostEntryRequest): Promise<PostResult>;
  find(client: string, idempotencyKey: string): Promise<LedgerEntry | null>;
  balance(currency: string, accountId: string): Promise<bigint>;
  balances(currency: string, prefix: string): Promise<AccountBalance[]>;
}

// ---- JSON wire format: bigint amounts travel as decimal strings ----

const amountString = z.string().regex(/^-?\d+$/);

export const PostEntryBody = z.object({
  client: z.string().min(1).max(64),
  idempotencyKey: z.string().min(1).max(200),
  kind: z.string().min(1).max(64),
  ref: z.string().max(200).nullish(),
  currency: z.string(),
  postings: z.array(z.object({ accountId: z.string(), amount: amountString })).min(2).max(50),
});

export interface LedgerEntryJson {
  id: string;
  seq: number;
  client: string;
  idempotencyKey: string;
  kind: string;
  ref: string | null;
  currency: string;
  postings: { accountId: string; amount: string }[];
  prevHash: string;
  hash: string;
  createdAt: string;
}

export const entryToJson = (e: LedgerEntry): LedgerEntryJson => ({
  ...e,
  postings: e.postings.map((p) => ({ accountId: p.accountId, amount: p.amount.toString() })),
  createdAt: e.createdAt.toISOString(),
});

export const entryFromJson = (j: LedgerEntryJson): LedgerEntry => ({
  ...j,
  postings: j.postings.map((p) => ({ accountId: p.accountId, amount: BigInt(p.amount) })),
  createdAt: new Date(j.createdAt),
});

export const requestToJson = (r: PostEntryRequest) => ({
  ...r,
  postings: r.postings.map((p) => ({ accountId: p.accountId, amount: p.amount.toString() })),
});
```

**`packages/contracts/src/player.ts`**

```ts
export const PLAYER_STATUSES = ['active', 'suspended', 'blocked', 'self_excluded'] as const;
export type PlayerStatus = (typeof PLAYER_STATUSES)[number];
export type CurrencyKind = 'real' | 'sweeps' | 'virtual';
```

**`packages/contracts/src/index.ts`**

```ts
export * from './errors';
export * from './accounts';
export * from './ledger';
export * from './player';
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run packages/contracts`
Expected: PASS — 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts
git commit -m "feat(contracts): error codes, account ids and ledger wire format"
```


### Task 5: Database helpers and transactional outbox

**Files:**
- Create: `packages/outbox/src/outbox.test.ts`, `packages/outbox/src/index.ts`, `packages/outbox/migrations/001_outbox.sql`, `packages/db/src/index.ts`

**Interfaces:**
- Produces (`@gp/db`): `createPool(url)`, `withTx(pool, fn)`, `migrate(pool, sources)`, `createTestDatabase(label, sources): Promise<TestDatabase>`, types `MigrationSource {name, dir}`, `TestDatabase {pool, url, drop()}`. `bigint` columns come back as strings; convert with `BigInt()`.
- Produces (`@gp/outbox`): `outboxMigrations`, `enqueue(db, topic, key, payload)`, `drain(pool, publisher, batch?)`, types `Publisher`, `OutboxMessage`, `Queryable`.

- [ ] **Step 1: Write the failing test**

**`packages/outbox/src/outbox.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, withTx, type TestDatabase } from '@gp/db';
import { drain, enqueue, outboxMigrations, type OutboxMessage } from './index';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('outbox', [outboxMigrations]); });
afterAll(async () => { await db.drop(); });

describe('outbox', () => {
  it('publishes committed events in order and marks them published', async () => {
    await withTx(db.pool, async (c) => {
      await enqueue(c, 't.one', 'k1', { n: 1n });
      await enqueue(c, 't.two', 'k2', { n: 2 });
    });
    const seen: OutboxMessage[] = [];
    const count = await drain(db.pool, { publish: async (m) => { seen.push(m); } });
    expect(count).toBe(2);
    expect(seen.map((m) => m.topic)).toEqual(['t.one', 't.two']);
    expect(seen[0]!.payload).toEqual({ n: '1' });
    expect(await drain(db.pool, { publish: async () => {} })).toBe(0);
  });

  it('never publishes events from a rolled-back transaction', async () => {
    await expect(withTx(db.pool, async (c) => {
      await enqueue(c, 't.lost', 'k', {});
      throw new Error('boom');
    })).rejects.toThrow('boom');
    const seen: OutboxMessage[] = [];
    await drain(db.pool, { publish: async (m) => { seen.push(m); } });
    expect(seen).toEqual([]);
  });

  it('leaves events unpublished when the publisher fails, then retries them', async () => {
    await withTx(db.pool, (c) => enqueue(c, 't.retry', 'k', {}));
    await expect(drain(db.pool, { publish: async () => { throw new Error('broker down'); } })).rejects.toThrow('broker down');
    const seen: OutboxMessage[] = [];
    expect(await drain(db.pool, { publish: async (m) => { seen.push(m); } })).toBe(1);
    expect(seen[0]!.topic).toBe('t.retry');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run packages/outbox`
Expected: FAIL — cannot resolve `./index` and `@gp/db`.

- [ ] **Step 3: Write the implementation**

**`packages/db/src/index.ts`**

```ts
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

export type { Pool, PoolClient } from 'pg';

// Return Postgres bigint (int8) as string so callers convert with BigInt(); never lose precision.
pg.types.setTypeParser(20, (v: string) => v);

export const createPool = (url: string): pg.Pool => new pg.Pool({ connectionString: url, max: 10 });

export async function withTx<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface MigrationSource {
  /** Label stored with each applied file, so two sources may reuse file names. */
  name: string;
  dir: string;
}

export async function migrate(pool: pg.Pool, sources: MigrationSource[]): Promise<string[]> {
  await pool.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const applied: string[] = [];
  for (const source of sources) {
    const files = readdirSync(source.dir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const key = `${source.name}/${file}`;
      const done = await pool.query('select 1 from schema_migrations where name = $1', [key]);
      if (done.rowCount) continue;
      await withTx(pool, async (c) => {
        await c.query(readFileSync(join(source.dir, file), 'utf8'));
        await c.query('insert into schema_migrations(name) values ($1)', [key]);
      });
      applied.push(key);
    }
  }
  return applied;
}

export interface TestDatabase {
  pool: pg.Pool;
  url: string;
  drop(): Promise<void>;
}

/** Creates an isolated, migrated database for one test file. Needs TEST_DATABASE_ADMIN_URL (default: local docker-compose). */
export async function createTestDatabase(label: string, sources: MigrationSource[]): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
  const name = `gp_${label}_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pool = createPool(url.toString());
  await migrate(pool, sources);
  return {
    pool,
    url: url.toString(),
    async drop() {
      await pool.end();
      const a = new pg.Client({ connectionString: adminUrl });
      await a.connect();
      await a.query(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}
```

**`packages/outbox/migrations/001_outbox.sql`**

```sql
create table outbox (
  id           bigserial primary key,
  topic        text        not null,
  msg_key      text        not null,
  payload      jsonb       not null,
  created_at   timestamptz not null default now(),
  published_at timestamptz
);
create index outbox_unpublished_idx on outbox (id) where published_at is null;
```

**`packages/outbox/src/index.ts`**

```ts
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { withTx, type MigrationSource } from '@gp/db';

/** Add this to a service's migration sources to get the outbox table. */
export const outboxMigrations: MigrationSource = {
  name: 'outbox',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};

export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

export interface OutboxMessage {
  id: number;
  topic: string;
  key: string;
  payload: unknown;
}

export interface Publisher {
  publish(message: OutboxMessage): Promise<void>;
}

const bigintSafe = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);

/** Call inside the same transaction as the state change, so the event and the change commit together. */
export async function enqueue(db: Queryable, topic: string, key: string, payload: unknown): Promise<void> {
  await db.query('insert into outbox(topic, msg_key, payload) values ($1, $2, $3::jsonb)', [
    topic,
    key,
    JSON.stringify(payload, bigintSafe),
  ]);
}

/** At-least-once delivery: consumers must de-duplicate on message.id. Returns the number published. */
export async function drain(pool: Pool, publisher: Publisher, batch = 100): Promise<number> {
  return withTx(pool, async (c) => {
    const { rows } = await c.query(
      'select id, topic, msg_key, payload from outbox where published_at is null order by id limit $1 for update skip locked',
      [batch],
    );
    for (const r of rows) {
      await publisher.publish({ id: Number(r.id), topic: r.topic, key: r.msg_key, payload: r.payload });
      await c.query('update outbox set published_at = now() where id = $1', [r.id]);
    }
    return rows.length;
  });
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run packages/outbox`
Expected: PASS — 3 tests pass (needs Postgres, see "Running the tests").

- [ ] **Step 5: Commit**

```bash
git add packages/db packages/outbox
git commit -m "feat(db,outbox): migrations, per-test databases and transactional outbox"
```


### Task 6: Ledger core: schema, posting, balances, audit

**Files:**
- Create: `services/ledger/migrations/001_ledger.sql`, `services/ledger/src/{hash.ts,migrations.ts,ledger.ts,index.ts,ledger.test.ts}`

**Interfaces:**
- Consumes: `createTestDatabase`, `withTx`, `outboxMigrations`, `enqueue`, `fingerprint`, `PlatformError`, `ErrorCode`, `isValidAccountId`, `accountAllowsNegative`.
- Produces: `postEntry(pool, req): Promise<PostResult>`, `findEntry(pool, client, key)`, `getBalance(pool, currency, accountId): Promise<bigint>`, `listBalances(pool, currency, prefix)`, `audit(pool, currency): Promise<AuditReport>`, `computeHash`, `GENESIS_HASH`, `ledgerMigrations`.

- [ ] **Step 1: Write the failing test**

**`services/ledger/src/ledger.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { ErrorCode, type PostEntryRequest } from '@gp/contracts';
import { audit, findEntry, getBalance, listBalances, postEntry } from './ledger';
import { ledgerMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('ledger', [outboxMigrations, ledgerMigrations]); });
afterAll(async () => { await db.drop(); });

let n = 0;
const key = () => `k${++n}`;
const deposit = (player: string, amount: bigint, currency = 'USD', k = key()): PostEntryRequest => ({
  client: 't', idempotencyKey: k, kind: 'deposit', currency,
  postings: [{ accountId: 'external:deposits', amount: -amount }, { accountId: `player:${player}:cash`, amount }],
});

describe('postEntry', () => {
  it('posts a balanced entry and updates balances', async () => {
    const { entry, replayed } = await postEntry(db.pool, deposit('a1', 1000n));
    expect(replayed).toBe(false);
    expect(entry.hash).toHaveLength(64);
    expect(await getBalance(db.pool, 'USD', 'player:a1:cash')).toBe(1000n);
    expect(await getBalance(db.pool, 'USD', 'external:deposits')).toBe(-1000n);
  });

  it('rejects unbalanced, single-posting, duplicate-account and bad-account entries', async () => {
    const base = deposit('a2', 10n);
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'player:a2:cash', amount: 10n }, { accountId: 'external:deposits', amount: -9n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'player:a2:cash', amount: 10n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'player:a2:cash', amount: 10n }, { accountId: 'player:a2:cash', amount: -10n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'bogus', amount: 10n }, { accountId: 'external:deposits', amount: -10n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('refuses to overdraw a player account and leaves no trace', async () => {
    await postEntry(db.pool, deposit('a3', 100n));
    const overdraw: PostEntryRequest = {
      client: 't', idempotencyKey: key(), kind: 'bet', currency: 'USD',
      postings: [{ accountId: 'player:a3:cash', amount: -101n }, { accountId: 'house:wagers', amount: 101n }],
    };
    await expect(postEntry(db.pool, overdraw)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect(await getBalance(db.pool, 'USD', 'player:a3:cash')).toBe(100n);
    expect(await findEntry(db.pool, 't', overdraw.idempotencyKey)).toBeNull();
  });

  it('is idempotent: same key and payload replays; different payload conflicts', async () => {
    const req = deposit('a4', 500n);
    const first = await postEntry(db.pool, req);
    const again = await postEntry(db.pool, req);
    expect(again.replayed).toBe(true);
    expect(again.entry.id).toBe(first.entry.id);
    expect(await getBalance(db.pool, 'USD', 'player:a4:cash')).toBe(500n);
    await expect(postEntry(db.pool, { ...deposit('a4', 501n), idempotencyKey: req.idempotencyKey }))
      .rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('applies one entry when the same key is posted concurrently', async () => {
    const req = deposit('a5', 250n);
    const results = await Promise.all(Array.from({ length: 8 }, () => postEntry(db.pool, req)));
    expect(new Set(results.map((r) => r.entry.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await getBalance(db.pool, 'USD', 'player:a5:cash')).toBe(250n);
  });

  it('keeps currencies in separate chains and never mixes them', async () => {
    await postEntry(db.pool, deposit('a6', 7n, 'GC'));
    expect(await getBalance(db.pool, 'GC', 'player:a6:cash')).toBe(7n);
    expect(await getBalance(db.pool, 'USD', 'player:a6:cash')).toBe(0n);
    // an account id is bound to a currency per (id, currency), so the same id in two currencies is two accounts
    const a = await audit(db.pool, 'GC');
    expect(a.chainOk && a.currencyNetZero).toBe(true);
  });

  it('lists non-zero balances by prefix', async () => {
    await postEntry(db.pool, deposit('lst', 5n));
    const rows = await listBalances(db.pool, 'USD', 'player:lst');
    expect(rows).toEqual([{ accountId: 'player:lst:cash', balance: 5n }]);
  });
});

describe('database guards', () => {
  it('refuses UPDATE, DELETE and TRUNCATE on ledger tables even for the owner', async () => {
    await postEntry(db.pool, deposit('g1', 1n));
    await expect(db.pool.query("update journal_entries set kind = 'x'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('delete from postings')).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('truncate postings, journal_entries cascade')).rejects.toMatchObject({ code: '55000' });
  });

  it('refuses unbalanced postings inserted around the service', async () => {
    const e = await postEntry(db.pool, deposit('g2', 1n));
    await expect(db.pool.query(
      "insert into postings (entry_seq, account_id, currency, amount) values ($1, 'external:deposits', 'USD', 5)", [e.entry.seq],
    )).rejects.toMatchObject({ code: '23514' });
  });
});

describe('audit', () => {
  it('passes on a healthy ledger', async () => {
    const report = await audit(db.pool, 'USD');
    expect(report).toMatchObject({ chainOk: true, brokenAtSeq: null, balanceMismatches: [], currencyNetZero: true });
    expect(report.entries).toBeGreaterThan(3);
  });

  it('detects a tampered entry and a drifted balance', async () => {
    const t = await createTestDatabase('ledger_tamper', [outboxMigrations, ledgerMigrations]);
    try {
      await postEntry(t.pool, deposit('t1', 100n));
      const second = await postEntry(t.pool, deposit('t1', 200n));
      await t.pool.query('alter table journal_entries disable trigger journal_entries_immutable');
      await t.pool.query("update journal_entries set kind = 'tampered' where seq = $1", [second.entry.seq]);
      await t.pool.query("update balances set balance = balance + 1 where account_id = 'player:t1:cash'");
      const report = await audit(t.pool, 'USD');
      expect(report.chainOk).toBe(false);
      expect(report.brokenAtSeq).toBe(second.entry.seq);
      expect(report.balanceMismatches).toEqual([{ accountId: 'player:t1:cash', expected: 300n, actual: 301n }]);
    } finally {
      await t.drop();
    }
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/ledger/src/ledger.test.ts`
Expected: FAIL — cannot resolve `./ledger`.

- [ ] **Step 3: Write the implementation**

**`services/ledger/migrations/001_ledger.sql`**

```sql
-- Append-only double-entry ledger. Entries are single-currency; each currency has its own hash chain.

create table accounts (
  id             text    not null,
  currency       text    not null,
  allow_negative boolean not null,
  created_at     timestamptz not null default now(),
  primary key (id, currency)
);

create table journal_entries (
  seq             bigserial primary key,
  id              uuid        not null unique,
  client          text        not null,
  idempotency_key text        not null,
  request_hash    text        not null,
  kind            text        not null,
  ref             text,
  currency        text        not null,
  prev_hash       text        not null,
  hash            text        not null,
  created_at      timestamptz not null,
  unique (client, idempotency_key)
);
create index journal_entries_currency_seq_idx on journal_entries (currency, seq);
create index journal_entries_ref_idx on journal_entries (ref);

create table postings (
  id         bigserial primary key,
  entry_seq  bigint not null references journal_entries (seq),
  account_id text   not null,
  currency   text   not null,
  amount     bigint not null check (amount <> 0),
  foreign key (account_id, currency) references accounts (id, currency)
);
create index postings_entry_idx on postings (entry_seq);
create index postings_account_idx on postings (account_id, currency);

-- Derived cache of per-account balances; rebuildable from postings and audited against them.
create table balances (
  account_id text   not null,
  currency   text   not null,
  balance    bigint not null,
  primary key (account_id, currency)
);

-- One row per currency; locking it serialises postings within a currency and keeps the hash chain linear.
create table chain_heads (
  currency  text primary key,
  last_hash text   not null,
  last_seq  bigint not null
);

-- Defence in depth: the service validates too, but the database refuses unbalanced or mixed-currency entries.
create function check_entry_balanced() returns trigger language plpgsql as $$
begin
  if exists (
    select 1 from postings where entry_seq = new.entry_seq
    group by entry_seq having sum(amount) <> 0 or count(distinct currency) <> 1
  ) then
    raise exception 'unbalanced or mixed-currency journal entry %', new.entry_seq using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger postings_balanced
  after insert on postings
  deferrable initially deferred
  for each row execute function check_entry_balanced();

create function forbid_mutation() returns trigger language plpgsql as $$
begin
  raise exception 'ledger is append-only (% on %)', tg_op, tg_table_name using errcode = '55000';
end $$;

create trigger journal_entries_immutable before update or delete on journal_entries
  for each row execute function forbid_mutation();
create trigger postings_immutable before update or delete on postings
  for each row execute function forbid_mutation();
create trigger journal_entries_no_truncate before truncate on journal_entries
  for each statement execute function forbid_mutation();
create trigger postings_no_truncate before truncate on postings
  for each statement execute function forbid_mutation();
```

**`services/ledger/src/hash.ts`**

```ts
import { createHash } from 'node:crypto';
import type { PostingInput } from '@gp/contracts';

export const GENESIS_HASH = '0'.repeat(64);

export interface HashInput {
  prevHash: string;
  id: string;
  client: string;
  idempotencyKey: string;
  kind: string;
  ref: string | null;
  currency: string;
  postings: PostingInput[];
  createdAt: Date;
}

export const sortPostings = (postings: PostingInput[]): PostingInput[] =>
  [...postings].sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0));

/** SHA-256 over the entry's content and the previous entry's hash in the same currency chain. */
export function computeHash(i: HashInput): string {
  const postings = sortPostings(i.postings).map((p) => `${p.accountId}:${p.amount}`).join(',');
  const material = [i.prevHash, i.id, i.client, i.idempotencyKey, i.kind, i.ref ?? '', i.currency, postings, i.createdAt.toISOString()].join('|');
  return createHash('sha256').update(material).digest('hex');
}
```

**`services/ledger/src/migrations.ts`**

```ts
import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const ledgerMigrations: MigrationSource = {
  name: 'ledger',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};
```

**`services/ledger/src/ledger.ts`**

```ts
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from '@gp/db';
import { withTx } from '@gp/db';
import { enqueue } from '@gp/outbox';
import { fingerprint } from '@gp/idempotency';
import { isCurrencyCode } from '@gp/money';
import {
  ErrorCode, PlatformError, accountAllowsNegative, isValidAccountId,
  type AccountBalance, type LedgerEntry, type PostEntryRequest, type PostResult, type PostingInput,
} from '@gp/contracts';
import { GENESIS_HASH, computeHash, sortPostings } from './hash';

function validate(req: PostEntryRequest): void {
  const bad = (msg: string): never => { throw new PlatformError(ErrorCode.VALIDATION, msg); };
  if (!req.client) bad('client is required');
  if (!req.idempotencyKey) bad('idempotencyKey is required');
  if (!req.kind) bad('kind is required');
  if (!isCurrencyCode(req.currency)) bad(`invalid currency: ${req.currency}`);
  if (req.postings.length < 2) bad('an entry needs at least two postings');
  const seen = new Set<string>();
  let sum = 0n;
  for (const p of req.postings) {
    if (!isValidAccountId(p.accountId)) bad(`invalid account id: ${p.accountId}`);
    if (seen.has(p.accountId)) bad(`duplicate account in entry: ${p.accountId}`);
    seen.add(p.accountId);
    if (typeof p.amount !== 'bigint' || p.amount === 0n) bad('posting amounts must be non-zero bigints');
    sum += p.amount;
  }
  if (sum !== 0n) bad(`entry does not balance (sum ${sum})`);
}

async function loadEntry(c: Pick<PoolClient, 'query'>, row: any): Promise<LedgerEntry> {
  const postings = await c.query('select account_id, amount from postings where entry_seq = $1 order by id', [row.seq]);
  return {
    id: row.id,
    seq: Number(row.seq),
    client: row.client,
    idempotencyKey: row.idempotency_key,
    kind: row.kind,
    ref: row.ref,
    currency: row.currency,
    postings: postings.rows.map((p) => ({ accountId: p.account_id, amount: BigInt(p.amount) })),
    prevHash: row.prev_hash,
    hash: row.hash,
    createdAt: row.created_at,
  };
}

async function postInTx(c: PoolClient, req: PostEntryRequest, requestHash: string): Promise<PostResult> {
  await c.query('insert into chain_heads(currency, last_hash, last_seq) values ($1, $2, 0) on conflict do nothing', [req.currency, GENESIS_HASH]);
  const head = (await c.query('select last_hash from chain_heads where currency = $1 for update', [req.currency])).rows[0];

  const existing = await c.query('select * from journal_entries where client = $1 and idempotency_key = $2', [req.client, req.idempotencyKey]);
  if (existing.rowCount) {
    const row = existing.rows[0];
    if (row.request_hash !== requestHash) {
      throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'idempotency key reused with a different request', { idempotencyKey: req.idempotencyKey });
    }
    return { entry: await loadEntry(c, row), replayed: true };
  }

  const id = randomUUID();
  const createdAt = new Date();
  const ref = req.ref ?? null;
  const hash = computeHash({ prevHash: head.last_hash, id, client: req.client, idempotencyKey: req.idempotencyKey, kind: req.kind, ref, currency: req.currency, postings: req.postings, createdAt });

  const inserted = await c.query(
    `insert into journal_entries (id, client, idempotency_key, request_hash, kind, ref, currency, prev_hash, hash, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning seq`,
    [id, req.client, req.idempotencyKey, requestHash, req.kind, ref, req.currency, head.last_hash, hash, createdAt],
  );
  const seq = Number(inserted.rows[0].seq);

  for (const p of req.postings) {
    await c.query('insert into accounts (id, currency, allow_negative) values ($1,$2,$3) on conflict do nothing', [p.accountId, req.currency, accountAllowsNegative(p.accountId)]);
    await c.query('insert into postings (entry_seq, account_id, currency, amount) values ($1,$2,$3,$4)', [seq, p.accountId, req.currency, p.amount.toString()]);
    const bal = await c.query(
      `insert into balances (account_id, currency, balance) values ($1,$2,$3)
       on conflict (account_id, currency) do update set balance = balances.balance + excluded.balance
       returning balance`,
      [p.accountId, req.currency, p.amount.toString()],
    );
    if (BigInt(bal.rows[0].balance) < 0n && !accountAllowsNegative(p.accountId)) {
      throw new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, `insufficient funds in ${p.accountId}`, { accountId: p.accountId, currency: req.currency });
    }
  }

  await c.query('update chain_heads set last_hash = $2, last_seq = $3 where currency = $1', [req.currency, hash, seq]);

  const entry: LedgerEntry = { id, seq, client: req.client, idempotencyKey: req.idempotencyKey, kind: req.kind, ref, currency: req.currency, postings: req.postings, prevHash: head.last_hash, hash, createdAt };
  await enqueue(c, 'ledger.entry.posted', id, { id, seq, kind: req.kind, ref, currency: req.currency, postings: req.postings });
  return { entry, replayed: false };
}

/** Atomically appends one balanced single-currency entry. Replaying the same (client, key, payload) returns the original. */
export async function postEntry(pool: Pool, req: PostEntryRequest): Promise<PostResult> {
  validate(req);
  const requestHash = fingerprint({ kind: req.kind, ref: req.ref ?? null, currency: req.currency, postings: sortPostings(req.postings) });
  for (let attempt = 0; ; attempt++) {
    try {
      return await withTx(pool, (c) => postInTx(c, req, requestHash));
    } catch (e: any) {
      // Two first-time posts with one key can race on the unique index; the retry will see the winner and replay it.
      if (e?.code === '23505' && attempt === 0) continue;
      throw e;
    }
  }
}

export async function findEntry(pool: Pool, client: string, idempotencyKey: string): Promise<LedgerEntry | null> {
  const r = await pool.query('select * from journal_entries where client = $1 and idempotency_key = $2', [client, idempotencyKey]);
  return r.rowCount ? loadEntry(pool, r.rows[0]) : null;
}

export async function getBalance(pool: Pool, currency: string, accountId: string): Promise<bigint> {
  const r = await pool.query('select balance from balances where currency = $1 and account_id = $2', [currency, accountId]);
  return r.rowCount ? BigInt(r.rows[0].balance) : 0n;
}

export async function listBalances(pool: Pool, currency: string, prefix: string): Promise<AccountBalance[]> {
  const like = `${prefix.replace(/[\\%_]/g, '\\$&')}%`;
  const r = await pool.query(
    "select account_id, balance from balances where currency = $1 and account_id like $2 escape '\\' and balance <> 0 order by account_id",
    [currency, like],
  );
  return r.rows.map((row) => ({ accountId: row.account_id, balance: BigInt(row.balance) }));
}

export interface AuditReport {
  currency: string;
  entries: number;
  chainOk: boolean;
  brokenAtSeq: number | null;
  balanceMismatches: { accountId: string; expected: bigint; actual: bigint }[];
  currencyNetZero: boolean;
}

/** Re-verifies the hash chain, rebuilds balances from postings, and checks the currency nets to zero. */
export async function audit(pool: Pool, currency: string): Promise<AuditReport> {
  const entries = await pool.query('select * from journal_entries where currency = $1 order by seq', [currency]);
  let prev = GENESIS_HASH;
  let brokenAtSeq: number | null = null;
  for (const row of entries.rows) {
    const entry = await loadEntry(pool, row);
    const expected = computeHash({ ...entry, prevHash: prev });
    if (row.prev_hash !== prev || row.hash !== expected) { brokenAtSeq = entry.seq; break; }
    prev = row.hash;
  }

  const rebuilt = await pool.query('select account_id, sum(amount)::text as total from postings where currency = $1 group by account_id', [currency]);
  const cached = await pool.query('select account_id, balance from balances where currency = $1', [currency]);
  const expectedMap = new Map(rebuilt.rows.map((r) => [r.account_id as string, BigInt(r.total)]));
  const actualMap = new Map(cached.rows.map((r) => [r.account_id as string, BigInt(r.balance)]));
  const mismatches: AuditReport['balanceMismatches'] = [];
  for (const id of new Set([...expectedMap.keys(), ...actualMap.keys()])) {
    const expected = expectedMap.get(id) ?? 0n;
    const actual = actualMap.get(id) ?? 0n;
    if (expected !== actual) mismatches.push({ accountId: id, expected, actual });
  }
  const net = [...expectedMap.values()].reduce((a, b) => a + b, 0n);

  return { currency, entries: entries.rowCount ?? 0, chainOk: brokenAtSeq === null, brokenAtSeq, balanceMismatches: mismatches, currencyNetZero: net === 0n };
}

export type { PostingInput };
```

**`services/ledger/src/index.ts`**

```ts
export * from './ledger';
export * from './hash';
export * from './migrations';
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/ledger/src/ledger.test.ts`
Expected: PASS — 11 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/ledger
git commit -m "feat(ledger): append-only hash-chained double-entry ledger"
```


### Task 7: Ledger property test

**Files:**
- Create: `services/ledger/src/ledger.property.test.ts`

**Interfaces:**
- Consumes: `postEntry`, `getBalance`, `audit`, `ledgerMigrations` from Task 6.

- [ ] **Step 1: Write the property test**

**`services/ledger/src/ledger.property.test.ts`**

```ts
import { afterAll, beforeAll, describe, it } from 'vitest';
import fc from 'fast-check';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { PlatformError } from '@gp/contracts';
import { audit, getBalance, postEntry } from './ledger';
import { ledgerMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('ledger_prop', [outboxMigrations, ledgerMigrations]); });
afterAll(async () => { await db.drop(); });

const accounts = ['player:p1:cash', 'player:p2:cash', 'player:p3:cash', 'house:wagers'];
const transfer = fc.record({
  from: fc.constantFrom(...accounts),
  to: fc.constantFrom(...accounts),
  amount: fc.bigInt({ min: 1n, max: 5_000n }),
});

describe('ledger invariants (property)', () => {
  it('keeps every currency at net zero, never overdraws players, and keeps balances equal to postings', async () => {
    let run = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(transfer, { minLength: 1, maxLength: 25 }), async (transfers) => {
        run++;
        const currency = `P${run}`;
        await postEntry(db.pool, {
          client: 'prop', idempotencyKey: `seed-${currency}`, kind: 'seed', currency,
          postings: [{ accountId: 'external:deposits', amount: -10_000n }, { accountId: 'player:p1:cash', amount: 10_000n }],
        });
        for (const [i, t] of transfers.entries()) {
          if (t.from === t.to) continue;
          try {
            await postEntry(db.pool, {
              client: 'prop', idempotencyKey: `${currency}-${i}`, kind: 'move', currency,
              postings: [{ accountId: t.from, amount: -t.amount }, { accountId: t.to, amount: t.amount }],
            });
          } catch (e) {
            if (!(e instanceof PlatformError) || e.code !== 'INSUFFICIENT_FUNDS') throw e;
          }
        }
        const report = await audit(db.pool, currency);
        if (!report.chainOk || !report.currencyNetZero || report.balanceMismatches.length) throw new Error(`audit failed: ${JSON.stringify(report, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
        for (const a of accounts.filter((x) => x.startsWith('player:'))) {
          if ((await getBalance(db.pool, currency, a)) < 0n) throw new Error(`${a} went negative`);
        }
      }),
      { numRuns: 25 },
    );
  });
});
```

- [ ] **Step 2: Run it**

Run: `npx vitest run services/ledger/src/ledger.property.test.ts`
Expected: PASS — 1 test (25 random transfer sequences, each audited). If it ever fails, fast-check prints a minimal failing sequence: that is a real ledger bug, fix `ledger.ts`, never the test.

- [ ] **Step 3: Commit**

```bash
git add services/ledger/src/ledger.property.test.ts
git commit -m "test(ledger): property test for net-zero, no-overdraw and balance integrity"
```


### Task 8: Ledger HTTP API, http-kit and ledger client

**Files:**
- Create: `packages/http-kit/src/index.ts`, `services/ledger/src/app.ts`, `services/ledger/src/app.test.ts`, `packages/ledger-client/src/index.ts`
- Modify: `services/ledger/src/index.ts`

**Interfaces:**
- Consumes: ledger functions from Task 6, `PostEntryBody`, `entryToJson`, `entryFromJson`, `requestToJson`.
- Produces: `createApp()` (Fastify with typed error handler), `buildLedgerApp(pool)`, `HttpLedgerClient(baseUrl, timeoutMs?)` implementing `LedgerClient`. Wire: `POST /v1/entries`, `GET /v1/entries/lookup`, `GET /v1/balances/:currency[/:accountId]`, `GET /v1/audit/:currency`.

- [ ] **Step 1: Write the failing test**

**`services/ledger/src/app.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { HttpLedgerClient } from '@gp/ledger-client';
import { ErrorCode } from '@gp/contracts';
import { buildLedgerApp } from './app';
import { ledgerMigrations } from './migrations';

let db: TestDatabase;
let app: ReturnType<typeof buildLedgerApp>;
let client: HttpLedgerClient;

beforeAll(async () => {
  db = await createTestDatabase('ledger_http', [outboxMigrations, ledgerMigrations]);
  app = buildLedgerApp(db.pool);
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  client = new HttpLedgerClient(url);
});
afterAll(async () => { await app.close(); await db.drop(); });

const dep = (k: string, amount: bigint) => ({
  client: 'http', idempotencyKey: k, kind: 'deposit', currency: 'USD',
  postings: [{ accountId: 'external:deposits', amount: -amount }, { accountId: 'player:h1:cash', amount }],
});

describe('ledger HTTP + client', () => {
  it('posts, replays, finds and reads balances over HTTP with bigint fidelity', async () => {
    const big = 9_007_199_254_740_993n;
    const first = await client.post(dep('big', big));
    expect(first.replayed).toBe(false);
    expect((await client.post(dep('big', big))).replayed).toBe(true);
    expect((await client.find('http', 'big'))?.id).toBe(first.entry.id);
    expect(await client.find('http', 'nope')).toBeNull();
    expect(await client.balance('USD', 'player:h1:cash')).toBe(big);
    expect(await client.balances('USD', 'player:h1')).toEqual([{ accountId: 'player:h1:cash', balance: big }]);
  });

  it('maps ledger errors back to platform error codes', async () => {
    await expect(client.post({ ...dep('ov', 1n), postings: [{ accountId: 'player:h1:cash', amount: -(10n ** 18n) }, { accountId: 'house:wagers', amount: 10n ** 18n }] }))
      .rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    await expect(client.post({ ...dep('big', 1n) })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(client.post({ ...dep('bad', 1n), currency: 'usd' })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('fails closed when the ledger is unreachable', async () => {
    const dead = new HttpLedgerClient('http://127.0.0.1:1', 500);
    await expect(dead.post(dep('x', 1n))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
  });

  it('serves the audit report', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/audit/USD' });
    expect(res.json()).toMatchObject({ chainOk: true, currencyNetZero: true, balanceMismatches: [] });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/ledger/src/app.test.ts`
Expected: FAIL — cannot resolve `./app`.

- [ ] **Step 3: Write the implementation**

**`packages/http-kit/src/index.ts`**

```ts
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { ErrorCode, PlatformError, httpStatusFor } from '@gp/contracts';

/** A Fastify app whose errors always come back as { error: { code, message, detail } }. */
export function createApp(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof PlatformError) {
      return reply.status(httpStatusFor(err.code)).send({ error: { code: err.code, message: err.message, detail: err.detail } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: ErrorCode.VALIDATION, message: 'invalid request', detail: { issues: err.issues } } });
    }
    app.log.error(err);
    return reply.status(500).send({ error: { code: ErrorCode.INTERNAL, message: 'internal error', detail: {} } });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: ErrorCode.NOT_FOUND, message: 'route not found', detail: {} } }));
  return app;
}

export type { FastifyInstance };
```

**`services/ledger/src/app.ts`**

```ts
import type { Pool } from '@gp/db';
import { createApp, type FastifyInstance } from '@gp/http-kit';
import { ErrorCode, PlatformError, PostEntryBody, entryToJson } from '@gp/contracts';
import { audit, findEntry, getBalance, listBalances, postEntry } from './ledger';

/** Internal API: reachable only from other platform services, never from players. */
export function buildLedgerApp(pool: Pool): FastifyInstance {
  const app = createApp();

  app.post('/v1/entries', async (req, reply) => {
    const body = PostEntryBody.parse(req.body);
    const result = await postEntry(pool, { ...body, postings: body.postings.map((p) => ({ accountId: p.accountId, amount: BigInt(p.amount) })) });
    return reply.status(result.replayed ? 200 : 201).send({ entry: entryToJson(result.entry), replayed: result.replayed });
  });

  app.get('/v1/entries/lookup', async (req) => {
    const { client, key } = req.query as { client?: string; key?: string };
    if (!client || !key) throw new PlatformError(ErrorCode.VALIDATION, 'client and key are required');
    const entry = await findEntry(pool, client, key);
    if (!entry) throw new PlatformError(ErrorCode.NOT_FOUND, 'entry not found');
    return { entry: entryToJson(entry) };
  });

  app.get('/v1/balances/:currency/:accountId', async (req) => {
    const { currency, accountId } = req.params as { currency: string; accountId: string };
    return { balance: (await getBalance(pool, currency, accountId)).toString() };
  });

  app.get('/v1/balances/:currency', async (req) => {
    const { currency } = req.params as { currency: string };
    const { prefix = '' } = req.query as { prefix?: string };
    const rows = await listBalances(pool, currency, prefix);
    return { balances: rows.map((r) => ({ accountId: r.accountId, balance: r.balance.toString() })) };
  });

  app.get('/v1/audit/:currency', async (req) => {
    const { currency } = req.params as { currency: string };
    const r = await audit(pool, currency);
    return { ...r, balanceMismatches: r.balanceMismatches.map((m) => ({ accountId: m.accountId, expected: m.expected.toString(), actual: m.actual.toString() })) };
  });

  return app;
}
```

**`packages/ledger-client/src/index.ts`**

```ts
import {
  ErrorCode, PlatformError, entryFromJson, requestToJson,
  type AccountBalance, type LedgerClient, type LedgerEntry, type LedgerEntryJson, type PostEntryRequest, type PostResult,
} from '@gp/contracts';

/** HTTP client for the ledger service. Network failures fail closed as LEDGER_UNAVAILABLE. */
export class HttpLedgerClient implements LedgerClient {
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5000) {}

  private async call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'ledger unreachable', { cause: String(e) });
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = json?.error;
      if (err?.code && err.code in ErrorCode) throw new PlatformError(err.code, err.message, err.detail ?? {});
      throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, `ledger returned ${res.status}`);
    }
    return { status: res.status, json };
  }

  async post(req: PostEntryRequest): Promise<PostResult> {
    const { json } = await this.call('POST', '/v1/entries', requestToJson(req));
    return { entry: entryFromJson(json.entry as LedgerEntryJson), replayed: json.replayed };
  }

  async find(client: string, idempotencyKey: string): Promise<LedgerEntry | null> {
    try {
      const { json } = await this.call('GET', `/v1/entries/lookup?client=${encodeURIComponent(client)}&key=${encodeURIComponent(idempotencyKey)}`);
      return entryFromJson(json.entry as LedgerEntryJson);
    } catch (e) {
      if (e instanceof PlatformError && e.code === ErrorCode.NOT_FOUND) return null;
      throw e;
    }
  }

  async balance(currency: string, accountId: string): Promise<bigint> {
    const { json } = await this.call('GET', `/v1/balances/${currency}/${encodeURIComponent(accountId)}`);
    return BigInt(json.balance);
  }

  async balances(currency: string, prefix: string): Promise<AccountBalance[]> {
    const { json } = await this.call('GET', `/v1/balances/${currency}?prefix=${encodeURIComponent(prefix)}`);
    return json.balances.map((b: { accountId: string; balance: string }) => ({ accountId: b.accountId, balance: BigInt(b.balance) }));
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/ledger/src/app.test.ts`
Expected: PASS — 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add packages/http-kit packages/ledger-client services/ledger
git commit -m "feat(ledger): HTTP API and HTTP ledger client"
```

**Also update** the ledger barrel so other services can import the app:

**`services/ledger/src/index.ts`**

```ts
export * from './ledger';
export * from './hash';
export * from './migrations';
export * from './app';
```


### Task 9: Wallet: reserve, settle, refund, reaper, reconciliation

**Files:**
- Create: `services/wallet/migrations/001_wallet.sql`, `services/wallet/src/{rules.ts,migrations.ts,wallet.ts,reconcile.ts,index.ts,testkit.ts,wallet.test.ts}`

**Interfaces:**
- Consumes: `LedgerClient`, `HttpLedgerClient`, `buildLedgerApp`, `ledgerMigrations`, `audit`, `playerAccount`, `HOUSE_WAGERS`, `HOUSE_PAYOUTS`, `EXTERNAL_DEPOSITS`.
- Produces: `class Wallet` with `deposit`, `balance`, `getReservation`, `reserve`, `settleBet`, `settleRound`, `refundBet`, `refundRound`, `expireStale`; `RulesClient`, `allowAllRules`; `reconcileReserved(pool, ledger, currency)`; `walletMigrations`; test helpers `startHarness`, `FlakyLedger`.
- Ledger idempotency keys used (client `wallet`): `deposit:<key>`, `reserve:<betId>`, `settle:<betId>`, `refund:<betId>`, `expire:<betId>`.

- [ ] **Step 1: Write the failing test**

**`services/wallet/src/wallet.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { audit } from '@gp/ledger';
import { ErrorCode } from '@gp/contracts';
import { reconcileReserved } from './reconcile';
import { startHarness, type Harness } from './testkit';

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.stop(); });

let n = 0;
const ids = () => { n++; return { player: `p${n}`, bet: `bet${n}`, round: `round${n}` }; };
const funded = async (amount = 1000n, currency = 'USD') => {
  const i = ids();
  await h.wallet.deposit({ playerId: i.player, currency, amount, idempotencyKey: `dep-${i.player}` });
  return i;
};

describe('reserve', () => {
  it('moves funds from cash to reserved', async () => {
    const i = await funded();
    const r = await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 300n });
    expect(r.state).toBe('RESERVED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 700n, reserved: 300n });
  });

  it('rejects an overdraw, records it as REJECTED, and keeps rejecting on retry', async () => {
    const i = await funded(100n);
    const req = { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 101n };
    await expect(h.wallet.reserve(req)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    await expect(h.wallet.reserve(req)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect((await h.wallet.getReservation(i.bet))!.state).toBe('REJECTED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 100n, reserved: 0n });
  });

  it('is idempotent per betId, including under concurrency, and rejects changed parameters', async () => {
    const i = await funded();
    const req = { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 250n };
    const results = await Promise.all(Array.from({ length: 6 }, () => h.wallet.reserve(req)));
    expect(results.every((r) => r.state === 'RESERVED')).toBe(true);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 750n, reserved: 250n });
    await expect(h.wallet.reserve({ ...req, amount: 251n })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('refuses unknown currencies and non-positive amounts', async () => {
    const i = await funded();
    await expect(h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'XXX', amount: 1n })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 0n })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });
});

describe('settle', () => {
  it('pays a win from the house and moves the stake to house wagers', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    const s = await h.wallet.settleBet(i.bet, 250n);
    expect(s.state).toBe('SETTLED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1150n, reserved: 0n });
  });

  it('takes the stake on a loss', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    await h.wallet.settleBet(i.bet, 0n);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 900n, reserved: 0n });
  });

  it('is idempotent, and refuses a different payout for an already-settled bet', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    await h.wallet.settleBet(i.bet, 50n);
    await h.wallet.settleBet(i.bet, 50n);
    await expect(h.wallet.settleBet(i.bet, 60n)).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 950n, reserved: 0n });
  });

  it('settles a whole round and refuses bets from another round', async () => {
    const a = await funded();
    const b = await funded();
    await h.wallet.reserve({ betId: a.bet, roundId: 'shared', playerId: a.player, currency: 'USD', amount: 100n });
    await h.wallet.reserve({ betId: b.bet, roundId: 'shared', playerId: b.player, currency: 'USD', amount: 100n });
    await h.wallet.settleRound('shared', [{ betId: a.bet, payout: 200n }, { betId: b.bet, payout: 0n }]);
    expect((await h.wallet.balance(a.player, 'USD')).cash).toBe(1100n);
    expect((await h.wallet.balance(b.player, 'USD')).cash).toBe(900n);
    await expect(h.wallet.settleRound('other', [{ betId: a.bet, payout: 0n }])).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});

describe('refund', () => {
  it('returns a reservation to cash and is idempotent', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 400n });
    await h.wallet.refundBet(i.bet);
    await h.wallet.refundBet(i.bet);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
  });

  it('refunds every open bet in a round', async () => {
    const a = await funded();
    const b = await funded();
    await h.wallet.reserve({ betId: a.bet, roundId: 'void1', playerId: a.player, currency: 'USD', amount: 10n });
    await h.wallet.reserve({ betId: b.bet, roundId: 'void1', playerId: b.player, currency: 'USD', amount: 20n });
    expect(await h.wallet.refundRound('void1')).toHaveLength(2);
    expect((await h.wallet.balance(b.player, 'USD')).cash).toBe(1000n);
  });

  it('cannot refund a settled bet or settle a refunded one', async () => {
    const s = await funded();
    await h.wallet.reserve({ betId: s.bet, roundId: s.round, playerId: s.player, currency: 'USD', amount: 10n });
    await h.wallet.settleBet(s.bet, 0n);
    await expect(h.wallet.refundBet(s.bet)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    const r = await funded();
    await h.wallet.reserve({ betId: r.bet, roundId: r.round, playerId: r.player, currency: 'USD', amount: 10n });
    await h.wallet.refundBet(r.bet);
    await expect(h.wallet.settleBet(r.bet, 5n)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
  });

  it('lets exactly one of a concurrent settle and refund win, with no double spend', async () => {
    const i = await funded();
    const other = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    await h.wallet.reserve({ betId: other.bet, roundId: other.round, playerId: other.player, currency: 'USD', amount: 100n });
    const results = await Promise.allSettled([h.wallet.settleBet(i.bet, 0n), h.wallet.refundBet(i.bet)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await h.wallet.balance(i.player, 'USD')).reserved).toBe(0n);
    expect((await h.wallet.balance(other.player, 'USD')).reserved).toBe(100n);
  });
});

describe('failure handling', () => {
  it('recovers when the ledger applied a settle but the response was lost', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.settleBet(i.bet, 300n)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    expect((await h.wallet.getReservation(i.bet))!.state).toBe('RESERVED');
    await h.wallet.settleBet(i.bet, 300n);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1200n, reserved: 0n });
  });

  it('recovers a reserve whose ledger response was lost', async () => {
    const i = await funded();
    const req = { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n };
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.reserve(req)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    expect((await h.wallet.getReservation(i.bet))!.state).toBe('PENDING');
    expect((await h.wallet.reserve(req)).state).toBe('RESERVED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 900n, reserved: 100n });
  });
});

describe('reaper', () => {
  it('refunds reservations that outlive their round, and only those', async () => {
    const stale = await funded();
    const fresh = await funded();
    await h.wallet.reserve({ betId: stale.bet, roundId: stale.round, playerId: stale.player, currency: 'USD', amount: 100n, ttlMs: 1000 });
    await h.wallet.reserve({ betId: fresh.bet, roundId: fresh.round, playerId: fresh.player, currency: 'USD', amount: 100n, ttlMs: 3_600_000 });
    h.clock.now = new Date(Date.now() + 5000);
    const expired = await h.wallet.expireStale();
    expect(expired.map((r) => r.betId)).toEqual([stale.bet]);
    expect((await h.wallet.getReservation(stale.bet))!.state).toBe('EXPIRED');
    expect(await h.wallet.balance(stale.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
    expect((await h.wallet.balance(fresh.player, 'USD')).reserved).toBe(100n);
    expect(await h.wallet.expireStale()).toEqual([]);
    h.clock.now = new Date();
  });

  it('clears a PENDING reservation whether or not the ledger write landed', async () => {
    const landed = await funded();
    const lost = await funded();
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.reserve({ betId: landed.bet, roundId: landed.round, playerId: landed.player, currency: 'USD', amount: 100n, ttlMs: 1000 })).rejects.toBeTruthy();
    // a PENDING row whose ledger write never happened
    await h.walletDb.pool.query(
      "insert into reservations (bet_id, round_id, player_id, currency, amount, state, expires_at) values ($1,$2,$3,'USD',100,'PENDING', now() + interval '1 second')",
      [lost.bet, lost.round, lost.player],
    );
    h.clock.now = new Date(Date.now() + 5000);
    expect(await h.wallet.expireStale()).toHaveLength(2);
    expect(await h.wallet.balance(landed.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
    expect(await h.wallet.balance(lost.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
    h.clock.now = new Date();
  });
});

describe('multi-currency and rules', () => {
  it('keeps currencies independent', async () => {
    const i = ids();
    await h.wallet.deposit({ playerId: i.player, currency: 'USD', amount: 500n, idempotencyKey: `u-${i.player}` });
    await h.wallet.deposit({ playerId: i.player, currency: 'GC', amount: 9000n, idempotencyKey: `g-${i.player}` });
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'GC', amount: 4000n });
    expect(await h.wallet.balance(i.player, 'GC')).toEqual({ cash: 5000n, reserved: 4000n });
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 500n, reserved: 0n });
  });

  it('refuses a bet the rules service denies, without touching money or leaving a reservation', async () => {
    const denied = await startHarness({ checkBet: async () => ({ allowed: false, rule: 'daily_loss_limit', reason: 'daily loss limit reached' }) });
    try {
      await denied.wallet.deposit({ playerId: 'rp', currency: 'USD', amount: 100n, idempotencyKey: 'd' });
      await expect(denied.wallet.reserve({ betId: 'rb', roundId: 'rr', playerId: 'rp', currency: 'USD', amount: 10n }))
        .rejects.toMatchObject({ code: ErrorCode.RULE_VIOLATION, detail: { rule: 'daily_loss_limit' } });
      expect(await denied.wallet.getReservation('rb')).toBeNull();
      expect(await denied.wallet.balance('rp', 'USD')).toEqual({ cash: 100n, reserved: 0n });
    } finally {
      await denied.stop();
    }
  });
});

describe('reconciliation and audit', () => {
  it('finds no mismatch on a healthy system and flags drift', async () => {
    expect(await reconcileReserved(h.walletDb.pool, h.ledger, 'USD')).toEqual([]);
    const i = await funded();
    // money moved to reserved in the ledger with no wallet reservation behind it
    await h.ledger.post({
      client: 'rogue', idempotencyKey: `drift-${i.player}`, kind: 'drift', currency: 'USD',
      postings: [{ accountId: `player:${i.player}:cash`, amount: -5n }, { accountId: `player:${i.player}:reserved`, amount: 5n }],
    });
    expect(await reconcileReserved(h.walletDb.pool, h.ledger, 'USD')).toEqual([{ playerId: i.player, walletReserved: 0n, ledgerReserved: 5n }]);
  });

  it('leaves the ledger audit-clean after everything above', async () => {
    for (const currency of ['USD', 'GC']) {
      expect(await audit(h.ledgerDb.pool, currency)).toMatchObject({ chainOk: true, currencyNetZero: true, balanceMismatches: [] });
    }
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/wallet/src/wallet.test.ts`
Expected: FAIL — cannot resolve `./testkit` and `./reconcile`.

- [ ] **Step 3: Write the implementation**

First create the test harness the tests import. It starts a real ledger service and databases, and can simulate a lost ledger response:

**`services/wallet/src/testkit.ts`**

```ts
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { HttpLedgerClient } from '@gp/ledger-client';
import { buildLedgerApp, ledgerMigrations } from '@gp/ledger';
import type { LedgerClient, PostEntryRequest, PostResult } from '@gp/contracts';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { Wallet } from './wallet';
import { walletMigrations } from './migrations';
import { allowAllRules, type RulesClient } from './rules';

/** Wraps a ledger client and can simulate "the ledger applied the write but the response was lost". */
export class FlakyLedger implements LedgerClient {
  loseNextPostResponse = false;
  constructor(private readonly inner: LedgerClient) {}
  async post(req: PostEntryRequest): Promise<PostResult> {
    const result = await this.inner.post(req);
    if (this.loseNextPostResponse) {
      this.loseNextPostResponse = false;
      throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'simulated lost response');
    }
    return result;
  }
  find = (c: string, k: string) => this.inner.find(c, k);
  balance = (cur: string, a: string) => this.inner.balance(cur, a);
  balances = (cur: string, p: string) => this.inner.balances(cur, p);
}

export interface Harness {
  ledgerDb: TestDatabase;
  walletDb: TestDatabase;
  ledger: FlakyLedger;
  clock: { now: Date };
  wallet: Wallet;
  stop(): Promise<void>;
}

export async function startHarness(rules: RulesClient = allowAllRules): Promise<Harness> {
  const ledgerDb = await createTestDatabase('w_ledger', [outboxMigrations, ledgerMigrations]);
  const walletDb = await createTestDatabase('w_wallet', [outboxMigrations, walletMigrations]);
  const app = buildLedgerApp(ledgerDb.pool);
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const ledger = new FlakyLedger(new HttpLedgerClient(url));
  const clock = { now: new Date() };
  const wallet = new Wallet({ pool: walletDb.pool, ledger, rules, now: () => clock.now });
  return {
    ledgerDb, walletDb, ledger, clock, wallet,
    async stop() { await app.close(); await ledgerDb.drop(); await walletDb.drop(); },
  };
}
```

Then the implementation:

**`services/wallet/migrations/001_wallet.sql`**

```sql
create table currencies (
  code             text primary key,
  kind             text    not null check (kind in ('real', 'sweeps', 'virtual')),
  exponent         int     not null check (exponent between 0 and 8),
  cashout_allowed  boolean not null,
  active           boolean not null default true
);

-- Example currencies; production currency configuration is managed through the rules/admin work in a later plan.
insert into currencies (code, kind, exponent, cashout_allowed) values
  ('USD', 'real',    2, true),
  ('SC',  'sweeps',  2, true),
  ('GC',  'virtual', 2, false);

create table reservations (
  bet_id      text primary key,
  round_id    text   not null,
  player_id   text   not null,
  currency    text   not null references currencies (code),
  amount      bigint not null check (amount > 0),
  state       text   not null check (state in ('PENDING', 'RESERVED', 'SETTLED', 'REFUNDED', 'EXPIRED', 'REJECTED')),
  payout      bigint check (payout >= 0),
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index reservations_round_idx on reservations (round_id);
create index reservations_expiry_idx on reservations (expires_at) where state in ('PENDING', 'RESERVED');
```

**`services/wallet/src/rules.ts`**

```ts
export interface BetCheck {
  playerId: string;
  currency: string;
  currencyKind: 'real' | 'sweeps' | 'virtual';
  roundId: string;
  amount: bigint;
}

export type RulesVerdict = { allowed: true } | { allowed: false; rule: string; reason: string };

/** The wallet asks this before accepting a bet. The real implementation arrives with the rules service. */
export interface RulesClient {
  checkBet(check: BetCheck): Promise<RulesVerdict>;
}

export const allowAllRules: RulesClient = { checkBet: async () => ({ allowed: true }) };
```

**`services/wallet/src/migrations.ts`**

```ts
import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const walletMigrations: MigrationSource = {
  name: 'wallet',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};
```

**`services/wallet/src/wallet.ts`**

```ts
import type { Pool, PoolClient } from '@gp/db';
import { withTx } from '@gp/db';
import { enqueue } from '@gp/outbox';
import {
  ErrorCode, EXTERNAL_DEPOSITS, HOUSE_PAYOUTS, HOUSE_WAGERS, PLAYER_ID_RE, PlatformError, playerAccount,
  type CurrencyKind, type LedgerClient, type PostingInput,
} from '@gp/contracts';
import type { RulesClient } from './rules';

export type ReservationState = 'PENDING' | 'RESERVED' | 'SETTLED' | 'REFUNDED' | 'EXPIRED' | 'REJECTED';

export interface Reservation {
  betId: string;
  roundId: string;
  playerId: string;
  currency: string;
  amount: bigint;
  state: ReservationState;
  payout: bigint | null;
  expiresAt: Date;
}

export interface ReserveRequest {
  betId: string;
  roundId: string;
  playerId: string;
  currency: string;
  amount: bigint;
  /** How long an unsettled reservation lives before the reaper refunds it. */
  ttlMs?: number;
}

export interface WalletDeps {
  pool: Pool;
  ledger: LedgerClient;
  rules: RulesClient;
  now?: () => Date;
  defaultTtlMs?: number;
}

const LEDGER_CLIENT = 'wallet';

const toReservation = (r: any): Reservation => ({
  betId: r.bet_id, roundId: r.round_id, playerId: r.player_id, currency: r.currency,
  amount: BigInt(r.amount), state: r.state, payout: r.payout === null ? null : BigInt(r.payout), expiresAt: r.expires_at,
});

const fail = (code: ErrorCode, message: string, detail: Record<string, unknown> = {}): never => {
  throw new PlatformError(code, message, detail);
};

export class Wallet {
  private readonly pool: Pool;
  private readonly ledger: LedgerClient;
  private readonly rules: RulesClient;
  private readonly now: () => Date;
  private readonly defaultTtlMs: number;

  constructor(deps: WalletDeps) {
    this.pool = deps.pool;
    this.ledger = deps.ledger;
    this.rules = deps.rules;
    this.now = deps.now ?? (() => new Date());
    this.defaultTtlMs = deps.defaultTtlMs ?? 6 * 60 * 60 * 1000;
  }

  private async currency(code: string): Promise<{ kind: CurrencyKind }> {
    const r = await this.pool.query('select kind, active from currencies where code = $1', [code]);
    if (!r.rowCount) return fail(ErrorCode.NOT_FOUND, `unknown currency ${code}`);
    if (!r.rows[0].active) return fail(ErrorCode.CURRENCY_INACTIVE, `currency ${code} is not active`);
    return { kind: r.rows[0].kind };
  }

  private checkPlayer(playerId: string): void {
    if (!PLAYER_ID_RE.test(playerId)) fail(ErrorCode.VALIDATION, 'invalid player id');
  }

  async deposit(req: { playerId: string; currency: string; amount: bigint; idempotencyKey: string }): Promise<{ replayed: boolean }> {
    this.checkPlayer(req.playerId);
    if (req.amount <= 0n) fail(ErrorCode.VALIDATION, 'amount must be positive');
    await this.currency(req.currency);
    const { replayed } = await this.ledger.post({
      client: LEDGER_CLIENT, idempotencyKey: `deposit:${req.idempotencyKey}`, kind: 'deposit', currency: req.currency,
      postings: [{ accountId: EXTERNAL_DEPOSITS, amount: -req.amount }, { accountId: playerAccount(req.playerId, 'cash'), amount: req.amount }],
    });
    return { replayed };
  }

  async balance(playerId: string, currency: string): Promise<{ cash: bigint; reserved: bigint }> {
    this.checkPlayer(playerId);
    const [cash, reserved] = await Promise.all([
      this.ledger.balance(currency, playerAccount(playerId, 'cash')),
      this.ledger.balance(currency, playerAccount(playerId, 'reserved')),
    ]);
    return { cash, reserved };
  }

  async getReservation(betId: string): Promise<Reservation | null> {
    const r = await this.pool.query('select * from reservations where bet_id = $1', [betId]);
    return r.rowCount ? toReservation(r.rows[0]) : null;
  }

  // ---- reserve ----

  async reserve(req: ReserveRequest): Promise<Reservation> {
    this.checkPlayer(req.playerId);
    if (!req.betId || !req.roundId) fail(ErrorCode.VALIDATION, 'betId and roundId are required');
    if (req.amount <= 0n) fail(ErrorCode.VALIDATION, 'amount must be positive');
    const currency = await this.currency(req.currency);

    let existing = await this.getReservation(req.betId);
    if (!existing) {
      const verdict = await this.rules.checkBet({ playerId: req.playerId, currency: req.currency, currencyKind: currency.kind, roundId: req.roundId, amount: req.amount });
      if (!verdict.allowed) return fail(ErrorCode.RULE_VIOLATION, verdict.reason, { rule: verdict.rule });
      const expiresAt = new Date(this.now().getTime() + (req.ttlMs ?? this.defaultTtlMs));
      await this.pool.query(
        `insert into reservations (bet_id, round_id, player_id, currency, amount, state, expires_at)
         values ($1,$2,$3,$4,$5,'PENDING',$6) on conflict (bet_id) do nothing`,
        [req.betId, req.roundId, req.playerId, req.currency, req.amount.toString(), expiresAt],
      );
      existing = await this.getReservation(req.betId);
    }
    const row = existing!;
    if (row.roundId !== req.roundId || row.playerId !== req.playerId || row.currency !== req.currency || row.amount !== req.amount) {
      fail(ErrorCode.IDEMPOTENCY_CONFLICT, 'betId reused with different parameters', { betId: req.betId });
    }

    const outcome = await this.locked(req.betId, async (c, r) => {
      if (r.state === 'REJECTED') return { rejected: new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'bet was rejected for insufficient funds', { betId: r.betId }) };
      if (r.state !== 'PENDING') return { reservation: r };
      try {
        await this.ledger.post({
          client: LEDGER_CLIENT, idempotencyKey: `reserve:${r.betId}`, kind: 'reserve', ref: r.roundId, currency: r.currency,
          postings: [{ accountId: playerAccount(r.playerId, 'cash'), amount: -r.amount }, { accountId: playerAccount(r.playerId, 'reserved'), amount: r.amount }],
        });
      } catch (e) {
        if (e instanceof PlatformError && e.code === ErrorCode.INSUFFICIENT_FUNDS) {
          await this.transition(c, r, 'REJECTED');
          return { rejected: e };
        }
        throw e; // ledger unreachable etc.: stays PENDING; the caller may retry and the reaper cleans up
      }
      return { reservation: await this.transition(c, r, 'RESERVED') };
    });
    if ('rejected' in outcome) throw outcome.rejected;
    return outcome.reservation;
  }

  // ---- settle ----

  async settleBet(betId: string, payout: bigint): Promise<Reservation> {
    if (payout < 0n) fail(ErrorCode.VALIDATION, 'payout must not be negative');
    return this.locked(betId, async (c, r) => {
      if (r.state === 'SETTLED') {
        if (r.payout !== payout) fail(ErrorCode.IDEMPOTENCY_CONFLICT, 'bet already settled with a different payout', { betId });
        return r;
      }
      if (r.state !== 'RESERVED') return fail(ErrorCode.INVALID_STATE, `cannot settle a ${r.state} bet`, { betId });
      const postings: PostingInput[] = [
        { accountId: playerAccount(r.playerId, 'reserved'), amount: -r.amount },
        { accountId: HOUSE_WAGERS, amount: r.amount },
      ];
      if (payout > 0n) {
        postings.push({ accountId: HOUSE_PAYOUTS, amount: -payout }, { accountId: playerAccount(r.playerId, 'cash'), amount: payout });
      }
      await this.ledger.post({ client: LEDGER_CLIENT, idempotencyKey: `settle:${betId}`, kind: 'settle', ref: r.roundId, currency: r.currency, postings });
      return this.transition(c, r, 'SETTLED', { payout });
    });
  }

  /** Settles every listed bet. Safe to re-run after a partial failure: settled bets replay. */
  async settleRound(roundId: string, results: { betId: string; payout: bigint }[]): Promise<Reservation[]> {
    const settled: Reservation[] = [];
    for (const r of results) {
      const res = await this.getReservation(r.betId);
      if (!res || res.roundId !== roundId) fail(ErrorCode.NOT_FOUND, `bet ${r.betId} is not part of round ${roundId}`);
      settled.push(await this.settleBet(r.betId, r.payout));
    }
    return settled;
  }

  // ---- refund / expire ----

  async refundBet(betId: string): Promise<Reservation> {
    return this.locked(betId, async (c, r) => {
      if (r.state === 'REFUNDED') return r;
      if (r.state !== 'RESERVED') return fail(ErrorCode.INVALID_STATE, `cannot refund a ${r.state} bet`, { betId });
      await this.returnReserved(r, 'refund');
      return this.transition(c, r, 'REFUNDED');
    });
  }

  async refundRound(roundId: string): Promise<Reservation[]> {
    const open = await this.pool.query("select bet_id from reservations where round_id = $1 and state = 'RESERVED' order by created_at", [roundId]);
    const out: Reservation[] = [];
    for (const row of open.rows) out.push(await this.refundBet(row.bet_id));
    return out;
  }

  private returnReserved(r: Reservation, kind: 'refund' | 'expire') {
    return this.ledger.post({
      client: LEDGER_CLIENT, idempotencyKey: `${kind}:${r.betId}`, kind, ref: r.roundId, currency: r.currency,
      postings: [{ accountId: playerAccount(r.playerId, 'reserved'), amount: -r.amount }, { accountId: playerAccount(r.playerId, 'cash'), amount: r.amount }],
    });
  }

  /** The reaper: refunds reservations whose rounds never settled, and clears reservations that never finished posting. */
  async expireStale(limit = 100): Promise<Reservation[]> {
    const due = await this.pool.query(
      "select bet_id from reservations where state in ('PENDING','RESERVED') and expires_at < $1 order by expires_at limit $2",
      [this.now(), limit],
    );
    const expired: Reservation[] = [];
    for (const row of due.rows) {
      const result = await this.locked(row.bet_id, async (c, r) => {
        if (r.state !== 'PENDING' && r.state !== 'RESERVED') return null;
        if (r.expiresAt >= this.now()) return null;
        const posted = r.state === 'RESERVED' || (await this.ledger.find(LEDGER_CLIENT, `reserve:${r.betId}`)) !== null;
        if (posted) await this.returnReserved(r, 'expire');
        return this.transition(c, r, 'EXPIRED');
      });
      if (result) expired.push(result);
    }
    return expired;
  }

  // ---- internals ----

  /** Row-locks one reservation for the duration of fn, so settle, refund, expire and reserve cannot interleave. */
  private async locked<T>(betId: string, fn: (c: PoolClient, r: Reservation) => Promise<T>): Promise<T> {
    return withTx(this.pool, async (c) => {
      const row = await c.query('select * from reservations where bet_id = $1 for update', [betId]);
      if (!row.rowCount) return fail(ErrorCode.NOT_FOUND, `unknown bet ${betId}`);
      return fn(c, toReservation(row.rows[0]));
    });
  }

  private async transition(c: PoolClient, r: Reservation, to: ReservationState, extra: { payout?: bigint } = {}): Promise<Reservation> {
    const updated = await c.query(
      'update reservations set state = $2, payout = coalesce($3, payout), updated_at = now() where bet_id = $1 returning *',
      [r.betId, to, extra.payout === undefined ? null : extra.payout.toString()],
    );
    const next = toReservation(updated.rows[0]);
    await enqueue(c, `wallet.reservation.${to.toLowerCase()}`, r.betId, {
      betId: r.betId, roundId: r.roundId, playerId: r.playerId, currency: r.currency, amount: r.amount, payout: next.payout, state: to,
    });
    return next;
  }
}
```

**`services/wallet/src/reconcile.ts`**

```ts
import type { Pool } from '@gp/db';
import type { LedgerClient } from '@gp/contracts';

export interface ReconcileMismatch {
  playerId: string;
  /** Sum of this player's RESERVED reservations in the wallet. */
  walletReserved: bigint;
  /** Balance of player:{id}:reserved in the ledger. */
  ledgerReserved: bigint;
}

/**
 * Compares the wallet's open reservations with the ledger's reserved balances. It only reports; it never corrects.
 * A PENDING reservation mid-flight can show up briefly, so run it on a schedule and alert on persistent mismatches.
 */
export async function reconcileReserved(pool: Pool, ledger: LedgerClient, currency: string): Promise<ReconcileMismatch[]> {
  const wallet = await pool.query("select player_id, sum(amount)::text as total from reservations where currency = $1 and state = 'RESERVED' group by player_id", [currency]);
  const walletMap = new Map<string, bigint>(wallet.rows.map((r) => [r.player_id as string, BigInt(r.total)]));
  const ledgerMap = new Map<string, bigint>();
  for (const b of await ledger.balances(currency, 'player:')) {
    if (b.accountId.endsWith(':reserved')) ledgerMap.set(b.accountId.split(':')[1]!, b.balance);
  }
  const out: ReconcileMismatch[] = [];
  for (const id of new Set([...walletMap.keys(), ...ledgerMap.keys()])) {
    const walletReserved = walletMap.get(id) ?? 0n;
    const ledgerReserved = ledgerMap.get(id) ?? 0n;
    if (walletReserved !== ledgerReserved) out.push({ playerId: id, walletReserved, ledgerReserved });
  }
  return out;
}
```

**`services/wallet/src/index.ts`**

```ts
export * from './wallet';
export * from './rules';
export * from './reconcile';
export * from './migrations';
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/wallet/src/wallet.test.ts`
Expected: PASS — 20 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/wallet
git commit -m "feat(wallet): reserve, settle, refund, reaper and reconciliation"
```


### Task 10: Wallet HTTP API

**Files:**
- Create: `services/wallet/src/app.ts`, `services/wallet/src/app.test.ts`
- Modify: `services/wallet/src/index.ts`

**Interfaces:**
- Consumes: `Wallet`, `createApp`, `startHarness` from Task 9.
- Produces: `buildWalletApp(wallet)`. Wire: `POST /v1/deposits`, `POST /v1/reservations`, `POST /v1/reservations/:betId/{settle,refund}`, `POST /v1/rounds/:roundId/{settle,refund}`, `GET /v1/players/:playerId/balances/:currency`. Amounts are decimal strings.

- [ ] **Step 1: Write the failing test**

**`services/wallet/src/app.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildWalletApp } from './app';
import { startHarness, type Harness } from './testkit';

let h: Harness;
let app: ReturnType<typeof buildWalletApp>;
beforeAll(async () => { h = await startHarness(); app = buildWalletApp(h.wallet); });
afterAll(async () => { await app.close(); await h.stop(); });

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });

describe('wallet HTTP', () => {
  it('runs deposit, reserve, settle and balance end to end', async () => {
    expect((await post('/v1/deposits', { playerId: 'w1', currency: 'USD', amount: '1000', idempotencyKey: 'd1' })).statusCode).toBe(201);
    expect((await post('/v1/deposits', { playerId: 'w1', currency: 'USD', amount: '1000', idempotencyKey: 'd1' })).statusCode).toBe(200);
    const reserved = await post('/v1/reservations', { betId: 'b1', roundId: 'r1', playerId: 'w1', currency: 'USD', amount: '100' });
    expect(reserved.statusCode).toBe(201);
    expect(reserved.json()).toMatchObject({ state: 'RESERVED', amount: '100' });
    const settled = await post('/v1/reservations/b1/settle', { payout: '250' });
    expect(settled.json()).toMatchObject({ state: 'SETTLED', payout: '250' });
    const bal = await app.inject({ method: 'GET', url: '/v1/players/w1/balances/USD' });
    expect(bal.json()).toEqual({ cash: '1150', reserved: '0' });
  });

  it('returns typed errors', async () => {
    const overdraw = await post('/v1/reservations', { betId: 'b2', roundId: 'r2', playerId: 'w1', currency: 'USD', amount: '99999' });
    expect(overdraw.statusCode).toBe(409);
    expect(overdraw.json().error.code).toBe('INSUFFICIENT_FUNDS');
    const bad = await post('/v1/reservations', { betId: 'b3', roundId: 'r3', playerId: 'w1', currency: 'USD', amount: '-5' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION');
    const missing = await post('/v1/reservations/nope/settle', { payout: '0' });
    expect(missing.statusCode).toBe(404);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/wallet/src/app.test.ts`
Expected: FAIL — cannot resolve `./app`.

- [ ] **Step 3: Write the implementation**

**`services/wallet/src/app.ts`**

```ts
import { z } from 'zod';
import { createApp, type FastifyInstance } from '@gp/http-kit';
import type { Reservation, Wallet } from './wallet';

const amount = z.string().regex(/^[1-9]\d*$/).transform((s) => BigInt(s));
const payout = z.string().regex(/^\d+$/).transform((s) => BigInt(s));

const DepositBody = z.object({ playerId: z.string(), currency: z.string(), amount, idempotencyKey: z.string().min(1).max(100) });
const ReserveBody = z.object({ betId: z.string().min(1).max(100), roundId: z.string().min(1).max(100), playerId: z.string(), currency: z.string(), amount, ttlMs: z.number().int().positive().optional() });
const SettleBody = z.object({ payout });
const SettleRoundBody = z.object({ results: z.array(z.object({ betId: z.string(), payout })).min(1) });

const view = (r: Reservation) => ({
  betId: r.betId, roundId: r.roundId, playerId: r.playerId, currency: r.currency,
  amount: r.amount.toString(), state: r.state, payout: r.payout === null ? null : r.payout.toString(), expiresAt: r.expiresAt.toISOString(),
});

/** Internal API for the game engine and other platform services. Players never call this directly. */
export function buildWalletApp(wallet: Wallet): FastifyInstance {
  const app = createApp();

  app.post('/v1/deposits', async (req, reply) => {
    const b = DepositBody.parse(req.body);
    const r = await wallet.deposit(b);
    return reply.status(r.replayed ? 200 : 201).send(r);
  });

  app.post('/v1/reservations', async (req, reply) => reply.status(201).send(view(await wallet.reserve(ReserveBody.parse(req.body)))));

  app.post('/v1/reservations/:betId/settle', async (req) => {
    const { betId } = req.params as { betId: string };
    return view(await wallet.settleBet(betId, SettleBody.parse(req.body).payout));
  });

  app.post('/v1/reservations/:betId/refund', async (req) => view(await wallet.refundBet((req.params as { betId: string }).betId)));

  app.post('/v1/rounds/:roundId/settle', async (req) => {
    const { roundId } = req.params as { roundId: string };
    return { bets: (await wallet.settleRound(roundId, SettleRoundBody.parse(req.body).results)).map(view) };
  });

  app.post('/v1/rounds/:roundId/refund', async (req) => ({ bets: (await wallet.refundRound((req.params as { roundId: string }).roundId)).map(view) }));

  app.get('/v1/players/:playerId/balances/:currency', async (req) => {
    const { playerId, currency } = req.params as { playerId: string; currency: string };
    const b = await wallet.balance(playerId, currency);
    return { cash: b.cash.toString(), reserved: b.reserved.toString() };
  });

  return app;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/wallet/src/app.test.ts`
Expected: PASS — 2 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/wallet
git commit -m "feat(wallet): HTTP API"
```

**Also update** the wallet barrel:

**`services/wallet/src/index.ts`**

```ts
export * from './wallet';
export * from './rules';
export * from './reconcile';
export * from './migrations';
export * from './app';
```


### Task 11: Player service

**Files:**
- Create: `services/player/migrations/001_player.sql`, `services/player/src/{migrations.ts,player.ts,app.ts,index.ts,player.test.ts}`

**Interfaces:**
- Produces: `PlayerService` with `create`, `get`, `setStatus(id, to, reason, actor)`, `history`; `buildPlayerApp(players)`; `playerMigrations`. Wire: `POST /v1/players`, `GET /v1/players/:id`, `PUT /v1/players/:id/status`. Events: `player.created`, `player.status_changed`.

- [ ] **Step 1: Write the failing test**

**`services/player/src/player.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { ErrorCode } from '@gp/contracts';
import { buildPlayerApp } from './app';
import { playerMigrations } from './migrations';
import { PlayerService } from './player';

let db: TestDatabase;
let players: PlayerService;
beforeAll(async () => { db = await createTestDatabase('player', [outboxMigrations, playerMigrations]); players = new PlayerService(db.pool); });
afterAll(async () => { await db.drop(); });

describe('PlayerService', () => {
  it('creates active players and rejects bad jurisdictions and duplicate external refs', async () => {
    const p = await players.create({ jurisdiction: 'MT', externalRef: 'ext-1' });
    expect(p).toMatchObject({ status: 'active', kycLevel: 0, jurisdiction: 'MT' });
    await expect(players.create({ jurisdiction: 'malta' })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(players.create({ jurisdiction: 'MT', externalRef: 'ext-1' })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('records every status change with reason and actor, and emits an event', async () => {
    const p = await players.create({ jurisdiction: 'US-NJ' });
    await players.setStatus(p.id, 'self_excluded', 'player request', 'player');
    await players.setStatus(p.id, 'active', 'cool-off ended, verified by support', 'agent-7');
    expect((await players.get(p.id)).status).toBe('active');
    expect(await players.history(p.id)).toEqual([
      { from: 'active', to: 'self_excluded', reason: 'player request', actor: 'player' },
      { from: 'self_excluded', to: 'active', reason: 'cool-off ended, verified by support', actor: 'agent-7' },
    ]);
    const events = await db.pool.query("select topic from outbox where msg_key = $1 order by id", [p.id]);
    expect(events.rows.map((r) => r.topic)).toEqual(['player.created', 'player.status_changed', 'player.status_changed']);
  });

  it('requires a reason and actor, and reports unknown players', async () => {
    const p = await players.create({ jurisdiction: 'MT' });
    await expect(players.setStatus(p.id, 'blocked', '', 'x')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(players.get('00000000-0000-0000-0000-000000000000')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('serves the API', async () => {
    const app = buildPlayerApp(players);
    const created = await app.inject({ method: 'POST', url: '/v1/players', payload: { jurisdiction: 'GB' } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    const changed = await app.inject({ method: 'PUT', url: `/v1/players/${id}/status`, payload: { status: 'suspended', reason: 'review', actor: 'ops' } });
    expect(changed.json().status).toBe('suspended');
    expect((await app.inject({ method: 'PUT', url: `/v1/players/${id}/status`, payload: { status: 'bogus', reason: 'r', actor: 'a' } })).statusCode).toBe(400);
    await app.close();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run services/player`
Expected: FAIL — cannot resolve `./app`.

- [ ] **Step 3: Write the implementation**

**`services/player/migrations/001_player.sql`**

```sql
create table players (
  id           uuid primary key,
  external_ref text unique,
  jurisdiction text not null,
  kyc_level    int  not null default 0 check (kyc_level >= 0),
  status       text not null default 'active' check (status in ('active', 'suspended', 'blocked', 'self_excluded')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table player_status_history (
  id          bigserial primary key,
  player_id   uuid not null references players (id),
  from_status text not null,
  to_status   text not null,
  reason      text not null,
  actor       text not null,
  created_at  timestamptz not null default now()
);
create index player_status_history_player_idx on player_status_history (player_id, id);
```

**`services/player/src/migrations.ts`**

```ts
import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const playerMigrations: MigrationSource = {
  name: 'player',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};
```

**`services/player/src/player.ts`**

```ts
import { randomUUID } from 'node:crypto';
import type { Pool } from '@gp/db';
import { withTx } from '@gp/db';
import { enqueue } from '@gp/outbox';
import { ErrorCode, PLAYER_STATUSES, PlatformError, type PlayerStatus } from '@gp/contracts';

export interface Player {
  id: string;
  externalRef: string | null;
  jurisdiction: string;
  kycLevel: number;
  status: PlayerStatus;
}

const toPlayer = (r: any): Player => ({ id: r.id, externalRef: r.external_ref, jurisdiction: r.jurisdiction, kycLevel: r.kyc_level, status: r.status });

/** Players who are not active must not be allowed to bet; the rules service reads this status. */
export class PlayerService {
  constructor(private readonly pool: Pool) {}

  async create(input: { jurisdiction: string; externalRef?: string; kycLevel?: number }): Promise<Player> {
    if (!/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(input.jurisdiction)) throw new PlatformError(ErrorCode.VALIDATION, 'jurisdiction must be an ISO 3166 code such as MT or US-NJ');
    const id = randomUUID();
    try {
      return await withTx(this.pool, async (c) => {
        const r = await c.query('insert into players (id, external_ref, jurisdiction, kyc_level) values ($1,$2,$3,$4) returning *', [id, input.externalRef ?? null, input.jurisdiction, input.kycLevel ?? 0]);
        await enqueue(c, 'player.created', id, { playerId: id, jurisdiction: input.jurisdiction });
        return toPlayer(r.rows[0]);
      });
    } catch (e: any) {
      if (e?.code === '23505') throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'externalRef already registered', { externalRef: input.externalRef });
      throw e;
    }
  }

  async get(id: string): Promise<Player> {
    const r = await this.pool.query('select * from players where id::text = $1', [id]);
    if (!r.rowCount) throw new PlatformError(ErrorCode.NOT_FOUND, 'player not found');
    return toPlayer(r.rows[0]);
  }

  async setStatus(id: string, to: PlayerStatus, reason: string, actor: string): Promise<Player> {
    if (!PLAYER_STATUSES.includes(to)) throw new PlatformError(ErrorCode.VALIDATION, `invalid status ${to}`);
    if (!reason || !actor) throw new PlatformError(ErrorCode.VALIDATION, 'reason and actor are required');
    return withTx(this.pool, async (c) => {
      const cur = await c.query('select * from players where id::text = $1 for update', [id]);
      if (!cur.rowCount) throw new PlatformError(ErrorCode.NOT_FOUND, 'player not found');
      const from = cur.rows[0].status as PlayerStatus;
      if (from === to) return toPlayer(cur.rows[0]);
      const updated = await c.query('update players set status = $2, updated_at = now() where id::text = $1 returning *', [id, to]);
      await c.query('insert into player_status_history (player_id, from_status, to_status, reason, actor) values ($1,$2,$3,$4,$5)', [id, from, to, reason, actor]);
      await enqueue(c, 'player.status_changed', id, { playerId: id, from, to, reason, actor });
      return toPlayer(updated.rows[0]);
    });
  }

  async history(id: string): Promise<{ from: PlayerStatus; to: PlayerStatus; reason: string; actor: string }[]> {
    const r = await this.pool.query('select from_status, to_status, reason, actor from player_status_history where player_id::text = $1 order by id', [id]);
    return r.rows.map((x) => ({ from: x.from_status, to: x.to_status, reason: x.reason, actor: x.actor }));
  }
}
```

**`services/player/src/app.ts`**

```ts
import { z } from 'zod';
import { createApp, type FastifyInstance } from '@gp/http-kit';
import { PLAYER_STATUSES } from '@gp/contracts';
import type { PlayerService } from './player';

const CreateBody = z.object({ jurisdiction: z.string(), externalRef: z.string().max(100).optional(), kycLevel: z.number().int().min(0).max(5).optional() });
const StatusBody = z.object({ status: z.enum(PLAYER_STATUSES), reason: z.string().min(1).max(300), actor: z.string().min(1).max(100) });

export function buildPlayerApp(players: PlayerService): FastifyInstance {
  const app = createApp();
  app.post('/v1/players', async (req, reply) => reply.status(201).send(await players.create(CreateBody.parse(req.body))));
  app.get('/v1/players/:id', async (req) => players.get((req.params as { id: string }).id));
  app.put('/v1/players/:id/status', async (req) => {
    const b = StatusBody.parse(req.body);
    return players.setStatus((req.params as { id: string }).id, b.status, b.reason, b.actor);
  });
  return app;
}
```

**`services/player/src/index.ts`**

```ts
export * from './player';
export * from './app';
export * from './migrations';
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run services/player`
Expected: PASS — 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/player
git commit -m "feat(player): player accounts with audited status changes"
```


### Task 12: Full verification and README

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Run the whole suite**

Run: `npm test`
Expected: PASS — all test files green. (When the plan was written: 10 files, 64 tests. After review hardening the repo has 13 files and over 200 tests; use the repo's own count.)

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: exits 0 with no output.

- [ ] **Step 3: Document how to run it**

Append to `README.md`:

````markdown
## Layout

Monorepo of small services; see `docs/superpowers/specs/` for the design and `docs/superpowers/plans/` for implementation plans.

## Running the tests

```bash
npm install
npm run db:up        # PostgreSQL 16 in docker, or set TEST_DATABASE_ADMIN_URL to an existing server
npm test             # all tests; each test file creates and drops its own database
npm run typecheck
```
````

- [ ] **Step 4: Commit and push**

```bash
git add README.md
git commit -m "docs: how to run the platform tests"
git push -u origin HEAD
```


---

## Self-review

**Spec coverage (sections 4–6 and 3):** the money package covers integer minor-unit money (rule 7); idempotency and conflict detection cover rule 2; the ledger covers the append-only, hash-chained, double-entry design, chart-of-accounts validation, derived balances and the audit/reconciliation checks (section 5); the wallet covers deposit, reserve, settle, refund, the reservation state machine and reaper, pots deferred (section 6, see scope note 2); the outbox covers rule 4; per-service databases and typed contracts cover rules 5 and 6; fail-closed behaviour is tested (`LEDGER_UNAVAILABLE`). The player service covers the PAM account record. Rules, RNG, game engine and gateways are in later plans.

**Placeholder scan:** every step carries complete code or an exact command. No TBD or "similar to" references.

**Type consistency:** `LedgerClient`, `PostEntryRequest`, `PlatformError`, `Wallet`, `Reservation`, `RulesClient` and the migration sources use the same names and signatures in every task that mentions them. The code blocks in this plan were run against PostgreSQL 16 before they were written down (64 tests at the time). After execution and review the repo has grown well beyond them: see the status banner at the top.
