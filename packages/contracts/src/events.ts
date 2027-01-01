import { z } from 'zod';
import { isCurrencyCode } from '@gp/money';
import { PLAYER_ID_RE, isValidAccountId } from './accounts';
import { AmountString, isLedgerText } from './ledger';
import { DEPOSIT_STATES } from './cashier';
import { ACTION_RE, HandViewSchema } from './hand';
import { PLAYER_STATUSES } from './player';
import { BET_TYPE_RE, CONFIG_KEY_RE, GAME_VERSION_RE, ROUND_MODES, ROUND_VOID_REASONS, TABLE_ID_RE } from './rgs';
import { GAME_ID_RE, LIMIT_CHANGES, LIMIT_KINDS, MAX_CONFIG_VERSION_LENGTH, PERIOD_KINDS } from './rules';
import { isIsoInstant } from './time';

/**
 * Events between services. Schemas are strict: every change of a payload, an added field included, is a new version, and
 * consumers are deployed with the new version before producers emit it (docs/runbooks/transport-operations.md).
 */
export interface EventEnvelope<P = unknown> {
  /** `<producer>:<outbox id>`: stable across re-deliveries and unique across services. Consumers de-duplicate on it. */
  id: string;
  type: string;
  version: number;
  /** Partition key: events with the same key are delivered in the order they were committed. */
  key: string;
  /** When the producer's transaction started, as an ISO instant. For money, use the payload's own `createdAt`. */
  occurredAt: string;
  producer: string;
  payload: P;
}

// ---- partition key of ledger events ----

const PLAYER_ACCOUNT_RE = /^player:([A-Za-z0-9_-]{1,64}):(?:cash|bonus|reserved)$/;

/** The players whose accounts an entry touches, each once, in posting order. */
export const playerIdsOf = (postings: readonly { accountId: string }[]): string[] => {
  const ids = new Set<string>();
  for (const p of postings) {
    const m = PLAYER_ACCOUNT_RE.exec(p.accountId);
    if (m) ids.add(m[1]!);
  }
  return [...ids];
};

/**
 * The player an entry belongs to: the only one whose accounts it touches, else null. Entries of one player are keyed by
 * that player; an entry with no player or several is keyed by its own id and has no order relative to theirs.
 */
export const solePlayerIdOf = (postings: readonly { accountId: string }[]): string | null => {
  const ids = playerIdsOf(postings);
  return ids.length === 1 ? ids[0]! : null;
};

// ---- payloads ----

const isoInstant = z.string().refine(isIsoInstant, 'invalid instant');
const currency = z.string().refine(isCurrencyCode, 'invalid currency');
const playerId = z.string().regex(PLAYER_ID_RE);
const ledgerText = (field: 'client' | 'idempotencyKey' | 'kind' | 'ref') => z.string().refine((v) => isLedgerText(field, v), `invalid ${field}`);
const positiveAmount = AmountString.refine((v) => /^[1-9]/.test(v), 'must be positive');
const nonNegativeAmount = AmountString.refine((v) => !v.startsWith('-'), 'must not be negative');
const nonZeroAmount = AmountString.refine((v) => v !== '0', 'must not be zero');

const LedgerEntryPostedV1 = z
  .object({
    id: z.string().uuid(),
    seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    client: ledgerText('client'),
    idempotencyKey: ledgerText('idempotencyKey'),
    kind: ledgerText('kind'),
    ref: ledgerText('ref').nullable(),
    currency,
    /** The only player whose accounts the postings touch, or null when there is none or more than one. */
    playerId: playerId.nullable(),
    /** The ledger's own time of the entry. Periods and windows are computed from this, not from `occurredAt`. */
    createdAt: isoInstant,
    postings: z.array(z.object({ accountId: z.string().refine(isValidAccountId, 'invalid account id'), amount: nonZeroAmount }).strict()).min(2),
  })
  .strict()
  .superRefine((e, ctx) => {
    if (new Set(e.postings.map((p) => p.accountId)).size !== e.postings.length) {
      ctx.addIssue({ code: 'custom', path: ['postings'], message: 'duplicate account' });
    }
    if (e.postings.every((p) => /^-?\d{1,19}$/.test(p.amount)) && e.postings.reduce((sum, p) => sum + BigInt(p.amount), 0n) !== 0n) {
      ctx.addIssue({ code: 'custom', path: ['postings'], message: 'postings do not balance' });
    }
    if (e.playerId !== solePlayerIdOf(e.postings)) {
      ctx.addIssue({ code: 'custom', path: ['playerId'], message: 'does not match the postings' });
    }
  });

