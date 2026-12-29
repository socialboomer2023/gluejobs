import { withTx, type Pool } from '@gp/db';
import type { Broker, OffsetReset } from '@gp/broker';
import type { Tx } from './index';

export interface RebuildOptions {
  /** The consumer's own database. Its timeouts must allow for deleting every counter and mark in one statement each. */
  pool: Pool;
  broker: Broker;
  /** The group of the consumer, which must be stopped everywhere. */
  group: string;
  /** Every topic the consumer subscribes to: the marks of all of them are cleared. */
  topics: string[];
  /** Deletes everything the consumer has derived from events, through `tx`. Keep a copy of the tables here too. */
  clearDerived: (tx: Tx) => Promise<void>;
}

export interface RebuildReport {
  group: string;
  topics: string[];
  /** What the group has to work through again. */
  messagesToReplay: bigint;
  /**
   * Marks that were deleted. If this is more than `messagesToReplay`, the topics no longer hold everything the consumer had
   * applied, and the rebuilt state will be too low.
   */
  processedEventsCleared: number;
  offsets: OffsetReset[];
}

/** The rebuild was stopped before anything was cleared, or its transaction was rolled back: derived state and marks are as they were. */
export class RebuildRefusedError extends Error {
  override name = 'RebuildRefusedError';
}

/**
 * Prepares a stopped consumer to build its derived state again from the oldest stored message.
 *
 * The danger is a consumer with empty counters and nothing left to read: it looks healthy, and limits computed from it allow
 * bets that they should refuse. So the offsets move first, the broker must then confirm that the messages are to come again,
 * and only after that are derived state and marks cleared, together. Failing at any point before the end leaves a consumer that
 * can be started without harm: with its marks in place it skips what comes again.
 *
 * Success does not mean that the state is right. Start the consumer, wait until its lag is 0, and reconcile with the ledger
 * BEFORE anything relies on the counters (docs/runbooks/transport-operations.md).
 */
export async function rebuildConsumer({ pool, broker, group, topics, clearDerived }: RebuildOptions): Promise<RebuildReport> {
  const offsets = await broker.resetOffsets(group, topics, { dryRun: false });
  const expected = offsets.reduce((n, p) => n + BigInt(p.end) - BigInt(p.to), 0n);
  if (expected === 0n) throw new RebuildRefusedError('the topics hold nothing to replay; nothing was cleared');
  const messagesToReplay = await broker.lag(group, topics);
  if (messagesToReplay < expected) {
    throw new RebuildRefusedError(`the offsets were not reset: lag is ${messagesToReplay}, expected at least ${expected}; nothing was cleared`);
  }
  const processedEventsCleared = await withTx(pool, async (c) => {
    const { rowCount } = await c.query('delete from processed_events where consumer = $1', [group]);
    await clearDerived(c);
    // Whoever joined the group since the reset has skipped events as duplicates, and they would be missing for good.
    const now = await broker.lag(group, topics);
    if (now < messagesToReplay) throw new RebuildRefusedError(`the group is being consumed: lag fell from ${messagesToReplay} to ${now}; nothing was cleared`);
    return rowCount ?? 0;
  });
  return { group, topics, messagesToReplay, processedEventsCleared, offsets };
}
