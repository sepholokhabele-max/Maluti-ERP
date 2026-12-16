// UI test (1.31): one quotation from several calculations plus items from the product menu. The salesperson works out a
// boundary wall (choosing face bricks from the bricks on the product list), its plaster, adds two door frames from the
// product menu, sees the cement for wall and plaster on one line, and makes one quotation (prices with VAT); Recalculate
// brings the whole job back.
const { chromium } = require('playwright');
const SP = process.argv[2], B = 'http://localhost:8069';
let token;
const api = async (m, u, b, tk = token) => { const r = await fetch(B + '/api' + u, { method: m, headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: 'Bearer ' + tk } : {}) }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j)); return j; };
(async () => {
  await api('POST', '/db-config', { host: 'localhost', user: 'erp', password: 'erp123', database: 'maluti_ui' });
  token = (await api('POST', '/setup', { company: { name: 'Thaba-Bosiu Hardware', vat_rate: 15, address: 'Main North 1, Maseru' }, admin: { name: 'Admin', username: 'admin', password: 'admin123', pin: '1234' }, demo: true, business_types: ['retail'] })).token;
  const vat = (await api('GET', '/taxes'))[0].id;
  const cat = await api('POST', '/categories', { name: 'Doors & frames' });
  for (const [name, price, uom, extra] of [['Stock brick NFX', 2.2, 'Unit'], ['Face brick red', 4.5, 'Unit'], ['Cement 50kg PPC', 125, 'Bag'], ['Building sand (m3)', 450, 'm3'], ['Plaster sand (m3)', 420, 'm3'],
    ['Brickforce 150mm roll', 95, 'Roll'], ['Steel door frame 813mm', 650, 'Unit', { category_id: cat.id }], ['Meranti door 813mm', 1450, 'Unit', { category_id: cat.id }]])
    await api('POST', '/products', { name, type: 'stock', uom, price, cost: price * 0.7, tax_id: vat, opening_qty: 40, ...(extra || {}) });
  await api('POST', '/calc/install', { industry: 'building' });
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1366, height: 900 } });
  const errors = []; p.on('pageerror', e => errors.push('PAGEERR ' + e.message)); p.on('console', m => { if (m.type() === 'error' && !/40[0-9]|50[0-9]/.test(m.text())) errors.push('CONSOLE ' + m.text()); });
  p.setDefaultTimeout(20000);
  const shot = async (n, o = { fullPage: true }) => { await p.waitForTimeout(350); return p.screenshot({ path: `${SP}/shots/${n}.png`, ...o }); };
  const prompt = async v => { await p.waitForSelector('#pb'); await p.fill('#pb', v); await p.click('.modal-foot [data-a="1"]'); };
  try {
    await p.goto(B); await p.evaluate(t => { localStorage.setItem('maluti_token', t); localStorage.setItem('maluti_tour_1', '1'); localStorage.setItem('maluti_lang', 'en'); }, token); await p.reload(); await p.waitForSelector('.tiles');
    const list = await api('GET', '/calc/templates'), wall = list.find(t => t.name === 'Brick or block wall'), plaster = list.find(t => t.name === 'Plastering');
    // 1. the wall – face bricks chosen from the bricks on the product list
    await p.goto(B + '/#/calculator?id=' + wall.id); await p.waitForSelector('#cRes [data-prod]');
    const opts = await p.$$eval('#cRes tr:has-text("Stock bricks") [data-prod] option', os => os.map(o => o.textContent));
    if (!opts.some(o => o.startsWith('Face brick red')) || opts.some(o => /Brickforce/.test(o))) throw new Error('brick menu: ' + opts.join(' | '));
    await p.fill('[data-in=length]', '12'); await p.fill('[data-in=openings]', '2');
    const faceId = (await api('GET', '/calc/product-menu?from=brick')).find(x => x.name === 'Face brick red').id;
    await p.selectOption('#cRes tr:has-text("Stock bricks") [data-prod]', String(faceId));
    await p.waitForSelector('#cRes tr:has-text("Stock bricks") [data-p][value="4.5"]');
    await p.fill('#cRes tr:has-text("Bricklaying") [data-p]', '85'); await p.press('#cRes tr:has-text("Bricklaying") [data-p]', 'Tab'); await p.waitForTimeout(700);
    await shot('1010-wall-face-bricks');
    await p.click('#cJob'); await prompt('Boundary wall'); await p.waitForSelector('#jobBar .calc-jobbar');
    // 2. its plaster, both sides
    await p.goto(B + '/#/calculator?id=' + plaster.id); await p.waitForSelector('#cRes table');
    await p.fill('[data-in=area]', '53.6'); await p.waitForTimeout(600);
    await p.fill('#cRes tr:has-text("Plastering") [data-p]', '60'); await p.press('#cRes tr:has-text("Plastering") [data-p]', 'Tab'); await p.waitForTimeout(700);
    await p.click('#cJob'); await prompt('Plaster both sides'); await p.waitForSelector('#jobBar:has-text("2 calculations")');
    // 3. two door frames from the product menu
    await p.click('#menuBtn'); await p.waitForSelector('#ml'); await p.click('[data-cat]:has-text("Doors & frames")');
    await p.fill('.calc-mi:has-text("Steel door frame") [data-mq]', '2'); await shot('1011-product-menu', { fullPage: false });
    await p.click('.modal-foot [data-a="1"]'); await p.waitForSelector('#jobBar:has-text("1 item")');
    // 4. the job
    await p.click('#jobBar .calc-jobbar'); await p.waitForSelector('#jRes table');
    const sandRows = await p.$$eval('#jRes tbody tr', trs => trs.map(t => t.textContent).filter(t => /sand/i.test(t)));
    if (!sandRows.some(t => /Building sand/.test(t)) || !sandRows.some(t => /Plaster sand/.test(t))) throw new Error('wall must use building sand, plaster plaster sand: ' + sandRows.join(' | '));
    const cementRow = await p.textContent('#jRes tr:has-text("Cement 50kg PPC")');
    if (!/rounded together/.test(cementRow)) throw new Error('cement not combined: ' + cementRow);
    await shot('1012-job');
    const shown = (await p.textContent('#jRes .calc-tot .big')).replace(/[^\d.]/g, '');
    await p.fill('#cCust', 'Mohapi Builders'); await p.fill('#cPh', '58112233');
    await p.click('#jQuote'); await p.waitForURL(/#\/quote\/\d+/); await p.waitForSelector('#qSave'); await shot('1013-job-quote');
    const qid = Number(p.url().split('/').pop()); const so = await api('GET', '/sales/' + qid);
    if (Number(so.total).toFixed(2) !== shown) throw new Error(`job showed ${shown}, quotation ${so.total}`);
    if (!(await p.isChecked('#qIncl'))) throw new Error('quotation should keep prices with VAT');
    if (!so.lines.some(l => /Steel door frame/.test(l.description) && Number(l.line_total) === 1300)) throw new Error('door frames');
    // 5. recalculate: the whole job comes back
    await p.waitForTimeout(800); await p.click('a[href^="#/calculator?from="]'); await p.waitForURL(/#\/calculator\/job/); await p.waitForSelector('#jRes table');
    const titles = await p.$$eval('#jParts [data-title]', xs => xs.map(x => x.value)); if (titles.join('|') !== 'Boundary wall|Plaster both sides') throw new Error('job not restored: ' + titles);
    if ((await p.inputValue('#cCust')) !== 'Mohapi Builders') throw new Error('customer not restored');
    await shot('1015-job-restored');
    // 6. the editor shows each line's product menu
    await p.goto(B + '/#/calculator/edit/' + wall.id); await p.waitForSelector('#eLns [data-cnt]');
    await p.waitForFunction(() => [...document.querySelectorAll('#eLns [data-cnt]')].some(x => /2 products/.test(x.textContent)));
    await shot('1014-editor-menus', { fullPage: false });
    console.log('ERRORS:', errors.length ? errors.join('\n') : 'none');
    if (errors.length) process.exitCode = 1;
  } catch (x) { await shot('dbg39'); console.log('ERRORS so far:', errors.join('\n')); throw x; }
  await b.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