const walletId = z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/);
const reservation = { betId: walletId, roundId: walletId, playerId, currency, amount: positiveAmount };
const reservationV1 = <S extends string>(state: S) => z.object({ ...reservation, payout: z.null(), state: z.literal(state) }).strict();

const ReservationSettledV1 = z.object({ ...reservation, payout: nonNegativeAmount, state: z.literal('SETTLED') }).strict();
const ReservationExpiredV1 = z
  .object({
    ...reservation,
    payout: z.null(),
    state: z.literal('EXPIRED'),
    /** False: the wallet gave up on a reserve the ledger never confirmed. True: a ledger entry returned the stake. One bet can emit both. */
    stakeReturned: z.boolean(),
  })
  .strict();

const playerUuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const PlayerCreatedV1 = z.object({ playerId: playerUuid, jurisdiction: z.string().regex(/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/) }).strict();
/** Follows `player.created` when the player was registered above level 0. */
const PlayerKycLevelSetV1 = z.object({ playerId: playerUuid, level: z.number().int().min(0).max(5) }).strict();
const PlayerStatusChangedV1 = z
  .object({
    playerId: playerUuid,
    /** Equal to `to` when a running self-exclusion was extended. */
    from: z.enum(PLAYER_STATUSES),
    to: z.enum(PLAYER_STATUSES),
    reason: z.string().min(1).max(300),
    actor: z.string().min(1).max(100),
    selfExcludedUntil: isoInstant.nullable(),
  })
  .strict();

const LimitChangedV1 = z
  .object({
    playerId,
    currency,
    limit: z.enum(LIMIT_KINDS),
    period: z.enum(PERIOD_KINDS),
    /** Only `lowered` and `raise_applied` change the limit in force. */
    change: z.enum(LIMIT_CHANGES),
    /** The player's own limit before; null: none. */
    from: nonNegativeAmount.nullable(),
    to: nonNegativeAmount.nullable(),
    /** When `to` takes effect, or would have, for a cancelled raise. */
    effectiveAt: isoInstant,
    configVersion: z.string().min(1).max(MAX_CONFIG_VERSION_LENGTH),
  })
  .strict();

// ---- payloads of the game engine ----

const roundRef = { roundId: walletId, tableId: z.string().regex(TABLE_ID_RE), gameId: z.string().regex(GAME_ID_RE) };
/** The exact logic and data that decided. */
const pinned = {
  gameVersion: z.string().regex(GAME_VERSION_RE),
  configKey: z.string().regex(CONFIG_KEY_RE),
  configVersion: z.number().int().positive().max(1_000_000_000),
};
/** A sum of amounts, which can be larger than one amount may be. */
const sum = z.string().regex(/^(0|[1-9]\d{0,38})$/);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const RoundOpenedV1 = z
  .object({ ...roundRef, ...pinned, sequence: count.min(1), mode: z.enum(ROUND_MODES), drawMode: z.enum(['standard', 'fair']), openedAt: isoInstant, closesAt: isoInstant })
  .strict();
const RoundLockedV1 = z.object({ ...roundRef, lockedAt: isoInstant }).strict();
const RoundResolvedV1 = z
  .object({ ...roundRef, ...pinned, /** As defined by the game and its version. */ results: z.record(z.unknown()), outcomeHash: z.string().regex(/^[0-9a-f]{64}$/), resolvedAt: isoInstant })
  .strict();
const RoundSettled = z.object({ ...roundRef, settledAt: isoInstant, /** Accepted bets, per currency. */ totals: z.array(z.object({ currency, bets: count, wagered: sum, paid: sum }).strict()) }).strict();
const oneTotalPerCurrency = (r: { totals: { currency: string }[] }, ctx: z.RefinementCtx): void => {
  if (new Set(r.totals.map((t) => t.currency)).size !== r.totals.length) ctx.addIssue({ code: 'custom', path: ['totals'], message: 'duplicate currency' });
};
const RoundSettledV1 = RoundSettled.superRefine(oneTotalPerCurrency);
const RoundVoidedV1 = z.object({ ...roundRef, reason: z.enum(ROUND_VOID_REASONS), voidedAt: isoInstant }).strict();

/** Of a round for one player, the player: nobody else has to see it. Null for a table that everybody can watch. */
const onlyFor = playerId.nullable();
/** Version 2 says whose round it is. Without that a consumer cannot keep the round of one player from the others. */
const RoundOpenedV2 = RoundOpenedV1.extend({ playerId: onlyFor }).refine((r) => (r.mode === 'instant') === (r.playerId !== null), { path: ['playerId'], message: 'a round on demand has a player, a live one has none' });
/**
 * For rounds without decisions that share a shoe. What the cards will be is bound here, before anybody can bet. `preparing`: this round
 * shuffles a new shoe and takes no bets; its commitment follows with its result.
 */
