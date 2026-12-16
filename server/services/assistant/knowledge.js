// What the assistant (Thuso) knows about S-ERP itself: the screens, how common jobs are done, the setup guide and the
// explanation notes under every field. Used to answer "how do I…" questions, with or without an AI model.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const M = require('../modules');

const modDesc = k => (M.MODULES.find(m => m.key === k) || {}).desc || '';

/** What each screen is for. Module screens reuse the module's own description. Keyed by the route without "?…". */
const ABOUT = {
  '#/': 'Home screen with a tile for every app you may use, and the setup banner for administrators.',
  '#/pos': 'The till. Open a cashier session, sell by scanning or tapping products, take cash / card / M-Pesa / EcoCash / account payments, print receipts, refund, and close the session with a cash-up.',
  '#/kitchen': 'Kitchen and bar display: orders sent from the restaurant and bar tills, marked preparing / ready / served.',
  '#/dashboard': "Today's sales, the last two weeks, what customers owe you (receivables), what you owe suppliers (payables), open till sessions, recons waiting and stock about to expire.",
  '#/products': 'Product list: add and edit products and services, prices, cost, VAT, barcode, category, reorder level, sold by weight, batches and expiry.',
  '#/inventory': 'Stock on hand and its value, stock counts and adjustments, opening stock, batches and expiry dates, stock movements.',
  '#/partners': 'Contacts: customers and suppliers, with phone, email, VAT number, credit limit and statements. "Receive payment" records money a customer paid.',
  '#/purchases': 'Purchase orders to suppliers: create, confirm (approval if above the limit), receive goods into stock, then turn into a supplier bill.',
  '#/purchase': 'One purchase order: lines, confirm, receive goods, make the supplier bill.',
  '#/invoices': 'Customer invoices and supplier bills: create, post to the books, record payments, print or email, see what is unpaid and overdue.',
  '#/invoice': 'One invoice or bill: lines, post, payments, print / email.',
  '#/accounting': 'Chart of accounts, journal entries, "Record expense" for money spent, account balances.',
  '#/reports': 'Reports: end-of-day sales, sales by product / category / cashier, profit and loss, balance sheet, VAT report, trial balance, ageing of debtors and creditors. Every table can be downloaded to Excel.',
  '#/sales': 'All till sales and cashier sessions, with receipts, refunds and session reports.',
  '#/recon': 'Daily sales recon: compare what each till should have (cash, card, mobile money) with what was counted and banked; approve or explain differences.',
  '#/hrm': 'Employees, departments, leave, allowances and deductions, payroll runs with Lesotho PAYE, payslips and payroll journals.',
  '#/employee': 'One employee: details, pay, leave and payslips.',
  '#/guide': 'Setup guide: an ordered checklist for your kinds of business. Most steps tick themselves when the data is there.',
  '#/settings': 'Settings: company details and logo, business types and modules, POS, payment methods, taxes, tills, restaurant floors, users and PINs, email, SMS, access and security, updates and backups, logs.',
  '#/approvals': 'Everything waiting for your approval: purchase orders, expense claims, journals and other documents routed by the organogram.',
  '#/finance': 'Finance centre: classified chart of accounts, cost centres, journals with approval, period lock, year-end close, TB / GL / income statement / balance sheet / cash flow / ratios, budgets.',
  '#/audit': 'Audit: sealed ledger and integrity checks, control-account recons, exception tests, Benford analysis, audit trail, auditor queries and the audit pack.',
  '#/internalaudit': 'Internal audit: risk-ranked audit universe, engagements, findings and action tracking.',
  '#/governance': 'Organisation: org units and positions (the organogram), delegations of authority that decide who approves what.',
  '#/myrole': 'Your positions in the organogram and what you may approve.',
  '#/policies': 'Company policies with versions, approval and staff acknowledgements.',
  '#/legal': 'Legal documents from Lesotho templates, the contract register and the compliance register.',
  '#/import': 'Import data from other systems or Excel: customers, suppliers, products, stock, opening balances, trial balance and more, with a dry run first.',
  '#/tax': 'Tax centre: VAT, PAYE, withholding and income tax returns and payments to RSL.',
  '#/lekuka': 'RSL Lekuka e-invoicing: activation, fiscal days and documents sent to RSL.',
  '#/activation': 'Activation of this S-ERP copy.',
  '#/smartel': 'Connection to the Smartel / MyWallet services.',
  '#/mywallet': 'My Wallet payments into the business.',
  '#/translations': 'Sesotho translations of screen texts.',
  '#/account': 'My account: change password and PIN, two-step sign-in, where I am signed in.',
  '#/calculator': 'Materials calculator: work out the materials, labour and hire for a customer requirement (wall, roof, catering, banner…) and make the quotation.',
  '#/quotes': modDesc('sales'), '#/quote': 'One quotation or sales order: lines, send, confirm, invoice.',
  '#/promotions': modDesc('promotions'), '#/bank': modDesc('bank'), '#/claims': modDesc('expenses'), '#/attendance': modDesc('attendance'),
  '#/mrp': modDesc('manufacturing'), '#/maintenance': modDesc('maintenance'), '#/property': modDesc('property'), '#/school': modDesc('school'),
  '#/sites': modDesc('sites'), '#/rooms': modDesc('rooms'), '#/farm': modDesc('farm'), '#/clinic': modDesc('patients'), '#/water': modDesc('water'),
  '#/assets': modDesc('assets'), '#/procurement': modDesc('procurement'), '#/paypartners': modDesc('paypartners'), '#/hire': modDesc('hire'),
  '#/fleet': modDesc('fleet'), '#/campaigns': modDesc('campaigns'), '#/recruitment': modDesc('recruitment'), '#/reminders': modDesc('reminders'),
  '#/pipeline': 'Sales pipeline: leads move from new to quoted to won or lost; win rate, lost reasons and sources.',
  '#/contracts': modDesc('contracts'), '#/projects': modDesc('projects'), '#/timesheets': 'My tasks and the hours I worked on projects.',
  '#/helpdesk': modDesc('helpdesk'), '#/rfqs': 'Requests for quotation to suppliers: ask several suppliers for prices and turn the best into a purchase order.',
  '#/locations': modDesc('locations'), '#/transfers': 'Stock transfers between branches, warehouses and vans: send, in transit, receive.',
  '#/butchery': modDesc('butchery'), '#/bar': modDesc('bar'), '#/vas': modDesc('vas'), '#/vehiclerequests': 'Ask for a pool vehicle and see your requests.',
  '#/assistant': 'Thuso, the S-ERP assistant: ask how to do things, get business insights and run everyday jobs.'
};

