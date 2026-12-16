// UI test (1.30): the materials calculator. A hardware store adds the ready-made building calculators (linked to its products),
// works out a wall for a customer, sets the bricklaying rate, takes some bricks off, makes the quotation; then the owner changes a
// calculator (a new requirement and line) and a tailor's garment calculator is used.
const { chromium } = require('playwright');
const SP = process.argv[2], B = 'http://localhost:8069';
let token;
const api = async (m, u, b, tk = token) => { const r = await fetch(B + '/api' + u, { method: m, headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: 'Bearer ' + tk } : {}) }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j)); return j; };
(async () => {
  await api('POST', '/db-config', { host: 'localhost', user: 'erp', password: 'erp123', database: 'maluti_ui' });
  token = (await api('POST', '/setup', { company: { name: 'Thaba-Bosiu Hardware', vat_rate: 15, address: 'Main North 1, Maseru', phone: '+266 2232 1100' }, admin: { name: 'Admin', username: 'admin', password: 'admin123', pin: '1234' }, demo: true, business_types: ['retail', 'manufacturing'] })).token;
  const vat = (await api('GET', '/taxes'))[0].id;
  for (const [name, price, cost, uom] of [['Stock brick NFX', 2.2, 1.5, 'Unit'], ['Cement 50kg PPC', 125, 100, 'Bag'], ['Building sand (m3)', 450, 300, 'm3'], ['Brickforce 150mm roll', 95, 70, 'Roll'],
    ['PVA paint 20L white', 899, 650, 'Tin'], ['PVA paint 5L white', 259, 180, 'Tin'], ['Undercoat 5L', 239, 170, 'Tin'], ['Roller and tray set', 89, 50, 'Set']])
    await api('POST', '/products', { name, type: 'stock', uom, price, cost, tax_id: vat, opening_qty: name.startsWith('Stock') ? 1000 : 50 });
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1366, height: 900 } });
  const errors = []; p.on('pageerror', e => errors.push('PAGEERR ' + e.message)); p.on('console', m => { if (m.type() === 'error' && !/40[0-9]|50[0-9]/.test(m.text())) errors.push('CONSOLE ' + m.text()); });
  p.setDefaultTimeout(20000);
  const shot = async (n, o = { fullPage: true }) => { await p.waitForTimeout(350); return p.screenshot({ path: `${SP}/shots/${n}.png`, ...o }); };
  try {
    await p.goto(B); await p.evaluate(t => { localStorage.setItem('maluti_token', t); localStorage.setItem('maluti_tour_1', '1'); localStorage.setItem('maluti_lang', 'en'); }, token); await p.reload(); await p.waitForSelector('.tiles');
    // first visit: choose the ready-made calculators
    await p.goto(B + '/#/calculator'); await p.waitForSelector('[data-ind=building]'); await shot('1000-calc-get-started');
    await p.click('[data-ind=building]'); await p.waitForSelector('.calc-item'); await shot('1001-calc-list');
    // a wall: 12 × 2.4 m, 2 m² of windows, double skin
    await p.click('.calc-item:has-text("Brick or block wall")'); await p.waitForSelector('#cRes table');
    await p.fill('[data-in=length]', '12'); await p.fill('[data-in=openings]', '2'); await p.selectOption('[data-in=skins]', '2');
    await p.waitForSelector('#cRes tr:has-text("Stock bricks") [data-q][value="2927"]'); await shot('1002-calc-wall');
    // set the bricklaying rate, the customer has 100 bricks already, 10% markup
    await p.fill('#cRes tr:has-text("Bricklaying") [data-p]', '85'); await p.press('#cRes tr:has-text("Bricklaying") [data-p]', 'Tab');
    await p.waitForSelector('#cRes:not(:has-text("Set a price for"))');
    await p.fill('#cRes tr:has-text("Stock bricks") [data-q]', '2827'); await p.press('#cRes tr:has-text("Stock bricks") [data-q]', 'Tab'); await p.waitForTimeout(600);
    await p.fill('#cMk', '10'); await p.waitForTimeout(900);
    const total = await p.textContent('.calc-tot .big'); await shot('1003-calc-wall-adjusted');
    await p.fill('#cCust', 'Mohapi Builders'); await p.fill('#cPh', '58112233'); await p.fill('#cNt', 'Delivery to site in Roma included');
    await p.click('#cQuote'); await p.waitForURL(/#\/quote\/\d+/); await p.waitForSelector('#qSave'); await shot('1004-quote-from-calc');
    const qid = Number(p.url().split('/').pop());
    const so = await api('GET', '/sales/' + qid);
    if (!so.lines.some(l => Number(l.qty) === 2827) || !/Wall length/.test(so.notes)) throw new Error('quotation not as calculated');
    if (total.replace(/[^\d.]/g, '') !== Number(so.total).toFixed(2)) throw new Error(`screen total ${total} but the quotation says ${so.total}`);
    // recalculate from the quotation
    await p.waitForSelector('#qSave'); await p.waitForTimeout(1200); await p.click('a[href^="#/calculator?from="]'); await p.waitForSelector('#cRes tr:has-text("Stock bricks") [data-q][value="2827"]');
    if ((await p.inputValue('#cCust')) !== 'Mohapi Builders') throw new Error('customer not carried back');
    // the owner changes the paint calculator: a requirement for the number of rooms and a "masking tape" line
    const paint = (await api('GET', '/calc/templates')).find(t => t.name.startsWith('Painting'));
    await p.goto(B + '/#/calculator/edit/' + paint.id); await p.waitForSelector('#eIns table'); await shot('1005-calc-editor');
    await p.click('#addIn'); const lastIn = '#eIns tbody tr:last-child';
    await p.fill(`${lastIn} [data-k=key]`, 'rooms'); await p.fill(`${lastIn} [data-k=label]`, 'Rooms'); await p.fill(`${lastIn} [data-k=default]`, '3');
    await p.click('#addLn'); const lastLn = '#eLns tbody tr:last-child';
    await p.fill(`${lastLn} [data-k=label]`, 'Masking tape'); await p.fill(`${lastLn} [data-k=formula]`, 'rooms * 2'); await p.fill(`${lastLn} [data-k=unit]`, 'rolls'); await p.fill(`${lastLn} [data-k=unit_price]`, '35');
    await p.press(`${lastLn} [data-k=unit_price]`, 'Tab');
    await p.click('#eSave'); await p.waitForSelector('#cRes tr:has-text("Masking tape")'); await shot('1006-calc-paint');
    const mt = await p.inputValue('#cRes tr:has-text("Masking tape") [data-q]'); if (mt !== '6') throw new Error('masking tape ' + mt);
    // a bad formula is refused with a clear message
    await p.goto(B + '/#/calculator/edit/' + paint.id); await p.waitForSelector('#eLns table');
    await p.fill(`${lastLn} [data-k=formula]`, 'room * 2'); await p.press(`${lastLn} [data-k=formula]`, 'Tab'); await p.click('#eSave'); await p.waitForSelector('text=is not a requirement');
    // tailoring
    await p.goto(B + '/#/calculator/install'); await p.waitForSelector('[data-one=t_garments]'); await p.click('[data-one=t_garments]'); await p.waitForSelector('.calc-item');
    await p.click('.calc-item:has-text("Garments")'); await p.waitForSelector('#cRes table'); await p.selectOption('[data-in=garment]', '5'); await p.fill('[data-in=qty]', '20');
    await p.waitForSelector('#cRes tr:has-text("Lining")'); await shot('1007-calc-garments');
    console.log('ERRORS:', errors.length ? errors.join('\n') : 'none');
    if (errors.length) process.exitCode = 1;
  } catch (x) { await shot('dbg38'); console.log('ERRORS so far:', errors.join('\n')); throw x; }
  await b.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
