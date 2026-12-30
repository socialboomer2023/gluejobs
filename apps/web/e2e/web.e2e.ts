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
  const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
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