/** screen names when the screen list did not come from the browser (WhatsApp, scheduled jobs) */
const LABELS = { '#/': 'Home', '#/pos': 'Point of Sale', '#/dashboard': 'Dashboard', '#/products': 'Products', '#/inventory': 'Inventory', '#/partners': 'Contacts', '#/purchases': 'Purchasing',
  '#/invoices': 'Invoicing', '#/accounting': 'Accounting', '#/reports': 'Reports', '#/sales': 'Sales & Sessions', '#/recon': 'Sales Recon', '#/hrm': 'HR & Payroll', '#/guide': 'Setup guide',
  '#/settings': 'Settings', '#/approvals': 'Approvals', '#/finance': 'Finance centre', '#/import': 'Import data', '#/tax': 'Tax centre', '#/quotes': 'Quotations & orders', '#/calculator': 'Materials calculator',
  '#/promotions': 'Promotions', '#/bank': 'Bank & M-Pesa recon', '#/claims': 'Expense claims', '#/reminders': 'Payment reminders', '#/crm': 'CRM', '#/transfers': 'Stock transfers', '#/account': 'My account', '#/assistant': 'Assistant' };

/** Common jobs, step by step. `route` is where to start; `mods`/`perm` decide who sees the recipe. */
const RECIPES = [
  { k: 'sell at the till', words: 'sell sale till checkout cashier customer pay rekisa', route: '#/pos', perm: 'pos',
    steps: ['Open Point of Sale and choose your till.', 'Press "Open session" and type the float (opening cash).', 'Scan or tap products; change quantity or discount on the line if allowed.', 'Press pay, choose cash / card / M-Pesa / EcoCash (type the reference for card and mobile money) and finish. The receipt prints.'] },
  { k: 'close the till and cash up', words: 'close session cash up cashup end of day count drawer koala', route: '#/pos', perm: 'pos',
    steps: ['On the till press "Close session".', 'Count the cash in the drawer and type it; S-ERP shows what was expected and the difference.', 'Close. The session report prints and the day appears in Sales Recon for the manager.'] },
  { k: 'refund a sale', words: 'refund return money back customer returned goods', route: '#/pos', perm: 'pos.refund',
    steps: ['On the till open the recent orders and choose "Refund…" on the sale (or find it under Sales & Sessions).', 'Choose the lines and quantities to refund, or "Refund all".', 'Choose how the money goes back ("Refund via"). Stock comes back in automatically.'] },
  { k: 'add a product', words: 'new product item add price barcode stock item service', route: '#/products', perm: 'catalog',
    steps: ['Open Products and press "＋ New product".', 'Type the name, category, selling price (with VAT for shops), cost, VAT rate and barcode / SKU.', 'Set a reorder level so S-ERP warns you when stock is low. Save.', 'Many products? Use "⬆ Import" with an Excel or CSV file instead.'] },
  { k: 'change prices', words: 'price change increase update selling price markup', route: '#/products', perm: 'catalog',
    steps: ['Open Products, search for the product and open it.', 'Change the selling price and save – the tills use the new price straight away.', 'For specials or wholesale prices use Promotions & price lists instead of changing the normal price.'] },
  { k: 'order stock from a supplier', words: 'purchase order buy stock supplier order reorder restock', route: '#/purchases', perm: 'purchasing', mods: ['purchasing'],
    steps: ['Open Purchasing and press "＋ New purchase order".', 'Choose the supplier, add the products, quantities and cost prices.', 'Confirm it. Above the approval limit it waits in Approvals for a manager.', 'Send it to the supplier (print or email).'] },
  { k: 'receive stock', words: 'receive goods delivery stock arrived grn received supplier delivered', route: '#/purchases', perm: 'purchasing', mods: ['purchasing'],
    steps: ['Open the confirmed purchase order under Purchasing.', 'Press "Receive goods", check the quantities that arrived (and batch / expiry if asked) and press "Receive now".', 'Stock goes up and the cost is updated. Then make the supplier bill from the order.'] },
  { k: 'count stock', words: 'stock take stocktake count adjust shrinkage missing inventory count', route: '#/inventory', perm: 'inventory', mods: ['inventory'],
    steps: ['Open Inventory and start a stock count (or an adjustment for a few items).', 'Type what you counted for each product.', 'Post it: S-ERP books the difference (shrinkage or gain) and the stock value is corrected.'] },
  { k: 'invoice a customer', words: 'invoice bill customer account credit sale send invoice', route: '#/invoices?kind=customer_invoice', perm: 'invoicing',
    steps: ['Open Invoicing and press "＋ New invoice".', 'Choose the customer, add lines (products or services), check VAT and the due date.', 'Post it to put it in the books, then print or email it.'] },
  { k: 'record a customer payment', words: 'customer paid payment received receipt debtor pay account', route: '#/partners?type=customer', perm: 'invoicing',
    steps: ['Open the customer under Contacts (or the invoice under Invoicing).', 'Press "Receive payment", choose the method and amount; S-ERP applies it to the oldest invoices.', 'Print the receipt if the customer wants one.'] },
  { k: 'pay a supplier', words: 'pay supplier bill creditor payment out', route: '#/invoices?kind=supplier_bill', perm: 'invoicing',
    steps: ['Open Invoicing → supplier bills and open the bill.', 'Record the payment with the method and reference.', 'Supplier bills are usually made from the purchase order after the goods are received.'] },
  { k: 'record an expense', words: 'expense spend paid cost electricity rent fuel petty cash expense', route: '#/accounting', perm: 'accounting',
    steps: ['Open Accounting and press "＋ Record expense".', 'Choose the expense account (e.g. electricity, fuel), the amount, how it was paid and attach the slip.', 'Staff who paid from their own pocket use Expense claims instead.'] },
  { k: 'make a quotation', words: 'quote quotation estimate proforma price customer', route: '#/quotes', perm: 'sales', mods: ['sales'],
    steps: ['Open Quotations & orders and create a new quotation.', 'Choose the customer and add the lines; send it by email or print it.', 'When the customer accepts, confirm it and make the invoice from it. For building, catering or printing jobs the Materials calculator works out the quantities for you.'] },
  { k: 'add a staff member', words: 'user staff cashier login pin employee access role waiter', route: '#/settings?tab=users', perm: 'users',
    steps: ['Open Settings → Users and press "＋ New user".', 'Type the name, username, password and choose the role (cashier, waiter, bartender, manager, accountant…).', 'Give cashiers a 4–6 digit PIN for the till. Everyone gets their own login – never share the admin login.'] },
  { k: 'run payroll', words: 'payroll salaries wages payslip paye pay staff month end', route: '#/hrm', perm: 'payroll', mods: ['hrm'],
    steps: ['Open HR & Payroll and check the employees and their pay.', 'Press "＋ Run payroll" for the month; add once-off items (overtime, bonuses, deductions).', 'Check the payslips (PAYE is worked out for Lesotho), approve and post the payroll journal, then print or email payslips.'] },
  { k: 'see todays sales', words: 'sales today takings how much sold daily figures end of day', route: '#/dashboard', perm: 'dashboard',
    steps: ['The Dashboard shows today\'s sales and the last two weeks.', 'Reports → End of day gives the full day: payments, categories, top products and cashiers.'] },
  { k: 'see profit', words: 'profit loss income statement margin made money p&l', route: '#/reports', perm: 'reports',
    steps: ['Open Reports and choose Profit and loss for the period.', 'For gross profit per product use the sales reports (sales minus cost).'] },
  { k: 'vat return', words: 'vat return tax rsl output input file vat 15%', route: '#/tax', perm: 'accounting',
    steps: ['Open the Tax centre.', 'Choose the VAT period; S-ERP adds up output VAT on sales and input VAT on purchases.', 'Check, file with RSL and record the payment.'] },
  { k: 'bank reconciliation', words: 'bank statement reconcile mpesa ecocash statement match recon', route: '#/bank', perm: 'accounting', mods: ['bank'],
    steps: ['Download the statement as CSV from internet banking or the M-Pesa / EcoCash merchant portal.', 'Open Bank & M-Pesa recon and import the file.', 'Match each line to sales, invoices and payments; create entries for bank charges.'] },
  { k: 'remind customers who owe', words: 'remind overdue owe debtors arrears sms reminder collect', route: '#/reminders', perm: 'reminders', mods: ['reminders'],
    steps: ['Open Payment reminders: it lists everyone with overdue invoices.', 'Tick who to remind, choose SMS or email, check the message and send.', 'Switch on automatic reminders to send them N days after the due date. Thuso can also do this for you.'] },
  { k: 'import data from another system', words: 'import excel csv old system migrate move data upload opening balances', route: '#/import', perm: 'settings',
    steps: ['Open Import data and choose the kind of data.', 'Download the template, or use the export of your old program as it is – columns are matched automatically (Sesotho headings too).', 'Run the check (dry run), fix the rows with errors and import. Order: trial balance, customers and suppliers, products and stock, unpaid invoices and bills.'] },
  { k: 'back up the data', words: 'backup back up restore data safe copy flash', route: '#/settings?tab=updates', perm: 'settings',
    steps: ['Open Settings → Updates & backup and press "Back up now".', 'Copy the backup file to a flash drive or cloud folder at least weekly.', 'The office server and server edition also back up every day by themselves.'] },
  { k: 'switch on modules', words: 'module business type switch on enable app turn on off', route: '#/settings?tab=business', perm: 'settings',
    steps: ['Open Settings → Business & modules.', 'Tick every kind of business you run; their modules switch on.', 'Fine-tune the modules list and save. The home screen and the setup guide follow.'] },
  { k: 'transfer stock between branches', words: 'transfer branch warehouse van move stock', route: '#/transfers', perm: 'inventory', mods: ['locations'],
    steps: ['Open Stock transfers and create a transfer from one location to another.', 'Add the products and quantities and send it: stock goes "in transit".', 'The receiving branch opens it and presses receive.'] },
  { k: 'approve documents', words: 'approve approval waiting purchase order claim journal sign', route: '#/approvals', perm: 'dashboard',
    steps: ['Open Approvals: everything waiting for you is listed.', 'Open each one, check it and approve or reject with a note.'] },
  { k: 'two-step sign-in', words: 'two step 2fa totp code phone authenticator remote login security', route: '#/account', perm: '',
    steps: ['Open My account (click your name at the top).', 'Switch on two-step sign-in and scan the QR code with an authenticator app.', 'Managers, accountants and auditors need it when working away from the office.'] }
];

