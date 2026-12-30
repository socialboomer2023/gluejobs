import { ErrorCode, EXTERNAL_DEPOSITS, HOUSE_ADJUSTMENTS, HOUSE_PAYOUTS, HOUSE_WAGERS, PlatformError, playerIdsOf } from '@gp/contracts';

/**
 * Which kinds of entries each service may post, and which accounts other than those of the player they may touch. A service that has
 * been taken over cannot make its postings look like those of another one, and a manual credit cannot pose as a deposit.
 */
const RIGHTS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  wallet: { deposit: [EXTERNAL_DEPOSITS], reserve: [], settle: [HOUSE_WAGERS, HOUSE_PAYOUTS], refund: [], expire: [] },
  cashier: { deposit_refund: [EXTERNAL_DEPOSITS], deposit_refund_reversal: [EXTERNAL_DEPOSITS] },
  backoffice: { adjustment: [HOUSE_ADJUSTMENTS] },
};

const own = <T>(o: Readonly<Record<string, T>> | undefined, key: string): T | undefined => (o && Object.hasOwn(o, key) ? o[key] : undefined);

/** For callers that are known. While authentication is off there is nobody to hold to anything. */
export function checkRights(caller: string | undefined, e: { client: string; kind: string; postings: readonly { accountId: string }[] }): void {
  if (caller === undefined) return;
  const refuse = (message: string): never => { throw new PlatformError(ErrorCode.FORBIDDEN, message, { caller }); };
  if (e.client !== caller) refuse('an entry must name its poster as client');
  const accounts = own(own(RIGHTS, caller), e.kind);
  if (!accounts) return refuse('this service may not post this kind of entry');
  if (playerIdsOf(e.postings).length !== 1 || !e.postings.every((p) => p.accountId.startsWith('player:') || accounts.includes(p.accountId))) refuse('this kind of entry may not touch these accounts');
}
