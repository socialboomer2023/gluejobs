import { parseArgs } from 'node:util';
import type { Pool } from '@gp/db';
import { errorText, type Broker } from '@gp/broker';
import { rebuildConsumer } from './rebuild';

export const REBUILD_USAGE = `usage: rebuild-consumer --group <group> --topic <topic> [--topic ...] --clear-table <table> [--clear-table ...] [--execute]

Name every topic the consumer subscribes to and every table it fills. Without --execute it only shows what would happen.`;

const TABLE_RE = /^[a-z_][a-z0-9_]{0,39}$/;

export interface RebuildCliDeps {
  pool: Pool;
  broker: Broker;
  print: (line: string) => void;
}

/** The command behind scripts/rebuild-consumer.ts. Returns the exit code: 0 done, 1 failed or refused, 2 wrong usage. */
export async function runRebuildCli(argv: string[], { pool, broker, print }: RebuildCliDeps): Promise<number> {
  let args: { group?: string; topic?: string[]; 'clear-table'?: string[]; execute?: boolean };
  try {
    args = parseArgs({ args: argv, options: { group: { type: 'string' }, topic: { type: 'string', multiple: true }, 'clear-table': { type: 'string', multiple: true }, execute: { type: 'boolean' } } }).values;
  } catch (e) {
    print(`${errorText(e)}\n${REBUILD_USAGE}`);
    return 2;
  }
  const { group, topic: topics = [], 'clear-table': tables = [], execute = false } = args;
  if (!group || topics.length === 0 || tables.length === 0 || !tables.every((t) => TABLE_RE.test(t))) {
    print(REBUILD_USAGE);
    return 2;
  }
  try {
    if (!execute) {
      for (const p of await broker.resetOffsets(group, topics, { dryRun: true })) print(`${p.topic}/${p.partition}: ${p.from ?? 'no offset'} -> ${p.to}, ${BigInt(p.end) - BigInt(p.to)} messages`);
      print('DRY RUN: nothing was changed. The consumer is NOT rebuilt. Run it again with --execute.');
      return 0;
    }
    const suffix = `_before_rebuild_${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
    const report = await rebuildConsumer({
      pool, broker, group, topics,
      clearDerived: async (tx) => {
        for (const t of tables) {
          await tx.query(`create table ${t}${suffix} as table ${t}`);
          await tx.query(`delete from ${t}`);
        }
      },
    });
    print(`Offsets were reset: ${report.messagesToReplay} messages to replay. Cleared ${report.processedEventsCleared} marks and ${tables.join(', ')}; copies: ${tables.map((t) => t + suffix).join(', ')}.`);
    if (BigInt(report.processedEventsCleared) > report.messagesToReplay) print('WARNING: more events had been applied than the topics still hold. The rebuilt state will be too low.');
    print('NOT FINISHED: start the consumer, wait until its lag is 0, and reconcile with the ledger. Serve no limit check from it before that passes.');
    return 0;
  } catch (e) {
    print(`FAILED, derived state and marks are unchanged: ${errorText(e)}`);
    return 1;
  }
}
