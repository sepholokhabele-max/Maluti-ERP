// Business insights: what the assistant notices in the figures. Plain SQL over the ERP's own tables, no AI needed –
// the AI model (when connected) only explains them and answers follow-up questions.
// Each insight: { key, area, severity: 'bad'|'warn'|'info'|'good', title, detail, items?: [{label, value, route?}], route, action? }
const db = require('../../db');
const { round2 } = require('../../util');
const auth = require('../../auth');

const AREAS = {
  sales: 'reports|dashboard', margin: 'reports', stock: 'inventory|purchasing|catalog', money: 'invoicing|accounting',
  cash: 'recon|reports', setup: 'settings', customers: 'crm|reports|invoicing'
};
const can = (user, area) => !user || auth.can(user, AREAS[area]);
const q = async (sql, args = []) => { try { return await db.query(sql, args); } catch (_) { return []; } };
const q1 = async (sql, args = []) => (await q(sql, args))[0] || {};
const N = v => Number(v || 0);
const pct = (a, b) => b ? round2((a - b) / Math.abs(b) * 100) : null;

async function sym() { return (((await db.getSetting('company', {})) || {}).currency_symbol) || 'M'; }
const fmt = (s, n) => `${s} ${N(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// sales = till sales + customer invoices that did not come from the till (net of refunds)
const SALES_RANGE = `
  SELECT COALESCE(SUM(t),0) total, COALESCE(SUM(c),0) cost, COALESCE(SUM(n),0) cnt FROM (
    SELECT SUM(total) t, SUM(cost_total) c, SUM(refund_of IS NULL) n FROM orders WHERE status IN ('paid','refunded') AND paid_at >= ? AND paid_at < ?
    UNION ALL
    SELECT SUM(total), 0, COUNT(*) FROM invoices WHERE kind = 'customer_invoice' AND status IN ('posted','partial','paid') AND order_id IS NULL AND invoice_date >= ? AND invoice_date < ?
  ) x`;
const salesBetween = (from, to) => q1(SALES_RANGE, [from, to, from, to]);
const day = n => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

async function sales(S) {
  const out = [];
  const [w, pw, t] = await Promise.all([salesBetween(day(-6), day(1)), salesBetween(day(-13), day(-6)), salesBetween(day(0), day(1))]);
  if (!N(w.total) && !N(pw.total)) return out;
  const ch = pct(N(w.total), N(pw.total));
  out.push({ key: 'sales_week', area: 'sales', severity: ch === null ? 'info' : ch <= -15 ? 'warn' : ch >= 10 ? 'good' : 'info',
    title: ch === null ? `Sales this week: ${fmt(S, w.total)}` : `Sales ${ch >= 0 ? 'up' : 'down'} ${Math.abs(ch)}% on last week`,
    detail: `Last 7 days ${fmt(S, w.total)} from ${N(w.cnt)} sales, against ${fmt(S, pw.total)} the 7 days before. Today so far: ${fmt(S, t.total)}.`,
    value: N(w.total), route: '#/reports' });
  // the category that moved the most
  const cats = await q(`SELECT COALESCE(c.name,'Uncategorised') name,
      SUM(CASE WHEN o.paid_at >= ? THEN l.line_total ELSE 0 END) now, SUM(CASE WHEN o.paid_at < ? THEN l.line_total ELSE 0 END) before
    FROM order_lines l JOIN orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id LEFT JOIN categories c ON c.id = p.category_id
    WHERE o.status IN ('paid','refunded') AND o.paid_at >= ? GROUP BY name HAVING before > 0 ORDER BY (now - before) ASC LIMIT 1`, [day(-6), day(-6), day(-13)]);
  const c = cats[0];
  if (c && N(c.before) > 0) {
    const cc = pct(N(c.now), N(c.before));
    if (cc !== null && cc <= -25 && N(c.before) - N(c.now) > 0.05 * N(pw.total)) out.push({ key: 'sales_category_drop', area: 'sales', severity: 'warn',
      title: `${c.name} sales fell ${Math.abs(cc)}%`, detail: `${c.name}: ${fmt(S, c.now)} this week against ${fmt(S, c.before)} last week. Check stock-outs, prices or a competitor special.`, route: '#/reports' });
  }
  // busiest hours (staffing and stock on the shelf)
  const hrs = await q(`SELECT HOUR(paid_at) h, COUNT(*) n, SUM(total) t FROM orders WHERE status IN ('paid','refunded') AND refund_of IS NULL AND paid_at >= ? GROUP BY h ORDER BY t DESC LIMIT 3`, [day(-27)]);
  if (hrs.length >= 2) out.push({ key: 'busy_hours', area: 'sales', severity: 'info',
    title: `Busiest hours: ${hrs.map(h => `${String(h.h).padStart(2, '0')}:00`).join(', ')}`,
    detail: 'Over the last 4 weeks most money came in at these hours. Have enough tills and staff open, and the shelves full, before then.',
    items: hrs.map(h => ({ label: `${String(h.h).padStart(2, '0')}:00–${String(h.h + 1).padStart(2, '0')}:00`, value: `${fmt(S, h.t)} · ${h.n} sales` })), route: '#/reports' });
  // dependence on a few products
  const top = await q(`SELECT l.name, SUM(l.line_total) t FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status IN ('paid','refunded') AND o.paid_at >= ? GROUP BY l.name ORDER BY t DESC LIMIT 5`, [day(-29)]);
  const all = await q1(`SELECT SUM(l.line_total) t FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status IN ('paid','refunded') AND o.paid_at >= ?`, [day(-29)]);
  if (top.length && N(all.t) > 0) {
    const share = round2(top.reduce((s, x) => s + N(x.t), 0) / N(all.t) * 100);
    out.push({ key: 'top_products', area: 'sales', severity: 'info', title: `Top 5 products bring ${share}% of sales`,
      detail: share > 60 ? 'Your sales depend on very few products – never let these run out, and watch their supplier prices closely.' : 'Your best sellers over the last 30 days:',
      items: top.map(x => ({ label: x.name, value: fmt(S, x.t) })), route: '#/reports' });
  }
  return out;
}

async function margin(S) {
  const out = [];
  const [m, pm] = await Promise.all([
    q1(`SELECT SUM(subtotal) net, SUM(cost_total) cost FROM orders WHERE status IN ('paid','refunded') AND paid_at >= ?`, [day(-29)]),
    q1(`SELECT SUM(subtotal) net, SUM(cost_total) cost FROM orders WHERE status IN ('paid','refunded') AND paid_at >= ? AND paid_at < ?`, [day(-59), day(-29)])]);
  if (N(m.net) > 0 && N(m.cost) > 0) {
    const gm = round2((N(m.net) - N(m.cost)) / N(m.net) * 100), pg = N(pm.net) > 0 && N(pm.cost) > 0 ? round2((N(pm.net) - N(pm.cost)) / N(pm.net) * 100) : null;
    const drop = pg !== null ? round2(pg - gm) : 0;
    out.push({ key: 'gross_margin', area: 'margin', severity: gm < 10 || drop >= 5 ? 'warn' : 'info',
      title: `Gross margin ${gm}% on till sales (30 days)`,
      detail: `Sales without VAT ${fmt(S, m.net)}, cost of what was sold ${fmt(S, m.cost)}.` + (pg !== null ? ` The 30 days before: ${pg}%.` : '') + (drop >= 5 ? ' The margin is falling – supplier prices may have gone up without your selling prices following.' : ''),
      route: '#/reports' });
  }
  // products sold below cost (selling price without VAT under the cost price)
  const below = await q(`SELECT p.id, p.name, p.price, p.cost, COALESCE(t.rate,0) rate, COALESCE(t.price_includes_tax,1) incl
    FROM products p LEFT JOIN taxes t ON t.id = p.tax_id WHERE p.active = 1 AND p.price > 0 AND p.cost > 0
    AND (CASE WHEN COALESCE(t.price_includes_tax,1) = 1 THEN p.price / (1 + COALESCE(t.rate,0)/100) ELSE p.price END) < p.cost ORDER BY (p.cost - p.price) DESC LIMIT 10`);
  if (below.length) out.push({ key: 'below_cost', area: 'margin', severity: 'bad', title: below.length === 1 ? `${below[0].name} sells for less than it costs` : `${below.length}${below.length === 10 ? '+' : ''} products sell for less than they cost`,
    detail: 'The selling price (without VAT) is below the cost price, so every sale loses money. Check the price or the cost.',
    items: below.map(p => ({ label: p.name, value: `sells ${fmt(S, p.price)} · costs ${fmt(S, p.cost)}`, route: '#/products' })), route: '#/products' });
  return out;
}

async function stock(S) {
  const out = [];
  // fast sellers about to run out: days of stock left at the last 28 days' pace
  const low = await q(`SELECT p.id, p.name, p.stock_qty, p.reorder_level, COALESCE(s.sold,0) sold28
    FROM products p LEFT JOIN (SELECT product_id, -SUM(qty) sold FROM stock_moves WHERE move_type IN ('sale','invoice','refund') AND created_at >= ? GROUP BY product_id) s ON s.product_id = p.id
    WHERE p.active = 1 AND p.type = 'stock' AND ((p.reorder_level > 0 AND p.stock_qty <= p.reorder_level) OR (COALESCE(s.sold,0) > 0 AND p.stock_qty < COALESCE(s.sold,0) / 28 * 7))
    ORDER BY (p.stock_qty / GREATEST(COALESCE(s.sold,0)/28, 0.0001)) ASC LIMIT 15`, [day(-27)]);
  if (low.length) {
    const out0 = low.filter(p => N(p.stock_qty) <= 0).length;
    out.push({ key: 'low_stock', area: 'stock', severity: out0 ? 'bad' : 'warn',
      title: out0 ? `${out0} selling product${out0 > 1 ? 's are' : ' is'} out of stock, ${low.length - out0} running low` : `${low.length} product${low.length > 1 ? 's' : ''} running low`,
      detail: 'Below the reorder level, or less than a week left at the current pace of sales.',
      items: low.map(p => { const perDay = N(p.sold28) / 28; return { label: p.name, value: `${N(p.stock_qty)} left` + (perDay > 0 ? ` · ≈${Math.max(0, Math.floor(N(p.stock_qty) / perDay))} days` : '') }; }),
      route: '#/inventory', action: { key: 'draft_reorder', label: 'Draft purchase orders' } });
  }
  // dead stock: money sitting on the shelf, nothing sold for 60 days
  const dead = await q(`SELECT p.name, p.stock_qty, p.cost, p.stock_qty * p.cost v FROM products p
    WHERE p.active = 1 AND p.type = 'stock' AND p.stock_qty > 0 AND p.cost > 0 AND p.created_at < ?
    AND NOT EXISTS (SELECT 1 FROM stock_moves m WHERE m.product_id = p.id AND m.move_type IN ('sale','invoice') AND m.created_at >= ?)
    ORDER BY v DESC LIMIT 10`, [day(-60), day(-60)]);
  const deadTot = await q1(`SELECT COUNT(*) n, SUM(p.stock_qty * p.cost) v FROM products p WHERE p.active = 1 AND p.type = 'stock' AND p.stock_qty > 0 AND p.cost > 0 AND p.created_at < ?
    AND NOT EXISTS (SELECT 1 FROM stock_moves m WHERE m.product_id = p.id AND m.move_type IN ('sale','invoice') AND m.created_at >= ?)`, [day(-60), day(-60)]);
  if (N(deadTot.n) > 0 && N(deadTot.v) > 0) out.push({ key: 'dead_stock', area: 'stock', severity: N(deadTot.v) > 5000 ? 'warn' : 'info',
    title: `${fmt(S, deadTot.v)} in stock that has not sold for 60 days`, detail: `${N(deadTot.n)} products. Consider a special, a bundle or returning them to the supplier, and stop re-ordering them.`,
    items: dead.map(p => ({ label: p.name, value: `${N(p.stock_qty)} × ${fmt(S, p.cost)} = ${fmt(S, p.v)}` })), route: '#/inventory' });
  // batches expiring in the next 14 days
  const exp = await q(`SELECT p.name, b.batch_no, b.expiry_date, b.qty_remaining, b.qty_remaining * b.unit_cost v FROM stock_batches b JOIN products p ON p.id = b.product_id
    WHERE b.qty_remaining > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date <= ? ORDER BY b.expiry_date LIMIT 10`, [day(14)]);
  if (exp.length) out.push({ key: 'expiring', area: 'stock', severity: exp.some(e => String(e.expiry_date) < day(0)) ? 'bad' : 'warn',
    title: `${exp.length}${exp.length === 10 ? '+' : ''} batches expire within 14 days`, detail: 'Sell them first (a special helps), move them to a branch that sells faster, or write them off.',
    items: exp.map(e => ({ label: `${e.name} (${e.batch_no})`, value: `${N(e.qty_remaining)} · ${String(e.expiry_date).slice(0, 10)}` })), route: '#/inventory' });
  // products on the till without a price
  const unp = await q1(`SELECT COUNT(*) n FROM products WHERE active = 1 AND pos_visible = 1 AND price = 0 AND type <> 'service'`);
  if (N(unp.n)) out.push({ key: 'unpriced', area: 'stock', severity: 'warn', title: `${N(unp.n)} products on the till have no price`, detail: 'Cashiers cannot sell them correctly. Give them a price or hide them from the till.', route: '#/products' });
  return out;
}

async function money(S) {
  const out = [];
  const debt = await q(`SELECT p.id, p.name, SUM(i.total - i.amount_paid) owed, MAX(DATEDIFF(CURDATE(), COALESCE(i.due_date, i.invoice_date))) days
    FROM invoices i JOIN partners p ON p.id = i.partner_id WHERE i.kind = 'customer_invoice' AND i.status IN ('posted','partial') AND COALESCE(i.due_date, i.invoice_date) < CURDATE()
    GROUP BY p.id ORDER BY owed DESC LIMIT 8`);
  const dt = await q1(`SELECT SUM(total - amount_paid) v, COUNT(DISTINCT partner_id) n FROM invoices WHERE kind = 'customer_invoice' AND status IN ('posted','partial') AND COALESCE(due_date, invoice_date) < CURDATE()`);
  if (N(dt.v) > 0) out.push({ key: 'overdue_debtors', area: 'money', severity: debt.some(d => N(d.days) > 60) ? 'bad' : 'warn',
    title: `${fmt(S, dt.v)} overdue from ${N(dt.n)} customer${N(dt.n) > 1 ? 's' : ''}`, detail: 'Invoices past their due date. A reminder by SMS usually brings in most of it.',
    items: debt.map(d => ({ label: d.name, value: `${fmt(S, d.owed)} · ${N(d.days)} days` })), route: '#/reports', action: { key: 'send_reminders', label: 'Send payment reminders' } });
  const ap = await q1(`SELECT SUM(CASE WHEN COALESCE(due_date, invoice_date) < CURDATE() THEN total - amount_paid ELSE 0 END) overdue,
      SUM(CASE WHEN COALESCE(due_date, invoice_date) BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY) THEN total - amount_paid ELSE 0 END) week
    FROM invoices WHERE kind = 'supplier_bill' AND status IN ('posted','partial')`);
  if (N(ap.overdue) > 0 || N(ap.week) > 0) out.push({ key: 'payables', area: 'money', severity: N(ap.overdue) > 0 ? 'warn' : 'info',
    title: N(ap.overdue) > 0 ? `${fmt(S, ap.overdue)} owed to suppliers is overdue` : `${fmt(S, ap.week)} to pay suppliers this week`,
    detail: `Overdue: ${fmt(S, ap.overdue)}. Due in the next 7 days: ${fmt(S, ap.week)}. Paying late can cost you credit terms and discounts.`, route: '#/invoices?kind=supplier_bill' });
  return out;
}

async function cash(S) {
  const out = [];
  const v = await q(`SELECT u.name, COUNT(*) n, SUM(s.counted_cash - s.expected_cash) diff, SUM(ABS(s.counted_cash - s.expected_cash) > 20) bad
    FROM pos_sessions s JOIN users u ON u.id = s.user_id WHERE s.status = 'closed' AND s.closed_at >= ? AND s.expected_cash IS NOT NULL AND s.counted_cash IS NOT NULL
    GROUP BY s.user_id HAVING bad > 0 ORDER BY diff ASC`, [day(-29)]);
  if (v.length) out.push({ key: 'cash_variance', area: 'cash', severity: v.some(x => N(x.diff) < -100) ? 'bad' : 'warn',
    title: `Cash-ups with differences for ${v.length} cashier${v.length > 1 ? 's' : ''}`, detail: 'Sessions in the last 30 days where the counted cash differed from what the till expected by more than 20. Repeated shortages need a conversation.',
    items: v.map(x => ({ label: x.name, value: `${N(x.bad)} of ${N(x.n)} sessions · net ${fmt(S, x.diff)}` })), route: '#/recon' });
  const open = await q(`SELECT t.name terminal, u.name user, s.opened_at FROM pos_sessions s JOIN pos_terminals t ON t.id = s.terminal_id JOIN users u ON u.id = s.user_id WHERE s.status = 'open' AND s.opened_at < DATE_SUB(NOW(), INTERVAL 18 HOUR)`);
  if (open.length) out.push({ key: 'stale_sessions', area: 'cash', severity: 'warn', title: `${open.length} till session${open.length > 1 ? 's have' : ' has'} been open for more than 18 hours`,
    detail: 'Close each session with a cash-up at the end of the shift, otherwise one day\'s takings mix with the next.',
    items: open.map(o => ({ label: `${o.terminal} – ${o.user}`, value: `since ${String(o.opened_at).slice(0, 16)}` })), route: '#/sales' });
  const ref = await q(`SELECT u.name, SUM(o.refund_of IS NOT NULL) refunds, SUM(o.refund_of IS NULL) sales FROM orders o JOIN users u ON u.id = o.user_id
    WHERE o.status IN ('paid','refunded') AND o.paid_at >= ? GROUP BY o.user_id HAVING sales >= 20`, [day(-29)]);
  const tot = ref.reduce((a, r) => ({ r: a.r + N(r.refunds), s: a.s + N(r.sales) }), { r: 0, s: 0 });
  const avg = tot.s ? tot.r / tot.s : 0;
  const odd = ref.filter(r => N(r.refunds) >= 3 && N(r.refunds) / N(r.sales) > Math.max(0.02, 2 * avg));
  if (odd.length) out.push({ key: 'refund_pattern', area: 'cash', severity: 'warn', title: `Unusually many refunds by ${odd.map(o => o.name).join(', ')}`,
    detail: `More than twice the usual refund rate (${round2(avg * 100)}% of sales) over 30 days. Usually innocent (scanning mistakes), but worth checking the receipts.`,
    items: odd.map(o => ({ label: o.name, value: `${N(o.refunds)} refunds / ${N(o.sales)} sales` })), route: '#/sales' });
  return out;
}

async function customers(S) {
  const out = [];
  const lapsed = await q(`SELECT p.name, COUNT(*) n, MAX(o.paid_at) last, SUM(o.total) t FROM orders o JOIN partners p ON p.id = o.partner_id
    WHERE o.status = 'paid' AND o.refund_of IS NULL AND o.paid_at >= ? GROUP BY p.id HAVING n >= 3 AND last < ? ORDER BY t DESC LIMIT 8`, [day(-120), day(-30)]);
  if (lapsed.length) out.push({ key: 'lapsed_customers', area: 'customers', severity: 'info', title: `${lapsed.length} regular customer${lapsed.length > 1 ? 's have' : ' has'} not bought for a month`,
    detail: 'They bought at least 3 times in the last 4 months but nothing in the last 30 days. A call or an SMS special can bring them back.',
    items: lapsed.map(c => ({ label: c.name, value: `last ${String(c.last).slice(0, 10)} · ${fmt(S, c.t)}` })), route: '#/crm' });
  return out;
}

async function setup() {
  const out = [];
  try {
    const g = await require('../guide').guide();
    if (!g.complete && !g.dismissed) {
      const next = g.steps.filter(s => !s.done && !s.optional).slice(0, 3);
      out.push({ key: 'setup', area: 'setup', severity: 'info', title: `Setup ${g.done} of ${g.total} steps done`,
        detail: 'Finishing the setup makes receipts, VAT, stock and reports correct. Next steps:', items: next.map(s => ({ label: s.title, value: s.how ? s.how.slice(0, 90) + (s.how.length > 90 ? '…' : '') : '', route: s.link })), route: '#/guide' });
    }
  } catch (_) {}
  return out;
}

const RANK = { bad: 0, warn: 1, good: 2, info: 3 };
let cache = { at: 0, list: null };

/** all insights the user may see (null user = everything, for scheduled briefs) */
async function compute(user = null, { fresh = false } = {}) {
  if (fresh || !cache.list || Date.now() - cache.at > 5 * 60000) {
    const S = await sym();
    const parts = await Promise.all([sales(S), margin(S), stock(S), money(S), cash(S), customers(S), setup()].map(p => p.catch(e => { console.error('[assistant] insight:', e.message); return []; })));
    cache = { at: Date.now(), list: parts.flat() };
  }
  return cache.list.filter(i => can(user, i.area)).sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

/** keep a daily log so the assistant can say what is new and how things developed */
async function logToday() {
  const list = await compute(null, { fresh: true });
  for (const i of list) {
    await db.query(`INSERT INTO ai_insight_log (day, ikey, severity, title, detail, data) VALUES (CURDATE(), ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE severity = VALUES(severity), title = VALUES(title), detail = VALUES(detail), data = VALUES(data)`,
      [i.key, i.severity, i.title.slice(0, 250), (i.detail || '').slice(0, 1000), JSON.stringify({ items: i.items || [], value: i.value })]).catch(() => {});
  }
  return list;
}

/** plain-text brief for SMS / email / the chat */
function brief(list, company = '') {
  const head = `Business brief${company ? ' – ' + company : ''} (${day(0)})`;
  if (!list.length) return head + '\nNothing needs your attention today.';
  const icon = { bad: '‼', warn: '!', good: '+', info: '-' };
  return head + '\n' + list.slice(0, 10).map(i => `${icon[i.severity]} ${i.title}${i.items && i.items.length && i.severity !== 'info' ? ': ' + i.items.slice(0, 3).map(x => x.label).join(', ') : ''}`).join('\n');
}

module.exports = { compute, logToday, brief, AREAS, day, salesBetween };
