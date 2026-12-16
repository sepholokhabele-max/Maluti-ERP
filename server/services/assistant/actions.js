// Things the assistant can DO. Nothing runs straight from the chat: the assistant proposes an action, S-ERP shows a
// preview card, and it runs only when the person presses Confirm. Changes made for a person go through S-ERP's own API
// with that person's session, so their permissions, approval limits (DoA) and the activity log all apply as usual.
const http = require('http');
const https = require('https');
const db = require('../../db');
const auth = require('../../auth');
const { round2, bad, today } = require('../../util');
const M = require('../modules');
const insights = require('./insights');

let APP = null;
const setApp = app => { APP = app; };

/** call S-ERP's own API as the person (loopback; the office rules apply) */
function callApi(token, method, url, body) {
  if (!APP || !APP.locals.port) return Promise.reject(new Error('Server not ready'));
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const lib = APP.locals.https ? https : http;
  return new Promise((resolve, reject) => {
    const r = lib.request({ host: '127.0.0.1', port: APP.locals.port, path: '/api' + url, method, rejectUnauthorized: false,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'X-Maluti-Assistant': '1', ...(data ? { 'Content-Length': data.length } : {}) } }, res => {
      let s = ''; res.setEncoding('utf8'); res.on('data', c => { s += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (_) { j = s; }
        if (res.statusCode >= 400) return reject(Object.assign(new Error((j && j.error) || `S-ERP answered ${res.statusCode}`), { status: res.statusCode }));
        resolve(j); });
    });
    r.on('error', reject); r.setTimeout(60000, () => r.destroy(new Error('S-ERP did not answer in time')));
    if (data) r.write(data); r.end();
  });
}

const sym = async () => (((await db.getSetting('company', {})) || {}).currency_symbol) || 'M';
const money = (s, n) => `${s} ${Number(n || 0).toFixed(2)}`;
const list = v => Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]);
const str = (v, n = 160) => v == null ? '' : String(v).trim().slice(0, n);
const num = (v, d = 0) => (v === '' || v == null || isNaN(Number(v))) ? d : Number(v);

/* ---------------- re-order: draft purchase orders for what is running low ---------------- */
async function reorderPlan({ cover_days = 14, product_ids } = {}) {
  cover_days = Math.min(90, Math.max(3, num(cover_days, 14)));
  const ids = list(product_ids).map(Number).filter(Boolean);
  const rows = await db.query(`SELECT p.id, p.name, p.stock_qty, p.reorder_level, p.cost, COALESCE((SELECT t.rate FROM taxes t WHERE t.id = p.tax_id), 0) tax_rate, COALESCE(s.sold,0) sold28,
      (SELECT po.supplier_id FROM purchase_lines l JOIN purchase_orders po ON po.id = l.po_id WHERE l.product_id = p.id AND po.status <> 'cancelled' ORDER BY po.id DESC LIMIT 1) sup_po,
      (SELECT b.supplier_id FROM stock_batches b WHERE b.product_id = p.id AND b.supplier_id IS NOT NULL ORDER BY b.id DESC LIMIT 1) sup_batch,
      (SELECT l.unit_cost FROM purchase_lines l JOIN purchase_orders po ON po.id = l.po_id WHERE l.product_id = p.id AND po.status <> 'cancelled' ORDER BY po.id DESC LIMIT 1) last_cost,
      (SELECT COALESCE(SUM(l.qty),0) FROM purchase_lines l JOIN purchase_orders po ON po.id = l.po_id WHERE l.product_id = p.id AND po.status IN ('draft','to_approve','confirmed','partial')) on_order
    FROM products p LEFT JOIN (SELECT product_id, -SUM(qty) sold FROM stock_moves WHERE move_type IN ('sale','invoice','refund') AND created_at >= DATE_SUB(CURDATE(), INTERVAL 27 DAY) GROUP BY product_id) s ON s.product_id = p.id
    WHERE p.active = 1 AND p.type = 'stock' ${ids.length ? 'AND p.id IN (?)' : `AND ((p.reorder_level > 0 AND p.stock_qty <= p.reorder_level) OR (COALESCE(s.sold,0) > 0 AND p.stock_qty < COALESCE(s.sold,0) / 28 * 7))`}`, ids.length ? [ids] : []);
  const plan = [], skipped = [];
  for (const p of rows) {
    const perDay = Math.max(0, Number(p.sold28)) / 28;
    const target = Math.max(perDay * cover_days, Number(p.reorder_level) * 2);
    let qty = Math.ceil(target - Math.max(0, Number(p.stock_qty)) - Number(p.on_order || 0));
    if (qty <= 0) { skipped.push({ name: p.name, why: Number(p.on_order) > 0 ? 'already on order' : 'enough stock' }); continue; }
    const supplier_id = p.sup_po || p.sup_batch;
    if (!supplier_id) { skipped.push({ name: p.name, why: 'no supplier known yet – order it once by hand' }); continue; }
    plan.push({ product_id: p.id, name: p.name, qty, unit_cost: round2(Number(p.last_cost || p.cost || 0)), supplier_id, stock: Number(p.stock_qty), per_day: round2(perDay), tax_rate: Number(p.tax_rate) });
  }
  const sups = plan.length ? await db.query('SELECT id, name FROM partners WHERE id IN (?)', [[...new Set(plan.map(x => x.supplier_id))]]) : [];
  const groups = sups.map(s => ({ supplier_id: s.id, supplier: s.name, lines: plan.filter(x => x.supplier_id === s.id) }));
  return { cover_days, groups, skipped };
}

