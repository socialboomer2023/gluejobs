import type { Pool } from '@gp/db';
import { CURRENCY_KINDS, ErrorCode, PlatformError, type CurrencyKind } from '@gp/contracts';
import { isCurrencyCode } from '@gp/money';

export interface Currency { code: string; kind: CurrencyKind; exponent: number; active: boolean }

export const listCurrencies = async (pool: Pool): Promise<Currency[]> =>
  (await pool.query('select code, kind, exponent, active from currencies order by code')).rows.map((r) => ({ code: r.code, kind: r.kind, exponent: r.exponent, active: r.active }));

/**
 * For operators' scripts: adds a currency. False: it is there already. Kind and exponent can never change, because they say what all
 * stored amounts mean.
 */
export async function defineCurrency(pool: Pool, c: { code: string; kind: CurrencyKind; exponent: number; cashoutAllowed: boolean }): Promise<boolean> {
  if (!isCurrencyCode(c.code) || !CURRENCY_KINDS.includes(c.kind) || !Number.isInteger(c.exponent) || c.exponent < 0 || c.exponent > 8) throw new PlatformError(ErrorCode.VALIDATION, 'invalid currency');
  const { rowCount } = await pool.query('insert into currencies (code, kind, exponent, cashout_allowed) values ($1,$2,$3,$4) on conflict do nothing', [c.code, c.kind, c.exponent, c.cashoutAllowed]);
  if (rowCount) return true;
  const { rows: [r] } = await pool.query('select kind, exponent from currencies where code = $1', [c.code]);
  if (r.kind !== c.kind || r.exponent !== c.exponent) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'the currency exists with another kind or exponent', { code: c.code });
  return false;
}
