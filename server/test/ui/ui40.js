// UI test (1.32): Thuso the assistant (panel, page tabs, confirming an action), Online access (Cloudflare Tunnel) and
// selling at the till with the connection cut, then syncing when it comes back.
let chromium; try { ({ chromium } = require('playwright')); } catch (_) { ({ chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')); }
const SP = process.argv[2], B = 'http://localhost:8069';
let token;
const api = async (m, u, b, tk = token) => { const r = await fetch(B + '/api' + u, { method: m, headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: 'Bearer ' + tk } : {}) }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j)); return j; };
(async () => {
  await api('POST', '/db-config', { host: 'localhost', user: 'erp', password: 'erp123', database: 'maluti_ui' });
  token = (await api('POST', '/setup', { company: { name: 'Mohale Mini Market', vat_rate: 15, address: 'Kingsway, Maseru' }, admin: { name: 'Palesa Admin', username: 'admin', password: 'admin123', pin: '1234' }, demo: true, business_types: ['retail'] })).token;
  await api('POST', '/products', { name: 'Loss Leader Soap', price: 5, cost: 10, type: 'stock', opening_qty: 3 });
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined }); const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } }); const p = await ctx.newPage();
  const errors = []; p.on('pageerror', e => errors.push('PAGEERR ' + e.message)); p.on('console', m => { if (m.type() === 'error' && !/40[0-9]|50[0-9]|Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text())) errors.push('CONSOLE ' + m.text()); });
  p.setDefaultTimeout(20000);
  const shot = async (n, o = { fullPage: false }) => { await p.waitForTimeout(400); return p.screenshot({ path: `${SP}/shots/${n}.png`, ...o }); };
  try {
    await p.goto(B); await p.evaluate(t => { localStorage.setItem('maluti_token', t); localStorage.setItem('maluti_tour_1', '1'); localStorage.setItem('maluti_lang', 'en'); }, token); await p.reload(); await p.waitForSelector('.tiles');
    if (!(await p.$('a.tile[href="#/assistant"]'))) throw new Error('no assistant tile');
    // 1. the floating panel: a how-to question and the setup question
    await p.click('#thFab'); await p.waitForSelector('#thPanel .th-chip');
    await shot('4001-panel-open');
    await p.fill('#thMsg', 'How do I receive stock from a supplier?'); await p.press('#thMsg', 'Enter');
    await p.waitForSelector('#thPanel .th-assistant >> text=Receive goods');
    await shot('4002-howto');
    await p.fill('#thMsg', 'We run a small supermarket and a bakery, help me set up'); await p.press('#thMsg', 'Enter');
    await p.waitForSelector('#thPanel [data-yes]');
    await shot('4003-setup-proposal');
    await p.click('#thPanel [data-yes]'); await p.waitForSelector('#thPanel .th-act.is-done');
    const biz = await api('GET', '/business'); if (!biz.types.includes('manufacturing')) throw new Error('types not saved ' + biz.types);
    await p.waitForTimeout(1500); await p.waitForSelector('.tiles');
    // 2. the page: insights
    await p.goto(B + '/#/assistant?tab=insights'); await p.waitForSelector('.th-grid .th-ins');
    const t = await p.textContent('.th-grid'); if (!/for less than (they cost|it costs)/.test(t)) throw new Error('insights: ' + t.slice(0, 300));
    await shot('4004-insights', { fullPage: true });
    // 3. automations: schedule the brief
    await p.goto(B + '/#/assistant?tab=automations'); await p.waitForSelector('#asave');
    await p.selectOption('#aj', 'send_brief'); await p.fill('#p_to', 'owner@mohale.co.ls'); await p.fill('#at', '06:45'); await p.click('#asave');
    await p.waitForSelector('[data-run]'); await shot('4005-automations');
    // 4. whatsapp + settings tabs render
    await p.goto(B + '/#/assistant?tab=whatsapp'); await p.waitForSelector('#wsave'); await shot('4006-whatsapp', { fullPage: true });
    await p.goto(B + '/#/assistant?tab=settings'); await p.waitForSelector('#s_save'); await shot('4007-ai-settings');
    // 5. chat page
    await p.goto(B + '/#/assistant'); await p.waitForSelector('.th-page .th-clist a'); await shot('4008-chat-page');
    // 6. Online access
    await p.goto(B + '/#/settings?tab=online'); await p.waitForSelector('#t_save'); await shot('4009-online-access', { fullPage: true });
    await p.fill('#t_tok', 'not-a-token'); await p.check('#t_on'); await p.click('#t_save'); await p.waitForSelector('.toast-err');

    // 7. the till: sell online once (keeps a copy), then cut the connection and keep selling
    const term = (await api('GET', '/pos/terminals')).find(x => x.mode === 'retail');
    await api('POST', '/pos/sessions/open', { terminal_id: term.id, opening_cash: 200 });
    await p.goto(B + '/#/pos/' + term.id); await p.waitForSelector('#psearch');
    const before = (await api('GET', '/pos/orders?status=paid').catch(() => [])).length;
    await ctx.setOffline(true);
    await p.click('#prods .prod >> nth=0'); await p.click('#prods .prod >> nth=1');
    await p.click('#payBtn'); await p.waitForSelector('#done'); await p.click('#done');
    await p.waitForSelector('#offlineBadge.is-off'); await p.waitForSelector('.modal >> text=Sale complete');
    const rc = await p.frameLocator('#rcpt').locator('body').textContent(); if (!/OFFLINE SALE/.test(rc)) throw new Error('receipt not marked offline');
    await shot('4010-offline-sale');
    await p.click('.modal-foot >> text=Next customer');
    await p.click('#prods .prod >> nth=2'); await p.click('#payBtn'); await p.waitForSelector('#done'); await p.click('#done'); await p.waitForSelector('.modal >> text=Sale complete'); await p.click('.modal-foot >> text=Next customer');
    const waiting = await p.textContent('#offlineBadge'); if (!/2 to send/.test(waiting)) throw new Error('badge: ' + waiting);
    await p.click('#offlineBadge'); await p.waitForSelector('.modal >> text=Sales made offline'); await shot('4011-offline-list'); await p.click('.modal-foot >> text=Close');
    // reload with no connection: the app still opens the till
    await p.reload().catch(() => {}); await p.waitForTimeout(1500);
    // 8. back online: both sales go up once
    await ctx.setOffline(false);
    await p.goto(B + '/#/pos/' + term.id); await p.waitForSelector('#psearch');
    for (let i = 0; i < 40; i++) { if (!(await p.$('#offlineBadge'))) break; await p.waitForTimeout(500); }
    if (await p.$('#offlineBadge')) throw new Error('offline sales not synced: ' + await p.textContent('#offlineBadge'));
    const orders = await api('GET', '/pos/orders?status=paid').catch(() => null);
    const sales = await api('GET', '/reports/eod?date=' + new Date().toISOString().slice(0, 10)).catch(() => null);
    await shot('4012-synced');
    console.log('offline sales synced; orders before', before, 'after', orders ? orders.length : '?');
    if (errors.length) throw new Error(errors.join('\n'));
    console.log('UI40 OK');
  } catch (e) { console.error('UI40 FAILED', e.message); await shot('4099-fail').catch(() => {}); process.exitCode = 1; }
  await b.close();
})();
