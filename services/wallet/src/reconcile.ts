import type { Pool } from '@gp/db';
import type { LedgerClient } from '@gp/contracts';

export interface ReconcileMismatch {
  playerId: string;
  /** Sum of this player's RESERVED reservations in the wallet. */
  walletReserved: bigint;
  /** Balance of player:{id}:reserved in the ledger. */
  ledgerReserved: bigint;
}

/**
 * Compares the wallet's open reservations with the ledger's reserved balances. It only reports; it never corrects.
 * A PENDING reservation mid-flight can show up briefly, so run it on a schedule and alert on persistent mismatches.
 */
export async function reconcileReserved(pool: Pool, ledger: LedgerClient, currency: string): Promise<ReconcileMismatch[]> {
  const wallet = await pool.query("select player_id, sum(amount)::text as total from reservations where currency = $1 and state = 'RESERVED' group by player_id", [currency]);
  const walletMap = new Map<string, bigint>(wallet.rows.map((r) => [r.player_id as string, BigInt(r.total)]));
  const ledgerMap = new Map<string, bigint>();
  for (const b of await ledger.balances(currency, 'player:')) {
    if (b.accountId.endsWith(':reserved')) ledgerMap.set(b.accountId.split(':')[1]!, b.balance);
  }
  const out: ReconcileMismatch[] = [];
  for (const id of new Set([...walletMap.keys(), ...ledgerMap.keys()])) {
    const walletReserved = walletMap.get(id) ?? 0n;
    const ledgerReserved = ledgerMap.get(id) ?? 0n;
    if (walletReserved !== ledgerReserved) out.push({ playerId: id, walletReserved, ledgerReserved });
  }
  return out;
}
