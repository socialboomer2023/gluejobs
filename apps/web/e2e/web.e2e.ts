import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, createServer, preview, type PreviewServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServiceIdentity } from '@gp/http-kit';
import { serviceKey } from '../../../tools/dev-stack/src/index';
import { startPlatform, type Platform } from '../../../tools/dev-stack/test/platform';

let platform: Platform;
let web: ViteDevServer;
let browser: Browser;
let base: string;
const open: BrowserContext[] = [];
let built: PreviewServer;
let dist: string;
/** Whatever the browser complains about. */
const complaints: string[] = [];
const PASSWORD = 'a password for the browser';

beforeAll(async () => {
  // Two people for large amounts, as in production.
  platform = await startPlatform('web', { only: { backoffice: { ALLOW_SELF_APPROVAL: 'false' }, cashier: { SANDBOX_PROCESSING_MS: '1500' }, rgs: { ALLOW_TEST_GAMES: 'true' } }, seed: { windowMs: 9_000, pauseMs: 4_000 } });
  const { ports } = platform;
  Object.assign(process.env, { GP_WEB_PORT: String(ports.web), GP_GATEWAY_PORT: String(ports.gateway), GP_BACKOFFICE_PORT: String(ports.backoffice) });
  web = await createServer({ configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)), logLevel: 'error' });
  await web.listen();
  base = `http://localhost:${ports.web}`;
  browser = await chromium.launch();
});
afterAll(async () => { await browser?.close(); await web?.close(); built?.httpServer.close(); if (dist) rmSync(dist, { recursive: true, force: true }); await platform?.stop(); });
afterEach(async () => { for (const c of open.splice(0)) await c.close(); expect(complaints.splice(0)).toEqual([]); });

async function page(o: Parameters<Browser['newContext']>[0] = {}): Promise<Page> {
  const context = await browser.newContext(o);
  context.setDefaultTimeout(20_000);
  open.push(context);
  const p = await context.newPage();
  p.on('pageerror', (e) => complaints.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/the server responded with a status of (4\d\d|503)/.test(m.text())) complaints.push(m.text()); });
  return p;
}
let n = 0;
async function register(p: Page): Promise<{ username: string; playerId: string }> {
  const username = `browser.${++n}`;
  await p.goto(base);
  await p.getByRole('button', { name: 'Create an account' }).click();
  await p.getByLabel('User name').fill(username);
  await p.getByLabel('E-mail').fill(`${username}@example.com`);
  await p.getByLabel('Password').fill(PASSWORD);
  await p.getByLabel('I am old enough').check();
  await p.getByRole('button', { name: 'Create account' }).click();
  await p.getByRole('heading', { name: `Welcome, ${username}` }).waitFor();
  return { username, playerId: (await p.getByTestId('player-id').textContent())! };
}
const balance = (p: Page, text: string) => p.getByTestId('balance').getByText(text, { exact: true }).waitFor();
async function deposit(p: Page, card: RegExp, amount: string): Promise<void> {
  await p.getByRole('link', { name: 'Deposit', exact: true }).click();
  await p.getByRole('button', { name: card }).first().click();
  await p.getByLabel('Amount in DEMO').fill(amount);
  await p.getByRole('button', { name: 'Deposit', exact: true }).click();
}
async function operator(who: { username: string; password: string }): Promise<Page> {
  const p = await page();
  await p.goto(`${base}/admin`);
  await p.getByLabel('User name').fill(who.username);
  await p.getByLabel('Password').fill(who.password);
  await p.getByRole('button', { name: 'Log in' }).click();
  await p.getByRole('heading', { name: 'Players' }).waitFor();
  return p;
}
const shot = async (p: Page, name: string) => { const dir = process.env.E2E_SCREENSHOTS; if (dir) { mkdirSync(dir, { recursive: true }); await p.screenshot({ path: `${dir}/${name}.png`, fullPage: true }); } };

const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
/** Every card in the order in which it comes to the table, and what lies there meanwhile, as the page shows it. */
const watchCards = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { cards: { order: string[]; mostAtOnce: number; faces: string[] } };
  w.cards = { order: [], mostAtOnce: 0, faces: [] };
  const counts = new Map<string, number>();
  const look = () => {
    let fresh = 0;
    for (const list of document.querySelectorAll('.felt .cards')) {
      const label = list.getAttribute('aria-label')!;
      for (let i = counts.get(label) ?? 0; i < list.children.length; i++) { w.cards.order.push(label.replace('Cards of ', '')); fresh++; }
      counts.set(label, Math.max(counts.get(label) ?? 0, list.children.length));
      for (const c of list.children) { const n = c.getAttribute('aria-label')!; if (n !== 'a card face down' && !w.cards.faces.includes(n)) w.cards.faces.push(n); }
    }
    w.cards.mostAtOnce = Math.max(w.cards.mostAtOnce, fresh);
  };
  new MutationObserver(look).observe(document.querySelector('.felt')!, { subtree: true, childList: true, attributes: true });
});
const watched = (p: Page) => p.evaluate(() => (window as unknown as { cards: { order: string[]; mostAtOnce: number; faces: string[] } }).cards);
const pose = (p: Page, name: string) => p.locator(`[data-testid="dealer-figure"][data-pose="${name}"]`).waitFor();

