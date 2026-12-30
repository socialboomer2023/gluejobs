/** Of a card, only this is ever kept. */
export interface CardSummary { brand: string; last4: string; expMonth: number; expYear: number }

/** Exactly as the customer typed it. Lives in memory for the length of one request and must reach no log, error or table. */
export interface CardDetails { number: string; expMonth: number; expYear: number; cvv: string }

export type ChargeStatus =
  | { status: 'succeeded'; ref: string }
  /** Final: this key will never be charged. */
  | { status: 'declined'; code: string }
  /** The provider has not decided. */
  | { status: 'pending' };

export interface ChargeRequest { /** Repeating a call with the same key never charges twice. */ key: string; playerId: string; token: string; amount: bigint; currency: string }

/**
 * A payment service. Every call can be repeated. One that throws says nothing about what has happened: ask `getStatus`.
 * A real one keeps the cards itself: the browser hands them to it directly and not to us.
 */
export interface PaymentProvider {
  readonly name: string;
  charge(q: ChargeRequest): Promise<ChargeStatus>;
  /** `unknown`: no charge with this key has arrived, so far. */
  getStatus(key: string): Promise<ChargeStatus | { status: 'unknown' }>;
  /** Returns the whole amount. `refused` is final. */
  refund(q: { key: string; chargeRef: string; amount: bigint }): Promise<{ status: 'succeeded' | 'pending' | 'refused' }>;
  /** What is known of a token of this player, or null. */
  card(playerId: string, token: string): Promise<CardSummary | null>;
}

/** Exchanges card details for a token. Only the sandbox has one here: with a real provider this happens in its own form. */
export interface CardVault { tokenize(playerId: string, card: CardDetails): Promise<{ token: string; card: CardSummary }> }
