import type { Pool } from '@gp/db';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { ErrorCode, PlatformError, PostEntryBody, activityToJson, entryToJson, isLedgerText, isValidAccountId, ledgerTextRule } from '@gp/contracts';
import { isCurrencyCode } from '@gp/money';
import { getActivity, parseActivityQuery } from './activity';
import { EntriesParams, EntriesQuery, listPlayerEntries } from './entries';
import { checkRights } from './rights';
import { audit, findEntry, getBalance, listBalances, postEntry } from './ledger';

const bad = (msg: string) => new PlatformError(ErrorCode.VALIDATION, msg);
const requireCurrency = (c: string) => { if (!isCurrencyCode(c)) throw bad('invalid currency'); };

/** Internal API: reachable only from other platform services, never from players. */
export function buildLedgerApp(pool: Pool, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp(opts);

  app.post('/v1/entries', async (req, reply) => {
    const body = PostEntryBody.parse(req.body);
    checkRights(req.caller, body);
    const result = await postEntry(pool, { ...body, postings: body.postings.map((p) => ({ accountId: p.accountId, amount: BigInt(p.amount) })) });
    return reply.status(result.replayed ? 200 : 201).send({ entry: entryToJson(result.entry), replayed: result.replayed });
  });

  app.get('/v1/entries/lookup', async (req) => {
    const { client, key } = req.query as { client?: unknown; key?: unknown };
    if (!isLedgerText('client', client)) throw bad(ledgerTextRule('client'));
    if (!isLedgerText('idempotencyKey', key)) throw bad(ledgerTextRule('idempotencyKey'));
    const entry = await findEntry(pool, client, key);
    if (!entry) throw new PlatformError(ErrorCode.NOT_FOUND, 'entry not found', { resource: 'entry' });
    return { entry: entryToJson(entry) };
  });

  app.get('/v1/balances/:currency/:accountId', async (req) => {
    const { currency, accountId } = req.params as { currency: string; accountId: string };
    requireCurrency(currency);
    if (!isValidAccountId(accountId)) throw bad('invalid account id');
    return { balance: (await getBalance(pool, currency, accountId)).toString() };
  });

  app.get('/v1/balances/:currency', async (req) => {
    const { currency } = req.params as { currency: string };
    requireCurrency(currency);
    const { prefix = '' } = req.query as { prefix?: unknown };
    if (typeof prefix !== 'string' || prefix.length > 100) throw bad('invalid prefix');
    const rows = await listBalances(pool, currency, prefix);
    return { balances: rows.map((r) => ({ accountId: r.accountId, balance: r.balance.toString() })) };
  });

  app.get('/v1/players/:playerId/activity', async (req) => {
    const { playerId } = req.params as { playerId: string };
    const { currency, from, to } = req.query as Record<string, unknown>;
    return activityToJson(await getActivity(pool, parseActivityQuery({ playerId, currency, from, to })));
  });

  app.get('/v1/players/:playerId/entries', async (req) => listPlayerEntries(pool, EntriesParams.parse(req.params).playerId, EntriesQuery.parse(req.query)));

  app.get('/v1/audit/:currency', async (req) => {
    const { currency } = req.params as { currency: string };
    requireCurrency(currency);
    const r = await audit(pool, currency);
    return { ...r, balanceMismatches: r.balanceMismatches.map((m) => ({ accountId: m.accountId, expected: m.expected.toString(), actual: m.actual.toString() })) };
  });

  return app;
}