describe('a player', () => {
  it('registers, logs in, deposits with a test card, bets on roulette and sees result and balance', async () => {
    const p = await page({ viewport: { width: 1200, height: 900 } });
    const { username } = await register(p);
    await p.getByRole('button', { name: 'Log out' }).click();
    await p.getByLabel('User name or e-mail').fill(username);
    await p.getByLabel('Password').fill(PASSWORD);
    await p.getByRole('button', { name: 'Log in' }).click();
    await balance(p, '0.00 DEMO');
    await deposit(p, /4242 4242 4242 4242/, '50');
    await p.getByText('50.00 DEMO have been credited.').waitFor();
    await balance(p, '50.00 DEMO');
    await p.reload(); // the session survives, although the token was only in memory
    await balance(p, '50.00 DEMO');

    await p.getByRole('link', { name: /Roulette demo/ }).click();
    await p.getByRole('link', { name: /European Roulette/ }).click();
    const state = p.getByTestId('round-state');
    await state.getByText(/Place your bets: [5-9] s/).waitFor();
    await p.locator('[data-spot="red"]').click();
    await p.locator('[data-spot="black"]').click();
    await p.locator('[data-spot="split:17-20"]').click();
    await p.getByRole('button', { name: 'Place bets: 3.00 DEMO' }).click();
    await p.getByText('3 bets placed. Good luck!').waitFor();
    await balance(p, '47.00 DEMO');
    await shot(p, 'desktop-betting');
    // Red and black together: one of them wins, unless it is zero. So the result can be worked out here.
    await state.getByText(/^\d+ (red|black|green)$/).waitFor();
    const [, number, color] = /^(\d+) (red|black|green)$/.exec((await state.textContent())!)!;
    const paid = (color === 'green' ? 0 : 2) + (number === '17' || number === '20' ? 18 : 0);
    await balance(p, `${47 + paid}.00 DEMO`);
    if (paid > 0) await p.getByTestId('won').getByText(`You get ${paid}.00 DEMO`).waitFor();
    await shot(p, 'desktop-result');
    await p.getByRole('link', { name: 'History' }).click();
    await p.getByRole('cell', { name: 'Split 17, 20' }).waitFor();
    // The heading, the deposit, three stakes and three settlements.
    await expect.poll(() => p.getByTestId('statement').getByRole('row').count()).toBe(1 + 1 + 3 + 3);
  });

  it('is told clearly when a card is declined or could be a real one, and gets no money', async () => {
    const p = await page();
    await register(p);
    await deposit(p, /4000 0000 0000 0002/, '20');
    await p.getByText('Not credited. The bank has declined the card.').first().waitFor();
    await p.getByLabel('Card number').fill('4111 1111 1111 1111');
    await p.getByLabel('Expiry').fill('12/30');
    await p.getByLabel('Security code').fill('123');
    await p.getByRole('button', { name: 'Deposit', exact: true }).click();
    await p.getByText(/Only the published test cards are accepted here/).waitFor();
    await deposit(p, /4000 0000 0000 0077/, '20');
    await p.getByText('The payment is being processed …').waitFor();
    await p.getByText('20.00 DEMO have been credited.').waitFor();
    await balance(p, '20.00 DEMO');
    expect(await p.content()).not.toContain('4111 1111');
  });

  it('sets a limit and takes a break, on a phone', async () => {
    const p = await page({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await register(p);
    await deposit(p, /5555 5555 5555 4444/, '30');
    await balance(p, '30.00 DEMO');
    await p.goto(`${base}/#/table/roulette-live`);
    await p.getByTestId('round-state').getByText(/Place your bets: [4-9] s/).waitFor();
    await p.locator('[data-spot="straight:17"]').tap();
    await p.locator('[data-spot="odd"]').tap();
    await p.getByRole('button', { name: /Place bets: 2.00/ }).tap();
    await p.getByText('2 bets placed').waitFor();
    // The whole menu is in sight, above all the way to limits and exclusion.
    for (const name of ['Lobby', 'Deposit', 'Safer gambling']) {
      const box = (await p.getByRole('navigation').getByRole('link', { name, exact: true }).boundingBox())!;
      expect(box.x >= 0 && box.x + box.width <= 390, `${name}: ${JSON.stringify(box)}`).toBe(true);
    }
    // Nothing lies on the table, wherever somebody has scrolled to: each place can be hit.
    const covered = await p.evaluate(async () => {
      const bad: string[] = [];
      for (const spot of document.querySelectorAll<HTMLElement>('[data-spot]')) {
        for (const block of ['start', 'center', 'end'] as const) {
          spot.scrollIntoView({ block });
          const r = spot.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          if (hit?.closest('.controls')) bad.push(`${spot.dataset.spot} at the ${block}`);
        }
      }
      return bad;
    });
    expect(covered).toEqual([]);
    // Nothing sticks out to the side.
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await shot(p, 'phone-table');
    await p.getByRole('link', { name: 'Safer gambling' }).click();
    await p.getByLabel('At most').fill('10');
    await p.getByRole('button', { name: 'Set limit' }).click();
    await p.getByText('Saved. It counts from now on.').waitFor();
    await p.getByText('Losses per day').waitFor();
    await p.getByLabel('7 days').check();
    await p.getByRole('button', { name: 'Exclude me' }).click();
    await p.getByRole('button', { name: 'Yes, exclude me' }).click();
    await p.getByText(/You have excluded yourself until/).waitFor();
    await shot(p, 'phone-safer');
  });
});

describe('blackjack', () => {
  it('a player splits, doubles, insures and loses a hand, alone with cards that are known, and the balance is that of the ledger', async () => {
    await platform.scriptedTable('bj-browser-split', '8S 6D 8H TD 3S TC TH 2C 9S 4C'); // 11 doubled to 20, and 18, against 26
    await platform.scriptedTable('bj-browser-ace', 'TS AD 9H KD'); // a blackjack of the dealer
    await platform.scriptedTable('bj-browser-bust', 'TS 7D 6H TD KS'); // 26
    const p = await page({ viewport: { width: 1200, height: 900 } });
    const { playerId } = await register(p);
    await deposit(p, /4242 4242 4242 4242/, '50');
    await balance(p, '50.00 DEMO');
    const start = async (table: string, chip: string) => {
      await p.goto(`${base}/#/table/${table}`);
      await p.getByTestId('round-state').getByText('Place your bet').waitFor();
      await p.getByRole('button', { name: `Add ${chip}` }).click();
      await p.getByRole('button', { name: `Deal: ${chip}` }).click();
    };
    await start('bj-browser-split', '5.00 DEMO');
    await p.getByRole('button', { name: 'Split: 5.00 DEMO' }).click();
    await p.getByRole('list', { name: 'Cards of you, hand 2' }).waitFor();
    await balance(p, '40.00 DEMO');
    const dealer = p.getByTestId('dealer');
    expect(await dealer.getByRole('img').evaluateAll((e) => e.map((x) => x.getAttribute('aria-label')))).toEqual(['6 of diamonds', 'a card face down']);
    await shot(p, 'blackjack-split');
    // The page is loaded again in the middle of the hand, and goes on where it was.
    const seed = await p.getByTestId('client-seed').textContent();
    expect(seed!.length).toBeGreaterThan(8);
    await p.reload();
    await p.getByRole('button', { name: 'Double: 5.00 DEMO' }).click();
    await p.getByRole('button', { name: 'Stand' }).click();
    await p.getByTestId('outcome').getByText('You get 30.00 DEMO').waitFor();
    expect(await dealer.getByRole('img').count()).toBe(3);
    await balance(p, '65.00 DEMO');
    await shot(p, 'blackjack-result');
    await p.getByText('How to check that this hand is fair').click();
    const [commitment, serverSeed] = [await p.getByTestId('commitment').textContent(), await p.getByTestId('server-seed').textContent()];
    expect(createHash('sha256').update(Buffer.from(serverSeed!, 'hex')).digest('hex')).toBe(commitment);
    expect(await p.getByTestId('client-seed').textContent(), 'the one that was played, not a new one').toBe(seed);

    await start('bj-browser-ace', '1.00 DEMO');
    await p.getByText('The dealer shows an ace. Insurance?').waitFor();
    await p.getByRole('button', { name: 'Insurance: 0.50 DEMO' }).click();
    await p.getByTestId('outcome').getByText('Your stake comes back: 1.50 DEMO').waitFor();
    await balance(p, '65.00 DEMO');
    await start('bj-browser-bust', '25.00 DEMO');
    await p.getByRole('button', { name: 'Hit' }).click();
    await p.getByTestId('outcome').getByText('No win this time').waitFor();
    await balance(p, '40.00 DEMO');
    await p.getByRole('button', { name: 'Next hand' }).click();
    await p.getByTestId('round-state').getByText('Place your bet').waitFor();

    const headers = createServiceIdentity('operator', serviceKey(platform.secrets, 'operator')).headersFor('ledger')();
    const account = encodeURIComponent(`player:${playerId}:cash`);
    expect(((await (await fetch(`http://127.0.0.1:${platform.ports.ledger}/v1/balances/DEMO/${account}`, { headers })).json()) as any).balance).toBe('4000');
    await p.getByRole('link', { name: 'History' }).click();
    await p.getByRole('cell', { name: 'Double, seat 1' }).waitFor();
    await p.getByRole('cell', { name: 'Dealer blackjack' }).first().waitFor();
    await shot(p, 'blackjack-history');
  });

  it('at the live table on a phone: takes a seat, decides or is decided for, and sees the next round', async () => {
    const p = await page({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await register(p);
    await deposit(p, /5555 5555 5555 4444/, '30');
    await balance(p, '30.00 DEMO');
    await p.goto(`${base}/#/`);
    await p.getByRole('link', { name: /Blackjack Five seats/ }).tap();
    const state = p.getByTestId('round-state');
    await state.getByText(/Place your bets: [5-9] s/).waitFor();
    await p.getByRole('button', { name: 'Add 5.00 DEMO' }).tap();
    await p.getByTestId('seat-2').getByRole('button', { name: 'Bet 5.00 DEMO here' }).tap();
    await p.getByTestId('seat-2').getByText('You').waitFor();
    await balance(p, '25.00 DEMO');
    expect(await sideways(p)).toBe(true);
    await shot(p, 'blackjack-phone-bet');
    await state.getByText(/Your turn|The hand is over/).waitFor();
    expect(await sideways(p)).toBe(true);
    await shot(p, 'blackjack-phone-turn');
    for (let i = 0; i < 4 && (await state.textContent()) !== 'The hand is over'; i++) {
      const button = p.getByRole('region', { name: 'Your decision' }).getByRole('button', { name: /^(Stand|No insurance)$/ });
      await Promise.race([button.tap().catch(() => undefined), state.getByText('The hand is over').waitFor()]);
    }
    await p.getByTestId('outcome').getByText(/You get|Your stake comes back|No win/).waitFor();
    expect(await sideways(p)).toBe(true);
    await shot(p, 'blackjack-phone-result');
    await state.getByText(/Place your bets/).waitFor();
    expect(await p.getByTestId('dealer').getByRole('img').count()).toBe(0);
  });

  it('the dealer shuffles, deals one card at a time and turns the hole card last; nothing waits for that', async () => {
    await platform.scriptedTable('bj-browser-dealer', 'TS 6D 9H TD 2S 5C'); // 19 against 21
    for (const width of [1280, 390]) {
      const p = await page({ viewport: { width, height: 900 } });
      await register(p);
      await deposit(p, /4242 4242 4242 4242/, '50');
      await balance(p, '50.00 DEMO');
      await p.goto(`${base}/#/table/bj-browser-dealer`);
      await pose(p, 'shuffling');
      await p.getByTestId('dealer-says').getByText('Place your bets').waitFor();
      await shot(p, `dealer-solo-shuffle-${width}`);
      await watchCards(p);
      await p.getByRole('button', { name: 'Add 5.00 DEMO' }).click();
      await p.getByRole('button', { name: 'Deal: 5.00 DEMO' }).click();
      await pose(p, 'dealing');
      await shot(p, `dealer-solo-deal-${width}`);
      await p.getByRole('button', { name: 'Stand' }).waitFor();
      expect(await p.getByRole('button', { name: 'Stand' }).isEnabled()).toBe(true);
      await p.getByText('You have 19, the dealer shows 6.').waitFor();
      await pose(p, 'waiting');
      expect(await watched(p)).toEqual({ order: ['you', 'the dealer', 'you', 'the dealer'], mostAtOnce: 1, faces: ['ten of spades', '6 of diamonds', '9 of hearts'] });
      expect(await p.content()).not.toMatch(/ten of diamonds|10<\/span><span aria-hidden="true">♦/);
      await p.getByTestId('dealer-says').getByText('Dealer shows 6').waitFor();
      await shot(p, `dealer-solo-wait-${width}`);
      await p.getByRole('button', { name: 'Stand' }).click();
      await p.getByTestId('outcome').getByText('No win this time').waitFor();
      expect(await watched(p)).toEqual({ order: ['you', 'the dealer', 'you', 'the dealer', 'the dealer'], mostAtOnce: 1, faces: ['ten of spades', '6 of diamonds', '9 of hearts', 'ten of diamonds', '5 of clubs'] });
      await p.getByTestId('dealer-says').getByText('Dealer has 21. Dealer wins').waitFor();
      expect(await sideways(p)).toBe(true);
      await shot(p, `dealer-solo-result-${width}`);
    }
  });

  it('without motion the cards are there at once, whether the system asks for it or the switch does', async () => {
    await platform.scriptedTable('bj-browser-still', 'TS 6D 9H TD 2S 5C');
    for (const by of ['system', 'switch']) {
      const p = await page({ viewport: { width: 1280, height: 900 }, reducedMotion: by === 'system' ? 'reduce' : 'no-preference' });
      await register(p);
      await deposit(p, /4242 4242 4242 4242/, '50');
      await balance(p, '50.00 DEMO');
      await p.goto(`${base}/#/table/bj-browser-still`);
      if (by === 'switch') {
        const skip = p.getByRole('button', { name: 'Skip animation' });
        await skip.focus();
        await p.keyboard.press('Enter');
        await p.reload(); // remembered
        await p.getByRole('button', { name: 'Skip animation', pressed: true }).waitFor();
      }
      await pose(p, 'idle');
      await watchCards(p);
      await p.getByRole('button', { name: 'Add 5.00 DEMO' }).click();
      await p.getByRole('button', { name: 'Deal: 5.00 DEMO' }).click();
      await p.getByRole('button', { name: 'Stand' }).waitFor();
      expect(await watched(p)).toMatchObject({ mostAtOnce: 4, faces: ['6 of diamonds', 'ten of spades', '9 of hearts'] });
      expect(await p.evaluate(() => document.querySelector('.felt')!.getAnimations({ subtree: true }).length)).toBe(0);
      await shot(p, `dealer-still-${by}`);
    }
  });

  it('at the live table three seats and the dealer get their cards in turn, at both widths', async () => {
    const both = await Promise.all([1280, 390].map(async (width) => {
      const p = await page({ viewport: { width, height: 900 } });
      await register(p);
      await deposit(p, /4242 4242 4242 4242/, '50');
      await balance(p, '50.00 DEMO');
      await p.goto(`${base}/#/table/blackjack-live`);
      return { p, width };
    }));
    const [{ p: first }] = both as [{ p: Page; width: number }];
    await first.getByTestId('round-state').getByText('The hand is over').or(first.getByTestId('round-state').getByText(/Place your bets: [7-9] s/)).first().waitFor();
    await Promise.all(both.map(async ({ p, width }) => {
      await p.getByTestId('round-state').getByText(/Place your bets: [6-9] s/).waitFor({ timeout: 40_000 });
      await shot(p, `dealer-live-bets-${width}`);
      await watchCards(p);
    }));
    await first.getByRole('button', { name: 'Add 5.00 DEMO' }).click();
    for (const n of [0, 2, 4]) { await first.getByTestId(`seat-${n}`).getByRole('button', { name: 'Bet 5.00 DEMO here' }).click(); await first.getByTestId(`seat-${n}`).getByText('You').waitFor(); }
    await Promise.all(both.map(async ({ p, width }) => {
      await pose(p, 'no-more-bets');
      await shot(p, `dealer-live-closed-${width}`);
      await pose(p, 'dealing');
      await p.locator('.seat .playing-card').nth(1).waitFor();
      await shot(p, `dealer-live-deal-${width}`);
      await p.getByTestId('dealer').locator('.playing-card').nth(1).waitFor(); // the last one of the deal
    }));
    const row = (names: string[]) => [...names, 'the dealer', ...names, 'the dealer'];
    expect((await watched(both[1]!.p)).order.slice(0, 8)).toEqual(row(['seat 1', 'seat 3', 'seat 5']));
    expect((await watched(first)).mostAtOnce).toBe(1);
    for (let i = 0; i < 12 && !/The dealer plays|The hand is over/.test((await first.getByTestId('round-state').textContent())!); i++) {
      await first.getByRole('region', { name: 'Your decision' }).getByRole('button', { name: /^(Stand|No insurance)$/ }).click({ timeout: 3_000 }).catch(() => undefined);
    }
    await Promise.all(both.map(async ({ p, width }) => {
      await p.getByTestId('round-state').getByText('The hand is over').waitFor();
      await p.getByTestId('dealer-says').getByText(/^Dealer (has|busts).*(win|wins|push|pushes)$/).waitFor();
      expect(await sideways(p)).toBe(true);
      expect(await p.getByRole('img', { name: 'a card face down' }).count()).toBe(0);
      await shot(p, `dealer-live-result-${width}`);
    }));
  });
});

describe('baccarat', () => {
  const spot = (p: Page, type: string) => p.locator(`[data-spot="${type}"]`);
  it('alone, with cards that are known: shuffle, burn, every card in turn, what each bet gets, and a seed that fits', async () => {
    // An ace: one card is burned. The player has 5 and draws a ten, the banker has 2 and draws a five: 5 to 7.
    await platform.scriptedBaccarat('bac-browser', 'AS 9C 2H KD 3H 2D TS 5C');
    for (const width of [1280, 390]) {
      const p = await page({ viewport: { width, height: 900 } });
      const { playerId } = await register(p);
      await deposit(p, /4242 4242 4242 4242/, '50');
      await balance(p, '50.00 DEMO');
      await p.goto(`${base}/#/table/bac-browser`);
      await pose(p, 'shuffling');
      await shot(p, `baccarat-solo-shuffle-${width}`);
      const commitment = await p.getByTestId('commitment').textContent();
      await watchCards(p);
      await p.locator('.chip.v5').click();
      await spot(p, 'banker').click();
      await spot(p, 'tie').click();
      await p.getByRole('button', { name: 'Undo' }).click();
      await p.locator('.chip.v1').click();
      await spot(p, 'player').click();
      expect(await spot(p, 'banker').getAttribute('aria-label')).toBe('Banker, pays 1 to 1, less 5 %, 5 to be placed');
      await p.getByRole('button', { name: 'Deal: 6.00 DEMO' }).click();
      await pose(p, 'dealing');
      await shot(p, `baccarat-solo-deal-${width}`);
      await p.getByTestId('dealer-says').getByText('Player has 5, banker 2').waitFor();
      expect(await p.getByTestId('balance').textContent(), 'the balance does not tell it before the cards do').toBe('44.00 DEMO');
      expect(await p.content(), 'the card that is burned is not in the page').not.toContain('9 of clubs');
      await p.getByTestId('outcome').getByText('You get 9.75 DEMO').waitFor();
      expect(await watched(p)).toEqual({ order: ['Burn card', 'the player', 'the banker', 'the player', 'the banker', 'the player', 'the banker'], mostAtOnce: 1, faces: ['ace of spades', '2 of hearts', 'king of diamonds', '3 of hearts', '2 of diamonds', 'ten of spades', '5 of clubs'] });
      await p.getByTestId('dealer-says').getByText('Banker wins, 7 to 5').waitFor();
      await balance(p, '53.75 DEMO');
      expect(await sideways(p)).toBe(true);
      await shot(p, `baccarat-solo-result-${width}`);
      await p.reload(); // still the same round
      await p.getByText('How to check that this round is fair').click();
      const serverSeed = (await p.getByTestId('server-seed').textContent())!;
      expect(createHash('sha256').update(Buffer.from(serverSeed, 'hex')).digest('hex')).toBe(commitment);
      expect((await p.getByTestId('client-seed').textContent())!.length).toBeGreaterThan(8);
      await p.getByRole('button', { name: 'Next round' }).click();
      await p.getByTestId('round-state').getByText('Place your bets').waitFor();
      const headers = createServiceIdentity('operator', serviceKey(platform.secrets, 'operator')).headersFor('ledger')();
      expect(((await (await fetch(`http://127.0.0.1:${platform.ports.ledger}/v1/balances/DEMO/${encodeURIComponent(`player:${playerId}:cash`)}`, { headers })).json()) as any).balance).toBe('5375');
      await p.getByRole('link', { name: 'History' }).click();
      await p.getByRole('cell', { name: 'Banker 7 to 5' }).first().waitFor();
    }
  });

  it('without motion everything is there at once', async () => {
    await platform.scriptedBaccarat('bac-still', 'AS 9C 2H KD 3H 2D TS 5C');
    const p = await page({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    await register(p);
    await deposit(p, /4242 4242 4242 4242/, '50');
    await balance(p, '50.00 DEMO');
    await p.goto(`${base}/#/table/bac-still`);
    await pose(p, 'idle');
    await spot(p, 'player').click();
    await p.getByRole('button', { name: 'Deal: 1.00 DEMO' }).click();
    await p.getByTestId('outcome').getByText('No win this time').waitFor();
    expect(await p.locator('.felt .playing-card').count()).toBe(7);
    expect(await p.evaluate(() => document.querySelector('.felt')!.getAnimations({ subtree: true }).length)).toBe(0);
    await shot(p, 'baccarat-still');
  });

  it('at the live table: a shoe that is bound before the bets, a result for everybody, a scoreboard that outlives a reload', async () => {
    const both = await Promise.all([1280, 390].map(async (width) => {
      const p = await page({ viewport: { width, height: 900 } });
      await register(p);
      await deposit(p, /5555 5555 5555 4444/, '30');
      await balance(p, '30.00 DEMO');
      await p.goto(`${base}/#/`);
      await p.getByRole('link', { name: /Baccarat Eight decks/ }).click();
      return { p, width };
    }));
    await Promise.all(both.map(async ({ p, width }) => {
      await p.getByTestId('round-state').getByText(/Place your bets: [5-9] s/).waitFor({ timeout: 40_000 });
      const bound = await p.getByTestId('shoe-commitment').textContent();
      expect(bound).toMatch(/^[0-9a-f]{64}$/);
      await p.locator('.chip.v5').click();
      await spot(p, width === 390 ? 'player' : 'banker').click();
      await spot(p, 'tie').click();
      await p.getByRole('button', { name: 'Place bets: 10.00 DEMO' }).click();
      await p.getByText('2 bets placed. Good luck!').waitFor();
      await balance(p, '20.00 DEMO');
      expect(await sideways(p)).toBe(true);
      await shot(p, `baccarat-live-bets-${width}`);
      await pose(p, 'no-more-bets');
      await pose(p, 'dealing');
      const before = (await p.getByTestId('score').textContent())!;
      await p.getByTestId('dealer-says').getByText(/(wins|Tie).* \d to \d/).waitFor();
      await p.getByTestId('outcome').getByText(/You get|Your stake comes back|No win/).waitFor();
      const total = (t: string) => ['Player', 'Banker', 'Tie'].reduce((a, w) => a + Number(new RegExp(`${w} (\\d+)`).exec(t)![1]), 0);
      await expect.poll(async () => total((await p.getByTestId('score').textContent())!)).toBe(total(before) + 1);
      expect(await p.getByTestId('shoe-commitment').textContent()).toBe(bound);
      expect(await sideways(p)).toBe(true);
      await shot(p, `baccarat-live-result-${width}`);
      const beads = await p.getByTestId('bead-plate').locator('.bead').count();
      await p.reload();
      await expect.poll(() => p.getByTestId('bead-plate').locator('.bead').count()).toBeGreaterThanOrEqual(beads);
      await p.getByTestId('round-state').getByText(/Place your bets/).waitFor();
      expect(await p.locator('.felt .playing-card').count()).toBe(0);
    }));
    const outcomes = await Promise.all(both.map(({ p }) => p.getByTestId('big-road').getAttribute('aria-label')));
    expect(outcomes[0]).toBe(outcomes[1]);
  });

  it('an open page shows other payouts with the first round that pays them, and not before', async () => {
    const config = (version: number, tiePays: number) => platform.operator('POST', '/v1/game-configs', {
      configKey: 'bac-change', version, gameId: 'baccarat', gameVersion: '1.0.0', createdBy: 'test',
      config: { currencies: { DEMO: { exposureCap: '100000000', limits: { default: { min: '100', max: '50000' } } } }, game: { cutCard: 402, tiePays } },
    });
    await config(1, 8);
    await platform.operator('POST', '/v1/tables', { tableId: 'bac-change', configKey: 'bac-change', mode: 'live', bettingWindowMs: 8_000, cadenceMs: 10_000, resultPauseMs: 1_000, drawDeadlineMs: 60_000, actor: 'test' });
    const p = await page({ viewport: { width: 390, height: 900 } });
    await register(p);
    await p.goto(`${base}/#/table/bac-change`);
    const tie = (pays: number) => spot(p, 'tie').and(p.getByRole('button', { name: new RegExp(`^Tie, pays ${pays} to 1`) }));
    await p.getByTestId('round-state').getByText(/Place your bets: [5-8] s/).waitFor({ timeout: 40_000 });
    await spot(p, 'tie').click();
    await config(2, 9);
    expect(await tie(8).count(), 'this round still pays 8 to 1').toBe(1);
    await tie(9).waitFor({ timeout: 40_000 });
    await p.getByText('The bets, payouts or limits of this table have changed.').waitFor();
    expect(await tie(9).getAttribute('aria-label'), 'the chip is taken back').toBe('Tie, pays 9 to 1');
    await p.getByText('Rules, limits and returns').click();
    expect(await p.getByTestId('returns').textContent()).toMatch(/Tie9 to 1.*95\.16 %/);
    expect(await sideways(p)).toBe(true);
    await shot(p, 'baccarat-changed');
    await platform.operator('PATCH', '/v1/tables/bac-change', { actor: 'test', status: 'closed' });
  });
});

describe('the money wheel', () => {
  const spot = (p: Page, kind: string) => p.locator(`[data-spot="${kind}"]`);
  /** When a text was in the page for the first time, in words or in names, counted in what the presenter had said by then. */
  const watchWords = (p: Page, secrets: string[]) => p.evaluate((words) => {
    const w = window as unknown as { wheel: { said: string[]; first: Record<string, string> } };
    w.wheel = { said: [], first: {} };
    const look = () => {
      const says = document.querySelector('[data-testid="dealer-says"]')?.textContent ?? '';
      if (w.wheel.said.at(-1) !== says) w.wheel.said.push(says);
      const felt = document.querySelector('.felt')!;
      const all = `${felt.textContent} ${[...felt.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join(' ')} ${[...felt.querySelectorAll('[data-stopped]')].map((e) => `stopped:${e.getAttribute('data-stopped')}`).join(' ')}`;
      for (const s of words) if (!(s in w.wheel.first) && all.includes(s)) w.wheel.first[s] = says;
    };
    new MutationObserver(look).observe(document.querySelector('.felt')!, { subtree: true, childList: true, attributes: true, characterData: true });
  }, secrets);
  const words = (p: Page) => p.evaluate(() => (window as unknown as { wheel: { said: string[]; first: Record<string, string> } }).wheel);
  /** What is written on the segment that lies at `degrees` from the top of a wheel, as the browser has drawn it. */
  const segmentAt = (p: Page, wheel: string, degrees: number) => p.evaluate(([selector, angle]) => {
    const svg = document.querySelector<SVGSVGElement>(selector)!;
    svg.scrollIntoView({ block: 'center' });
    const at = new DOMPoint(100 * Math.sin((angle * Math.PI) / 180), -100 * Math.cos((angle * Math.PI) / 180)).matrixTransform(svg.getScreenCTM()!);
    return document.elementsFromPoint(at.x, at.y).map((e) => e.closest('.segment, .grand-segment')).find(Boolean)?.textContent ?? null;
  }, [wheel, degrees] as const);
  const row = Array.from({ length: 16 }, (_, i) => i);
  const cells = Array.from({ length: 48 }, (_, i) => i);

  const scenes: [string, string, object, { bet: string; pays: string; first: [string, RegExp][] }][] = [
    ['coin', 'coin_flip', { coin_red: [9], coin_blue: [10], coin_side: [1], top_slot_segment: [4], top_slot_multiplier: [1] }, { bet: 'Coin Flip', pays: '301.00', first: [['50 ×', /^Red is worth 50$/], ['100 ×', /^Blue is worth 100$/], ['stopped:coin_flip', /The bonus begins$|^Coin Flip: each/]] }],
    ['hunt', 'target_hunt', { hunt_grid: [cells], hunt_target: [47] }, { bet: 'Target Hunt', pays: '251.00', first: [['Target 48, drawn', /^That one!$/], ['Target 48, 250, drawn', /^It hides 250$/]] }],
    ['puck', 'pachinko', { pachinko_slots: [row], pachinko_drop: [14, 15, 13] }, { bet: 'Pachinko', pays: '261.00', first: [['260!', /^260!$/]] }],
    ['grand', 'grand_wheel', { grand_flapper: [2], grand_spin: [9, 0] }, { bet: 'Grand Wheel', pays: '401.00', first: [['It points at 200', /^$/], ['400!', /^400!$/]] }],
  ];
  it.each(scenes)('%s: from the chip to the bonus to the balance, on a phone and on a desk, and nothing before its time', async (name, kind, script, { bet, pays, first }) => {
    for (const width of [1280, 390]) {
      const tableId = `wheel-${name}-${width}`;
      const p = await page({ viewport: { width, height: 950 } });
      const { playerId } = await register(p);
      await deposit(p, /4242 4242 4242 4242/, '50');
      await balance(p, '50.00 DEMO');
      await platform.scriptedWheel(tableId, kind as never, script, { windowMs: 9_000, pauseMs: 12_000, show: { spinMs: 6_000 } });
      await p.goto(`${base}/#/table/${tableId}`);
      await p.getByTestId('round-state').getByText(/Place your bets: [4-9] s/).waitFor();
      await platform.operator('PATCH', `/v1/tables/${tableId}`, { actor: 'test', status: 'closed' });
      await watchWords(p, first.map(([s]) => s));
      await spot(p, kind).click();
      await spot(p, 'number_1').click();
      await p.getByRole('button', { name: 'Place bets: 2.00 DEMO' }).click();
      await p.getByText('2 bets placed. Good luck!').waitFor();
      await balance(p, '48.00 DEMO');
      expect(await sideways(p)).toBe(true);
      await shot(p, `${tableId}-bets`);
      await pose(p, 'spinning');
      await shot(p, `${tableId}-spin`);
      await p.getByTestId('bonus-stage').waitFor();
      expect(await segmentAt(p, '.wheel-stage svg.wheel', 0), 'the wheel stands where the server said').toBe({ coin_flip: 'COIN', target_hunt: 'HUNT', pachinko: 'PUCK', grand_wheel: 'GRAND' }[kind]);
      if (kind === 'target_hunt') {
        await p.getByRole('button', { name: 'Target 3', exact: true }).click();
        await p.getByText('your choice changes nothing').waitFor();
      }
      await shot(p, `${tableId}-bonus`);
      expect(await p.getByTestId('balance').textContent(), 'the balance does not tell it').toBe('48.00 DEMO');
      if (kind === 'pachinko') { await p.getByTestId('dealer-says').getByText('The puck drops').waitFor(); await p.waitForTimeout(1_200); await shot(p, `${tableId}-falling`); }
      await p.getByTestId('outcome').getByText(`You get ${pays} DEMO`).waitFor({ timeout: 40_000 });
      const seen = await words(p);
      for (const [text, when] of first) if (text in seen.first) expect(seen.first[text], `${text} in ${JSON.stringify(seen)}`).toMatch(when);
      expect(seen.said.filter((s) => first.some(([, when]) => when.test(s))).length, JSON.stringify(seen)).toBeGreaterThan(0);
      if (kind === 'grand_wheel') expect(await segmentAt(p, '.grand-scene svg.wheel', 70)).toBe('400');
      await balance(p, `${(48 + Number(pays)).toFixed(2)} DEMO`);
      expect(await sideways(p)).toBe(true);
      await shot(p, `${tableId}-result`);
      const headers = createServiceIdentity('operator', serviceKey(platform.secrets, 'operator')).headersFor('ledger')();
      expect(((await (await fetch(`http://127.0.0.1:${platform.ports.ledger}/v1/balances/DEMO/${encodeURIComponent(`player:${playerId}:cash`)}`, { headers })).json()) as any).balance).toBe(String(Math.round((48 + Number(pays)) * 100)));
      await p.getByRole('link', { name: 'History' }).click();
      await p.getByRole('cell', { name: new RegExp(`^${bet} pays`) }).first().waitFor();
    }
  }, 240_000);

  it('without motion everything that was told is there at once, and nothing moves', async () => {
    await platform.scriptedWheel('wheel-still', 'pachinko', { pachinko_slots: [row], pachinko_drop: [14, 0] }, { windowMs: 5_000, pauseMs: 15_000, show: { spinMs: 1_500 } });
    const p = await page({ viewport: { width: 1280, height: 950 }, reducedMotion: 'reduce' });
    await register(p);
    await p.goto(`${base}/#/table/wheel-still`);
    await p.getByTestId('bonus-stage').waitFor({ timeout: 40_000 });
    await p.getByTestId('dealer-says').getByText('Pachinko pays 6 to 1').waitFor();
    expect(await p.evaluate(() => document.querySelector('.felt')!.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await segmentAt(p, '.wheel-stage svg.wheel', 0)).toBe('PUCK');
    await shot(p, 'wheel-still');
    await platform.operator('PATCH', '/v1/tables/wheel-still', { actor: 'test', status: 'closed' });
  }, 120_000);

  it('at the demo table two people see the same round, and the list of results outlives a reload', async () => {
    const both = await Promise.all([1280, 390].map(async (width) => {
      const p = await page({ viewport: { width, height: 950 } });
      await register(p);
      await p.goto(`${base}/#/`);
      await p.getByRole('link', { name: /One wheel with a presenter/ }).click();
      return p;
    }));
    await Promise.all(both.map((p) => p.getByTestId('round-state').getByText(/Place your bets: [4-9] s/).waitFor({ timeout: 90_000 })));
    await Promise.all(both.map((p) => p.getByTestId('dealer-says').getByText(/pays \d+ to 1/).waitFor({ timeout: 90_000 })));
    const said = await Promise.all(both.map((p) => p.getByTestId('dealer-says').textContent()));
    expect(said[0]).toBe(said[1]);
    const p = both[1]!;
    expect(await p.getByTestId('strip').locator('li').first().getAttribute('aria-label')).toBe(said[1]);
    const before = await p.getByTestId('strip').locator('li').count();
    await p.reload();
    await expect.poll(() => p.getByTestId('strip').locator('li').count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(before);
    await p.getByText('Rules, limits and returns').click();
    expect(await p.getByTestId('returns').textContent()).toMatch(/Grand Wheel10 to 20000 to 1.*94\.\d\d %/);
    await p.getByText(/One player gets at most 500,000\.00 DEMO/).waitFor();
    expect(await sideways(p)).toBe(true);
    await shot(p, 'wheel-live-390');
  }, 240_000);
});

describe('operators', () => {
  it('one finds a player by id and adds money; a large amount waits for a second person', async () => {
    const player = await page();
    const { playerId, username } = await register(player);
    await balance(player, '0.00 DEMO');
    await player.goto(`${base}/#/table/roulette-live`); // where balances are live

    const admin = await operator(platform.people.admin!);
    await admin.getByLabel('Player id, user name or e-mail address').fill(playerId);
    await admin.getByRole('button', { name: 'Search' }).click();
    await admin.getByRole('heading', { name: username }).waitFor();
    const add = async (amount: string) => { await admin.getByLabel('Amount', { exact: true }).fill(amount); await admin.getByLabel('Note', { exact: true }).fill('a gift for the browser test'); await admin.getByRole('button', { name: 'Add money' }).click(); };
    await add('25.50');
    await admin.getByText('Done. The balance has changed.').waitFor();
    await admin.getByTestId('cash-DEMO').getByText('25.50 DEMO').waitFor();
    await balance(player, '25.50 DEMO'); // without reloading the page

    await add('500');
    await admin.getByText('The request waits for approval, see below.').waitFor();
    const own = admin.getByTestId('request').filter({ hasText: 'Add 500.00 DEMO' });
    await own.getByText('Somebody else has to approve this.').waitFor();
    expect(await own.getByRole('button', { name: 'Approve' }).count()).toBe(0);
    await shot(admin, 'admin-player');

    const second = await operator(platform.people.approver!);
    await second.getByRole('link', { name: 'Requests' }).click();
    const request = second.getByTestId('request').filter({ hasText: 'Add 500.00 DEMO' });
    await request.getByLabel('Note on the decision').fill('checked');
    await request.getByRole('button', { name: 'Approve' }).click();
    await request.waitFor({ state: 'detached' });
    await balance(player, '525.50 DEMO');

    await admin.getByRole('link', { name: 'Audit trail' }).click();
    await admin.getByRole('button', { name: 'Check the chain' }).click();
    await admin.getByText(/^Unbroken: \d+ entries\.$/).waitFor();
    await shot(admin, 'admin-audit');
    await player.goto(`${base}/#/history`);
    await player.getByRole('cell', { name: 'Adjustment by the operator' }).first().waitFor();
  });
  it('a superadmin adds an operator, who sets up their own login with a code', async () => {
    const admin = await operator(platform.people.admin!);
    await admin.getByRole('link', { name: 'Operators' }).click();
    const form = admin.getByRole('form', { name: 'Add an operator' });
    await form.getByLabel('User name').fill('new.viewer');
    await form.getByLabel('Why').fill('for the browser test');
    await form.getByRole('button', { name: 'Add' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Login of new.viewer' });
    const code = (await dialog.locator('code').nth(1).textContent())!;
    await dialog.getByRole('button', { name: 'I have noted it' }).click();
    const p = await page();
    await p.goto(`${base}/admin/`);
    await p.getByRole('button', { name: 'First login? Set it up with your code' }).click();
    await p.getByLabel('User name').fill('new.viewer');
    await p.getByLabel('Code').fill(code);
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.getByLabel('New password').fill('a password of my own');
    await p.getByLabel('The same again').fill('a password of my own');
    await p.getByRole('button', { name: 'Set up my login' }).click();
    await p.getByText('Your login is ready.').waitFor();
    await p.getByLabel('Password').fill('a password of my own');
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.getByRole('heading', { name: 'Players' }).waitFor();
    expect(await p.getByRole('link', { name: 'Operators' }).count()).toBe(0);
  });
});

describe('the built site', () => {
  it('works under the policy of production: a player deposits and sees live balances, an operator logs in, and the browser refuses nothing', async () => {
    const configFile = fileURLToPath(new URL('../vite.config.ts', import.meta.url));
    dist = mkdtempSync(join(tmpdir(), 'gp-dist-'));
    await build({ configFile, logLevel: 'error', build: { outDir: dist, emptyOutDir: true } });
    await web.close(); // the services accept only the origin with this port
    built = await preview({ configFile, logLevel: 'error', build: { outDir: dist }, preview: { port: platform.ports.web, strictPort: true } });
    const p = await page();
    const response = await p.goto(base);
    expect(response!.headers()['content-security-policy']).toContain("style-src 'self';");
    await register(p);
    await p.goto(`${base}/#/table/roulette-live`);
    await p.getByTestId('round-state').getByText(/Place your bets/).waitFor();
    await p.locator('[data-spot="straight:0"]').waitFor();
    const box = (await p.locator('[data-spot="straight:36"]').boundingBox())!;
    expect(box.x).toBeGreaterThan((await p.locator('[data-spot="straight:0"]').boundingBox())!.x); // positions come from styles that scripts set
    await deposit(p, /4242 4242 4242 4242/, '10');
    await balance(p, '10.00 DEMO');
    await operator(platform.people.admin!);
    expect(complaints).toEqual([]);
    // The policy is in force: a script that somebody gets into the page does not run.
    await p.evaluate(() => { const s = document.createElement('script'); s.textContent = 'window.injected = true'; document.body.append(s); });
    expect(await p.evaluate(() => (window as unknown as { injected?: boolean }).injected)).toBeUndefined();
    expect(complaints.splice(0).filter((c) => !/Content Security Policy/.test(c))).toEqual([]);
  });
});
