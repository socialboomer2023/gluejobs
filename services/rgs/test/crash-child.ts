/**
 * A process that kills itself with SIGKILL, started by rgs.kafka.test.ts.
 * CHILD_ROLE=consumer: a member of the RTP group that dies after the commit of an effect and before that of the offset.
 * CHILD_ROLE=engine: a whole engine that dies when the wallet has paid a bet and before the engine has recorded it.
 * CHILD_ROLE=dealer: the same, which dies when a shoe has been drawn and before the engine has stored it.
 * CHILD_ROLE=spinner: the same, which dies when the wheel has been drawn and before the engine has stored that.
 * CHILD_ROLE=bonus: the same, which dies after that many draws of a bonus.
 */
import type { Broker } from '@gp/broker';
import { testKafka, withTopicPrefix } from '@gp/broker/testing/kafka-env';
import { consume } from '@gp/consumer';
import type { DrawRequest, DrawResult, DrawSpec } from '@gp/contracts';
import { createTransportPool } from '@gp/db';
import { HttpLedgerClient } from '@gp/ledger-client';
import { HttpRngClient } from '@gp/rng-client';
import { HttpWalletClient, type WalletBet } from '@gp/wallet-client';
import { RTP_GROUP, RTP_IGNORED, RTP_TOPICS, RgsRuntime, developmentGames, rtpHandlers } from '../src/index';

const { CHILD_ROLE, CHILD_DB, CHILD_PREFIX, CHILD_DIE_AFTER, CHILD_SKEW, CHILD_WALLET, CHILD_RNG, CHILD_LEDGER } = process.env as Record<string, string>;
const broker = withTopicPrefix(testKafka(), CHILD_PREFIX!);
const pool = createTransportPool(CHILD_DB!);
let left = Number(CHILD_DIE_AFTER);
const countdown = () => { if (--left === 0) process.kill(process.pid, 'SIGKILL'); };

if (CHILD_ROLE === 'consumer') {
  const deadly: Broker = { ...broker, subscribe: (o) => broker.subscribe({ ...o, handler: async (m) => { await o.handler(m); if (m.value && Buffer.from(m.value).includes('"rgs.bet.settled"')) countdown(); } }) }; // the others have no effect
  void consume({ pool, broker: deadly, group: RTP_GROUP, topics: RTP_TOPICS, handlers: rtpHandlers, ignore: RTP_IGNORED });
} else {
  class DeadlyWallet extends HttpWalletClient {
    override async settle(betId: string, payout: bigint): Promise<WalletBet> { const r = await super.settle(betId, payout); countdown(); return r; }
  }
  const FIRST = ['top_slot_segment', 'top_slot_multiplier', 'wheel'];
  const deadly = ({ kind, purpose }: DrawSpec): boolean => (CHILD_ROLE === 'dealer' ? kind === 'shuffle' : CHILD_ROLE === 'spinner' ? purpose === 'wheel' : !FIRST.includes(purpose));
  const draws = CHILD_ROLE !== 'engine';
  class DeadlyRng extends HttpRngClient {
    override async draw(r: DrawRequest): Promise<DrawResult> { const d = await super.draw(r); if (deadly(r.spec)) countdown(); return d; }
  }
  // It does not join the RTP group. A member that is killed keeps its partitions until its session runs out, and the test kills an engine about
  // every second: the group would do nothing but rebalance, and the consumers that the test is about would be left without a partition.
  const silent: Broker = { ...broker, subscribe: async () => ({ ready: async () => undefined, stop: async () => undefined }) };
  void new RgsRuntime({
    pool, broker: silent, games: await developmentGames(), wallet: new (draws ? HttpWalletClient : DeadlyWallet)(CHILD_WALLET!), rng: new (draws ? DeadlyRng : HttpRngClient)(CHILD_RNG!), ledger: new HttpLedgerClient(CHILD_LEDGER!), pollMs: 5, leaseMs: 500,
    now: (t) => new Date(t.getTime() + Number(CHILD_SKEW)),
  }).start();
}