const RoundOpenedV3 = RoundOpenedV1
  .extend({
    playerId: z.null(), mode: z.literal('live'),
    shoe: z.object({ /** The round that drew it. */ roundId: walletId, /** Cards used before this round. */ start: count, commitment: z.string().regex(/^[0-9a-f]{64}$/).nullable(), preparing: z.boolean() }).strict(),
  })
  .superRefine(({ roundId, shoe }, ctx) => {
    const fits = typeof shoe === 'object' && shoe !== null && (shoe.preparing ? shoe.roundId === roundId && shoe.start === 0 && shoe.commitment === null : shoe.roundId !== roundId && shoe.start > 0 && shoe.commitment !== null);
    if (!fits) ctx.addIssue({ code: 'custom', path: ['shoe'], message: 'a shoe is new and unknown, or in use and committed to' });
  });
const RoundLockedV2 = RoundLockedV1.extend({ playerId: onlyFor });
const RoundResolvedV2 = RoundResolvedV1.extend({ playerId: onlyFor });
/**
 * The first draws of a live round have led to further ones, which are made at `bonusAt` at the earliest. `results`: what is known so far, as
 * defined by the game. Of the further draws nothing exists yet.
 */
const RoundBonusV1 = z.object({ ...roundRef, ...pinned, playerId: z.null(), results: z.record(z.unknown()), announcedAt: isoInstant, bonusAt: isoInstant }).strict();
const RoundSettledV2 = RoundSettled.extend({ playerId: onlyFor }).superRefine(oneTotalPerCurrency);
const RoundVoidedV2 = RoundVoidedV1.extend({ playerId: onlyFor });
const HandDealtV1 = z.object({ ...roundRef, playerId: onlyFor, view: HandViewSchema, dealtAt: isoInstant }).strict();
/** `automatic`: made for a seat whose time was over. `view` is complete, so that whoever has missed an event needs only the next one. */
const HandActionV1 = z
  .object({ ...roundRef, playerId: onlyFor, seat: count, hand: count, action: z.string().regex(ACTION_RE), automatic: z.boolean(), view: HandViewSchema, actedAt: isoInstant })
  .strict();

const engineBet = { betId: walletId, ...roundRef, ...pinned, playerId, currency, betType: z.string().regex(BET_TYPE_RE), amount: positiveAmount };
/** The bet takes part in the round: its stake is reserved. A bet that was refused or came too late has no event. */
const BetPlacedV1 = z.object({ ...engineBet, acceptedAt: isoInstant }).strict();
const BetSettledV1 = z.object({ ...engineBet, payout: nonNegativeAmount, settledAt: isoInstant }).strict();
/** An accepted bet of a voided round. Its stake has been returned. */
const BetVoidedV1 = z.object({ ...engineBet, voidedAt: isoInstant }).strict();

// ---- payloads of cashier and back office ----

const DepositStateChangedV1 = z
  .object({
    depositId: playerUuid, playerId, currency, amount: positiveAmount,
    /** Null: just created. */
    from: z.enum(DEPOSIT_STATES).nullable(),
    to: z.enum(DEPOSIT_STATES),
    /** A code such as `card_declined` or `rules:deposit_limit`, or null. */
    reason: z.string().regex(/^[a-z0-9_:]{1,80}$/).nullable(),
    changedAt: isoInstant,
  })
  .strict();
/** Without the operators and their note: whoever needs them reads the audit trail of the back office. */
const AdjustmentExecutedV1 = z
  .object({
    requestId: playerUuid, playerId, currency, amount: positiveAmount, direction: z.enum(['credit', 'debit']), reasonCode: z.string().regex(/^[a-z0-9_]{1,40}$/),
    /** The requester has also approved it, which only development environments allow. */
    selfApproved: z.boolean(),
    /** Below the amount from which a second person is needed. */
    autoApproved: z.boolean(),
    executedAt: isoInstant,
  })
  .strict();

// ---- registry ----

interface EventDefinition<S extends z.ZodTypeAny = z.ZodTypeAny> {
  /** One topic per aggregate, because order is only kept within a topic. The envelope's `type` tells its events apart. */
  topic: string;
  /** The one service that emits the event. */
  producer: string;
  payload: S;
  /** The partition key that belongs to a payload. */
  key(payload: z.infer<S>): string;
}
const define = <S extends z.ZodTypeAny>(d: EventDefinition<S>): EventDefinition<S> => d;

