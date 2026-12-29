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
  // JSON array encoding is injective: no field content can shift into a neighbouring field, and null differs from ''.
  const material = JSON.stringify([
    i.prevHash, i.id, i.client, i.idempotencyKey, i.kind, i.ref, i.currency,
    sortPostings(i.postings).map((p) => [p.accountId, p.amount.toString()]),
    i.createdAt.toISOString(),
  ]);
  return createHash('sha256').update(material).digest('hex');
}
