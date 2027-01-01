import { useState } from 'react';
import { changeText, moneyText } from '../shared/money';
import { Button, Notice, useAction, useLoaded, when } from '../shared/ui';
import { BET_LABELS, resultText as baccaratText, type Deal } from './baccaratModel';
import { BET_TYPES } from './blackjackModel';
import { selectionText, type Selection } from './roulette';
import { useSession } from './session';
import { KIND_LABELS, resultText as wheelText, type Result } from './wheelModel';

interface Bet { betId: string; currency: string; amount: string; selection: Selection & { seat?: number }; betType: string; seat?: number; state: string; payout: string | null; /** Without the most that one player can win in a round. */ fullPayout?: string; createdAt: string; results: { number?: number; dealer?: { total: number; blackjack: boolean }; winner?: Deal['winner']; wheel?: Result['wheel'] } | null }
interface Entry { id: string; kind: string; currency: string; createdAt: string; cash: string; reserved: string }
export const KINDS: Record<string, string> = { deposit: 'Deposit', deposit_refund: 'Deposit refunded', deposit_refund_reversal: 'Refund reversed', reserve: 'Stake', settle: 'Bet settled', refund: 'Stake returned', expire: 'Stake returned', adjustment: 'Adjustment by the operator' };
const STATES: Record<string, string> = { PENDING: 'Being placed', ACCEPTED: 'In play', SETTLED: 'Settled', VOIDED: 'Round void, stake returned', REJECTED: 'Refused', CANCELLING: 'Being returned', CANCELLED: 'Returned' };

const betText = (b: Bet): string => (b.seat === undefined ? BET_LABELS[b.betType] ?? (KIND_LABELS as Record<string, string>)[b.betType] ?? selectionText(b.selection) : `${BET_TYPES[b.betType] ?? b.betType}, seat ${b.seat + 1}`);
const resultText = ({ results: r, state }: Bet): string | number | undefined => (r?.winner ? baccaratText(r as unknown as Deal) : r?.wheel ? wheelText(r as unknown as Result) : undefined) ?? r?.number ?? (r?.dealer ? `Dealer ${r.dealer.blackjack ? 'blackjack' : r.dealer.total}` : STATES[state]);

export function History() {
  const { api, balances } = useSession();
  const exponent = (code: string) => balances.find((b) => b.currency === code)?.exponent ?? 2;
  const [older, setOlder] = useState<Bet[]>([]);
  const [next, setNext] = useState<string | null>();
  const bets = useLoaded<{ items: Bet[]; next: string | null }>(() => api.get('/v1/history'), [api]);
  const statement = useLoaded<{ entries: Entry[] }>(() => api.get('/v1/statement?limit=50'), [api]);
  const cursor = next === undefined ? bets.data?.next : next;
  const more = useAction(async () => { const r = await api.get<{ items: Bet[]; next: string | null }>(`/v1/history?cursor=${cursor}`); setOlder((o) => [...o, ...r.items]); setNext(r.next); });
  const items = [...(bets.data?.items ?? []), ...older];
  return (
    <>
      <h1>History</h1>
      {(bets.error ?? statement.error) && <Notice kind="error">{bets.error ?? statement.error}</Notice>}
      <h2>Bets</h2>
      {bets.data && items.length === 0 && <p className="hint">No bets yet.</p>}
      {items.length > 0 && (
        <div className="scroll"><table>
          <thead><tr><th scope="col">When</th><th scope="col">Bet</th><th scope="col" className="number">Stake</th><th scope="col">Result</th><th scope="col" className="number">Paid</th></tr></thead>
          <tbody>{items.map((b) => <tr key={b.betId}><td>{when(b.createdAt)}</td><td>{betText(b)}</td><td className="number">{moneyText(b.amount, exponent(b.currency), b.currency)}</td><td>{resultText(b)}</td><td className="number">{b.payout === null ? '' : moneyText(b.payout, exponent(b.currency), b.currency)}{b.fullPayout && <span className="hint"><br />the most in a round, instead of {moneyText(b.fullPayout, exponent(b.currency), b.currency)}</span>}</td></tr>)}</tbody>
        </table></div>
      )}
      {cursor && <Button busy={more.busy} onClick={() => void more.go()}>Show older bets</Button>}
      <h2>Account statement</h2>
      <div className="scroll"><table data-testid="statement">
        <thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col" className="number">Change of balance</th></tr></thead>
        <tbody>{statement.data?.entries.map((e) => <tr key={e.id}><td>{when(e.createdAt)}</td><td>{KINDS[e.kind] ?? e.kind}</td><td className="number">{changeText(e.cash, exponent(e.currency), e.currency)}</td></tr>)}</tbody>
      </table></div>
    </>
  );
}