const walletEvent = <S extends z.ZodType<{ playerId: string }, z.ZodTypeDef, unknown>>(payload: S) =>
  define({ topic: 'wallet.reservation', producer: 'wallet', payload, key: (p: z.infer<S>) => p.playerId });

const roundEvent = <S extends z.ZodType<{ roundId: string }, z.ZodTypeDef, unknown>>(payload: S) =>
  define({ topic: 'rgs.round', producer: 'rgs', payload, key: (p: z.infer<S>) => p.roundId });
/** By player, not by round: limits, bonuses and histories need the bets of one player in order, across rounds. */
const betEvent = <S extends z.ZodType<{ playerId: string }, z.ZodTypeDef, unknown>>(payload: S) =>
  define({ topic: 'rgs.bet', producer: 'rgs', payload, key: (p: z.infer<S>) => p.playerId });

/** Every event that may cross a service boundary, as `<type>@<version>`. */
export const EVENTS = {
  'ledger.entry.posted@1': define({ topic: 'ledger.entry', producer: 'ledger', payload: LedgerEntryPostedV1, key: (p) => p.playerId ?? p.id }),
  /** Registered, but not emitted: the wallet writes no event when it creates a PENDING reservation. */
  'wallet.reservation.pending@1': walletEvent(reservationV1('PENDING')),
  'wallet.reservation.reserved@1': walletEvent(reservationV1('RESERVED')),
  'wallet.reservation.settled@1': walletEvent(ReservationSettledV1),
  'wallet.reservation.refunded@1': walletEvent(reservationV1('REFUNDED')),
  'wallet.reservation.expired@1': walletEvent(ReservationExpiredV1),
  'wallet.reservation.rejected@1': walletEvent(reservationV1('REJECTED')),
  'player.created@1': define({ topic: 'player', producer: 'player', payload: PlayerCreatedV1, key: (p) => p.playerId }),
  'player.kyc_level_set@1': define({ topic: 'player', producer: 'player', payload: PlayerKycLevelSetV1, key: (p) => p.playerId }),
  'player.status_changed@1': define({ topic: 'player', producer: 'player', payload: PlayerStatusChangedV1, key: (p) => p.playerId }),
  'rules.limit_changed@1': define({ topic: 'rules.limit', producer: 'rules', payload: LimitChangedV1, key: (p) => p.playerId }),
  'cashier.deposit.state_changed@1': define({ topic: 'cashier.deposit', producer: 'cashier', payload: DepositStateChangedV1, key: (p) => p.playerId }),
  'backoffice.adjustment.executed@1': define({ topic: 'backoffice.adjustment', producer: 'backoffice', payload: AdjustmentExecutedV1, key: (p) => p.playerId }),
  /** Version 1 of these five is not emitted any more. */
  'rgs.round.opened@1': roundEvent(RoundOpenedV1),
  'rgs.round.locked@1': roundEvent(RoundLockedV1),
  'rgs.round.resolved@1': roundEvent(RoundResolvedV1),
  'rgs.round.settled@1': roundEvent(RoundSettledV1),
  'rgs.round.voided@1': roundEvent(RoundVoidedV1),
  'rgs.round.opened@2': roundEvent(RoundOpenedV2),
  'rgs.round.opened@3': roundEvent(RoundOpenedV3),
  'rgs.round.locked@2': roundEvent(RoundLockedV2),
  'rgs.round.bonus@1': roundEvent(RoundBonusV1),
  'rgs.round.resolved@2': roundEvent(RoundResolvedV2),
  'rgs.round.settled@2': roundEvent(RoundSettledV2),
  'rgs.round.voided@2': roundEvent(RoundVoidedV2),
  'rgs.hand.dealt@1': roundEvent(HandDealtV1),
  'rgs.hand.action@1': roundEvent(HandActionV1),
  'rgs.bet.placed@1': betEvent(BetPlacedV1),
  'rgs.bet.settled@1': betEvent(BetSettledV1),
  'rgs.bet.voided@1': betEvent(BetVoidedV1),
} as const;

export type EventName = keyof typeof EVENTS;
export type EventPayload<N extends EventName> = z.infer<(typeof EVENTS)[N]['payload']>;
export type EventOf<N extends EventName> = EventEnvelope<EventPayload<N>>;

export const EVENT_NAMES = Object.keys(EVENTS) as EventName[];
export const EVENT_TOPICS: string[] = [...new Set(EVENT_NAMES.map((n) => EVENTS[n].topic))];

