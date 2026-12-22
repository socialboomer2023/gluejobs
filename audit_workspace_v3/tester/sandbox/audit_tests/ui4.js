const { chromium } = require('playwright'); const [,, SW, CASH] = process.argv;
(async () => { const br = await chromium.launch(); let hit = 0;
  const p = await br.newPage(); p.on('dialog', d => { if (d.message().startsWith('SEARCH')) hit++; d.dismiss(); }); await p.goto(SW); await p.waitForTimeout(900);
  await p.evaluate(() => localStorage.setItem('casino_token', 'x')).catch(() => {}); await p.fill('#search', '<img src=x onerror="alert(\'SEARCH token=\'+localStorage.getItem(\'casino_token\'))">'); await p.waitForTimeout(700); console.log('lobby search box executes typed markup:', hit > 0);
  const q = await br.newPage(); await q.goto(SW + '/?q=%3Cimg%20src=x%3E#search=%3Cimg%3E'); await q.waitForTimeout(700); console.log('search box filled from a link:', JSON.stringify(await q.inputValue('#search')));
  const c = await br.newPage(); await c.goto(CASH); await c.waitForTimeout(900); console.log('cash-mode guest heading:', (await c.textContent('.guest-bar h2'))); await br.close(); })().catch(e => { console.error('FATAL', e); process.exit(1); });
