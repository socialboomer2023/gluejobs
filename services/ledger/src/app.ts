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
