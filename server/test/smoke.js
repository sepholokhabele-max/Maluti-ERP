// End-to-end API smoke test. Needs a MySQL/MariaDB server.
// DB_HOST=localhost DB_USER=erp DB_PASSWORD=erp123 node server/test/smoke.js
const path = require('path');
const assert = require('assert');
const { start } = require('../app');

const DB = { host: process.env.DB_HOST || 'localhost', port: 3306, user: process.env.DB_USER || 'erp', password: process.env.DB_PASSWORD || 'erp123', database: process.env.DB_NAME || 'maluti_smoke' };
delete process.env.DB_HOST; delete process.env.DB_USER; delete process.env.DB_PASSWORD; delete process.env.DB_NAME;
let base, token;

async function api(method, url, body, expectFail) {
  const r = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (expectFail) { assert(!r.ok, `${method} ${url} should fail`); return data; }
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(data)}`);
  return data;
}
const ok = (m) => console.log('  ✓', m);

(async () => {
  // fresh DB
  const mysql = require('mysql2/promise');
  const c = await mysql.createConnection({ host: DB.host, user: DB.user, password: DB.password });
  await c.query(`DROP DATABASE IF EXISTS \`${DB.database}\``); await c.end();

  // fake SMTP server to capture EOD email
  let mails = [];
  let smtpPort = null;
  try {
    const { SMTPServer } = require(process.env.SMTP_SERVER_MODULE || 'smtp-server');
    const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData(stream, s, cb) { let d = ''; stream.on('data', x => d += x); stream.on('end', () => { mails.push(d); cb(); }); } });
    await new Promise(r => smtp.listen(0, '127.0.0.1', r)); smtpPort = smtp.server.address().port;
  } catch (e) { console.log('  (smtp-server not installed, skipping email delivery test)'); }

  const cfg = {};
  const store = { load: () => cfg, save: x => Object.assign(cfg, x) };
  const srv = await start({ port: 0, host: '127.0.0.1', configStore: store, pluginDirs: [path.join(__dirname, '..', '..', 'plugins')] });
  base = `http://127.0.0.1:${srv.port}`;

  let st = await api('GET', '/status'); assert.strictEqual(st.connected, false); ok('status before config');
  await api('POST', '/db-config', DB); ok('db configured + migrated');
  const s = await api('POST', '/setup', { company: { name: 'Smoke Café & Store', vat_rate: 15 }, admin: { name: 'Admin', username: 'admin', password: 'admin123', pin: '1234' }, demo: true });
  token = s.token; ok('setup + demo data, logged in as ' + s.user.role);

  const cat = await api('GET', '/pos/catalog');
  assert(cat.products.length >= 10); ok(`catalog: ${cat.products.length} products, ${cat.methods.length} payment methods`);
  const P = n => cat.products.find(p => p.name.startsWith(n));
  const M = k => cat.methods.find(m => m.name === k);
  const terms = await api('GET', '/pos/terminals');
  const retail = terms.find(t => t.mode === 'retail'), rest = terms.find(t => t.mode === 'restaurant'), bar = terms.find(t => t.mode === 'bar');

  const sess = await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 500 }); ok('retail session opened');
  // retail checkout, pay 200 cash for 2 bread + 1 maize (36+75=111) -> change 89
  const co = await api('POST', '/pos/checkout', { session_id: sess.id, lines: [{ product_id: P('White Bread').id, qty: 2 }, { product_id: P('Maize Meal').id, qty: 1 }], payments: [{ method_id: M('Cash').id, amount: 200 }] });
  assert.strictEqual(co.order.total, 111); assert.strictEqual(co.change, 89); ok(`retail sale ${co.number} total 111, change 89`);
  // card overpay rejected
  await api('POST', '/pos/checkout', { session_id: sess.id, lines: [{ product_id: P('White Bread').id, qty: 1 }], payments: [{ method_id: M('Card').id, amount: 50 }] }, true); ok('card overpayment rejected');
  // mobile money requires reference
  await api('POST', '/pos/checkout', { session_id: sess.id, lines: [{ product_id: P('White Bread').id, qty: 1 }], payments: [{ method_id: M('M-Pesa').id, amount: 18 }] }, true); ok('M-Pesa without reference rejected');
  const mm = await api('POST', '/pos/checkout', { session_id: sess.id, lines: [{ product_id: P('Full Cream').id, qty: 3 }], payments: [{ method_id: M('M-Pesa').id, amount: 63, reference: 'QK7H2X9', phone: '58001234' }] });
  ok('M-Pesa sale ' + mm.number);

  // restaurant
  const rs = await api('POST', '/pos/sessions/open', { terminal_id: rest.id, opening_cash: 0 });
  const floors = await api('GET', '/pos/floors');
  const table = floors[0].tables[0];
  const ord = await api('POST', '/pos/orders', { session_id: rs.id, table_id: table.id, guests: 2, lines: [{ product_id: P('Beef Burger').id, qty: 2 }, { product_id: P('Coca-Cola').id, qty: 2, note: 'no ice' }], send_to_kitchen: true });
  assert.strictEqual(ord.total, 220); ok('table order created & sent: 220');
  let kds = await api('GET', '/pos/kitchen?station=kitchen'); assert(kds.some(t => t.order_id === ord.id)); ok('kitchen display shows ticket');
  const bardisp = await api('GET', '/pos/kitchen?station=bar'); assert(bardisp.some(t => t.order_id === ord.id)); ok('bar display shows drinks');
  await api('POST', `/pos/kitchen/orders/${ord.id}`, { status: 'ready', station: 'kitchen' }); ok('kitchen marked ready');
  await api('POST', '/pos/orders', { session_id: rs.id, table_id: table.id, lines: [] }, true); ok('double-booking a table rejected');
  // add a line
  const upd = await api('PUT', `/pos/orders/${ord.id}`, { lines: [...ord.lines.map(l => ({ id: l.id, product_id: l.product_id, qty: l.qty, note: l.note })), { product_id: P('Papa').id, qty: 1 }] });
  assert.strictEqual(upd.total, 265); ok('item added to table: 265');
  const paid = await api('POST', `/pos/orders/${ord.id}/pay`, { payments: [{ method_id: M('Card').id, amount: 165 }, { method_id: M('Cash').id, amount: 100 }] });
  ok('table paid split card+cash ' + paid.number);

  // bar tab
  const bs = await api('POST', '/pos/sessions/open', { terminal_id: bar.id, opening_cash: 200 });
  const tab = await api('POST', '/pos/orders', { session_id: bs.id, tab_name: 'Lerato', lines: [{ product_id: P('Maluti Lager').id, qty: 4 }] });
  const tabs = await api('GET', '/pos/orders?status=open&tabs=1'); assert(tabs.some(t => t.id === tab.id)); ok('bar tab opened (4 beers = ' + tab.total + ')');
  await api('POST', `/pos/orders/${tab.id}/pay`, { payments: [{ method_id: M('EcoCash').id, amount: 88, reference: 'EC123' }] }); ok('bar tab paid with EcoCash');

  // charge to account
  const cust = (await api('GET', '/partners?q=Thabo'))[0];
  await api('POST', '/pos/checkout', { session_id: sess.id, partner_id: cust.id, lines: [{ product_id: P('Dishwashing').id, qty: 2 }], payments: [{ method_id: M('Customer Account').id, amount: 70 }] });
  let bal = await api('GET', `/partners/${cust.id}/balance`); assert.strictEqual(bal.receivable, 70); ok('charged to customer account, AR 70');
  await api('POST', '/customer-payments', { partner_id: cust.id, method_id: M('Cash').id, amount: 70 });
  bal = await api('GET', `/partners/${cust.id}/balance`); assert.strictEqual(bal.receivable, 0); ok('customer settled account');

  // refund 1 bread
  const full = await api('GET', `/pos/orders/${co.order_id}`);
  const breadLine = full.lines.find(l => l.name.startsWith('White Bread'));
  const rf = await api('POST', `/pos/orders/${co.order_id}/refund`, { lines: [{ line_id: breadLine.id, qty: 1 }], method_id: M('Cash').id });
  assert.strictEqual(rf.amount, 18); ok('refund 1 bread: 18');
  await api('POST', `/pos/orders/${co.order_id}/refund`, { lines: [{ line_id: breadLine.id, qty: 2 }], method_id: M('Cash').id }, true); ok('over-refund rejected');

  // VAS
  await api('PUT', '/vas/plugins/vas-sandbox', { enabled: true, values: { commission_pct: 5, latency_ms: 50 } });
  const cat2 = await api('GET', '/pos/catalog'); assert(cat2.vas.length === 1 && cat2.vas[0].services.length === 3); ok('VAS sandbox enabled, services listed');
  const lk = await api('POST', '/vas/lookup', { plugin_id: 'vas-sandbox', service: 'electricity', recipient: '04040404040' }); assert(lk.ok); ok('meter lookup: ' + lk.name);
  const elec = await api('POST', '/vas/purchase', { plugin_id: 'vas-sandbox', service: 'electricity', provider: 'LEC', recipient: '04040404040', amount: 100, session_id: sess.id, payments: [{ method_id: M('Cash').id, amount: 100 }] });
  assert(elec.token); ok('electricity sold, token ' + elec.token);
  const air = await api('POST', '/vas/purchase', { plugin_id: 'vas-sandbox', service: 'airtime', provider: 'VCL', recipient: '58001234', amount: 20, session_id: sess.id, payments: [{ method_id: M('Cash').id, amount: 50 }] });
  ok('airtime sold ' + air.number);
  await api('POST', '/vas/purchase', { plugin_id: 'vas-sandbox', service: 'airtime', provider: 'VCL', recipient: '58000000', amount: 20, session_id: sess.id, payments: [{ method_id: M('Cash').id, amount: 20 }] }, true); ok('declined VAS returns error, no sale');

  // mobile money push plugin
  await api('PUT', '/vas/plugins/momo-sandbox', { enabled: true, values: { approve_after_ms: 10 } });
  const pr = await api('POST', '/vas/payments/request', { method_id: M('M-Pesa').id, phone: '58001234', amount: 10 }, true); // method has no plugin yet
  await api('PUT', `/payment-methods/${M('M-Pesa').id}`, { plugin_id: 'momo-sandbox' });
  const push = await api('POST', '/vas/payments/request', { method_id: M('M-Pesa').id, phone: '58001234', amount: 10 }); assert.strictEqual(push.status, 'pending');
  await new Promise(r => setTimeout(r, 30));
  const pst = await api('POST', '/vas/payments/status', { method_id: M('M-Pesa').id, provider_ref: push.provider_ref }); assert.strictEqual(pst.status, 'success'); ok('mobile money push approved');

  // purchasing
  const supp = (await api('GET', '/partners?is_supplier=1'))[0];
  const beforeQty = (await api('GET', `/products/${P('Coca-Cola').id}`)).stock_qty;
  const po = await api('POST', '/purchases', { supplier_id: supp.id, lines: [{ product_id: P('Coca-Cola').id, qty: 24, unit_cost: 7.5, tax_rate: 15 }, { description: 'Delivery fee', qty: 1, unit_cost: 50, tax_rate: 15 }] });
  await api('POST', `/purchases/${po.id}/confirm`);
  await api('POST', `/purchases/${po.id}/receive`, {});
  const afterQty = (await api('GET', `/products/${P('Coca-Cola').id}`)).stock_qty;
  assert.strictEqual(afterQty - beforeQty, 24); ok('PO received, stock +24');
  const bill = await api('POST', `/purchases/${po.id}/bill`);
  await api('POST', `/invoices/${bill.id}/post`);
  const bd = await api('GET', `/invoices/${bill.id}`); assert.strictEqual(bd.total, round(24 * 7.5 * 1.15 + 57.5)); ok('bill posted ' + bd.number + ' total ' + bd.total);
  await api('POST', `/invoices/${bill.id}/payments`, { method_id: M('Card').id, amount: bd.total }); ok('bill paid');

  // customer invoice
  const inv = await api('POST', '/invoices', { kind: 'customer_invoice', partner_id: cust.id, lines: [{ product_id: P('Maize Meal').id, qty: 10, unit_price: 65, tax_rate: 15 }] });
  await api('POST', `/invoices/${inv.id}/post`);
  await api('POST', `/invoices/${inv.id}/payments`, { method_id: M('Cash').id, amount: 300 });
  const id2 = await api('GET', `/invoices/${inv.id}`); assert.strictEqual(id2.status, 'partial'); ok('customer invoice ' + id2.number + ' partially paid');
  const aged = await api('GET', '/reports/aged'); assert(aged.length); ok('aged receivables');

  await api('POST', '/expenses', { amount: 115, tax_rate: 15, account_code: '6300', method_id: M('Cash').id, description: 'Electricity bill' }); ok('expense recorded');
  await api('POST', '/inventory/adjust', { lines: [{ product_id: P('Savanna').id, counted_qty: 45 }], reason: 'Count' }); ok('stock adjusted');

  // accounting integrity
  const tb = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31');
  assert.strictEqual(tb.debit, tb.credit); ok(`trial balance balanced: ${tb.debit}`);
  const bs2 = await api('GET', '/reports/bs');
  assert(Math.abs(bs2.total_assets - bs2.total_liabilities - bs2.total_equity) < 0.01); ok(`balance sheet balances: assets ${bs2.total_assets}`);
  const pl = await api('GET', '/reports/pl'); ok(`P&L today: income ${pl.total_income}, expense ${pl.total_expense}, profit ${pl.net_profit}`);
  const vat = await api('GET', '/reports/vat'); ok(`VAT: output ${vat.output_vat}, input ${vat.input_vat}, net ${vat.net_payable}`);

  // close session
  const summ = await api('GET', `/pos/sessions/${sess.id}`);
  const closed = await api('POST', `/pos/sessions/${sess.id}/close`, { counted_cash: summ.expected_cash_now - 5 });
  assert.strictEqual(closed.difference, -5); ok(`session closed, expected ${summ.expected_cash_now}, short 5`);
  const tb2 = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tb2.debit, tb2.credit); ok('still balanced after cash short');

  const dash = await api('GET', '/dashboard'); ok(`dashboard: today ${dash.today.sales.total} over ${dash.today.sales.orders} orders`);
  const html = await api('GET', '/reports/eod'); assert(html.includes('End of Day')); ok('EOD html report generated');

  if (smtpPort) {
    await api('PUT', '/settings/email', { smtp_host: '127.0.0.1', smtp_port: smtpPort, smtp_secure: false, from_address: 'erp@test.local', recipients: 'owner@test.local, manager@test.local', eod_enabled: true, eod_time: '21:00' });
    const sent = await api('POST', '/email/eod', {});
    assert.strictEqual(sent.recipients.length, 2);
    await new Promise(r => setTimeout(r, 200));
    assert(mails.length && mails[0].includes('End of Day')); ok('EOD email delivered to ' + sent.recipients.join(', '));
  }

  // ================= SALES RECONCILIATION =================
  const todayStr = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  // a second M-Pesa sale re-using a reference → should be flagged as duplicate
  await api('POST', '/pos/checkout', { session_id: bs.id, lines: [{ product_id: P('Still Water').id, qty: 1 }], payments: [{ method_id: M('M-Pesa').id, amount: 12, reference: 'QK7H2X9' }] });
  let rc = await api('GET', `/recon/${todayStr}`);
  assert.strictEqual(rc.status, 'not_started');
  const L = n => rc.lines.find(l => l.name === n);
  assert.strictEqual(L('Cash').already_posted, -5); assert.strictEqual(L('Cash').suggested_actual, round(L('Cash').expected - 5));
  assert(!rc.lines.some(l => l.kind === 'account')); assert(rc.account_charges.amount > 0);
  ok(`recon computed: cash expected ${L('Cash').expected} (session short -5 already posted), card ${L('Card').expected}, M-Pesa ${L('M-Pesa').expected}`);
  const tx = await api('GET', `/recon/${todayStr}/transactions?method_id=${M('M-Pesa').id}`);
  assert(tx.filter(t => t.reference === 'QK7H2X9').every(t => t.duplicate_count === 2)); ok('duplicate mobile-money reference flagged');
  const inputs = rc.lines.map(l => ({ method_id: l.method_id, actual: l.name === 'Card' ? round(l.expected - 10) : l.name === 'Cash' ? l.suggested_actual : l.expected, note: l.name === 'Card' ? 'bank charges' : '' }));
  rc = await api('PUT', `/recon/${todayStr}`, { lines: inputs, notes: 'Checked statements' });
  assert.strictEqual(rc.status, 'draft'); ok('recon saved as draft, variance ' + rc.variance_total);
  await api('POST', '/users', { name: 'Ann Accountant', username: 'ann', password: 'ann12345', role: 'accountant' });
  const adminTok = token;
  token = (await api('POST', '/login', { username: 'ann', password: 'ann12345' })).token;
  rc = await api('POST', `/recon/${todayStr}/submit`, { lines: inputs });
  assert.strictEqual(rc.status, 'submitted'); ok('accountant submitted recon');
  await api('POST', `/recon/${todayStr}/approve`, {}, true); ok('preparer cannot approve own recon');
  await api('PUT', `/recon/${todayStr}`, { lines: inputs }, true); ok('submitted recon is locked');
  token = adminTok;
  rc = await api('POST', `/recon/${todayStr}/approve`, { notes: 'OK' });
  assert.strictEqual(rc.status, 'approved'); assert(rc.recon.adjust_entry_id);
  const je = await api('GET', `/journal/${rc.recon.adjust_entry_id}`);
  const short = je.lines.find(l => l.code === '6900'); assert.strictEqual(short.debit, 10);
  assert(!je.lines.some(l => l.code === '1000')); ok('approved: card short 10 posted to 6900, cash not double-posted');
  let tb3 = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tb3.debit, tb3.credit); ok('trial balance balanced after recon');
  const rlist = await api('GET', '/recon?days=7'); assert(rlist.find(r => r.date === todayStr && r.status === 'approved')); ok('recon list shows approved day');
  rc = await api('POST', `/recon/${todayStr}/reopen`); assert.strictEqual(rc.status, 'draft');
  tb3 = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tb3.debit, tb3.credit);
  const acc6900 = (await api('GET', '/accounts')).find(a => a.code === '6900'); assert.strictEqual(acc6900.balance, 5); ok('reopen reversed the adjustment (6900 back to session short of 5)');
  rc = await api('POST', `/recon/${todayStr}/submit`, { lines: inputs }); rc = await api('POST', `/recon/${todayStr}/approve`, {}); ok('re-approved');

  // ================= CRM =================
  const bday = new Date(Date.now() + 3 * 86400000); const bdStr = `1990-${String(bday.getMonth() + 1).padStart(2, "0")}-${String(bday.getDate()).padStart(2, "0")}`;
  await api('PUT', `/partners/${cust.id}`, { tags: 'vip, regular', birthday: bdStr, contact_person: 'Thabo' });
  const clist = await api('GET', '/crm/customers?sort=spent');
  assert.strictEqual(clist[0].id, cust.id); ok(`CRM customers sorted by spend: top ${clist[0].name} ${clist[0].total_spent}`);
  assert((await api('GET', '/crm/customers?tag=vip')).length === 1); ok('tag filter');
  const c360 = await api('GET', `/crm/customers/${cust.id}`);
  assert.strictEqual(c360.monthly.length, 12); assert(c360.favourites.some(f => f.name.startsWith('Dishwashing')));
  assert(c360.stats.total_spent > 700 && c360.stats.balance > 0); ok(`customer 360: spent ${c360.stats.total_spent}, balance ${c360.stats.balance}, ${c360.favourites.length} favourites`);
  const yest = new Date(Date.now() - 86400000).toISOString().slice(0, 16);
  const task = await api('POST', '/crm/activities', { partner_id: cust.id, type: 'call', subject: 'Follow up on overdue invoice', due_at: yest });
  await api('POST', '/crm/activities', { partner_id: cust.id, type: 'note', subject: 'Prefers EcoCash' });
  let sum = await api('GET', '/crm/summary');
  assert.strictEqual(sum.overdue, 1); assert(sum.birthdays.some(b => b.id === cust.id)); ok('overdue follow-up and upcoming birthday detected');
  assert.strictEqual((await api('GET', '/dashboard')).crm.overdue, 1);
  await api('PUT', `/crm/activities/${task.id}`, { done: true });
  sum = await api('GET', '/crm/summary'); assert.strictEqual(sum.overdue, 0); ok('activity completed');
  if (smtpPort) {
    const before = mails.length;
    await api('POST', `/crm/customers/${cust.id}/email`, { subject: 'Your statement', body: 'Hi Thabo, please find...' });
    await new Promise(r => setTimeout(r, 200)); assert(mails.length === before + 1);
    assert((await api('GET', `/crm/customers/${cust.id}`)).activities.some(a => a.type === 'email')); ok('email sent to customer & logged');
  }

  // ================= COMPANY LOGO =================
  const png = 'data:image/png;base64,' + require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'build', 'icon.png')).toString('base64');
  await api('PUT', '/settings-logo', { data_url: 'data:image/svg+xml;base64,PHN2Zz4=' }, true); ok('non PNG/JPEG logo rejected');
  await api('PUT', '/settings-logo', { data_url: 'data:image/png;base64,' + Buffer.from('not an image').toString('base64') }, true); ok('fake PNG rejected');
  const up = await api('PUT', '/settings-logo', { data_url: png }); assert(up.version);
  const comp = await api('GET', '/company'); assert.strictEqual(comp.logo_version, up.version);
  const lr = await fetch(base + '/api/company/logo'); assert.strictEqual(lr.headers.get('content-type'), 'image/png'); assert((await lr.arrayBuffer()).byteLength > 1000);
  assert((await api('GET', '/pos/catalog')).company.logo_version === up.version); ok('logo uploaded, served publicly and announced to tills');
  if (smtpPort) {
    const before = mails.length; await api('POST', '/email/eod', {}); await new Promise(r => setTimeout(r, 200));
    assert(mails[before].includes('cid:company-logo') && mails[before].includes('Content-ID: <company-logo>')); ok('EOD email carries the logo inline');
  }

  // ================= HR & PAYROLL (Lesotho PAYE) =================
  {
  const calc = async (t, period = '2026-11') => (await api('GET', `/hrm/paye-calc?taxable=${t}&period=${period}`)).paye;
  assert.strictEqual(await calc(5100), 0); assert.strictEqual(await calc(6480), 276); assert.strictEqual(await calc(10000), 1332);
  ok('PAYE matches RSL 2026/27 guide examples (5,100→0, 6,480→276, 10,000→1,332)');
  assert.strictEqual(await calc(10000, '2026-03'), round(6170 * 0.2 + 3830 * 0.3 - 970)); ok('2025/26 table used for March 2026');
  const depts = await api('GET', '/hrm/departments'); assert(depts.length >= 5);
  const e1 = await api('POST', '/hrm/employees', { first_name: 'Palesa', last_name: 'Mokoena', department_id: depts[0].id, job_title: 'Cashier', basic_salary: 8000, hire_date: '2025-01-10', pay_method: 'bank', id_number: '0123456789', tin: 'TIN-1' });
  const e2 = await api('POST', '/hrm/employees', { first_name: 'Teboho', last_name: 'Ralebitso', job_title: 'Chef', basic_salary: 12000, hire_date: '2026-11-16', pay_method: 'mobile_money', mobile_money_number: '58001111' });
  const e3 = await api('POST', '/hrm/employees', { first_name: 'Lineo', last_name: 'Sello', job_title: 'Waiter', basic_salary: 4500, hire_date: '2024-05-01', pay_method: 'cash', paye_applies: 1 });
  await api('POST', `/hrm/employees/${e1.id}/pay-items`, { kind: 'earning', name: 'Transport allowance', amount: 500, taxable: 1 });
  await api('POST', `/hrm/employees/${e1.id}/pay-items`, { kind: 'deduction', name: 'Pension fund', amount: 400, pre_tax: 1 });
  await api('POST', `/hrm/employees/${e1.id}/pay-items`, { kind: 'deduction', name: 'Staff loan', amount: 300, pre_tax: 0 });
  const emp1 = await api('GET', `/hrm/employees/${e1.id}`); assert.strictEqual(emp1.pay_preview.taxable, 8100);
  ok(`employees created; Palesa preview gross ${emp1.pay_preview.gross}, PAYE ${emp1.pay_preview.paye}, net ${emp1.pay_preview.net}`);
  const lt = await api('GET', '/hrm/leave-types');
  const lv = await api('POST', '/hrm/leave', { employee_id: e1.id, leave_type_id: lt[0].id, start_date: '2026-11-02', end_date: '2026-11-06' });
  assert.strictEqual(lv.days, 5);
  await api('POST', '/hrm/leave', { employee_id: e1.id, leave_type_id: lt[0].id, start_date: '2026-11-04', end_date: '2026-11-05' }, true); ok('overlapping leave rejected');
  await api('POST', `/hrm/leave/${lv.id}/approve`, {});
  const lbal = (await api("GET", `/hrm/employees/${e1.id}`)).leave_balances.find(b => b.id === lt[0].id); assert.strictEqual(Number(lbal.balance), 7); ok('leave approved, balance 12 → 7 days');
  const run = await api('POST', '/hrm/payroll', { period: '2026-11', pay_date: '2026-11-28' });
  await api('POST', `/hrm/payroll/${run.id}/adjustments`, { employee_id: e3.id, kind: 'earning', name: 'Overtime', amount: 600, taxable: 1 });
  let pr = await api('GET', `/hrm/payroll/${run.id}`);
  const S = n => pr.payslips.find(p => p.name.startsWith(n));
  // Palesa: gross 8500, taxable 8500-400 = 8100 → 6480*.2 + 1620*.3 - 1020 = 762
  assert.strictEqual(S('Palesa').gross, 8500); assert.strictEqual(S('Palesa').taxable_income, 8100); assert.strictEqual(S('Palesa').paye, 762); assert.strictEqual(S('Palesa').net, 8500 - 762 - 700);
  // Teboho joined 16 Nov: 15/30 of 12000 = 6000 → 1200-1020 = 180
  assert.strictEqual(S('Teboho').gross, 6000); assert.strictEqual(S('Teboho').paye, 180);
  // Lineo 4500 + 600 overtime = 5100 → 0
  assert.strictEqual(S('Lineo').paye, 0);
  ok(`payroll ${pr.period}: ${pr.employees} payslips, gross ${pr.gross_total}, PAYE ${pr.paye_total}, net ${pr.net_total} (pro-rata joiner, pension pre-tax, overtime)`);
  await api('PUT', `/hrm/payroll/${run.id}`, { paye_enabled: false }); pr = await api('GET', `/hrm/payroll/${run.id}`);
  assert.strictEqual(pr.paye_total, 0); ok('PAYE switched off for the run → no PAYE');
  await api('PUT', `/hrm/payroll/${run.id}`, { paye_enabled: true }); pr = await api('GET', `/hrm/payroll/${run.id}`); assert.strictEqual(pr.paye_total, 942);
  await api('POST', `/hrm/payroll/${run.id}/approve`);
  await api('POST', `/hrm/payroll/${run.id}/adjustments`, { employee_id: e3.id, kind: 'earning', name: 'x', amount: 1 }, true); ok('approved run is locked');
  await api('POST', `/hrm/payroll/${run.id}/pay`, {});
  let acc = await api('GET', '/accounts'); const A = c => acc.find(a => a.code === c).balance;
  assert.strictEqual(A('2200'), 942); assert.strictEqual(A('2300'), 0); assert.strictEqual(A('2210'), 700);
  ok('payroll posted: PAYE payable 942, deductions payable 700, net salaries cleared');
  const rep = await api('GET', '/hrm/paye-report?period=2026-11'); assert.strictEqual(rep.totals.paye, 942); assert.strictEqual(rep.due_date, '2026-12-15'); ok('PAYE return report, due 15 Dec');
  await api('POST', '/hrm/paye-remit', { period: '2026-11', amount: 942 }); acc = await api('GET', '/accounts'); assert.strictEqual(A('2200'), 0); ok('PAYE remitted to RSL');
  const tbh = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbh.debit, tbh.credit); ok('books balance after payroll');
  await api('PUT', '/hrm/settings', { enabled: false });
  await api('GET', '/hrm/employees', null, true); assert.strictEqual((await api('GET', '/hrm/status')).enabled, false); ok('HR module switched off → HR screens blocked');
  await api('PUT', '/hrm/settings', { enabled: true, paye_enabled: false });
  const run2 = await api('POST', '/hrm/payroll', { period: '2026-12' }); assert.strictEqual((await api('GET', `/hrm/payroll/${run2.id}`)).paye_total, 0); ok('company-wide PAYE off → new runs without PAYE');
  await api('PUT', '/hrm/settings', { paye_enabled: true });

  }
  // ================= RECEIPT QR / WALLETS / PAY-BY-QR =================
  {
    const so = await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 0 });
    const sale = await api('POST', '/pos/checkout', { session_id: so.id, partner_id: cust.id, lines: [{ product_id: P('White Bread').id, qty: 2 }], payments: [{ method_id: M('Cash').id, amount: 50 }] });
    assert(sale.order.receipt_url && /\/r\/[A-Za-z0-9_-]{24}$/.test(sale.order.receipt_url) && sale.order.receipt_qr_svg.startsWith('<svg')); ok('paid receipt carries a QR to ' + sale.order.receipt_url.replace(/[^/]+$/, '…'));
    const tokenPath = new URL(sale.order.receipt_url).pathname;
    let page = await (await fetch(base + tokenPath)).text(); assert(page.includes(sale.number) && page.includes('White Bread')); ok('public digital receipt page opens without login');
    assert.strictEqual((await fetch(base + '/r/AAAAAAAAAAAAAAAAAAAAAAAA')).status, 404); ok('unknown receipt token → 404');
    const { generateKeyPairSync, createVerify } = require('crypto');
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await api('PUT', '/vas/plugins/google-wallet', { enabled: true, values: { issuer_id: '3388000000012345678', service_account_email: 'wallet@shop.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) } });
    await api('PUT', '/vas/plugins/samsung-wallet', { enabled: true, values: { card_id: 'card123', certificate_id: 'AB12' } });
    page = await (await fetch(base + tokenPath)).text();
    const gl = page.match(/https:\/\/pay\.google\.com\/gp\/v\/save\/([\w-]+\.[\w-]+\.[\w-]+)/); assert(gl);
    const [h, pl, sg] = gl[1].split('.'); assert(createVerify('RSA-SHA256').update(`${h}.${pl}`).verify(publicKey, Buffer.from(sg, 'base64url')));
    const claims = JSON.parse(Buffer.from(pl, 'base64url')); assert.strictEqual(claims.typ, 'savetowallet'); assert.strictEqual(claims.payload.genericObjects[0].barcode.value, sale.order.receipt_url);
    ok('Google Wallet button: valid RS256 save-to-wallet JWT with receipt QR');
    assert(page.includes('https://a.swallet.link/atw/v3/AB12/card123#Clip?pdata=')); ok('Samsung Wallet button link built from Partner Portal IDs');
    await api('PUT', `/payment-methods/${M('M-Pesa').id}`, { qr_payload: 'MPESA|TILL=123456|AMT={amount}|REF={reference}', qr_label: 'Scan to pay with M-Pesa – till 123456' });
    const tabo = await api('POST', '/pos/orders', { session_id: so.id, tab_name: 'QR test', lines: [{ product_id: P('Coca-Cola').id, qty: 2 }] });
    const bill = await api('GET', `/pos/orders/${tabo.id}/bill`);
    assert(bill.qrs.length === 1 && bill.qrs[0].payload === `MPESA|TILL=123456|AMT=30.00|REF=BILL${tabo.id}`); ok('bill shows M-Pesa pay-by-QR with amount & reference');
    const inv2 = await api('POST', '/invoices', { kind: 'customer_invoice', partner_id: cust.id, lines: [{ description: 'Catering', qty: 1, unit_price: 100, tax_rate: 15 }] });
    await api('POST', `/invoices/${inv2.id}/post`); const iq = await api('GET', `/invoices/${inv2.id}/pay-qr`);
    assert(iq[0].payload.includes('AMT=115.00')); ok('invoice pay-by-QR for amount due');
    await api('PUT', '/settings-qr', { receipt_qr: false }); const s2 = await api('POST', '/pos/checkout', { session_id: so.id, lines: [{ product_id: P('White Bread').id, qty: 1 }], payments: [{ method_id: M('Cash').id, amount: 18 }] });
    assert(!s2.order.receipt_qr_svg); await api('PUT', '/settings-qr', { receipt_qr: true }); ok('receipt QR can be switched off');
    await api('PUT', '/settings-qr', { base_url: 'https://receipts.example.co.ls/' }); const s3 = await api('GET', `/pos/orders/${sale.order_id}`);
    assert(s3.receipt_url.startsWith('https://receipts.example.co.ls/r/')); await api('PUT', '/settings-qr', { base_url: '' }); ok('public receipt address configurable');
    await api('POST', `/pos/orders/${tabo.id}/void`, { reason: 'test' });
  }

  // ================= BUTCHERY =================
  {
    await api('GET', '/butchery/templates', null, true); ok('butchery endpoints blocked while mode is off');
    await api('PUT', '/butchery/settings', { enabled: true, barcode_value_type: 'price' });
    const cats = await api('GET', '/categories');
    const mk = (name, price, cost, extra = {}) => api('POST', '/products', { name, type: 'stock', uom: 'kg', price, cost, tax_id: cats.length && undefined, sold_by_weight: 1, track_batches: 1, shelf_life_days: 5, ...extra });
    const taxes = await api('GET', '/taxes');
    const vat = taxes[0].id;
    const carcass = await mk('Beef carcass (side)', 0, 70, { tax_id: vat, sold_by_weight: 0, pos_visible: 0, shelf_life_days: 10, is_carcass: 1 });
    const rump = await mk('Rump steak', 160, 0, { tax_id: vat, plu: '1001' });
    const mince = await mk('Beef mince', 95, 0, { tax_id: vat, plu: '1002' });
    const stew = await mk('Stewing beef', 85, 0, { tax_id: vat, plu: '1003' });
    const bones = await mk('Soup bones', 15, 0, { tax_id: vat, plu: '1004', shelf_life_days: 3 });
    const supp = (await api('GET', '/partners?is_supplier=1'))[0];
    const po2 = await api('POST', '/purchases', { supplier_id: supp.id, lines: [{ product_id: carcass.id, qty: 100, unit_cost: 70, tax_rate: 0 }] });
    await api('POST', `/purchases/${po2.id}/confirm`);
    const pod = await api('GET', `/purchases/${po2.id}`);
    await api('POST', `/purchases/${po2.id}/receive`, { lines: [{ line_id: pod.lines[0].id, qty: 100, batch_no: 'ABT-2211', expiry_date: '2026-11-20' }] });
    let bs = await api('GET', `/butchery/batches?product_id=${carcass.id}`); assert(bs.length === 1 && bs[0].batch_no === 'ABT-2211' && Number(bs[0].qty_remaining) === 100); ok('carcass received into batch ABT-2211 (100 kg)');
    const tpl = await api('POST', '/butchery/templates', { name: 'Beef side – standard', source_product_id: carcass.id, lines: [
      { product_id: rump.id, yield_pct: 15 }, { product_id: mince.id, yield_pct: 30 }, { product_id: stew.id, yield_pct: 25 }, { product_id: bones.id, yield_pct: 15 }, { name: 'Fat & trim', yield_pct: 15, is_waste: 1 }] });
    await api('POST', '/butchery/templates', { name: 'bad', source_product_id: carcass.id, lines: [{ product_id: rump.id, yield_pct: 80 }, { product_id: mince.id, yield_pct: 30 }] }, true); ok('cutting template saved; >100% yield rejected');
    await api('POST', '/butchery/breakdowns', { source_product_id: carcass.id, source_qty: 150, lines: [{ product_id: rump.id, actual_qty: 10 }] }, true); ok('cannot cut more than is in stock');
    const brk = await api('POST', '/butchery/breakdowns', { template_id: tpl.id, source_product_id: carcass.id, source_qty: 100, source_batch_id: bs[0].id, lines: [
      { product_id: rump.id, expected_qty: 15, actual_qty: 14.5 }, { product_id: mince.id, expected_qty: 30, actual_qty: 31 }, { product_id: stew.id, expected_qty: 25, actual_qty: 24 },
      { product_id: bones.id, expected_qty: 15, actual_qty: 16 }, { name: 'Fat & trim', is_waste: 1, expected_qty: 15, actual_qty: 13 }] });
    const bd = await api('GET', `/butchery/breakdowns/${brk.id}`);
    assert.strictEqual(bd.source_cost_total, 7000); assert.strictEqual(Number(bd.waste_qty), 14.5);
    const costSum = bd.lines.reduce((s2, l) => s2 + Number(l.cost_total), 0); assert(Math.abs(costSum - 7000) < 0.01);
    const rl = bd.lines.find(l => l.product_id === rump.id), bl = bd.lines.find(l => l.product_id === bones.id);
    assert(Number(rl.unit_cost) > Number(bl.unit_cost) * 5); ok(`breakdown ${bd.number}: yield ${bd.output_qty_total} kg / 100 kg, cost 7000 split by sale value (rump ${round(rl.unit_cost)}/kg vs bones ${round(bl.unit_cost)}/kg)`);
    assert.strictEqual(Number((await api('GET', `/products/${carcass.id}`)).stock_qty), 0); assert.strictEqual(Number((await api('GET', `/products/${mince.id}`)).stock_qty), 31);
    bs = await api('GET', `/butchery/batches?product_id=${rump.id}`); assert(bs.length === 1 && bs[0].expiry_date); ok('cuts in stock with their own batches & sell-by dates');
    // till: price-embedded label (rump 1.235 kg = 197.60) and a weighed sale
    const so = await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 0 });
    const s1 = await api('POST', '/pos/checkout', { session_id: so.id, lines: [{ product_id: rump.id, qty: 1.235, label_total: 197.60 }, { product_id: mince.id, qty: 0.75 }], payments: [{ method_id: M('Cash').id, amount: 300 }] });
    assert.strictEqual(s1.order.total, round(197.60 + 71.25)); ok(`weighed sale: 1.235 kg rump (label M197.60) + 0.75 kg mince = ${s1.order.total}`);
    await api('POST', '/pos/checkout', { session_id: so.id, lines: [{ product_id: rump.id, qty: 1.235, label_total: 250 }], payments: [{ method_id: M('Cash').id, amount: 250 }] }, true); ok('tampered label price rejected');
    bs = await api('GET', `/butchery/batches?product_id=${rump.id}`); assert.strictEqual(Number(bs[0].qty_remaining), 13.265); ok('sale consumed the rump batch (FEFO)');
    // waste
    const w = await api('POST', '/butchery/waste', { lines: [{ product_id: mince.id, qty: 2, reason: 'Spoilage', note: 'fridge 3 warm' }, { product_id: stew.id, qty: 0.5, reason: 'Trimming' }] });
    assert(w.value > 0);
    const wr = await api('GET', '/butchery/waste-report');
    assert(wr.by_reason.find(x => x.reason === 'Spoilage').qty === 2 && wr.breakdown_loss_kg === 14.5); ok(`waste written off (M ${w.value}), report by reason; carcass loss 14.5 kg`);
    let acc5 = (await api('GET', '/accounts')).find(a => a.code === '5150'); assert.strictEqual(acc5.balance, w.value);
    // expiry
    const mb = (await api('GET', `/butchery/batches?product_id=${bones.id}`))[0];
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    await api('PUT', `/butchery/batches/${mb.id}`, { expiry_date: tomorrow });
    const exp = await api('GET', '/butchery/batches?status=expiring'); assert(exp.some(b => b.id === mb.id));
    assert((await api('GET', '/dashboard')).expiry.expiring >= 1); ok('batch expiring tomorrow flagged on dashboard');
    await api('POST', `/butchery/batches/${mb.id}/write-off`, { reason: 'Expired' });
    assert.strictEqual(Number((await api('GET', `/butchery/batches/${mb.id}`)).qty_remaining), 0); ok('expired batch written off');
    const trace = await api('GET', `/butchery/batches/${(await api('GET', `/butchery/batches?status=all&product_id=${rump.id}`))[0].id}`); assert(trace.moves.length >= 2); ok('batch trace shows breakdown in and sale out');
    // ---- carcass traceability + production (boerewors) ----
    const abt = (await api('GET', `/butchery/batches?status=all&product_id=${carcass.id}`))[0];
    const fat = await mk('Pork back fat', 0, 40, { tax_id: vat, sold_by_weight: 0, track_batches: 0, pos_visible: 0, opening_qty: 5 });
    const casing = await mk('Sausage casings (hog)', 0, 120, { tax_id: vat, sold_by_weight: 0, track_batches: 0, pos_visible: 0, opening_qty: 2 });
    const spice = await mk('Boerewors spice', 0, 90, { tax_id: vat, sold_by_weight: 0, track_batches: 0, pos_visible: 0, opening_qty: 3 });
    const wors = await mk('Boerewors', 110, 0, { tax_id: vat, plu: '1010', shelf_life_days: 4 });
    const rec = await api('POST', '/butchery/recipes', { name: 'Traditional boerewors', output_product_id: wors.id, output_qty: 10, lines: [
      { product_id: mince.id, kind: 'meat', qty: 7 }, { product_id: fat.id, kind: 'fat', qty: 1.5 }, { name: 'Water', kind: 'water', qty: 1.1 }, { product_id: spice.id, kind: 'spice', qty: 0.3 }, { product_id: casing.id, kind: 'casing', qty: 0.2 }] });
    assert((await api('GET', '/butchery/recipes')).find(r => r.id === rec.id).lines.length === 5); ok('sausage recipe saved: meat, fat, water, spice, casings');
    await api('POST', '/butchery/production', { recipe_id: rec.id, output_product_id: wors.id, output_qty: 13, lines: [{ product_id: mince.id, kind: 'meat', actual_qty: 500 }] }, true); ok('production blocked when an ingredient is short');
    const run = await api('POST', '/butchery/production', { recipe_id: rec.id, output_product_id: wors.id, output_qty: 13.8, run_date: '2026-11-01', lines: [
      { product_id: mince.id, kind: 'meat', planned_qty: 9.8, actual_qty: 10 }, { product_id: fat.id, kind: 'fat', planned_qty: 2.1, actual_qty: 2 }, { name: 'Water', kind: 'water', planned_qty: 1.5, actual_qty: 1.5 },
      { product_id: spice.id, kind: 'spice', planned_qty: 0.42, actual_qty: 0.4 }, { product_id: casing.id, kind: 'casing', planned_qty: 0.28, actual_qty: 0.3 }] });
    const rd = await api('GET', `/butchery/production/${run.id}`);
    const minceCost = rd.lines.find(l => l.product_id === mince.id).cost_total;
    assert.strictEqual(rd.meat_pct, 72.5); assert.strictEqual(Number(rd.cost_total), round(minceCost + 80 + 36 + 36));
    assert.strictEqual(Number((await api('GET', `/products/${wors.id}`)).stock_qty), 13.8);
    ok(`production ${rd.number}: 14.2 kg in → 13.8 kg boerewors, meat content ${rd.meat_pct}%, cost ${rd.cost_total} (${round(rd.cost_total / 13.8)}/kg)`);
    const wb = (await api('GET', `/butchery/batches?product_id=${wors.id}`))[0];
    const org = await api('GET', `/butchery/batches/${wb.id}/origins`);
    const fromCarcass = org.find(o => o.batch_id === abt.id);
    assert(fromCarcass && fromCarcass.depth === 2 && Math.abs(fromCarcass.kg_per_unit - 10 / 13.8) < 0.0001); ok(`boerewors batch traced back to carcass ${abt.batch_no} (${round(fromCarcass.kg_per_unit * 1000)} g of carcass per kg)`);
    await api('POST', '/pos/checkout', { session_id: so.id, lines: [{ product_id: wors.id, qty: 1.38 }], payments: [{ method_id: M('Cash').id, amount: 200 }] });
    const L = await api('GET', `/butchery/trace/${abt.id}`);
    // sold: 1.235 rump + 0.75 mince + 1.38 × 10/13.8 = 1 kg of carcass in the boerewors
    assert(Math.abs(L.totals.sold - 2.985) < 0.002, 'sold ' + L.totals.sold);
    assert(Math.abs(L.totals.loss - 14.5) < 0.002, 'loss ' + L.totals.loss);
    assert(Math.abs(L.totals.waste - 18.5) < 0.002, 'waste ' + L.totals.waste);
    assert(Math.abs(L.unaccounted) < 0.01, 'unaccounted ' + L.unaccounted);
    const minceNode = L.tree.children.find(n => n.product === 'Beef mince');
    assert(minceNode.children[0].product === 'Boerewors' && minceNode.processes.some(p => p.via === 'production'));
    ok(`carcass ${abt.batch_no}: 100 kg = sold ${L.totals.sold} + waste ${L.totals.waste} + bone/fat loss ${L.totals.loss} + in stock ${L.totals.in_stock} (unaccounted ${L.unaccounted} kg)`);
    // carcasses received one by one, each weighed with its own tag
    const po3 = await api('POST', '/purchases', { supplier_id: supp.id, lines: [{ product_id: carcass.id, qty: 120.5, unit_cost: 70, tax_rate: 0 }] });
    await api('POST', `/purchases/${po3.id}/confirm`);
    const p3 = await api('GET', `/purchases/${po3.id}`);
    await api('POST', `/purchases/${po3.id}/receive`, { lines: [{ line_id: p3.lines[0].id, qty: 120.5, pieces: [{ qty: 62.4, batch_no: 'TAG-1' }, { qty: 50 }] }] }, true);
    await api('POST', `/purchases/${po3.id}/receive`, { lines: [{ line_id: p3.lines[0].id, qty: 120.5, pieces: [{ qty: 62.4, batch_no: 'TAG-1' }, { qty: 58.1, batch_no: 'TAG-2' }] }] });
    const tags = (await api('GET', `/butchery/batches?product_id=${carcass.id}`)).map(b => b.batch_no + ':' + Number(b.qty_in)).sort();
    assert.deepStrictEqual(tags, ['TAG-1:62.4', 'TAG-2:58.1']); ok('two carcasses received individually as TAG-1 (62.4 kg) and TAG-2 (58.1 kg); wrong total rejected');
    const cl = await api('GET', '/butchery/carcasses?status=all');
    assert(cl.some(c => c.batch_no === 'ABT-2211') && cl.some(c => c.batch_no === 'TAG-2')); ok('carcass register lists every carcass with % accounted');
    // ---- other animals: starter templates, live weight & dressing %, report by animal ----
    const st0 = await api('GET', '/butchery/starters'); assert.strictEqual(st0.length, 6);
    const inst = await api('POST', '/butchery/starters', { species: ['pork', 'lamb'] });
    assert(inst[0].products_created === 9 && inst[1].products_created === 10);
    assert.strictEqual((await api('POST', '/butchery/starters', { species: ['pork'] }))[0].products_created, 0);
    const porkTpl = (await api('GET', '/butchery/templates')).find(t => t.name === 'Pork carcass – starter');
    assert(porkTpl && porkTpl.lines.length === 9); ok('starter templates for pork & lamb: carcass, cuts (with PLUs) and yields created once');
    const allP = await api('GET', '/products'); const PP = n => allP.find(x => x.name === n);
    const porkC = PP('Pork carcass'); assert(porkC.is_carcass && porkC.species === 'pork' && PP('Pork belly').plu === '2103');
    await api('PUT', `/products/${PP('Pork belly').id}`, { price: 120 }); await api('PUT', `/products/${PP('Pork loin chops').id}`, { price: 140 });
    const po4 = await api('POST', '/purchases', { supplier_id: supp.id, lines: [{ product_id: porkC.id, qty: 156, unit_cost: 45, tax_rate: 0 }] });
    await api('POST', `/purchases/${po4.id}/confirm`);
    const p4 = await api('GET', `/purchases/${po4.id}`);
    await api('POST', `/purchases/${po4.id}/receive`, { lines: [{ line_id: p4.lines[0].id, qty: 156, pieces: [{ qty: 78, batch_no: 'PIG-01', live_weight: 70 }, { qty: 78, batch_no: 'PIG-02' }] }] }, true);
    await api('POST', `/purchases/${po4.id}/receive`, { lines: [{ line_id: p4.lines[0].id, qty: 156, pieces: [{ qty: 78, batch_no: 'PIG-01', live_weight: 104 }, { qty: 78, batch_no: 'PIG-02', live_weight: 100 }] }] });
    const pigs = await api('GET', '/butchery/carcasses?status=all&species=pork');
    assert(pigs.length === 2 && pigs.every(x => x.species === 'pork') && pigs.find(x => x.batch_no === 'PIG-01').dressing_pct === 75);
    ok('pigs received with live weights: PIG-01 78 kg from 104 kg live = 75% dressing; live < carcass rejected');
    const pig1 = pigs.find(x => x.batch_no === 'PIG-01');
    const pbk = await api('POST', '/butchery/breakdowns', { template_id: porkTpl.id, source_product_id: porkC.id, source_qty: 78, source_batch_id: pig1.id,
      lines: porkTpl.lines.map(l => ({ product_id: l.product_id, name: l.name, is_waste: l.is_waste, expected_qty: 78 * l.yield_pct / 100, actual_qty: Math.round(78 * l.yield_pct / 100 * 1000) / 1000 })) });
    await api('POST', '/pos/checkout', { session_id: so.id, lines: [{ product_id: PP('Pork belly').id, qty: 2 }], payments: [{ method_id: M('Cash').id, amount: 240 }] });
    const sr = await api('GET', '/butchery/species-report?from=2000-01-01&to=2999-12-31');
    const pr = sr.rows.find(x => x.species === 'pork');
    assert(pr.carcasses === 2 && pr.dressing_pct === 76.5 && pr.yield_pct === 84 && pr.sold_kg === 2 && pr.sales_net > 200 && pr.gross_margin > 0, JSON.stringify(pr));
    // most pork cuts have no price yet → cost shared by weight: 78 kg × 45 / 65.52 kg of cuts = 53.57/kg
    assert(pbk.cost_split === 'weight' && pbk.warning.includes('Pork leg / gammon') && Math.abs(pr.cogs - 107.14) < 0.02, pbk.warning + ' ' + pr.cogs);
    ok('cuts without a price share the carcass cost by weight (with a warning)');
    ok(`report by animal – pork: 2 carcasses, dressing ${pr.dressing_pct}%, cutting yield ${pr.yield_pct}%, sold ${pr.sold_kg} kg (margin ${pr.gross_margin})`);
    // ---- bar: tots poured from bottles, bottle count by weight ----
    const gin = await api('POST', '/products', { name: 'Gin 750ml', type: 'stock', uom: 'Bottle', price: 280, cost: 150, tax_id: vat, bottle_ml: 750, bottle_empty_g: 500, bottle_full_g: 1205, opening_qty: 6 });
    const tot = await api('POST', '/products', { name: 'Gin tot (25ml)', type: 'consumable', uom: 'Tot', price: 23, tax_id: vat, pour_from_id: gin.id, pour_ml: 25 });
    const bsess = await api('POST', '/pos/sessions/open', { terminal_id: bar.id, opening_cash: 0 }).catch(() => so);
    const ts = await api('POST', '/pos/checkout', { session_id: bsess.id, lines: [{ product_id: tot.id, qty: 4 }], payments: [{ method_id: M('Cash').id, amount: 92 }] });
    assert.strictEqual(Number((await api('GET', `/products/${gin.id}`)).stock_qty), 5.8667); assert.strictEqual(Number(ts.order.cost_total), 20);
    ok('4 gin tots (25 ml) took 100 ml (0.1333 bottle) off the gin stock, cost M20');
    const bt = (await api('GET', '/bar/bottles')).find(b => b.id === gin.id);
    assert(bt.density === 0.94 && bt.measures[0].per_bottle === 30 && bt.measures[0].gp_pct > 70); ok(`bottle setup: density ${bt.density} g/ml, 30 tots per bottle, tot GP ${bt.measures[0].gp_pct}%`);
    assert.strictEqual((await api('POST', '/bar/ml-from-weight', { product_id: gin.id, grams: 1000 })).ml, 531.9); ok('open bottle weighing 1000 g holds 531.9 ml');
    const bc = await api('POST', '/bar/counts', { count_date: '2026-11-01', lines: [{ product_id: gin.id, full_bottles: 5, open_weights: [1000] }] });
    let bcd = await api('GET', `/bar/counts/${bc.id}`);
    assert.strictEqual(Number(bcd.lines[0].counted_qty), 5.7092); assert.strictEqual(Number(bcd.lines[0].variance_ml), -118.1);
    const bpost = await api('POST', `/bar/counts/${bc.id}/post`);
    assert.strictEqual(Number((await api('GET', `/products/${gin.id}`)).stock_qty), 5.7092); assert(bpost.loss > 23 && bpost.loss < 24);
    await api('POST', `/bar/counts/${bc.id}/post`, null, true);
    ok(`bar count by weight: 5 full + 531.9 ml open = 5.7092 bottles, 118.1 ml short (M ${bpost.loss}) posted to wastage`);
    const rf = await api('POST', `/pos/orders/${ts.order_id}/refund`, { lines: [{ line_id: ts.order.lines[0].id, qty: 1 }], method_id: M('Cash').id, session_id: bsess.id });
    assert(rf); assert.strictEqual(Number((await api('GET', `/products/${gin.id}`)).stock_qty), 5.7425); ok('refunded tot returned 25 ml to the bottle stock');
    const tbb = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbb.debit, tbb.credit); ok('books balance after butchery operations');
    await api('PUT', '/butchery/settings', { barcode_item_digits: 6 }, true); ok('invalid barcode layout rejected');
  }

  // permissions
  await api('POST', '/users', { name: 'Cashier Kat', username: 'kat', password: 'kat12345', pin: '4321', role: 'cashier' });
  {
    // ---- pricing rules & promotions ----
    const coke = P('Coca-Cola'), bread = P('White Bread');
    const r1 = await api('POST', '/price-rules', { name: 'Cold drinks 10% off', kind: 'percent', value: 10, applies_to: 'category', category_id: coke.category_id });
    await api('POST', '/price-rules', { name: 'Bread 3 for 2', kind: 'multibuy', applies_to: 'product', product_id: bread.id, min_qty: 3, free_qty: 1 });
    await api('POST', '/price-rules', { name: 'bad', kind: 'multibuy', applies_to: 'product', product_id: bread.id, min_qty: 2, free_qty: 2 }, true);
    await api('POST', '/partners', { name: 'Spar Wholesale Client', is_customer: 1, tags: 'vip, wholesale' });
    const ws = (await api('GET', '/partners?q=Spar Wholesale'))[0];
    await api('POST', '/price-rules', { name: 'Wholesale bread', kind: 'fixed_price', value: 15, applies_to: 'product', product_id: bread.id, customer_scope: 'tag', partner_tag: 'wholesale', on_invoice: 1 });
    const hh = new Date(); const t0 = `${String(hh.getHours()).padStart(2, '0')}:00`, t1 = `${String((hh.getHours() + 1) % 24).padStart(2, '0')}:00`;
    await api('POST', '/price-rules', { name: 'Happy hour', kind: 'amount_off', value: 2, applies_to: 'category', category_id: coke.category_id, time_from: t0, time_to: t1 });
    let pc = await api('GET', `/price-check?product_id=${coke.id}&qty=1`); assert(pc.rule && pc.rule.name === 'Happy hour' && pc.discount_pct > 10, JSON.stringify(pc));
    pc = await api('GET', `/price-check?product_id=${bread.id}&qty=3`); assert.strictEqual(pc.rule.name, 'Bread 3 for 2');
    pc = await api('GET', `/price-check?product_id=${bread.id}&qty=1&partner_id=${ws.id}`); assert.strictEqual(pc.unit_after, 15);
    ok('price rules: category %, multi-buy, wholesale customer price, happy hour – best one wins');
    const ps = await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 0 }).catch(() => sess);
    const sale = await api('POST', '/pos/checkout', { session_id: ps.id || sess.id, lines: [{ product_id: bread.id, qty: 3 }], payments: [{ method_id: M('Cash').id, amount: 100 }] });
    assert.strictEqual(sale.order.total, round(bread.price * 2)); assert(sale.order.lines[0].rule_id); ok(`POS applies "3 for 2" automatically: 3 bread = ${sale.order.total}`);
    const ws2 = await api('POST', '/pos/checkout', { session_id: ps.id || sess.id, partner_id: ws.id, lines: [{ product_id: bread.id, qty: 2 }], payments: [{ method_id: M('Cash').id, amount: 30 }] });
    assert.strictEqual(ws2.order.total, 30); ok('wholesale customer pays 15 a loaf at the till');
    await api('PUT', `/price-rules/${r1.id}`, { ...r1, active: 0 });

    // ---- quotation → sales order → invoice ----
    const q = await api('POST', '/sales', { partner_id: ws.id, valid_until: '2099-12-31', lines: [{ product_id: P('Maize Meal').id, description: 'Maize meal 5kg', qty: 10, unit_price: 65.22, discount_pct: 5, tax_rate: 15 }, { description: 'Delivery to Mafeteng', qty: 1, unit_price: 150, tax_rate: 15 }] });
    assert(q.quote_number.startsWith('Q/') && q.status === 'quote' && q.lines.length === 2);
    assert.strictEqual(Number(q.total), round(round(10 * 65.22 * 0.95 * 1.15) + 172.5)); ok(`quotation ${q.quote_number}: total ${q.total} incl. 5% discount and VAT`);
    await api('POST', `/sales/${q.id}/invoice`, {}, true);
    const so = await api('POST', `/sales/${q.id}/confirm`, { customer_ref: 'PO-7781' }); assert(so.number.startsWith('SO/') && so.status === 'confirmed');
    const stockBefore = Number((await api('GET', `/products/${P('Maize Meal').id}`)).stock_qty);
    const iv = await api('POST', `/sales/${q.id}/invoice`, {});
    const inv = await api('GET', `/invoices/${iv.invoice_id}`); assert.strictEqual(Number(inv.total), Number(q.total));
    await api('POST', `/invoices/${iv.invoice_id}/post`);
    assert.strictEqual(Number((await api('GET', `/products/${P('Maize Meal').id}`)).stock_qty), stockBefore - 10);
    assert.strictEqual((await api('GET', `/sales/${q.id}`)).status, 'invoiced');
    ok(`quotation accepted → ${so.number} → invoice ${inv.total}; stock left on posting`);
    const q2 = await api('POST', '/sales', { partner_id: ws.id, valid_until: '2020-01-01', lines: [{ description: 'Catering', qty: 1, unit_price: 1000, tax_rate: 15 }] });
    assert((await api('GET', `/sales/${q2.id}`)).expired); await api('POST', `/sales/${q2.id}/decline`);
    const sm = await api('GET', '/sales/summary'); assert(Number(sm.lost_90) >= 1); ok('expired quotation flagged, declined, summary counts it');

    // ---- bank / M-Pesa statement reconciliation ----
    const stmt = await api('POST', '/bank-statements', { account_code: '1020', name: 'M-Pesa statement', closing_balance: 0, lines: [
      { date: todayStr, description: 'Payment received QK7H2X9 58001234', reference: 'QK7H2X9', amount: 63 },
      { date: todayStr, description: 'Transaction charge', amount: -4.6 },
      { date: todayStr, description: 'Deposit from Spar Wholesale', reference: 'X1', amount: 250 }] });
    assert.strictEqual(stmt.matched, 1); assert(stmt.lines.find(l => l.amount == 63).journal_line_id);
    const charge = stmt.lines.find(l => Number(l.amount) === -4.6), dep = stmt.lines.find(l => Number(l.amount) === 250);
    await api('POST', `/bank-statements/${stmt.id}/done`, {}, true);
    await api('POST', `/bank-statements/${stmt.id}/lines/${charge.id}/create`, { account_code: '6400', description: 'M-Pesa charges' });
    await api('POST', `/bank-statements/${stmt.id}/lines/${dep.id}/create`, { account_code: '1100' }, true);
    let st2 = await api('POST', `/bank-statements/${stmt.id}/lines/${dep.id}/create`, { account_code: '1100', partner_id: ws.id });
    assert.strictEqual(st2.matched, 3); st2 = await api('POST', `/bank-statements/${stmt.id}/done`); assert.strictEqual(st2.status, 'done');
    ok('M-Pesa statement: sale auto-matched by reference, charges & customer deposit booked from the statement, reconciliation closed');

    // ---- approvals: purchase limit ----
    await api('PUT', '/approvals/settings', { po_limit: 1000 });
    await api('POST', '/users', { name: 'Accountant Nthabi', username: 'nthabi', password: 'nthabi123', role: 'accountant' });
    const adminTok = token;
    token = (await api('POST', '/login', { username: 'nthabi', password: 'nthabi123' })).token;
    const supp = (await api('GET', '/partners?is_supplier=1'))[0];
    const big = await api('POST', '/purchases', { supplier_id: supp.id, lines: [{ product_id: P('Maize Meal').id, qty: 30, unit_cost: 58, tax_rate: 15 }] });
    const cf = await api('POST', `/purchases/${big.id}/confirm`); assert.strictEqual(cf.status, 'to_approve');
    await api('POST', `/purchases/${big.id}/receive`, {}, true);
    // ---- expense claim by the accountant ----
    const claim = await api('POST', '/expense-claims', { description: 'Taxi to Maseru bank', account_code: '6500', amount: 46, paid_by: 'own', receipt: 'data:image/png;base64,iVBORw0KGgo=' });
    await api('POST', `/expense-claims/${claim.id}/approve`, {}, true);
    token = adminTok;
    const ap = await api('GET', '/approvals'); assert(ap.purchase_orders.some(p => p.id === big.id) && ap.expense_claims.some(c => c.id === claim.id));
    await api('POST', `/purchases/${big.id}/approve`); assert.strictEqual((await api('GET', `/purchases/${big.id}`)).status, 'confirmed');
    ok('purchase over the M1,000 limit waits for a manager, then approved');
    await api('POST', `/expense-claims/${claim.id}/approve`);
    let acc = await api('GET', '/accounts'); assert.strictEqual(acc.find(a => a.code === '2250').balance, 46);
    const rb = await api('POST', `/expense-claims/${claim.id}/reimburse`, { method_id: M('Cash').id }); assert.strictEqual(rb.status, 'reimbursed');
    acc = await api('GET', '/accounts'); assert.strictEqual(acc.find(a => a.code === '2250').balance, 0); assert.strictEqual(acc.find(a => a.code === '6500').balance, 46);
    const c2 = await api('POST', '/expense-claims', { description: 'Printer paper', account_code: '6000', amount: 115, tax_rate: 15, paid_by: 'company', company_method_id: M('Cash').id });
    assert.strictEqual((await api('POST', `/expense-claims/${c2.id}/approve`)).status, 'reimbursed');
    ok('expense claims: submitted with receipt, approved by someone else, reimbursed in cash; company-paid claim books straight to cash');

    // ---- attendance ----
    await api('POST', '/users', { name: 'Clock Tester', username: 'clock', password: 'clock123', pin: '2468', role: 'cashier' });
    const ct = (await api('GET', '/pin-users')).find(u => u.name === 'Clock Tester');
    await api('POST', '/attendance/clock', { user_id: ct.id, pin: '0000' }, true);
    const cin = await api('POST', '/attendance/clock', { user_id: ct.id, pin: '2468' }); assert.strictEqual(cin.status, 'in');
    assert((await api('GET', '/attendance/now')).some(a => a.user_id === ct.id));
    const cout = await api('POST', '/attendance/clock', { user_id: ct.id, pin: '2468' }); assert.strictEqual(cout.status, 'out');
    await api('POST', '/attendance', { user_id: ct.id, check_in: '2026-10-05 07:00:00', check_out: '2026-10-05 19:00:00' });
    for (const d of ['06', '07', '08', '09']) await api('POST', '/attendance', { user_id: ct.id, check_in: `2026-10-${d} 08:00:00`, check_out: `2026-10-${d} 17:30:00` });
    const ar = await api('GET', `/attendance?from=2026-10-05&to=2026-10-11&user_id=${ct.id}`);
    const pr = ar.people[0]; assert.strictEqual(pr.hours, 50); assert.strictEqual(pr.overtime_hours, 5);
    ok(`attendance: PIN clock in/out; week of 50 h → ${pr.overtime_hours} h overtime (above 45 h / 9 h a day)`);
    const tb3 = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tb3.debit, tb3.credit); ok('books balance after sales, bank recon, claims');
  }
  {
    // ---- store setup guide ----
    let g = await api('GET', '/setup-guide');
    assert(g.steps.length > 10 && g.steps.every(s => s.why && s.how && s.link)); 
    g = await api('PUT', '/setup-guide', { types: ['butchery', 'bar'] });
    assert(g.steps.some(s => s.key === 'firstcut') && g.steps.some(s => s.key === 'measures') && g.steps.some(s => s.key === 'floors')); // ticking types never switches modules off
    assert(g.steps.find(s => s.key === 'butchery_on').done && g.steps.find(s => s.key === 'firstcut').done && g.steps.find(s => s.key === 'company').done !== undefined);
    const before = g.done;
    g = await api('PUT', '/setup-guide', { mark: 'printer' }); assert(g.steps.find(s => s.key === 'printer').done && g.done === before + 1);
    g = await api('PUT', '/setup-guide', { unmark: 'printer' }); assert(!g.steps.find(s => s.key === 'printer').done);
    ok(`setup guide: ${g.total} required steps for butchery + bar, ${g.done} already done from the data; manual steps can be ticked`);
  }
  {
    // ---- business types & modules, branches, transfers, branch profit ----
    let biz = await api('GET', '/business');
    // the setup-guide step above chose butchery + bar, which switched on their modules
    assert(biz.configured && biz.modules.includes('pos') && biz.modules.includes('butchery') && biz.modules.includes('bar') && biz.modules.includes('restaurant') && biz.modules.includes('locations') && biz.all_types.length === 17 && biz.all_modules.length >= 30);
    const sumCheck = async () => { const st = await api('GET', '/locations/stock'); for (const r of st.rows) { const s = Object.values(r.at).reduce((a, x) => a + x.qty, 0); assert(Math.abs(s - r.stock_qty) < 0.001, `${r.name}: locations ${s} vs total ${r.stock_qty}`); } return st; };
    await sumCheck();
    let locs = await api('GET', '/locations'); const MAIN = locs.find(l => l.is_default); const TRANSIT = locs.find(l => l.kind === 'transit');
    assert(MAIN && TRANSIT);
    const TY = await api('POST', '/locations', { name: 'Teyateyaneng branch', code: 'TY', kind: 'branch', phone: '5800 0000' });
    const WH = await api('POST', '/locations', { name: 'Maseru warehouse', kind: 'warehouse' });
    await api('POST', '/locations', { name: 'Again', code: 'TY' }, true);
    assert.strictEqual(WH.code, 'MASERUWA');
    const mm = await api('POST', '/products', { name: 'Maize meal 10kg', type: 'stock', price: 120, cost: 80, tax_id: 1, opening_qty: 50 });
    const qty = async (pid, lid) => { const st = await api('GET', '/locations/stock?q=' + encodeURIComponent((await api('GET', `/products/${pid}`)).name)); return st.rows.find(r => r.id === pid).at[lid].qty; };
    assert.strictEqual(await qty(mm.id, MAIN.id), 50);
    // transfer main → TY: 20 bags, 2 go missing on the way
    let tr = await api('POST', '/transfers', { from_location_id: MAIN.id, to_location_id: TY.id, lines: [{ product_id: mm.id, qty: 20 }], notes: 'Weekly stock' });
    assert.strictEqual(tr.status, 'draft'); assert.strictEqual(Number(tr.lines[0].available), 50);
    await api('POST', '/transfers', { from_location_id: MAIN.id, to_location_id: MAIN.id, lines: [{ product_id: mm.id, qty: 1 }] }, true);
    await api('POST', `/transfers/${tr.id}/receive`, {}, true);
    const sent = await api('POST', `/transfers/${tr.id}/send`, {}); assert(/^TR\/\d{4}\/\d{5}$/.test(sent.number));
    assert.strictEqual(await qty(mm.id, MAIN.id), 30); assert.strictEqual(await qty(mm.id, TRANSIT.id), 20);
    assert.strictEqual(Number((await api('GET', `/products/${mm.id}`)).stock_qty), 50); assert.strictEqual(Number((await api('GET', `/products/${mm.id}`)).cost), 80);
    await api('PUT', `/transfers/${tr.id}`, { from_location_id: MAIN.id, to_location_id: TY.id, lines: [{ product_id: mm.id, qty: 1 }] }, true);
    await api('POST', `/transfers/${tr.id}/receive`, { lines: [{ line_id: tr.lines[0].id, qty_received: 21 }] }, true);
    const rcv = await api('POST', `/transfers/${tr.id}/receive`, { lines: [{ line_id: tr.lines[0].id, qty_received: 18 }] });
    assert.strictEqual(rcv.short_value, 160); assert.strictEqual(rcv.transfer.status, 'received');
    assert.strictEqual(await qty(mm.id, TY.id), 18); assert.strictEqual(await qty(mm.id, TRANSIT.id), 0);
    assert.strictEqual(Number((await api('GET', `/products/${mm.id}`)).stock_qty), 48);
    ok('transfer main → branch via "In transit": 20 sent, 18 received, 2 short written off (M 160), total and average cost kept');
    // too much, and cancelling a sent transfer brings the stock back
    const big = await api('POST', '/transfers', { from_location_id: MAIN.id, to_location_id: WH.id, lines: [{ product_id: mm.id, qty: 100 }] });
    await api('POST', `/transfers/${big.id}/send`, {}, true);
    const back = await api('POST', '/transfers', { from_location_id: MAIN.id, to_location_id: WH.id, lines: [{ product_id: mm.id, qty: 5 }], send: true });
    assert.strictEqual(back.status, 'sent'); assert.strictEqual(await qty(mm.id, MAIN.id), 25);
    await api('POST', `/transfers/${back.id}/cancel`); assert.strictEqual(await qty(mm.id, MAIN.id), 30); assert.strictEqual(await qty(mm.id, TRANSIT.id), 0);
    await api('POST', `/transfers/${tr.id}/cancel`, {}, true);
    ok('sending more than the branch has is refused; cancelling a sent transfer returns the goods');
    // batches keep their number and expiry when they move
    const pills = await api('POST', '/products', { name: 'Paracetamol 500mg x20', type: 'stock', price: 25, cost: 10, tax_id: 1, track_batches: 1, opening_qty: 10 });
    let bt = await api('GET', `/locations/batches?product_id=${pills.id}`); assert.strictEqual(bt.length, 1);
    await api('POST', '/transfers', { from_location_id: MAIN.id, to_location_id: TY.id, lines: [{ product_id: pills.id, qty: 4 }], send: true }).then(t => api('POST', `/transfers/${t.id}/receive`, {}));
    bt = await api('GET', `/locations/batches?product_id=${pills.id}`);
    const btTy = bt.find(b => b.location_id === TY.id), btMain = bt.find(b => b.location_id === MAIN.id);
    assert(btTy && btMain && btTy.batch_no === btMain.batch_no && Number(btTy.qty_remaining) === 4 && Number(btMain.qty_remaining) === 6);
    ok('batch-tracked stock moves with its batch number: 6 at main, 4 at the branch');
    // a till at the branch sells from the branch and its profit shows per branch
    const tyTill = await api('POST', '/terminals', { name: 'TY counter', mode: 'retail', location_id: TY.id });
    const tySess = await api('POST', '/pos/sessions/open', { terminal_id: tyTill.id, opening_cash: 0 });
    await api('POST', '/pos/checkout', { session_id: tySess.id, lines: [{ product_id: mm.id, qty: 3 }], payments: [{ method_id: M('Cash').id, amount: 360 }] });
    assert.strictEqual(await qty(mm.id, TY.id), 15); assert.strictEqual(await qty(mm.id, MAIN.id), 30);
    const br = await api('GET', '/reports/branches?from=2000-01-01&to=2999-12-31');
    const brTy = br.rows.find(x => x.location_id === TY.id);
    assert.strictEqual(brTy.income, round(360 / 1.15)); assert.strictEqual(brTy.cogs, 240 + 160);
    const plTy = await api('GET', `/reports/pl?from=2000-01-01&to=2999-12-31&location_id=${TY.id}`); assert.strictEqual(plTy.total_income, brTy.income);
    ok(`branch till sells from branch stock; branch profit: income ${brTy.income}, cost of sales ${brTy.cogs}`);
    // stock count at one branch only
    const adj = await api('POST', '/inventory/adjust', { location_id: TY.id, reason: 'TY count', lines: [{ product_id: mm.id, counted_qty: 14 }] });
    assert.strictEqual(adj.changes[0].from, 15); assert.strictEqual(await qty(mm.id, TY.id), 14); assert.strictEqual(await qty(mm.id, MAIN.id), 30);
    const val = await api('GET', `/inventory/valuation?location_id=${TY.id}`); assert.strictEqual(Number(val.rows.find(r => r.id === mm.id).stock_qty), 14);
    await api('PUT', `/locations/${TY.id}/levels`, { lines: [{ product_id: mm.id, min_qty: 20, bin: 'A1' }] });
    const low = await api('GET', '/locations/stock?low=1'); assert(low.rows.some(r => r.id === mm.id && r.low.includes(TY.id)));
    await api('DELETE', `/locations/${TY.id}`, null, true); await api('DELETE', `/locations/${MAIN.id}`, null, true);
    await sumCheck();
    ok('stock count per branch, minimum levels per branch, branches with stock cannot be closed; branch totals add up to company stock');
    const tbl = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbl.debit, tbl.credit); ok('books balance after transfers');
    // choose business types → modules and guide follow
    const allMods = biz.modules.slice();
    biz = await api('PUT', '/business', { types: ['wholesale'] });
    assert(biz.configured && biz.modules.includes('locations') && biz.modules.includes('sales') && biz.modules.includes('butchery'));
    let gg = await api('GET', '/setup-guide');
    assert(gg.types.includes('wholesale') && gg.steps.some(s => s.key === 'branches' && s.done) && gg.steps.some(s => s.key === 'pricegroups'));
    biz = await api('PUT', '/business', { modules: biz.modules.filter(m => m !== 'butchery') });
    assert.strictEqual((await api('GET', '/butchery/status')).enabled, false);
    gg = await api('GET', '/setup-guide'); assert(!gg.steps.some(s => s.key === 'firstcut'));
    biz = await api('PUT', '/business', { types: ['services'] }); assert(biz.modules.includes('projects') && biz.modules.includes('locations'));
    gg = await api('GET', '/setup-guide'); assert(gg.steps.some(s => s.key === 'services') && gg.steps.some(s => s.key === 'firstinvoice') && !gg.steps.some(s => s.key === 'pricegroups'));
    biz = await api('PUT', '/business', { types: ['butchery', 'bar'], modules: allMods }); assert.strictEqual((await api('GET', '/butchery/status')).enabled, true);
    ok('business types switch modules on (wholesale → branches, quotes; services → projects) and the setup guide follows');
  }
  {
    // ---- manufacturing: BOM costing, work order, rejects, shortages → PO ----
    const mk = (name, extra) => api('POST', '/products', { name, type: 'stock', tax_id: 1, pos_visible: 0, ...extra });
    const flour = await mk('Bread flour 1kg', { uom: 'kg', cost: 12, opening_qty: 30 }), yeast = await mk('Dry yeast', { uom: 'kg', cost: 100, opening_qty: 1 });
    const loaf = await mk('Brown loaf (own bake)', { price: 15, cost: 0, pos_visible: 1 });
    await api('POST', '/mrp/boms', { product_id: loaf.id, output_qty: 50, lines: [{ product_id: loaf.id, qty: 1 }] }, true);
    const bom = await api('POST', '/mrp/boms', { product_id: loaf.id, name: 'Brown loaf – 50 per mix', output_qty: 50, labour_cost: 100, overhead_cost: 50, shelf_life_days: 4,
      lines: [{ product_id: flour.id, qty: 25 }, { product_id: yeast.id, qty: 0.5, scrap_pct: 2 }] });
    assert.strictEqual(bom.cost.unit, 10.02); assert.strictEqual(bom.cost.material, 351);
    let wo = await api('POST', '/mrp/work-orders', { bom_id: bom.id, qty: 100 });
    assert(/^WO\/\d{4}\/\d{5}$/.test(wo.number)); assert.strictEqual(Number(wo.lines.find(l => l.product_id === flour.id).qty_planned), 50);
    assert.strictEqual(Number(wo.lines.find(l => l.product_id === yeast.id).qty_planned), 1.02); assert.strictEqual(Number(wo.labour_cost), 200);
    assert(wo.short.some(x => x.product_id === flour.id && x.missing === 20));
    const sh = await api('GET', '/mrp/shortages'); assert(sh.find(x => x.product_id === flour.id).missing === 20);
    const supp = (await api('GET', '/partners?is_supplier=1'))[0];
    const spo = await api('POST', '/mrp/shortages/purchase', { supplier_id: supp.id }); assert.strictEqual(spo.lines, 2);
    assert.strictEqual((await api('GET', '/mrp/shortages')).length, 0); // now on order
    await api('POST', `/purchases/${spo.id}/cancel`);
    await api('POST', `/mrp/work-orders/${wo.id}/finish`, { qty_produced: 100 }, true); // not enough flour
    await api('POST', '/inventory/adjust', { reason: 'Flour delivery counted', lines: [{ product_id: flour.id, counted_qty: 60 }, { product_id: yeast.id, counted_qty: 2 }] });
    wo = await api('POST', `/mrp/work-orders/${wo.id}/start`); assert.strictEqual(wo.status, 'in_progress');
    await api('POST', `/mrp/work-orders/${wo.id}/finish`, { qty_produced: 95, qc_status: 'failed' }, true);
    const fin = await api('POST', `/mrp/work-orders/${wo.id}/finish`, { qty_produced: 95, qty_rejected: 5, batch_no: 'BR-001', qc_status: 'passed', qc_notes: 'Crust colour OK',
      lines: [{ line_id: wo.lines.find(l => l.product_id === flour.id).id, qty_used: 49 }] });
    assert.strictEqual(fin.material, 690); assert.strictEqual(fin.total, 990); assert.strictEqual(fin.unit_cost, 9.9); assert.strictEqual(fin.reject_value, 49.5);
    const lp = await api('GET', `/products/${loaf.id}`); assert.strictEqual(Number(lp.stock_qty), 95); assert.strictEqual(Number(lp.cost), 9.9);
    assert.strictEqual(Number((await api('GET', `/products/${flour.id}`)).stock_qty), 11);
    assert.strictEqual(fin.work_order.batch_no, 'BR-001'); assert.strictEqual(fin.work_order.status, 'done');
    await api('POST', `/mrp/work-orders/${wo.id}/finish`, {}, true);
    const acc = await api('GET', '/accounts'); const A = c => (acc.find(a => a.code === c) || {}).balance;
    assert.strictEqual(A('5210'), -300); assert.strictEqual(A('5220'), 49.5);
    const sm = await api('GET', '/mrp/summary'); assert.strictEqual(sm.reject_rate, 5);
    const tbm = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbm.debit, tbm.credit);
    ok('manufacturing: BOM cost M 10.02/loaf; work order of 100 → 95 good + 5 rejects at M 9.90, labour & overhead absorbed, shortages → purchase order, books balance');
  }
  {
    // ---- machines & maintenance, RFQs, make-to-order ----
    const td = new Date(); const ymd = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const belt = await api('POST', '/products', { name: 'V-belt A42', type: 'stock', cost: 80, price: 0, tax_id: 1, pos_visible: 0, opening_qty: 5 });
    const mixer = await api('POST', '/equipment', { name: 'Spiral dough mixer', code: 'MIX-1', category: 'Bakery', interval_days: 90, serial_no: 'SM-2231' });
    assert(mixer.next_service);
    const mr = await api('POST', '/maintenance', { equipment_id: mixer.id, title: 'Belt slipping, mixer stops', machine_down: 1, priority: 'urgent' });
    assert(/^MR\/\d{4}\/\d{5}$/.test(mr.number));
    assert.strictEqual((await api('GET', '/equipment')).find(e => e.id === mixer.id).status, 'down');
    const bomL = (await api('GET', '/mrp/boms'))[0];
    const wo2 = await api('POST', '/mrp/work-orders', { bom_id: bomL.id, qty: 10, equipment_id: mixer.id });
    await api('POST', `/mrp/work-orders/${wo2.id}/start`, {}, true);
    await api('POST', `/maintenance/${mr.id}/start`);
    const mdone = await api('POST', `/maintenance/${mr.id}/done`, { parts: [{ product_id: belt.id, qty: 2 }], labour_cost: 150, resolution: 'Replaced both belts', downtime_hours: 3 });
    assert.strictEqual(Number(mdone.parts_cost), 160); assert.strictEqual(mdone.status, 'done');
    const mx = (await api('GET', '/equipment')).find(e => e.id === mixer.id);
    assert.strictEqual(mx.status, 'working'); assert.strictEqual(String(mx.last_service).slice(0, 10), ymd(td)); assert.strictEqual(Number(mx.cost_12m), 310);
    assert.strictEqual(Number((await api('GET', `/products/${belt.id}`)).stock_qty), 3);
    await api('POST', `/mrp/work-orders/${wo2.id}/start`); await api('POST', `/mrp/work-orders/${wo2.id}/cancel`);
    await api('PUT', `/equipment/${mixer.id}`, { next_service: ymd(td) });
    assert.strictEqual((await api('POST', '/maintenance/schedule', { days: 7 })).created.length, 1);
    assert.strictEqual((await api('POST', '/maintenance/schedule', { days: 7 })).created.length, 0);
    ok('maintenance: breakdown stops the machine (work orders blocked), repair books 2 belts (M 160) to repairs, service due → scheduled job once');
    // RFQ to two suppliers, best price per line → one purchase order per supplier
    const sA = await api('POST', '/partners', { name: 'Lesotho Flour Mills', is_supplier: 1, is_customer: 0 }), sB = await api('POST', '/partners', { name: 'Bakers Supply SA', is_supplier: 1, is_customer: 0 });
    const prods = await api('GET', '/products'); const PP = n => prods.find(p => p.name === n);
    let rq = await api('POST', '/rfqs', { supplier_ids: [sA.id, sB.id], deadline: ymd(td), lines: [{ product_id: PP('Bread flour 1kg').id, qty: 100 }, { product_id: PP('Dry yeast').id, qty: 2 }] });
    assert(/^RFQ\//.test(rq.number) && rq.suppliers.length === 2);
    rq = (await api('POST', `/rfqs/${rq.id}/send`, {})).rfq; assert.strictEqual(rq.status, 'sent');
    const [lF, lY] = rq.lines;
    await api('POST', `/rfqs/${rq.id}/quotes`, { partner_id: sA.id, prices: [{ line_id: lF.id, unit_cost: 11 }, { line_id: lY.id, unit_cost: 95 }] });
    rq = await api('POST', `/rfqs/${rq.id}/quotes`, { partner_id: sB.id, lead_days: 3, prices: [{ line_id: lF.id, unit_cost: 12 }, { line_id: lY.id, unit_cost: 90 }] });
    assert.strictEqual(rq.lines[0].best_partner_id, sA.id); assert.strictEqual(rq.lines[1].best_partner_id, sB.id);
    const aw = await api('POST', `/rfqs/${rq.id}/award`, {});
    assert.strictEqual(aw.purchase_orders.length, 2); assert.strictEqual(aw.rfq.status, 'closed');
    const poA = await api('GET', `/purchases/${aw.purchase_orders.find(p => p.supplier === 'Lesotho Flour Mills').id}`);
    assert.strictEqual(Number(poA.subtotal), 1100);
    await api('POST', `/rfqs/${rq.id}/award`, {}, true);
    ok('RFQ to 2 suppliers: flour from Lesotho Flour Mills @ 11, yeast from Bakers Supply @ 90 → 2 draft purchase orders');
    // make to order
    const cust = (await api('GET', '/partners?is_customer=1'))[0];
    const so = await api('POST', '/sales', { partner_id: cust.id, lines: [{ product_id: PP('Brown loaf (own bake)').id, qty: 30, unit_price: 13, tax_rate: 15 }] });
    await api('POST', `/sales/${so.id}/manufacture`, {}, true); // not confirmed yet
    await api('POST', `/sales/${so.id}/confirm`, {});
    assert.strictEqual((await api('POST', `/sales/${so.id}/manufacture`, {})).work_orders.length, 0); // 95 loaves in stock already
    const mto = await api('POST', `/sales/${so.id}/manufacture`, { all: true });
    assert.strictEqual(mto.work_orders.length, 1); assert.strictEqual(mto.work_orders[0].qty, 30);
    assert.strictEqual((await api('POST', `/sales/${so.id}/manufacture`, { all: true })).work_orders.length, 0);
    assert.strictEqual((await api('GET', `/sales/${so.id}/work-orders`))[0].status, 'confirmed');
    ok('make to order: confirmed sales order → work order for 30 loaves (only once)');
  }
  {
    // ---- projects, timesheets, helpdesk ----
    const cust = (await api('GET', '/partners?is_customer=1'))[0];
    const me = await api('GET', '/me');
    const pj = await api('POST', '/projects', { name: 'Office network – Ha Abia clinic', partner_id: cust.id, billing: 'hourly', hourly_rate: 450, budget_hours: 10 });
    assert(/^PRJ-/.test(pj.code));
    await api('POST', '/projects', { name: 'No customer', billing: 'hourly' }, true);
    const tk = await api('POST', '/tasks', { project_id: pj.id, title: 'Run cables to 6 offices', assigned_to: me.id, estimate_hours: 6 });
    await api('PUT', `/tasks/${tk.id}`, { status: 'doing' });
    const d0 = new Date(); const day = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
    await api('POST', '/timesheets', { task_id: tk.id, hours: 3, description: 'Cabling' });
    await api('POST', '/timesheets', { project_id: pj.id, hours: 2, description: 'Router set-up' });
    await api('POST', '/timesheets', { project_id: pj.id, hours: 1, billable: 0, description: 'Travel' });
    await api('POST', '/timesheets', { project_id: pj.id, hours: 19 }, true); // > 24 h that day
    await api('POST', '/timesheets', { project_id: pj.id, hours: 1, work_date: '2999-01-01' }, true);
    let pv = await api('GET', `/projects/${pj.id}`);
    assert.strictEqual(pv.hours, 6); assert.strictEqual(pv.to_invoice_hours, 5); assert.strictEqual(pv.budget_used_pct, 60);
    const pinv = await api('POST', `/projects/${pj.id}/invoice`, {});
    const inv = await api('GET', `/invoices/${pinv.invoice_id}`); assert.strictEqual(Number(inv.subtotal), 2250);
    await api('POST', `/projects/${pj.id}/invoice`, {}, true);
    const tsl = await api('GET', `/timesheets?from=${day}&to=${day}&project_id=${pj.id}`);
    await api('DELETE', `/timesheets/${tsl.rows.find(x => x.invoice_id).id}`, null, true);
    await api('POST', `/invoices/${pinv.invoice_id}/post`);
    pv = await api('GET', `/projects/${pj.id}`); assert.strictEqual(pv.invoiced, 2250);
    const fx = await api('POST', '/projects', { name: 'Clinic extension (fixed price)', partner_id: cust.id, billing: 'fixed', budget_amount: 10000 });
    const finv = await api('POST', `/projects/${fx.id}/invoice`, { percent: 30 });
    assert.strictEqual(Number((await api('GET', `/invoices/${finv.invoice_id}`)).subtotal), 3000);
    ok('projects: 5 billable h × M 450 invoiced (non-billable and future hours handled), fixed price invoiced 30% = M 3 000');
    // helpdesk / repair job card
    await api('PUT', '/helpdesk/settings', { labour_rate: 300, sla_hours: { urgent: 2, high: 8, normal: 24, low: 72 } });
    const port = await api('POST', '/products', { name: 'Laptop charging port', type: 'stock', cost: 100, price: 230, tax_id: 1, opening_qty: 3 });
    let t = await api('POST', '/tickets', { contact_name: 'Palesa Mohapi', phone: '+266 5888 1111', subject: 'Laptop does not charge', kind: 'repair', channel: 'walk_in', item: 'HP 250 G8 laptop', serial_no: '5CD1234XYZ', priority: 'high' });
    assert(/^TCK\//.test(t.number) && t.sla_due && t.status === 'new');
    await api('POST', '/tickets', { subject: 'x' }, true);
    t = await api('POST', `/tickets/${t.id}/messages`, { body: 'Booked in. We will call you when it is ready.' });
    assert(t.first_response_at && t.status === 'open');
    t = await api('POST', `/tickets/${t.id}/messages`, { body: 'Port is loose, replace', internal: 1 }); assert.strictEqual(t.messages.length, 2);
    await api('PUT', `/tickets/${t.id}/parts`, { parts: [{ product_id: port.id, qty: 1 }] });
    await api('POST', '/timesheets', { ticket_id: t.id, hours: 1.5, description: 'Replace charging port' });
    const tinv = await api('POST', `/tickets/${t.id}/invoice`, {});
    const ti = await api('GET', `/invoices/${tinv.invoice_id}`);
    assert.strictEqual(Number(ti.subtotal), 650); assert.strictEqual(Number(ti.total), 747.5);
    await api('POST', `/invoices/${tinv.invoice_id}/post`);
    assert.strictEqual(Number((await api('GET', `/products/${port.id}`)).stock_qty), 2);
    await api('POST', `/tickets/${t.id}/invoice`, {}, true);
    t = await api('POST', `/tickets/${t.id}/status`, { status: 'solved' }); assert(t.solved_at);
    const hs = await api('GET', '/tickets/summary'); assert(hs.solved_30 >= 1);
    const tbs = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbs.debit, tbs.credit);
    ok('helpdesk: walk-in repair ticket with deadline, reply + internal note, part + 1.5 h labour → invoice M 650 + VAT, part leaves stock, books balance');
  }
  {
    // ---- CRM pipeline, contracts with recurring invoices, attachments ----
    const stages = await api('GET', '/crm/stages'); assert.strictEqual(stages.length, 4);
    const l1 = await api('POST', '/leads', { title: 'Uniforms for 120 learners', company: 'Ha Abia High School', contact_name: 'Mrs Lerato Ntsane', phone: '+266 2231 9999', source: 'referral', expected_value: 48000, expected_close: '2026-12-15' });
    assert.strictEqual(l1.stage_name, 'New'); assert.strictEqual(l1.status, 'open');
    await api('POST', '/leads', { title: 'x' }, true);
    await api('PUT', `/leads/${l1.id}`, { stage_id: stages[1].id });
    await api('POST', '/crm/activities', { lead_id: l1.id, type: 'call', subject: 'Call about sizes', due_at: '2026-12-01 10:00:00' });
    let lv = await api('GET', `/leads/${l1.id}`); assert.strictEqual(lv.stage_name, 'Qualified'); assert.strictEqual(lv.activities.length, 1); assert(lv.next_activity);
    const q1 = await api('POST', `/leads/${l1.id}/quote`); assert(q1.sale_order_id);
    assert.strictEqual((await api('POST', `/leads/${l1.id}/quote`)).existing, true);
    lv = await api('GET', `/leads/${l1.id}`); assert(lv.partner_id && lv.stage_name === 'Proposal sent' && lv.quote_number);
    await api('PUT', `/sales/${q1.sale_order_id}`, { partner_id: lv.partner_id, lines: [{ description: 'School uniform set', qty: 120, unit_price: 350, tax_rate: 15 }] });
    await api('POST', `/sales/${q1.sale_order_id}/confirm`, {});
    lv = await api('GET', `/leads/${l1.id}`); assert.strictEqual(lv.status, 'won'); assert.strictEqual(Number(lv.expected_value), 48300);
    const l2 = await api('POST', '/leads', { title: 'Catering for wedding', contact_name: 'Thato', phone: '5800 1111', expected_value: 15000 });
    await api('POST', `/leads/${l2.id}/lost`, {}, true);
    await api('POST', `/leads/${l2.id}/lost`, { reason: 'Price too high' });
    const l3 = await api('POST', '/leads', { title: 'Office cleaning tender', company: 'LNDC', expected_value: 90000, source: 'tender' });
    const q3 = await api('POST', `/leads/${l3.id}/quote`);
    await api('POST', `/sales/${q3.sale_order_id}/decline`, { reason: 'Went to a competitor' });
    assert.strictEqual((await api('GET', `/leads/${l3.id}`)).status, 'lost');
    const ps = await api('GET', '/leads/summary'); assert.strictEqual(ps.won_90, 1); assert.strictEqual(ps.lost_90, 2); assert.strictEqual(ps.win_rate, 33);
    assert(ps.lost_reasons.some(r => r.reason === 'Price too high'));
    ok('pipeline: lead → qualified → quotation (customer created) → order confirmed = won; lost needs a reason; declined quote = lost; win rate 33%');
    // contracts
    const { advance } = require('../routes/growth');
    assert.strictEqual(advance('2026-01-31', 'monthly', 1), '2026-02-28'); assert.strictEqual(advance('2026-11-30', 'quarterly', 1), '2027-02-28'); assert.strictEqual(advance('2026-11-04', 'weekly', 2), '2026-11-18');
    const cust = (await api('GET', '/partners?is_customer=1'))[0];
    const n0 = new Date(); const first = new Date(n0.getFullYear(), n0.getMonth() - 2, 1);
    const ymd = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const ct = await api('POST', '/contracts', { partner_id: cust.id, name: 'Security guard – main gate', period: 'monthly', start_date: ymd(first), due_days: 10,
      lines: [{ description: 'Security service (1 guard, 12 h)', qty: 1, unit_price: 4500, tax_rate: 15 }] });
    assert(/^CON\//.test(ct.number) && ct.status === 'draft' && ct.amount === 5175 && ct.monthly === 5175);
    assert.strictEqual((await api('POST', '/contracts/run', { contract_id: ct.id })).invoices.length, 0);
    await api('POST', `/contracts/${ct.id}/activate`);
    const run1 = await api('POST', '/contracts/run', { contract_id: ct.id }); assert.strictEqual(run1.invoices.length, 3);
    assert(run1.invoices.every(i => !i.number)); // drafts
    let cv = await api('GET', `/contracts/${ct.id}`); assert.strictEqual(cv.invoices_made, 3); assert.strictEqual(String(cv.next_date).slice(0, 10), ymd(new Date(n0.getFullYear(), n0.getMonth() + 1, 1)));
    const ci = await api('GET', `/invoices/${run1.invoices[0].invoice_id}`); assert.strictEqual(Number(ci.total), 5175); assert(/to /.test(ci.lines[0].description));
    assert.strictEqual((await api('POST', '/contracts/run', { contract_id: ct.id })).invoices.length, 0);
    const ct2 = await api('POST', '/contracts', { partner_id: cust.id, name: 'Software licence', period: 'yearly', start_date: ymd(n0), end_date: ymd(new Date(n0.getTime() + 86400000)), auto_post: 1,
      lines: [{ description: 'Annual licence', qty: 1, unit_price: 1200, tax_rate: 15 }] });
    await api('POST', `/contracts/${ct2.id}/activate`);
    const run2 = await api('POST', '/contracts/run', { contract_id: ct2.id }); assert.strictEqual(run2.invoices.length, 1); assert(/^INV\//.test(run2.invoices[0].number));
    assert.strictEqual((await api('GET', `/contracts/${ct2.id}`)).status, 'ended');
    const cl = await api('GET', '/contracts'); assert.strictEqual(cl.mrr, 5175);
    ok('contracts: monthly security contract catches up 3 draft invoices (month-end safe), yearly licence posted automatically then ended; monthly recurring revenue M 5 175');
    // attachments
    const att = await api('POST', '/attachments', { entity: 'invoice', entity_id: ci.id, filename: 'signed-delivery-note.txt', data_url: 'data:text/plain;base64,' + Buffer.from('Signed by Lerato').toString('base64') });
    assert.strictEqual(att.size, 16);
    await api('POST', '/attachments', { entity: 'invoice', entity_id: ci.id, filename: 'x.exe', data_url: 'data:application/octet-stream;base64,AAAA' }, true);
    await api('POST', '/attachments', { entity: 'nonsense', entity_id: 1, filename: 'a.txt', data_url: 'data:text/plain;base64,QQ==' }, true);
    assert.strictEqual((await api('GET', `/attachments?entity=invoice&entity_id=${ci.id}`)).length, 1);
    const fr = await fetch(base + `/api/attachments/${att.id}/file`, { headers: { Authorization: 'Bearer ' + token } }); assert.strictEqual(await fr.text(), 'Signed by Lerato');
    await api('DELETE', `/attachments/${att.id}`); assert.strictEqual((await api('GET', `/attachments?entity=invoice&entity_id=${ci.id}`)).length, 0);
    ok('attachments: file stored with the invoice, downloaded, programs refused, removed');
  }
  {
    // ---- property & rent ----
    const n0 = new Date(); const ymd = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const cash = M('Cash').id;
    const own = await api('POST', '/properties', { name: 'Mokhele Flats', address: 'Ha Thetsane' });
    const f1 = await api('POST', '/units', { property_id: own.id, name: 'Flat 1', kind: 'flat', bedrooms: 2, market_rent: 3000 });
    await api('POST', '/units', { property_id: own.id, name: 'Flat 2', kind: 'flat', market_rent: 3000 });
    const ten = await api('POST', '/partners', { name: 'Palesa Ramoholi', phone: '5900 1234', is_customer: 1 });
    const start = new Date(n0.getFullYear(), n0.getMonth() - 1, 15);
    let ls = await api('POST', '/leases', { unit_id: f1.id, tenant_id: ten.id, start_date: ymd(start), rent: 3000, due_day: 1, deposit: 3000, escalation_pct: 10, next_escalation: ymd(n0) });
    assert(/^LSE\//.test(ls.number) && ls.status === 'draft');
    const act = await api('POST', `/leases/${ls.id}/activate`, {});
    const lmDays = new Date(n0.getFullYear(), n0.getMonth(), 0).getDate();
    assert.strictEqual(act.prorata, round(3000 * (lmDays - 14) / lmDays));
    assert.strictEqual(act.first_rent_date, ymd(new Date(n0.getFullYear(), n0.getMonth(), 1)));
    ls = act.lease; assert.strictEqual(ls.status, 'active'); assert.strictEqual(ls.arrears, round(act.prorata + 3000));
    const ls2 = await api('POST', '/leases', { unit_id: f1.id, tenant_id: ten.id, start_date: ymd(n0), rent: 1 });
    await api('POST', `/leases/${ls2.id}/activate`, {}, true); // unit already let
    ls = await api('POST', `/leases/${ls.id}/deposit`, { amount: 3000, method_id: cash }); assert.strictEqual(Number(ls.deposit_held), 3000);
    ls = (await api('POST', `/leases/${ls.id}/receive`, { amount: 2000, method_id: cash })).lease; assert.strictEqual(ls.arrears, round(act.prorata + 1000));
    const esc = await api('POST', '/leases/escalate', {}); assert(esc.escalated.some(x => x.to === 3300));
    ls = await api('GET', `/leases/${ls.id}`); assert.strictEqual(Number(ls.rent), 3300);
    await api('POST', `/leases/${ls.id}/charge`, { description: 'Water October', amount: 250 });
    ls = await api('GET', `/leases/${ls.id}`); const owing = ls.arrears;
    await api('POST', `/leases/${ls.id}/deposit-return`, { to_arrears: 1000, deductions: 200, refund: 2000, method_id: cash }, true); // no reason for deductions
    await api('POST', `/leases/${ls.id}/deposit-return`, { to_arrears: 2000, deductions: 2000, reason: 'x', refund: 0 }, true); // more than held? no: 4000 > 3000
    const dr = await api('POST', `/leases/${ls.id}/deposit-return`, { to_arrears: 1000, deductions: 200, reason: 'Broken window', refund: 1800, method_id: cash });
    assert.strictEqual(dr.lease.arrears, round(owing - 1000)); assert.strictEqual(Number(dr.lease.deposit_held), 0);
    // managed building: rent collected for a landlord, 10 % commission
    const owner = await api('POST', '/partners', { name: 'Ntate Mokoena (landlord)', is_supplier: 1, is_customer: 0 });
    await api('POST', '/properties', { name: 'Kingsway Shops', owner_id: owner.id }, true); // commission needed
    const man = await api('POST', '/properties', { name: 'Kingsway Shops', owner_id: owner.id, commission_pct: 10 });
    const s1 = await api('POST', '/units', { property_id: man.id, name: 'Shop 1', kind: 'shop' });
    const shopT = await api('POST', '/partners', { name: 'Maseru Cellular', is_customer: 1 });
    let l2 = await api('POST', '/leases', { unit_id: s1.id, tenant_id: shopT.id, start_date: ymd(n0), rent: 5000, tax_rate: 15, due_day: Math.min(28, n0.getDate()) });
    l2 = (await api('POST', `/leases/${l2.id}/activate`, {})).lease;
    const expArrears = n0.getDate() > 28 ? null : 5750;
    if (expArrears) {
      assert.strictEqual(l2.arrears, 5750);
      await api('POST', `/leases/${l2.id}/receive`, { amount: 5750, method_id: cash });
      const os = await api('GET', `/property/owner-statement?property_id=${man.id}&from=${ymd(n0)}&to=${ymd(n0)}`);
      assert.strictEqual(os.collected, 5000); assert.strictEqual(os.commission, 500); assert.strictEqual(os.net, 4500);
      await api('POST', '/property/payout', { property_id: man.id, from: ymd(n0), to: ymd(n0), method_id: cash });
      await api('POST', '/property/payout', { property_id: man.id, from: ymd(n0), to: ymd(n0), method_id: cash }, true);
    }
    const rr = await api('GET', '/property/rent-roll'); assert.strictEqual(rr.units, 3); assert.strictEqual(rr.occupied, 2); assert.strictEqual(rr.vacant, 1);
    const ar = await api('GET', '/property/arrears'); assert(ar.some(x => x.tenant_id === ten.id));
    await api('PUT', `/contracts/${ls.contract_id}`, { name: 'x' }, true); // lease contracts are changed on the lease
    const tbp = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbp.debit, tbp.credit);
    ok(`property: lease from the 15th → pro-rata M ${act.prorata} + monthly rent, deposit held (liability) and settled (arrears, damage, refund), 10% escalation, managed shop: M 5 000 collected → M 500 commission, M 4 500 to landlord`);
  }
  {
    // ---- school fees ----
    const cash = M('Cash').id;
    await api('PUT', '/school/settings', { sibling_discount_pct: 10, post_invoices: 1 });
    const g2 = await api('POST', '/school/classes', { name: 'Grade 2A', grade: 'Grade 2', sort: 2 });
    const g1 = await api('POST', '/school/classes', { name: 'Grade 1A', grade: 'Grade 1', sort: 1, next_class_id: g2.id });
    await api('POST', '/school/fees', { name: 'Tuition', grade: 'Grade 1', amount: 2500, period: 'term' });
    await api('POST', '/school/fees', { name: 'Tuition', grade: 'Grade 2', amount: 2700, period: 'term' });
    const lunch = await api('POST', '/school/fees', { name: 'Lunch', amount: 600, period: 'term', optional: 1, sibling_discount: 0 });
    await api('POST', '/school/fees', { name: 'Registration', amount: 300, period: 'once' });
    await api('POST', '/learners', { first_name: 'Neo', last_name: 'Ramoholi', class_id: g1.id }, true); // no guardian
    const A = await api('POST', '/learners', { first_name: 'Neo', last_name: 'Ramoholi', class_id: g1.id, birth_date: '2019-03-01', guardian_name: 'Mpho Ramoholi', guardian_phone: '5800 7777' });
    const B = await api('POST', '/learners', { first_name: 'Lineo', last_name: 'Ramoholi', class_id: g2.id, birth_date: '2017-05-01', guardian_id: A.guardian_id });
    const C = await api('POST', '/learners', { first_name: 'Tumelo', last_name: 'Sello', class_id: g1.id, guardian_name: 'Karabo Sello', guardian_phone: '5800 8888', bursary_pct: 50 });
    assert(A.admission_no && A.guardian_id === B.guardian_id && C.guardian_id !== A.guardian_id);
    await api('PUT', `/learners/${A.id}/fees`, { fee_item_ids: [lunch.id] });
    const pv = await api('POST', '/school/bill', { label: 'Term 1 2027', period: 'term', preview: true });
    const PV = n => pv.rows.find(x => x.name === n).total;
    assert.strictEqual(PV('Lineo Ramoholi'), 2700); assert.strictEqual(PV('Neo Ramoholi'), 2850); assert.strictEqual(PV('Tumelo Sello'), 1250); assert.strictEqual(pv.total, 6800);
    const run = await api('POST', '/school/bill', { label: 'Term 1 2027', period: 'term', due_date: '2027-01-31' });
    assert.strictEqual(run.invoices, 3); assert.strictEqual(run.total, 6800);
    await api('POST', '/school/bill', { label: 'Term 1 2027', period: 'term' }, true);
    const pay = await api('POST', `/learners/${A.id}/receive`, { amount: 3000, method_id: cash, family: 1 }); assert.strictEqual(pay.paid.length >= 1, true);
    const arr = await api('GET', '/school/arrears'); assert.strictEqual(arr.total, 3800);
    const cv = await api('GET', `/learners/${C.id}`); assert.strictEqual(cv.statement.length, 1); assert.strictEqual(cv.statement[0].balance, 1250);
    const pr = await api('POST', '/school/promote', { graduate_final: 1 });
    assert(pr.moved.some(m => m.graduated && m.learners === 1));
    assert.strictEqual((await api('GET', `/learners/${A.id}`)).class_id, g2.id); assert.strictEqual((await api('GET', `/learners/${B.id}`)).status, 'graduated');
    const tbs = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbs.debit, tbs.credit);
    ok('school: term 1 billed to 3 learners – sibling 10% and bursary 50% applied (M 6 800), optional lunch only where chosen, family payment to oldest fees, arrears M 3 800, promotion & graduation');
  }
  {
    // ---- security & cleaning sites ----
    const n0 = new Date(); const ymd = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const emp = async (f, l) => (await api('POST', '/hrm/employees', { first_name: f, last_name: l, hire_date: '2026-01-01', basic_salary: 3900, status: 'active' })).id;
    const e1 = await emp('Thabo', 'Guard'), e2 = await emp('Lerato', 'Guard'), e3 = await emp('Relief', 'Guard');
    const client = await api('POST', '/partners', { name: 'LNDC', is_customer: 1 });
    await api('POST', '/sites', { name: 'x', partner_id: client.id, billing: 'per_shift' }, true); // rate needed
    const site = await api('POST', '/sites', { name: 'LNDC Kingsway – main gate', partner_id: client.id, kind: 'security', staff_night: 2, billing: 'per_shift', rate: 450 });
    const ro = await api('POST', `/sites/${site.id}/roster`, { employee_ids: [e1, e2], from: ymd(n0), to: ymd(new Date(n0.getTime() + 2 * 86400000)), start_time: '18:00', end_time: '06:00' });
    assert.strictEqual(ro.created, 6);
    const again = await api('POST', `/sites/${site.id}/roster`, { employee_ids: [e1], from: ymd(n0), to: ymd(n0), start_time: '20:00', end_time: '23:00' });
    assert.strictEqual(again.created, 0); assert.strictEqual(again.skipped.length, 1);
    const today = await api('GET', `/shifts?from=${ymd(n0)}&to=${ymd(n0)}&site_id=${site.id}`);
    const sh1 = today.find(x => x.employee_id === e1 && String(x.start_at).startsWith(ymd(n0))), sh2 = today.find(x => x.employee_id === e2 && String(x.start_at).startsWith(ymd(n0)));
    assert(String(sh1.end_at).startsWith(ymd(new Date(n0.getTime() + 86400000)))); // night shift ends next morning
    await api('POST', `/shifts/${sh1.id}/checkin`, { at: `${ymd(n0)} 17:55:00` });
    await api('POST', `/shifts/${sh1.id}/checkout`, { at: `${ymd(new Date(n0.getTime() + 86400000))} 06:05:00` });
    const ab = await api('POST', `/shifts/${sh2.id}/absent`, { replacement_id: e3, reason: 'Sick' }); assert(ab.relief_shift_id);
    await api('POST', `/sites/${site.id}/log`, { kind: 'patrol', text: 'Perimeter patrol, all in order', employee_id: e1 });
    const inc = await api('POST', `/sites/${site.id}/incidents`, { kind: 'trespass', severity: 'medium', description: 'Person climbed fence at 02:10, chased off', employee_id: e1, action_taken: 'Supervisor informed' });
    assert(/^INC\//.test(inc.number));
    const clean = await api('POST', '/sites', { name: 'Queen II Hospital – ward block', partner_id: client.id, kind: 'cleaning', staff_day: 4, billing: 'contract', checklist: 'Floors mopped\nToilets cleaned\nBins emptied\nWindows wiped' });
    const insp = await api('POST', `/sites/${clean.id}/inspections`, { items: [{ item: 'Floors mopped', ok: 1 }, { item: 'Toilets cleaned', ok: 1 }, { item: 'Bins emptied', ok: 1 }, { item: 'Windows wiped', ok: 0, note: 'Ward 3' }], signed_by: 'Sister Mosala' });
    assert.strictEqual(insp.score, 75);
    const bleach = await api('POST', '/products', { name: 'Bleach 5 L', type: 'stock', cost: 60, price: 0, tax_id: 1, pos_visible: 0, opening_qty: 10 });
    const iss = await api('POST', `/sites/${clean.id}/issue`, { lines: [{ product_id: bleach.id, qty: 2 }] }); assert.strictEqual(iss.value, 120);
    const sv = await api('GET', `/sites/${site.id}`); assert(sv.log.length >= 4 && sv.incidents.length === 1);
    const si = await api('POST', `/sites/${site.id}/invoice`, { from: ymd(n0), to: ymd(n0) }); assert.strictEqual(si.qty, 1);
    assert.strictEqual(Number((await api('GET', `/invoices/${si.invoice_id}`)).subtotal), 450);
    await api('POST', `/sites/${site.id}/invoice`, { from: ymd(n0), to: ymd(n0) }, true);
    const rep = await api('GET', `/sites/report?from=${ymd(n0)}&to=${ymd(new Date(n0.getTime() + 86400000))}`);
    const rs = rep.sites.find(x => x.site_id === site.id); assert.strictEqual(rs.shifts, 1); assert.strictEqual(rs.absent, 1); assert.strictEqual(rs.hours, 12.17);
    assert.strictEqual(rep.sites.find(x => x.site_id === clean.id).consumables, 120);
    const tbx = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbx.debit, tbx.credit);
    ok('sites: night roster (6 shifts, clashes skipped), check-in/out, absence with relief, occurrence book, incident, cleaning inspection 75%, consumables M 120 to site, 1 shift invoiced at M 450, hours & profit per site');
  }
  {
    // ---- payment reminders: fake SMS provider on this machine ----
    const http = require('http'); const got = [];
    const srv = http.createServer((q, s2) => { let b = ''; q.on('data', c => b += c); q.on('end', () => { got.push({ url: q.url, body: b }); s2.end(q.url.includes('fail') ? 'ERR' : '{"status":"OK","id":1}'); }); });
    await new Promise(r2 => srv.listen(0, '127.0.0.1', r2)); const port = srv.address().port;
    await api('PUT', '/reminders/settings', { sms: { mode: 'http', method: 'GET', url: 'ftp://x' } }, true);
    await api('PUT', '/reminders/settings', { sms: { mode: 'http', method: 'GET', url: `http://127.0.0.1:${port}/send?to={to}&text={message}&from={sender}`, sender: 'MALUTI', success_text: 'OK' } });
    const t1 = await api('POST', '/sms/test', { to: '5800 7777' }); assert.strictEqual(t1.to, '26658007777');
    assert(decodeURIComponent(got[0].url).includes('to=26658007777') && got[0].url.includes('from=MALUTI'));
    await api('POST', '/sms/test', { to: '12' }, true);
    const due = await api('GET', '/reminders/due?source=rent');
    const pr = await api('GET', '/reminders/due?source=school');
    assert(Array.isArray(due) && Array.isArray(pr));
    // make an overdue rent invoice for sure: a tenant with a phone and an invoice due yesterday
    const ten = await api('POST', '/partners', { name: 'Late Payer', phone: '5900 0001', email: 'late@example.com', is_customer: 1 });
    const inv = await api('POST', '/invoices', { kind: 'customer_invoice', partner_id: ten.id, invoice_date: '2026-01-01', due_date: '2026-01-10', lines: [{ description: 'Rent January', qty: 1, unit_price: 2000, tax_rate: 0 }] });
    await api('POST', `/invoices/${inv.id}/post`);
    const all = await api('GET', '/reminders/due?source=invoices'); const me = all.find(x => x.partner_id === ten.id);
    assert(me && me.amount === 2000 && me.days > 30);
    const pv = await api('POST', '/reminders/preview', { source: 'invoices', partner_id: ten.id }); assert(pv.sms.includes('Late Payer') && pv.sms.includes('2000.00'));
    const sent = await api('POST', '/reminders/send', { partner_ids: [ten.id], source: 'invoices', channel: 'sms' });
    assert.strictEqual(sent.sent, 1); assert(decodeURIComponent(got[got.length - 1].url).includes('Late Payer'));
    const both = await api('POST', '/reminders/send', { partner_ids: [ten.id], source: 'invoices', channel: 'both' });
    assert.strictEqual(both.results.length, 2); // email may fail when SMTP is not set – it is logged, not lost
    const lg = await api('GET', `/reminders/log?partner_id=${ten.id}`); assert(lg.length >= 3 && lg.some(x => x.channel === 'sms' && x.status === 'sent'));
    assert((await api('GET', `/crm/activities?partner_id=${ten.id}&scope=all&status=any`)).some(a => a.type === 'sms'));
    // POST provider with a JSON body
    await api('PUT', '/reminders/settings', { sms: { mode: 'http', method: 'POST', url: `http://127.0.0.1:${port}/api`, body: '{"to":"{to}","message":"{message}"}', headers: 'Authorization: Bearer abc', success_text: 'OK' } });
    await api('POST', '/sms/test', { to: '+27 82 123 4567', message: 'Line 1\nLine "2"' });
    const jb = JSON.parse(got[got.length - 1].body); assert.strictEqual(jb.to, '27821234567'); assert.strictEqual(jb.message, 'Line 1\nLine "2"');
    await api('PUT', '/reminders/settings', { sms: { url: `http://127.0.0.1:${port}/fail`, method: 'GET', body: '' } });
    await api('POST', '/sms/test', { to: '5800 7777' }, true); // provider did not confirm
    await api('PUT', '/reminders/settings', { sms: { mode: 'log' }, auto: { enabled: 1, days: '3, 14,30', channel: 'sms', sources: ['invoices'] } });
    const st = await api('GET', '/reminders/settings'); assert.deepStrictEqual(st.auto.days, [3, 14, 30]);
    const au = await api('POST', '/reminders/run-auto', {}); assert(Array.isArray(au.results));
    srv.close();
    ok('reminders: SMS through any provider URL (GET or JSON POST, Lesotho numbers to 266…), overdue list per kind of account, personalised SMS/email, logged in CRM, automatic days 3/14/30');
  }
  {
    // ---- rooms & bookings ----
    const ymd = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const n0 = new Date(); const D = k => ymd(new Date(n0.getFullYear(), n0.getMonth(), n0.getDate() + k));
    const cash = M('Cash').id; const acct = M('Customer Account');
    const dbl = await api('POST', '/room-types', { name: 'Double', rate: 1150, capacity: 2, breakfast: 1 });
    const r5 = await api('POST', '/rooms', { name: 'Room 5', room_type_id: dbl.id }), r6 = await api('POST', '/rooms', { name: 'Room 6', room_type_id: dbl.id });
    const bk = await api('POST', '/bookings', { room_id: r5.id, guest_name: 'Teboho Lerotholi', guest_phone: '5811 2233', check_in: D(0), check_out: D(3), adults: 2, source: 'phone' });
    assert(/^BK\//.test(bk.number) && Number(bk.nights) === 3 && Number(bk.rate) === 1150);
    await api('POST', '/bookings', { room_id: r5.id, guest_name: 'Clash', check_in: D(2), check_out: D(4) }, true); // double booking
    await api('POST', '/bookings', { room_id: r5.id, guest_name: 'Too many', check_in: D(5), check_out: D(6), adults: 5 }, true);
    const free = await api('GET', `/rooms/free?check_in=${D(1)}&check_out=${D(2)}`); assert(free.some(x => x.id === r6.id) && !free.some(x => x.id === r5.id));
    await api('POST', `/bookings/${bk.id}/deposit`, { amount: 1000, method_id: cash });
    await api('POST', `/bookings/${bk.id}/charges`, { description: 'Laundry', amount: 115 }, true); // not checked in yet
    await api('POST', `/bookings/${bk.id}/checkin`);
    await api('POST', `/bookings/${bk.id}/charges`, { description: 'Laundry', amount: 115 });
    // dinner at the restaurant put on the guest's account
    const dinner = Number(P('White Bread').price) * 2;
    if (acct) {
      const tt = (await api('GET', '/pos/terminals')).find(t => t.mode === 'retail');
      const sid = tt.open_session_id || (await api('POST', '/pos/sessions/open', { terminal_id: tt.id, opening_cash: 0 })).id;
      await api('POST', '/pos/checkout', { session_id: sid, partner_id: bk.guest_id, lines: [{ product_id: P('White Bread').id, qty: 2 }], payments: [{ method_id: acct.id, amount: dinner }] });
    }
    let bv = await api('GET', `/bookings/${bk.id}`); assert.strictEqual(bv.folio.account_balance, round(dinner - 1000)); assert.strictEqual(bv.folio.balance, round(3565 + dinner - 1000)); assert.strictEqual(bv.folio.room, 3450); assert.strictEqual(bv.folio.extras_total, 115);
    const st = await api('GET', '/rooms/stats'); assert.strictEqual(st.inhouse, 1);
    const due = bv.folio.balance;
    const co = await api('POST', `/bookings/${bk.id}/checkout`, { amount: due, method_id: cash });
    assert(/^INV\//.test(co.number)); const ci = await api('GET', `/invoices/${co.invoice_id}`); assert.strictEqual(Number(ci.total), 3565); assert.strictEqual(ci.status, 'paid');
    const led = await api('GET', `/partners/${bk.guest_id}/balance`); assert.strictEqual(led.receivable, 0);
    assert.strictEqual((await api('GET', '/rooms')).find(x => x.id === r5.id).housekeeping, 'dirty');
    const bk2 = await api('POST', '/bookings', { room_id: r6.id, guest_name: 'No Show', check_in: D(1), check_out: D(2) });
    await api('POST', `/bookings/${bk2.id}/checkin`, {}, true); // arrives tomorrow
    await api('POST', `/bookings/${bk2.id}/cancel`, { no_show: 1 });
    const tbr = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbr.debit, tbr.credit);
    ok(`rooms: booking with no double-booking, deposit, check-in, laundry, check-out bill M 3 565 (3 nights + extras) paid with deposit and cash – guest account at 0; room dirty for housekeeping`);
  }
  {
    // ---- fleet & trips ----
    const cash = M('Cash').id;
    const drv = (await api('POST', '/hrm/employees', { first_name: 'Motlatsi', last_name: 'Driver', hire_date: '2026-01-01', basic_salary: 4500, status: 'active' })).id;
    const trk = await api('POST', '/vehicles', { reg_no: 'a 123 bcd', kind: 'truck', make: 'Isuzu', model: 'NPR 400', odometer: 100000, driver_id: drv, licence_expiry: '2026-11-20', insurance_expiry: '2027-06-30' });
    await api('POST', '/vehicles', { reg_no: 'A 123 BCD' }, true);
    const vl = await api('GET', '/vehicles'); const tv = vl.find(v => v.id === trk.id);
    assert.strictEqual(tv.reg_no, 'A 123 BCD'); assert(tv.equipment_id && (await api('GET', '/equipment')).some(e => e.id === tv.equipment_id));
    await api('POST', `/vehicles/${trk.id}/fuel`, { litres: 100, amount: 2100, odometer: 100000, method_id: cash });
    await api('POST', `/vehicles/${trk.id}/fuel`, { litres: 50, amount: 1050, odometer: 99000, method_id: cash }, true); // odometer back
    const cust = await api('POST', '/partners', { name: 'Maluti Mountain Brewery', is_customer: 1 });
    const t1 = await api('POST', '/trips', { vehicle_id: trk.id, partner_id: cust.id, from_place: 'Maseru', to_place: 'Mokhotlong', load_desc: '8 t beer', charge_by: 'km', rate: 18 });
    await api('POST', `/trips/${t1.id}/depart`, { odometer: 100050 });
    const t2 = await api('POST', '/trips', { vehicle_id: trk.id, partner_id: cust.id });
    await api('POST', `/trips/${t2.id}/depart`, {}, true); // truck already out
    const back = await api('POST', `/trips/${t1.id}/arrive`, { odometer: 100650, costs: 300 });
    assert.strictEqual(Number(back.qty), 600); assert.strictEqual(Number(back.amount), 10800);
    const f2 = await api('POST', `/vehicles/${trk.id}/fuel`, { litres: 120, amount: 2520, odometer: 100660, method_id: cash }); assert.strictEqual(f2.km_per_litre, 5.5);
    const ti = await api('POST', '/trips/invoice', { trip_ids: [t1.id] }); assert.strictEqual(Number((await api('GET', `/invoices/${ti.invoice_id}`)).subtotal), 10800);
    await api('POST', '/trips/invoice', { trip_ids: [t1.id] }, true);
    const taxi = await api('POST', '/vehicles', { reg_no: 'B 777 TX', kind: 'taxi', seats: 15, odometer: 250000 });
    await api('POST', `/vehicles/${taxi.id}/takings`, { amount: 950, method_id: cash, trips: 6 });
    await api('POST', `/vehicles/${taxi.id}/takings`, { amount: 950, method_id: cash }, true);
    const rep = await api('GET', '/fleet/report?from=2000-01-01&to=2999-12-31');
    const rt = rep.rows.find(x => x.vehicle_id === trk.id); assert.strictEqual(rt.income, 10800); assert.strictEqual(rt.fuel, 4620); assert.strictEqual(rt.km, 660);
    assert.strictEqual(rep.rows.find(x => x.vehicle_id === taxi.id).income, 950);
    assert(tv.expiring.some(e => e.doc === 'Licence disc'));
    const tbf = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbf.debit, tbf.credit);
    ok('fleet: truck with expiring licence disc flagged, fuel 5.5 km/l, trip charged per km (600 km × M 18) and invoiced once, one truck one trip at a time, taxi takings, profit per vehicle');
  }
  {
    // ---- equipment & party hire ----
    const cash = M('Cash').id;
    const { unitPrice } = require('../routes/hire');
    assert.strictEqual(unitPrice(3, { rate_day: 1500, rate_week: 6000 }), 4500); assert.strictEqual(unitPrice(5, { rate_day: 1500, rate_week: 6000 }), 6000);
    assert.strictEqual(unitPrice(9, { rate_day: 1500, rate_week: 6000 }), 9000); assert.strictEqual(unitPrice(0, { rate_day: 10 }), 10);
    assert.strictEqual(unitPrice(40, { rate_day: 100, rate_week: 500, rate_month: 1500 }), 2300); // month + week + 3 days
    const tent = (await api('POST', '/hire/items', { name: 'Tent 10 x 20 m', category: 'Tents', qty_owned: 2, rate_day: 1500, rate_week: 6000, deposit: 2000, replacement_cost: 25000 })).id;
    const chair = (await api('POST', '/hire/items', { name: 'Plastic chair', category: 'Chairs', qty_owned: 100, rate_day: 10, deposit: 2, replacement_cost: 250 })).id;
    await api('POST', '/hire/items', { name: 'No price' }, true);
    const day = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
    const A = await api('POST', '/hire/orders', { customer_name: 'Mme Palesa Wedding', customer_phone: '58001122', start_date: day(0), end_date: day(2), delivery_address: 'Ha Abia', delivery_fee: 300,
      lines: [{ item_id: tent, qty: 2 }, { item_id: chair, qty: 80 }] });
    assert.strictEqual(Number(A.deposit_required), 4160);
    await api('POST', '/hire/orders', { partner_id: A.partner_id, start_date: day(1), end_date: day(1), lines: [{ item_id: tent, qty: 1 }] }, true); // tents all booked
    await api('POST', '/hire/orders', { partner_id: A.partner_id, start_date: day(1), end_date: day(1), lines: [{ item_id: chair, qty: 30 }] }, true); // only 20 chairs left
    const B = await api('POST', '/hire/orders', { partner_id: A.partner_id, start_date: day(5), end_date: day(6), lines: [{ item_id: tent, qty: 2 }] }); // after A is back
    const av = await api('GET', `/hire/available?from=${day(1)}&to=${day(1)}`); assert.strictEqual(av.find(x => x.id === chair).free, 20);
    await api('POST', `/hire/orders/${A.id}/handover`, { deposit: 3000, method_id: cash }, true); // short deposit – nothing is booked
    await api('POST', `/hire/orders/${A.id}/handover`, { deposit: 4160, method_id: cash });
    await api('POST', `/hire/orders/${A.id}/settle`, {}, true); // not back yet
    // three days later: tents back (one torn), 75 chairs back, 5 chairs lost
    const ret = day(3);
    const o1 = await api('GET', `/hire/orders/${A.id}`);
    const lt = o1.lines.find(l => l.item_id === tent), lc = o1.lines.find(l => l.item_id === chair);
    await api('POST', `/hire/orders/${A.id}/return`, { date: ret, lines: [{ line_id: lc.id, qty: 90 }] }, true); // more than out
    await api('POST', `/hire/orders/${A.id}/return`, { date: ret, lines: [{ line_id: lt.id, qty: 2, damaged: 1, damage_charge: 800, note: 'torn side wall' }] });
    let o2 = await api('GET', `/hire/orders/${A.id}`); assert.strictEqual(o2.status, 'out');
    await api('POST', `/hire/orders/${A.id}/return`, { date: ret, lines: [{ line_id: lc.id, qty: 75, lost: 5 }] });
    o2 = await api('GET', `/hire/orders/${A.id}`); assert.strictEqual(o2.status, 'returned');
    assert.strictEqual(o2.bill.total, 13750); assert.strictEqual(o2.bill.to_pay, 9590); // 2×4500 + 80×30 + 800 + 5×250 + 300 delivery
    const items = await api('GET', '/hire/items');
    assert.strictEqual(Number(items.find(i => i.id === tent).qty_out_of_service), 1); assert.strictEqual(Number(items.find(i => i.id === chair).qty_owned), 95);
    await api('POST', `/hire/orders/${B.id}/handover`, { date: day(5), deposit: 4000, method_id: cash }, true); // a tent is still torn
    await api('POST', `/hire/items/${tent}/repaired`, { qty: 1 });
    const st = await api('POST', `/hire/orders/${A.id}/settle`, { amount: 9590, method_id: cash });
    const inv = await api('GET', `/invoices/${st.invoice_id}`);
    assert.strictEqual(Number(inv.total), 13750); assert.strictEqual(inv.status, 'paid'); assert.strictEqual(st.deposit_applied, 4160);
    { const ac = await api('GET', '/accounts'); const h = ac.find(x => x.code === '4880'); assert(h && h.name === 'Hire income' && Number(h.balance) !== 0, 'hire income has its own account');
      assert.strictEqual(ac.find(x => x.code === '4900').name, 'Sales Returns & Refunds'); }
    // reservation with a deposit cancelled: a fee kept, the rest refunded
    await api('POST', `/hire/orders/${B.id}/deposit`, { amount: 500, method_id: cash });
    await api('POST', `/hire/orders/${B.id}/cancel`, { fee: 100, refund_method_id: cash, reason: 'date moved' });
    // deposit bigger than the bill: the rest goes back
    const C = await api('POST', '/hire/orders', { partner_id: A.partner_id, start_date: day(0), end_date: day(1), deposit_required: 100, lines: [{ item_id: chair, qty: 1 }] });
    await api('POST', `/hire/orders/${C.id}/handover`, { deposit: 100, method_id: cash });
    await api('PUT', `/hire/orders/${C.id}`, { end_date: day(4) });
    await api('POST', `/hire/orders/${C.id}/return`, { date: day(1), lines: [{ line_id: (await api('GET', `/hire/orders/${C.id}`)).lines[0].id, qty: 1 }] });
    await api('POST', `/hire/orders/${C.id}/settle`, {}, true); // refund method needed
    const sc = await api('POST', `/hire/orders/${C.id}/settle`, { refund_method_id: cash }); assert.strictEqual(sc.refunded, 90);
    const tbh = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbh.debit, tbh.credit);
    const dep = tbh.rows.find(x => x.code === '2420'); assert(!dep || Math.abs(Number(dep.debit) - Number(dep.credit)) < 0.01);
    const rep = await api('GET', `/hire/report?from=${day(-1)}&to=${day(10)}`);
    assert(rep.rows.find(x => x.item_id === tent).hire_income === 9000);
    const stt = await api('GET', '/hire/stats'); assert.strictEqual(stt.out_now, 0);
    ok('hire: no over-booking of tents and chairs, deposit required at hand-over, part returns with damage and losses, cheapest day/week rate, bill M 13 750 less deposit, torn tent blocks the next hire until repaired, cancellation fee, deposit refund');
  }
  {
    // ---- patients & dispensing ----
    const cash = M('Cash').id;
    const { allergyHit } = require('../routes/clinic');
    assert(allergyHit('Penicillin', 'Amoxicillin 500mg caps')); assert(allergyHit('sulpha drugs, aspirin', 'Co-trimoxazole 480mg')); assert(!allergyHit('None known', 'Amoxicillin')); assert(!allergyHit('Penicillin', 'Paracetamol 500mg'));
    const vat = (await api('GET', '/taxes'))[0].id;
    const amox = await api('POST', '/products', { name: 'Amoxicillin 500mg caps', type: 'stock', uom: 'Cap', price: 3, cost: 1, tax_id: vat, track_batches: 1 });
    const para = await api('POST', '/products', { name: 'Paracetamol 500mg tabs', type: 'stock', uom: 'Tab', price: 1, cost: 0.3, tax_id: vat, track_batches: 1 });
    const gp = await api('POST', '/products', { name: 'Consultation – GP', type: 'service', price: 350, tax_id: vat });
    const supp = (await api('GET', '/partners?is_supplier=1'))[0];
    const po = await api('POST', '/purchases', { supplier_id: supp.id, lines: [{ product_id: amox.id, qty: 20, unit_cost: 1, tax_rate: 0 }, { product_id: amox.id, qty: 100, unit_cost: 1, tax_rate: 0 }, { product_id: para.id, qty: 200, unit_cost: 0.3, tax_rate: 0 }] });
    await api('POST', `/purchases/${po.id}/confirm`); const pol = (await api('GET', `/purchases/${po.id}`)).lines;
    await api('POST', `/purchases/${po.id}/receive`, { lines: [{ line_id: pol[0].id, qty: 20, batch_no: 'AMX-OLD', expiry_date: '2026-01-31' }, { line_id: pol[1].id, qty: 100, batch_no: 'AMX-27', expiry_date: '2027-12-31' }, { line_id: pol[2].id, qty: 200, batch_no: 'PCM-28', expiry_date: '2028-06-30' }] });
    const aid = await api('POST', '/medical-aids', { name: 'LNIG Medical Aid' });
    await api('POST', '/patients', { first_name: 'X', medical_aid_id: aid.id }, true); // member number needed
    const pt = await api('POST', '/patients', { first_name: 'Thabo', last_name: 'Mokoena', dob: '1990-05-14', sex: 'M', phone: '58123456', allergies: 'Penicillin', medical_aid_id: aid.id, medical_aid_no: 'LN-55123' });
    assert(pt.file_no && pt.age >= 36 && pt.partner_id);
    await api('POST', '/visits', { patient_id: pt.id, reason: 'Sore throat', temp: 98.6 }, true); // Fahrenheit refused
    const v = await api('POST', '/visits', { patient_id: pt.id, reason: 'Sore throat, fever', temp: 38.2, bp_sys: 125, bp_dia: 82, pulse: 96 });
    assert.strictEqual(v.queue_no >= 1, true);
    await api('POST', '/visits', { patient_id: pt.id }, true); // already waiting
    await api('POST', `/visits/${v.id}/start`);
    await api('POST', `/visits/${v.id}/done`, {}, true); // no diagnosis yet
    await api('PUT', `/visits/${v.id}`, { history: '3 days sore throat', exam: 'Inflamed tonsils, no exudate', diagnosis: 'Acute tonsillitis', icd10: 'J03.9', plan: 'Analgesia, fluids', sick_note_days: 2 });
    await api('POST', `/visits/${v.id}/items`, { kind: 'service', product_id: gp.id });
    let e = await api('POST', `/visits/${v.id}/items`, { kind: 'medicine', product_id: amox.id, qty: 15 }, true); assert(/ALLERGY/.test(JSON.stringify(e)));
    e = await api('POST', `/visits/${v.id}/items`, { kind: 'medicine', product_id: amox.id, qty: 15, override_allergy: 1 }, true); assert(/expired/.test(JSON.stringify(e)));
    await api('POST', `/visits/${v.id}/items`, { kind: 'medicine', product_id: para.id, qty: 20, dosage: '2 tablets 3 times a day', duration: '3 days' });
    await api('POST', `/visits/${v.id}/items`, { kind: 'medicine', product_id: para.id, qty: 500 }, true); // not enough stock
    await api('POST', `/visits/${v.id}/done`);
    const bill = await api('POST', `/visits/${v.id}/bill`, { bill_to: 'medical_aid', copay: 100, amount: 100, method_id: cash });
    const ai = await api('GET', `/invoices/${bill.invoice_id}`), ci = await api('GET', `/invoices/${bill.copay_invoice_id}`);
    assert.strictEqual(Number(ai.total), 270); assert.strictEqual(ai.partner_id, aid.id); assert.strictEqual(Number(ci.total), 100); assert.strictEqual(ci.status, 'paid');
    assert.strictEqual(Number((await api('GET', `/products/${para.id}`)).stock_qty), 180);
    await api('POST', `/visits/${v.id}/bill`, { bill_to: 'patient' }, true); // billed once
    { const ac = await api('GET', '/accounts'); const m = ac.find(x => x.code === '4960'); assert(m && m.name === 'Medical & consultation fees' && Number(m.balance) !== 0, 'medical fees have their own account');
      assert.strictEqual(ac.find(x => x.code === '4950').name, 'Stock Count Gains'); }
    const claims = await api('GET', '/clinic/claims'); assert(claims.some(x => x.invoice_id === bill.invoice_id && Number(x.open) === 270 && x.medical_aid_no === 'LN-55123'));
    // pharmacy walk-in with a new patient, paid in full
    const w = await api('POST', '/visits', { kind: 'pharmacy', patient: { first_name: 'Lineo', last_name: 'Ramone', phone: '62000111' } });
    await api('POST', `/visits/${w.id}/items`, { kind: 'medicine', product_id: para.id, qty: 10, dosage: '1-2 tabs when needed, max 8 a day' });
    const wb = await api('POST', `/visits/${w.id}/bill`, { bill_to: 'patient', amount: 10, method_id: cash });
    assert.strictEqual((await api('GET', `/invoices/${wb.invoice_id}`)).status, 'paid');
    const rep = await api('GET', '/clinic/report?from=2000-01-01&to=2999-12-31');
    assert.strictEqual(rep.register.filter(x => /Paracetamol/.test(x.description)).length, 2); assert(rep.diagnoses.some(x => x.icd10 === 'J03.9'));
    const pf = await api('GET', `/patients/${pt.id}`); assert(pf.visits.length === 1 && pf.medicines.length === 1);
    const tbp = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbp.debit, tbp.credit);
    ok('patients: queue with vital-sign checks, notes & ICD-10 diagnosis, penicillin allergy blocks amoxicillin, expired batch refused, billed to medical aid M 270 + co-payment M 100 paid, stock dispensed, pharmacy walk-in, dispensing register, claims list');
  }
  {
    // ---- farm ----
    const vat = (await api('GET', '/taxes'))[0].id;
    const mk = (name, uom, cost, qtyIn, price = 0) => api('POST', '/products', { name, type: 'stock', uom, cost, price, tax_id: vat, opening_qty: qtyIn });
    const mash = await mk('Layer mash 50kg', 'Bag', 400, 10), vac = await mk('Newcastle vaccine', 'Dose', 120, 5), eggs = await mk('Eggs tray 30', 'Tray', 45, 0, 75), maize = await mk('Maize 50kg bag', 'Bag', 150, 0, 260);
    const g = await api('POST', '/farm/groups', { name: 'Layers house 1', kind: 'poultry', species: 'chicken', purpose: 'eggs', head_count: 500, produce_id: eggs.id });
    await api('POST', '/farm/logs', { kind: 'feed', group_id: g.id, product_id: mash.id, qty: 2 });
    await api('POST', '/farm/logs', { kind: 'feed', group_id: g.id, product_id: mash.id, qty: 100 }, true); // not that much in stock
    await api('POST', '/farm/logs', { kind: 'feed', group_id: g.id, product_id: mash.id, qty: 1, date: '2999-01-01' }, true); // future
    await api('POST', '/farm/logs', { kind: 'feed', product_id: mash.id, qty: 1 }, true); // for whom?
    const due = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    await api('POST', '/farm/logs', { kind: 'vaccinate', group_id: g.id, product_id: vac.id, qty: 1, next_due: due });
    await api('POST', '/farm/logs', { kind: 'production', group_id: g.id, produced_qty: 15 });
    await api('POST', '/farm/logs', { kind: 'death', group_id: g.id, qty: 3, note: 'heat' });
    const gg = await api('GET', `/farm/groups/${g.id}`);
    assert.strictEqual(gg.heads, 497); assert.strictEqual(gg.produced_today, 15); assert.strictEqual(gg.cost_30, 920);
    assert.strictEqual(Number((await api('GET', `/products/${mash.id}`)).stock_qty), 8); assert.strictEqual(Number((await api('GET', `/products/${eggs.id}`)).stock_qty), 15);
    assert((await api('GET', '/farm/due')).some(x => x.product_id === vac.id && x.group_id === g.id));
    // cattle: a cow, her calf, the calf sold
    const herd = await api('POST', '/farm/groups', { name: 'Nguni herd', species: 'cattle', purpose: 'beef' });
    const cow = await api('POST', '/farm/animals', { tag: 'LS-0001', species: 'cattle', breed: 'Nguni', sex: 'F', birth_date: '2021-09-01', group_id: herd.id, cost: 9000 });
    await api('POST', '/farm/animals', { tag: 'LS-0001', species: 'cattle' }, true); // tag used
    await api('POST', `/farm/animals/${cow.id}/birth`, { young: [{ tag: 'LS-0002', sex: 'M', weight: 28 }] });
    const calf = (await api('GET', '/farm/animals?q=LS-0002'))[0]; assert.strictEqual(calf.mother_tag, 'LS-0001'); assert.strictEqual(calf.acquired, 'born');
    const buyer = await api('POST', '/partners', { name: 'Maseru Abattoir', is_customer: 1 });
    const sold = await api('POST', `/farm/animals/${calf.id}/exit`, { kind: 'sold', partner_id: buyer.id, amount: 3000, weight: 180 });
    assert.strictEqual(Number((await api('GET', `/invoices/${sold.invoice_id}`)).total), 3000);
    await api('POST', `/farm/animals/${calf.id}/exit`, { kind: 'died' }, true); // already sold
    await api('POST', '/farm/logs', { kind: 'weigh', animal_id: cow.id, weight: 412 });
    assert.strictEqual(Number((await api('GET', `/farm/animals/${cow.id}`)).weight), 412);
    // a maize field
    const fl = await api('POST', '/farm/fields', { name: 'Lower field', size_ha: 2 });
    const se = await api('POST', '/farm/seasons', { field_id: fl.id, crop: 'maize', variety: 'PAN 6479', planted_on: '2026-10-15', produce_id: maize.id });
    await api('POST', '/farm/logs', { kind: 'labour', season_id: se.id, cost: 500, note: 'tractor ploughing' });
    await api('POST', '/farm/logs', { kind: 'harvest', season_id: se.id, produced_qty: 40, final: 1 });
    const ss = await api('GET', `/farm/seasons/${se.id}`); assert.strictEqual(ss.status, 'harvested'); assert.strictEqual(ss.harvested, 40);
    assert.strictEqual(Number((await api('GET', `/products/${maize.id}`)).stock_qty), 40);
    const rep = await api('GET', '/farm/report?from=2000-01-01&to=2999-12-31');
    const rg = rep.groups.find(x => x.id === g.id); assert.strictEqual(rg.costs, 920); assert.strictEqual(rg.produced, 15); assert.strictEqual(rg.deaths, 3);
    assert.strictEqual(rep.groups.find(x => x.id === herd.id).animal_sales, 3000); assert(rep.herd.find(h => h.species === 'cattle').born === 1);
    assert.strictEqual(rep.seasons.find(x => x.id === se.id).cost_per_ha, 250);
    const tbf = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbf.debit, tbf.credit);
    ok('farm: layers fed and vaccinated from stock (next dose due listed), 15 trays of eggs into stock, 3 deaths off the flock, cow calves, calf sold on an invoice, maize field ploughed and 40 bags harvested into stock, results per flock and per hectare');
  }
  {
    // ---- campaigns ----
    await api('PUT', '/reminders/settings', { sms: { mode: 'log' } });
    const mkp = (name, phone, extra = {}) => api('POST', '/partners', { name, phone, is_customer: 1, tags: 'gold club', ...extra });
    const a1 = await mkp('Palesa VIP', '58110001', { birthday: '1990-03-14' }), a2 = await mkp('Thato VIP', '58110002');
    await mkp('No Phone VIP', null); const a4 = await mkp('Opted Out VIP', '58110004');
    await api('PUT', `/partners/${a4.id}/opt-out`, { opt_out: 1 });
    const pv = await api('POST', '/campaigns/preview', { channel: 'sms', audience: { tags: 'gold club' }, message: 'Hi {first_name}, 20% off this weekend at {company}!' });
    assert.strictEqual(pv.count, 2); assert(/Hi Palesa|Hi Thato/.test(pv.sms_text)); assert.strictEqual(pv.sms_total, 2 * pv.sms_parts);
    assert.strictEqual((await api('POST', '/campaigns/preview', { channel: 'sms', audience: { tags: 'gold club', birthday_month: 3 } })).count, 1);
    const cp = await api('POST', '/campaigns', { name: 'Weekend special', channel: 'sms', audience: { tags: 'gold club' }, message: 'Hi {first_name}, 20% off this weekend!' });
    await api('POST', `/campaigns/${cp.id}/schedule`, { at: '2001-01-01T09:00' }, true); // in the past
    const res1 = await api('POST', `/campaigns/${cp.id}/send`, {}); assert.strictEqual(res1.sent, 2); assert.strictEqual(res1.failed, 0);
    await api('POST', `/campaigns/${cp.id}/send`, {}, true); // only once
    const cd = await api('GET', `/campaigns/${cp.id}`); assert.strictEqual(cd.status, 'sent'); assert(!cd.log.some(x => x.partner_id === a4.id));
    const later = await api('POST', '/campaigns', { name: 'Later', channel: 'sms', audience: { group: 'customers' }, message: 'Hello' });
    await api('POST', `/campaigns/${later.id}/schedule`, { at: new Date(Date.now() + 86400000).toISOString().slice(0, 16) });
    assert.strictEqual((await api('GET', `/campaigns/${later.id}`)).status, 'scheduled');
    await api('POST', `/campaigns/${later.id}/cancel`);
    ok('campaigns: VIP audience (opted-out and no-phone skipped), birthday month, personalised SMS sent once to 2, scheduling in the future only');
  }
  {
    // ---- recruitment & appraisals ----
    const op = await api('POST', '/recruitment/openings', { title: 'Cashier', positions: 1, salary_from: 3500, salary_to: 4500, closing_date: '2026-12-15' });
    const ap1 = await api('POST', '/recruitment/applicants', { opening_id: op.id, first_name: 'Rethabile', last_name: 'Molapo', phone: '58220001', source: 'facebook', rating: 4 });
    await api('POST', '/recruitment/applicants', { opening_id: op.id, first_name: 'Dup', phone: '58220001' }, true); // same phone
    const ap2 = await api('POST', '/recruitment/applicants', { opening_id: op.id, first_name: 'Mpho', phone: '58220002', source: 'walk_in' });
    await api('POST', `/recruitment/applicants/${ap1.id}/stage`, { stage: 'interview' }, true); // needs a date
    const iv = await api('POST', `/recruitment/applicants/${ap1.id}/stage`, { stage: 'interview', interview_at: '2026-11-20T10:00', interviewer: 'Manager', notify: 1 });
    assert.strictEqual(iv.sms, 'sent'); assert.strictEqual(iv.applicant.stage, 'interview');
    await api('POST', `/recruitment/applicants/${ap2.id}/hire`, { basic_salary: 3800 }, true); // no surname yet
    const h = await api('POST', `/recruitment/applicants/${ap1.id}/hire`, { basic_salary: 4000, hire_date: '2026-12-01' });
    const emp = (await api('GET', '/hrm/employees')).find(e => e.id === h.employee_id); assert(emp && emp.job_title === 'Cashier' && Number(emp.basic_salary) === 4000);
    assert.strictEqual(h.filled, true); assert.strictEqual((await api('GET', `/recruitment/openings/${op.id}`)).status, 'filled');
    await api('POST', `/recruitment/applicants/${ap2.id}/stage`, { stage: 'rejected', reject_reason: 'position filled', notify: 1 });
    // appraisal with weighted scores and a salary increase
    const pr = await api('POST', '/appraisals', { employee_id: h.employee_id, period: '2026' });
    await api('POST', '/appraisals', { employee_id: h.employee_id, period: '2026' }, true); // one per period
    await api('POST', `/appraisals/${pr.id}/close`, {}, true); // not scored
    const scores = pr.scores.map((x, i) => ({ id: x.id, score: i === 0 ? 5 : 3 })); // quality (weight 2) = 5, the other five = 3
    const up = await api('PUT', `/appraisals/${pr.id}`, { scores, strengths: 'Accurate cash-ups', goals: 'Learn stock counts', increase_pct: 5, status: 'discussed' });
    assert.strictEqual(Number(up.overall), 3.57);
    const cl = await api('POST', `/appraisals/${pr.id}/close`, { apply_increase: 1 }); assert.strictEqual(cl.new_salary, 4200);
    await api('PUT', `/appraisals/${pr.id}`, { strengths: 'x' }, true); // closed
    ok('recruitment: cashier job, 2 applicants (duplicate phone refused), interview SMS, hired into HR at M 4 000 and job filled, regret SMS; appraisal weighted 3.57 and 5% increase to M 4 200');
  }
  {
    // ---- activation with a My Wallet agent number and password (no trial, no codes, no expiry) ----
    const A = require('../services/activation'); const dbm = require('../db');
    let st = await api('GET', '/activation'); assert(!st.activated && st.demo && !st.locked && /^[0-9A-F]{4}-/.test(st.install_id)); // set up with demo data: demo mode
    // a real business that has not activated yet: selling stops, everything else keeps working
    const saved = await A.get();
    await dbm.setSetting('activation', { ...saved, v2: true, demo: false, trial_start: undefined });
    st = await api('GET', '/activation'); assert(st.locked && !st.activated);
    const cust = (await api('GET', '/partners?is_customer=1'))[0];
    const inv = await api('POST', '/invoices', { kind: 'customer_invoice', partner_id: cust.id, lines: [{ description: 'Test', qty: 1, unit_price: 100, tax_rate: 0 }] });
    const lockedMsg = await api('POST', `/invoices/${inv.id}/post`, {}, true); assert(/not activated/.test(JSON.stringify(lockedMsg)));
    // not yet a My Wallet agent: the application with KYC documents still goes to My Wallet
    await api('PUT', '/activation/kyc', { path: 'documents' });
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    for (const doc of ['owner_id', 'registration', 'address']) st = await api('POST', '/activation/documents', { doc, filename: doc + '.png', data_url: png });
    const sub = await api('POST', '/activation/submit', {}); assert(sub.request_text.includes(st.install_id)); assert.strictEqual(sub.kyc_email, 'kyc@smartelmoney.com');
    if (smtpPort) { await new Promise(r => setTimeout(r, 300)); assert(sub.emailed && mails.some(m => /kyc@smartelmoney\.com/.test(m) && /ACTIVATION REQUEST/.test(m)), 'KYC request email'); }
    const zr = await fetch(base + '/api/activation/pack', { headers: { Authorization: 'Bearer ' + token } }); assert(zr.ok && (zr.headers.get('content-type') || '').includes('zip'));
    // activation: the owner enters the agent number and password once
    await api('POST', '/activation/agent', { agent_no: 'x', password: 'secret1' }, true);
    await api('POST', '/activation/agent', { agent_no: 'AG-204451', password: '1' }, true);
    await api('POST', '/users', { name: 'Ntate Shop Manager', username: 'shopmgr', password: 'manager1', role: 'manager' });
    const mgrTok = (await api('POST', '/login', { username: 'shopmgr', password: 'manager1' })).token;
    { const keep = token; token = mgrTok; await api('POST', '/activation/agent', { agent_no: 'AG-204451', password: 'MyWallet#1' }, true); token = keep; } // only the owner / an administrator
    st = await api('POST', '/activation/agent', { agent_no: 'ag 204451', password: 'MyWallet#1' });
    assert(st.activated && !st.locked && st.mode === 'agent' && st.agent.number.endsWith('4451') && !JSON.stringify(st).includes('MyWallet#1') && !('expires' in st) && st.agent.check === 'local');
    assert(!JSON.stringify(await dbm.getSetting('activation')).includes('MyWallet#1')); // only a one-way hash is kept
    await api('POST', `/invoices/${inv.id}/post`, {});
    // the owner signs in with the agent number and password (spaces / dashes / case do not matter); a wrong password does not
    const ag = await api('POST', '/login', { username: 'AG-204451', password: 'MyWallet#1' }); assert(ag.token && ag.user.role === 'admin');
    await api('POST', '/login', { username: 'AG204451', password: 'wrong-one' }, true);
    // an install activated with an old activation code stays activated – its end date no longer applies
    await dbm.setSetting('activation', { install_id: saved.install_id, v2: true, licence: { v: 1, i: saved.install_id, b: 'Old', d: '2024-01-01', e: '2025-01-01' } });
    assert((await api('GET', '/activation')).activated);
    st = await api('POST', '/activation/agent', { agent_no: 'AG204451', password: 'MyWallet#1' }); assert(st.activated);
    ok('activation: demo mode for practice installs, not activated → selling paused; My Wallet application with KYC documents; owner activates once with agent number + password (no trial, no codes, no expiry), owner can sign in with them, only a hash is kept; old code activations stay valid');
  }
  {
    // ---- Smartel POS backend adapter (mock pos-api + syncd): services, digital tenders, sealed envelopes, recalls, Thoki, bulk wages ----
    const mock = await require('./mock-smartel').start(0);
    const TID = '7f3c2a10-0000-4000-8000-00000000a001';
    mock.state.terminals.add(TID); mock.state.otp = '90817';
    const dbm = require('../db');
    await api('PUT', '/smartel/settings', { enabled: true, pos_api_url: mock.url, syncd_url: 'ftp://x' }, true); // must be http(s)
    await api('PUT', '/smartel/settings', { enabled: true, pos_api_url: mock.url, syncd_url: mock.url, auth: 'gateway', merchant_id: 'M-1', npr: 'block', gps_lat: -29.31, gps_lng: 27.48 });
    await api('PUT', `/smartel/terminals/${retail.id}`, { terminal_uuid: 'not a uuid!' }, true);
    await api('PUT', `/smartel/terminals/${retail.id}`, { terminal_uuid: TID });
    const tst = await api('POST', '/smartel/test', {}); assert(tst.pos_api.ok && tst.syncd.ok && tst.till.ok, JSON.stringify(tst));
    let cat2 = await api('GET', `/pos/catalog?terminal_id=${retail.id}`);
    assert(cat2.smartel.enabled && cat2.smartel.till_linked && cat2.smartel.ops.length === 9);
    const MW = cat2.methods.find(m => m.plugin_id === 'smartel:mywallet'); assert(MW && MW.account_code === '1150');
    assert(!(await api('GET', `/pos/catalog?terminal_id=${rest.id}`)).methods.some(m => m.plugin_id === 'smartel:mywallet')); // not on unlinked tills
    const tt = (await api('GET', '/pos/terminals')).find(t => t.id === retail.id);
    const psid = tt.open_session_id || (await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 0 })).id;
    const before = (await api('GET', `/pos/sessions/${psid}`)).expected_cash_now;
    // cash deposit: check → confirm → completed, cash into the drawer
    await api('POST', '/smartel/ops', { pos_session_id: psid, op: 'dep', fields: { cell: '123', amount: 100 } }, true); // not a Lesotho number
    let r = await api('POST', '/smartel/ops', { pos_session_id: psid, op: 'dep', fields: { cell: '5812 3456', amount: 100 } });
    const SID = r.session_uuid; assert.strictEqual(r.op.state, 'checked'); assert(r.op.fee > 0 && r.op.counterparty);
    r = await api('POST', `/smartel/ops/${r.op.id}/confirm`, {}); assert.strictEqual(r.op.state, 'completed'); assert.strictEqual(Number(r.op.cash), 100);
    // withdrawal with the customer's OTP: wrong PIN refused (and never stored), right one pays out
    r = await api('POST', '/smartel/ops', { pos_session_id: psid, session_uuid: SID, op: 'wd', fields: { cell: '62123456', amount: 50 } }); assert(r.op.needs_otp);
    const wdId = r.op.id;
    await api('POST', `/smartel/ops/${wdId}/confirm`, { otp: '99999' }, true);
    r = await api('POST', `/smartel/ops/${wdId}/confirm`, { otp: mock.state.otp }); assert.strictEqual(Number(r.op.cash), -50);
    const stored = await dbm.query('SELECT fields, result FROM smartel_ops'); assert(!JSON.stringify(stored).includes(mock.state.otp), 'OTP must never be stored');
    // a service MyWallet does not answer stays "unknown", blocks the customer, is never re-sent, then resolves from history
    r = await api('POST', '/smartel/ops', { pos_session_id: psid, session_uuid: SID, op: 'airtime', fields: { network: 'vcl', cell: '58123456', amount: 777 } });
    const confirmsBefore = mock.state.confirms;
    r = await api('POST', `/smartel/ops/${r.op.id}/confirm`, {}); assert.strictEqual(r.op.state, 'unknown'); assert(r.session.blocked);
    await api('POST', `/smartel/ops/${r.op.id}/confirm`, {}); assert.strictEqual(mock.state.confirms, confirmsBefore + 1, 'never resend an unknown service');
    await api('POST', `/smartel/ops/${r.op.id}/cancel`, {}, true);
    const bread = P('White Bread');
    await api('POST', '/pos/checkout', { session_id: psid, smartel_session: SID, lines: [{ product_id: bread.id, qty: 1 }], payments: [{ method_id: M('Cash').id, amount: 18 }] }, true); // blocked
    r = await api('POST', `/smartel/ops/${r.op.id}/refresh`, {}); assert.strictEqual(r.op.state, 'completed'); assert(!r.session.blocked);
    // goods + the three services close as ONE receipt; other tenders than cash/card/MyWallet/Switch are refused on this till
    await api('POST', '/pos/checkout', { session_id: psid, smartel_session: SID, lines: [{ product_id: bread.id, qty: 1 }], payments: [{ method_id: M('M-Pesa').id, amount: 18, reference: 'X1' }] }, true);
    let co2 = await api('POST', '/pos/checkout', { session_id: psid, smartel_session: SID, lines: [{ product_id: bread.id, qty: 2 }], payments: [{ method_id: M('Cash').id, amount: 50 }] });
    assert.strictEqual(co2.order.services.length, 3); assert.strictEqual(co2.order.net_cash, round(100 - 50 + 777 + 36));
    const after = (await api('GET', `/pos/sessions/${psid}`)).expected_cash_now; assert.strictEqual(round(after - before), round(100 - 50 + 777 + 36), 'drawer = net of every cash effect (BR-07)');
    assert.strictEqual(mock.state.sessions.get(SID).state, 'closed');
    // MyWallet tender: request → customer pays on the phone → PAID → sale; a split with cash is refused
    const cola = P('Dishwashing'); const due = cola.price * 2;
    let it = await api('POST', '/smartel/intents', { pos_session_id: psid, method_id: MW.id, amount: due });
    const SID2 = it.session_uuid; assert(it.intent.qr_svg && it.intent.state === 'PRESENTED');
    await api('POST', '/pos/checkout', { session_id: psid, smartel_session: SID2, lines: [{ product_id: cola.id, qty: 2 }], payments: [{ method_id: MW.id, amount: due, intent_id: it.intent.id }] }, true); // not paid yet
    it = { intent: await api('GET', `/smartel/intents/${it.intent.id}`) }; assert(it.intent.paid);
    await api('POST', '/pos/checkout', { session_id: psid, smartel_session: SID2, lines: [{ product_id: cola.id, qty: 2 }], payments: [{ method_id: MW.id, amount: due - 5, intent_id: it.intent.id }, { method_id: M('Cash').id, amount: 5 }] }, true);
    const co3 = await api('POST', '/pos/checkout', { session_id: psid, smartel_session: SID2, lines: [{ product_id: cola.id, qty: 2 }], payments: [{ method_id: MW.id, amount: due, intent_id: it.intent.id }] });
    assert(co3.order.payments[0].reference);
    // services-only customer: non-fiscal session receipt
    r = await api('POST', '/smartel/ops', { pos_session_id: psid, op: 'lec', fields: { meter: '04123456789', cell: '58123456', amount: 60 } });
    await api('POST', `/smartel/ops/${r.op.id}/confirm`, {});
    const fin = await api('POST', `/smartel/sessions/${r.session_uuid}/finish`, {}); assert(/^SVC\//.test(fin.receipt_no) && fin.net_cash === 60);
    // push: syncd checks every hash and the chain, applies sale v2 envelopes
    const pu = await api('POST', '/smartel/push', {}); assert.strictEqual(pu.rejected, 0, JSON.stringify(await api('GET', '/smartel/outbox?status=rejected')));
    assert(mock.state.envelopes.filter(e => e.type === 'sale').length === 3);
    const sale1 = mock.state.envelopes.find(e => e.body.receiptNo === co2.order.number); assert.strictEqual(sale1.body.svcs.length, 3); assert.strictEqual(sale1.body.netCashMinor, Math.round((100 - 50 + 777 + 36) * 100));
    assert(sale1.body.lines[0].gtin === '06001234000051' && sale1.body.gps);
    assert((await api('GET', `/smartel/verify/${retail.id}`)).ok);
    // books: agency cash clearing holds service cash, commission receivable, digital takings due; TB balances
    const stt = await api('GET', '/smartel/status');
    assert.strictEqual(stt.balances.agency_clearing, round(100 - 50 + 777 + 60)); assert.strictEqual(stt.balances.digital_due, due); assert(stt.balances.commission_due > 0);
    const tbs = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbs.debit, tbs.credit);
    await api('POST', '/smartel/settle', { kind: 'digital', amount: due }); assert.strictEqual((await api('GET', '/smartel/status')).balances.digital_due, 0);
    // change log: recall (priority) blocks the product and is acknowledged; catalogue links; price update; Thoki float line
    mock.addChange('recall', { entity: 'recall', entityId: 'R-1', payload: { recallId: 'R-1', gtin: '06001234000051', reason: 'Mould found' } });
    mock.addChange('catalogue', { entity: 'catalogue', entityId: 'SP-MILK', payload: { productId: 'SP-MILK', gtin: '06001234000075', name: 'Full Cream Milk 1L' } });
    mock.addChange('prices', { entity: 'prices', entityId: 'SP-MILK', payload: { productId: 'SP-MILK', priceMinor: 2250 } });
    mock.addChange('credit', { entity: 'thoki_decision', entityId: 'M-1', payload: { merchantId: 'M-1', asOf: '2026-11-05', float_limit_minor: 250000, arrears_minor: 0, stock_advance_minor: 100000, pd_bp: 420 } });
    const pl = await api('POST', '/smartel/pull', {}); assert(pl.recall === 1 && pl.catalogue === 1 && pl.prices === 1 && pl.credit === 1, JSON.stringify(pl));
    cat2 = await api('GET', `/pos/catalog?terminal_id=${retail.id}`); assert.strictEqual(cat2.smartel.blocked[bread.id].kind, 'recalled');
    assert.strictEqual(cat2.products.find(p => p.id === P('Full Cream').id).price, 22.5);
    await api('POST', '/pos/checkout', { session_id: psid, lines: [{ product_id: bread.id, qty: 1 }], payments: [{ method_id: M('Cash').id, amount: 18 }] }, true);
    assert(mock.state.cursors[`${TID}:recall`] === 1);
    assert.strictEqual((await api('GET', '/smartel/status')).credit.float_limit, 2500);
    await api('POST', '/smartel/push', {}); assert(mock.state.envelopes.some(e => e.type === 'recall_ack' && e.body.recallId === 'R-1'));
    // National Product Register: barcodes not registered are refused; scan flag sealed with location
    mock.state.register.gtins = [{ gtin: '06001234000068', product_name: 'Maize Meal 5kg', status: 'active' }];
    await api('POST', '/smartel/register', {});
    cat2 = await api('GET', `/pos/catalog?terminal_id=${retail.id}`); assert.strictEqual(cat2.smartel.blocked[cola.id].kind, 'unregistered'); assert(!cat2.smartel.blocked[P('Maize').id]);
    await api('POST', '/smartel/flags', { terminal_id: retail.id, kind: 'unregistered', gtin: cola.barcode, raw: cola.barcode });
    await api('PUT', '/smartel/settings', { npr: 'off' }); mock.addChange('recall', { entityId: 'R-1', op: 'delete', payload: { recallId: 'R-1', gtin: '06001234000051' } }); await api('POST', '/smartel/pull', {});
    assert(!(await api('GET', `/pos/catalog?terminal_id=${retail.id}`)).smartel.blocked[bread.id]);
    // heartbeat + GRN from purchase receiving travel on the same chain
    await api('POST', '/smartel/heartbeat', {});
    const sup = (await api('GET', '/partners?is_supplier=1'))[0];
    const po = await api('POST', '/purchases', { supplier_id: sup.id, lines: [{ product_id: P('Maize').id, qty: 10, unit_cost: 50, tax_rate: 15 }] });
    await api('POST', `/purchases/${po.id}/confirm`, {}).catch(() => api('POST', `/purchases/${po.id}/approve`, {}));
    await api('POST', `/purchases/${po.id}/receive`, {});
    const pu2 = await api('POST', '/smartel/push', {}); assert.strictEqual(pu2.rejected, 0);
    const grn = mock.state.envelopes.find(e => e.type === 'grn'); assert(grn && grn.body.lines[0].qty === 10 && grn.body.lines[0].inputVatMinor === 7500);
    assert(mock.state.envelopes.some(e => e.type === 'heartbeat') && mock.state.envelopes.some(e => e.type === 'integrity_flag'));
    assert((await api('GET', `/smartel/verify/${retail.id}`)).ok);
    // a tampered envelope is caught by syncd and the till is held
    const last = await dbm.one('SELECT id FROM smartel_outbox ORDER BY id DESC LIMIT 1');
    await dbm.tx(cx => require('../services/smartel').seal(cx, retail.id, 'heartbeat', 1, { queueDepth: 0, appVersion: 't', registerVersion: 1 }));
    await dbm.query(`UPDATE smartel_outbox SET body = REPLACE(body, '"queueDepth":0', '"queueDepth":9') WHERE id > ?`, [last.id]);
    await api('POST', '/smartel/push', {});
    assert((await api('GET', '/smartel/status')).terminals.find(x => x.pos_terminal_id === retail.id).quarantined);
    assert(!(await api('GET', `/smartel/verify/${retail.id}`)).ok);
    await api('POST', '/smartel/ops', { pos_session_id: psid, op: 'dep', fields: { cell: '58123456', amount: 10 } }, true); // held till does no services
    await dbm.query('DELETE FROM smartel_outbox WHERE id > ?', [last.id]);
    const lastOk = await dbm.one('SELECT device_seq, hash FROM smartel_outbox WHERE pos_terminal_id = ? ORDER BY device_seq DESC LIMIT 1', [retail.id]);
    await dbm.query('UPDATE smartel_terminals SET device_seq = ?, head_hash = ? WHERE pos_terminal_id = ?', [lastOk.device_seq, lastOk.hash, retail.id]);
    mock.state.chain.get(TID).broken = false; await api('POST', `/smartel/terminals/${retail.id}/release`, {});
    // bulk wages from an approved payroll run: paid lines booked Dr 2300 / Cr 1170, the failed one is left for "mark paid"
    const emps = await api('GET', '/hrm/employees');
    await dbm.query(`UPDATE employees SET pay_method = 'mobile_money', phone = ? WHERE id = ?`, ['58001234', emps[0].id]);
    if (emps[1]) await dbm.query(`UPDATE employees SET pay_method = 'mobile_money', phone = ? WHERE id = ?`, ['+266 6200 1299', emps[1].id]);
    const run3 = await api('POST', '/hrm/payroll', { period: '2027-01', pay_date: '2027-01-28' }); await api('POST', `/hrm/payroll/${run3.id}/approve`);
    let bk = await api('POST', `/smartel/bulk/from-payroll/${run3.id}`, {}); assert(bk.lines.length >= 1 && bk.lines[0].msisdn.startsWith('266'));
    await api('POST', `/smartel/bulk/from-payroll/${run3.id}`, {}, true); // once per run
    bk = await api('POST', `/smartel/bulk/${bk.id}/send`, {}); assert.strictEqual(bk.state, 'done');
    const paidBulk = bk.lines.filter(l => l.state === 'paid').reduce((a, l) => a + Number(l.amount), 0);
    await api('POST', `/hrm/payroll/${run3.id}/pay`, {});
    const tb3 = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tb3.debit, tb3.credit);
    const net2300 = await dbm.one(`SELECT COALESCE(SUM(l.credit - l.debit),0) b FROM journal_lines l JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.entry_id WHERE a.code = '2300'`);
    assert.strictEqual(round(net2300.b), 0, 'net salaries fully cleared (bulk + mark paid, no double payment)');
    assert(paidBulk > 0);
    // the old direct My Wallet VAS plugin is refused while the adapter is on
    await api('PUT', '/smartel/settings', { enabled: false });
    assert(!(await api('GET', '/pos/catalog')).methods.some(m => m.plugin_id === 'smartel:mywallet'));
    await mock.close();
    ok('Smartel adapter: services check→OTP→confirm, unknown never re-sent, one receipt per customer with net cash, MyWallet tender via intent, services-only receipt, sealed hash-chained envelopes accepted by syncd, tampering caught, recall/catalogue/price/Thoki pulls, NPR blocking + flags, GRN, bulk wages without double booking');
  }
  {
    // ---- tax centre: calendar, VAT / PAYE / withholding / FBT / income tax returns from the books, filing, paying RSL (bank and MyWallet via Smartel) ----
    const dbm = require('../db');
    await api('PUT', '/tax/settings', { tin: 'TIN/1234/5678', fbt_enabled: 1, vat_registered: 1, cit_rate: 25, fbt_rate: 30, start_month: '2026-04' });
    await api('PUT', '/tax/settings', { vat_due_day: 40 }, true);
    const cal = await api('GET', '/tax/calendar?from=2026-09-01&to=2027-07-31');
    const has = (t, due) => cal.items.some(x => x.tax === t && x.due_date === due);
    assert(has('vat', '2026-11-20') && has('paye', '2026-12-15') && has('cit_1', '2026-09-30') && has('cit_2', '2026-12-31') && has('cit_3', '2027-03-31') && has('cit_final', '2027-06-30') && has('fbt', '2026-12-31'), JSON.stringify(cal.items.map(x => x.tax + x.due_date)));
    // VAT for this month from the books
    const now = new Date(); const ym = now.toISOString().slice(0, 7); const mEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    let vr = await api('POST', '/tax/returns/prepare', { tax: 'vat', period_from: ym + '-01', period_to: mEnd, due_date: '2099-01-20' });
    const bv = await api('GET', `/reports/vat?from=${ym}-01&to=${mEnd}`);
    assert.strictEqual(vr.figures.output_vat, bv.output_vat); assert.strictEqual(vr.figures.input_vat, bv.input_vat); assert(vr.figures.sales.length);
    assert(vr.figures.checks.length && vr.figures.supplies && vr.figures.supplies.standard > 0, JSON.stringify(vr.figures.checks));
    const Tx = require('../services/tax');
    await api('PUT', '/tax/settings', { rsl_fee_fixed: 5, rsl_fee_pct: 1, rsl_fee_max: 20 });
    assert.strictEqual(await Tx.rslFee(1000), 15); assert.strictEqual(await Tx.rslFee(5000), 20); assert.strictEqual(await Tx.rslFee(1000, 3), 3);
    assert.strictEqual((await api('GET', '/tax/fee?amount=1000')).fee, 15);
    await api('POST', `/tax/returns/${vr.id}/pay`, { amount: 1, method: 'bank', reference: 'X' }, true); // file first
    vr = await api('POST', `/tax/returns/${vr.id}/file`, { filed_ref: 'RSL-E-889' });
    const net = vr.figures.net;
    const liab = c => cal2.liabilities.find(x => x.code === c).balance;
    let cal2 = await api('GET', '/tax/calendar'); if (net > 0) assert.strictEqual(liab('2110'), round(net));
    if (net > 0) {
      await api('POST', `/tax/returns/${vr.id}/pay`, { amount: net + 1, method: 'bank', reference: 'EFT1' }, true);
      await api('POST', `/tax/returns/${vr.id}/pay`, { amount: round(net / 2), method: 'bank', account_code: '1050', reference: 'EFT1' });
      vr = await api('POST', `/tax/returns/${vr.id}/pay`, { method: 'mpesa', account_code: '1050', reference: 'MP2', fee: 3.5 });
      assert.strictEqual(vr.status, 'paid'); cal2 = await api('GET', '/tax/calendar'); assert.strictEqual(liab('2110'), 0);
    }
    await api('POST', '/tax/returns/prepare', { tax: 'vat', period_from: ym + '-01', period_to: mEnd }, true); // filed: no silent changes
    // PAYE for November from the payroll run
    let pr2 = await api('POST', '/tax/returns/prepare', { tax: 'paye', period_from: '2026-11-01', period_to: '2026-11-30', due_date: '2026-12-15' });
    assert.strictEqual(pr2.amount_due, 942); pr2 = await api('POST', `/tax/returns/${pr2.id}/file`, {});
    // withholding: deducted from a contractor (certificate) and suffered from a customer (credit against income tax)
    const sup = (await api('GET', '/partners?is_supplier=1'))[0], cust = (await api('GET', '/partners?is_customer=1'))[0];
    const w1 = await api('POST', '/tax/withholding', { direction: 'deducted', partner_id: sup.id, kind: 'resident_contractor', gross: 2000, tx_date: '2026-11-03', reference: 'Painting' });
    assert.strictEqual(Number(w1.amount), 100); assert(/^WHT\/2026\//.test(w1.certificate_no));
    const cert = await api('GET', `/tax/withholding/${w1.id}/certificate`); assert.strictEqual(cert.tin, 'TIN/1234/5678');
    await api('POST', '/tax/withholding', { direction: 'suffered', partner_id: cust.id, kind: 'resident_contractor', gross: 1000, tx_date: '2026-11-04', reference: 'CERT-77' });
    const wr = await api('POST', '/tax/returns/prepare', { tax: 'wht', period_from: '2026-11-01', period_to: '2026-11-30', due_date: '2026-12-15' }); assert.strictEqual(wr.amount_due, 100);
    // fringe benefits (quarter) and a levy
    const fb = await api('POST', '/tax/returns/prepare', { tax: 'fbt', period_from: '2026-10-01', period_to: '2026-12-31', due_date: '2026-12-31', inputs: { benefits_value: 5000, details: 'Company car' } });
    assert.strictEqual(fb.amount_due, 1500); await api('POST', `/tax/returns/${fb.id}/file`, {});
    const claimsBefore = (await api('GET', '/accounts')).find(a => a.code === '2250').balance;
    const lv = await api('POST', '/tax/returns/prepare', { tax: 'levy', period_from: '2026-11-01', period_to: '2026-11-30', due_date: '2026-12-20', inputs: { levy_name: 'Plastic levy', amount: 80 } });
    assert.strictEqual(lv.amount_due, 80); await api('POST', `/tax/returns/${lv.id}/file`, {});
    let accs = await api('GET', '/accounts'); assert.strictEqual(accs.find(a => a.code === '2260').balance, 80);
    assert.strictEqual(accs.find(a => a.code === '2250').balance, claimsBefore, 'levies must not land on staff expense claims');
    await api('POST', `/tax/returns/${lv.id}/pay`, { method: 'bank', reference: 'EFT-LEVY' });
    accs = await api('GET', '/accounts'); assert.strictEqual(accs.find(a => a.code === '2260').balance, 0);
    // income tax: provisional instalments a third each, the annual return less instalments and WHT credits
    let c1 = await api('POST', '/tax/returns/prepare', { tax: 'cit_1', period_from: '2026-04-01', period_to: '2027-03-31', due_date: '2026-09-30', inputs: { estimated_income: 120000 } });
    assert.strictEqual(c1.amount_due, 10000); c1 = await api('POST', `/tax/returns/${c1.id}/file`, {});
    await api('POST', `/tax/returns/${c1.id}/pay`, { method: 'bank', reference: 'EFT-CIT1' });
    const c2 = await api('POST', '/tax/returns/prepare', { tax: 'cit_2', period_from: '2026-04-01', period_to: '2027-03-31', due_date: '2026-12-31', inputs: { estimated_income: 150000 } });
    assert.strictEqual(c2.amount_due, round(150000 * 0.25 * 2 / 3 - 10000));
    const cf = await api('POST', '/tax/returns/prepare', { tax: 'cit_final', period_from: '2026-04-01', period_to: '2027-03-31', due_date: '2027-06-30', inputs: { add_backs: 1000 } });
    assert.strictEqual(cf.figures.provisional_paid, 10000); assert.strictEqual(cf.figures.wht_credits, 50);
    assert.strictEqual(cf.amount_due, round(cf.figures.tax - 10000 - 50));
    // pay PAYE to RSL through MyWallet (Smartel biller "rsl") at the till – fee shown first, booked once completed
    const mock = await require('./mock-smartel').start(0); const TID = '7f3c2a10-0000-4000-8000-00000000c001'; mock.state.terminals.add(TID);
    await api('PUT', '/smartel/settings', { enabled: true, pos_api_url: mock.url, syncd_url: mock.url, auth: 'gateway', npr: 'off' });
    await api('PUT', `/smartel/terminals/${retail.id}`, { terminal_uuid: TID }).catch(() => {});
    await dbm.query('UPDATE smartel_terminals SET terminal_uuid = ? WHERE pos_terminal_id = ?', [TID, retail.id]); mock.state.chain.clear && mock.state.chain.clear();
    const tt = (await api('GET', '/pos/terminals')).find(t => t.id === retail.id);
    const psid = tt.open_session_id || (await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 0 })).id;
    const sp = await api('POST', `/tax/returns/${pr2.id}/pay`, { method: 'smartel', pos_session_id: psid, account_code: '1050' });
    assert.strictEqual(sp.op.state, 'checked'); assert(sp.op.fee > 0); assert.strictEqual(sp.fee, sp.op.fee); assert.strictEqual(sp.total, round(942 + sp.op.fee));
    const mwOp = [...mock.state.ops.values()].find(o => o.op === 'biller'); assert.strictEqual(mwOp.fields.biller, 'rsl'); assert.strictEqual(mwOp.fields.account, 'TIN/1234/5678');
    const done = await api('POST', `/tax/payments/${sp.payment_id}/confirm`, {});
    assert.strictEqual(done.payment.status, 'paid'); assert.strictEqual(done.return.status, 'paid'); assert(done.payment.reference.startsWith('MW'));
    const fee = await dbm.one(`SELECT COALESCE(SUM(l.debit),0) d FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = '6450'`); assert(Number(fee.d) >= 3.5 + Number(sp.op.fee) - 0.001);
    assert.strictEqual(mock.state.sessions.get(sp.session_uuid).state, 'closed');
    await api('PUT', '/smartel/settings', { enabled: false }); await mock.close();
    const tbt = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbt.debit, tbt.credit);
    const calF = await api('GET', '/tax/calendar'); assert(calF.payments.total_fees >= 3.5 && calF.payments.rows.some(x => x.tax === 'paye'));
    ok('tax centre: RSL calendar (VAT 20th, PAYE/WHT 15th, income tax 30 Sep / 31 Dec / 31 Mar / 30 Jun, FBT quarterly), VAT return from the books filed and paid in parts, PAYE from payroll paid via MyWallet (biller rsl, fee booked), WHT certificate and credits, FBT, provisional and annual income tax');
  }
  {
    // ---- customer portal: private link, statement, proof upload, pay online through Smartel (MyWallet intent) ----
    const dbm = require('../db');
    const owing = await dbm.one(`SELECT partner_id, SUM(total - amount_paid) due FROM invoices WHERE kind = 'customer_invoice' AND status IN ('posted','partial') GROUP BY partner_id HAVING due > 5 ORDER BY due DESC LIMIT 1`);
    assert(owing, 'a customer with an open invoice');
    const lk = await api('POST', `/partners/${owing.partner_id}/portal-link`); const tok = lk.url.split('/p/')[1]; assert(/^[a-f0-9]{32}$/.test(tok) && lk.qr_svg);
    let pg = await fetch(`${base}/p/${tok}`); assert(pg.ok); let html = await pg.text(); assert(html.includes('You owe') && !html.includes('data-pay="')); // no online payment set up yet
    assert.strictEqual((await fetch(`${base}/p/${'0'.repeat(32)}`)).status, 404);
    const png1 = 'data:image/png;base64,' + Buffer.from('fakepng').toString('base64');
    let pr = await fetch(`${base}/p/${tok}/proof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: 50, reference: 'FNB-1', filename: 'slip.png', data_url: png1 }) }); assert(pr.ok);
    assert(await dbm.one(`SELECT id FROM attachments WHERE entity = 'partner' AND entity_id = ? AND note LIKE 'Proof of payment%'`, [owing.partner_id]));
    // online payment through the Smartel portal till
    const mock = await require('./mock-smartel').start(0); const TID = '7f3c2a10-0000-4000-8000-00000000d001'; mock.state.terminals.add(TID);
    await api('PUT', '/smartel/settings', { enabled: true, pos_api_url: mock.url, syncd_url: mock.url, auth: 'gateway', npr: 'off' });
    await dbm.query('UPDATE smartel_terminals SET terminal_uuid = ? WHERE pos_terminal_id = ?', [TID, retail.id]);
    await api('PUT', '/portal/settings', { enabled: 1, allow_proof: 1, terminal_id: retail.id });
    html = await (await fetch(`${base}/p/${tok}`)).text(); assert(html.includes('data-pay="mywallet"'));
    const balBefore = (await api('GET', `/partners/${owing.partner_id}/balance`)).receivable;
    const tooMuch = await fetch(`${base}/p/${tok}/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tender: 'mywallet', amount: balBefore + 100 }) }); assert.strictEqual(tooMuch.status, 400);
    const st = await (await fetch(`${base}/p/${tok}/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tender: 'mywallet', amount: 5 }) })).json();
    assert(st.id && st.qr_svg, JSON.stringify(st));
    const chk = await (await fetch(`${base}/p/${tok}/pay/${st.id}`)).json(); assert(chk.paid && chk.allocated);
    await fetch(`${base}/p/${tok}/pay/${st.id}`); // checking again never books twice
    assert.strictEqual(round((await api('GET', `/partners/${owing.partner_id}/balance`)).receivable), round(balBefore - 5));
    const sid = [...mock.state.sessions.values()].find(x => x.receipt_no === `WEB-${st.id}`); assert(sid && sid.state === 'closed');
    const other = await dbm.one('SELECT id FROM partners WHERE id <> ? AND is_customer = 1 LIMIT 1', [owing.partner_id]);
    if (other) { const lk2 = await api('POST', `/partners/${other.id}/portal-link`); assert.strictEqual((await fetch(`${base}/p/${lk2.url.split('/p/')[1]}/pay/${st.id}`)).status, 404); } // another customer's link cannot see it
    await api('POST', `/partners/${owing.partner_id}/portal-link`, { renew: 1 }); assert.strictEqual((await fetch(`${base}/p/${tok}`)).status, 404); // renewed: old link dead
    await api('PUT', '/smartel/settings', { enabled: false }); await mock.close();
    const tbp = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbp.debit, tbp.credit);
    ok('customer portal: private link with QR, balance & statement, proof-of-payment upload becomes a task, MyWallet payment via Smartel put on the account once, links can be renewed');
  }
  { // ---------- water utility: prepaid + postpaid
    await api('PUT', '/water/settings', { connection_fee: 115, reconnection_fee: 230, due_days: 21, debt_recovery_pct: 25, token_provider: 'sandbox', disconnect_after_days: 30, disconnect_min_amount: 50, min_vend: 5, max_vend: 5000 });
    const z = await api('POST', '/water/zones', { name: 'Ha Thetsane', bulk_meter_no: 'BULK-1', active: 1 });
    await api('POST', '/water/tariffs', { name: 'Domestic', category: 'domestic', blocks: [{ upto: 6 }], service_charge: 20, tax_rate: 0, active: 1 }, true); // a block needs a price
    const t = await api('POST', '/water/tariffs', { name: 'Domestic', category: 'domestic', blocks: [{ upto: 6, price: 5 }, { upto: 15, price: 10 }, { upto: null, price: 20 }], service_charge: 20, sewer_pct: 0, tax_rate: 0, active: 1 });
    const calc = await api('GET', `/water/tariffs/${t.id}/calc?m3=12`); assert.strictEqual(Number(calc.water || calc.water_amount), 90, JSON.stringify(calc));
    // WASCO (LEWA) tariffs: domestic bands, standing charge free in band A, sewerage per kl on 85% / 65% of the water used, VAT 15%
    const wp = await api('POST', '/water/tariffs/preset/wasco', { tax_rate: 15 }); assert.strictEqual(wp.tariffs.length, 6);
    assert.strictEqual((await api('POST', '/water/tariffs/preset/wasco', {})).tariffs.filter(x => x.updated).length, 6); // loading again updates, never duplicates
    const wt = await api('GET', '/water/tariffs'), WD = wt.find(x => x.name === 'WASCO Domestic');
    let wc = await api('GET', `/water/tariffs/${WD.id}/calc?m3=4`); assert.deepStrictEqual([wc.water, wc.service, wc.sewer, wc.total], [24.44, 0, 0, 28.11]);
    wc = await api('GET', `/water/tariffs/${WD.id}/calc?m3=12&sewer_type=waterborne`); assert.deepStrictEqual([wc.water, wc.service, wc.sewer, wc.vat, wc.total], [119.08, 49.82, 100.47, 40.41, 309.78]);
    wc = await api('GET', `/water/tariffs/${WD.id}/calc?m3=10&sewer_type=non_waterborne`); assert.strictEqual(wc.sewer, 64.03); // 6.5 kl × 9.85
    const WB = wt.find(x => x.name === 'WASCO Industry & business'); wc = await api('GET', `/water/tariffs/${WB.id}/calc?m3=100`); assert.strictEqual(wc.net, 2143.17); // 100 × 16.64 + 479.17
    { const C = await api('POST', '/water/accounts', { customer_name: 'Ausi Wasco', billing: 'prepaid', sewer_type: 'waterborne', tariff_id: WD.id, zone_id: z.id, meter_serial: 'PP-9001', initial_reading: 0 });
      const v1 = await api('POST', '/water/vend', { account_id: C.id, amount: 50, method_id: M('Cash').id }); assert.strictEqual(v1.service_recovered, 0); assert.strictEqual(v1.units_m3, 3.002); // band A: no standing charge
      const v3 = await api('POST', '/water/vend', { account_id: C.id, amount: 200, method_id: M('Cash').id }); assert.strictEqual(v3.service_recovered, 57.29); assert(v3.units_m3 > 1.998 && v3.sewer_net > 0); // past band A: standing charge incl. VAT
      const tb0 = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tb0.debit, tb0.credit); }
    // postpaid customer moving in from an old system with the meter already in the ground
    const A = await api('POST', '/water/accounts', { customer_name: 'Mpho Water', phone: '58000111', billing: 'postpaid', tariff_id: t.id, zone_id: z.id, route_seq: 1, address: 'Ha Thetsane', meter_serial: 'WM-1001', initial_reading: 100, connection_date: '2026-01-05' });
    let a = await api('GET', '/water/accounts/' + A.id); assert.strictEqual(a.status, 'active'); assert(/^W\d+/.test(a.account_no));
    await api('POST', '/water/readings', { account_id: A.id, reading: 90, reading_date: '2026-02-03' }, true); // less than last time
    const rd = await api('POST', '/water/readings', { account_id: A.id, reading: 112, reading_date: '2026-02-03' }); assert.strictEqual(Number(rd.consumption), 12);
    const route = await api('GET', `/water/route?period=2026-02&zone_id=${z.id}`); assert.strictEqual(route.read, 1);
    const pv = await api('GET', '/water/billing/preview?period=2026-02'); assert.strictEqual(pv.bills.length, 1); assert.strictEqual(pv.total, 110); // 6×5 + 6×10 + 20 service
    const run = await api('POST', '/water/billing/run', { period: '2026-02', run_date: '2026-02-05' }); assert.strictEqual(run.bills, 1); assert.strictEqual(run.total, 110);
    await api('POST', '/water/billing/run', { period: '2026-02', run_date: '2026-02-05' }, true); // never twice
    a = await api('GET', '/water/accounts/' + A.id); assert.strictEqual(a.arrears, 110); assert.strictEqual(a.bills[0].invoice_number.slice(0, 4), 'INV/');
    // pay part of the bill at the till: lands in the cash-up
    const tt = (await api('GET', '/pos/terminals')).find(x => x.id === retail.id); const sid = tt.open_session_id || (await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 0 })).id;
    const before = (await api('GET', '/pos/sessions/' + sid)).expected_cash_now;
    const py = await api('POST', `/water/accounts/${A.id}/pay`, { amount: 50, method_id: M('Cash').id, session_id: sid }); assert.strictEqual(py.amount, 50);
    assert.strictEqual(round((await api('GET', '/pos/sessions/' + sid)).expected_cash_now - before), 50);
    // prepaid customer: new connection job → fee invoice → plumber installs the meter → active
    const B = await api('POST', '/water/accounts', { customer_name: 'Lineo Prepaid', phone: '58000222', billing: 'prepaid', tariff_id: t.id, zone_id: z.id });
    assert.strictEqual((await api('GET', '/water/accounts/' + B.id)).status, 'pending');
    await api('POST', '/water/vend', { account_id: B.id, amount: 50, method_id: M('Cash').id }, true); // not connected yet
    const job = await api('POST', '/water/jobs', { kind: 'new_connection', account_id: B.id }); assert(/^WJ\//.test(job.number));
    await api('POST', '/water/jobs', { kind: 'new_connection', account_id: B.id }, true); // one open at a time
    await api('POST', '/water/meters', { serials: 'PP-2001\nPP-2002', kind: 'prepaid' });
    await api('POST', `/water/jobs/${job.id}/done`, { meter_serial: 'WM-1001' }, true); // already on another connection
    await api('POST', `/water/jobs/${job.id}/done`, { meter_serial: 'PP-2001', reading: 0, result: 'Connected' });
    let b = await api('GET', '/water/accounts/' + B.id); assert.strictEqual(b.status, 'active'); assert.strictEqual(b.arrears, 115); assert.strictEqual(b.meter_serial, 'PP-2001');
    const q = await api('GET', `/water/vend/quote?account_id=${B.id}&amount=100`); assert.strictEqual(q.debt_recovered, 25); assert.strictEqual(q.service_recovered, 20); assert.strictEqual(q.units_m3, 8.5);
    const v = await api('POST', '/water/vend', { lookup: 'PP-2001', amount: 100, method_id: M('Cash').id, session_id: sid });
    assert(/^TEST \d{4}-/.test(v.token)); assert.strictEqual(v.units_m3, 8.5); assert(/^WV\//.test(v.number));
    const v2 = await api('POST', '/water/vend', { account_id: B.id, amount: 40, method_id: M('Cash').id }); assert.strictEqual(v2.service_recovered, 0); assert.strictEqual(v2.units_m3, 3); // 10 to old debt, 30 buys 3 m³ in the second block
    b = await api('GET', '/water/accounts/' + B.id); assert.strictEqual(b.arrears, 80); assert.strictEqual(b.month_m3, 11.5);
    await api('POST', '/water/vend', { account_id: A.id, amount: 50, method_id: M('Cash').id }, true); // postpaid cannot buy tokens
    // disconnection for the late postpaid bill, pay up, reconnection fee
    const dl = await api('GET', '/water/disconnections'); assert(dl.due.find(x => x.id === A.id && x.arrears === 60));
    const dj = await api('POST', '/water/disconnections', { account_ids: [A.id] }); assert.strictEqual(dj.jobs.length, 1);
    await api('POST', `/water/jobs/${dj.jobs[0].id}/done`, { result: 'Cut at the stopcock' });
    assert.strictEqual((await api('GET', '/water/accounts/' + A.id)).status, 'disconnected');
    await api('POST', `/water/accounts/${A.id}/pay`, { amount: 60, method_id: M('Cash').id });
    assert((await api('GET', '/water/disconnections')).ready_to_reconnect.find(x => x.id === A.id));
    const rj = await api('POST', '/water/jobs', { kind: 'reconnection', account_id: A.id }); await api('POST', `/water/jobs/${rj.id}/done`, {});
    a = await api('GET', '/water/accounts/' + A.id); assert.strictEqual(a.status, 'active'); assert.strictEqual(a.arrears, 230);
    // deposit, then close with a final reading: the deposit pays what is owed and the rest is refunded
    await api('POST', `/water/accounts/${A.id}/deposit`, { amount: 400, method_id: M('Cash').id });
    const cl = await api('POST', `/water/accounts/${A.id}/close`, { final_reading: 115, refund_method_id: M('Cash').id });
    assert.strictEqual(cl.deposit_applied, 245); assert.strictEqual(cl.deposit_refunded, 155); // 230 reconnection + 3 m³ × 5
    a = await api('GET', '/water/accounts/' + A.id); assert.strictEqual(a.status, 'closed'); assert.strictEqual(a.arrears, 0);
    // water loss for the zone, dashboard, reminders source
    await api('PUT', `/water/zones/${z.id}/bulk`, { period: '2026-02', bulk_m3: 20 });
    const nrw = (await api('GET', '/water/nrw?period=2026-02')).zones.find(x => x.zone_id === z.id); assert.strictEqual(Number(nrw.lost), 8); assert.strictEqual(Number(nrw.loss_pct), 40);
    const dash = await api('GET', '/water/dashboard?period=' + new Date().toISOString().slice(0, 7)); assert.strictEqual(dash.prepaid.sales, 4); assert.strictEqual(round(dash.prepaid.amount), 390);
    await api('GET', '/reminders/due?source=water');
    const tbw = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbw.debit, tbw.credit);
    const bal = code => { const r = (tbw.rows || tbw.accounts || []).find(x => x.code === code); return r ? round(Number(r.credit || 0) - Number(r.debit || 0)) : 0; };
    assert.strictEqual(bal('4876'), 345); assert.strictEqual(bal('2430'), 0); assert(bal('4870') > 0 && bal('4875') > 0, 'water sales and service charges booked');
    ok('water utility: tariffs with blocks, postpaid reading → bill run → till payment in the cash-up, prepaid connection job → STS sandbox token with debt recovery, disconnection / reconnection, deposit and close, water loss per zone, books balance');
  }
  { // ---------- payment partners: M-Pesa collects water bills, prepaid tokens and invoices through the collections API
    const C = async (key, method, url, body) => { const r = await fetch(base + '/api/collect/v1' + url, { method, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
    const t = (await api('GET', '/water/tariffs')).find(x => x.name === 'WASCO Domestic');
    const P1 = await api('POST', '/water/accounts', { customer_name: 'Ntate Collect', billing: 'postpaid', tariff_id: t.id, meter_serial: 'WM-7001', initial_reading: 10, connection_date: '2026-02-01' });
    await api('POST', '/water/readings', { account_id: P1.id, reading: 18, reading_date: '2026-03-02' });
    await api('POST', '/water/billing/run', { period: '2026-03', run_date: '2026-03-03', account_ids: [P1.id] });
    const due0 = (await api('GET', '/water/accounts/' + P1.id)).arrears; assert(due0 > 100);
    const P2 = await api('POST', '/water/accounts', { customer_name: 'Mme Token', billing: 'prepaid', tariff_id: t.id, meter_serial: 'PP-7001', initial_reading: 0 });
    const pp = await api('POST', '/paypartners', { name: 'M-Pesa (Vodacom Lesotho)', kind: 'mobile_money', commission_pct: 1, commission_fixed: 0.5, min_amount: 5, max_amount: 5000, scopes: ['water_bill', 'water_token', 'invoice'] });
    assert(/^sk_test_[a-f0-9]{48}$/.test(pp.key));
    assert.strictEqual((await C(null, 'GET', '/ping')).status, 401); assert.strictEqual((await C('sk_test_' + '0'.repeat(48), 'GET', '/ping')).status, 401);
    assert.strictEqual((await C(pp.key, 'GET', '/ping')).body.mode, 'test');
    let lk = await C(pp.key, 'GET', '/accounts/' + (await api('GET', '/water/accounts/' + P1.id)).account_no); assert.strictEqual(lk.body.type, 'water_bill'); assert.strictEqual(lk.body.amount_due, due0); assert.strictEqual(lk.body.customer, 'Ntate C.');
    assert.strictEqual((await C(pp.key, 'GET', '/accounts/NOPE-1')).body.error.code, 'ACCOUNT_NOT_FOUND');
    const acc1 = lk.body.account;
    let x = await C(pp.key, 'POST', '/payments', { reference: 'T-1', account: acc1, amount: 50 }); assert.strictEqual(x.body.status, 'test'); // test mode: nothing recorded
    assert.strictEqual((await api('GET', '/water/accounts/' + P1.id)).arrears, due0);
    const live = await api('POST', `/paypartners/${pp.id}/key`, { mode: 'live' }); assert(/^sk_live_/.test(live.key));
    assert.strictEqual((await C(pp.key, 'GET', '/ping')).status, 401); // the old key stopped working
    x = await C(live.key, 'POST', '/payments', { reference: 'MP-0001', account: acc1, amount: 50, payer_phone: '+266 5812 3456' }); assert.strictEqual(x.body.status, 'completed', JSON.stringify(x.body));
    assert.strictEqual(x.body.balance_after, round(due0 - 50)); assert.strictEqual((await api('GET', '/water/accounts/' + P1.id)).arrears, round(due0 - 50));
    const again = await C(live.key, 'POST', '/payments', { reference: 'MP-0001', account: acc1, amount: 50 }); assert.strictEqual(again.body.duplicate, true); // never twice
    assert.strictEqual((await api('GET', '/water/accounts/' + P1.id)).arrears, round(due0 - 50));
    assert.strictEqual((await C(live.key, 'POST', '/payments', { reference: 'MP-0001', account: acc1, amount: 60 })).body.error.code, 'REFERENCE_REUSED');
    assert.strictEqual((await C(live.key, 'POST', '/payments', { reference: 'MP-0002', account: acc1, amount: 0.001 })).body.error.code, 'AMOUNT_INVALID');
    assert.strictEqual((await C(live.key, 'POST', '/payments', { reference: 'MP-0002', account: acc1, amount: 6000 })).body.error.code, 'AMOUNT_OUT_OF_RANGE');
    // a prepaid token bought on the M-Pesa menu by meter number
    x = await C(live.key, 'POST', '/payments', { reference: 'MP-0003', account: 'PP-7001', amount: 60 }); assert.strictEqual(x.status, 200, JSON.stringify(x.body));
    assert(/^TEST \d{4}-/.test(x.body.token) && x.body.units_m3 > 0 && /^WV\//.test(x.body.receipt));
    // the rest of the water bill paid by its invoice number
    const invNo = (await api('GET', '/water/accounts/' + P1.id)).balance.invoices[0].number;
    lk = await C(live.key, 'GET', '/accounts/' + encodeURIComponent(invNo)); assert.strictEqual(lk.body.type, 'invoice');
    x = await C(live.key, 'POST', '/payments', { reference: 'MP-0004', account: invNo, amount: lk.body.amount_due }); assert.strictEqual(x.body.status, 'completed');
    assert.strictEqual((await api('GET', '/water/accounts/' + P1.id)).arrears, 0);
    // restrictions: kinds of payment and IP addresses
    await api('PUT', '/paypartners/' + pp.id, { scopes: ['water_bill'] });
    assert.strictEqual((await C(live.key, 'POST', '/payments', { reference: 'MP-0005', account: 'PP-7001', amount: 20 })).body.error.code, 'NOT_ALLOWED');
    await api('PUT', '/paypartners/' + pp.id, { scopes: ['water_bill', 'water_token', 'invoice'], ip_allow: '10.9.9.9' });
    assert.strictEqual((await C(live.key, 'GET', '/ping')).body.error.code, 'IP_NOT_ALLOWED');
    await api('PUT', '/paypartners/' + pp.id, { ip_allow: '' });
    await api('PUT', '/paypartners/' + pp.id, { status: 'suspended' }); assert.strictEqual((await C(live.key, 'GET', '/ping')).status, 403); await api('PUT', '/paypartners/' + pp.id, { status: 'active' });
    // reconciliation: the partner's statement and ours agree; settlement clears 1180 and books commission
    const st = (await C(live.key, 'GET', '/transactions?from=' + new Date().toISOString().slice(0, 10))).body;
    const collected = round(50 + 60 + Number(lk.body.amount_due)); assert.strictEqual(st.count, 3); assert.strictEqual(st.total, collected);
    const ppl = (await api('GET', '/paypartners')).find(p => p.id === pp.id); assert.strictEqual(round(ppl.unsettled), collected);
    const stl = await api('POST', `/paypartners/${pp.id}/settle`, { method_id: M('Card').id, reference: 'SLB-778' });
    assert.strictEqual(stl.collected, collected); assert.strictEqual(stl.commission, st.commission); assert.strictEqual(stl.received, round(collected - st.commission));
    await api('POST', `/paypartners/${pp.id}/settle`, { method_id: M('Card').id }, true); // nothing left to settle
    const tbp = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbp.debit, tbp.credit);
    const bal = code => { const r = tbp.rows.find(y => y.code === code); return r ? round(Number(r.debit) - Number(r.credit)) : 0; };
    assert.strictEqual(bal('1180'), 0); assert.strictEqual(bal('6420'), st.commission);
    assert((await api('GET', '/paypartners/log')).some(l => l.status === 401));
    ok('payment partners: test and live API keys, account lookup, idempotent bill payments, prepaid tokens and invoices through the API, scope / IP / suspension checks, statement, settlement with commission');
  }
  { // ---------- e-procurement: restricted tender with sealed online bids, committee scoring, preference points, standstill, challenge, contract; waiver; open notice
    const dbm = require('../db');
    const mk = async (name, username, role) => { await api('POST', '/users', { name, username, password: username + '1234', role, pin: String(Math.floor(1000 + Math.random() * 8999)) }); return { token: (await api('POST', '/login', { username, password: username + '1234' })).token, id: (await api('GET', '/users')).find(u => u.username === username).id }; };
    const AP = await mk('Mme Approver', 'approver1', 'manager'), E1 = await mk('Ntate Chair', 'eval1', 'staff'), E2 = await mk('Ausi Member', 'eval2', 'staff');
    const as = async (u, m, url, body, fail) => { const keep = token; token = u.token; try { return await api(m, url, body, fail); } finally { token = keep; } };
    const S = async (name, pr) => (await api('POST', '/procurement/suppliers', { name, email: name.replace(/\W/g, '').toLowerCase() + '@example.ls', status: 'approved', tax_clearance_expiry: '2027-06-30', ...pr })).id;
    const S1 = await S('Basali Build (Pty) Ltd', { citizen_pct: 100, women_pct: 100, size: 'small', district: 'Maseru' });
    const S2 = await S('Foreign Mega Corp', { citizen_pct: 0, size: 'large', country: 'South Africa' });
    const S3 = await S('Bacha Youth Works', { citizen_pct: 60, youth_pct: 60, size: 'medium', district: 'Leribe' });
    const S4 = await S('Banned Traders', { status: 'debarred', debar_reason: 'Fraudulent documents in 2025' });
    const sup = await api('GET', '/procurement/suppliers/' + S1); assert.strictEqual(sup.women_owned, true); assert.strictEqual(sup.pref_pct, 80);
    const closing = new Date(Date.now() + 2 * 3600e3).toISOString();
    const base0 = { title: 'Pipe fittings and installation', category: 'works', method: 'restricted', closing_at: closing, budget_code: '5500', department: 'Operations',
      lines: [{ description: 'HDPE pipe 50 mm (100 m roll)', qty: 10, est_unit: 120 }, { description: 'Installation', qty: 1, est_unit: 600 }],
      criteria: [{ kind: 'mandatory', name: 'Valid tax clearance' }, { kind: 'technical', name: 'Experience', max_points: 60 }, { kind: 'technical', name: 'Method statement', max_points: 40 }],
      tech_weight: 50, price_weight: 40, pref_weight: 10, min_tech_pct: 50, committee: [{ user_id: E1.id, role: 'chair' }, { user_id: E2.id, role: 'member' }] };
    await api('POST', '/tenders', { ...base0, method: 'rfq', estimated_value: 2000000 }, true); // above the RFQ limit
    await api('POST', '/tenders', { ...base0, tech_weight: 60 }, true); // weights must add to 100
    const T = (await api('POST', '/tenders', base0)).id;
    await api('POST', `/tenders/${T}/submit`);
    await api('POST', `/tenders/${T}/approve`, {}, true); // the preparer cannot approve
    await as(E1, 'POST', `/tenders/${T}/approve`, {}, true); // no approval right
    await as(AP, 'POST', `/tenders/${T}/approve`, { note: 'Budget available on 5500' });
    await api('POST', `/tenders/${T}/publish`, { partner_ids: [S1, S2] }, true); // a restricted tender needs 3
    await api('POST', `/tenders/${T}/publish`, { partner_ids: [S1, S2, S4] }, true); // debarred
    const pub = await api('POST', `/tenders/${T}/publish`, { partner_ids: [S1, S2, S3] }); assert.strictEqual(pub.invited, 3);
    const links = await api('GET', `/tenders/${T}/links`), L = pid => links.find(x => x.partner_id === pid).url.replace(/^https?:\/\/[^/]+/, base);
    const page = await fetch(L(S1)); assert.strictEqual(page.status, 200); assert((await page.text()).includes('Submit your sealed bid'));
    const tl = (await api('GET', '/tenders/' + T)).lines;
    const bidFor = async (pid, p1, p2, extra = {}) => { const r = await fetch(L(pid) + '/bid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lines: [{ line_id: tl[0].id, unit_price: p1 }, { line_id: tl[1].id, unit_price: p2 }], vat_rate: 15, delivery_days: 14, declaration: true, ...extra }) }); return { status: r.status, body: await r.json() }; };
    assert.strictEqual((await bidFor(S1, 100, 500, { declaration: false })).status, 400); // must sign the declaration
    assert.strictEqual((await bidFor(S1, 100, 500)).status, 200);
    assert.strictEqual((await bidFor(S2, 85, 400)).status, 200); assert.strictEqual((await bidFor(S2, 80, 400)).body.replaced, true); // changed before closing
    assert.strictEqual((await bidFor(S3, 90, 450)).status, 200);
    await fetch(L(S2) + '/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'Is the pipe PN10 or PN16?' }) });
    let t = await api('GET', '/tenders/' + T); assert(t.sealed && t.bids.length === 3 && t.bids.every(b => b.total === undefined)); // nobody sees prices before opening
    await api('POST', `/tenders/clarifications/${t.clarifications[0].id}/answer`, { answer: 'PN16' });
    await api('POST', `/tenders/${T}/addendum`, { text: 'Bring proof of HDPE welding certification.' });
    await as(E1, 'POST', `/tenders/${T}/open`, { present: [E2.id] }, true); // still before closing
    await dbm.query('UPDATE tenders SET closing_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?', [T]);
    assert.strictEqual((await bidFor(S1, 1, 1)).status, 400); // late bid refused
    assert.strictEqual((await api('GET', '/tenders/' + T)).status, 'closed');
    await as(E1, 'POST', `/tenders/${T}/open`, {}, true); // two members must be present
    await as(E1, 'POST', `/tenders/${T}/open`, { present: [E2.id] });
    t = await as(E1, 'GET', '/tenders/' + T); assert.strictEqual(t.status, 'opened'); assert.strictEqual(t.bids.find(b => b.partner_id === S2).total, 1380);
    const crit = t.criteria, B = pid => t.bids.find(b => b.partner_id === pid).id;
    const sc = (pid, e, x) => as(E1, 'POST', `/tenders/${T}/score`, { bid_id: B(pid), scores: [{ criterion_id: crit.find(k => k.kind === 'mandatory').id, score: 1 }, { criterion_id: crit.find(k => k.name === 'Experience').id, score: e }, { criterion_id: crit.find(k => k.name === 'Method statement').id, score: x }] });
    await sc(S1, 60, 40).then(() => assert.fail('scored without declaring'), () => {});
    await as(E1, 'POST', `/tenders/${T}/declare`, { conflict: false });
    await as(E2, 'POST', `/tenders/${T}/declare`, { conflict: true, note: 'My brother works at Bacha Youth Works' });
    await as(E2, 'POST', `/tenders/${T}/score`, { bid_id: B(S3), scores: [] }, true); // conflicted member may not score
    await as(E1, 'POST', `/tenders/${T}/score`, { bid_id: B(S1), scores: [{ criterion_id: crit[1].id, score: 99 }] }, true); // above the maximum
    await sc(S1, 60, 40); await sc(S2, 30, 20); await sc(S3, 50, 30);
    await as(E1, 'POST', `/tenders/${T}/evaluate`);
    t = await as(E1, 'GET', '/tenders/' + T);
    const bS = pid => t.bids.find(b => b.partner_id === pid);
    assert.deepStrictEqual([bS(S1).price_score, bS(S1).pref_score, bS(S1).total_score, bS(S1).rank_no], [32, 8, 90, 1]); // 40 × 1380/1725, 10 × 80%, 50 × 100%
    assert.deepStrictEqual([bS(S3).price_score, bS(S3).pref_score, bS(S3).total_score, bS(S3).rank_no], [35.56, 3.9, 79.46, 2]);
    assert.deepStrictEqual([bS(S2).total_score, bS(S2).rank_no], [65, 3]); // cheapest, but weakest technically and no preference points
    await api('POST', `/tenders/${T}/recommend`, { bid_id: B(S3) }, true); // not the top bid without reasons
    await api('POST', `/tenders/${T}/recommend`, { bid_id: B(S1), reason: 'Highest score' });
    const aw = await as(AP, 'POST', `/tenders/${T}/award`, {}); assert(aw.standstill_until > new Date().toISOString().slice(0, 10));
    const ch = await fetch(L(S2) + '/challenge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'We were the cheapest bidder and our experience was under-scored by the committee.' }) }); assert.strictEqual(ch.status, 200);
    assert.strictEqual((await fetch(L(S1) + '/challenge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'x'.repeat(40) }) })).status, 400); // the winner cannot
    await api('POST', `/tenders/${T}/contract`, {}, true); // challenged
    t = await api('GET', '/tenders/' + T); assert.strictEqual(t.status, 'challenged');
    await as(AP, 'POST', `/tenders/challenges/${t.clarifications.find(q => q.kind === 'challenge').id}`, { decision: 'dismissed', answer: 'Scores were checked against the evaluation criteria; price carries 40 points only.' });
    await api('POST', `/tenders/${T}/contract`, {}, true); // standstill still running
    await dbm.query('UPDATE tenders SET standstill_until = DATE_SUB(CURDATE(), INTERVAL 1 DAY) WHERE id = ?', [T]);
    const ct = await api('POST', `/tenders/${T}/contract`, { contract_end: '2027-03-31' }); assert.strictEqual(ct.total, 1725); assert(/^PO\//.test(ct.number));
    await api('POST', `/tenders/${T}/rate`, { rating: 4, note: 'On time' });
    assert.strictEqual(Number((await api('GET', '/procurement/suppliers/' + S1)).rating), 4);
    // a waiver (direct procurement) with full justification
    const wv = { title: 'Spare parts for the Grundfos borehole pump', category: 'goods', method: 'waiver', waiver_reason: 'proprietary', waiver_supplier_id: S2, lines: [{ description: 'Impeller kit', qty: 2, est_unit: 4000 }] };
    await api('POST', '/tenders', { ...wv, waiver_justification: 'Needed' }, true);
    const W = (await api('POST', '/tenders', { ...wv, waiver_justification: 'Only the manufacturer\'s agent supplies original impeller kits; non-original parts void the pump warranty.' })).id;
    await api('POST', `/tenders/${W}/submit`); await as(AP, 'POST', `/tenders/${W}/approve`);
    await api('POST', `/tenders/${W}/publish`, { partner_ids: [] }, true);
    await api('POST', `/tenders/${W}/bid`, { partner_id: S1, lines: [], declaration: true }, true); // only the named supplier
    const wb = await api('POST', `/tenders/${W}/bid`, { partner_id: S2, lines: [{ line_id: (await api('GET', '/tenders/' + W)).lines[0].id, unit_price: 3900 }], vat_rate: 15, declaration: true });
    await api('POST', `/tenders/${W}/recommend`, { bid_id: wb.id }); const wa = await as(AP, 'POST', `/tenders/${W}/award`); assert.strictEqual(wa.standstill_until, null);
    assert.strictEqual((await api('POST', `/tenders/${W}/contract`)).total, 8970);
    // scorecards: spend by ownership and method
    const card = await api('GET', '/procurement/scorecard');
    assert(card.groups.find(g => g.label === 'Women-owned').value >= 1725); assert(card.ownership.find(g => g.label === 'Foreign-owned').value >= 8970);
    assert(card.methods.find(m => m.method === 'waiver').awards === 1 && card.waiver_pct > 0);
    // an open tender: public notice, suppliers register themselves
    const O = (await api('POST', '/tenders', { ...base0, method: 'open', title: 'Cleaning services for 2027', category: 'services', committee: [{ user_id: E1.id, role: 'chair' }, { user_id: E2.id, role: 'member' }] })).id;
    await api('POST', `/tenders/${O}/submit`); await as(AP, 'POST', `/tenders/${O}/approve`);
    const op = await api('POST', `/tenders/${O}/publish`, {}); assert(/^[a-f0-9]{16}$/.test(op.slug));
    assert((await (await fetch(`${base}/tenders`)).text()).includes('Cleaning services for 2027'));
    const reg = async b => (await fetch(`${base}/tenders/${op.slug}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
    const r1 = await reg({ name: 'Mahlaku Cleaning', email: 'info@mahlaku.ls', citizen_pct: 100, women_pct: 51 }); assert(/^\/s\/[a-f0-9]{32}$/.test(r1.link));
    const r2 = await reg({ name: 'Pretender', email: 'info@mahlaku.ls' }); assert(!r2.link); // an existing email never shows the link on screen
    await api('POST', `/tenders/${O}/cancel`, { reason: 'Budget withdrawn for 2027' });
    assert((await api('GET', '/tenders?status=active')).every(x => x.id !== O));
    ok('e-procurement: thresholds, approvals with segregation of duties, debarment, sealed online bids, clarifications, addenda, late bids refused, bid opening quorum, conflict of interest, scoring and 50/40/10 evaluation with preference points, challenge, standstill, contract PO, supplier rating, waiver, open-tender self-registration, spend scorecards');
  }
  { // ---------- asset register: acquisition, monthly depreciation (straight line, reducing balance, opening balances), transfer, count, disposal
    const cats = await api('GET', '/assets/categories'), C = n => cats.find(k => k.name.startsWith(n)).id;
    const lap = (await api('POST', '/assets', { name: 'Dell laptop – finance', category_id: C('Computer'), cost: 18000, vat_amount: 2700, in_service_date: '2026-01-15', purchase_date: '2026-01-15', source: 'paid', method_id: M('Cash').id, serial_no: 'DL-5520-01', location: 'Head office', custodian: 'Lerato' })).id;
    let a = await api('GET', '/assets/' + lap); assert(/^FA-\d{5}$/.test(a.asset_no)); assert.strictEqual(a.life_months, 36); assert.strictEqual(a.monthly, 500);
    const veh = (await api('POST', '/assets', { name: 'Toyota Hilux 2.4 GD', category_id: C('Motor'), cost: 300000, in_service_date: '2024-01-01', source: 'opening', opening_accum_dep: 100000, depreciated_upto: '2025-12' })).id;
    const pl = (await api('POST', '/assets', { name: 'Borehole pump', category_id: C('Plant'), cost: 100000, method: 'reducing_balance', rate_pct: 20, residual_value: 0, in_service_date: '2026-01-01', source: 'supplier', supplier_id: (await api('GET', '/partners?is_supplier=1'))[0].id })).id;
    await api('POST', '/assets', { name: 'x', category_id: C('Computer'), cost: 100, in_service_date: '2099-01-01', source: 'paid', method_id: M('Cash').id }, true); // future
    await api('POST', '/assets/depreciation', { upto: '2099-01' }, true);
    const run = await api('POST', '/assets/depreciation', { upto: '2026-10' }); assert.strictEqual(run.assets, 3);
    assert.strictEqual((await api('POST', '/assets/depreciation', { upto: '2026-10' })).total, 0); // never twice
    a = await api('GET', '/assets/' + lap); assert.strictEqual(Number(a.accum_dep), 5000); assert.strictEqual(a.depreciation.length, 10); // Jan–Oct × 500
    const v = await api('GET', '/assets/' + veh); assert(Math.abs(Number(v.accum_dep) - (100000 + 47222.2)) < 0.1, v.accum_dep); // (300 000 − 100 000 − 30 000 residual) ÷ 36 months left × 10
    const p1 = await api('GET', '/assets/' + pl); assert.strictEqual(Number(p1.depreciation[p1.depreciation.length - 1].amount), 1666.67); // 20% a year on the balance
    await api('POST', `/assets/${lap}/transfer`, { location: 'Head office', custodian: 'Lerato' }, true); // nothing changes
    await api('POST', `/assets/${lap}/transfer`, { location: 'Mafeteng branch', custodian: 'Thabo', note: 'Branch accountant' });
    const cnt = (await api('POST', '/assets/counts', { name: 'Year-end count 2026' })).id;
    await api('POST', `/assets/counts/${cnt}/scan`, { code: a.asset_no, condition_now: 'fair' });
    await api('POST', `/assets/counts/${cnt}/scan`, { asset_id: pl, found: false, note: 'Not on site' });
    const cc = await api('GET', '/assets/counts/' + cnt); assert.strictEqual(cc.seen, 1); assert.strictEqual(cc.missing, 1);
    await api('POST', `/assets/counts/${cnt}/close`); assert.strictEqual((await api('GET', '/assets/' + lap)).condition_now, 'fair');
    const mv0 = await api('GET', '/assets/movement?from=2026-01-01&to=2026-10-31');
    const d = await api('POST', `/assets/${lap}/dispose`, { date: new Date().toISOString().slice(0, 10), proceeds: 12000, method_id: M('Cash').id, note: 'Sold to staff member' });
    assert(d.book_value <= 13000 && d.book_value % 500 === 0, 'book value ' + d.book_value); assert.strictEqual(d.gain, Math.round((12000 - d.book_value) * 100) / 100); // one more month of depreciation after October, depending on today's date
    await api('POST', `/assets/${lap}/dispose`, { note: 'again' }, true);
    const mv = await api('GET', '/assets/movement?from=2026-01-01&to=' + new Date().toISOString().slice(0, 10));
    const comp = mv.rows.find(r => r.category.startsWith('Computer')); assert.strictEqual(comp.additions, 18000); assert.strictEqual(comp.disposals_cost, 18000); assert.strictEqual(comp.cost_close, 0); assert.strictEqual(comp.dep_close, 0);
    const mot = mv0.rows.find(r => r.category.startsWith('Motor')); assert.strictEqual(mot.cost_open, 300000); assert.strictEqual(mot.dep_open, 100000); assert.strictEqual(mot.nbv_close, round(300000 - Number(v.accum_dep)));
    const sm = await api('GET', '/assets/summary'); assert.strictEqual(sm.assets, 2);
    const lb = await api('GET', `/assets/labels?ids=${veh},${pl}`); assert(lb[0].qr_svg.includes('<svg'));
    const tba = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tba.debit, tba.credit);
    const bal = code => { const r = tba.rows.find(y => y.code === code); return r ? round(Number(r.debit) - Number(r.credit)) : 0; };
    assert.strictEqual(bal('1640'), 0); assert.strictEqual(bal('1645'), 0); assert.strictEqual(bal('6960'), round(-d.gain)); assert.strictEqual(bal('1610'), 300000);
    ok('asset register: acquisition (paid with VAT, on account, opening balance), straight-line / reducing-balance depreciation with catch-up, transfer, physical count, disposal with loss, IAS 16 roll-forward, QR labels, books balance');

    // ---------- fleet management: schedule, services, drivers, pool requests, fines & claims, cost per km
    const vh = (await api('POST', '/vehicles', { reg_no: 'B 777 WTR', kind: 'bakkie', make: 'Toyota', model: 'Hilux', odometer: 45000, seats: 2 })).id;
    await api('PUT', `/assets/${veh}`, { vehicle_id: vh });
    await api('PUT', `/vehicles/${vh}/setup`, { service_interval_km: 10000, service_interval_months: 12, last_service_km: 35400, last_service_date: '2026-03-01', pool: 1, expected_km_per_litre: 10 });
    let more = await api('GET', `/vehicles/${vh}/more`); assert.strictEqual(more.schedule.next_km, 45400); assert.strictEqual(more.schedule.due, true); assert.strictEqual(more.asset.asset_no, v.asset_no);
    assert((await api('GET', '/fleet/due')).items.some(i => i.reg_no === 'B 777 WTR' && i.what === 'Service'));
    await api('POST', `/vehicles/${vh}/services`, { kind: 'service', odometer: 45300, cost: 2500, description: '45 000 km service' }, true); // how was it paid?
    await api('POST', `/vehicles/${vh}/services`, { kind: 'service', odometer: 45300, cost: 2500, method_id: M('Cash').id, workshop: 'Maseru Toyota', description: '45 000 km service' });
    more = await api('GET', `/vehicles/${vh}/more`); assert.strictEqual(more.schedule.next_km, 55300); assert.strictEqual(more.schedule.due, false);
    const emp = (await api('GET', '/fleet/staff'))[0];
    await api('PUT', `/fleet/drivers/${emp.id}`, { licence_no: 'LS123456', licence_codes: 'b, c1', licence_expiry: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10) });
    assert((await api('GET', '/fleet/due')).items.some(i => i.what === 'Driving licence'));
    const at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
    const rq = await api('POST', '/fleet/requests', { purpose: 'Site visit to Ha Thetsane reservoir', destination: 'Ha Thetsane', depart_at: at(24), return_at: at(30), passengers: 2 }); assert(/^VR\//.test(rq.number));
    await api('POST', '/fleet/requests', { purpose: 'Back to front', depart_at: at(5), return_at: at(4) }, true);
    const rq2 = await api('POST', '/fleet/requests', { purpose: 'Meter audit Ha Abia', depart_at: at(26), return_at: at(28), passengers: 1 });
    assert((await api('GET', `/fleet/available?from=${encodeURIComponent(at(24))}&to=${encodeURIComponent(at(30))}`)).some(x => x.id === vh));
    await api('POST', `/fleet/requests/${rq.id}/decide`, { approve: true, vehicle_id: vh, driver_id: emp.id });
    assert(!(await api('GET', `/fleet/available?from=${encodeURIComponent(at(25))}&to=${encodeURIComponent(at(27))}`)).some(x => x.id === vh)); // booked
    await api('POST', `/fleet/requests/${rq2.id}/decide`, { approve: true, vehicle_id: vh }, true); // double booking refused
    await api('POST', `/fleet/requests/${rq.id}/out`, { odo_out: 45000 }, true); // odometer went back
    await api('POST', `/fleet/requests/${rq.id}/out`, { odo_out: 45320 });
    const back = await api('POST', `/fleet/requests/${rq.id}/in`, { odo_in: 45410 }); assert.strictEqual(back.km, 90);
    await api('POST', `/vehicles/${vh}/fuel`, { litres: 40, amount: 800, odometer: 45410, method_id: M('Cash').id, full_tank: 1 });
    await api('POST', `/vehicles/${vh}/fuel`, { litres: 50, amount: 1000, odometer: 45710, method_id: M('Cash').id, full_tank: 1 });
    const fine = await api('POST', `/vehicles/${vh}/incidents`, { kind: 'fine', description: 'Speeding 80 in a 60 zone', place: 'Kingsway', amount: 500, method_id: M('Cash').id, driver_id: emp.id, recover_from_driver: true });
    const acc = await api('POST', `/vehicles/${vh}/incidents`, { kind: 'accident', description: 'Rear bumper damaged in parking', amount: 4200, method_id: M('Cash').id, claim_no: 'CLM-2026-88' });
    await api('PUT', `/fleet/incidents/${acc.id}`, { claim_status: 'paid', claim_amount: 3700, method_id: M('Cash').id });
    void fine;
    const costs = (await api('GET', '/fleet/costs')).rows.find(x => x.vehicle_id === vh);
    assert.strictEqual(costs.fuel, 1800); assert.strictEqual(costs.servicing, 2500); assert.strictEqual(costs.fines, 500); assert.strictEqual(costs.damage, 4200);
    assert(costs.depreciation > 0 && costs.km >= 410 && costs.per_km > 0); assert.strictEqual(costs.km_per_litre, round(costs.km / 50)); // the first fill (40 l) is left out of the efficiency
    const tbf = await api('GET', '/reports/tb?from=2000-01-01&to=2999-12-31'); assert.strictEqual(tbf.debit, tbf.credit);
    ok('fleet: service schedule by km / months, service records posted, driver licence alerts, pool requests with availability, double-booking refused, logbook km, fines and accident claims, cost per km with depreciation');
  }
  { // ---------- kind of organisation: tax treatment and KYC documents follow it
    const et = await (await fetch(base + '/api/entity-types')).json(); assert(et.length >= 10 && et.some(e => e.key === 'informal') && et.some(e => e.key === 'parastatal'));
    const co = (await api('GET', '/settings')).company;
    await api('PUT', '/settings/company', { ...co, entity_type: 'nonsense' }, true);
    await api('PUT', '/settings/company', { ...co, entity_type: 'government', reg_no: 'VOTE-21' });
    assert.strictEqual((await api('GET', '/tax/settings')).settings.entity, 'exempt');
    const newCit = c => c.items.filter(i => i.tax.startsWith('cit_') && !i.return_id).length;
    assert.strictEqual(newCit(await api('GET', '/tax/calendar')), 0); // no new income-tax obligations for a government body (returns already made stay listed)
    let act = await api('GET', '/activation'); assert.strictEqual(act.entity_type, 'government'); assert.strictEqual(act.doc_types.find(x => x.key === 'registration').required, false);
    await api('PUT', '/settings/company', { ...co, entity_type: 'informal' });
    assert.strictEqual((await api('GET', '/tax/settings')).settings.entity, 'individual');
    act = await api('GET', '/activation'); assert(/permit|chief/.test(act.doc_types.find(x => x.key === 'registration').name));
    await api('PUT', '/settings/company', { ...co, entity_type: 'private_company', reg_no: 'A2026/1234' });
    assert.strictEqual((await api('GET', '/tax/settings')).settings.entity, 'company'); assert(newCit(await api('GET', '/tax/calendar')) > 0);
    act = await api('GET', '/activation'); assert.strictEqual(act.doc_types.find(x => x.key === 'registration').required, true);
    ok('kind of organisation: informal trader to government body – income-tax treatment (company / individual / exempt) and KYC documents follow it');
  }
  { // ---------- finance centre (Sage-level): control accounts, cost centres, journals with approval / reversing / recurring, statements, budgets, period lock, year-end
    const dbm = require('../db'), today = new Date().toISOString().slice(0, 10);
    const mkU = async (name, username, role) => { await api('POST', '/users', { name, username, password: username + '1234', role, pin: String(3000 + Math.floor(Math.random() * 6000)) }); return { id: (await api('GET', '/users')).find(u => u.username === username).id, token: (await api('POST', '/login', { username, password: username + '1234' })).token }; };
    const as = async (u, m, url, body, fail) => { const keep = token; token = u.token; try { return await api(m, url, body, fail); } finally { token = keep; } };
    const MG = await mkU('Ntate Finance Manager', 'finmgr', 'manager'), AUD = await mkU('Mme External Auditor', 'extaud', 'auditor'), IAU = await mkU('Ntate Internal Auditor', 'intaud', 'internal_auditor'), OWN = await mkU('Ausi Process Owner', 'owner1', 'staff');
    const fa = await api('GET', '/finance/accounts'); assert(fa.accounts.find(a => a.code === '1100').is_control); assert.strictEqual(fa.accounts.find(a => a.code === '6950').category, 'operating_expense');
    const OPS = (await api('POST', '/finance/cost-centres', { code: 'ops', name: 'Operations', kind: 'department' })).id;
    await api('POST', '/finance/accounts', { code: '6150', name: 'Consulting fees', category: 'operating_expense', description: 'External advisers' });
    await api('POST', '/finance/accounts', { code: '6150', name: 'Dup', category: 'operating_expense' }, true);
    await api('POST', '/finance/journals', { entry_date: today, lines: [{ code: '1100', debit: 100 }, { code: '1050', credit: 100 }] }, true); // control account
    await api('POST', '/finance/journals', { entry_date: today, lines: [{ code: '6150', debit: 100 }, { code: '1050', credit: 90 }] }, true); // unbalanced
    const nm = new Date(); nm.setDate(1); nm.setMonth(nm.getMonth() + 1); const firstNext = nm.toISOString().slice(0, 10);
    const j1 = (await api('POST', '/finance/journals', { entry_date: today, reference: 'ACCR-001', memo: 'Accrue consulting fees', reverse_on: firstNext, lines: [{ code: '6150', debit: 1500, cost_centre_id: OPS }, { code: '1050', credit: 1500 }] })).id;
    const p1 = await api('POST', `/finance/journals/${j1}/submit`); assert.strictEqual(p1.status, 'posted'); assert(p1.reversal_entry_id);
    await api('PUT', '/finance/settings', { manual_approval_limit: 10000 });
    const j2 = (await api('POST', '/finance/journals', { entry_date: today, reference: 'RECLASS', lines: [{ code: '6150', debit: 20000 }, { code: '6000', credit: 20000 }] })).id;
    assert.strictEqual((await api('POST', `/finance/journals/${j2}/submit`)).status, 'submitted');
    await api('POST', `/finance/journals/${j2}/approve`, {}, true); // the preparer cannot approve
    await as(AUD, 'POST', `/finance/journals/${j2}/approve`, {}, true); // auditor cannot change anything
    const ap2 = await as(MG, 'POST', `/finance/journals/${j2}/approve`, { note: 'Checked to invoice' }); assert.strictEqual(ap2.status, 'posted');
    await api('POST', `/finance/entries/${ap2.entry_id}/reverse`, { reason: 'Wrong period' });
    await api('POST', `/finance/entries/${ap2.entry_id}/reverse`, {}, true); // never twice
    const docEntry = (await dbm.one(`SELECT id FROM journal_entries WHERE source_type = 'invoice' LIMIT 1`)) || (await dbm.one(`SELECT id FROM journal_entries WHERE source_type NOT IN ('manual','manual_reversal','opening') LIMIT 1`));
    await api('POST', `/finance/entries/${docEntry.id}/reverse`, {}, true); // a document's entry is reversed by the document
    const start = new Date(); start.setMonth(start.getMonth() - 3); const startD = start.toISOString().slice(0, 10);
    await api('POST', '/finance/recurring', { name: 'Monthly insurance', frequency: 'monthly', next_date: startD, auto_post: 1, lines: [{ code: '6000', debit: 850, cost_centre_id: OPS }, { code: '1050', credit: 850 }] });
    const rr = await api('POST', '/finance/recurring/run'); assert(rr.made.length >= 3 && rr.made.every(x => x.status === 'posted'), JSON.stringify(rr));
    assert.strictEqual((await api('POST', '/finance/recurring/run')).made.length, 0);
    // statements
    const y0 = `${today.slice(0, 4)}-01-01`;
    const tb = await as(AUD, 'GET', `/finance/tb?from=${y0}&to=${today}`); assert(tb.balanced); assert.strictEqual(tb.totals.debit, tb.totals.credit);
    const gl = await api('GET', `/finance/gl?from=${y0}&to=${today}&accounts=6150`); const g6 = gl.accounts[0]; assert.strictEqual(g6.closing, round(g6.opening + g6.debit - g6.credit)); assert.strictEqual(g6.transactions[g6.transactions.length - 1].balance, g6.closing);
    const is = await api('GET', `/finance/income-statement?from=${y0}&to=${today}`); const pl = await api('GET', `/reports/pl?from=${y0}&to=${today}`);
    assert.strictEqual(is.totals.net_profit, pl.net_profit); assert(is.sections.find(x => x.key === 'revenue').total > 0);
    const isCC = await api('GET', `/finance/income-statement?from=${y0}&to=${today}&cost_centre_id=${OPS}&compare=none`); assert.strictEqual(isCC.sections.find(x => x.key === 'operating_expense').total, round(1500 + 850 * rr.made.filter(x => x.date >= y0).length - (firstNext <= today ? 1500 : 0)));
    const bs = await api('GET', `/finance/balance-sheet?as_of=${today}`); assert(bs.balanced, JSON.stringify([bs.total_assets, bs.total_equity_liabilities]));
    const cf = await api('GET', `/finance/cash-flow?from=${y0}&to=${today}`); assert(Math.abs(cf.difference) < 0.01, 'cash flow does not reconcile: ' + cf.difference);
    const ra = await api('GET', `/finance/ratios?as_of=${today}`); assert(ra.current_ratio !== undefined);
    const years = (await api('GET', '/finance/years')).years; const cy = years.find(y => String(y.start_date).slice(0, 10) <= today && String(y.end_date).slice(0, 10) >= today);
    const bid = (await api('POST', '/finance/budgets', { fin_year_id: cy.id, name: 'Budget v1', from_actuals: true, uplift_pct: 10 })).id;
    await api('PUT', `/finance/budgets/${bid}/lines`, { rows: [{ account_id: (await api('GET', '/finance/accounts')).accounts.find(a => a.code === '6150').id, amounts: [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000] }] });
    const bva = await api('GET', `/finance/income-statement?from=${String(cy.start_date).slice(0, 10)}&to=${today}&budget_id=${bid}`); assert(bva.budget_totals && bva.sections.find(x => x.key === 'operating_expense').lines.find(l => l.code === '6150').budget > 0);
    await api('POST', `/finance/budgets/${bid}/approve`); // admin may approve own
    await api('PUT', `/finance/budgets/${bid}/lines`, { rows: [] }, true); // approved: frozen
    const ck = await api('GET', '/finance/checklist?month=' + today.slice(0, 7)); assert(ck.items.length >= 8);
    // period lock
    const yday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    await api('POST', '/finance/lock', { lock_date: yday });
    await api('POST', '/finance/journals', { entry_date: yday, lines: [{ code: '6150', debit: 10 }, { code: '1050', credit: 10 }] }, true);
    await api('POST', '/expenses', { date: yday, account_code: '6000', amount: 10, method_id: M('Cash').id, description: 'late' }, true); // every module respects the lock
    await api('POST', '/finance/lock', { lock_date: null });
    // year-end: close every finished year (oldest first), check, then reopen
    const toClose = years.filter(y => String(y.end_date).slice(0, 10) < today).sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)));
    for (const y of toClose) await api('POST', `/finance/years/${y.id}/close`);
    if (toClose.length) {
      const last = toClose[toClose.length - 1], s0 = String(last.start_date).slice(0, 10), e0 = String(last.end_date).slice(0, 10);
      const plY = await api('GET', `/reports/pl?from=${s0}&to=${e0}`), isY = await api('GET', `/finance/income-statement?from=${s0}&to=${e0}&compare=none`); assert.strictEqual(plY.net_profit, isY.totals.net_profit); // closing entries do not hide the year's profit
      assert((await api('GET', `/finance/balance-sheet?as_of=${today}`)).balanced);
      await api('POST', '/finance/journals', { entry_date: e0, lines: [{ code: '6150', debit: 10 }, { code: '1050', credit: 10 }] }, true); // closed year
      await as(MG, 'POST', `/finance/years/${last.id}/reopen`, {}, true); // only an administrator reopens
      for (const y of toClose.slice().reverse()) await api('POST', `/finance/years/${y.id}/reopen`);
      assert.strictEqual((await api('GET', '/finance/years')).lock_date, null);
    }
    await api('PUT', '/finance/settings', { manual_approval_limit: 0 });
    ok('finance centre: classified chart with control accounts, cost centres, journals (control block, approval by a second person, auto-reversal, reversal not deletion), recurring journals, TB / GL / income statement by cost centre and vs budget / balance sheet / cash flow reconcile, ratios, period lock across modules, year-end close and reopen');

    // ---------- audit: hash chain, tamper detection, control reconciliations, exceptions, Benford, trail, queries, pack
    await api('POST', '/audit/seal', { all: true });
    let ch = await as(AUD, 'GET', '/audit/chain'); assert(ch.intact && ch.checked > 100 && ch.unsealed === 0, JSON.stringify(ch).slice(0, 300));
    const victim = await dbm.one(`SELECT l.id, l.debit FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE e.source_type = 'manual' AND l.debit > 0 ORDER BY l.id LIMIT 1`);
    await dbm.query('UPDATE journal_lines SET debit = debit + 1 WHERE id = ?', [victim.id]); // someone edits the database directly
    ch = await as(AUD, 'GET', '/audit/chain'); assert(!ch.intact && ch.broken.length === 1);
    const ig = await as(AUD, 'GET', '/audit/integrity'); assert(ig.unbalanced.length >= 1);
    await dbm.query('UPDATE journal_lines SET debit = ? WHERE id = ?', [victim.debit, victim.id]);
    assert((await as(AUD, 'GET', '/audit/chain')).intact);
    const cr = await as(AUD, 'GET', '/audit/control-recon'); assert(cr.accounts.find(a => a.code === '1100') && cr.accounts.find(a => a.code === '2000'));
    const ex = await as(AUD, 'GET', `/audit/exceptions?from=${startD}&to=${today}`);
    assert(ex.tests.find(t => t.key === 'backdated').count >= 2); assert(ex.tests.find(t => t.key === 'round').count >= 1); assert(ex.tests.find(t => t.key === 'failed_logins'));
    const bf = await as(AUD, 'GET', `/audit/benford?from=2000-01-01&to=${today}`); assert.strictEqual(bf.digits.length, 9); assert(bf.amounts > 0);
    await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'extaud', password: 'wrong' }) });
    const tr = await as(AUD, 'GET', '/audit/trail?action=login'); assert(tr.some(x => x.action === 'login_failed') && tr.some(x => x.action === 'login'));
    assert((await as(AUD, 'GET', '/audit/trail?action=api.post')).length > 10);
    const qid = (await as(AUD, 'POST', '/audit/queries', { entity: 'journal_entry', entity_id: ap2.entry_id, subject: 'Reclassification of M 20 000', question: 'Please provide the invoice supporting the reclassification and explain why it was reversed.', assigned_to: MG.id, risk: 'high' })).id;
    await as(OWN, 'POST', `/audit/queries/${qid}/answer`, { answer: 'x' }, true); // not assigned to them
    await as(MG, 'POST', `/audit/queries/${qid}/answer`, { answer: 'Posted to the wrong period; reversed and re-posted in the next month. Invoice attached.' });
    await as(AUD, 'POST', `/audit/queries/${qid}/close`);
    assert.strictEqual((await as(AUD, 'GET', '/audit/queries')).find(q => q.id === qid).status, 'closed');
    await as(AUD, 'POST', '/finance/journals', { lines: [] }, true); await as(AUD, 'GET', '/finance/journals');
    const pk = await as(AUD, 'GET', `/audit/pack?from=${y0}&to=${today}`); assert(pk.journals.length > 50 && pk.trial_balance.balanced && pk.chain.intact);
    ok('audit: ledger sealed in a SHA-256 hash chain, a direct database edit is detected and cleared when undone, control-account reconciliations, exception tests (back-dated, round, failed logins…), Benford, login and activity trail, auditor queries, read-only auditor role, audit pack');

    // ---------- internal audit: universe, engagement with work programme and data tests, review by someone else, findings, actions, follow-up
    const uni = await as(IAU, 'GET', '/ia/universe'); assert(uni.length >= 8 && uni[0].risk_score >= uni[uni.length - 1].risk_score);
    await as(MG, 'GET', '/ia/universe', null, true); // management cannot see into internal audit
    const gj = uni.find(u => u.area === 'journals');
    const eg = (await as(IAU, 'POST', '/ia/engagements', { title: 'Review of journals and period close', universe_id: gj.id, kind: 'financial', objectives: 'Assess controls over manual journals.', scope: 'All manual journals this financial year.', programme: 'journals', auditee: 'Finance', planned_start: today })).id;
    let e = await as(IAU, 'GET', '/ia/engagements/' + eg); assert.strictEqual(e.steps.length, 5); assert(/^IA\/\d{4}\/\d{3}$/.test(e.number));
    await as(IAU, 'POST', `/ia/engagements/${eg}/advance`);
    const g1 = e.steps.find(s => s.ref === 'G1'), g2 = e.steps.find(s => s.ref === 'G2');
    const t2 = await as(IAU, 'POST', `/ia/steps/${g2.id}/test`, { from: startD, to: today }); assert(t2.count >= 0);
    await as(IAU, 'POST', `/ia/engagements/${eg}/advance`, {}, true); // steps not done
    for (const st of e.steps) await as(IAU, 'PUT', `/ia/engagements/${eg}/steps/${st.id}`, { result: st.id === g2.id ? 'exceptions' : 'satisfactory', sample_size: 25, exceptions: st.id === g2.id ? 3 : 0 });
    await as(IAU, 'POST', `/ia/engagements/${eg}/advance`); // → review
    await as(IAU, 'POST', `/ia/engagements/${eg}/advance`, {}, true); // the lead cannot review own work
    const fid = (await as(IAU, 'POST', `/ia/engagements/${eg}/findings`, { title: 'Recurring journals captured months after their date', rating: 'high', condition_text: 'Three recurring journals were captured on one day for the previous three months.', criteria: 'Journals must be recorded in the month they relate to.', cause: 'No monthly run of recurring journals.', effect: 'Monthly management accounts were understated.', recommendation: 'Run recurring journals as part of the month-end checklist and lock each month after review.' })).id;
    await api('POST', `/ia/engagements/${eg}/advance`); // reviewed by someone else → draft report
    await as(IAU, 'POST', `/ia/engagements/${eg}/advance`, {}, true); // no summary / responses yet
    await as(IAU, 'PUT', `/ia/engagements/${eg}/findings/${fid}`, { management_response: 'Agreed. The checklist will be enforced from next month.', response_by: 'Finance manager', agreed: 1 });
    await as(IAU, 'POST', `/ia/findings/${fid}/actions`, { action_text: 'Add recurring journals and period lock to the month-end checklist; sign off monthly.', owner: 'Ausi Process Owner', owner_user_id: OWN.id, due_date: firstNext });
    await as(IAU, 'PUT', `/ia/engagements/${eg}`, { executive_summary: 'Controls over manual journals are generally adequate; timeliness of recurring journals needs improvement.', overall_rating: 'needs_improvement', conclusion: 'Needs improvement.' });
    await as(IAU, 'POST', `/ia/engagements/${eg}/advance`); // → final (report issued)
    await as(IAU, 'PUT', `/ia/engagements/${eg}/findings/${fid}`, { title: 'changed' }, true); // issued reports are frozen
    assert.strictEqual((await as(IAU, 'GET', '/ia/universe')).find(u => u.id === gj.id).last_audited.slice(0, 10), today);
    const myA = await as(OWN, 'GET', '/ia/actions'); assert.strictEqual(myA.length, 1);
    await as(IAU, 'POST', `/ia/actions/${myA[0].id}/update`, { status: 'verified', verification_note: 'x' }, true); // not implemented yet
    await as(OWN, 'POST', `/ia/actions/${myA[0].id}/update`, { status: 'implemented', progress_note: 'Checklist updated and signed for this month.' });
    await as(IAU, 'POST', `/ia/actions/${myA[0].id}/update`, { status: 'verified' }, true); // evidence required
    await as(IAU, 'POST', `/ia/actions/${myA[0].id}/update`, { status: 'verified', verification_note: 'Inspected the signed checklist and lock date.' });
    await as(IAU, 'POST', `/ia/engagements/${eg}/advance`); // → closed
    const rp = await as(IAU, 'GET', `/ia/engagements/${eg}/report`); assert.strictEqual(rp.summary.high, 1); assert.strictEqual(rp.engagement.findings[0].actions[0].status, 'verified');
    const dsh = await as(IAU, 'GET', '/ia/dashboard'); assert.strictEqual(dsh.engagements.completed, 1); assert.strictEqual(dsh.actions.implementation_rate, 100);
    ok('internal audit: risk-ranked universe, engagement from a standard work programme, data test as evidence, independent review, finding with management response and action plan, frozen issued report, owner reports, auditor verifies with evidence, dashboard and report');
  }
  { // ---------- governance: organogram → delegation of authority → who approves what in every module; policies; legal
    const dbm = require('../db'), today = new Date().toISOString().slice(0, 10), later = d => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
    const mk = async (name, username, role) => { await api('POST', '/users', { name, username, password: username + 'pw1', role, pin: String(5000 + Math.floor(Math.random() * 4000)) }); const l = await api('POST', '/login', { username, password: username + 'pw1' }); return { id: l.user.id, token: l.token }; };
    const as = async (u, m, url, body, fail) => { const keep = token; token = u.token; try { return await api(m, url, body, fail); } finally { token = keep; } };
    const CHAIR = await mk('Ntate Board Chair', 'gchair', 'manager'), CEO = await mk('Mme Chief Executive', 'gceo', 'manager'), CFO = await mk('Ntate Finance Head', 'gcfo', 'accountant'),
      OM = await mk('Mme Operations Head', 'gom', 'manager'), SUP = await mk('Ntate Field Supervisor', 'gsup', 'staff'), HRM = await mk('Mme People Lead', 'ghrm', 'staff'), CLK = await mk('Ausi Store Clerk', 'gclk', 'accountant');
    await api('PUT', '/approvals/settings', { po_limit: 0 }); await api('PUT', '/finance/settings', { manual_approval_limit: 0 });
    await as(CLK, 'POST', '/gov/seed', {}, true); // only governance managers shape the organisation
    const sd = await api('POST', '/gov/seed', { kind: 'standard' }); assert.strictEqual(sd.positions, 10); assert.strictEqual(sd.units, 8);
    await api('POST', '/gov/seed', {}, true); // only once
    const e1 = (await api('GET', '/hrm/employees')).find(e => e.first_name === 'Palesa');
    let ps = await api('GET', '/gov/positions'); const Pn = t => ps.find(p => p.title === t).id;
    for (const [t, u] of [['Board Chairperson', CHAIR], ['Chief Executive Officer', CEO], ['Finance Manager', CFO], ['Operations Manager', OM], ['Operations Supervisor', SUP], ['HR & Administration Manager', HRM]]) await api('PUT', `/gov/positions/${Pn(t)}`, { user_id: u.id });
    await api('PUT', `/gov/positions/${Pn('Accountant')}`, { user_id: CEO.id }, true); // one substantive position per person
    await api('PUT', `/gov/positions/${Pn('Chief Executive Officer')}`, { reports_to_id: Pn('Operations Supervisor') }, true); // no loops
    const store = (await api('POST', '/gov/positions', { title: 'Storekeeper', unit_id: ps.find(p => p.title === 'Operations Supervisor').unit_id, reports_to_id: Pn('Operations Supervisor'), user_id: CLK.id, employee_id: e1.id })).id;
    const chart = await api('GET', '/gov/chart'); assert.strictEqual(chart.positions, 11); assert.strictEqual(chart.tree[0].title, 'Board Chairperson'); assert(chart.vacant >= 4);
    // the delegation of authority decides the approver: the first manager up the line with enough authority
    const sim = async (doc, amount, u) => (await api('POST', '/gov/simulate', { doc_type: doc, amount, user_id: u.id })).steps.map(s => `${s.kind}:${s.approver.split(' (')[0]}`).join(' > ');
    assert.strictEqual(await sim('purchase_order', 3000, CLK), 'approve:Operations Supervisor');
    assert.strictEqual(await sim('purchase_order', 30000, CLK), 'approve:Operations Manager');
    assert.strictEqual(await sim('purchase_order', 600000, CLK), 'approve:Chief Executive Officer');
    assert.strictEqual(await sim('purchase_order', 2000000, CLK), 'approve:Board Chairperson');
    assert.strictEqual(await sim('journal', 80000, CLK), 'concur:Finance Manager > approve:Chief Executive Officer');
    assert.strictEqual(await sim('expense_claim', 400, OM), 'approve:Chief Executive Officer'); // never yourself – your manager
    assert.strictEqual(await sim('budget', 0, CFO), 'concur:Chief Executive Officer > approve:Board Chairperson');
    const mine = await as(OM, 'GET', '/gov/my-authority'); assert(mine.authority.find(a => a.doc_type === 'purchase_order').max_amount === 50000);
    // purchase orders: the supervisor (a plain staff user, no purchasing rights) approves because the organogram says so
    const mkPo = async (qty, cost) => (await as(CLK, 'POST', '/purchases', { supplier_id: supp.id, lines: [{ product_id: P('Coca-Cola').id, qty, unit_cost: cost, tax_rate: 15 }] })).id;
    const po1 = await mkPo(24, 7.5); const cf = await as(CLK, 'POST', `/purchases/${po1}/confirm`); assert.strictEqual(cf.status, 'to_approve'); assert(/Operations Supervisor/.test(cf.message));
    await as(CLK, 'POST', `/purchases/${po1}/approve`, {}, true); // not your own
    await as(CFO, 'POST', `/purchases/${po1}/approve`, {}, true); // not in the line, not the approver – even with purchasing rights
    const inS = await as(SUP, 'GET', '/gov/inbox'); assert(inS.some(x => x.doc_type === 'purchase_order' && x.doc_id === po1));
    assert(!(await as(OM, 'GET', '/gov/inbox')).some(x => x.doc_id === po1 && x.doc_type === 'purchase_order')); // above: only once overdue
    assert((await as(SUP, 'GET', '/approvals')).governed.length >= 1);
    await as(SUP, 'POST', `/purchases/${po1}/approve`); assert.strictEqual((await api('GET', '/purchases/' + po1)).status, 'confirmed');
    const po2 = await mkPo(1000, 30); await as(CLK, 'POST', `/purchases/${po2}/confirm`);
    await as(SUP, 'POST', `/purchases/${po2}/approve`, {}, true); // M 34 500 is above the supervisor's M 5 000
    await dbm.query(`UPDATE approval_requests SET created_at = DATE_SUB(NOW(), INTERVAL 6 DAY) WHERE doc_type = 'purchase_order' AND doc_id = ?`, [po2]);
    const esc = (await as(CEO, 'GET', '/gov/inbox')).find(x => x.doc_id === po2 && x.doc_type === 'purchase_order'); assert(esc && esc.overdue && esc.via === 'higher'); // escalated
    await as(OM, 'POST', `/purchases/${po2}/approve`); assert.strictEqual((await api('GET', '/purchases/' + po2)).status, 'confirmed');
    const po3 = await mkPo(10, 10); await as(CLK, 'POST', `/purchases/${po3}/confirm`); await as(SUP, 'POST', `/purchases/${po3}/reject`, { reason: 'Use the framework supplier' });
    assert.strictEqual((await api('GET', '/purchases/' + po3)).status, 'draft');
    // expense claims, with an acting appointment while the supervisor is away
    await api('PUT', `/gov/positions/${Pn('Operations Supervisor')}`, { acting_user_id: HRM.id, acting_until: later(10) });
    const cl = await as(CLK, 'POST', '/expense-claims', { description: 'Taxi to the depot', account_code: '6000', amount: 400 }); assert(/Operations Supervisor/.test(cl.message));
    await as(HRM, 'POST', `/expense-claims/${cl.id}/approve`); assert.strictEqual((await api('GET', '/expense-claims')).find(x => x.id === cl.id).status, 'approved');
    assert.strictEqual((await api('GET', `/gov/status/expense_claim/${cl.id}`)).steps[0].via, 'acting');
    await api('PUT', `/gov/positions/${Pn('Operations Supervisor')}`, { acting_user_id: null, acting_until: null });
    // journals: Finance concurs first, then the CEO approves
    const jn = (await as(CLK, 'POST', '/finance/journals', { memo: 'Provision for doubtful debts', lines: [{ code: '6000', debit: 80000 }, { code: '1050', credit: 80000 }] })).id;
    const js = await as(CLK, 'POST', `/finance/journals/${jn}/submit`); assert.strictEqual(js.status, 'submitted'); assert(/Finance Manager/.test(js.message));
    await as(CEO, 'POST', `/finance/journals/${jn}/approve`, {}, true); // Finance has not agreed yet
    const j1 = await as(CFO, 'POST', `/finance/journals/${jn}/approve`); assert.strictEqual(j1.status, 'submitted'); assert(/Chief Executive/.test(j1.message));
    assert.strictEqual((await as(CEO, 'POST', `/finance/journals/${jn}/approve`)).status, 'posted');
    // leave in days: the employee's own position decides; the supervisor approves 3 days
    const lt = await api('GET', '/hrm/leave-types');
    const lv = await as(CLK, 'POST', '/hrm/leave', { employee_id: e1.id, leave_type_id: lt[0].id, start_date: '2027-03-01', end_date: '2027-03-03' }); assert(/Operations Supervisor/.test(lv.message));
    await as(CLK, 'POST', `/hrm/leave/${lv.id}/approve`, {}, true); // the employee's user cannot approve their own leave
    await as(SUP, 'POST', `/hrm/leave/${lv.id}/approve`); assert.strictEqual((await api('GET', '/hrm/leave')).find(x => x.id === lv.id).status, 'approved');
    // budget: the CEO concurs, the Board approves
    const yrs = (await api('GET', '/finance/years')).years; const cy = yrs.find(y => String(y.start_date).slice(0, 10) <= today && String(y.end_date).slice(0, 10) >= today);
    const bg = (await as(CFO, 'POST', '/finance/budgets', { fin_year_id: cy.id, name: 'Budget v2 (board)' })).id;
    assert(/Board/.test((await as(CEO, 'POST', `/finance/budgets/${bg}/approve`)).message));
    assert.strictEqual((await as(CHAIR, 'POST', `/finance/budgets/${bg}/approve`)).status, 'approved');
    // procurement: approval to procure follows the organogram too
    const tn = (await as(CLK, 'POST', '/tenders', { title: 'Office chairs', category: 'goods', method: 'rfq', closing_at: new Date(Date.now() + 864e5).toISOString(), lines: [{ description: 'Chair', qty: 10, est_unit: 900 }], criteria: [], tech_weight: 0, price_weight: 80, pref_weight: 20 })).id;
    assert(/Chief Executive/.test((await as(CLK, 'POST', `/tenders/${tn}/submit`)).message));
    await as(SUP, 'POST', `/tenders/${tn}/approve`, {}, true);
    await as(CEO, 'POST', `/tenders/${tn}/approve`); assert.strictEqual((await api('GET', '/tenders/' + tn)).status, 'approved');
    // asset write-off waits for the approver and is booked on approval from the inbox
    const cats = await api('GET', '/assets/categories');
    const fa = (await api('POST', '/assets', { name: 'Desk printer', category_id: cats[0].id, cost: 3000, in_service_date: today, source: 'paid', method_id: M('Cash').id })).id;
    const wo = await as(CLK, 'POST', `/assets/${fa}/dispose`, { kind: 'written_off', note: 'Stolen from the store (police case 123/26)' }); assert(wo.pending && /Chief Executive/.test(wo.message), wo.message); // first in the clerk's line with disposal authority
    assert.strictEqual((await api('GET', '/assets/' + fa)).status, 'active');
    await as(CLK, 'POST', `/gov/requests/${wo.request_id}/decide`, {}, true);
    await as(CFO, 'POST', `/gov/requests/${wo.request_id}/decide`, {}, true); // not in the line
    const dz = await as(CEO, 'POST', `/gov/requests/${wo.request_id}/decide`, { note: 'Police report seen' }); assert(dz.final);
    assert.strictEqual((await api('GET', '/assets/' + fa)).status, 'written_off');
    ok('organogram: ready-made structure, holders, no loops, one post per person; the delegation of authority routes purchase orders, expense claims, journals (with Finance concurrence), leave, budgets, procurement and asset write-offs to the right position – role permissions do not override it, nobody approves their own, acting appointments sign, overdue items escalate up the line');
    // communication & decision rights
    const cm = await as(SUP, 'GET', `/gov/comms/${Pn('Operations Supervisor')}`); assert.strictEqual(cm.reports_to.title, 'Operations Manager'); assert(cm.direct_reports.some(x => x.title === 'Storekeeper')); assert.strictEqual(cm.style, 'directive');
    assert((await api('GET', '/gov/decisions')).length >= 10);
    // policies: templates per department, DoA policy filled from the organogram, approval through the DoA, acknowledgements
    const tpl = await api('GET', '/policies/templates'); assert(tpl.length >= 7 && tpl.find(d => d.key === 'hr').items.length >= 5);
    const pol = await api('POST', '/policies', { template_key: 'governance.doa', owner_position_id: Pn('Chief Executive Officer') });
    let pg = await api('GET', '/policies/' + pol.id); assert(/Operations Supervisor/.test(pg.draft) && /up to M 5,000.00/.test(pg.draft) && /Smoke Caf/.test(pg.draft));
    await api('PUT', '/policies/' + pol.id, { content: pg.draft + '<script>alert(1)</script><p onclick="x()">Signed at Maseru</p>' });
    pg = await api('GET', '/policies/' + pol.id); assert(!/script|onclick/.test(pg.draft) && /Signed at Maseru/.test(pg.draft));
    assert(/Chief Executive/.test((await api('POST', `/policies/${pol.id}/submit`)).message));
    await as(CLK, 'POST', `/policies/${pol.id}/approve`, {}, true);
    await as(CEO, 'POST', `/policies/${pol.id}/approve`); pg = await api('GET', '/policies/' + pol.id); assert.strictEqual(pg.status, 'approved'); assert.strictEqual(pg.current_version, 1);
    assert((await as(CLK, 'GET', '/policies/unread')).some(x => x.id === pol.id)); await as(CLK, 'POST', `/policies/${pol.id}/ack`); assert(!(await as(CLK, 'GET', '/policies/unread')).some(x => x.id === pol.id));
    const lp = await api('POST', '/policies', { template_key: 'hr.leave' }); assert(/14 weeks/.test((await api('GET', '/policies/' + lp.id)).draft) && /<mark>\[leave annual days\]<\/mark>/.test((await api('GET', '/policies/' + lp.id)).draft));
    ok('policies: editable templates per department (governance, finance, procurement, HR, IT, operations, customer), the Delegation of Authority policy filled from the live organogram, sanitised editing, versions approved through the DoA, read-and-acknowledge tracking');
    // legal: documents drafted from templates and S-ERP data, approval by contract value, contract register, compliance register
    const lt2 = await api('GET', '/legal/templates'); assert(lt2.length >= 15 && lt2.find(t => t.key === 'employment').source === 'employee');
    const ec = (await api('POST', '/legal/documents', { template_key: 'employment', entity_id: e1.id, values: { 'probation.months': 3 } })).id;
    const ed = await api('GET', '/legal/documents/' + ec); assert(/Palesa Mokoena/.test(ed.content) && /Labour Act, 2024/.test(ed.content) && /first 3 months/.test(ed.content) && /legal practitioner/.test(ed.content)); assert(/^LGL\//.test(ed.number));
    const sc = (await api('POST', '/legal/documents', { template_key: 'supply', entity_id: supp.id, value: 2000000, start_date: today, end_date: later(20), renewal_notice_days: 30 })).id;
    await as(SUP, 'POST', `/legal/documents/${sc}/submit`, {}, true); // drafting needs the legal right
    assert(/Board Chairperson/.test((await api('POST', `/legal/documents/${sc}/submit`)).message)); // above the CEO's M 1m
    await as(CEO, 'POST', `/legal/documents/${sc}/approve`, {}, true);
    await as(CHAIR, 'POST', `/legal/documents/${sc}/approve`); await api('POST', `/legal/documents/${sc}/sign`, { date: today });
    await api('PUT', `/legal/documents/${sc}`, { content: '<p>x</p>' }, true); // signed: frozen
    const al = await api('GET', '/legal/alerts'); assert(al.contracts.some(d => d.id === sc));
    const dm = (await api('POST', '/legal/documents', { template_key: 'demand', entity_id: supp.id })).id; assert(/LETTER OF DEMAND/.test((await api('GET', '/legal/documents/' + dm)).content));
    assert((await api('POST', '/legal/obligations/seed')).created >= 11);
    const ob = (await api('GET', '/legal/obligations')).find(o => /annual return/.test(o.title)); const nd = await api('POST', `/legal/obligations/${ob.id}/done`);
    assert.strictEqual(nd.next_due.slice(0, 4), String(Number(String(ob.next_due).slice(0, 4)) + 1));
    ok('legal: Lesotho templates (employment under the Labour Act 2024, supply, demand…) filled from employees, suppliers and tenders with a review notice, contract approval by value through the DoA, signing freezes the text, expiry alerts, compliance register with recurring due dates');
    // switching the organogram off for a document type hands the decision back to the module's own permissions
    await dbm.query('DELETE FROM authority_grants');
    const cl2 = await as(CLK, 'POST', '/expense-claims', { description: 'Stationery', account_code: '6000', amount: 50 }); assert(!cl2.message);
    await as(SUP, 'POST', `/expense-claims/${cl2.id}/approve`, {}, true); // staff without the right cannot approve any more
    await as(CEO, 'POST', `/expense-claims/${cl2.id}/approve`);
    ok('without authorities the modules fall back to their own approval rights');
  }
  { // ---------- working from anywhere: office vs outside, two-step sign-in, lock-out, sessions, idle sign-out, set-up guard, HTTPS
    const SEC = require('../services/security'), dbm = require('../db');
    const out = async (method, url, body, tk, fail) => { const r = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '41.203.64.20', ...(tk ? { Authorization: 'Bearer ' + tk } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json().catch(() => ({})); if (fail) { assert(!r.ok, `${method} ${url} should fail from outside`); return { status: r.status, ...j }; } if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(j)}`); return j; };
    assert.strictEqual((await api('GET', '/where')).office, true); assert.strictEqual((await out('GET', '/where')).office, false);
    assert((await api('GET', '/pin-users')).length > 0); assert.deepStrictEqual(await fetch(base + '/api/pin-users', { headers: { 'X-Forwarded-For': '41.203.64.20' } }).then(r => r.json()), []);
    const kat = (await api('GET', '/pin-users')).find(u => u.name === 'Cashier Kat');
    assert.strictEqual((await out('POST', '/pin-login', { user_id: kat.id, pin: '4321' }, null, true)).status, 403);
    await out('POST', '/setup', { company: { name: 'x' }, admin: { username: 'x', password: 'xxxxxx' } }, null, true); // no set-up from outside
    // a manager from outside must set up two-step sign-in, then sign in with the code
    await api('POST', '/users', { name: 'Mme Remote Manager', username: 'remmgr', password: 'remote123', role: 'manager' });
    const e1 = await out('POST', '/login', { username: 'remmgr', password: 'remote123' }); assert.strictEqual(e1.two_factor, 'enrol'); assert(!e1.token && e1.secret && /otpauth:\/\/totp\//.test(e1.otpauth) && /<svg/.test(e1.qr_svg));
    await out('POST', '/login/code', { ticket: e1.ticket, code: '000000' }, null, true);
    const s1 = await out('POST', '/login/code', { ticket: e1.ticket, code: SEC.totp(e1.secret) }); assert(s1.token && s1.remote === true && s1.user.two_factor === true);
    await out('POST', '/login/code', { ticket: e1.ticket, code: SEC.totp(e1.secret) }, null, true); // tickets are single use
    const e2 = await out('POST', '/login', { username: 'remmgr', password: 'remote123' }); assert.strictEqual(e2.two_factor, 'code');
    await out('POST', '/login/code', { ticket: e2.ticket, code: SEC.totp(e1.secret) }, null, true); // the same code cannot be used twice
    const s2 = await out('POST', '/login/code', { ticket: e2.ticket, code: SEC.totp(e1.secret, Date.now() + 30000) });
    const ms = await out('GET', '/me/security', null, s2.token); assert(ms.two_factor && ms.required && !ms.in_office && ms.sessions.length === 2 && ms.sessions.every(x => x.remote));
    await out('POST', '/me/2fa/disable', { password: 'remote123' }, s2.token, true); // required for managers
    // a cashier from outside: no code needed by default, but office-only when the rules say so
    await api('POST', '/users', { name: 'Ausi Remote Clerk', username: 'remclk', password: 'remote123', role: 'cashier' });
    assert((await out('POST', '/login', { username: 'remclk', password: 'remote123' })).token);
    await api('PUT', '/security', { remote_access: 'roles', remote_roles: ['manager'] });
    assert.strictEqual((await out('POST', '/login', { username: 'remclk', password: 'remote123' }, null, true)).status, 403);
    assert((await api('POST', '/login', { username: 'remclk', password: 'remote123' })).token); // in the office it still works
    await api('PUT', '/security', { remote_access: 'everyone' });
    await api('PUT', '/security', { trusted_networks: 'not-a-network' }, true);
    // wrong passwords lock the account for a while (also with the right password afterwards)
    for (let i = 0; i < 5; i++) await out('POST', '/login', { username: 'remclk', password: 'wrong' }, null, true);
    assert.strictEqual((await out('POST', '/login', { username: 'remclk', password: 'remote123' }, null, true)).status, 429);
    SEC.clearFails('remclk');
    // sessions: the administrator sees and ends them; idle remote sessions end on their own
    const ss = await api('GET', '/security/sessions'); const theirs = ss.find(x => x.username === 'remmgr' && x.remote); assert(theirs && theirs.ip === '41.203.64.20');
    await api('POST', `/security/sessions/${theirs.id}/end`);
    const still = (await api('GET', '/security/sessions')).filter(x => x.username === 'remmgr');
    assert.strictEqual(still.length, 1);
    const live = [s1.token, s2.token]; let ok1 = 0; for (const t of live) { const r = await fetch(base + '/api/me', { headers: { Authorization: 'Bearer ' + t } }); if (r.ok) ok1++; } assert.strictEqual(ok1, 1);
    const alive = (await Promise.all(live.map(async t => (await fetch(base + '/api/me', { headers: { Authorization: 'Bearer ' + t } })).ok ? t : null))).find(Boolean);
    await dbm.query('UPDATE auth_tokens SET last_seen = DATE_SUB(NOW(), INTERVAL 2 HOUR), created_at = DATE_SUB(NOW(), INTERVAL 2 HOUR) WHERE token = ?', [alive]);
    const idle = await fetch(base + '/api/me', { headers: { Authorization: 'Bearer ' + alive } }); assert.strictEqual(idle.status, 401); assert(/without activity/.test((await idle.json()).error));
    const sec = await api('GET', '/security'); assert(sec.checks.length >= 6 && sec.status.you_are_in_office && sec.status.managers_without_2fa >= 1);
    // an administrator resets a lost phone
    const rm = (await api('GET', '/users')).find(u => u.username === 'remmgr'); await api('POST', `/security/users/${rm.id}/reset-2fa`);
    assert.strictEqual((await out('POST', '/login', { username: 'remmgr', password: 'remote123' })).two_factor, 'enrol');
    // built-in HTTPS (server edition with a certificate)
    const { execFileSync } = require('child_process'), os = require('os'), fs = require('fs'), pth = require('path');
    let tlsOk = false;
    try {
      const dir = fs.mkdtempSync(pth.join(os.tmpdir(), 'tls-'));
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-keyout', pth.join(dir, 'k.pem'), '-out', pth.join(dir, 'c.pem')], { stdio: 'ignore' });
      const t = await start({ port: 0, host: '127.0.0.1', tls: { cert: fs.readFileSync(pth.join(dir, 'c.pem')), key: fs.readFileSync(pth.join(dir, 'k.pem')) }, mode: 'server' });
      const body = await new Promise((res, rej) => require('https').get({ host: '127.0.0.1', port: t.port, path: '/api/status', rejectUnauthorized: false }, r => { let d = ''; r.on('data', x => d += x); r.on('end', () => res({ d, h: r.headers })); }).on('error', rej));
      assert(JSON.parse(body.d).version && body.h['strict-transport-security'] && body.h['x-content-type-options'] === 'nosniff'); t.server.close(); tlsOk = true;
    } catch (e) { if (!/ENOENT/.test(e.message)) throw e; }
    ok(`working from anywhere: office network recognised, PIN and set-up only in the office, two-step sign-in set up and required for managers away from the office (single-use tickets, no code replay), office-only roles, lock-out after wrong passwords, sessions listed and ended, idle sign-out, lost-phone reset${tlsOk ? ', built-in HTTPS with security headers' : ''}`);
  }
  { // ---------- RSL Lekuka e-invoicing: signatures, demo registration, every sale reported in order, credit notes, offline, fiscal days, then the RSL protocol over mutual TLS
    const S = require('../services/lekuka/sign'), sim = require('../services/lekuka/simulator'), LK = require('../services/lekuka'), dbm = require('../db');
    const prev = 'hNVJXP/ACOiE8McD3pKsDlqBXpuaUqQOfPnMyfZWI9k=';
    assert.strictEqual(S.sha256b64(S.receiptString(322, { receiptType: 'FiscalInvoice', receiptCurrency: 'LSL', receiptGlobalNo: 85, receiptDate: '2024-02-19T09:23:07', receiptTotal: 50.35, receiptTaxes: [{ taxID: 1, taxAmount: 0, salesAmountWithTax: 7 }, { taxID: 2, taxRate: 0, taxAmount: 0, salesAmountWithTax: 10 }, { taxID: 3, taxRate: 14.5, taxAmount: 0.05, salesAmountWithTax: 0.35 }, { taxID: 4, taxRate: 10, taxAmount: 10, salesAmountWithTax: 10 }] }, prev)), '1ExxQU5/mXJiM40sWAwxdBNkSqIj2qCjAWJXt0+V4g4=');
    assert.strictEqual(S.sha256b64(S.receiptString(322, { receiptType: 'CreditNote', receiptCurrency: 'LSL', receiptGlobalNo: 85, receiptDate: '2024-02-19T09:23:07', receiptTotal: -40.35, receiptTaxes: [{ taxID: 1, taxAmount: 0, salesAmountWithTax: -7 }, { taxID: 2, taxRate: 0, taxAmount: 0, salesAmountWithTax: -10 }, { taxID: 3, taxRate: 14.5, taxAmount: -3, salesAmountWithTax: -23 }] }, prev)), 'N4dMwVTbSXCr7qYPGj3sgLNkBKQDt1YlPnoz8xz8fYI=');
    const qu = S.qrUrl('https://invoice.rsl.org.ls/', 321, '2023-04-03T10:00:00', 1112223331, Buffer.from('x').toString('base64')); assert(/^https:\/\/invoice\.rsl\.org\.ls\/0000000321030420231112223331[0-9A-F]{16}$/.test(qu), qu);
    // registration in demo mode (a VAT-registered business)
    { const co = (await api('GET', '/settings')).company; await api('PUT', '/settings/company', { ...co, tax_number: '100200300' }); }
    let ls = await api('GET', '/lekuka/status'); assert(!ls.settings.enabled && /^SERP[0-9A-F]{16}$/.test(ls.serial_no));
    await api('POST', '/lekuka/verify', { mode: 'demo', device_id: 321, activation_key: 'short' }, true);
    const tp = await api('POST', '/lekuka/verify', { mode: 'demo', device_id: 321, activation_key: 'AbCd1234' }); assert(tp.taxPayerName && tp.taxPayerTIN);
    ls = await api('POST', '/lekuka/register', { mode: 'demo', device_id: 321, activation_key: 'AbCd1234' });
    assert(ls.settings.enabled && ls.settings.has_key && !ls.settings.private_key && ls.taxes.length >= 5 && ls.settings.cert_valid_till > new Date().toISOString().slice(0, 10));
    const tt = (await api('GET', '/pos/terminals')).find(t => t.id === retail.id); const sid = tt.open_session_id || (await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 0 })).id;
    const sell = (lines, pays) => api('POST', '/pos/checkout', { session_id: sid, lines, payments: pays });
    const settle = async () => { for (let i = 0; i < 20; i++) { await api('POST', '/lekuka/send'); if (!(await api('GET', '/lekuka/status')).queued) return; await new Promise(r => setTimeout(r, 100)); } };
    // a till sale: numbered, signed, QR code and verification code on the receipt, then accepted by Lekuka
    const s1 = await sell([{ product_id: P('White Bread').id, qty: 2 }, { product_id: P('Maize Meal').id, qty: 1 }], [{ method_id: M('Cash').id, amount: 200 }]);
    assert(s1.fiscal && s1.fiscal.global_no === 1 && s1.fiscal.receipt_counter === 1 && s1.fiscal.day_no === 1 && s1.fiscal.receipt_type === 'Receipt' && /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/.test(s1.fiscal.verification_code));
    assert(s1.fiscal.qr_url.startsWith('https://invoice.rsl.org.ls/0000000321') && /<svg/.test(s1.fiscal.qr_svg) && s1.order.fiscal.global_no === 1);
    await settle();
    let docs = await api('GET', '/lekuka/receipts'); assert.strictEqual(docs[0].status, 'sent'); assert.strictEqual(docs[0].color, 'Valid');
    // invoices: a business customer (TIN) gets a fiscal invoice with buyer data; a customer without TIN a receipt
    const bizCust = await api('POST', '/partners', { name: 'Maseru Hardware (Pty) Ltd', is_customer: 1, tax_number: '200123456' });
    const inv = await api('POST', '/invoices', { kind: 'customer_invoice', partner_id: bizCust.id, lines: [{ description: 'Shelving', qty: 2, unit_price: 500, tax_rate: 15 }, { description: 'Delivery (zero-rated)', qty: 1, unit_price: 100, tax_rate: 0 }] });
    const pi = await api('POST', `/invoices/${inv.id}/post`); assert(pi.fiscal.receipt_type === 'FiscalInvoice' && pi.fiscal.global_no === 2);
    const rcv = (await dbm.one('SELECT receipt FROM lekuka_receipts WHERE doc_kind = ? AND doc_id = ?', ['invoice', inv.id])).receipt; const rj = typeof rcv === 'string' ? JSON.parse(rcv) : rcv;
    assert(rj.buyerData.buyerTIN === '200123456' && rj.receiptTaxes.length === 2 && rj.receiptTaxes.find(t => t.taxRate === 15).taxAmount === round(1150 / 115 * 15) && rj.receiptPayments[0].moneyTypeCode === 'Credit');
    // a refund at the till becomes a credit note pointing at the original sale
    const rf = await api('POST', `/pos/orders/${s1.order_id}/refund`, { lines: [{ line_id: s1.order.lines[0].id, qty: 1 }], method_id: M('Cash').id, reason: 'Stale loaf returned' });
    assert(rf.fiscal.receipt_type === 'CreditNote' && rf.fiscal.global_no === 3);
    await settle();
    docs = await api('GET', '/lekuka/receipts'); assert(docs.every(d => d.status === 'sent' && d.color === 'Valid'), JSON.stringify(docs.map(d => [d.global_no, d.color, d.validation_errors])));
    const cn = (await dbm.one(`SELECT receipt FROM lekuka_receipts WHERE doc_kind = 'pos_refund'`)).receipt; const cj = typeof cn === 'string' ? JSON.parse(cn) : cn;
    assert(cj.creditDebitNote.receiptID && cj.receiptTotal < 0 && cj.receiptNotes === 'Stale loaf returned');
    // a VAT rate RSL does not have stops the sale with a clear message (fix the item first)
    const odd = await api('POST', '/taxes', { name: 'VAT 12% (wrong)', rate: 12, price_includes_tax: 1 });
    const oddP = await api('POST', '/products', { name: 'Odd-rated item', type: 'service', uom: 'Unit', price: 50, tax_id: odd.id });
    const bad = await api('POST', '/pos/checkout', { session_id: sid, lines: [{ product_id: oddP.id, qty: 1 }], payments: [{ method_id: M('Cash').id, amount: 50 }] }, true); assert(/no Lekuka tax/.test(JSON.stringify(bad)));
    // no internet: selling goes on, documents keep their numbers and go later, strictly in order
    await api('PUT', '/lekuka/options', { simulate_offline: true });
    const s2 = await sell([{ product_id: P('White Bread').id, qty: 1 }], [{ method_id: M('Cash').id, amount: 50 }]);
    const s3 = await sell([{ product_id: P('Maize Meal').id, qty: 1 }], [{ method_id: M('Card').id, amount: P('Maize Meal').price }]);
    assert(s2.fiscal.global_no === 4 && s3.fiscal.global_no === 5);
    await api('POST', '/lekuka/send'); ls = await api('GET', '/lekuka/status'); assert(ls.queued === 2 && /practice: offline/.test(ls.settings.last_error));
    await api('PUT', '/lekuka/options', { simulate_offline: false }); await settle();
    ls = await api('GET', '/lekuka/status'); assert(!ls.queued && !ls.settings.last_error && ls.sent === 5);
    // end of the day: the Z report (counters, signed) closes the fiscal day; the next sale opens day 2
    const cd = await api('POST', '/lekuka/close-day'); assert.strictEqual(cd.status, 'closed');
    const dd = await dbm.one('SELECT * FROM lekuka_days WHERE day_no = 1'); assert(dd.server_signature && dd.reconciliation === 'Auto');
    const s4 = await sell([{ product_id: P('White Bread').id, qty: 1 }], [{ method_id: M('Cash').id, amount: 50 }]); assert(s4.fiscal.day_no === 2 && s4.fiscal.receipt_counter === 1 && s4.fiscal.global_no === 6);
    await settle();
    const tin = await api('POST', '/lekuka/verify-tin', { tin: '200123456' }); assert(/200123456/.test(tin.taxPayerName));
    const fl = await fetch(base + `/api/lekuka/days/${dd.id}/file`, { headers: { Authorization: 'Bearer ' + token } }); const fj = await fl.json(); assert(fj.header.fiscalDayNo === 1 && fj.content.receipts.length === 5 && fj.footer.fiscalDayDeviceSignature.hash);
    // a document changed after it was signed is caught by Lekuka (signature) and the day cannot close
    await api('PUT', '/lekuka/options', { simulate_offline: true });
    const s5 = await sell([{ product_id: P('White Bread').id, qty: 1 }], [{ method_id: M('Cash').id, amount: 50 }]);
    await dbm.query(`UPDATE lekuka_receipts SET receipt = JSON_SET(receipt, '$.receiptTotal', 1.00) WHERE doc_id = ? AND doc_kind = 'pos_order'`, [s5.order_id]);
    await api('PUT', '/lekuka/options', { simulate_offline: false }); await settle();
    const red = (await api('GET', '/lekuka/receipts?problems=1')).find(d => d.doc_id === s5.order_id); assert(red.color === 'Red' && JSON.stringify(red.validation_errors).includes('RCPT020'));
    const cd2 = await api('POST', '/lekuka/close-day'); assert.strictEqual(cd2.status, 'close_failed');
    // the RSL protocol over HTTPS with the device certificate (mutual TLS) – against a stand-in for RSL's test server
    const crypto = require('crypto'), PK = require('../services/lekuka/pki'), fs = require('fs'), os = require('os'), pth = require('path');
    await sim.reset(); await dbm.query('DELETE FROM lekuka_receipts'); await dbm.query('DELETE FROM lekuka_days'); await dbm.query('UPDATE lekuka_state SET global_no = 0, last_day_no = 0, last_receipt_date = NULL'); await dbm.setSetting('lekuka', {}); LK._reset();
    const ca = await sim.caCert(); const caKey = (await dbm.getSetting('lekuka_sim')).ca.key;
    const srvKey = PK.newKey(); const srvCert = PK.certificate({ subject: { CN: 'localhost' }, issuer: { CN: 'Lekuka DEMO CA', O: 'Revenue Services Lesotho (DEMO)', C: 'LS' }, spkiDer: crypto.createPublicKey(srvKey).export({ type: 'spki', format: 'der' }), issuerKey: caKey, server: true, dns: ['localhost', '127.0.0.1'] });
    const mock = await require('../services/lekuka/mock').start({ key: srvKey, cert: srvCert, ca });
    const caFile = pth.join(fs.mkdtempSync(pth.join(os.tmpdir(), 'lk-')), 'ca.pem'); fs.writeFileSync(caFile, ca);
    process.env.MALUTI_LEKUKA_URL = `https://127.0.0.1:${mock.address().port}`; process.env.MALUTI_LEKUKA_CA = caFile;
    await api('POST', '/lekuka/register', { mode: 'live', device_id: 555, activation_key: 'LIVE0001' }, true); // live only once S-ERP is accredited by RSL
    ls = await api('POST', '/lekuka/register', { mode: 'test', device_id: 555, activation_key: 'TEST0001' }); assert(ls.settings.mode === 'test' && ls.settings.config.deviceOperatingMode === 'Online');
    const t1 = await sell([{ product_id: P('White Bread').id, qty: 3 }], [{ method_id: M('Cash').id, amount: 100 }]); assert(t1.fiscal.global_no === 1 && t1.fiscal.mode === 'test');
    await settle(); docs = await api('GET', '/lekuka/receipts'); assert(docs[0].status === 'sent' && docs[0].color === 'Valid' && docs[0].receipt_id);
    assert.strictEqual((await api('POST', '/lekuka/close-day')).status, 'closed');
    const renewed = await api('POST', '/lekuka/renew'); assert(renewed.valid_till);
    const t2 = await sell([{ product_id: P('White Bread').id, qty: 1 }], [{ method_id: M('Cash').id, amount: 50 }]); await settle(); assert((await api('GET', '/lekuka/receipts'))[0].color === 'Valid'); // signed with the renewed certificate
    await api('POST', '/lekuka/close-day');
    mock.close(); delete process.env.MALUTI_LEKUKA_URL; delete process.env.MALUTI_LEKUKA_CA;
    await api('PUT', '/lekuka/options', { enabled: false }); void t2;
    ok('Lekuka e-invoicing: hashes match RSL\'s published examples; device registered (own key, certificate request, certificate); till sales, fiscal invoices with buyer TIN and credit notes for refunds are numbered, signed, QR-coded and accepted in order; unknown VAT rates stop the sale; offline selling queues and catches up in order; Z report closes the day and the next opens; changed documents are rejected; the same over mutual-TLS HTTPS; live refused until accredited; certificate renewal');
  }
  { // ---------- My Wallet payments at the till (My Wallet API v4): demo simulator, then live against a mock that checks signatures like the v4 server
    const tt = (await api('GET', '/pos/terminals')).find(t => t.id === retail.id); const sid = tt.open_session_id || (await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 0 })).id;
    const sell = (lines, pays, fail) => api('POST', '/pos/checkout', { session_id: sid, lines, payments: pays }, fail);
    const bread = P('White Bread'); const two = [{ product_id: bread.id, qty: 2 }];
    assert(!(await api('GET', '/mywallet/status')).settings.enabled);
    assert(!(await api('GET', '/pos/catalog')).methods.some(m => /^mywallet:/.test(m.plugin_id || '')));
    await api('PUT', '/mywallet/settings', { enabled: true, mode: 'demo' });
    const cat2 = await api('GET', '/pos/catalog'); const MWm = cat2.methods.find(m => m.plugin_id === 'mywallet:wallet'), SWm = cat2.methods.find(m => m.plugin_id === 'mywallet:switch');
    assert(MWm && SWm && cat2.mywallet.enabled && cat2.mywallet.members.some(x => x.name === 'M-Pesa') && !cat2.mywallet.members.some(x => x.code === '2010002'));
    await sell(two, [{ method_id: MWm.id, amount: 36 }], true);                                  // no request at all
    let pr = await api('POST', '/mywallet/payments', { method_id: MWm.id, amount: 36, payer_cell: '+266 5800 1122', session_id: sid });
    assert(pr.status === 'PENDING' && pr.qr_text === 'MWPAY:' + pr.code && pr.qr_svg && pr.payer_cell === '58001122' && pr.mode === 'demo');
    await sell(two, [{ method_id: MWm.id, amount: 36, mywallet_payment_id: pr.id }], true);    // not approved yet
    pr = await api('POST', `/mywallet/payments/${pr.id}/simulate`, { outcome: 'approve' }); assert(pr.paid && pr.mw_reference);
    await sell(two, [{ method_id: MWm.id, amount: 35, mywallet_payment_id: pr.id }, { method_id: M('Cash').id, amount: 1 }], true);   // amount differs from what was approved
    await sell(two, [{ method_id: SWm.id, amount: 36, mywallet_payment_id: pr.id }], true);    // approved for the other method
    const s1 = await sell(two, [{ method_id: MWm.id, amount: 36, mywallet_payment_id: pr.id }]);
    const o1 = await api('GET', '/pos/orders/' + s1.order_id);
    assert(o1.payments.some(x => x.reference === 'MW ' + pr.code && x.phone === '58001122'));
    await sell(two, [{ method_id: MWm.id, amount: 36, mywallet_payment_id: pr.id }], true);    // the same approval cannot pay a second sale
    // part My Wallet, part cash with change
    let p2 = await api('POST', '/mywallet/payments', { method_id: MWm.id, amount: 20 }); p2 = await api('POST', `/mywallet/payments/${p2.id}/simulate`, {});
    const s2 = await sell(two, [{ method_id: MWm.id, amount: 20, mywallet_payment_id: p2.id }, { method_id: M('Cash').id, amount: 20 }]); assert.strictEqual(s2.change, 4);
    // declined, cancelled, other wallets through the switch
    let p3 = await api('POST', '/mywallet/payments', { method_id: MWm.id, amount: 10 }); p3 = await api('POST', `/mywallet/payments/${p3.id}/simulate`, { outcome: 'decline' }); assert(p3.status === 'DECLINED' && p3.final);
    let p4 = await api('POST', '/mywallet/payments', { method_id: MWm.id, amount: 10 }); p4 = await api('POST', `/mywallet/payments/${p4.id}/cancel`); assert.strictEqual(p4.status, 'CANCELLED');
    await api('POST', '/mywallet/payments', { method_id: SWm.id, amount: 10 }, true);           // which wallet?
    await api('POST', '/mywallet/payments', { method_id: MWm.id, amount: 10, payer_cell: '12345' }, true);
    const p5 = await api('POST', '/mywallet/payments', { method_id: SWm.id, amount: 10, payer_member: '2010001', payer_cell: '57001234' }); assert(p5.channel === 'switch' && /M-Pesa/.test(p5.instructions) && !p5.qr_text && p5.member_name === 'M-Pesa');
    // refunds go back to My Wallet; a cash sale cannot be refunded to My Wallet
    const rf = await api('POST', `/pos/orders/${s1.order_id}/refund`, { method_id: MWm.id, session_id: sid });
    assert(rf.mywallet && rf.mywallet[0].status === 'DONE' && rf.mywallet[0].amount === 36);
    assert.strictEqual((await api('GET', `/mywallet/payments/${pr.id}`)).status, 'REFUNDED');
    const cashSale = await sell(two, [{ method_id: M('Cash').id, amount: 36 }]);
    await api('POST', `/pos/orders/${cashSale.order_id}/refund`, { method_id: MWm.id, session_id: sid }, true);
    let mst = await api('GET', '/mywallet/status'); assert(mst.today.count >= 2 && mst.digital_due >= 20 && mst.recent.length >= 5);
    ok('My Wallet payments (demo): request with QR code, sale only after approval, exact amount and method, one approval per sale, split with cash, declined / cancelled / other wallets via the switch, refund back to the wallet');

    // live: link with the agent number and password (activation), then sign every call
    const mock = await require('./mock-mywallet').start({ agent: '100045', password: '9911' });
    await api('POST', '/mywallet/link', { api_url: mock.url, agent_no: '100045', password: '0000' }, true);
    const act = await api('POST', '/activation/agent', { agent_no: '100045', password: '9911' });
    assert(act.activated && act.agent.check === 'mywallet' && act.agent.till_number === '100045');
    mst = await api('GET', '/mywallet/status'); const secret = Object.values(mock.keys)[0].secret;
    assert(mst.settings.enabled && mst.settings.mode === 'live' && mst.settings.key_id && mst.settings.secret === '********' && !JSON.stringify(mst).includes(secret));
    assert.strictEqual((await api('POST', '/mywallet/test')).till_number, '100045');
    let lp = await api('POST', '/mywallet/payments', { method_id: MWm.id, amount: 36, payer_cell: '58001122' });
    const create = mock.calls.find(c => c.url === '/api/v4/pos/payments'); assert(/^serp-pay-/.test(create.headers['idempotency-key']) && JSON.parse(create.body).merchant_reference.startsWith('SERP-'));
    assert(lp.mode === 'live' && lp.status === 'PENDING' && lp.code);
    assert.strictEqual((await api('GET', '/mywallet/payments/' + lp.id)).status, 'PENDING');
    mock.pay(lp.code);
    lp = await api('GET', '/mywallet/payments/' + lp.id); assert(lp.paid && /^MW4P\./.test(lp.mw_reference));
    const s3 = await sell(two, [{ method_id: MWm.id, amount: 36, mywallet_payment_id: lp.id }]);
    const rf2 = await api('POST', `/pos/orders/${s3.order_id}/refund`, { method_id: MWm.id, session_id: sid, lines: [{ line_id: (await api('GET', '/pos/orders/' + s3.order_id)).lines[0].id, qty: 1 }] });
    const rcall = mock.calls.filter(c => /\/refund$/.test(c.url)).pop(); assert(JSON.parse(rcall.body).amount === 18 && /^serp-refund-/.test(rcall.headers['idempotency-key']));
    assert(rf2.mywallet[0].status === 'DONE' && (await api('GET', '/mywallet/payments/' + lp.id)).status === 'PARTIALLY_REFUNDED');
    let lc = await api('POST', '/mywallet/payments', { method_id: MWm.id, amount: 5 }); lc = await api('POST', `/mywallet/payments/${lc.id}/cancel`); assert.strictEqual(lc.status, 'CANCELLED');
    // a wrong key is refused by My Wallet
    await api('PUT', '/mywallet/settings', { secret: 'sk_wrong' });
    const bad = await api('POST', '/mywallet/test', {}, true); assert(/signature/i.test(bad.error || JSON.stringify(bad)));
    await api('PUT', '/mywallet/settings', { enabled: false }); mock.close();
    assert(!(await api('GET', '/pos/catalog')).methods.some(m => /^mywallet:/.test(m.plugin_id || '')));
    ok('My Wallet payments (live): activation by agent number + password at My Wallet returns the shop key (kept secret), every call signed and idempotent, sale after the customer pays, partial refund, cancel, wrong key refused');
  }
  { // ---------- 1.29.1 guest Wi-Fi and ordering from the table: sign up, table number, menu, order → waiter alert → kitchen, bill, pay by My Wallet from the phone
    let gtok = null;
    const g = async (method, url, body, fail) => {
      const r = await fetch(base + '/api/guest' + url, { method, headers: { 'Content-Type': 'application/json', ...(gtok ? { 'X-Guest-Token': gtok } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const d = await r.json();
      if (fail) { assert(!r.ok, `guest ${method} ${url} should fail`); return d; }
      if (!r.ok) throw new Error(`guest ${method} ${url} -> ${r.status} ${JSON.stringify(d)}`); return d;
    };
    assert.strictEqual((await g('GET', '/info')).enabled, false);
    await g('POST', '/register', { name: 'Palesa', cell: '58771234', password: 'pa55' }, true);              // switched off
    const gs = await api('PUT', '/guest-admin/settings', { enabled: true, wifi: { mode: 'mikrotik', login_by: 'trial', ssid: 'Cafe Guest' } });
    assert(gs.enabled && gs.wifi.mode === 'mikrotik');
    await api('PUT', '/mywallet/settings', { enabled: true, mode: 'demo' });
    // tables: one QR code per table, and the router's login page
    const cards = await api('GET', '/guest-admin/tables'); assert(cards.tables.length >= 4 && cards.tables.every(t => /\/t\/[\w-]{20}$/.test(t.url) && t.qr_svg));
    const rf = await api('GET', '/guest-admin/router'); assert(/\$\(link-login-only-esc\)/.test(rf.login_html) && /walled-garden/.test(rf.commands) && /trial/.test(rf.commands));
    // sign up (bad cell, short password, then ok; the same number twice is refused)
    await g('POST', '/register', { name: 'Palesa', cell: '12345', password: 'pa55' }, true);
    await g('POST', '/register', { name: 'Palesa', cell: '58771234', password: 'pa' }, true);
    const reg = await g('POST', '/register', { name: 'Palesa Mokoena', cell: '+266 5877 1234', password: 'pa55', marketing_ok: true });
    assert(reg.token && reg.guest.cell === '58771234');
    await g('POST', '/register', { name: 'Someone', cell: '58771234', password: 'xxxx' }, true);
    assert((await api('GET', '/partners?is_customer=1&q=Palesa')).some(p => /guest-wifi/.test(p.tags || ''))); // added to contacts
    await g('POST', '/login', { cell: '58771234', password: 'wrong' }, true);
    gtok = (await g('POST', '/login', { cell: '58771234', password: 'pa55' })).token;
    await g('GET', '/me');
    // Wi-Fi: the phone is logged in to the MikroTik hotspot (trial login with its MAC); routers on the internet are refused
    const wf = await g('POST', '/wifi', { mac: 'aa-bb-cc-11-22-33', ip: '10.5.50.12', login: 'http://10.5.50.1/login', dst: 'http://example.com/' });
    assert(wf.action === 'http://10.5.50.1/login' && wf.fields.username === 'T-AA:BB:CC:11:22:33' && wf.fields.dst === 'http://example.com/');
    await g('POST', '/wifi', { mac: 'aa-bb-cc-11-22-33', login: 'https://evil.example.com/login' }, true);
    // menu: guest categories only, nothing sold by weight
    const menu = await g('GET', '/menu'); const items = menu.flatMap(c => c.products);
    const burger = items.find(p => p.name.startsWith('Beef Burger')), coke = items.find(p => p.name.startsWith('Coca-Cola'));
    assert(burger && coke && items.every(p => p.price > 0));
    // table by number ("t2", "T2", "2" all work); ordering without a table is refused
    await g('POST', '/order', { items: [{ product_id: burger.id, qty: 1 }] }, true);
    await g('POST', '/table', { table: 'T99' }, true);
    const fl = await api('GET', '/pos/floors'); const freeT = fl.flatMap(f => f.tables).find(t => !t.order_id && /^T\d+$/.test(t.name));
    const jt = await g('POST', '/table', { table: freeT.name.toLowerCase() }); assert.strictEqual(jt.table.name, freeT.name);
    // order: prices come from the server, made-up products and silly quantities are refused
    await g('POST', '/order', { items: [{ product_id: burger.id, qty: 0 }] }, true);
    await g('POST', '/order', { items: [{ product_id: 999999, qty: 1 }] }, true);
    const o1 = await g('POST', '/order', { items: [{ product_id: burger.id, qty: 2, note: 'well done' }, { product_id: coke.id, qty: 2, unit_price: 1 }], note: 'We are in a hurry' });
    assert.strictEqual(o1.status, 'new'); assert(o1.total > 0 && o1.total <= round(burger.price * 2 + coke.price * 2)); // promotions apply; the guest's unit_price is ignored
    // the waiter is alerted on the till: the table shows it, the alert lists the items
    let al = await api('GET', '/pos/guest-requests'); const a1 = al.find(x => x.id === o1.id);
    assert(a1 && a1.kind === 'order' && a1.guest_name === 'Palesa Mokoena' && a1.table_name === freeT.name && a1.items.some(i => i.name.startsWith('Beef Burger') && i.note === 'well done'));
    assert((await api('GET', '/pos/floors')).flatMap(f => f.tables).find(t => t.id === freeT.id).guest_alerts >= 1);
    // a second order is declined by the waiter with a reason – the guest sees it
    const o2 = await g('POST', '/order', { items: [{ product_id: coke.id, qty: 1 }] });
    await api('POST', `/pos/guest-requests/${o2.id}/decline`, { reason: 'Out of Coke' });
    await api('POST', `/pos/guest-requests/${o2.id}/accept`, {}, true);                            // already handled
    // accept the first: the table's order opens and goes to the kitchen and bar displays
    const rsx = (await api('GET', '/pos/terminals')).find(t => t.id === rest.id); const rsid = rsx.open_session_id || (await api('POST', '/pos/sessions/open', { terminal_id: rest.id, opening_cash: 0 })).id;
    const acc = await api('POST', `/pos/guest-requests/${o1.id}/accept`, { session_id: rsid });
    let ord = await api('GET', '/pos/orders/' + acc.order_id);
    assert.strictEqual(ord.table_id, freeT.id); assert.strictEqual(round(ord.total), o1.total); assert(/We are in a hurry/.test(ord.notes || ''));
    assert(ord.lines.every(l => l.kitchen_status === 'sent'));
    assert((await api('GET', '/pos/kitchen?station=kitchen')).some(t => t.order_id === ord.id && t.lines.some(l => l.note === 'well done')));
    let me = await g('GET', '/me');
    assert(me.order && me.order.id === ord.id && me.order.total === o1.total && me.requests.some(q => q.id === o2.id && q.status === 'declined' && q.reason === 'Out of Coke'));
    // "add to the order": the waiter's till holds an old copy – it cannot overwrite what the guest added (409), the new copy saves
    const o3 = await g('POST', '/order', { items: [{ product_id: coke.id, qty: 1 }] });
    await api('POST', `/pos/guest-requests/${o3.id}/accept`, { session_id: rsid, send: true });
    const stale = await fetch(base + `/api/pos/orders/${ord.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ rev: ord.rev, lines: ord.lines.map(l => ({ id: l.id, product_id: l.product_id, qty: l.qty, note: l.note })) }) });
    assert.strictEqual(stale.status, 409);
    await api('POST', `/pos/orders/${ord.id}/pay`, { rev: ord.rev, payments: [{ method_id: M('Cash').id, amount: 1000 }] }, true); // the till's total is stale
    ord = await api('GET', '/pos/orders/' + ord.id); assert.strictEqual(ord.lines.length, 3); assert.strictEqual(round(ord.total), round(o1.total + o3.total));
    // call the waiter, ask for the bill (asking twice does not spam), the waiter marks them done
    const c1 = await g('POST', '/call', { kind: 'call' }); const c2 = await g('POST', '/call', { kind: 'call' }); assert(c2.again && c2.id === c1.id);
    const b1 = await g('POST', '/call', { kind: 'bill' });
    await api('POST', `/pos/guest-requests/${c1.id}/done`); await api('POST', `/pos/guest-requests/${b1.id}/done`);
    // pay the bill from the phone with My Wallet (demo): approval closes the sale, fiscal receipt and all
    me = await g('GET', '/me'); assert(me.pay.mywallet && me.order.total === round(ord.total));
    let pay = await g('POST', '/pay', { channel: 'wallet' });
    assert(pay.status === 'waiting' && pay.code && pay.amount === round(ord.total));
    await g('POST', '/order', { items: [{ product_id: coke.id, qty: 1 }] }, true);                     // no ordering while a payment waits
    pay = await g('POST', `/pay/${pay.id}/simulate`, { outcome: 'approve' });
    assert(pay.paid && pay.number && /^\/r\//.test(pay.receipt_url));
    const paidOrd = await api('GET', '/pos/orders/' + ord.id);
    assert(paidOrd.status === 'paid' && paidOrd.payments.some(p => p.reference === 'MW ' + pay.code));
    al = await api('GET', '/pos/guest-requests'); assert(al.some(x => x.kind === 'pay' && x.status === 'info' && /Paid/.test(x.note)));
    // after paying the guest is let go of the table: the next party's bill is not theirs to see
    me = await g('GET', '/me'); assert(!me.order && !me.table && me.closed && me.closed.number === pay.number);
    // a waiter declines-or-accepts nothing twice; a second guest can only use a table QR when "scan the table QR" is required
    await api('PUT', '/guest-admin/settings', { require_qr: true, auto_accept: true });
    await g('POST', '/table', { table: freeT.name }, true);
    const tcard = (await api('GET', '/guest-admin/tables')).tables.find(t => t.id === freeT.id);
    const viaQr = await g('POST', '/table', { token: tcard.token }); assert(viaQr.via_qr);
    const info = await g('GET', '/info?t=' + tcard.token); assert(info.table.name === freeT.name && info.me.name === 'Palesa Mokoena');
    // auto-accept (guests who scanned the table QR): straight to the kitchen, the waiter only gets a notice
    const o4 = await g('POST', '/order', { items: [{ product_id: burger.id, qty: 1 }] }); assert.strictEqual(o4.status, 'accepted');
    al = await api('GET', '/pos/guest-requests'); const a4 = al.find(x => x.id === o4.id); assert(a4 && a4.status === 'info' && a4.order_id);
    assert((await api('GET', '/pos/orders/' + a4.order_id)).lines.every(l => l.kitchen_status === 'sent'));
    await api('POST', `/pos/guest-requests/${o4.id}/done`);
    // a new table code switches the old QR off
    await api('POST', `/guest-admin/tables/${freeT.id}/new-code`); await g('POST', '/table', { token: tcard.token }, true);
    // staff reset a forgotten password; guests list
    const gl = await api('GET', '/guest-admin/guests'); const pal = gl.find(x => x.cell === '58771234'); assert(pal && pal.orders >= 2 && pal.wifi_at);
    const np = await api('POST', `/guest-admin/guests/${pal.id}/reset-password`); await g('GET', '/me', null, true);   // signed out everywhere
    gtok = (await g('POST', '/login', { cell: '58771234', password: np.password })).token; assert(gtok);
    await api('POST', `/pos/orders/${a4.order_id}/void`, { reason: 'test' });
    // ---- hotel / lodge rooms: link the room (QR, or room number + the cell number on the booking), room service charged to the room, housekeeping, the room bill
    await api('PUT', '/guest-admin/settings', { require_qr: false, auto_accept: false });
    const rt = await api('POST', '/room-types', { name: 'Guest double', rate: 900, capacity: 2 });
    const rmA = await api('POST', '/rooms', { name: 'Room 41', room_type_id: rt.id });
    const bkA = await api('POST', '/bookings', { room_id: rmA.id, guest_name: 'Palesa Mokoena', guest_phone: '+266 5877 1234', check_in: todayStr, check_out: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10), check_in_now: true });
    assert.strictEqual(bkA.status, 'checked_in');
    const rcard = (await api('GET', '/guest-admin/tables')).rooms.find(x => x.id === rmA.id); assert(rcard && /\/room\/[\w-]{20}$/.test(rcard.url));
    const ri = await g('GET', '/info?r=' + rcard.token); assert(ri.room.name === 'Room 41' && ri.has_rooms);
    // a typed room number needs the cell on the booking: another guest is refused
    const other = await g('POST', '/register', { name: 'Stranger', cell: '62009988', password: 'abcd' });
    const keep = gtok; gtok = other.token; await g('POST', '/room', { room: '41' }, true); gtok = keep;
    const jr = await g('POST', '/room', { room: 'room 41' }); assert(jr.room.name === 'Room 41' && !jr.via_qr);
    me = await g('GET', '/me'); assert(me.stay && me.stay.room === 'Room 41' && me.stay.rate === 900 && me.stay.balance >= 900 && me.topics.clean);
    // room service → reception accepts at the front desk → kitchen, charged to the room (shows on the room bill)
    const ro = await g('POST', '/order', { to: 'room', items: [{ product_id: burger.id, qty: 1, note: 'no onions' }] });
    const fd = await api('GET', '/rooms/guest-requests'); const fr = fd.find(x => x.id === ro.id); assert(fr && fr.place === 'Room 41' && fr.items[0].note === 'no onions');
    const acr = await api('POST', `/rooms/guest-requests/${ro.id}/accept`, {}); assert(acr.charged_to_room);
    const rord = await api('GET', '/pos/orders/' + acr.order_id); assert(rord.status === 'paid' && /Room 41/.test(rord.tab_name) && rord.payments.some(p => p.kind === 'account') && rord.lines.every(l => l.kitchen_status === 'sent'));
    assert((await api('GET', '/pos/kitchen?station=kitchen')).some(t => t.order_id === rord.id));
    me = await g('GET', '/me'); assert(me.stay.restaurant.some(x => x.number === rord.number) && me.stay.balance === round(me.stay.room_total + rord.total));
    // housekeeping request: room goes on the housekeeping list; reception marks it done; the guest is told
    const hk = await g('POST', '/service', { topic: 'clean' }); assert((await g('POST', '/service', { topic: 'clean' })).again);
    await g('POST', '/service', { topic: 'other' }, true);                                             // "other" needs words
    assert((await api('GET', '/rooms')).find(x => x.id === rmA.id).housekeeping === 'dirty');
    assert((await api('GET', '/rooms')).find(x => x.id === rmA.id).guest_alerts >= 1);
    assert((await api('GET', '/pos/guest-requests')).some(x => x.id === hk.id && x.topic_name === 'Clean my room'));
    await api('POST', `/rooms/guest-requests/${hk.id}/done`);
    me = await g('GET', '/me'); assert(me.requests.some(q => q.id === hk.id && q.status === 'done'));
    // check-out lets the phone go of the room; the room service is on the guest bill (their account)
    const co = await api('POST', `/bookings/${bkA.id}/checkout`, {}); assert(co.number);
    me = await g('GET', '/me'); assert(!me.stay);
    await g('POST', '/service', { topic: 'towels' }, true);
    await api('PUT', '/guest-admin/settings', { require_qr: false, auto_accept: false, enabled: false }); await api('PUT', '/mywallet/settings', { enabled: false });
    ok('Guest Wi-Fi & table ordering: sign-up / sign-in by cell number, hotspot login for the phone, table by number or QR, online menu, guest orders alert the waiter (accept → kitchen, decline with reason), stale tills cannot overwrite guest additions, call waiter / ask for the bill, pay the bill from the phone with My Wallet (sale closed and fiscalised), guest let go after paying, scan-only tables and auto-accept, new table codes, password reset; hotel rooms: room linked by QR or room number + booking cell, room service charged to the room, housekeeping requests, the running room bill, let go at check-out');
  }
  { // ---------- 1.30 materials calculator: customer requirement → materials, labour, extras → quotation
    const vatId = (await api('GET', '/taxes'))[0].id;
    const mkp = (name, price, cost, uom) => api('POST', '/products', { name, type: 'stock', uom, price, cost, tax_id: vatId, opening_qty: 100 });
    const brick = await mkp('Stock brick NFX', 2.2, 1.5, 'Unit'), cement = await mkp('Cement 50kg PPC', 125, 100, 'Bag'), sand = await mkp('Building sand (m3)', 450, 300, 'm3');
    await mkp('Brickforce 150mm roll', 95, 70, 'Roll');
    let ind = await api('GET', '/calc/industries'); assert(ind.length === 4 && ind.every(i => i.installed === 0 && i.total >= 3));
    const ins = await api('POST', '/calc/install', { industry: 'building' }); assert(ins.added === 7 && ins.linked >= 4);
    assert.strictEqual((await api('POST', '/calc/install', { industry: 'building' })).added, 0);                     // not twice
    await api('POST', '/calc/install', { keys: ['t_garments', 'c_event'] });
    ind = await api('GET', '/calc/industries'); assert(ind.find(i => i.key === 'building').installed === 7 && ind.find(i => i.key === 'printing').installed === 1);
    const list = await api('GET', '/calc/templates'); const wall = list.find(t => t.name === 'Brick or block wall'); assert(wall && list.length === 9);
    const wt = await api('GET', '/calc/templates/' + wall.id);
    assert(wt.lines.find(l => l.label === 'Stock bricks').product_id === brick.id && wt.lines.find(l => l.label.startsWith('Cement')).product_id === cement.id);
    // 12 m × 2.4 m wall with 2 m² of windows, single skin, stock bricks
    let r = await api('POST', `/calc/templates/${wall.id}/compute`, { inputs: { length: 12, height: 2.4, openings: 2, unit: 1, skins: 1 } });
    const L = n => r.lines.find(l => l.label.startsWith(n));
    assert.strictEqual(r.requirements.find(x => x.key === 'area').value, 26.8);
    assert.strictEqual(L('Stock bricks').qty, 1464); assert.strictEqual(L('Stock bricks').unit_price, 2.2); assert.strictEqual(L('Stock bricks').total, 3220.8);
    assert.strictEqual(L('Cement').qty, 4); assert.strictEqual(L('Building sand').qty, 1); assert.strictEqual(L('Brickforce').qty, 5);
    assert(L('Maxi bricks').off && L('Concrete blocks').off);                                                         // not this kind of wall
    assert(r.missing.includes('Bricklaying') && L('Bricklaying').qty === 26.8);                                        // no labour rate yet
    await api('POST', `/calc/templates/${wall.id}/quote`, { inputs: { length: 12, height: 2.4, openings: 2 }, customer_name: 'Mohapi Builders' }, true);  // labour has no price
    // double skin, blocks instead → different products; bad numbers refused
    r = await api('POST', `/calc/templates/${wall.id}/compute`, { inputs: { length: 12, height: 2.4, openings: 2, unit: 1, skins: 2 } }); assert.strictEqual(L('Stock bricks').qty, 2927);
    await api('POST', `/calc/templates/${wall.id}/compute`, { inputs: { length: -3 } }, true);
    await api('POST', `/calc/templates/${wall.id}/compute`, { inputs: { length: 'abc' } }, true);
    // the salesperson sets the bricklaying rate, takes 100 bricks off (customer has some), adds 10% markup on materials
    const over = { [L('Bricklaying').line_id]: { unit_price: 85 }, [L('Stock bricks').line_id]: { qty: 2827 } };
    r = await api('POST', `/calc/templates/${wall.id}/compute`, { inputs: { length: 12, height: 2.4, openings: 2, skins: 2 }, overrides: over, markup_pct: 10 });
    assert.strictEqual(L('Stock bricks').qty, 2827); assert.strictEqual(L('Stock bricks').unit_price, 2.42); assert.strictEqual(L('Bricklaying').total, round(53.6 * 85));
    assert(!r.missing.length && r.totals.labour === round(53.6 * 85) && r.totals.total === round(r.totals.materials + r.totals.labour + r.totals.other));
    // the quotation: a new customer, lines without VAT as in Sales, same total, remembers the calculation
    const q = await api('POST', `/calc/templates/${wall.id}/quote`, { inputs: { length: 12, height: 2.4, openings: 2, skins: 2 }, overrides: over, markup_pct: 10, customer_name: 'Mohapi Builders', customer_phone: '58112233', valid_days: 14 });
    const so = await api('GET', '/sales/' + q.id);
    assert(so.status === 'quote' && /^Q\//.test(so.quote_number) && so.partner_name === 'Mohapi Builders' && so.calc_template_id === wall.id && /Wall length: 12 m/.test(so.notes));
    assert.strictEqual(Number(so.total), r.totals.total);   // the calculator shows exactly what the quotation says
    assert.strictEqual(so.lines.length, r.lines.filter(l => l.included).length);
    assert(so.lines.some(l => l.product_id === brick.id && Number(l.qty) === 2827 && Number(l.line_total) === round(2827 * 2.42)));
    const saved = typeof so.calc_inputs === 'string' ? JSON.parse(so.calc_inputs) : so.calc_inputs; assert(saved.inputs.skins === 2 && saved.markup_pct === 10);
    // switching a line off leaves it out of the quotation
    const q2 = await api('POST', `/calc/templates/${wall.id}/quote`, { inputs: { length: 5, height: 2 }, overrides: { [L('Bricklaying').line_id]: { off: true }, [L('Brickforce').line_id]: { off: true } }, partner_id: so.partner_id });
    assert(!(await api('GET', '/sales/' + q2.id)).lines.some(l => /Bricklaying|Brickforce/.test(l.description)));
    // the garment calculator: choices carry numbers (30 adult shirts → 50.5 m fabric, 252 buttons)
    const gar = list.find(t => t.name.startsWith('Garments'));
    const rg = await api('POST', `/calc/templates/${gar.id}/compute`, { inputs: { qty: 30, garment: 1, size: 1 } });
    assert.strictEqual(rg.lines.find(l => l.label.startsWith('Fabric')).qty, 50.5); assert.strictEqual(rg.lines.find(l => l.label === 'Buttons').qty, 252);
    assert.strictEqual(rg.lines.find(l => l.label === 'Zips').off, true);
    // the owner's own calculator: formulas are checked; cost-plus pricing; a rate and a price formula
    await api('POST', '/calc/templates', { name: 'Bad', inputs: [{ key: 'area', label: 'Area', type: 'number' }], lines: [{ label: 'x', formula: 'area * (2' }] }, true);
    await api('POST', '/calc/templates', { name: 'Bad', inputs: [{ key: 'area', label: 'Area', type: 'number' }], lines: [{ label: 'x', formula: 'aera * 2' }] }, true);
    await api('POST', '/calc/templates', { name: 'Bad', inputs: [{ key: 'if', label: 'If', type: 'number' }], lines: [{ label: 'x', formula: '1' }] }, true);
    await api('POST', '/calc/templates', { name: 'Bad', inputs: [{ key: 'a', label: 'A', type: 'number' }], lines: [{ label: 'x', formula: 'require(1)' }] }, true);
    const own = await api('POST', '/calc/templates', { name: 'Paving 60 mm', industry: 'building', pricing: 'cost_plus', markup_pct: 20,
      inputs: [{ key: 'area', label: 'Area', type: 'number', unit: 'm²', default: 10, min: 1 }, { key: 'far', label: 'Distance', type: 'select', default: 0, options: [{ label: 'In town', value: 0, vars: { km: 10 } }, { label: 'Outside town', value: 1, vars: { km: 60 } }] }],
      lines: [{ label: 'Cement', product_id: cement.id, formula: 'area / 10', unit: 'bags' }, { label: 'Sand', product_id: sand.id, formula: 'area * 0.05', unit: 'm³', round_to: 0.5 },
        { kind: 'labour', label: 'Laying', formula: 'area', unit: 'm²', unit_price: 60 }, { kind: 'other', label: 'Delivery', formula: '1', unit: 'trip', price_formula: 'km * 2 * 12' }] });
    const ro = await api('POST', `/calc/templates/${own.id}/compute`, { inputs: { area: 40, far: 1 } });
    const c1 = ro.lines.find(l => l.label === 'Cement');
    assert.strictEqual(c1.qty, 4); assert.strictEqual(c1.unit_price, round(100 * 1.2 * 1.15)); assert.strictEqual(c1.basis, 'cost');   // cost + 20% + VAT
    assert.strictEqual(ro.lines.find(l => l.label === 'Laying').total, 2400); assert.strictEqual(ro.lines.find(l => l.label === 'Delivery').total, 1440);
    // from a bill of materials (Manufacturing): 100 loaves from a 50-per-mix recipe → twice each component
    const boms = await api('GET', '/mrp/boms');
    if (boms.length) {
      const fb = await api('POST', '/calc/from-bom', { bom_id: boms[0].id });
      const bt = await api('GET', '/calc/templates/' + fb.id); assert(bt.pricing === 'cost_plus' && bt.lines.some(l => l.kind === 'labour'));
      const rb = await api('POST', `/calc/templates/${fb.id}/compute`, { inputs: { qty: Number(boms[0].output_qty) * 2 } });
      assert(rb.lines.filter(l => l.kind === 'material').every(l => l.raw > 0));
    }
    // copy and delete; quotations made with a deleted calculator stay
    const cp = await api('POST', `/calc/templates/${own.id}/copy`); assert((await api('GET', '/calc/templates/' + cp.id)).name === 'Paving 60 mm (copy)');
    await api('DELETE', `/calc/templates/${cp.id}`); assert(!(await api('GET', '/calc/templates')).some(t => t.id === cp.id));
    // ---- 1.31: each line offers a menu built from the product list; a job combines several calculations and extra items
    const face = await mkp('Face brick red', 4.5, 3, 'Unit'); await mkp('Sandpaper 120 grit', 8, 4, 'Sheet');
    for (const [n2, pr2, u2] of [['Plaster sand (m3)', 420, 'm3'], ['PVA paint 20L white', 899, 'Tin'], ['Roller and tray set', 89, 'Set']]) await mkp(n2, pr2, pr2 * 0.7, u2);
    const frame = await api('POST', '/products', { name: 'Steel door frame 813mm', type: 'stock', uom: 'Unit', price: 650, cost: 480, tax_id: vatId, opening_qty: 5 });
    let rm = await api('POST', `/calc/templates/${wall.id}/compute`, { inputs: { length: 12, height: 2.4, openings: 2 } });
    const bl = rm.lines.find(l => l.label === 'Stock bricks');
    assert(bl.choices.some(c => c.id === face.id) && bl.choices.some(c => c.id === brick.id) && !bl.choices.some(c => /Brickforce/.test(c.name)));   // whole words: not Brickforce
    assert(!rm.lines.find(l => l.label === 'Building sand').choices.some(c => /Sandpaper/.test(c.name)));
    rm = await api('POST', `/calc/templates/${wall.id}/compute`, { inputs: { length: 12, height: 2.4, openings: 2 }, overrides: { [bl.line_id]: { product_id: face.id } } });
    const fb2 = rm.lines.find(l => l.label === 'Stock bricks'); assert(fb2.product_id === face.id && fb2.unit_price === 4.5 && fb2.qty === 1464);
    await api('POST', `/calc/templates/${wall.id}/compute`, { overrides: { [bl.line_id]: { product_id: cement.id } } }, true);     // not on this line's menu
    assert((await api('GET', '/calc/product-menu?from=' + encodeURIComponent('brick'))).length === 2);
    const menu = await api('GET', '/calc/menu'); assert(menu.some(c => c.products.some(p => p.id === frame.id && p.price === 650)));
    // the job: wall + its plaster (both sides) + paint, labour off, plus 2 door frames from the menu
    const plaster = list.find(t => t.name === 'Plastering'), paintT = list.find(t => t.name.startsWith('Painting'));
    const offLabour = async tid => Object.fromEntries((await api('GET', '/calc/templates/' + tid)).lines.filter(l => l.kind === 'labour').map(l => [l.id, { off: true }]));
    const job = { parts: [
      { template_id: wall.id, title: 'Boundary wall', inputs: { length: 12, height: 2.4, openings: 2 }, overrides: await offLabour(wall.id) },
      { template_id: plaster.id, inputs: { area: 53.6 }, overrides: await offLabour(plaster.id) },
      { template_id: paintT.id, inputs: { area: 53.6, coats: 2, primer: 0 }, overrides: await offLabour(paintT.id) }],
      extras: [{ product_id: frame.id, qty: 2 }] };
    const jc = await api('POST', '/calc/job/compute', job);
    assert.strictEqual(jc.parts.length, 3); assert.strictEqual(jc.parts[0].title, 'Boundary wall');
    const cem = jc.lines.filter(l => l.product_id === cement.id);
    // cement for the wall (3.66 bags) and the plaster (6.33 bags) added first, rounded once: 10 bags, not 4 + 7 = 11
    assert.strictEqual(cem.length, 1); assert.strictEqual(cem[0].qty, 10); assert(cem[0].combined && cem[0].sections.length === 2);
    assert(jc.lines.some(l => l.product_id === frame.id && l.qty === 2 && l.total === 1300));
    assert.strictEqual(jc.totals.total, round(jc.lines.reduce((a, l) => a + l.total, 0)));
    // not combined: one line per part, named after the part
    const js = await api('POST', '/calc/job/compute', { ...job, combine: false });
    assert.strictEqual(js.lines.filter(l => l.product_id === cement.id).length, 2); assert(js.lines.some(l => l.description === 'Boundary wall – Cement 50kg PPC' && l.qty === 4));
    // one quotation for the whole job, same total, remembers the job
    const jq = await api('POST', '/calc/job/quote', { ...job, partner_id: so.partner_id, notes: 'Phase 1' });
    const jso = await api('GET', '/sales/' + jq.id);
    assert.strictEqual(Number(jso.total), jc.totals.total); assert.strictEqual(jso.lines.length, jc.lines.length);
    assert(/Boundary wall: Wall length 12 m/.test(jso.notes) && /Plastering: /.test(jso.notes) && /plus 1 other item/.test(jso.notes));
    const jsaved = typeof jso.calc_inputs === 'string' ? JSON.parse(jso.calc_inputs) : jso.calc_inputs;
    assert(jsaved.job.parts.length === 3 && jsaved.job.extras[0].product_id === frame.id && jso.calc_template_id === wall.id);
    assert.strictEqual(Number(jso.prices_incl), 1); assert(jso.lines.some(l => Number(l.line_total) === 1300));    // 2 × M 650 = M 1 300.00 exactly
    // ordinary quotations can keep prices with VAT too; the invoice gets prices without VAT and the same amounts
    const qi = await api('POST', '/sales', { partner_id: so.partner_id, prices_incl: 1, lines: [{ product_id: frame.id, description: 'Door frame', qty: 3, unit_price: 650, tax_rate: 15 }] });
    assert.strictEqual(Number(qi.total), 1950); assert.strictEqual(Number(qi.tax_total), 254.35);
    await api('POST', `/sales/${qi.id}/confirm`, {}); const inv = await api('POST', `/sales/${qi.id}/invoice`, {});
    const invd = await api('GET', '/invoices/' + inv.invoice_id); assert(Number(invd.total) === 1950 && Math.abs(Number(invd.lines[0].unit_price) - 565.2174) < 0.001);
    const qx = await api('POST', '/sales', { partner_id: so.partner_id, lines: [{ product_id: frame.id, description: 'Door frame', qty: 2, unit_price: 565.2174, tax_rate: 15 }] }); assert.strictEqual(Number(qx.prices_incl), 0);
    await api('POST', '/calc/job/quote', { parts: [], extras: [], partner_id: so.partner_id }, true);
    await api('POST', '/calc/job/quote', { ...job, parts: [job.parts[0]].map(p => ({ ...p, overrides: {} })), partner_id: so.partner_id }, true);   // labour has no price
    ok('Materials calculator: ready-made calculators per industry linked to the products by name, wall 12 × 2.4 m → 1 464 bricks / 4 bags cement / 1 m³ sand / 5 brickforce rolls, choices that carry numbers, quantities and prices adjusted per quote, markup and cost-plus pricing, rates and price formulas, formulas checked, quotation in Sales with the same total that remembers the calculation, calculator from a bill of materials');
  }
  const adminToken = token;
  const pin = await api('GET', '/pin-users'); const kat = pin.find(u => u.name === 'Cashier Kat');
  token = (await api('POST', '/pin-login', { user_id: kat.id, pin: '4321' })).token; ok('cashier PIN login');
  await api('GET', '/reports/pl', null, true); ok('cashier blocked from reports');
  await api('GET', '/crm/customers', null, true); await api('GET', '/recon', null, true); ok('cashier blocked from CRM & recon');
  await api('PUT', '/settings-logo', { data_url: png }, true); ok('cashier cannot change logo');
  await api('GET', '/hrm/employees', null, true); ok('cashier blocked from HR');
  await api('POST', '/pos/checkout', { session_id: sess.id, lines: [{ product_id: P('White Bread').id, qty: 1, discount_pct: 50 }], payments: [] }, true); ok('cashier cannot discount');
  { const tt = (await api('GET', '/pos/terminals')).find(t => t.id === retail.id); const sid = tt.open_session_id || (await api('POST', '/pos/sessions/open', { terminal_id: retail.id, opening_cash: 0 })).id;
    const cs = await api('POST', '/pos/checkout', { session_id: sid, lines: [{ product_id: P('White Bread').id, qty: 3 }], payments: [{ method_id: M('Cash').id, amount: 100 }] }); assert(cs.order.lines[0].rule_id); ok('cashier gets promotions automatically without discount rights'); }
  { const cl = await api('POST', '/expense-claims', { description: 'Airtime for shop phone', account_code: '6700', amount: 20 }); await api('POST', `/expense-claims/${cl.id}/approve`, {}, true); assert((await api('GET', '/expense-claims')).every(c => c.user_name === 'Cashier Kat')); ok('cashier can submit claims, sees only their own, cannot approve'); }
  { const me = await api('POST', '/attendance/me'); assert(['in', 'out'].includes(me.status)); await api('GET', '/attendance', null, true); ok('cashier clocks in from the till, cannot see the attendance report'); }
  await api('GET', '/setup-guide', null, true); ok('cashier cannot open the setup guide');
  { const b = await api('GET', '/business'); assert(b.modules.length); await api('PUT', '/business', { types: ['retail'] }, true); await api('POST', '/transfers', {}, true); ok('cashier sees enabled modules but cannot change them or move stock'); }
  { await api('GET', '/rfqs', null, true); await api('POST', '/equipment', { name: 'x' }, true); assert.strictEqual((await api('GET', '/projects')).length, 0);
    const eq = (await api('GET', '/equipment'))[0]; const rp = await api('POST', '/maintenance', { equipment_id: eq.id, title: 'Strange noise' }); assert(rp.number);
    await api('POST', `/maintenance/${rp.id}/done`, {}, true); assert((await api('GET', '/tickets')).length >= 0);
    ok('cashier can report a breakdown and use the helpdesk, but not manage machines, RFQs or projects'); }
  token = adminToken;

  console.log('\nALL SMOKE TESTS PASSED');
  process.exit(0);
})().catch(e => { console.error('\nFAILED:', e); process.exit(1); });

function round(n) { return Math.round(n * 100) / 100; }