// ---- explanation notes under fields (public/js/help.js), read once ----
let HELP = null;
function helpNotes() {
  if (HELP) return HELP;
  HELP = [];
  try {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'public', 'js', 'help.js'), 'utf8').replace(/export const HELP\s*=/, 'HELP =').replace(/^export .*$/gm, '');
    const box = { HELP: null }; vm.runInNewContext(src, box, { timeout: 500 });
    for (const [ctx, fields] of Object.entries(box.HELP || {})) for (const [k, text] of Object.entries(fields || {})) if (typeof text === 'string') HELP.push({ ctx, field: k, text });
  } catch (_) { /* help notes are optional */ }
  return HELP;
}

const STOP = new Set('a an the to of in on at for and or i my we our me is are do does how what where can could would should please with from it this that be by you your'.split(' '));
const words = s => String(s || '').toLowerCase().replace(/[^a-z0-9%&À-ɏ ]+/g, ' ').split(/\s+/).filter(w => w.length > 1 && !STOP.has(w));
const stem = w => w.replace(/(ings?|ed|es|s)$/, '');
function score(qw, text, boost = 1) {
  const tw = new Set(words(text).map(stem)); let s = 0;
  for (const w of qw) if (tw.has(stem(w))) s += boost;
  return s;
}

/**
 * Search screens, recipes, setup steps and field notes for a question.
 * ctx = { user, can(perm), mods: [enabled], screens: [{href,label}] (what this user sees), guide }
 */
