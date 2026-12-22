const { chromium } = require('playwright'); const B = process.argv[2]; const SP='a-long-staff-password';
(async () => {
  const br = await chromium.launch(); const out = (...a) => console.log(...a);
  const ctx = await br.newContext({ viewport: { width: 1360, height: 900 } }); const p = await ctx.newPage();
  let errs = [], bad = [], reqs = {}, xss = 0;
  p.on('dialog', d => { if (d.message().includes('XSS')) xss++; d.accept(d.type() === 'prompt' ? 'note' : undefined); });
  p.on('pageerror', e => errs.push(String(e).slice(0, 200))); p.on('response', r => { const u = new URL(r.url()).pathname; reqs[u] = (reqs[u] || 0) + 1; if (r.status() >= 400) bad.push(u + ' ' + r.status()); });
  await p.goto(B); await p.waitForTimeout(800);
  // password rule mismatch
  await p.click('#hdrJoin'); await p.fill('#suUser', 'uiuser'+(Date.now()%1e6)); await p.fill('#suPass', 'abcd1234'); await p.fill('#suName', '<img src=x onerror=alert("XSS1")>'); await p.fill('#suDob', '1990-01-01'); await p.selectOption('#suState', 'TX'); await p.check('#suAgree');
  await p.click('#signupBtn'); await p.waitForTimeout(700); out('8-char password ->', await p.textContent('#authMsg'));
  await p.fill('#suPass', 'correct-horse-1'); await p.click('#signupBtn'); await p.waitForTimeout(2500); out('logged in', !!(await p.evaluate(() => localStorage.getItem('casino_token')))); bad = [];
  const games = await p.evaluate(() => CFG.games.map(g => g.id)); const res = [];
  await p.evaluate(() => { window.sleep = () => Promise.resolve(); });
  for (const g of games) {
    bad = []; const e0 = errs.length; let note = '';
    try {
      await p.evaluate(id => { openGame(id); }, g); await p.waitForTimeout(150);
      if (['reef-blaster', 'sky-ace', 'koi-catch'].includes(g)) { await p.evaluate(() => { GAMEDEF[GAME].auto = true; }); await p.waitForTimeout(6000); await p.evaluate(() => { GAMEDEF[GAME].auto = false; }); await p.waitForTimeout(2500); note = 'plays ' + reqs['/api/play']; }
      else {
        if (g === 'roulette') await p.click('.rl-c[data-t="red"]');
        await p.fill('#stake', '1'); await p.evaluate(() => stakeChanged());
        if (g === 'roulette') { }
        const before = reqs['/api/play'] || 0; await p.evaluate(() => $('playBtn').click());
        for (let i = 0; i < 200; i++) { await p.waitForTimeout(150); const s = await p.evaluate(() => { const b = document.getElementById('bigwin'); if (b.classList.contains('show')) b.click(); if ($('stage').onclick) $('stage').click(); return { busy, open: ROUND_OPEN, acts: (GAMEDEF[GAME].round && GAMEDEF[GAME].round.outcome.actions) || [] }; });
          if (s.busy) continue; if (!s.open) break;
          if (s.acts.includes('stand')) await p.evaluate(() => { actRound('stand'); }); else if (s.acts.includes('reveal') && !s.acts.includes('cashout')) await p.click('.mn-t.live >> nth=3'); else if (s.acts.includes('higher') && !s.acts.includes('cashout')) await p.click('#hlHi'); else await p.click('#playBtn'); }
        const st = await p.evaluate(() => ({ busy, open: ROUND_OPEN, msg: $('playMsg').className.includes('show') ? $('playMsg').textContent : '' })); if (st.busy || st.open) note += ' STUCK'; if (st.msg) note += ' MSG:' + st.msg; if ((reqs['/api/play'] || 0) - before !== 1) note += ' plays=' + ((reqs['/api/play'] || 0) - before);
      }
    } catch (e) { note += ' EXC ' + String(e).slice(0, 160); }
    if (bad.length || errs.length > e0 || note) res.push([g, note, [...new Set(bad)].join(','), errs.slice(e0).join('|')]);
    out('.', g, note, [...new Set(bad)].join(',')); await p.evaluate(() => { busy = false; go('lobby'); });
  }
  out('games exercised', games.length); out('games with remarks:'); res.forEach(r => out('  ', JSON.stringify(r)));
  // coin switch during open round
  await p.evaluate(() => openGame('gem-mines')); await p.waitForTimeout(400); await p.fill('#stake', '1'); await p.click('#playBtn'); await p.waitForTimeout(1500);
  await p.click('#coinSeg button[data-coin="SC"]'); await p.waitForTimeout(800); const sc = await p.evaluate(() => ME.sc); await p.click('.mn-t.live >> nth=7'); await p.waitForTimeout(900);
  out('coin switch mid-round: true SC balance', sc / 100, '| header shows', await p.textContent('#balance')); await p.screenshot({ path: process.argv[3] + '/coin_switch.png' });
  await p.evaluate(() => { if (ROUND_OPEN) $('playBtn').click(); }); await p.waitForTimeout(3000); await p.click('#coinSeg button[data-coin="GC"]').catch(() => {}); await p.waitForTimeout(500);
  // 98 dice / stake text
  await p.evaluate(() => openGame('blackjack')); await p.waitForTimeout(400); await p.fill('#stake', '300'); 
  for (let i = 0; i < 12; i++) { await p.click('#playBtn'); await p.waitForTimeout(2500); if (await p.evaluate(() => ROUND_OPEN)) break; await p.evaluate(() => { const b = $('bigwin'); if (b.classList.contains('show')) b.click(); }); await p.waitForTimeout(500); }
  if (await p.$('#bjActs [data-a=double]')) { await p.click('#bjActs [data-a=double]'); await p.waitForTimeout(900); out('double at 300.00 stake ->', await p.textContent('#playMsg')); await p.click('#bjActs [data-a=stand]'); await p.waitForTimeout(2500); }
  await p.evaluate(() => go('rg')); out('RG text:', (await p.textContent('#view-rg')).match(/Self-exclusion blocks[^.]*\.[^.]*\./)[0]);
  // page idle request rate
  await p.evaluate(() => go('lobby')); reqs = {}; await p.waitForTimeout(12000); out('idle 12 s requests', JSON.stringify(reqs));
  out('player page XSS dialogs', xss, 'page errors', errs.length, [...new Set(errs)].slice(0, 5));
  // back office
  const s = await ctx.newPage(); let serr = []; s.on('dialog', d => { if (d.message().includes('XSS')) xss++; d.accept(d.type() === 'prompt' ? 'note' : undefined); }); s.on('pageerror', e => serr.push(String(e)));
  await s.goto(B + '/backoffice'); await s.fill('#lu', 'uiadmin'); await s.fill('#lp', SP); await s.click('#lgo'); await s.waitForTimeout(1500);
  for (const t of await s.$$eval('#tabs button', b => b.map(x => x.dataset.t))) { await s.click(`#tabs button[data-t=${t}]`); await s.waitForTimeout(900); const e = await s.$('.msg.err.show'); if (e) out('tab', t, 'error', await e.textContent()); }
  await s.click('#tabs button[data-t=players]'); await s.waitForTimeout(900); await s.click('#plist a.lnk').catch(e => out('no link')); await s.waitForTimeout(900);
  out('ledger section for sweeps player:', (await s.textContent('#pdetail')).match(/Ledger \(last 50\)(.{0,20})/)[1]);
  await s.fill('#susr', '"><img src=x onerror=alert("XSS2")>'); await s.click('text=Suspend player'); await s.waitForTimeout(900); await s.click('text=Reinstate'); await s.waitForTimeout(900);
  await s.fill('#cra', '5'); await s.fill('#crr', 'goodwill <script>alert("XSS3")</script>'); const credits = []; s.on('response', async r => { if (r.url().includes('/backoffice/credit')) credits.push(r.status()); });
  await s.evaluate(() => { const b = [...document.querySelectorAll('#pdetail button')].find(x => /credit/i.test(x.textContent)); b.click(); b.click(); }); await s.waitForTimeout(1200); out('double-click on staff Credit ->', credits);
  await s.click('#tabs button[data-t=audit]'); await s.waitForTimeout(900); out('any stuck-payment UI:', (await s.content()).toLowerCase().includes('stuck'));
  out('back office XSS dialogs total', xss, 'errors', serr.length, serr.slice(0, 3)); await br.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