/* ---------------- the catalogue of actions ---------------- */
const ACTIONS = {
  draft_reorder: {
    title: 'Draft purchase orders for low stock', perm: 'purchasing', mods: ['purchasing'], schedulable: true,
    params: { cover_days: 'number – days of sales to order for (default 14)', product_ids: 'optional list of product ids; default: everything running low' },
    describe: 'Works out what is running low from the last 4 weeks of sales and the reorder levels, and makes DRAFT purchase orders per supplier (the last supplier each product came from). Nothing is sent or confirmed – you check and confirm them in Purchasing, where the approval limits apply.',
    async preview(p) {
      const S = await sym(), r = await reorderPlan(p);
      return { ok: r.groups.length > 0, summary: r.groups.length ? `${r.groups.length} draft purchase order${r.groups.length > 1 ? 's' : ''} for ${r.groups.reduce((s, g) => s + g.lines.length, 0)} products (${r.cover_days} days of sales)` : 'Nothing needs re-ordering right now',
        lines: r.groups.flatMap(g => [`${g.supplier}:`, ...g.lines.map(l => `   ${l.name}: order ${l.qty} (have ${l.stock}, sell ≈${l.per_day}/day) × ${money(S, l.unit_cost)}`)]),
        warnings: r.skipped.slice(0, 8).map(s => `${s.name}: ${s.why}`) };
    },
    async run(p, ctx) {
      const r = await reorderPlan(p), made = [];
      for (const g of r.groups) {
        const po = await callApi(ctx.token, 'POST', '/purchases', { supplier_id: g.supplier_id, notes: `Drafted by Thuso (assistant) – ${r.cover_days} days of sales`,
          lines: g.lines.map(l => ({ product_id: l.product_id, qty: l.qty, unit_cost: l.unit_cost, tax_rate: l.tax_rate })) });
        made.push({ id: po.id, supplier: g.supplier });
      }
      return { message: made.length ? `Made ${made.length} draft purchase order${made.length > 1 ? 's' : ''}. Check the quantities and confirm them in Purchasing.` : 'Nothing needed re-ordering.',
        links: made.map(m => ({ label: `Draft PO – ${m.supplier}`, route: `#/purchase/${m.id}` })) };
    },
    // scheduled: runs as the person who set it up, directly (no session) – still only drafts
    async runScheduled(p, user) {
      const r = await reorderPlan(p); const { calcLines } = require('../../routes/business'); let n = 0;
      for (const g of r.groups) {
        await db.tx(async c => {
          const ins = await c.query(`INSERT INTO purchase_orders (supplier_id, order_date, notes, user_id, location_id) VALUES (?, ?, ?, ?, ?)`, [g.supplier_id, today(), `Drafted by Thuso (scheduled) – ${r.cover_days} days of sales`, user.id, user.location_id || null]);
          await c.query('UPDATE purchase_orders SET number = ? WHERE id = ?', [`PO/${new Date().getFullYear()}/${String(ins.insertId).padStart(5, '0')}`, ins.insertId]);
          const ls = calcLines(g.lines.map(l => ({ product_id: l.product_id, qty: l.qty, unit_cost: l.unit_cost, tax_rate: l.tax_rate, description: l.name })), 'unit_cost');
          for (const l of ls) await c.query(`INSERT INTO purchase_lines (po_id, product_id, description, qty, unit_cost, tax_rate, net_amount, tax_amount, line_total) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [ins.insertId, l.product_id, l.description || 'Item', l.qty, l.unit_cost, l.tax_rate || 0, l.net_amount, l.tax_amount, l.line_total]);
          const t = ls.reduce((a, l) => ({ s: a.s + l.net_amount, x: a.x + l.tax_amount, t: a.t + l.line_total }), { s: 0, x: 0, t: 0 });
          await c.query('UPDATE purchase_orders SET subtotal = ?, tax_total = ?, total = ? WHERE id = ?', [round2(t.s), round2(t.x), round2(t.t), ins.insertId]);
        });
        n++;
      }
      return `${n} draft purchase order${n === 1 ? '' : 's'}`;
    }
  },

  send_reminders: {
    title: 'Send payment reminders', perm: 'reminders', mods: ['reminders'], schedulable: true,
    params: { min_days: 'number – only invoices at least this many days overdue (default 1)', channel: '"sms", "email" or "both" (default sms)', partner_ids: 'optional list of customer ids; default: everyone overdue', max: 'optional – at most this many customers' },
    describe: 'Sends the standard payment-reminder SMS / email (Payment reminders → templates) to customers with overdue invoices, logs it and adds it to their CRM history.',
    async who(p) {
      const R = require('../../routes/reminders');
      let l = await R.overdue('all', Math.max(1, num(p.min_days, 1)));
      const ids = new Set(list(p.partner_ids).map(Number).filter(Boolean)); if (ids.size) l = l.filter(x => ids.has(x.partner_id));
      if (num(p.max)) l = l.slice(0, num(p.max));
      return l;
    },
    async preview(p) {
      const S = await sym(), l = await this.who(p), ch = ['sms', 'email', 'both'].includes(p.channel) ? p.channel : 'sms';
      const noContact = l.filter(x => ch === 'sms' ? !x.phone : ch === 'email' ? !x.email : (!x.phone && !x.email));
      return { ok: l.length > 0, summary: l.length ? `Remind ${l.length} customer${l.length > 1 ? 's' : ''} by ${ch === 'both' ? 'SMS and email' : ch.toUpperCase()} – ${money(S, l.reduce((s, x) => s + x.amount, 0))} overdue` : 'Nobody is overdue',
        lines: l.slice(0, 25).map(x => `${x.name}: ${money(S, x.amount)}, ${x.days} days${x.details || ''}`), warnings: noContact.length ? [`${noContact.length} have no ${ch === 'email' ? 'email address' : 'phone number'} and will be skipped`] : [] };
    },
    async run(p, ctx) {
      const l = await this.who(p); if (!l.length) return { message: 'Nobody is overdue.' };
      const r = await callApi(ctx.token, 'POST', '/reminders/send', { partner_ids: l.map(x => x.partner_id), channel: p.channel || 'sms', source: 'all' });
      return { message: `Sent ${r.sent} reminder${r.sent === 1 ? '' : 's'}${r.failed.length ? `; ${r.failed.length} failed (${r.failed.slice(0, 3).map(f => `${f.name}: ${f.error}`).join('; ')})` : ''}.`, links: [{ label: 'Reminder log', route: '#/reminders' }] };
    },
    async runScheduled(p, user) {
      const l = await this.who(p); if (!l.length) return 'nobody overdue';
      const out = await require('../../routes/reminders').sendTo(l, { channel: p.channel || 'sms', source: 'all', user, auto: true });
      return `${out.filter(x => x.status === 'sent').length} sent, ${out.filter(x => x.status === 'failed').length} failed`;
    }
  },

  send_brief: {
    title: 'Send the business brief', perm: 'dashboard|reports', schedulable: true,
    params: { to: 'email address(es), comma separated; default: your own email', sms_to: 'optional phone number for a short SMS version', whatsapp: 'true to send it to your linked WhatsApp number instead of (or as well as) email' },
    describe: 'Sends a short business brief – sales against last week, margin, stock running low, money owed, cash-up differences, setup still open – by email, SMS or WhatsApp.',
    async build(user) { const c = (await db.getSetting('company', {})) || {}; return insights.brief(await insights.compute(user, { fresh: true }), c.name); },
    async preview(p, ctx) {
      const to = str(p.to, 400) || (p.whatsapp ? '' : (ctx.user && ctx.user.email) || '');
      const text = await this.build(ctx.user);
      const where = [to && 'email to ' + to, p.sms_to && 'SMS to ' + p.sms_to, p.whatsapp && 'your WhatsApp'].filter(Boolean);
      return { ok: where.length > 0, summary: where.length ? `Send the brief by ${where.join(' and ')}` : 'Say where to send the brief (no email address on your account)', lines: text.split('\n'), warnings: where.length ? [] : ['Say where to send it'] };
    },
    async run(p, ctx) { return { message: await this.deliver(p, ctx.user) }; },
    async deliver(p, user) {
      const to = str(p.to, 400) || (p.whatsapp ? '' : (user && user.email) || ''); const text = await this.build(user); const done = [];
      if (p.whatsapp) { const w = await require('./whatsapp').notify(user.id, text); if (!w.sent) throw bad('WhatsApp: ' + w.why); done.push('sent to your WhatsApp'); }
      if (to) { await require('../mailer').sendMail({ to, subject: text.split('\n')[0], text, kind: 'assistant' }); done.push('emailed to ' + to); }
      if (p.sms_to) { const sms = require('../sms'); await sms.send(String(p.sms_to), text.slice(0, 459)); done.push('SMS to ' + p.sms_to); }
      if (!done.length) throw bad('Nowhere to send the brief – give an email address');
      return 'Brief ' + done.join(' and ') + '.';
    },
    async runScheduled(p, user) { return this.deliver(p, user); }
  },

  set_business_types: {
    title: 'Set the kinds of business and switch on modules', perm: 'settings',
    params: { types: 'list of business type keys (see get_business_types)', add_modules: 'optional list of extra module keys to switch on' },
    describe: 'Chooses the kinds of business (e.g. retail + bar) – their modules are switched on, the home screen and the setup guide follow. Modules already on stay on.',
    async preview(p) {
      const types = list(p.types).filter(t => M.TYPES.some(x => x.key === t)), cur = await M.get();
      const add = [...new Set([...M.defaultsFor(types), ...list(p.add_modules).filter(k => M.MODULES.some(m => m.key === k))])].filter(k => !cur.modules.includes(k));
      const name = k => (M.MODULES.find(m => m.key === k) || {}).name || k, tname = k => (M.TYPES.find(t => t.key === k) || {}).name || k;
      return { ok: types.length > 0, summary: `Kinds of business: ${[...new Set([...cur.types, ...types])].map(tname).join(', ') || '–'}`,
        lines: [...(add.length ? ['Modules that will be switched on:', ...add.map(k => '   ' + name(k))] : []),
          ...(() => { const on = M.defaultsFor(types).filter(k => !add.includes(k)); return on.length ? ['Already on:', '   ' + on.map(name).join(', ')] : []; })()], warnings: list(p.types).filter(t => !M.TYPES.some(x => x.key === t)).map(t => `Unknown business type "${t}" ignored`) };
    },
    async run(p) {
      const types = [...new Set([...(await M.get()).types, ...list(p.types).filter(t => M.TYPES.some(x => x.key === t))])];
      const cur = await M.get();
      await require('../guide').save({ types });
      const extra = list(p.add_modules).filter(k => M.MODULES.some(m => m.key === k));
      if (extra.length) await M.save({ types, modules: [...new Set([...(await M.get()).modules, ...extra])] });
      const now = await M.get();
      return { message: `Done – ${now.modules.length - cur.modules.length} module(s) switched on. Reload the home screen to see the new apps.`, links: [{ label: 'Setup guide', route: '#/guide' }, { label: 'Business & modules', route: '#/settings?tab=business' }], reload: true };
    }
  },

  update_company: {
    title: 'Fill in company details', perm: 'settings',
    params: { name: 'trading name', address: '', phone: '', email: '', tax_number: 'VAT / TIN number', reg_no: 'registration number', receipt_footer: 'text at the bottom of receipts' },
    describe: 'Saves company details printed on receipts and invoices. Only the fields given are changed.',
    keys: ['name', 'address', 'phone', 'email', 'tax_number', 'reg_no', 'receipt_footer'],
    async preview(p) {
      const cur = (await db.getSetting('company', {})) || {}; const ch = this.keys.filter(k => p[k] !== undefined && str(p[k], 300) !== String(cur[k] || ''));
      return { ok: ch.length > 0, summary: ch.length ? `Change ${ch.length} company detail${ch.length > 1 ? 's' : ''}` : 'Nothing to change', lines: ch.map(k => `${k.replace('_', ' ')}: "${cur[k] || ''}" → "${str(p[k], 300)}"`) };
    },
    async run(p, ctx) {
      const cur = (await db.getSetting('company', {})) || {}; const v = { ...cur };
      for (const k of this.keys) if (p[k] !== undefined) v[k] = str(p[k], 300);
      await callApi(ctx.token, 'PUT', '/settings/company', v);
      return { message: 'Company details saved.', links: [{ label: 'Company settings', route: '#/settings?tab=company' }] };
    }
  },

  create_products: {
    title: 'Add products', perm: 'catalog',
    params: { products: 'list of { name, price (selling, incl. VAT), cost?, category?, barcode?, sku?, reorder_level?, type? ("stock"|"service"), opening_qty? }' },
    describe: 'Adds products (and any new categories) with the standard VAT rate. Products whose name already exists are skipped. Opening stock is booked at cost.',
    async clean(p) {
      const items = list(p.products).slice(0, 200).map(x => ({ name: str(x.name, 160), price: round2(num(x.price)), cost: round2(num(x.cost)), category: str(x.category, 100), barcode: str(x.barcode, 80) || null,
        sku: str(x.sku, 60) || null, reorder_level: num(x.reorder_level), type: x.type === 'service' ? 'service' : 'stock', opening_qty: num(x.opening_qty) })).filter(x => x.name);
      const exist = items.length ? new Set((await db.query('SELECT LOWER(name) n FROM products WHERE LOWER(name) IN (?)', [items.map(x => x.name.toLowerCase())])).map(r => r.n)) : new Set();
      return { items: items.filter(x => !exist.has(x.name.toLowerCase())), dup: items.filter(x => exist.has(x.name.toLowerCase())) };
    },
    async preview(p) {
      const S = await sym(), { items, dup } = await this.clean(p);
      return { ok: items.length > 0, summary: `Add ${items.length} product${items.length === 1 ? '' : 's'}`,
        lines: items.map(x => `${x.name} – ${money(S, x.price)}${x.cost ? `, cost ${money(S, x.cost)}` : ''}${x.category ? ` [${x.category}]` : ''}${x.opening_qty ? `, opening stock ${x.opening_qty}` : ''}`),
        warnings: [...dup.map(x => `${x.name}: already exists – skipped`), ...items.filter(x => !x.price).map(x => `${x.name}: no selling price`)] };
    },
    async run(p, ctx) {
      const { items } = await this.clean(p);
      const tax = await db.one('SELECT id FROM taxes WHERE active = 1 AND rate > 0 ORDER BY rate DESC, id LIMIT 1');
      const cats = Object.fromEntries((await db.query('SELECT id, LOWER(name) n FROM categories')).map(c => [c.n, c.id]));
      let n = 0; const errs = [];
      for (const x of items) {
        try {
          let category_id = null;
          if (x.category) { category_id = cats[x.category.toLowerCase()]; if (!category_id) { category_id = (await callApi(ctx.token, 'POST', '/categories', { name: x.category })).id; cats[x.category.toLowerCase()] = category_id; } }
          await callApi(ctx.token, 'POST', '/products', { name: x.name, price: x.price, cost: x.cost, category_id, barcode: x.barcode, sku: x.sku, reorder_level: x.reorder_level, type: x.type, tax_id: tax ? tax.id : null, opening_qty: x.type === 'stock' ? x.opening_qty : 0 });
          n++;
        } catch (e) { errs.push(`${x.name}: ${e.message}`); }
      }
      return { message: `Added ${n} product${n === 1 ? '' : 's'}.${errs.length ? ' Problems: ' + errs.slice(0, 5).join('; ') : ''}`, links: [{ label: 'Products', route: '#/products' }] };
    }
  },

  create_contacts: {
    title: 'Add customers or suppliers', perm: 'partners',
    params: { contacts: 'list of { name, phone?, email?, address?, is_customer? (default true), is_supplier?, credit_limit? }' },
    describe: 'Adds customers and suppliers to Contacts. Names that already exist are skipped.',
    async clean(p) {
      const items = list(p.contacts).slice(0, 200).map(x => ({ name: str(x.name), phone: str(x.phone, 40) || null, email: str(x.email) || null, address: str(x.address, 255) || null,
        is_supplier: x.is_supplier ? 1 : 0, is_customer: x.is_customer === false || x.is_customer === 0 ? 0 : (x.is_supplier && x.is_customer === undefined ? 0 : 1), credit_limit: num(x.credit_limit) })).filter(x => x.name);
      const exist = items.length ? new Set((await db.query('SELECT LOWER(name) n FROM partners WHERE LOWER(name) IN (?)', [items.map(x => x.name.toLowerCase())])).map(r => r.n)) : new Set();
      return { items: items.filter(x => !exist.has(x.name.toLowerCase())), dup: items.filter(x => exist.has(x.name.toLowerCase())) };
    },
    async preview(p) {
      const { items, dup } = await this.clean(p);
      return { ok: items.length > 0, summary: `Add ${items.length} contact${items.length === 1 ? '' : 's'}`,
        lines: items.map(x => `${x.name} (${[x.is_customer && 'customer', x.is_supplier && 'supplier'].filter(Boolean).join(' & ')})${x.phone ? ' · ' + x.phone : ''}${x.email ? ' · ' + x.email : ''}`), warnings: dup.map(x => `${x.name}: already exists – skipped`) };
    },
    async run(p, ctx) {
      const { items } = await this.clean(p); let n = 0; const errs = [];
      for (const x of items) { try { await callApi(ctx.token, 'POST', '/partners', x); n++; } catch (e) { errs.push(`${x.name}: ${e.message}`); } }
      return { message: `Added ${n} contact${n === 1 ? '' : 's'}.${errs.length ? ' Problems: ' + errs.slice(0, 5).join('; ') : ''}`, links: [{ label: 'Contacts', route: '#/partners?type=customer' }] };
    }
  },

  mark_setup_step: {
    title: 'Tick a setup-guide step', perm: 'settings',
    params: { step: 'the step key from get_setup_guide', done: 'true (default) or false' },
    describe: 'Marks a setup-guide step as done (for steps S-ERP cannot check by itself, like checking VAT rates or backups).',
    async preview(p) {
      const g = await require('../guide').guide(); const s = g.steps.find(x => x.key === p.step);
      return { ok: !!s, summary: s ? `${p.done === false ? 'Un-tick' : 'Tick'} "${s.title}"` : `Unknown step "${p.step}"`, lines: s ? [s.how || ''] : [] };
    },
    async run(p) { await require('../guide').save(p.done === false ? { unmark: p.step } : { mark: p.step }); return { message: 'Setup guide updated.', links: [{ label: 'Setup guide', route: '#/guide' }] }; }
  },

  schedule: {
    title: 'Schedule a job to run by itself', perm: 'dashboard',
    params: { job: '"send_brief", "send_reminders" or "draft_reorder"', every: '"day", "week" or "month"', at: 'time "HH:MM" (default 07:30)', weekday: '1–7 (Monday = 1) for weekly', monthday: '1–28 for monthly', job_params: 'the parameters for that job', notify_whatsapp: 'true to get each result on your linked WhatsApp' },
    describe: 'Sets up an everyday job (morning brief, payment reminders, re-order drafts) to run on a schedule, as you. You can pause or delete it under Assistant → Automations.',
    async preview(p, ctx) {
      const A = ACTIONS[p.job]; if (!A || !A.schedulable) return { ok: false, summary: `"${p.job}" cannot be scheduled`, lines: [] };
      if (!allowed(A, ctx.user, ctx.mods)) return { ok: false, summary: `You may not run "${A.title}"`, lines: [] };
      const s = normSchedule(p);
      return { ok: true, summary: `${A.title} – ${describeSchedule(s)}${p.notify_whatsapp ? ' – result to your WhatsApp' : ''}`, lines: Object.entries(p.job_params || {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`) };
    },
    async run(p, ctx) {
      const A = ACTIONS[p.job], s = normSchedule(p);
      const ins = await db.query(`INSERT INTO ai_automations (job, title, every, at_time, weekday, monthday, params, notify_whatsapp, user_id, next_run_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [p.job, A.title, s.every, s.at, s.weekday, s.monthday, JSON.stringify(p.job_params || {}), p.notify_whatsapp ? 1 : 0, ctx.user.id, nextRun(s)]);
      return { message: `Scheduled: ${A.title}, ${describeSchedule(s)}.`, links: [{ label: 'Automations', route: '#/assistant?tab=automations' }], automation_id: ins.insertId };
    }
  }
};

function allowed(A, user, mods) { return auth.can(user, A.perm) && (!A.mods || !mods || A.mods.some(m => mods.includes(m))); }

/* ---------------- schedules ---------------- */
function normSchedule(p) {
  const every = ['day', 'week', 'month'].includes(p.every) ? p.every : 'day';
  const at = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(p.at || '')) ? String(p.at) : '07:30';
  return { every, at, weekday: every === 'week' ? Math.min(7, Math.max(1, num(p.weekday, 1))) : null, monthday: every === 'month' ? Math.min(28, Math.max(1, num(p.monthday, 1))) : null };
}
const DAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
function describeSchedule(s) { return s.every === 'day' ? `every day at ${s.at}` : s.every === 'week' ? `every ${DAYS[s.weekday]} at ${s.at}` : `on day ${s.monthday} of every month at ${s.at}`; }
function nextRun(s, from = new Date()) {
  const [h, m] = s.at.split(':').map(Number); const d = new Date(from); d.setSeconds(0, 0); d.setHours(h, m);
  const ok = x => s.every === 'day' || (s.every === 'week' && ((x.getDay() + 6) % 7) + 1 === s.weekday) || (s.every === 'month' && x.getDate() === s.monthday);
  for (let i = 0; i < 400; i++) { if (d > from && ok(d)) break; d.setDate(d.getDate() + 1); d.setHours(h, m, 0, 0); }
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:00`;
}

/** run every due automation (called each minute); each runs as the person who set it up, only if they still may */
let running = false;
async function runDue() {
  if (running || !db.isConnected()) return; running = true;
  try {
    const due = await db.query(`SELECT a.*, u.active u_active FROM ai_automations a JOIN users u ON u.id = a.user_id WHERE a.enabled = 1 AND a.next_run_at <= NOW()`).catch(() => []);
    for (const a of due) {
      const s = { every: a.every, at: a.at_time, weekday: a.weekday, monthday: a.monthday };
      let status = 'ok', result;
      try {
        const u = await db.one('SELECT * FROM users WHERE id = ? AND active = 1', [a.user_id]); if (!u) throw new Error('the person who set this up is no longer active');
        const user = auth.publicUser(u), A = ACTIONS[a.job], mods = (await M.get()).modules;
        if (!A || !A.runScheduled) throw new Error('unknown job');
        if (!allowed(A, user, mods)) throw new Error(`${user.name} no longer has permission for this`);
        const p = typeof a.params === 'string' ? JSON.parse(a.params || '{}') : (a.params || {});
        result = await A.runScheduled(p, user);
      } catch (e) { status = 'failed'; result = e.message; }
      await db.query('UPDATE ai_automations SET last_run_at = NOW(), last_status = ?, last_result = ?, next_run_at = ? WHERE id = ?', [status, String(result || '').slice(0, 500), nextRun(s), a.id]);
      if (a.notify_whatsapp && !(a.job === 'send_brief' && status === 'ok' && /WhatsApp/.test(result))) await require('./whatsapp').notify(a.user_id, `S-ERP – ${a.title}: ${status === 'ok' ? '' : 'FAILED – '}${result}`).catch(() => {});
    }
  } finally { running = false; }
}

/* ---------------- propose / confirm ---------------- */
async function propose({ action, params = {}, user, mods, conversation_id = null, token }) {
  const A = ACTIONS[action]; if (!A) throw bad(`Unknown action "${action}"`);
  if (!allowed(A, user, mods)) throw bad(`${user.name} does not have permission for "${A.title}"${A.mods ? ' (or the module is off)' : ''}`);
  const pv = await A.preview.call(A, params || {}, { user, mods, token });
  const ins = await db.query(`INSERT INTO ai_actions (conversation_id, user_id, action, params, summary, preview, status) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [conversation_id, user.id, action, JSON.stringify(params || {}), String(pv.summary || '').slice(0, 500), JSON.stringify(pv), pv.ok ? 'proposed' : 'cancelled']);
  return { id: ins.insertId, action, title: A.title, ...pv, status: pv.ok ? 'proposed' : 'cancelled' };
}

async function decide(id, user, token, confirm) {
  const a = await db.one('SELECT * FROM ai_actions WHERE id = ?', [id]);
  if (!a || a.user_id !== user.id) throw bad('Not found');
  if (a.status !== 'proposed') throw bad(`This was already ${a.status}`);
  if (!confirm) { await db.query(`UPDATE ai_actions SET status = 'cancelled', decided_at = NOW() WHERE id = ?`, [id]); return { status: 'cancelled' }; }
  // claim it first so a double-click cannot run it twice
  const claim = await db.query(`UPDATE ai_actions SET status = 'running', decided_at = NOW() WHERE id = ? AND status = 'proposed'`, [id]);
  if (!claim.affectedRows) throw bad('Already being done');
  const A = ACTIONS[a.action], mods = (await M.get()).modules;
  try {
    if (!allowed(A, user, mods)) throw bad('You do not have permission for this');
    const params = typeof a.params === 'string' ? JSON.parse(a.params) : a.params;
    const r = await A.run.call(A, params || {}, { user, token, mods });
    await db.query(`UPDATE ai_actions SET status = 'done', result = ? WHERE id = ?`, [JSON.stringify(r), id]);
    return { status: 'done', ...r };
  } catch (e) {
    await db.query(`UPDATE ai_actions SET status = 'failed', result = ? WHERE id = ?`, [JSON.stringify({ message: e.message }), id]);
    return { status: 'failed', message: e.message };
  }
}

/** for the AI model: which actions this person may propose */
function catalogFor(user, mods) {
  return Object.entries(ACTIONS).filter(([, A]) => allowed(A, user, mods)).map(([key, A]) => ({ key, title: A.title, what: A.describe, params: A.params, schedulable: !!A.schedulable }));
}

module.exports = { ACTIONS, setApp, callApi, propose, decide, catalogFor, runDue, nextRun, normSchedule, describeSchedule, reorderPlan, allowed };
