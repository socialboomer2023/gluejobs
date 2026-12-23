/* Browser check of the "before production" screens. Starts its own server on a temporary data folder with the strict
   production settings and the MOCK vendors (no real money, no real people).  Needs Node with Playwright.
     PYTHON=path/to/python node tools/browser_preproduction.js [port] [folder for screenshots] */
const { chromium } = require('playwright'); const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..'), PY = process.env.PYTHON || 'python', PORT = process.argv[2] || '8131', SHOTS = process.argv[3], URL_ = `http://127.0.0.1:${PORT}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-')), res = [], errs = []; let srv;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ck = (n, ok, info = '') => { res.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : '   <-- ' + (typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 400).replace(/\s+/g, ' '))); };
async function serve(extra = {}) {
  srv = spawn(PY, ['-m', 'uvicorn', 'casino.api:app', '--port', PORT, '--log-level', 'error', '--no-proxy-headers'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, CASINO_ENV: 'prod', CASINO_DATA_DIR: data,
    CASINO_ALLOW_MOCK_PSP: '1', CASINO_ALLOW_MOCK_KYC: '1', CASINO_ALLOW_NO_GEO: '1', CASINO_REQUIRE_STAFF_MFA: '0', ...extra } });
  for (let i = 0; i < 100; i++) { try { await fetch(URL_ + '/api/config'); return; } catch (e) { await sleep(200); } }
  throw new Error('server did not start');
}
// staff cannot take the last coins without a second person, so the test does it in the database while the server is off
const emptySC = async () => { await stop(); execFileSync(PY, ['-c', `import sys; from pathlib import Path; from casino.platform import Config, Platform
P=Platform(Path(sys.argv[1]), config=Config(two_person=False))
for r in P.conn.execute("SELECT player_id FROM privacy_requests").fetchall():
    b=P.coins.balances(r[0])
    for q in P.conn.execute("SELECT redemption_id FROM sweeps_redemptions WHERE player_id=? AND status IN ('held','pending_review')",(r[0],)).fetchall(): P.sweeps.review_redemption('t', q[0], False)
    n=P.coins.balances(r[0])['sc_redeemable']
    if n: P.coins.take(r[0],'SC',n,key='t:'+r[0],txn_type='staff_debit')
P.conn.close()`, data], { cwd: ROOT, env: { ...process.env, CASINO_ENV: 'dev' } }); await serve({ CASINO_TERMS_VERSION: 'draft-2' }); };
const stop = () => new Promise(r => { srv.once('exit', r); srv.kill(); });
(async () => {
  execFileSync(PY, ['-c', "import sys; from pathlib import Path; from casino.platform import Config, Platform; P=Platform(Path(sys.argv[1]), config=Config()); [P.staff.create_user(u,'a-long-staff-password','admin') for u in ('boss','boss2')]; P.staff.create_user('looker','a-long-staff-password','viewer'); P.conn.close()", data], { cwd: ROOT, env: { ...process.env, CASINO_ENV: 'dev' } });
  await serve();
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true }); ctx.setDefaultTimeout(8000);
  const pg = await ctx.newPage(); pg.on('pageerror', e => errs.push(String(e)));
  const T = (p, s) => p.innerText(s), shot = (p, n) => SHOTS && p.screenshot({ path: path.join(SHOTS, n + '.png') });
  const post = (p, u, body, tok) => p.evaluate(([u, body, tok]) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(body) }).then(async r => [r.status, await r.json()]), [u, body, tok]);
  await pg.goto(URL_); await sleep(1200); await pg.evaluate(() => openAuth('signup')); ck('no date of birth is filled in for the player', await pg.inputValue('#suDob') === '');
  for (const [k, v] of [['suUser', 'dana'], ['suPass', 'correct-horse-1'], ['suName', 'Dana Test'], ['suDob', '1990-01-01'], ['suEmail', 'test@example.com']]) await pg.fill('#' + k, v);
  await pg.selectOption('#suState', 'TX'); await shot(pg, 'signup'); await pg.click('#signupBtn'); await sleep(400);
  let t = await T(pg, '#authMsg'); ck('sign-up needs the rules box', /accept|confirm/i.test(t), t);
  await pg.check('#suAgree'); await pg.click('#signupBtn'); await sleep(1800);
  const me = await pg.evaluate(() => ME); ck('sign-up from the real form: email saved, rules accepted', me && me.email === 'test@example.com' && !me.terms_due, me);
  // store
  const buy = async id => { await pg.click(`[data-pk=${id}]`); await pg.check('#ckOk'); await pg.click('#ckPay'); await pg.waitForSelector('#ckDone'); return T(pg, '.ck-ov'); };
  await pg.evaluate(() => go('store')); await pg.waitForSelector('[data-pk=p4999]');
  t = await buy('p4999'); ck('purchase approved', /approved/i.test(t), t); await pg.click('#ckDone');
  await pg.route('**/api/store/purchase', r => r.fulfill({ status: 202, json: { status: 'pending', purchase_id: 'x' } }));
  t = await buy('p199'); ck("an unanswered payment says 'do not pay again', not 'approved'", /do not pay again/i.test(t) && !/approved/i.test(t), t); await shot(pg, 'pending'); await pg.click('#ckDone'); await pg.unroute('**/api/store/purchase');
  await pg.evaluate(async () => { COIN = 'SC'; for (let i = 0; i < 300; i++) { const m = await api('/api/me'); if (m.sweeps.playthrough.met) return; await api_('/api/play', { method: 'POST', body: { game_id: 'coin-flip', stake: 100, coin: 'SC', params: { pick: 'heads' } } }); } });
  // payout account and prize request
  await pg.evaluate(() => go('prizes')); await pg.waitForSelector('#poBtn'); await sleep(600);
  const acc = async (tok, pw) => { await pg.selectOption('#poTok', tok); await pg.fill('#poPass', pw); await pg.click('#poBtn'); await sleep(1300); return T(pg, '#payoutMsg'); };
  t = await acc('tok_bank_other', 'correct-horse-1'); ck("somebody else's account is refused", /own name/.test(t), t);
  t = await acc('tok_bank_test6789', 'wrong-password'); ck('a wrong password is refused and the player stays signed in', /password/i.test(t) && await pg.evaluate(() => !!ME), t);
  t = await acc('tok_bank_test6789', 'correct-horse-1'); ck('own account saved and shown', /6789/.test(await T(pg, '#payoutBox')), t);
  // a lost answer: the server did the work, the page never heard of it
  const lose = async (url, n = 1) => { let c = 0; await pg.route(url, async rt => { if (c++ < n) { await rt.fetch(); await rt.abort(); } else await rt.continue(); }); return () => pg.unroute(url).then(() => c); };
  const flip = () => pg.evaluate(() => api('/api/play', { method: 'POST', body: { game_id: 'coin-flip', stake: 100, coin: 'GC', params: { pick: 'heads' } } }));
  const n0 = (await flip()).nonce; let end = await lose('**/api/play');
  let x = await flip(), calls = await end();
  ck('a lost answer is asked for again and plays one round only', x.replayed && calls === 2 && x.nonce === n0 + 1 && (await flip()).nonce === n0 + 2, { calls, n0, nonce: x.nonce, replayed: x.replayed });
  x = await pg.evaluate(() => api('/api/play', { method: 'POST', body: { game_id: 'hilo', stake: 100, coin: 'GC', params: {} } }).catch(e => ({ err: e.message })));
  if (x.err) x = await pg.evaluate(() => api('/api/play', { method: 'POST', body: { game_id: 'gem-mines', stake: 100, coin: 'GC', params: { mines: 1 } } }));
  end = await lose('**/api/act'); const mv = await pg.evaluate(x => api('/api/act', { method: 'POST', body: { round_id: x.round_id, action: 'reveal', params: { cell: 0 }, seq: x.seq } }), x); await end();
  ck('a lost move is not made twice', mv.replayed && (mv.status === 'settled' || mv.seq === 1), mv);
  if (mv.status === 'open') await pg.evaluate(x => api('/api/act', { method: 'POST', body: { round_id: x.round_id, action: 'cashout', params: {}, seq: 1 } }), x);
  // a result shown after the player has switched coins
  x = await pg.evaluate(() => { COIN = 'GC'; const sc = shownBalance; COIN = 'SC'; const before = shownBalance; roundBalance({ coin: 'GC', balance: 12345, payout: 0 }, false, false); return { same: shownBalance === before, gc: $('bGC').textContent }; });
  ck('a Gold Coin result never replaces the Sweeps Coin balance', x.same && x.gc === '123.45', x); await pg.evaluate(() => refreshMe(false));
  await pg.fill('#rdAmount', '5.00'); await pg.click('#rdBtn'); if (await pg.isVisible('#rdYes')) { await pg.click('#rdYes'); await sleep(900); } t = await T(pg, '#rdMsg');
  ck('a prize under the minimum is refused, and the page says the minimum', /10\.00/.test(t) && /10\.00/.test(await T(pg, '#rdMin')), t);
  let sent = 0; const count = q => { if (q.url().endsWith('/api/redeem') && q.method() === 'POST') sent++; }; pg.on('request', count);
  await pg.fill('#rdAmount', '10.00'); await pg.click('#rdBtn'); await pg.dblclick('#rdYes').catch(() => {}); await sleep(1300); ck('a double click asks for one prize', sent === 1, String(sent));
  t = await T(pg, '#rdList'); ck('request listed with destination and earliest day', /to:/.test(t) && /not before/.test(t), t + await T(pg, '#rdMsg')); await shot(pg, 'prizes');
  // safer gambling, own data
  await pg.evaluate(() => go('rg')); await pg.fill('#lossAmount', '20'); await pg.click('#lossBtn'); await sleep(700); t = await T(pg, '#lossNow'); ck('loss limit set and shown', /20\.00/.test(t), t);
  await pg.fill('#lossAmount', ''); await pg.click('#lossBtn'); await sleep(700); t = await T(pg, '#lossNow'); ck('removing it waits', /changes to no limit/.test(t), t);
  const [d] = await Promise.all([pg.waitForEvent('download'), pg.click('#myDataBtn')]); ck('own data can be downloaded', fs.readFileSync(await d.path(), 'utf8').includes('Dana Test')); await shot(pg, 'rg');
  await pg.evaluate(() => { PLAYED.since = Date.now() - 61 * 60000; PLAYED.last = Date.now(); PLAYED.net = { GC: -500 }; PLAYED.asked = null; busy = false; ROUND_OPEN = false; realityCheck(); });
  t = await T(pg, '#dlg'); ck('reality check after an hour', /61 minutes/.test(t) && /5\.00 GC/.test(t), t); await shot(pg, 'reality'); await pg.click('#dlg .btn.ghost');
  await pg.evaluate(() => go('rules')); t = await T(pg, '#rulesBox'); ck('rules show the cap, round expiry and waiting period', /largest win per round/.test(t) && /24 hours/.test(t) && /14 days/.test(t), t.slice(-900)); await shot(pg, 'rules');
  const tok = await pg.evaluate(() => localStorage.getItem('casino_token'));
  let r = await post(pg, '/api/signup', { username: 'dana2', password: 'correct-horse-1', name: 'DANA  TEST', dob: '1990-01-01', state: 'TX', jurisdiction: 'US-SWEEPS', accepted_terms: await pg.evaluate(() => CFG.terms_version) });
  ck('a second account of the same person is refused', r[1].error === 'account_not_available', r);
  // back office
  const bo = await ctx.newPage(); let answers = []; bo.on('pageerror', e => errs.push('bo ' + e)); bo.on('dialog', d => d.accept(d.type() === 'prompt' ? answers.shift() : undefined));
  const signin = async () => { await bo.goto(URL_ + '/backoffice'); await sleep(800); if (await bo.isVisible('#lgo')) { await bo.fill('#lu', 'boss'); await bo.fill('#lp', 'a-long-staff-password'); await bo.click('#lgo'); await sleep(1200); } };
  await signin();
  for (const tab of await bo.evaluate(() => TABS.map(t => t[0]))) { await bo.evaluate(t => show(t), tab); await sleep(700); t = await T(bo, 'body'); ck(`back office tab '${tab}' opens`, !/undefined|NaN|\[object/.test(t), (t.match(/.{80}(undefined|NaN|\[object).{40}/s) || [''])[0]); await shot(bo, 'bo-' + tab); }
  await bo.evaluate(() => show('prizes')); await sleep(700); t = await T(bo, 'body'); ck('prize queue shows destination, purchases and waiting period', /waiting period until/.test(t) && /bought in total \$49\.99/.test(t), t);
  await bo.click('button.ok >> nth=0'); await sleep(700); t = await T(bo, '#rmsg2'); ck('approval inside the waiting period is refused', /hold|wait/i.test(t), t);
  await bo.evaluate(id => openPlayer(id), me.player_id); await bo.waitForSelector('#casenote'); await bo.fill('#casenote', 'test note'); await bo.click("button:has-text('Open case')"); await sleep(900); t = await T(bo, 'body'); ck('case opened from the player card', /Case opened/.test(t) && t.includes('[mark reported]'), t.slice(-500));
  answers = ['looking into it', 'filed'];
  await bo.click('text=[escalate] >> nth=0'); await sleep(900); await bo.click('text=[mark reported] >> nth=0'); await sleep(900); t = await T(bo, 'body'); ck('a reported case holds payouts until released', t.includes('[release: allow payouts again]'), t.slice(-500)); await shot(bo, 'bo-player');
  answers = ['10.00', 'test refund']; await bo.click('text=[refund] >> nth=0'); await sleep(1800); t = await T(bo, '#pmsg'); ck('refund button works', /Refunded|second person/.test(t), t);
  await bo.fill('#cra', '1.00'); await bo.fill('#crr', 'test debit'); await bo.click("button:has-text('Take back')"); await sleep(900); t = await T(bo, '#pmsg'); ck('take back works', /Taken back|second person/.test(t), t); await shot(bo, 'bo-refund');
  // smaller screens of the short-term list
  let credits = 0; bo.on('request', q => { if (q.url().endsWith('/api/backoffice/credit')) credits++; });
  await bo.fill('#cra', '1.00'); await bo.fill('#crr', 'double click test'); await bo.dblclick('[data-lock=credit]'); await sleep(1200); ck('a double click on Credit is one credit', credits === 1, String(credits));
  await bo.click("button:text-is('Suspend player')"); await sleep(700); t = await T(bo, '#pmsg'); ck('suspending needs a reason', /reason/i.test(t), t);
  await bo.fill('#susr', 'browser test'); await bo.click("button:text-is('Suspend player')"); await sleep(900); t = await T(bo, 'body'); ck('suspended with a reason', /Player suspended/.test(t) && /browser test/.test(t), t.slice(-400));
  await bo.fill('#susr', 'test over'); await bo.click("button:text-is('Reinstate')"); await sleep(900); t = await T(bo, '#pmsg'); ck('reinstated with a reason', /reinstated/i.test(t), t);
  await bo.evaluate(() => show('approvals')); await sleep(900); t = await T(bo, 'body'); ck('open compliance cases are listed with the player', /Open compliance cases/i.test(t) && /dana/.test(t), t); await shot(bo, 'bo-approvals');
  await bo.evaluate(() => show('money')); await sleep(900); t = await T(bo, 'body'); ck('play is shown per coin with expected returns', /Play and balances per coin/i.test(t) && /\bGC\b/.test(t) && /\bSC\b/.test(t), t); await shot(bo, 'bo-money');
  await bo.evaluate(() => show('rtp')); await sleep(900); t = await T(bo, 'body'); ck('return tab shows now and designed', /designed 9\d\.\d\d%/.test(t), t.slice(0, 400)); await shot(bo, 'bo-rtp');
  await bo.evaluate(() => { const i = document.querySelector('#main input[id^="rtp-"]:not([id="rtp-@slots"])'); i.value = '99'; i.parentElement.querySelector('button').click(); }); await sleep(500); t = await T(bo, '#rmsg'); ck('a return above the limit is refused', /between 75/.test(t), t);
  const lctx = await b.newContext({ viewport: { width: 1400, height: 900 } }), lo = await lctx.newPage(); lo.on('pageerror', e => errs.push('viewer ' + e));
  await lo.goto(URL_ + '/backoffice'); await sleep(800); await lo.fill('#lu', 'looker'); await lo.fill('#lp', 'a-long-staff-password'); await lo.click('#lgo'); await sleep(1200);
  for (const tab of await lo.evaluate(() => TABS.map(t => t[0]))) { if (!await lo.evaluate(t => !!document.querySelector(`#tabs [data-t=${t}]`), tab)) continue; await lo.evaluate(t => show(t), tab); await sleep(500); t = await T(lo, 'body'); ck(`viewer: tab '${tab}' opens without personal data`, !/undefined|NaN|\[object|Dana Test|test@example/.test(t), (t.match(/.{80}(undefined|NaN|\[object|Dana Test|test@example).{80}/s) || [''])[0]); }
  await lo.evaluate(() => show('players')); await sleep(500); await lo.evaluate(id => openPlayer(id), me.player_id); await sleep(900); t = await T(lo, 'body'); ck('viewer: player card without name, e-mail and transactions', /figures only/.test(t) && !/Dana Test|test@example|1990-01-01|undefined|browser test/.test(t), t); await shot(lo, 'bo-viewer'); await lctx.close();
  // round 4: the break message really stops play; no screen shows more than is paid; typed text is not run
  const rounds = () => pg.evaluate(async () => (await api('/api/history')).length ? (await api('/api/play-session')).net && (await api_('/api/history'))[0].round_id : null);
  const due = () => pg.evaluate(() => { PLAYED.since = Date.now() - 2 * 3600e3; PLAYED.last = Date.now(); PLAYED.asked = null; });
  await pg.evaluate(() => { COIN = 'GC'; openGame('coin-flip'); }); await sleep(1500); await pg.fill('#stake', '1.00'); await due(); await pg.evaluate(() => realityCheck()); await sleep(200);
  ck('the break message opens', await pg.isVisible('#dlg'), ''); let was = await rounds();
  await pg.evaluate(() => document.activeElement && document.activeElement.blur()); for (let i = 0; i < 3; i++) { await pg.keyboard.press('Space'); await sleep(400); } await pg.evaluate(() => playOnce());
  ck('no key and no button plays behind it', await rounds() === was); await shot(pg, 'break'); await pg.click('#dlg .btn.ghost');
  await pg.evaluate(() => openGame('cherry-spark-5')); await sleep(1500); await pg.fill('#stake', '1.00');
  if (await pg.isVisible('.autoBtn')) { await pg.click('.autoBtn'); await due(); await pg.waitForSelector('#dlg', { timeout: 30000 }).catch(() => {}); const open = await pg.isVisible('#dlg'); await sleep(500); was = await rounds(); await sleep(4000); ck('autoplay stops at the break message', open && await rounds() === was); if (open) await pg.click('#dlg .btn.ghost'); } else ck('autoplay button found', false);
  await pg.evaluate(() => openGame('reef-blaster')); await sleep(2000); const gun = () => pg.evaluate(() => [GAMEDEF[GAME].last || 0, GAMEDEF[GAME].auto]);
  await pg.click('#shAuto'); await sleep(2500); const g0 = await gun(); await due(); await pg.evaluate(() => realityCheck()); await sleep(300); const ga = await gun(); await sleep(3000); const gb = await gun();
  ck('automatic fire stops at the break message', g0[0] > 0 && g0[1] && await pg.isVisible('#dlg') && gb[0] === ga[0] && !gb[1], { g0, ga, gb }); await pg.click('#dlg .btn.ghost').catch(() => {});
  const cap = await pg.evaluate(() => maxWin()), big = async (id, sel) => { await pg.evaluate(id => openGame(id), id); await sleep(1300); await pg.evaluate(() => { $('stake').value = '500.00'; $('stake').dispatchEvent(new Event('input')); if (GAMEDEF[GAME].update) GAMEDEF[GAME].update(); if (GAME === 'olympus-gold') GAMEDEF[GAME].ticker(); if (GAMEDEF[GAME].paytable) return GAMEDEF[GAME].paytable(); }); await sleep(500);
    const v = (await pg.evaluate(() => $('view-play').innerText)).match(/\d[\d,]*\.\d\d(?!×)/g) || []; return Math.max(...v.map(x => Number(x.replace(/,/g, '')) * 100).filter(x => x !== shownMax)); };
  const shownMax = await pg.evaluate(() => Math.round(ME.sweeps.balances.gc)); const over = [];
  for (const id of ['video-poker', 'bingo-reels', 'vault-breaker', 'cherry-spark-5', 'olympus-gold']) { const m = await big(id); if (!(m > 0 && m <= cap)) { const gc = await pg.evaluate(() => [ME.sweeps.balances.gc, shownBalance]); if (!gc.includes(m)) over.push([id, m, gc]); } }
  ck('no game screen promises more than the largest win', !over.length, { over, cap });
  await pg.evaluate(() => { $('stake').value = '1.00'; GAMEDEF['olympus-gold'].ticker(); }); const g1 = await T(pg, '#jpGrand'); await pg.evaluate(() => { $('stake').value = '10.00'; GAMEDEF['olympus-gold'].ticker(); }); const g10 = await T(pg, '#jpGrand'); const num = x => Number(x.replace(/,/g, '')); ck('the Grand is shown for the chosen stake', Math.abs(num(g10) / num(g1) - 10) < .01, [g1, g10]); await shot(pg, 'grand');
  await pg.evaluate(() => { go('lobby'); LOBBY.q = '<img src=x onerror="window.HACK=1">zz'; renderLobby(); }); await sleep(500); ck('typed search text is shown, not run', !(await pg.evaluate(() => window.HACK)));
  await pg.reload(); await sleep(2500); ck('a reload does not restart the hour', await pg.evaluate(() => !!PLAYED.since && Date.now() - PLAYED.since > 5000)); if (await pg.isVisible('#dlg')) await pg.click('#dlg .btn.ghost');
  // a new version of the rules, then closing the account
  await stop(); await serve({ CASINO_TERMS_VERSION: 'draft-2' });
  await pg.goto(URL_); await sleep(2000); t = await pg.isVisible('#dlg') ? await T(pg, '#dlg') : ''; ck('changed rules are shown after signing in', /rules have changed/i.test(t), t); await shot(pg, 'terms');
  await pg.click('#dlg .btn.gold'); await sleep(900); ck('accepting them clears the block', !(await pg.evaluate(() => api('/api/me'))).terms_due);
  await pg.evaluate(() => go('rg')); await pg.click('#closeAccBtn'); await pg.check('#clErase'); await pg.fill('#clPass', 'wrong-password-1'); await pg.click('#dlg .btn.ghost'); await sleep(1500); ck('closing needs the right password', /not right/.test(await T(pg, '#dlg')) && await pg.evaluate(() => !!ME));
  await pg.fill('#clPass', 'correct-horse-1'); await pg.click('#dlg .btn.ghost'); await sleep(1800);
  r = await post(pg, '/api/play', { game_id: 'coin-flip', stake: 100, coin: 'GC', params: { pick: 'heads' } }, tok); ck('a closed account is signed out and cannot play', !(await pg.evaluate(() => !!ME)) && [401, 403].includes(r[0]), r);
  await signin(); await bo.evaluate(() => show('privacy')); await sleep(800); t = await T(bo, 'body'); ck('the request reaches staff', /Close and delete data/.test(t) && /dana/.test(t), t); await shot(bo, 'bo-privacy');
  answers = ['done, test', 'last coins removed', 'done, test'];
  await bo.click("button:text-is('Done')"); await sleep(900); ck('nothing is deleted while the player still has coins to collect', /still has Sweeps Coins/.test(await T(bo, '#prmsg')), await T(bo, 'body'));
  await emptySC(); await bo.evaluate(() => show('privacy')); await sleep(600); answers = ['done, test']; await bo.click("button:text-is('Done')"); await sleep(1500); t = await T(bo, 'body');
  ck('staff can record the decision, and the page says what was deleted', /done, test/.test(t) && /Deleted: sign-in name/.test(t) && !/dana/.test(t), t); await shot(bo, 'bo-erased');
  // a restored backup: closed until an admin has checked it
  await stop(); execFileSync(PY, ['tools/backup_db.py', '--data-dir', data, '--out', path.join(data, 'b')], { cwd: ROOT }); execFileSync(PY, ['tools/backup_db.py', '--data-dir', data, '--restore', path.join(data, 'b', fs.readdirSync(path.join(data, 'b'))[0])], { cwd: ROOT });
  await serve({ CASINO_TERMS_VERSION: 'draft-2', CASINO_TWO_PERSON: '0', CASINO_ACCEPT_SINGLE_ADMIN: '1' }); await signin(); await sleep(900); t = await T(bo, 'body'); ck('after a restore the overview says that the casino is closed', /After the restore/i.test(t) && /casino closed/i.test(t) && !/undefined|\[object/.test(t), t); await shot(bo, 'bo-restore');
  if (await bo.isEnabled('#rsSettle')) { await bo.click('#rsSettle'); await sleep(1500); }
  await bo.fill('#rsNote', 'compared with the provider'); await bo.click('#rsOpen'); await sleep(1500); t = await T(bo, 'body'); ck('an admin opens it again', !/casino closed/i.test(t), t.slice(0, 600));
  ck('no JavaScript errors', !errs.length, errs); await b.close();
})().catch(e => { ck('script finished', false, String(e)); }).finally(async () => { if (srv && srv.exitCode === null) await stop(); fs.rmSync(data, { recursive: true, force: true }); console.log(`${res.filter(Boolean).length}/${res.length} checks passed`); process.exit(res.every(Boolean) ? 0 : 1); });