export const isEventName = (name: string): name is EventName => Object.hasOwn(EVENTS, name);
export const eventDefinition = (type: string, version: number): EventDefinition | undefined => {
  const name = `${type}@${version}`;
  return isEventName(name) ? (EVENTS[name] as unknown as EventDefinition) : undefined;
};
export const eventsOnTopic = (topic: string): EventName[] => EVENT_NAMES.filter((n) => EVENTS[n].topic === topic);

/** An outbox row as an envelope. Always gives the same envelope for the same row, so every copy of an event is identical. */
export const envelopeOf = (
  producer: string,
  row: { id: number; topic: string; version: number; partitionKey: string; createdAt: Date; payload: unknown },
): EventEnvelope => ({
  id: `${producer}:${row.id}`, type: row.topic, version: row.version, key: row.partitionKey, occurredAt: row.createdAt.toISOString(), producer, payload: row.payload,
});

// ---- parsing ----

const EVENT_ID_RE = /^[a-z][a-z0-9-]{0,39}:[1-9]\d{0,18}$/;

const EnvelopeSchema = z
  .object({
    id: z.string().regex(EVENT_ID_RE),
    type: z.string().min(1).max(100),
    version: z.number().int().positive().max(1_000_000),
    key: z.string().min(1).max(200),
    occurredAt: isoInstant,
    producer: z.string().min(1).max(40),
    payload: z.unknown(),
  })
  .strict();

export type ParsedEvent =
  | { ok: true; name: EventName; event: EventEnvelope }
  | {
      ok: false;
      /** `malformed`: not an envelope. `unknown_event`: type or version not registered here. `invalid_payload`: registered, but the content breaks its contract. */
      reason: 'malformed' | 'unknown_event' | 'invalid_payload';
      /** Says where the problem is. Never contains values from the message. */
      error: string;
      eventId: string | null;
    };

/** Field paths and issue codes only: the messages of zod can quote the received value. */
const describe = (e: z.ZodError): string =>
  e.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.code === 'custom' ? i.message : i.code}`).join('; ').slice(0, 500);

/**
 * What a producer checks before it stores an event: the rules that `parseEvent` applies to the same payload later. `payload` is
 * the JSON form. Never throws; `error` never contains values. On success gives the partition key that belongs to the payload.
 */
export function checkEvent(e: { type: string; version: number; producer: string; payload: unknown }): { ok: true; partitionKey: string } | { ok: false; error: string } {
  const def = eventDefinition(e.type, e.version);
  if (def?.producer !== e.producer) return { ok: false, error: 'not a registered event of this producer' };
  const payload = def.payload.safeParse(e.payload);
  return payload.success ? { ok: true, partitionKey: def.key(payload.data) } : { ok: false, error: `payload: ${describe(payload.error)}` };
}

/**
 * Checks a message received from the broker. Never throws. `source` is where the message was found: an event on a topic or
 * under a key that is not its own is refused, because its order relative to other events cannot be trusted.
 */
export function parseEvent(raw: Uint8Array | string | null, source?: { topic: string; key: string | null }): ParsedEvent {
  const fail = (reason: 'malformed' | 'unknown_event' | 'invalid_payload', error: string, eventId: string | null = null): ParsedEvent => ({ ok: false, reason, error, eventId });
  try {
    if (raw === null) return fail('malformed', 'message has no value');
    let json: unknown;
    try {
      json = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw));
    } catch {
      return fail('malformed', 'not valid UTF-8 JSON');
    }
    const envelope = EnvelopeSchema.safeParse(json);
    if (!envelope.success) return fail('malformed', `envelope: ${describe(envelope.error)}`);
    const event = envelope.data as EventEnvelope;
    const name = `${event.type}@${event.version}`;
    if (!isEventName(name)) return fail('unknown_event', 'type and version are not registered', event.id);
    const def = EVENTS[name] as unknown as EventDefinition;
    if (event.producer !== def.producer || !event.id.startsWith(`${def.producer}:`)) return fail('malformed', 'producer does not own this event type', event.id);
    if (source && source.topic !== def.topic) return fail('malformed', 'found on a topic that is not its own', event.id);
    if (source && source.key !== event.key) return fail('malformed', 'message key differs from the envelope key', event.id);
    const payload = def.payload.safeParse(event.payload);
    if (!payload.success) return fail('invalid_payload', `payload: ${describe(payload.error)}`, event.id);
    if (def.key(payload.data) !== event.key) return fail('invalid_payload', 'key is not the partition key of this payload', event.id);
    return { ok: true, name, event: { ...event, payload: payload.data } };
  } catch {
    return fail('malformed', 'message cannot be read'); // e.g. nesting too deep for the parser
  }
}
