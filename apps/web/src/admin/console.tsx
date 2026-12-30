import { createContext, useContext } from 'react';
import type { Api } from '../shared/api';

export interface Operator { adminId: string; username: string; status: 'active' | 'disabled'; roles: string[]; mustChangePassword: boolean; twoFactor: boolean; awaitingActivation: boolean; createdAt: string; lastLoginAt: string | null }
export interface Me extends Operator { permissions: string[] }
export interface Currency { code: string; kind: string; exponent: number; active: boolean; adjustments: { autoApproveBelow: string; dailyCapPerAdmin: string } | null }
export interface Config { currencies: Currency[]; reasons: { code: string; label: string }[]; allowSelfApproval: boolean; twoFactor: 'required' | 'optional' }
export interface MoneyRequest {
  requestId: string; kind: 'adjustment' | 'deposit_refund' | 'admin_change'; state: string; createdBy: { adminId: string; username: string }; createdAt: string; note: string; playerId: string | null; currency: string | null; amount: string | null; direction: 'credit' | 'debit' | null;
  reasonCode: string | null; overrideReason: string | null; depositId: string | null; adminChange: { type: string; username?: string; adminId?: string; roles?: string[] } | null; autoApproved: boolean; selfApproved: boolean; decidedBy: { username: string } | null; decidedAt: string | null; decisionNote: string | null; failure: string | null;
}
/** For the first login of an operator. `part`: when two people decide, each has one half. */
export interface Activation { username: string; activationCode: string; part: 'whole' | 'first' | 'second'; expiresAt: string | null }

export interface Console { api: Api; me: Me; config: Config; can: (permission: string) => boolean }
export const ConsoleContext = createContext<Console | null>(null);
export const useConsole = (): Console => { const c = useContext(ConsoleContext); if (!c) throw new Error('not logged in'); return c; };
export const exponentOf = (config: Config, code: string): number => config.currencies.find((c) => c.code === code)?.exponent ?? 2;

const TONE: Record<string, string> = { active: 'good', EXECUTED: 'good', CREDITED: 'good', SETTLED: 'good', PENDING: 'wait', APPROVED: 'wait', self_excluded: 'wait', suspended: 'bad', blocked: 'bad', disabled: 'bad', FAILED: 'bad', REJECTED: 'bad', EXPIRED: 'bad', DECLINED: 'bad' };
export const State = ({ of }: { of: string }) => <span className={`state ${TONE[of] ?? ''}`}>{of.toLowerCase().replaceAll('_', ' ')}</span>;
