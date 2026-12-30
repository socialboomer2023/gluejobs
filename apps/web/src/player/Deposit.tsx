import { useState, type FormEvent } from 'react';
import { ApiError, newKey } from '../shared/api';
import { amountText, moneyText, parseAmount } from '../shared/money';
import { Button, Field, Notice, useAction, useLoaded, when } from '../shared/ui';
import { useSession } from './session';

interface CashierInfo { mode: 'none' | 'sandbox'; currencies: { code: string; exponent: number; min: string; max: string }[]; testCards: { number: string; brand: string; label: string }[] }
interface DepositInfo { depositId: string; currency: string; amount: string; state: string; reason: string | null; card: { brand: string; last4: string }; createdAt: string; refund: { state: string } | null }

const OPEN = ['CREATED', 'AUTHORIZING', 'AUTHORIZED'];
const REASONS: Record<string, string> = {
  card_declined: 'The bank has declined the card.', insufficient_funds: 'There is not enough money on the card.', expired_card: 'The card has expired.', timeout: 'It took too long and was cancelled.', 'rules:deposit_limit': 'It would exceed a deposit limit.', 'rules:self_exclusion': 'You have excluded yourself.', 'rules:player_status': 'Your account cannot deposit at the moment.',
};
const stateText = (d: DepositInfo): string => (d.state === 'CREDITED' ? 'Credited' : d.state === 'REFUNDED' ? 'Refunded' : OPEN.includes(d.state) ? 'In progress' : `Not credited. ${REASONS[d.reason ?? ''] ?? ''}`);
const grouped = (n: string): string => n.replace(/\D/g, '').slice(0, 19).replace(/(.{4})(?=.)/g, '$1 ');
const EMPTY = { number: '', expiry: '', cvv: '' };

export function Deposit() {
  const { api, currency, refresh } = useSession();
  const { data: cashier, error } = useLoaded<CashierInfo>(() => api.get('/v1/cashier'), [api]);
  const { data: past, reload } = useLoaded<{ deposits: DepositInfo[] }>(() => api.get('/v1/deposits'), [api]);
  const [amount, setAmount] = useState('50.00');
  const [card, setCard] = useState(EMPTY);
  const [result, setResult] = useState<DepositInfo>();
  const offer = cashier?.currencies.find((c) => c.code === currency.currency);

  const pay = useAction(async () => {
    setResult(undefined);
    const minor = parseAmount(amount, currency.exponent);
    const expiry = /^\s*(\d{1,2})\s*\/\s*(\d{2}|\d{4})\s*$/.exec(card.expiry);
    if (minor === null) throw new ApiError(400, 'VALIDATION', 'Enter an amount such as 50.00');
    if (!expiry) throw new ApiError(400, 'VALIDATION', 'Enter the expiry date as month / year, such as 12/30');
    // The card is exchanged for a token first. After that, neither this page nor the platform has it any more.
    const { token } = await api.once('POST', '/v1/cashier/card-tokens', { number: card.number, expMonth: Number(expiry[1]), expYear: Number(expiry[2]!.padStart(4, '20')), cvv: card.cvv });
    setCard(EMPTY);
    let d: DepositInfo = await api.post('/v1/deposits', { depositKey: newKey(), currency: currency.currency, amount: minor.toString(), cardToken: token });
    setResult(d);
    for (let i = 0; i < 120 && OPEN.includes(d.state); i++) { await new Promise((ok) => setTimeout(ok, 1_000)); d = await api.get(`/v1/deposits/${d.depositId}`); setResult(d); }
    await Promise.all([refresh(), reload()]);
  });
  const submit = (e: FormEvent) => { e.preventDefault(); void pay.go(); };

  return (
    <>
      <h1>Deposit</h1>
      {error && <Notice kind="error">{error}</Notice>}
      {cashier?.mode === 'none' && <Notice kind="warning">Deposits are not available.</Notice>}
      {cashier && cashier.mode !== 'none' && !offer && <Notice>Deposits in {currency.currency} are not offered.</Notice>}
      {offer && (
        <div className="columns">
          <form className="card" onSubmit={submit} aria-label="Deposit by card">
            {cashier!.mode === 'sandbox' && <Notice kind="warning"><strong>Test mode.</strong> Never enter a real card. Only the test cards on this page work.</Notice>}
            <Field label={`Amount in ${offer.code}`} name="amount" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} hint={`From ${amountText(offer.min, offer.exponent)} to ${amountText(offer.max, offer.exponent)}`} />
            <Field label="Card number" name="number" inputMode="numeric" autoComplete="off" required value={card.number} onChange={(e) => setCard((c) => ({ ...c, number: grouped(e.target.value) }))} />
            <div className="pair">
              <Field label="Expiry (MM/YY)" name="expiry" inputMode="numeric" autoComplete="off" placeholder="12/30" required value={card.expiry} onChange={(e) => setCard((c) => ({ ...c, expiry: e.target.value.slice(0, 9) }))} />
              <Field label="Security code" name="cvv" type="password" inputMode="numeric" autoComplete="off" maxLength={3} required value={card.cvv} onChange={(e) => setCard((c) => ({ ...c, cvv: e.target.value.replace(/\D/g, '') }))} />
            </div>
            {pay.error && <Notice kind="error">{pay.error}</Notice>}
            {result && <Notice kind={result.state === 'CREDITED' ? 'success' : OPEN.includes(result.state) ? 'info' : 'error'}>{result.state === 'CREDITED' ? `${moneyText(result.amount, currency.exponent, result.currency)} have been credited.` : OPEN.includes(result.state) ? 'The payment is being processed …' : stateText(result)}</Notice>}
            <Button kind="primary" type="submit" busy={pay.busy}>Deposit</Button>
          </form>
          {cashier!.testCards.length > 0 && (
            <section className="card" aria-labelledby="test-cards">
              <h2 id="test-cards">Test cards</h2>
              <ul className="test-cards">
                {cashier!.testCards.map((c) => (
                  <li key={c.number}><button type="button" onClick={() => setCard({ number: grouped(c.number), expiry: '12/30', cvv: '123' })}><code>{grouped(c.number)}</code><span>{c.label}</span></button></li>
                ))}
              </ul>
              <p className="hint">Choose one to fill in the form. Any future date and any three digits will do.</p>
            </section>
          )}
        </div>
      )}
      <h2>Your deposits</h2>
      {past && past.deposits.length === 0 && <p className="hint">None yet.</p>}
      {!!past?.deposits.length && (
        <div className="scroll"><table>
          <thead><tr><th scope="col">When</th><th scope="col">Card</th><th scope="col" className="number">Amount</th><th scope="col">State</th></tr></thead>
          <tbody>{past.deposits.map((d) => <tr key={d.depositId}><td>{when(d.createdAt)}</td><td>{d.card.brand} **** {d.card.last4}</td><td className="number">{moneyText(d.amount, currency.exponent, d.currency)}</td><td>{stateText(d)}</td></tr>)}</tbody>
        </table></div>
      )}
    </>
  );
}
