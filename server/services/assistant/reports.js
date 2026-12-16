// Read-only figures the assistant may look up, each behind the same permission the screens use.
const db = require('../../db');
const auth = require('../../auth');
const { round2 } = require('../../util');
const reports = require('../reports');
const { day } = require('./insights');

const range = p => {
  const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
  return { from: ok(p.from) ? p.from : day(-29), to: ok(p.to) ? p.to : day(0) };
};
const lim = (p, d = 15) => Math.min(50, Math.max(1, Number(p.limit) || d));
const like = p => `%${String(p.search || '').slice(0, 60)}%`;
const SALES = `o.status IN ('paid','refunded') AND o.paid_at BETWEEN ? AND ?`;
const R2 = rows => rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? round2(v) : v])));

const REPORTS = {
  sales_summary: { perm: 'reports|dashboard', about: 'till sales total, VAT, discounts, cost, refunds, payments by method for a period',
    run: async p => { const r = range(p); return { period: r, ...(await reports.salesSummary(r.from, r.to)) }; } },
  sales_by_day: { perm: 'reports|dashboard', about: 'till sales per day',
    run: async p => { const r = range(p); return R2(await db.query(`SELECT DATE(o.paid_at) day, COUNT(*) sales, SUM(o.total) total, SUM(o.cost_total) cost FROM orders o WHERE ${SALES} GROUP BY day ORDER BY day`, [r.from + ' 00:00:00', r.to + ' 23:59:59'])); } },
  top_products: { perm: 'reports', about: 'best-selling products by value with quantity and gross profit',
    run: async p => { const r = range(p); return R2(await db.query(`SELECT l.name, SUM(l.qty) qty, SUM(l.line_total) sales, SUM(l.net_amount - l.qty * l.unit_cost) gross_profit FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE ${SALES} GROUP BY l.name ORDER BY sales DESC LIMIT ?`, [r.from + ' 00:00:00', r.to + ' 23:59:59', lim(p)])); } },
  worst_products: { perm: 'reports', about: 'slowest-selling products that are in stock',
    run: async p => { const r = range(p); return R2(await db.query(`SELECT p.name, p.stock_qty, p.price, COALESCE(SUM(l.qty),0) sold FROM products p LEFT JOIN order_lines l ON l.product_id = p.id AND l.order_id IN (SELECT o.id FROM orders o WHERE ${SALES})
      WHERE p.active = 1 AND p.type = 'stock' AND p.stock_qty > 0 GROUP BY p.id ORDER BY sold ASC, p.stock_qty * p.cost DESC LIMIT ?`, [r.from + ' 00:00:00', r.to + ' 23:59:59', lim(p)])); } },
  sales_by_category: { perm: 'reports', about: 'sales per product category',
    run: async p => { const r = range(p); return R2(await db.query(`SELECT COALESCE(c.name,'Uncategorised') category, SUM(l.qty) qty, SUM(l.line_total) sales FROM order_lines l JOIN orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id LEFT JOIN categories c ON c.id = p.category_id WHERE ${SALES} GROUP BY category ORDER BY sales DESC`, [r.from + ' 00:00:00', r.to + ' 23:59:59'])); } },
  sales_by_cashier: { perm: 'reports|recon', about: 'sales, refunds and cash-up differences per cashier',
    run: async p => { const r = range(p); const a = [r.from + ' 00:00:00', r.to + ' 23:59:59'];
      return R2(await db.query(`SELECT u.name cashier, SUM(o.refund_of IS NULL) sales, SUM(o.refund_of IS NOT NULL) refunds, SUM(o.total) total,
        (SELECT SUM(s.counted_cash - s.expected_cash) FROM pos_sessions s WHERE s.user_id = o.user_id AND s.status = 'closed' AND s.closed_at BETWEEN ? AND ?) cash_difference
        FROM orders o JOIN users u ON u.id = o.user_id WHERE ${SALES} GROUP BY o.user_id ORDER BY total DESC`, [...a, ...a])); } },
  sales_by_hour: { perm: 'reports', about: 'sales per hour of the day and per weekday',
    run: async p => { const r = range(p); const a = [r.from + ' 00:00:00', r.to + ' 23:59:59'];
      return { by_hour: R2(await db.query(`SELECT HOUR(o.paid_at) hour, COUNT(*) sales, SUM(o.total) total FROM orders o WHERE ${SALES} GROUP BY hour ORDER BY hour`, a)),
        by_weekday: R2(await db.query(`SELECT DAYNAME(o.paid_at) weekday, COUNT(*) sales, SUM(o.total) total FROM orders o WHERE ${SALES} GROUP BY weekday, WEEKDAY(o.paid_at) ORDER BY WEEKDAY(o.paid_at)`, a)) }; } },
  stock_levels: { perm: 'inventory|catalog|purchasing', about: 'stock on hand, reorder level, price and cost for products matching "search" (or the lowest first)',
    run: async p => R2(await db.query(`SELECT p.name, p.sku, p.stock_qty, p.reorder_level, p.price, p.cost, c.name category FROM products p LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.active = 1 AND p.type = 'stock' ${p.search ? 'AND (p.name LIKE ? OR p.sku LIKE ?)' : ''} ORDER BY ${p.search ? 'p.name' : 'p.stock_qty - p.reorder_level'} LIMIT ?`, p.search ? [like(p), like(p), lim(p, 25)] : [lim(p, 25)])) },
  stock_value: { perm: 'inventory|accounting', about: 'value of stock at cost per category',
    run: async () => R2(await db.query(`SELECT COALESCE(c.name,'Uncategorised') category, COUNT(*) products, SUM(p.stock_qty) qty, SUM(GREATEST(p.stock_qty,0) * p.cost) value FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.active = 1 AND p.type = 'stock' GROUP BY category ORDER BY value DESC`)) },
  debtors: { perm: 'invoicing|accounting', about: 'customers who owe money, with ageing (current, 31–60, 61–90, over 90 days)',
    run: async p => R2(await db.query(`SELECT p.name customer, p.phone, SUM(i.total - i.amount_paid) owed,
      SUM(CASE WHEN DATEDIFF(CURDATE(), COALESCE(i.due_date,i.invoice_date)) <= 30 THEN i.total - i.amount_paid ELSE 0 END) d0_30,
      SUM(CASE WHEN DATEDIFF(CURDATE(), COALESCE(i.due_date,i.invoice_date)) BETWEEN 31 AND 60 THEN i.total - i.amount_paid ELSE 0 END) d31_60,
      SUM(CASE WHEN DATEDIFF(CURDATE(), COALESCE(i.due_date,i.invoice_date)) BETWEEN 61 AND 90 THEN i.total - i.amount_paid ELSE 0 END) d61_90,
      SUM(CASE WHEN DATEDIFF(CURDATE(), COALESCE(i.due_date,i.invoice_date)) > 90 THEN i.total - i.amount_paid ELSE 0 END) over_90
      FROM invoices i JOIN partners p ON p.id = i.partner_id WHERE i.kind = 'customer_invoice' AND i.status IN ('posted','partial') ${p.search ? 'AND p.name LIKE ?' : ''} GROUP BY p.id ORDER BY owed DESC LIMIT ?`, p.search ? [like(p), lim(p, 20)] : [lim(p, 20)])) },
  creditors: { perm: 'invoicing|accounting', about: 'suppliers the business owes, with the oldest due date',
    run: async p => R2(await db.query(`SELECT p.name supplier, SUM(i.total - i.amount_paid) owed, MIN(COALESCE(i.due_date, i.invoice_date)) oldest_due FROM invoices i JOIN partners p ON p.id = i.partner_id
      WHERE i.kind = 'supplier_bill' AND i.status IN ('posted','partial') GROUP BY p.id ORDER BY owed DESC LIMIT ?`, [lim(p, 20)])) },
  profit_and_loss: { perm: 'accounting|accounting.view|reports', about: 'income statement from the books for a period (all sales channels and expenses)',
    run: async p => { const r = range(p); return { period: r, ...(await reports.profitAndLoss(r.from, r.to)) }; } },
  find_customer: { perm: 'partners|crm|invoicing|pos', about: 'look up a customer by name or phone ("search"): contact, what they owe, last purchases',
    run: async p => { const rows = await db.query(`SELECT id, name, phone, email, credit_limit FROM partners WHERE active = 1 AND is_customer = 1 AND (name LIKE ? OR phone LIKE ?) LIMIT 5`, [like(p), like(p)]);
      for (const c of rows) {
        c.owes = round2(Number((await db.one(`SELECT SUM(total - amount_paid) v FROM invoices WHERE partner_id = ? AND kind = 'customer_invoice' AND status IN ('posted','partial')`, [c.id])).v || 0));
        c.last_purchases = R2(await db.query(`SELECT DATE(paid_at) day, total FROM orders WHERE partner_id = ? AND status = 'paid' ORDER BY paid_at DESC LIMIT 5`, [c.id]));
      } return rows; } },
  find_product: { perm: 'catalog|inventory|pos|sales', about: 'look up products by name, SKU or barcode ("search"): price, stock, cost, category',
    run: async p => R2(await db.query(`SELECT p.id, p.name, p.sku, p.barcode, p.price, p.cost, p.stock_qty, p.reorder_level, c.name category FROM products p LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.active = 1 AND (p.name LIKE ? OR p.sku LIKE ? OR p.barcode = ?) LIMIT ?`, [like(p), like(p), String(p.search || ''), lim(p, 10)])) },
  open_documents: { perm: 'purchasing|invoicing|sales', about: 'documents waiting: draft and unapproved purchase orders, draft invoices, open quotations',
    run: async () => ({ purchase_orders: R2(await db.query(`SELECT po.id, po.number, po.status, po.total, p.name supplier FROM purchase_orders po JOIN partners p ON p.id = po.supplier_id WHERE po.status IN ('draft','to_approve') ORDER BY po.id DESC LIMIT 15`)),
      draft_invoices: R2(await db.query(`SELECT i.id, i.kind, i.total, p.name partner FROM invoices i JOIN partners p ON p.id = i.partner_id WHERE i.status = 'draft' ORDER BY i.id DESC LIMIT 15`)),
      open_quotes: R2(await db.query(`SELECT s.id, s.number, s.status, s.total, p.name customer FROM sale_orders s JOIN partners p ON p.id = s.partner_id WHERE s.status IN ('quote','sent') ORDER BY s.id DESC LIMIT 15`).catch(() => [])) }) }
};

async function run(name, params, user) {
  const r = REPORTS[name]; if (!r) return `Unknown report "${name}"`;
  if (!auth.can(user, r.perm)) return `${user.name} does not have permission to see this (${r.perm.split('|')[0]}).`;
  return r.run(params || {});
}

module.exports = { REPORTS, run };
