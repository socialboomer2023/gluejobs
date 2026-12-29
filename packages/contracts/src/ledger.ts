import { z } from 'zod';
import { isCurrencyCode } from '@gp/money';
import { isValidAccountId } from './accounts';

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

// ---- Text fields of an entry ----

/**
 * Safe ASCII only. Entry text is hashed as a JS string but verified from what Postgres stored, so anything the database
 * cannot store faithfully (lone surrogates, NUL) would break the hash chain for good.
 */
export const LEDGER_TEXT_RE = /^[A-Za-z0-9_.:@/=+-]+$/;

export const LEDGER_TEXT_MAX = { client: 64, idempotencyKey: 200, kind: 64, ref: 200 } as const;

export type LedgerTextField = keyof typeof LEDGER_TEXT_MAX;

/** The one rule for entry text, used by the wire contract and by the ledger service itself. */
export const isLedgerText = (field: LedgerTextField, value: unknown): value is string =>
  typeof value === 'string' && value.length <= LEDGER_TEXT_MAX[field] && LEDGER_TEXT_RE.test(value);

export const ledgerTextRule = (field: LedgerTextField): string => `${field} must be 1-${LEDGER_TEXT_MAX[field]} characters of [A-Za-z0-9_.:@/=+-]`;

const ledgerText = (field: LedgerTextField) => z.string().refine((v) => isLedgerText(field, v), ledgerTextRule(field));

// ---- JSON wire format: bigint amounts travel as decimal strings ----

const CANONICAL_INT = /^(0|-?[1-9]\d*)$/;
const INT64_MAX = 9_223_372_036_854_775_807n;

/** Canonical decimal integer within the Postgres bigint range: no leading zeros, no '+', no '-0'. */
export const AmountString = z
  .string()
  .max(20)
  .regex(CANONICAL_INT, 'amount must be a canonical decimal integer')
  .refine((v) => {
    if (!CANONICAL_INT.test(v)) return true; // already reported by the regex check
    const n = BigInt(v);
    return n <= INT64_MAX && n >= -INT64_MAX;
  }, 'amount out of 64-bit range');

export const PostEntryBody = z
  .object({
    client: ledgerText('client'),
    idempotencyKey: ledgerText('idempotencyKey'),
    kind: ledgerText('kind'),
    ref: ledgerText('ref').nullish(),
    currency: z.string(),
    postings: z.array(z.object({ accountId: z.string(), amount: AmountString })).min(2).max(50),
  })
  .superRefine((body, ctx) => {
    if (!isCurrencyCode(body.currency)) {
      ctx.addIssue({ code: 'custom', path: ['currency'], message: 'invalid currency code' });
    }
    const seen = new Set<string>();
    let sum = 0n;
    let sumValid = true;
    body.postings.forEach((p, i) => {
      if (!isValidAccountId(p.accountId)) {
        ctx.addIssue({ code: 'custom', path: ['postings', i, 'accountId'], message: 'invalid account id' });
      }
      if (seen.has(p.accountId)) {
        ctx.addIssue({ code: 'custom', path: ['postings', i, 'accountId'], message: 'duplicate account in postings' });
      }
      seen.add(p.accountId);
      if (CANONICAL_INT.test(p.amount) && p.amount.length <= 20) {
        const n = BigInt(p.amount);
        if (n === 0n) ctx.addIssue({ code: 'custom', path: ['postings', i, 'amount'], message: 'amount must be non-zero' });
        sum += n;
      } else {
        sumValid = false;
      }
    });
    if (sumValid && sum !== 0n) {
      ctx.addIssue({ code: 'custom', path: ['postings'], message: 'postings must sum to zero' });
    }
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

const HASH_HEX = /^[0-9a-f]{64}$/;

/** Strict validation of an entry received over the wire (never trust a remote payload). */
export const LedgerEntryJsonSchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().min(0),
  client: z.string().min(1),
  idempotencyKey: z.string().min(1),
  kind: z.string().min(1),
  ref: z.string().nullable(),
  currency: z.string().min(1).refine(isCurrencyCode, 'invalid currency code'),
  postings: z
    .array(
      z.object({
        accountId: z.string().refine(isValidAccountId, 'invalid account id'),
        amount: AmountString,
      }),
    )
    .min(2),
  prevHash: z.string().regex(HASH_HEX),
  hash: z.string().regex(HASH_HEX),
  createdAt: z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'invalid createdAt'),
});

/** Parses and validates; throws ZodError on any malformed input. Unknown fields are dropped. */
export const entryFromJson = (input: LedgerEntryJson): LedgerEntry => {
  const j = LedgerEntryJsonSchema.parse(input);
  return {
    id: j.id,
    seq: j.seq,
    client: j.client,
    idempotencyKey: j.idempotencyKey,
    kind: j.kind,
    ref: j.ref,
    currency: j.currency,
    postings: j.postings.map((p) => ({ accountId: p.accountId, amount: BigInt(p.amount) })),
    prevHash: j.prevHash,
    hash: j.hash,
    createdAt: new Date(j.createdAt),
  };
};

export const requestToJson = (r: PostEntryRequest) => ({
  ...r,
  postings: r.postings.map((p) => ({ accountId: p.accountId, amount: p.amount.toString() })),
});
