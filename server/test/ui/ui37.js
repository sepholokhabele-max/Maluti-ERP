// UI test (1.29.1): guest Wi-Fi and ordering from the table. The manager switches it on and prints table cards; a guest
// on a phone scans the table QR, signs up, orders from the menu; the waiter's till beeps, the table glows, the waiter
// accepts (→ kitchen); the guest follows the bill and pays it from the phone with My Wallet (demo); the receipt opens.
const { chromium, devices } = require('playwright');
const SP = process.argv[2], B = 'http://localhost:8069';
let token;
const api = async (m, u, b, tk = token) => { const r = await fetch(B + '/api' + u, { method: m, headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: 'Bearer ' + tk } : {}) }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j)); return j; };
(async () => {
  await api('POST', '/db-config', { host: 'localhost', user: 'erp', password: 'erp123', database: 'maluti_ui' });
  token = (await api('POST', '/setup', { company: { name: 'Maluti Grill House', vat_rate: 15, address: 'Kingsway, Maseru', phone: '+266 2231 0000' }, admin: { name: 'Admin', username: 'admin', password: 'admin123', pin: '1234' }, demo: true, business_types: ['restaurant'] })).token;
  const b = await chromium.launch();
  const staff = await (await b.newContext({ viewport: { width: 1366, height: 860 } })).newPage();
  const phoneCtx = await b.newContext({ ...devices['iPhone 13'] });
  const g = await phoneCtx.newPage();
  const errors = [];
  for (const [n, p] of [['till', staff], ['phone', g]]) { p.on('pageerror', e => errors.push(`${n} PAGEERR ${e.message}`)); p.on('console', m => { if (m.type() === 'error' && !/40[0-9]|50[0-9]/.test(m.text())) errors.push(`${n} CONSOLE ${m.text()}`); }); p.setDefaultTimeout(20000); }
  const shot = async (p, n, o = { fullPage: true }) => { await p.waitForTimeout(400); return p.screenshot({ path: `${SP}/shots/${n}.png`, ...o }); };
  try {
    // ---- manager: settings
    await staff.goto(B); await staff.evaluate(t => { localStorage.setItem('maluti_token', t); localStorage.setItem('maluti_tour_1', '1'); localStorage.setItem('maluti_lang', 'en'); }, token); await staff.reload(); await staff.waitForSelector('.tiles');
    await api('PUT', '/mywallet/settings', { enabled: true, mode: 'demo' });
    await staff.goto(B + '/#/settings?tab=guest'); await staff.waitForSelector('#gsave');
    await staff.check('#g1 [name=enabled]'); await staff.selectOption('#g2 [name=mode]', 'show');
    await staff.fill('#g2 [name=ssid]', 'GrillHouse-Guest'); await staff.fill('#g2 [name=password]', 'lumela2026');
    await staff.click('#gsave'); await staff.waitForSelector('text=Saved'); await staff.waitForSelector('#gtab svg'); await shot(staff, '970-guest-settings');
    const st = await api('GET', '/guest-admin/settings'); if (!st.enabled || st.wifi.ssid !== 'GrillHouse-Guest') throw new Error('settings not saved');
    await staff.selectOption('#g2 [name=mode]', 'mikrotik'); await staff.click('#rtr'); await staff.waitForSelector('text=Download login.html'); await shot(staff, '971-mikrotik-setup', { fullPage: false });
    await staff.click('.modal-foot .btn-primary'); await staff.selectOption('#g2 [name=mode]', 'show');

    // ---- the till: restaurant floor
    const rest = (await api('GET', '/pos/terminals')).find(t => t.mode === 'restaurant');
    await api('POST', '/pos/sessions/open', { terminal_id: rest.id, opening_cash: 0 });
    await staff.goto(B + '/#/pos/' + rest.id); await staff.waitForSelector('.rtable'); await staff.waitForSelector('#gBtn');

    // ---- guest: scans the QR on table T3
    const cards = await api('GET', '/guest-admin/tables'); const t3 = cards.tables.find(t => t.name === 'T3');
    await g.goto(`${B}/t/${t3.token}`); await g.waitForSelector('#af'); await shot(g, '972-guest-signup');
    await g.fill('[name=name]', 'Lineo Mokhothu'); await g.fill('[name=cell]', '5877 4411'); await g.fill('[name=password]', 'lineo1'); await g.check('[name=marketing_ok]');
    await g.click('#go'); await g.waitForSelector('.chips'); await shot(g, '973-guest-menu');
    if (!/T3/.test(await g.textContent('#hd'))) throw new Error('table not taken from the QR');
    await g.click('.item:has-text("Beef Burger") [data-plus]'); await g.click('.item:has-text("Beef Burger") [data-plus]');
    await g.click('.item:has-text("Coca-Cola") [data-plus]');
    await g.waitForSelector('#rv'); await shot(g, '974-guest-basket', { fullPage: false });
    await g.click('#rv'); await g.waitForSelector('[data-note]'); await g.fill('[data-note] >> nth=0', 'well done please'); await g.fill('#on', 'Birthday at our table!');
    await shot(g, '975-guest-review', { fullPage: false });
    await g.click('#send'); await g.waitForSelector('text=waiting for the waiter'); await shot(g, '976-guest-bill-waiting');

    // ---- waiter: alert on the till and on the table
    await staff.waitForSelector('#gBtn.pulse', { timeout: 15000 });
    await staff.waitForSelector('.rtable.guest-alert:has-text("T3")', { timeout: 20000 }); await shot(staff, '977-till-floor-alert');
    await staff.click('.rtable.guest-alert:has-text("T3")'); await staff.waitForSelector('#gList [data-ga=send]'); await shot(staff, '978-till-guest-order', { fullPage: false });
    await staff.click('#gList [data-ga=send]'); await staff.waitForSelector('text=No guest requests right now');
    await staff.click('.modal-foot .btn-primary:has-text("Close")');
    const kds = await api('GET', '/pos/kitchen?station=kitchen'); if (!kds.some(k => k.label === 'T3' && k.lines.some(l => l.note === 'well done please'))) throw new Error('not on the kitchen display');

    // ---- guest: the bill updates; the kitchen marks it ready
    await g.waitForSelector('.line:has-text("Beef Burger")', { timeout: 15000 });
    const order = (await api('GET', '/pos/floors')).flatMap(f => f.tables).find(t => t.name === 'T3').order_id;
    await api('POST', `/pos/kitchen/orders/${order}`, { status: 'ready', station: 'kitchen' });
    await g.click('[data-tab=menu]'); await g.click('[data-tab=bill]'); await g.waitForSelector('.st.ready'); await shot(g, '979-guest-bill');
    // call the waiter
    await g.click('#callB'); await g.waitForSelector('#c1'); await shot(g, '980-guest-call', { fullPage: false }); await g.click('#c1'); await g.waitForSelector('text=The waiter has been called');
    await staff.waitForSelector('.rtable.guest-alert:has-text("T3")', { timeout: 20000 });
    await staff.click('#gBtn'); await staff.waitForSelector('#gList [data-ga=done]'); await staff.click('#gList [data-ga=done]'); await staff.waitForSelector('text=No guest requests right now'); await staff.click('.modal-foot .btn-primary:has-text("Close")');

    // ---- guest pays from the phone (My Wallet demo)
    await g.click('#pay'); await g.waitForSelector('#pgo'); await shot(g, '981-guest-pay-choose', { fullPage: false });
    await g.click('#pgo'); await g.waitForSelector('.code'); await shot(g, '982-guest-pay-waiting', { fullPage: false });
    await g.click('#sa'); await g.waitForSelector('text=Paid – thank you!', { timeout: 15000 }); await shot(g, '983-guest-paid', { fullPage: false });
    const paid = await api('GET', '/pos/orders/' + order); if (paid.status !== 'paid' || !paid.payments.some(p => /^MW /.test(p.reference || ''))) throw new Error('order not paid by My Wallet');
    await g.click('text=See your receipt'); await g.waitForURL(/\/r\//); await g.waitForSelector('body'); await shot(g, '984-guest-receipt');
    // the waiter is told
    await staff.waitForSelector('#gCnt:has-text("1")', { timeout: 20000 }); await staff.click('#gBtn'); await staff.waitForSelector('text=paid from the phone'); await shot(staff, '985-till-paid-notice', { fullPage: false });
    await staff.click('#gList [data-ga=done]'); await staff.click('.modal-foot .btn-primary:has-text("Close")');
    // back on the guest page: the table is let go
    await g.goto(B + '/guest/'); await g.waitForSelector('text=Which table are you at?'); await shot(g, '986-guest-after-paying');
    // ---- hotel / lodge: the same guest checks in to a room and uses the QR in the room
    const rt = await api('POST', '/room-types', { name: 'Deluxe', rate: 1150, capacity: 2 });
    const rm = await api('POST', '/rooms', { name: 'Room 12', room_type_id: rt.id, floor: 'First floor' });
    const today = new Date().toISOString().slice(0, 10), out = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    await api('POST', '/bookings', { room_id: rm.id, guest_name: 'Lineo Mokhothu', guest_phone: '58774411', check_in: today, check_out: out, check_in_now: true });
    const rcard = (await api('GET', '/guest-admin/tables')).rooms.find(x => x.id === rm.id);
    await g.goto(B + new URL(rcard.url).pathname); await g.waitForSelector('text=How can we help?'); await shot(g, '987-guest-room');
    await g.click('[data-topic=towels]'); await g.fill('#sn', 'Two extra towels please'); await g.click('#ss'); await g.waitForSelector('text=reception has your request');
    await g.click('#rsv'); await g.click('.item:has-text("Grilled Fish") [data-plus]'); await g.click('#rv'); await g.waitForSelector('#send'); await shot(g, '988-guest-room-service', { fullPage: false });
    await g.click('#send'); await g.waitForSelector('text=How can we help?');
    await staff.goto(B + '/#/rooms'); await staff.waitForSelector('#gReq .card'); await shot(staff, '989-front-desk-requests');
    await staff.click('#gReq [data-qa=accept]'); await staff.waitForSelector('text=charged to the room');
    await g.waitForTimeout(500); await g.reload(); await g.waitForSelector('text=How can we help?'); await g.waitForSelector('.line:has-text("room service")'); await shot(g, '990-guest-room-bill');
    console.log('ERRORS:', errors.length ? errors.join('\n') : 'none');
    if (errors.length) process.exitCode = 1;
  } catch (x) { await shot(staff, 'dbg37-till'); await shot(g, 'dbg37-phone'); console.log('ERRORS so far:', errors.join('\n')); throw x; }
  await b.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
