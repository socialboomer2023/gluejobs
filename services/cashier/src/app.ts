import { z } from 'zod';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { ErrorCode, PLAYER_ID_RE, PlatformError } from '@gp/contracts';
import { mapDbErrors } from '@gp/service-kit';
import { TEST_CARDS } from './cards';
import { CreateDepositBody, type CashierCurrency, type Deposits, type DepositWallet } from './deposits';
import type { CardVault } from './provider';
import type { Webhooks } from './webhooks';

const playerId = z.string().regex(PLAYER_ID_RE);
const Player = z.object({ playerId });
const DepositRef = z.object({ playerId, depositId: z.string().max(100) });
const RefundBody = z.object({ requestId: z.string().uuid() }).strict();
const WebhookBody = z.object({ payload: z.string().min(2).max(20_000), signature: z.string().max(200) }).strict();
const CardBody = z.object({ playerId, number: z.string().max(40), expMonth: z.number(), expYear: z.number(), cvv: z.string().max(10) }).strict();

export const CASHIER_BODY_LIMIT = 64 * 1024;

export interface CashierAppDeps {
  deposits: Deposits;
  /** Null: this installation takes no cards. */
  vault: CardVault | null;
  webhooks: Webhooks | null;
  mode: 'none' | 'sandbox';
  currencies: ReadonlyMap<string, CashierCurrency>;
  wallet: Pick<DepositWallet, 'currencies'>;
}

/**
 * Internal API for the gateway, which vouches for `playerId`, and for the back office. A deposit that was declined is an answer and not
 * an error: look at `state`.
 */
export function buildCashierApp({ deposits, vault, webhooks, mode, currencies, wallet }: CashierAppDeps, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp({ mapError: mapDbErrors, ...opts, bodyLimit: opts.bodyLimit ?? CASHIER_BODY_LIMIT });
  const unavailable = () => new PlatformError(ErrorCode.PAYMENTS_UNAVAILABLE, 'deposits are not available', { retryable: false, reason: 'no_provider' });

  app.get('/v1/config', async () => {
    const known = await wallet.currencies();
    return {
      mode,
      currencies: known.filter((c) => c.active && mode !== 'none' && currencies.get(c.code)?.provider === mode).map((c) => ({ code: c.code, exponent: c.exponent, kind: c.kind, min: currencies.get(c.code)!.min.toString(), max: currencies.get(c.code)!.max.toString() })),
      testCards: mode === 'sandbox' ? TEST_CARDS.map(({ number, brand, label }) => ({ number, brand, label })) : [],
    };
  });

  app.post('/v1/card-tokens', async (req, reply) => {
    if (!vault) throw unavailable();
    const parsed = CardBody.safeParse(req.body);
    // Not the usual error: that one says what was wrong with which value.
    if (!parsed.success) throw new PlatformError(ErrorCode.VALIDATION, 'the card details are not complete', { reason: 'card_details' });
    const { playerId: id, ...card } = parsed.data;
    return reply.status(201).send(await vault.tokenize(id, card));
  });

  app.post('/v1/deposits', async (req, reply) => {
    const d = await deposits.create(CreateDepositBody.parse(req.body));
    return reply.status(d.replayed ? 200 : 201).send(d);
  });
  app.get('/v1/players/:playerId/deposits', async (req) => ({ deposits: await deposits.list(Player.parse(req.params).playerId) }));
  app.get('/v1/players/:playerId/deposits/:depositId', async (req) => { const p = DepositRef.parse(req.params); return deposits.get(p.playerId, p.depositId); });
  app.post('/v1/players/:playerId/deposits/:depositId/refund', async (req) => { const p = DepositRef.parse(req.params); return deposits.requestRefund(p.playerId, p.depositId, RefundBody.parse(req.body).requestId); });

  app.post('/v1/webhooks', async (req) => {
    if (!webhooks) throw unavailable();
    const { payload, signature } = WebhookBody.parse(req.body);
    return webhooks.receive(payload, signature);
  });
  return app;
}
