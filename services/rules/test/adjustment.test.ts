import { afterAll, beforeAll, expect, it } from 'vitest';
import { InMemoryBroker } from '@gp/broker';
import { HOUSE_ADJUSTMENTS } from '@gp/contracts';
import { World, type Instance } from './world';

let w: World;
let i: Instance;
beforeAll(async () => { w = await World.create('r_adjust', new InMemoryBroker()); i = await w.startRules(); await w.open(i); });
afterAll(async () => { await i.stop(); await w.stop(); });

it('a manual credit or debit counts as no deposit, stake or loss, and the counters still equal the ledger', async () => {
  const p = await w.player();
  await i.runtime.service.limits.set({ playerId: p, currency: 'USD', kind: 'deposit', period: 'day', amount: 100n, actor: 'test', reason: 'test' });
  const adjust = (key: string, amount: bigint) => w.ledger.post({ client: 'backoffice', idempotencyKey: `adjustment:${key}`, kind: 'adjustment', currency: 'USD', postings: [{ accountId: HOUSE_ADJUSTMENTS, amount: -amount }, { accountId: `player:${p}:cash`, amount }] });
  await adjust('1', 5_000n);
  await adjust('2', -1_000n);
  await w.settled();
  const { rows } = await w.dbs.rules.pool.query('select deposited, staked, paid_out, wagered, net_loss, entries from player_counters where player_id = $1', [p]);
  expect(rows.reduce((n, r) => n + Number(r.entries), 0)).toBe(2);
  for (const r of rows) expect(r).toMatchObject({ deposited: '0', staked: '0', paid_out: '0', wagered: '0', net_loss: '0' });
  await w.expectAgreement(i);
  // The whole deposit limit is still there, and not more than that.
  const wallet = w.wallet(i);
  await expect(wallet.deposit({ playerId: p, currency: 'USD', amount: 101n, idempotencyKey: 'over' })).rejects.toMatchObject({ code: 'RULE_VIOLATION' });
  await expect(wallet.deposit({ playerId: p, currency: 'USD', amount: 100n, idempotencyKey: 'full' })).resolves.toEqual({ replayed: false });
  expect(await wallet.balance(p, 'USD')).toEqual({ cash: 4_100n, reserved: 0n });
});