function search(query, ctx, limit = 6) {
  const qw = words(query);
  if (!qw.length) return [];
  const hits = [];
  const allowed = r => (!r.perm || ctx.can(r.perm)) && (!r.mods || r.mods.some(m => ctx.mods.includes(m)));
  for (const r of RECIPES) if (allowed(r)) {
    const s = score(qw, r.k, 3) + score(qw, r.words, 2) + score(qw, r.steps.join(' '), 0.3);
    if (s > 0) hits.push({ kind: 'howto', score: s, title: 'How to ' + r.k, route: r.route, steps: r.steps });
  }
  for (const sc of screens(ctx)) {
    const s = score(qw, sc.label, 3) + score(qw, sc.about, 1);
    if (s > 0) hits.push({ kind: 'screen', score: s, title: sc.label, route: sc.href, text: sc.about });
  }
  for (const st of (ctx.guide && ctx.guide.steps) || []) {
    const s = score(qw, st.title, 2) + score(qw, (st.why || '') + ' ' + (st.how || ''), 0.6);
    if (s > 0) hits.push({ kind: 'setup', score: s, title: 'Setup: ' + st.title + (st.done ? ' (done)' : ''), route: st.link, text: st.how, why: st.why });
  }
  for (const h of helpNotes()) {
    const s = score(qw, h.field.replace(/_/g, ' '), 1.5) + score(qw, h.text, 0.5);
    if (s >= 1.5) hits.push({ kind: 'field', score: s * 0.6, title: `Field "${h.field.replace(/_/g, ' ')}" (${h.ctx.replace(/_/g, ' ')})`, text: h.text });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}

/** the screens this user can open, with what each is for */
function screens(ctx) {
  const list = (ctx.screens && ctx.screens.length) ? ctx.screens : Object.keys(ABOUT).map(href => ({ href, label: LABELS[href] || href.slice(2).replace(/^\w/, c => c.toUpperCase()) }));
  const seen = new Set();
  return list.filter(s => { const k = s.href + '|' + s.label; if (seen.has(k)) return false; seen.add(k); return true; })
    .map(s => ({ href: s.href, label: s.label, about: ABOUT[String(s.href).split('?')[0]] || '' }));
}

module.exports = { ABOUT, LABELS, RECIPES, search, screens, helpNotes, words };
