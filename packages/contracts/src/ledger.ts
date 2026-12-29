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
