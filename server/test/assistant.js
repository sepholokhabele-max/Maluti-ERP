// Thuso (assistant) + WhatsApp test, with a fake Claude API and a fake WhatsApp Cloud API. Needs MySQL/MariaDB.
// DB_HOST=localhost DB_USER=erp DB_PASSWORD=erp123 node server/test/assistant.js
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
delete process.env.DB_NAME;
process.env.MALUTI_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'serp-test-'));
const DB = { host: process.env.DB_HOST || 'localhost', port: 3306, user: process.env.DB_USER || 'erp', password: process.env.DB_PASSWORD || 'erp123', database: 'maluti_assistant' };
delete process.env.DB_HOST; delete process.env.DB_USER; delete process.env.DB_PASSWORD; // so /db-config isn't locked
let base, token;
const ok = m => console.log('  ✓', m);
async function api(method, url, body, expectFail, tok = token) {
  const r = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text();
  if (expectFail) { assert(!r.ok, `${method} ${url} should fail`); return data; }
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(data)}`);
  return data;
}
const serve = handler => new Promise(res => { const s = http.createServer((req, rs) => { let b = ''; req.on('data', c => b += c); req.on('end', () => handler(req, rs, b ? JSON.parse(b) : null)); }); s.listen(0, '127.0.0.1', () => res(s)); });
const sendJson = (rs, code, j) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(j)); };

(async () => {
  const mysql = require('mysql2/promise');
  const c = await mysql.createConnection({ host: DB.host, user: DB.user, password: DB.password }); await c.query(`DROP DATABASE IF EXISTS \`${DB.database}\``); await c.end();

  // ---- fake Claude: scripted by the last user text; checks the request looks like the real API ----
  const claudeCalls = [];
  const claude = await serve((req, rs, b) => {
    claudeCalls.push({ headers: req.headers, body: b });
    if (req.headers['x-api-key'] !== 'sk-test') return sendJson(rs, 401, { error: { message: 'invalid x-api-key' } });
    assert(req.url === '/v1/messages' && b.model && b.system && Array.isArray(b.messages));
    const last = b.messages[b.messages.length - 1];
    const firstUser = [...b.messages].reverse().find(m => typeof m.content === 'string').content;
    const results = Array.isArray(last.content) ? last.content.filter(x => x.type === 'tool_result') : [];
    const use = (name, input) => sendJson(rs, 200, { content: [{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'tu_' + Math.random().toString(36).slice(2), name, input }], stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 20 } });
    const say = text => sendJson(rs, 200, { content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 120, output_tokens: 40 } });
    if (/broken/.test(firstUser)) return sendJson(rs, 500, { error: { message: 'overloaded' } });
    if (/receive stock/.test(firstUser)) return results.length ? say('Open Purchasing, open the order and press "Receive goods". ' + (results[0].content.includes('Receive goods') ? '[help found]' : '')) : use('search_help', { query: 'receive stock' });
    if (/low stock/.test(firstUser)) return results.length ? say('I prepared draft orders – press Confirm.') : use('propose_action', { action: 'draft_reorder', params: { cover_days: 14 } });
    if (/top sellers/.test(firstUser)) return results.length ? say(results[0].content.startsWith('[') ? 'Your top seller is ' + JSON.parse(results[0].content)[0].name : results[0].content) : use('run_report', { report: 'top_products', limit: 3 });
    if (/hack/.test(firstUser)) return results.length ? say(results[0].content) : use('propose_action', { action: 'set_business_types', params: { types: ['bar'] } });
    if (/open purchasing/.test(firstUser)) return results.length ? say('Here you go.') : use('open_screen', { route: '#/purchases', label: 'Purchasing' });
    return say('Hello from Claude');
  });

  // ---- fake WhatsApp Cloud API ----
  const waSent = [];
  const wa = await serve((req, rs, b) => { waSent.push({ url: req.url, auth: req.headers.authorization, body: b }); sendJson(rs, 200, { messages: [{ id: 'wamid.' + waSent.length }] }); });
  process.env.MALUTI_WA_GRAPH_URL = `http://127.0.0.1:${wa.address().port}`;

  const { start } = require('../app');
  const cfg = {}; const store = { load: () => cfg, save: x => Object.assign(cfg, x) };
  const srv = await start({ port: 0, host: '127.0.0.1', configStore: store, pluginDirs: [path.join(__dirname, '..', '..', 'plugins')] });
  base = `http://127.0.0.1:${srv.port}`;
  await api('POST', '/db-config', DB);
  token = (await api('POST', '/setup', { company: { name: 'Thuso Test Store', vat_rate: 15 }, admin: { name: 'Admin Mokoena', username: 'admin', password: 'admin123', pin: '1234' }, demo: true })).token;
  ok('server with demo data');

  // ---- some trading so there is something to notice ----
  const cat = await api('GET', '/pos/catalog'); const P = n => cat.products.find(p => p.name.startsWith(n)); const M = n => cat.methods.find(m => m.name === n);
  const term = (await api('GET', '/pos/terminals')).find(t => t.mode === 'retail');
  const sess = await api('POST', '/pos/sessions/open', { terminal_id: term.id, opening_cash: 100 });
  const bread = P('White Bread');
  for (let i = 0; i < 6; i++) await api('POST', '/pos/checkout', { session_id: sess.id, lines: [{ product_id: bread.id, qty: 3 }, { product_id: P('Maize Meal').id, qty: 1 }], payments: [{ method_id: M('Cash').id, amount: 500 }] });
  const sup = await api('POST', '/partners', { name: 'Lesotho Flour Mills', is_supplier: 1, is_customer: 0, phone: '22312345' });
  const po = await api('POST', '/purchases', { supplier_id: sup.id, lines: [{ product_id: bread.id, qty: 2, unit_cost: 9, tax_rate: 0 }] });
  await api('POST', `/purchases/${po.id}/confirm`); await api('POST', `/purchases/${po.id}/receive`, {});
  await api('PUT', `/products/${bread.id}`, { ...bread, reorder_level: 50 });
  const below = await api('POST', '/products', { name: 'Loss Leader Soap', price: 5, cost: 10, type: 'stock', opening_qty: 3 });
  const cust = await api('POST', '/partners', { name: 'Ntate Thabo', is_customer: 1, phone: '58001234', email: 'thabo@example.ls' });
  const inv = await api('POST', '/invoices', { kind: 'customer_invoice', partner_id: cust.id, invoice_date: '2026-10-01', due_date: '2026-10-15', lines: [{ description: 'Catering', qty: 1, unit_price: 2300, tax_rate: 15 }] });
  await api('POST', `/invoices/${inv.id}/post`);
  ok('sales, a supplier delivery, a product below cost and an overdue invoice');

  // ---- status, offline mode (no model yet) ----
  let st = await api('GET', '/assistant/status'); assert.strictEqual(st.mode, 'offline'); assert.strictEqual(st.name, 'Thuso');
  const ins = await api('GET', '/assistant/insights?fresh=1');
  const K = k => ins.find(i => i.key === k);
  assert(K('sales_week') && K('below_cost') && K('low_stock') && K('overdue_debtors') && K('gross_margin'), ins.map(i => i.key).join());
  assert(K('below_cost').items.some(x => x.label === 'Loss Leader Soap')); assert(K('low_stock').items.some(x => x.label.startsWith('White Bread')));
  assert(K('overdue_debtors').title.includes('2,645.00'), K('overdue_debtors').title); assert.strictEqual(ins[0].severity, 'bad');
  ok(`insights: ${ins.map(i => i.key).join(', ')}`);

  let r = await api('POST', '/assistant/chat', { message: 'How do I receive stock from a supplier?', route: '#/', screens: [{ href: '#/purchases', label: 'Purchasing' }] });
  assert.strictEqual(r.mode, 'offline'); assert(/Receive goods/.test(r.reply), r.reply); assert(r.cards.some(c => c.type === 'nav' && c.route === '#/purchases'));
  const conv = r.conversation_id;
  r = await api('POST', '/assistant/chat', { message: 'how is business this week?', conversation_id: conv }); assert(r.cards.some(c => c.type === 'insights')); assert.strictEqual(r.conversation_id, conv);
  r = await api('POST', '/assistant/chat', { message: 'We run a tavern and a small butchery, help me set up' });
  const setAct = r.cards.find(c => c.type === 'action'); assert(setAct && setAct.action === 'set_business_types', JSON.stringify(r.cards));
  assert(setAct.lines.join(' ').includes('Bar stock') && setAct.lines.join(' ').includes('Butchery'), setAct.lines.join('|'));
  ok('offline answers: how-to with an Open button, insights, setup suggestion (bar + butchery)');

  // ---- confirm: set business types ----
  let done = await api('POST', `/assistant/actions/${setAct.id}/confirm`); assert.strictEqual(done.status, 'done', JSON.stringify(done));
  const biz = await api('GET', '/business'); assert(biz.types.includes('bar') && biz.types.includes('butchery') && biz.modules.includes('bar'));
  await api('POST', `/assistant/actions/${setAct.id}/confirm`, null, true);
  ok('confirmed action switches on modules; cannot be confirmed twice');

  // ---- re-order drafts ----
  r = await api('POST', '/assistant/chat', { message: 'draft orders for low stock' });
  const ro = r.cards.find(c => c.type === 'action'); assert(ro && ro.ok && ro.summary.includes('draft purchase order'), JSON.stringify(ro));
  assert(ro.lines.some(l => l.includes('White Bread')) && ro.lines[0].startsWith('Lesotho Flour Mills'));
  done = await api('POST', `/assistant/actions/${ro.id}/confirm`); assert.strictEqual(done.status, 'done', JSON.stringify(done));
  const pos = await api('GET', '/purchases'); const draft = pos.find(p => p.id === Number(done.links[0].route.split('/').pop()));
  assert.strictEqual(draft.status, 'draft'); assert(/Thuso/.test(draft.notes));
  const pod = await api('GET', '/purchases/' + draft.id); assert(pod.lines[0].qty >= 50 - 0.001);
  // the order now on order is not ordered again
  const again = await api('POST', '/assistant/actions', { action: 'draft_reorder', params: {} }); assert(!again.lines.some(l => l.includes('White Bread')));
  ok(`re-order: draft PO ${draft.number} for ${pod.lines[0].qty} White Bread at the last cost; not ordered twice`);

  // ---- products / contacts / company through the API as the person ----
  const cp = await api('POST', '/assistant/actions', { action: 'create_products', params: { products: [{ name: 'Castle Lager 340ml', price: 18, cost: 12, category: 'Beer', opening_qty: 24 }, { name: 'White Bread 700g', price: 1 }] } });
  assert(cp.warnings.some(w => w.includes('already exists')));
  done = await api('POST', `/assistant/actions/${cp.id}/confirm`); assert(done.message.startsWith('Added 1 product'), done.message);
  const castle = (await api('GET', '/products?q=Castle'))[0]; assert.strictEqual(Number(castle.stock_qty), 24); assert(castle.category_id);
  const cc = await api('POST', '/assistant/actions', { action: 'create_contacts', params: { contacts: [{ name: 'Mme Palesa', phone: '62001122' }, { name: 'Maluti Beverages', is_supplier: true }] } });
  done = await api('POST', `/assistant/actions/${cc.id}/confirm`); assert(done.message.startsWith('Added 2'));
  const co = await api('POST', '/assistant/actions', { action: 'update_company', params: { phone: '+266 2231 0000', tax_number: '200123456' } });
  done = await api('POST', `/assistant/actions/${co.id}/confirm`); assert.strictEqual((await api('GET', '/company')).tax_number, '200123456');
  const log = await api('GET', '/logs?limit=50').catch(() => null);
  ok('products (with new category and opening stock), contacts and company details – via the API as the person');

  // ---- permissions: a cashier cannot ----
  await api('POST', '/users', { name: 'Cashier Lineo', username: 'lineo', password: 'lineo123', role: 'cashier', pin: '4321' });
  const ct = (await api('POST', '/login', { username: 'lineo', password: 'lineo123' }, false, null)).token;
  await api('POST', '/assistant/actions', { action: 'draft_reorder', params: {} }, true, ct);
  const ci = await api('GET', '/assistant/insights', null, false, ct); assert(!ci.some(i => ['overdue_debtors', 'below_cost', 'gross_margin'].includes(i.key)), ci.map(i => i.key).join());
  assert.strictEqual((await api('GET', '/assistant/actions/catalog', null, false, ct)).length, 0);
  await api('GET', '/assistant/settings', null, true, ct);
  ok('cashier: no actions, no money / margin insights, no settings');

  // ---- connect Claude ----
  await api('PUT', '/assistant/settings', { provider: 'anthropic', api_key: 'sk-wrong', model: 'claude-sonnet-5-5', base_url: `http://127.0.0.1:${claude.address().port}` });
  await api('POST', '/assistant/settings/test', {}, true);
  await api('PUT', '/assistant/settings', { api_key: 'sk-test' });
  const s = await api('GET', '/assistant/settings'); assert.strictEqual(s.api_key, ''); assert.strictEqual(s.api_key_set, true);
  assert((await api('POST', '/assistant/settings/test')).reply.includes('Hello'));
  st = await api('GET', '/assistant/status'); assert.strictEqual(st.mode, 'ai');
  r = await api('POST', '/assistant/chat', { message: 'how do I receive stock?' }); assert.strictEqual(r.mode, 'ai'); assert(r.reply.includes('[help found]'), r.reply);
  const lastCall = claudeCalls[claudeCalls.length - 1].body; assert(lastCall.tools.some(t => t.name === 'propose_action')); assert(lastCall.system.includes('Thuso Test Store') && lastCall.system.includes('admin'));
  assert.strictEqual(claudeCalls[claudeCalls.length - 1].headers['anthropic-version'], '2023-06-01');
  r = await api('POST', '/assistant/chat', { message: 'make purchase orders for low stock please' }); assert(r.cards.some(c => c.type === 'action' && c.action === 'draft_reorder'));
  r = await api('POST', '/assistant/chat', { message: 'what are my top sellers?' }); assert(r.reply.startsWith('Your top seller is Maize Meal'), r.reply);
  r = await api('POST', '/assistant/chat', { message: 'open purchasing' }); assert(r.cards.some(c => c.type === 'nav' && c.route === '#/purchases'));
  r = await api('POST', '/assistant/chat', { message: 'hack: switch on bar' }, false, ct); assert(!r.cards.some(c => c.type === 'action' && c.status === 'proposed')); assert(/permission/.test(r.reply), r.reply);
  r = await api('POST', '/assistant/chat', { message: 'this is broken' }); assert.strictEqual(r.mode, 'offline'); assert(/built-in help/.test(r.note));
  await api('PUT', '/assistant/settings', { share_figures: false });
  r = await api('POST', '/assistant/chat', { message: 'what are my top sellers?' });
  assert(!claudeCalls[claudeCalls.length - 1].body.tools.some(t => t.name === 'run_report')); assert(/not shared/.test(r.reply), r.reply);
  assert(claudeCalls[claudeCalls.length - 1].body.system.includes('NOT allowed'));
  await api('PUT', '/assistant/settings', { share_figures: true });
  const usage = await api('GET', '/assistant/usage'); assert(usage[0].tokens_in > 0);
  ok('Claude: key check, tools (search_help, propose_action, run_report, open_screen), role limits, fallback when the service fails, figures can be kept private, usage');

  // ---- scheduled jobs ----
  r = await api('POST', '/assistant/chat', { message: 'email me the brief every day at 06:45' });
  await api('PUT', '/assistant/settings', { provider: 'none' });
  r = await api('POST', '/assistant/chat', { message: 'email the brief to boss@example.ls every day at 06:45' });
  const sch = r.cards.find(c => c.type === 'action' && c.action === 'schedule'); assert(sch && sch.summary.includes('every day at 06:45'), JSON.stringify(r.cards));
  await api('POST', `/assistant/actions/${sch.id}/confirm`);
  const reo = await api('POST', '/assistant/automations', { job: 'draft_reorder', every: 'week', weekday: 1, at: '05:00', job_params: { cover_days: 7 } });
  let autos = await api('GET', '/assistant/automations'); assert.strictEqual(autos.length, 2); assert(autos[1].when.includes('Monday'));
  // run the reminder-free reorder job now (as the admin) – nothing new to order since the bread is already on order
  const run1 = await api('POST', `/assistant/automations/${autos[1].id}/run`); assert.strictEqual(run1.last_status, 'ok', JSON.stringify(run1));
  const run0 = await api('POST', `/assistant/automations/${autos[0].id}/run`); assert(['ok', 'failed'].includes(run0.last_status)); // no SMTP in the test: fails cleanly
  autos = await api('GET', '/assistant/automations'); assert(autos.every(a => a.next_run_at > new Date().toISOString().slice(0, 10)));
  await api('PUT', `/assistant/automations/${autos[0].id}`, { enabled: false });
  ok(`scheduled jobs: brief daily 06:45 from the chat, re-order weekly; run now (${run1.last_result}; brief: ${run0.last_status}), pause`);

  // ---- WhatsApp ----
  await api('PUT', '/assistant/whatsapp/settings', { enabled: true }, true); // needs the details first
  const was = await api('PUT', '/assistant/whatsapp/settings', { enabled: true, phone_number_id: '1098765', display_number: '+266 2800 0000', access_token: 'EAAG-test', app_secret: 'shh-secret', roles: ['admin', 'manager'] });
  assert(was.verify_token && !was.access_token && was.access_token_set);
  // Meta's verification handshake
  assert.strictEqual(await (await fetch(`${base}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${was.verify_token}&hub.challenge=abc123`)).text(), 'abc123');
  assert.strictEqual((await fetch(`${base}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=x`)).status, 403);
  const hook = async (from, text, id = 'wamid.in.' + crypto.randomBytes(4).toString('hex'), secret = 'shh-secret') => {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { messages: [{ from, id, type: 'text', text: { body: text } }] } }] }] });
    const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
    const n0 = waSent.length;
    const res = await fetch(`${base}/api/whatsapp/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body });
    for (let i = 0; i < 40 && waSent.length === n0; i++) await new Promise(x => setTimeout(x, 50));
    await new Promise(x => setTimeout(x, 80));
    return { status: res.status, out: waSent.slice(n0).map(x => x.body.text ? x.body.text.body : JSON.stringify(x.body)).join('\n---\n') };
  };
  let h = await hook('26658009999', 'hello', undefined, 'wrong-secret'); assert.strictEqual(h.status, 401); assert.strictEqual(h.out, '');
  h = await hook('26658009999', 'sales today?'); assert(/not linked/.test(h.out));
  h = await hook('26658009999', 'sales today?'); assert.strictEqual(h.out, ''); // told once a day only
  // link: the cashier's role is not allowed
  await api('POST', '/assistant/whatsapp/link', { phone: '58007777' }, true, ct);
  const lk = await api('POST', '/assistant/whatsapp/link', { phone: '5800 1111' });
  assert.strictEqual(lk.phone, '26658001111'); assert(lk.wa_link.includes('wa.me/26628000000'));
  h = await hook('26658002222', 'LINK ' + lk.code); assert(/different phone/.test(h.out));
  h = await hook('26658001111', 'LINK 000000'); assert(/not valid/.test(h.out));
  h = await hook('26658001111', 'link ' + lk.code); assert(/Linked to S-ERP as Admin Mokoena/.test(h.out), h.out);
  assert.strictEqual(waSent[waSent.length - 1].auth, 'Bearer EAAG-test'); assert(waSent[waSent.length - 1].url.includes('/v21.0/1098765/messages'));
  const me = await api('GET', '/assistant/whatsapp/me'); assert.strictEqual(me.active.phone, '26658001111');
  h = await hook('26658001111', 'brief'); assert(/Business brief – Thuso Test Store/.test(h.out) && /sells? for less than (they cost|it costs)/.test(h.out), h.out);
  h = await hook('26658001111', 'remind customers who are overdue'); assert(/Ntate Thabo/.test(h.out) && /Reply \*YES (\d+)\*/.test(h.out), h.out);
  const actId = h.out.match(/YES (\d+)/)[1];
  // duplicate delivery from Meta is ignored
  const dupId = 'wamid.dup.1'; await hook('26658001111', 'help', dupId); h = await hook('26658001111', 'help', dupId); assert.strictEqual(h.out, '');
  const smsBefore = (await api('GET', '/reminders/log')).length;
  h = await hook('26658001111', 'YES ' + actId); assert(/Sent 0 reminders|Sent 1 reminder|failed/.test(h.out), h.out); // no SMS gateway in the test: recorded as failed
  assert((await api('GET', '/reminders/log')).length > smsBefore);
  h = await hook('26658001111', 'yes ' + actId); assert(/already done/.test(h.out), h.out);
  const tokens = await api('GET', '/sessions').catch(() => null);
  // the temporary WhatsApp session is gone again
  const mysql2 = await mysql.createConnection({ ...DB }); const [[tk]] = await mysql2.query(`SELECT COUNT(*) n FROM auth_tokens WHERE method = 'whatsapp'`); await mysql2.end(); assert.strictEqual(Number(tk.n), 0);
  h = await hook('26658001111', 'how do I receive stock?'); assert(/Receive goods/.test(h.out) && /In S-ERP: Purchasing/.test(h.out), h.out);
  // results of scheduled jobs come to WhatsApp
  await api('PUT', `/assistant/automations/${autos[1].id}`, { notify_whatsapp: true }); const n0 = waSent.length;
  await api('POST', `/assistant/automations/${autos[1].id}/run`); assert(waSent.slice(n0).some(x => /Draft purchase orders/.test(x.body.text.body)));
  const tb = await api('POST', '/assistant/actions', { action: 'send_brief', params: { whatsapp: true } }); done = await api('POST', `/assistant/actions/${tb.id}/confirm`); assert(/WhatsApp/.test(done.message), JSON.stringify(done));
  // stop
  h = await hook('26658001111', 'stop'); assert(/unlinked/.test(h.out)); assert(!(await api('GET', '/assistant/whatsapp/me')).active);
  const wlog = await api('GET', '/assistant/whatsapp/log'); assert(wlog.some(x => x.direction === 'in') && wlog.some(x => x.direction === 'out'));
  ok('WhatsApp: signed webhook only, verification, link by code from the same phone, roles, brief, chat, YES to confirm (temporary remote session), duplicates ignored, job results pushed, stop');

  // ---- offline sales synced later ----
  const ref = 'test-' + crypto.randomBytes(6).toString('hex');
  const y = new Date(Date.now() - 26 * 3600000); // yesterday
  const body = { session_id: sess.id, terminal_id: term.id, mode: 'retail', lines: [{ product_id: bread.id, qty: 2 }], payments: [{ method_id: M('Cash').id, amount: 50 }], client_ref: ref, offline_at: y.toISOString() };
  const s1 = await api('POST', '/pos/checkout', body); const s2 = await api('POST', '/pos/checkout', body);
  assert.strictEqual(s2.duplicate, true); assert.strictEqual(s2.order_id, s1.order_id || s1.order.id);
  const db2 = await mysql.createConnection({ ...DB });
  const [[ord]] = await db2.query('SELECT paid_at, client_ref FROM orders WHERE client_ref = ?', [ref]);
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.strictEqual(ymd(new Date(ord.paid_at)), ymd(y)); 
  const [[je]] = await db2.query(`SELECT entry_date FROM journal_entries WHERE source_type = 'pos_order' AND source_id = ?`, [s1.order.id]); assert.strictEqual(ymd(new Date(je.entry_date)), ymd(y));
  const [[cnt]] = await db2.query('SELECT COUNT(*) n FROM orders WHERE client_ref = ?', [ref]); assert.strictEqual(Number(cnt.n), 1);
  // session closed meanwhile: booked in the till's open session; none open: refused (stays on the device)
  await api('POST', `/pos/sessions/${sess.id}/close`, { counted_cash: 0 });
  await api('POST', '/pos/checkout', { ...body, client_ref: ref + 'b' }, true);
  const sess2 = await api('POST', '/pos/sessions/open', { terminal_id: term.id, opening_cash: 0 });
  const s3 = await api('POST', '/pos/checkout', { ...body, client_ref: ref + 'b' }); const [[o3]] = await db2.query('SELECT session_id FROM orders WHERE id = ?', [s3.order.id]); assert.strictEqual(o3.session_id, sess2.id);
  // two tills sending the same sale at the same moment: still only once
  const rr = ref + 'c'; const both = await Promise.all([api('POST', '/pos/checkout', { ...body, session_id: sess2.id, client_ref: rr }), api('POST', '/pos/checkout', { ...body, session_id: sess2.id, client_ref: rr })]);
  const [[c2]] = await db2.query('SELECT COUNT(*) n FROM orders WHERE client_ref = ?', [rr]); assert.strictEqual(Number(c2.n), 1); assert(both.some(x => x.duplicate));
  await db2.end();
  // the service worker lists every screen's code for offline use
  const sw = await (await fetch(base + '/sw.js')).text(); assert(sw.includes('"js/offline.js"') && sw.includes('"js/pos.js"') && !sw.includes('__FILES__'));
  ok('offline sales: booked once (also when sent twice at the same moment), at the time they were made (books too), into the open session if theirs was closed; app files cached for offline');

  // ---- Cloudflare Tunnel (a stand-in cloudflared) ----
  const fs = require('fs'), os = require('os');
  const fake = '#!/usr/bin/env node\n' + (process.argv0.includes('/') ? '' : '') + `if (process.argv[2] === '--version') { console.log('cloudflared version 2026.11.0 (built test)'); process.exit(0); }
if (!process.env.TUNNEL_TOKEN) { console.error('ERR no token'); process.exit(1); }
if (process.argv.includes(process.env.TUNNEL_TOKEN)) { console.error('token on command line!'); process.exit(3); }
console.error('2026-12-15T20:00:00Z INF Starting tunnel tunnelID=abc');
setTimeout(() => console.error('2026-12-15T20:00:01Z INF Registered tunnel connection connIndex=0 connection=x location=jnb01 protocol=quic'), 200);
setInterval(() => {}, 1000);\n//` + 'x'.repeat(1100000) + '\n';
  const files = await serve((req, rs) => { rs.writeHead(200); rs.end(fake); });
  process.env.MALUTI_CLOUDFLARED_URL = `http://127.0.0.1:${files.address().port}/`;
  let tu = await api('GET', '/tunnel'); assert.strictEqual(tu.enabled, false);
  await api('PUT', '/tunnel', { token: 'not-a-token', enabled: true }, true);
  const tok = Buffer.from(JSON.stringify({ a: 'acc123', t: 'tun-456', s: 'c2VjcmV0' })).toString('base64');
  { tu = await api('POST', '/tunnel/install'); assert(tu.installed && tu.version === '2026.11.0', JSON.stringify(tu)); }
  tu = await api('PUT', '/tunnel', { token: 'cloudflared.exe service install ' + tok, hostname: 'https://ERP.Example.co.ls/', enabled: true });
  assert.strictEqual(tu.hostname, 'erp.example.co.ls'); assert.strictEqual(tu.tunnel.tunnel_id, 'tun-456');
  for (let i = 0; i < 30 && !tu.connected; i++) { await new Promise(x => setTimeout(x, 100)); tu = await api('GET', '/tunnel'); }
  assert(tu.connected && tu.running, JSON.stringify(tu)); assert(!JSON.stringify(tu).includes(tok)); assert.strictEqual(tu.whatsapp_webhook, 'https://erp.example.co.ls/api/whatsapp/webhook');
  const qrs = await api('GET', '/settings-qr'); assert.strictEqual(qrs.settings.base_url, 'https://erp.example.co.ls');
  tu = await api('PUT', '/tunnel', { enabled: false }); assert(!tu.running);
  ok(`Cloudflare Tunnel: token checked (whole install command accepted), cloudflared ${tu.version} installed and run with the token kept off the command line, connected, public address used for links, stop`);

  console.log('\nASSISTANT TESTS PASSED');
  process.exit(0);
})().catch(e => { console.error('\nFAILED:', e); process.exit(1); });
