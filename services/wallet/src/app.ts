import { z } from 'zod';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { AmountString } from '@gp/contracts';
import type { Reservation, Wallet } from './wallet';

// zod runs refinements even on a string AmountString already rejected, so these compare text and never parse it.
const amount = AmountString.refine((s) => s !== '0' && !s.startsWith('-'), 'amount must be positive').transform((s) => BigInt(s));
const payout = AmountString.refine((s) => !s.startsWith('-'), 'payout must not be negative').transform((s) => BigInt(s));

const DepositBody = z.object({ playerId: z.string(), currency: z.string(), amount, idempotencyKey: z.string().min(1).max(100) });
const ReserveBody = z.object({ betId: z.string().min(1).max(100), roundId: z.string().min(1).max(100), playerId: z.string(), currency: z.string(), amount, game: z.string().max(64).optional(), ttlMs: z.number().int().positive().optional() });
const SettleBody = z.object({ payout });
const SettleRoundBody = z.object({ results: z.array(z.object({ betId: z.string(), payout })).min(1) });

const view = (r: Reservation) => ({
  betId: r.betId, roundId: r.roundId, playerId: r.playerId, currency: r.currency,
  amount: r.amount.toString(), state: r.state, payout: r.payout === null ? null : r.payout.toString(), expiresAt: r.expiresAt.toISOString(),
  ...(r.realityCheckDue ? { realityCheckDue: true } : {}),
});

/** Internal API for the game engine and other platform services. Players never call this directly. */
export function buildWalletApp(wallet: Wallet, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp(opts);

  app.post('/v1/deposits', async (req, reply) => {
    const b = DepositBody.parse(req.body);
    const r = await wallet.deposit(b);
    return reply.status(r.replayed ? 200 : 201).send(r);
  });

  app.post('/v1/reservations', async (req, reply) => reply.status(201).send(view(await wallet.reserve(ReserveBody.parse(req.body)))));

  app.post('/v1/reservations/:betId/settle', async (req) => {
    const { betId } = req.params as { betId: string };
    return view(await wallet.settleBet(betId, SettleBody.parse(req.body).payout));
  });

  app.post('/v1/reservations/:betId/refund', async (req) => view(await wallet.refundBet((req.params as { betId: string }).betId)));

  app.post('/v1/rounds/:roundId/settle', async (req) => {
    const { roundId } = req.params as { roundId: string };
    return { bets: (await wallet.settleRound(roundId, SettleRoundBody.parse(req.body).results)).map(view) };
  });

  app.post('/v1/rounds/:roundId/refund', async (req) => ({ bets: (await wallet.refundRound((req.params as { roundId: string }).roundId)).map(view) }));

  app.get('/v1/currencies', async () => ({ currencies: await wallet.currencies() }));

  app.get('/v1/players/:playerId/balances/:currency', async (req) => {
    const { playerId, currency } = req.params as { playerId: string; currency: string };
    const b = await wallet.balance(playerId, currency);
    return { cash: b.cash.toString(), reserved: b.reserved.toString() };
  });

  return app;
}
