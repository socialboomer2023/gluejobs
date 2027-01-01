import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { until } from './wait';

export interface SmokeOptions {
  /** Base addresses without a slash at the end. */
  gateway: string;
  backoffice: string;
  /** An origin that both accept. */
  origin: string;
  /** Asks and approves. */
  admin: { username: string; password: string };
  /** Another operator, for the rule of two. */
  approver?: { username: string; password: string } | undefined;
  /** An operator's view of the books: does the audit of the ledger agree? */
  ledgerAudit?: ((currency: string) => Promise<{ chainOk: boolean; currencyNetZero: boolean; balanceMismatches: unknown[] }>) | undefined;
  say?: (line: string) => void;
}

function check(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(`smoke test: ${what}`); }

/** One evening on the platform, through the same doors that people use: the API for players, its live connection, and the back office. */
export async function smoke(o: SmokeOptions): Promise<{ playerId: string; balance: bigint }> {
  const say = o.say ?? (() => undefined);
  const call = async (base: string, method: string, path: string, token?: string, body?: object, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { origin: o.origin, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any, cookie: r.headers.get('set-cookie') };
  };
  const ok = async (...a: Parameters<typeof call>) => { const r = await call(...a); check(r.status < 300, `${a[1]} ${a[2]}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const CURRENCY = 'DEMO';

  const username = `smoke.${randomBytes(6).toString('hex')}`;
  const password = randomBytes(15).toString('base64url');
  await ok(o.gateway, 'POST', '/v1/auth/register', undefined, { username, email: `${username}@example.com`, password, ageConfirmed: true });
  const login = await call(o.gateway, 'POST', '/v1/auth/login', undefined, { identifier: username, password });
  check(login.status === 200 && login.cookie?.includes('HttpOnly'), 'the login gives a token, and a cookie that scripts cannot read');
  const token: string = login.body.accessToken;
  const me = await ok(o.gateway, 'GET', '/v1/me', token);
  const playerId: string = me.playerId;
  say(`registered and logged in: ${username}, player ${playerId}`);
  const cash = async () => { const { balances } = await ok(o.gateway, 'GET', '/v1/balances', token); const b = balances.find((x: any) => x.currency === CURRENCY); return { cash: BigInt(b.cash), reserved: BigInt(b.reserved) }; };

  // ---- live connection ----
  const { ticket } = await ok(o.gateway, 'POST', '/v1/realtime/ticket', token, {});
  const events: any[] = [];
  const socket = new WebSocket(`${o.gateway.replace(/^http/, 'ws')}/v1/realtime?ticket=${ticket}`);
  socket.addEventListener('message', (m) => events.push(JSON.parse(String(m.data))));
  await new Promise<void>((go, no) => { socket.addEventListener('open', () => go()); socket.addEventListener('error', () => no(new Error('smoke test: the live connection does not open'))); });
  try {
    // ---- deposit ----
    const { testCards } = await ok(o.gateway, 'GET', '/v1/cashier', token);
    const deposit = async (number: string, amount: string) => {
      const { token: card } = await ok(o.gateway, 'POST', '/v1/cashier/card-tokens', token, { number, expMonth: 12, expYear: new Date().getUTCFullYear() + 2, cvv: '123' });
      let d = await ok(o.gateway, 'POST', '/v1/deposits', token, { depositKey: randomUUID(), currency: CURRENCY, amount, cardToken: card });
      await until(async () => { d = await ok(o.gateway, 'GET', `/v1/deposits/${d.depositId}`, token); return !['CREATED', 'AUTHORIZING', 'AUTHORIZED'].includes(d.state); }, 'the deposit to be decided');
      return d;
    };
    check(testCards.length > 0, 'the cashier offers test cards');
    const real = await call(o.gateway, 'POST', '/v1/cashier/card-tokens', token, { number: '4111111111111111', expMonth: 12, expYear: 2090, cvv: '123' });
    check(real.status === 400 && real.body.error.detail.reason === 'not_a_test_card', 'a card that could be real is refused');
    const good = await deposit('4242424242424242', '5000');
    check(good.state === 'CREDITED', `the deposit is credited, not ${good.state} (${good.reason})`);
    check((await deposit('4000000000000002', '5000')).state === 'DECLINED', 'the card for declines is declined');
    check((await cash()).cash === 5_000n, 'one deposit arrived, the other did not');
    say('deposited 50.00 with the test card; the declined card gave nothing; a real-looking card was refused');

    // ---- a round of roulette ----
    socket.send(JSON.stringify({ type: 'subscribe', channel: 'table:roulette-live' }));
    let round: any;
    await until(async () => { round = (await ok(o.gateway, 'GET', '/v1/tables/roulette-live/round', token)).round; return round?.state === 'OPEN' && round.bettingMsLeft > 2_000; }, 'a round that takes bets', 90_000);
    const bets = [{ type: 'red' }, { type: 'straight', numbers: [17] }];
    for (const selection of bets) await ok(o.gateway, 'POST', `/v1/rounds/${round.roundId}/bets`, token, { betKey: randomUUID(), currency: CURRENCY, amount: '100', selection });
    check((await cash()).cash === 4_800n, 'the stakes have left the balance');
    let mine: any[] = [];
    await until(async () => { mine = (await ok(o.gateway, 'GET', '/v1/history', token)).items; return mine.length === 2 && mine.every((b) => b.state === 'SETTLED'); }, 'the round to be settled', 120_000);
    const number: number = mine[0].results.number;
    const RED = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
    const won = (RED.includes(number) ? 200n : 0n) + (number === 17 ? 3_600n : 0n);
    check(mine.reduce((a, b) => a + BigInt(b.payout), 0n) === won, `the payout for ${number} is ${won}`);
    let balance = 4_800n + won;
    await until(async () => { const b = await cash(); return b.cash === balance && b.reserved === 0n; }, 'the balance after the round');
    await until(async () => ['round.locked', 'round.resolved', 'bet.settled', 'balance.changed'].every((e) => events.some((m) => m.event === e)), 'the live events of the round');
    check(events.every((m) => m.channel === undefined || m.channel === 'me' || m.channel === 'table:roulette-live'), 'only own channels');
    say(`bet on red and on 17; the ball fell on ${number}; the balance is ${balance}, and the live connection said so`);

    // ---- a hand of blackjack ----
    const before = await cash();
    const solo = await ok(o.gateway, 'POST', '/v1/instant-rounds', token, { roundKey: randomUUID(), tableId: 'blackjack-solo' });
    check(/^[0-9a-f]{64}$/.test(solo.commitment) && solo.play.hand === null, 'the commitment comes before the cards');
    await ok(o.gateway, 'POST', `/v1/rounds/${solo.roundId}/bets`, token, { betKey: randomUUID(), currency: CURRENCY, amount: '200', selection: { seat: 0 } });
    await ok(o.gateway, 'POST', `/v1/rounds/${solo.roundId}/play`, token, { clientSeed: randomBytes(16).toString('hex') });
    let hand = await ok(o.gateway, 'GET', `/v1/rounds/${solo.roundId}/hand`, token);
    for (let i = 0; hand.round.state === 'PLAYING'; i++) {
      check(i < 30 && hand.round.play.hand.dealer.cards.length === 1 && hand.round.draws.length === 0, 'the hand comes to an end, and the hole card stays hidden until then');
      const { seat, turn, active, hands } = hand.round.play.hand.seats[0];
      const free = (hand.seats[0].legal as { action: string; stake: string | null }[]).filter((a) => a.stake === null).map((a) => a.action);
      const action = free.includes('no_insurance') ? 'no_insurance' : free.includes('hit') && hands[active].total < 17 ? 'hit' : 'stand';
      hand = await ok(o.gateway, 'POST', `/v1/rounds/${solo.roundId}/actions`, token, { seat, turn, action, actionId: randomUUID() });
    }
    await until(async () => { hand = await ok(o.gateway, 'GET', `/v1/rounds/${solo.roundId}/hand`, token); return hand.round.state === 'SETTLED' && hand.round.serverSeed !== null; }, 'the hand to be paid and its seed to be told');
    check(createHash('sha256').update(Buffer.from(hand.round.serverSeed, 'hex')).digest('hex') === solo.commitment, 'the seed is the one that was committed to');
    const result: string = hand.round.results.seats[0].hands[0].result;
    const due = ({ win: 400n, blackjack: 500n, push: 200n } as Record<string, bigint>)[result] ?? 0n;
    check(BigInt(hand.seats[0].stakes[0].payout) === due, `${result} pays ${due}`);
    balance = before.cash - 200n + due;
    await until(async () => { const b = await cash(); return b.cash === balance && b.reserved === 0n; }, 'the balance after the hand');
    say(`played a hand of blackjack: ${result}, dealer ${hand.round.results.dealer.total}; the seed fits the commitment`);

    // ---- a round of baccarat ----
    const purse = (await cash()).cash;
    const punto = await ok(o.gateway, 'POST', '/v1/instant-rounds', token, { roundKey: randomUUID(), tableId: 'baccarat-solo' });
    check(/^[0-9a-f]{64}$/.test(punto.commitment) && punto.results === null && punto.draws.length === 0, 'the commitment comes before the cards');
    for (const [type, amount] of [['player', '100'], ['banker', '200'], ['tie', '100']]) await ok(o.gateway, 'POST', `/v1/rounds/${punto.roundId}/bets`, token, { betKey: randomUUID(), currency: CURRENCY, amount, selection: { type } });
    await ok(o.gateway, 'POST', `/v1/rounds/${punto.roundId}/play`, token, { clientSeed: randomBytes(16).toString('hex') });
    let dealt: any;
    await until(async () => { dealt = await ok(o.gateway, 'GET', `/v1/rounds/${punto.roundId}`, token); return dealt.state === 'SETTLED' && dealt.serverSeed !== null; }, 'the round of baccarat to be paid and its seed to be told');
    check(createHash('sha256').update(Buffer.from(dealt.serverSeed, 'hex')).digest('hex') === punto.commitment, 'the seed is the one that was committed to');
    const { player: punters, banker: bank, winner } = dealt.results;
    const points = (cards: string[]) => cards.reduce((a, c) => a + ('TJQK'.includes(c[0]!) ? 0 : c[0] === 'A' ? 1 : Number(c[0])), 0) % 10;
    check(points(punters.cards) === punters.total && points(bank.cards) === bank.total && winner === (punters.total > bank.total ? 'player' : punters.total < bank.total ? 'banker' : 'tie'), 'the cards give the totals, and those the winner');
    const gets = ({ player: 200n, banker: 390n, tie: 1_200n } as Record<string, bigint>)[winner]!; // 5 % of the banker's win stay with the house; a tie returns both stakes
    balance = purse - 400n + gets;
    await until(async () => { const b = await cash(); return b.cash === balance && b.reserved === 0n; }, `the balance after the round of baccarat: ${winner} pays ${gets}`);
    let shared: any;
    await until(async () => { shared = (await ok(o.gateway, 'GET', '/v1/tables/baccarat-live/round', token)).round; return shared !== null && shared.shoe.commitment !== null; }, 'a shoe at the live table of baccarat', 90_000);
    check(/^[0-9a-f]{64}$/.test(shared.shoe.commitment) && shared.draws.length === 0, 'the shoe of the live table is bound, and its order not told');
    check((await ok(o.gateway, 'GET', '/v1/tables/baccarat-live/results', token)).results.length > 0, 'the scoreboard of the live table');
    say(`played a round of baccarat: ${winner}, ${punters.total} to ${bank.total}; the seed fits the commitment, and the live table has bound its shoe`);

    // ---- a round at the money wheel ----
    const chest = (await cash()).cash;
    let wheel: any;
    await until(async () => { wheel = (await ok(o.gateway, 'GET', '/v1/tables/wheel-live/round', token)).round; return wheel?.state === 'OPEN' && wheel.bettingMsLeft > 2_000; }, 'a round of the wheel that takes bets', 120_000);
    check(wheel.draws.length === 0 && wheel.bonus === undefined && wheel.drawPlan.at(-1).spec.purpose === 'wheel', 'nothing is drawn while bets are taken, and the plan is public');
    const kinds = ['number_1', 'number_2', 'number_5', 'number_10', 'coin_flip', 'target_hunt', 'pachinko', 'grand_wheel'];
    for (const type of kinds) await ok(o.gateway, 'POST', `/v1/rounds/${wheel.roundId}/bets`, token, { betKey: randomUUID(), currency: CURRENCY, amount: '100', selection: { type } });
    await until(async () => { wheel = await ok(o.gateway, 'GET', `/v1/rounds/${wheel.roundId}`, token); return wheel.state === 'SETTLED'; }, 'the round of the wheel to be paid', 180_000);
    const { wheel: stop, bonus, multiplier, topSlot, topSlotHit } = wheel.results;
    const plain = (bonus?.multiplier ?? Number(stop.segment.slice(7))) * (topSlotHit ? topSlot.multiplier : 1);
    check(multiplier === Math.min(plain, 20_000) && wheel.draws.length > (bonus ? 4 : 2), 'the multiplier is that of the segment, the top slot and the bonus');
    balance = chest - 800n + 100n * BigInt(multiplier + 1);
    await until(async () => { const b = await cash(); return b.cash === balance && b.reserved === 0n; }, `the balance after the wheel: ${stop.segment} pays ${multiplier} to 1`);
    say(`bet on everything at the money wheel: it stopped at ${stop.segment}, which paid ${multiplier} to 1`);

    // ---- back office ----
    const enter = async (who: { username: string; password: string }) => (await ok(o.backoffice, 'POST', '/v1/auth/login', undefined, who)).token as string;
    const admin = await enter(o.admin);
    check((await ok(o.backoffice, 'GET', `/v1/players?q=${playerId}`, admin)).players[0]?.username === username, 'the operator finds the player by id');
    check((await ok(o.backoffice, 'GET', `/v1/players?q=${username}`, admin)).players[0]?.playerId === playerId, 'and by user name');
    const adjust = (amount: string, direction = 'credit') => ok(o.backoffice, 'POST', `/v1/players/${playerId}/adjustments`, admin, { currency: CURRENCY, amount, direction, reasonCode: 'test', note: 'smoke test of the platform', idempotencyKey: randomUUID() });
    const second = o.approver ? await enter(o.approver) : admin;
    const approve = async (id: string) => { const { request } = await ok(o.backoffice, 'POST', `/v1/requests/${id}/approve`, second, { note: 'smoke test' }); check(request.state === 'EXECUTED' && request.selfApproved === !o.approver, 'the approval executes it'); };
    const small = await adjust('1234');
    // What an operator may do alone counts for the whole day. After some runs, or some trying out, it is used up.
    const alone = small.state === 'EXECUTED' && small.autoApproved;
    if (!alone) { check(small.state === 'PENDING', `a small credit is executed at once or waits, but is ${small.state}`); await approve(small.requestId); }
    balance += 1_234n;
    check((await cash()).cash === balance, 'the credit has arrived');
    const large = await adjust('20000');
    check(large.state === 'PENDING', 'a large credit waits for approval');
    check((await cash()).cash === balance, 'and moves nothing before');
    await approve(large.requestId);
    balance += 20_000n;
    check((await cash()).cash === balance, 'the large credit has arrived');
    check((await call(o.gateway, 'GET', '/v1/me', admin)).status === 401, 'a token of the back office is worth nothing to players\' API');
    check((await call(o.backoffice, 'GET', '/v1/me', token)).status === 401, 'nor the other way round');
    check((await ok(o.backoffice, 'GET', '/v1/audit/verify', admin)).ok, 'the audit trail is unbroken');
    say(`an operator added 12.34 ${alone ? 'alone' : '(what one may do alone is used up for today)'} and 200.00 with ${o.approver ? 'a second person' : 'self-approval, which only development allows'}`);

    // ---- the books ----
    const { entries } = await ok(o.gateway, 'GET', '/v1/statement?currency=DEMO&limit=100', token);
    check(entries.reduce((a: bigint, e: any) => a + BigInt(e.cash), 0n) === balance, 'the statement adds up to the balance');
    check(entries.filter((e: any) => e.kind === 'adjustment').length === 2, 'the statement shows the adjustments as such');
    if (o.ledgerAudit) {
      const a = await o.ledgerAudit(CURRENCY);
      check(a.chainOk && a.currencyNetZero && a.balanceMismatches.length === 0, 'the audit of the ledger agrees');
    }
    await ok(o.gateway, 'POST', '/v1/auth/logout', token, {});
    check((await call(o.gateway, 'GET', '/v1/me', token)).status === 401, 'after the logout the token is worth nothing');
    say('the statement and the ledger agree');
    return { playerId, balance };
  } finally { socket.close(); }
}
