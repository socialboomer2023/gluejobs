import { createContext, useContext } from 'react';
import type { Api } from '../shared/api';

export interface Balance { currency: string; kind: string; exponent: number; cash: string; reserved: string }
export interface Profile { playerId: string; username: string; email: string; status: 'active' | 'self_excluded' | 'blocked' | 'suspended'; selfExcludedUntil: string | null; jurisdiction: string; kycLevel: number }
export interface Session {
  api: Api;
  me: Profile;
  balances: Balance[];
  /** The currency that is played with. */
  currency: Balance;
  choose: (code: string) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}
export const SessionContext = createContext<Session | null>(null);
export const useSession = (): Session => { const s = useContext(SessionContext); if (!s) throw new Error('not logged in'); return s; };
