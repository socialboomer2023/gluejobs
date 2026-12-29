import { parseArgs } from 'node:util';
import { errorText, type Broker } from '@gp/broker';
import type { Pool } from '@gp/db';
import { isCurrencyCode } from '@gp/money';
import type { LedgerActivityReader, LedgerClient } from '@gp/contracts';
import { Guard } from './errors';
import { COUNTERS_GROUP, COUNTERS_TOPICS } from './handlers';
import { openForService, rebuildCounters } from './rebuild';
import { Reconciler } from './reconcile';

export const RULES_CLI_USAGE = `usage:
  rebuild [--execute]                       close the service and count all ledger events again; without --execute only shows what would happen
  open --currency <code> [--currency ...]   compare all counters with the ledger and open the service if they agree`;

export interface RulesCliDeps {
  pool: Pool;
  broker: Broker;
  ledger: Pick<LedgerClient, 'balances'> & LedgerActivityReader;
  print: (line: string) => void;
}

/** The command behind scripts/rebuild-counters.ts. Returns the exit code: 0 done, 1 failed or refused, 2 wrong usage. */
export async function runRulesCli(argv: string[], { pool, broker, ledger, print }: RulesCliDeps): Promise<number> {
  const usage = () => { print(RULES_CLI_USAGE); return 2; };
  const [command, ...rest] = argv;
  try {
    if (command === 'rebuild') {
      let execute: boolean;
      try { execute = parseArgs({ args: rest, options: { execute: { type: 'boolean' } } }).values.execute ?? false; } catch { return usage(); }
      if (!execute) {
        for (const p of await broker.resetOffsets(COUNTERS_GROUP, COUNTERS_TOPICS, { dryRun: true })) print(`${p.topic}/${p.partition}: ${p.from ?? 'no offset'} -> ${p.to}, ${BigInt(p.end) - BigInt(p.to)} messages`);
        print('DRY RUN: nothing was changed. Run it again with --execute: the service will then refuse every bet and deposit until it is opened.');
        return 0;
      }
      const r = await rebuildCounters({ pool, broker });
      if (BigInt(r.processedEventsCleared) > r.messagesToReplay) print('WARNING: more events had been counted than the topic still holds. The counters will be too low, and `open` will refuse if that concerns the last 33 days.');
      print(`The service is CLOSED. ${r.messagesToReplay} events will be counted again. Copies: ${r.copies.join(', ')}.`);
      print('Start the consumers, wait until the lag is 0, then run `open`.');
      return 0;
    }
    if (command === 'open') {
      let currencies: string[];
      try { currencies = parseArgs({ args: rest, options: { currency: { type: 'string', multiple: true } } }).values.currency ?? []; } catch { return usage(); }
      if (currencies.length === 0 || !currencies.every(isCurrencyCode)) return usage();
      const reconciler = new Reconciler({ pool, ledger, guard: new Guard(), lag: () => broker.lag(COUNTERS_GROUP, COUNTERS_TOPICS) });
      const { checked } = await openForService({ pool, broker, ledger, reconciler, currencies, now: () => new Date() });
      print(`The service is OPEN. ${checked} players and currencies agree with the ledger.`);
      return 0;
    }
    return usage();
  } catch (e) {
    print(command === 'open' ? `NOT opened: ${errorText(e)}` : `FAILED: ${errorText(e)}. If --execute was given, the service is closed; the counters are unchanged, and \`open\` opens it again.`);
    return 1;
  }
}
