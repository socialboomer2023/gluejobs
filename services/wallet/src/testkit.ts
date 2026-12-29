import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { HttpLedgerClient } from '@gp/ledger-client';
import { buildLedgerApp, ledgerMigrations } from '@gp/ledger';
import type { LedgerClient, PostEntryRequest, PostResult } from '@gp/contracts';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { Wallet } from './wallet';
import { walletMigrations } from './migrations';
import type { RulesClient } from './rules';
import { allowAllRulesForTests } from './testing';

/** Wraps a ledger client and can simulate "the ledger applied the write but the response was lost". */
export class FlakyLedger implements LedgerClient {
  loseNextPostResponse = false;
  /** Idempotency keys whose `find` throws LEDGER_UNAVAILABLE. */
  failFindFor = new Set<string>();
  /** When true, the next post times out for the caller while the request is still on its way; `deliverDelayed` lands it. */
  delayNextPost = false;
  private delayed: PostEntryRequest[] = [];
  constructor(private readonly inner: LedgerClient) {}
  async post(req: PostEntryRequest): Promise<PostResult> {
    if (this.delayNextPost) {
      this.delayNextPost = false;
      this.delayed.push(req);
      throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'simulated timeout, request still in flight');
    }
    const result = await this.inner.post(req);
    if (this.loseNextPostResponse) {
      this.loseNextPostResponse = false;
      throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'simulated lost response');
    }
    return result;
  }
  /** Delivers one delayed request to the ledger, as if it had been slow on the network. */
  async deliverDelayed(idempotencyKey: string): Promise<void> {
    const i = this.delayed.findIndex((r) => r.idempotencyKey === idempotencyKey);
    if (i < 0) throw new Error(`no delayed request ${idempotencyKey}`);
    await this.inner.post(this.delayed.splice(i, 1)[0]!);
  }
  async find(c: string, k: string) {
    if (this.failFindFor.has(k)) throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'simulated find failure');
    return this.inner.find(c, k);
  }
  balance = (cur: string, a: string) => this.inner.balance(cur, a);
  balances = (cur: string, p: string) => this.inner.balances(cur, p);
}

export interface Harness {
  ledgerDb: TestDatabase;
  walletDb: TestDatabase;
  ledger: FlakyLedger;
  /** Base URL of the running ledger service, to build clients with other timeouts. */
  ledgerUrl: string;
  clock: { now: Date };
  wallet: Wallet;
  stop(): Promise<void>;
}

export async function startHarness(rules: RulesClient = allowAllRulesForTests): Promise<Harness> {
  const ledgerDb = await createTestDatabase('w_ledger', [outboxMigrations, ledgerMigrations]);
  const walletDb = await createTestDatabase('w_wallet', [outboxMigrations, walletMigrations]);
  const app = buildLedgerApp(ledgerDb.pool);
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const ledger = new FlakyLedger(new HttpLedgerClient(url));
  const clock = { now: new Date() };
  const wallet = new Wallet({ pool: walletDb.pool, ledger, rules, allowTestRules: true, now: () => clock.now });
  return {
    ledgerDb, walletDb, ledger, ledgerUrl: url, clock, wallet,
    async stop() { await app.close(); await ledgerDb.drop(); await walletDb.drop(); },
  };
}
