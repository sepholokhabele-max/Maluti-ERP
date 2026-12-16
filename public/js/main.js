import { state, api, GET, POST, PUT, setToken, esc, $, $$, toast, err, can, hasMod, formHtml, readForm, ensureLogo, imageFileToDataUrl, closeModals } from './core.js';
import * as pos from './pos.js';
import * as kitchen from './kitchen.js';
import * as bo from './backoffice.js';
import * as biz from './business.js';
import * as settings from './settings.js';
import * as recon from './recon.js';
import * as crm from './crm.js';
import * as hr from './hrm.js';
import * as bu from './butchery.js';
import * as barm from './bar.js';
import * as guide from './guide.js';
import * as salesm from './sales.js';
import * as fin from './finance.js';
import * as att from './attendance.js';
import * as locm from './locations.js';
import * as mrpm from './mrp.js';
import * as ops from './ops.js';
import * as svc from './svc.js';
import * as grow from './growth.js';
import * as rent from './rent.js';
import * as schoolui from './schoolui.js';
import * as sitesui from './sitesui.js';
import * as remindui from './remindui.js';
import * as roomsui from './roomsui.js';
import * as fleetui from './fleetui.js';
import * as hireui from './hireui.js';
import * as clinicui from './clinicui.js';
import * as waterui from './waterui.js';
import * as ppui from './paypartnersui.js';
import * as procui from './procurementui.js';
import * as assetui from './assetsui.js';
import * as fleetplus from './fleetplusui.js';
import * as finui from './financeui.js';
import * as audui from './auditui.js';
import * as iaui from './iaui.js';
import * as govui from './governanceui.js';
import * as polui from './policiesui.js';
import * as legalui from './legalui.js';
import * as importer from './importer.js';
import * as farmui from './farmui.js';
import * as campaignui from './campaignui.js';
import * as recruitui from './recruitui.js';
import * as welcome from './welcome.js';
import * as actui from './activationui.js';
import * as smui from './smartelui.js';
import * as taxui from './taxui.js';
import * as thuso from './assistant.js';
import { LANGS, lang, setLang } from './i18n.js';
import { startTranslator } from './i18n_dom.js';
import * as trui from './translateui.js';
import { workbook, tablesToSheets, download } from './xlsx.js';

const APPS = [
  { href: '#/pos', label: 'Point of Sale', ico: '🛒', color: '#ea580c', perm: 'pos', mod: 'pos' },
  { href: '#/kitchen', label: 'Kitchen / Bar Display', ico: '👨‍🍳', color: '#dc2626', perm: 'kitchen', mod: 'restaurant' },
  { href: '#/dashboard', label: 'Dashboard', ico: '📊', color: '#4f46e5', perm: 'dashboard' },
  { href: '#/assistant', label: 'Thuso – assistant', ico: '✦', color: '#3f3d9e' },
  { href: '#/products', label: 'Products', ico: '📦', color: '#0891b2', perm: 'catalog' },
  { href: '#/inventory', label: 'Inventory', ico: '🏷️', color: '#0d9488', perm: 'inventory', mod: 'inventory' },
  { href: '#/crm', label: 'CRM', ico: '🤝', color: '#2563eb', perm: 'crm', mod: 'crm' },
  { href: '#/partners?type=supplier', label: 'Contacts', ico: '👥', color: '#0369a1', perm: 'partners' },
  { href: '#/purchases', label: 'Purchasing', ico: '🚚', color: '#7c3aed', perm: 'purchasing', mod: 'purchasing' },
  { href: '#/invoices?kind=customer_invoice', label: 'Invoicing', ico: '🧾', color: '#c026d3', perm: 'invoicing' },
  { href: '#/accounting', label: 'Accounting', ico: '📒', color: '#16a34a', perm: 'accounting' },
  { href: '#/reports', label: 'Reports', ico: '📈', color: '#ca8a04', perm: 'reports' },
  { href: '#/sales', label: 'Sales & Sessions', ico: '💳', color: '#db2777', perm: 'reports', mod: 'pos' },
  { href: '#/recon', label: 'Sales Recon', ico: '⚖️', color: '#0f766e', perm: 'recon', mod: 'pos' },
  { href: '#/hrm', label: 'HR & Payroll', ico: '🧑‍💼', color: '#9333ea', perm: 'hrm', hrm: 1, mod: 'hrm' },
  { href: '#/butchery', label: 'Butchery', ico: '🥩', color: '#b91c1c', perm: 'inventory', butchery: 1, mod: 'butchery' },
  { href: '#/bar', label: 'Bar stock', ico: '🍸', color: '#a16207', perm: 'inventory', mod: 'bar' },
  { href: '#/vas', label: 'VAS (Airtime / Power)', ico: '⚡', color: '#f59e0b', perm: 'vas', mod: 'vas' },
  { href: '#/quotes', label: 'Quotations & orders', ico: '📝', color: '#2563eb', perm: 'sales', mod: 'sales' },
  { href: '#/calculator', label: 'Materials calculator', ico: '🧮', color: '#0d9488', perm: 'sales', mod: 'sales' },
  { href: '#/promotions', label: 'Promotions', ico: '🏷️', color: '#d97706', perm: 'catalog', mod: 'promotions' },
  { href: '#/bank', label: 'Bank & M-Pesa recon', ico: '🏦', color: '#0e7490', perm: 'accounting', mod: 'bank' },
  { href: '#/claims', label: 'Expense claims', ico: '🧾', color: '#be123c', perm: 'dashboard', mod: 'expenses' },
  { href: '#/approvals', label: () => state.myGov ? `Approvals (${state.myGov})` : 'Approvals', ico: '✅', color: '#15803d', perm: 'dashboard', mod: ['purchasing', 'expenses'], orGov: 1 },
  { href: '#/attendance', label: 'Attendance', ico: '🕐', color: '#7c3aed', perm: 'attendance', mod: 'attendance' },
  { href: '#/mrp', label: 'Manufacturing', ico: '🏭', color: '#b45309', perm: 'inventory', mod: 'manufacturing' },
  { href: '#/maintenance', label: 'Maintenance', ico: '⚙️', color: '#57534e', mod: 'maintenance' },
  { href: '#/property', label: 'Property & rent', ico: '🏢', color: '#0f766e', perm: 'property', mod: 'property' },
  { href: '#/school', label: 'School fees', ico: '🎓', color: '#1d4ed8', perm: 'school', mod: 'school' },
  { href: '#/sites', label: 'Sites & shifts', ico: '🛡️', color: '#334155', perm: 'sites', mod: 'sites' },
  { href: '#/rooms', label: 'Rooms & bookings', ico: '🛏️', color: '#9d174d', perm: 'rooms', mod: 'rooms' },
  { href: '#/farm', label: 'Farm', ico: '🌾', color: '#4d7c0f', perm: 'farm', mod: 'farm' },
  { href: '#/clinic', label: 'Patients & dispensing', ico: '🩺', color: '#0e7490', perm: 'patients', mod: 'patients' },
  { href: '#/water', label: 'Water utility', ico: '💧', color: '#0369a1', perm: 'water', mod: 'water' },
  { href: '#/water', label: 'Meter reading', ico: '📋', color: '#0369a1', perm: 'water.read', noperm: 'water', mod: 'water' },
  { href: '#/finance', label: 'Finance centre', ico: '📒', color: '#1d4ed8', perm: 'accounting' },
  { href: '#/finance', label: 'Books (read-only)', ico: '📒', color: '#1d4ed8', perm: 'accounting.view', noperm: 'accounting' },
  { href: '#/audit', label: 'Audit', ico: '🔍', color: '#7f1d1d', perm: 'audit' },
  { href: '#/internalaudit', label: 'Internal audit', ico: '🛡️', color: '#334155', perm: 'internal_audit' },
  { href: '#/myqueries', label: 'Audit queries for me', ico: '❓', color: '#7f1d1d', queries: 1 },
  { href: '#/myactions', label: 'My audit actions', ico: '✅', color: '#334155', actions: 1 },
  { href: '#/governance', label: 'Organisation', ico: '🏛️', color: '#0f172a', perm: 'governance' },
  { href: '#/myrole', label: 'My role', ico: '🧭', color: '#0f172a', mypos: 1 },
  { href: '#/policies', label: () => state.unreadPol ? `Policies (${state.unreadPol} to read)` : 'Policies', ico: '📜', color: '#57534e' },
  { href: '#/legal', label: 'Legal', ico: '⚖️', color: '#44403c', perm: 'legal' },
  { href: '#/assets', label: 'Asset register', ico: '🏷️', color: '#b45309', perm: 'assets', mod: 'assets' },
  { href: '#/vehiclerequests', label: 'Ask for a vehicle', ico: '🚗', color: '#0f766e', mod: 'fleet', noperm: 'fleet' },
  { href: '#/procurement', label: 'e-Procurement', ico: '📑', color: '#6d28d9', perm: 'procurement', mod: 'procurement' },
  { href: '#/procurement?tab=my', label: 'My tender evaluations', ico: '📑', color: '#6d28d9', evals: 1 },
  { href: '#/paypartners', label: 'Payment partners', ico: '🤝', color: '#15803d', perm: 'paypartners', mod: 'paypartners' },
  { href: '#/hire', label: 'Equipment & party hire', ico: '⛺', color: '#a16207', perm: 'hire', mod: 'hire' },
  { href: '#/fleet', label: 'Fleet & trips', ico: '🚚', color: '#365314', perm: 'fleet', mod: 'fleet' },
  { href: '#/campaigns', label: 'SMS & email campaigns', ico: '📣', color: '#c026d3', perm: 'campaigns', mod: 'campaigns' },
  { href: '#/recruitment', label: 'Recruitment & appraisals', ico: '🧑‍🎓', color: '#7e22ce', perm: 'hrm', mod: 'recruitment' },
  { href: '#/reminders', label: 'Payment reminders', ico: '📱', color: '#b91c1c', perm: 'reminders', mod: 'reminders' },
  { href: '#/pipeline', label: 'Sales pipeline', ico: '🎯', color: '#be185d', perm: 'crm', mod: 'crm' },
  { href: '#/contracts', label: 'Contracts & repeat invoices', ico: '🔁', color: '#0369a1', perm: 'invoicing', mod: 'contracts' },
  { href: '#/projects', label: 'Projects', ico: '📋', color: '#0f766e', perm: 'projects', mod: 'projects' },
  { href: '#/timesheets', label: 'My tasks & hours', ico: '🕒', color: '#4338ca', mod: 'projects' },
  { href: '#/helpdesk', label: 'Helpdesk & repairs', ico: '🛠️', color: '#c2410c', perm: 'helpdesk', mod: 'helpdesk' },
  { href: '#/rfqs', label: 'Supplier price requests', ico: '📨', color: '#6d28d9', perm: 'purchasing', mod: 'purchasing' },
  { href: '#/locations', label: 'Branches & warehouses', ico: '🏬', color: '#0369a1', perm: 'inventory', mod: 'locations' },
  { href: '#/transfers', label: 'Stock transfers', ico: '🔁', color: '#0891b2', perm: 'inventory', mod: 'locations' },
  { href: '#/activation', label: 'Activation', ico: '🪪', color: '#0e7490', perm: 'settings' },
  { href: '#/tax', label: 'Tax centre (VAT, PAYE, income tax – RSL)', ico: '🧾', color: '#9a3412', perm: 'accounting' },
  { href: '#/lekuka', label: 'Lekuka e-invoicing (RSL)', ico: '🧾', color: '#065f46', perm: 'accounting' },
  { href: '#/smartel', label: 'Smartel connection (MyWallet services)', ico: '🔗', color: '#047857', perm: 'settings' },
  { href: '#/mywallet', label: 'My Wallet payments', ico: '📲', color: '#0f766e', perm: 'settings' },
  { href: '#/translations', label: 'Translations (Sesotho)', ico: '🗣️', color: '#15803d', perm: 'settings' },
  { href: '#/import', label: 'Import data', ico: '⬆️', color: '#0f766e', perm: 'settings' },
  { href: '#/guide', label: 'Setup guide', ico: '🧭', color: '#0d9488', perm: 'settings' },
  { href: '#/settings', label: 'Settings', ico: '⚙️', color: '#475569', perm: 'settings' }
];

const NAV = [
  ['#/dashboard', 'Dashboard', 'dashboard'], ['#/pos', 'POS', 'pos', 'pos'], ['#/products', 'Products', 'catalog'], ['#/inventory', 'Inventory', 'inventory', 'inventory'],
  ['#/locations', 'Branches', 'inventory', 'locations'], ['#/mrp', 'Manufacturing', 'inventory', 'manufacturing'], ['#/property', 'Property', 'property', 'property'], ['#/school', 'School', 'school', 'school'], ['#/sites', 'Sites', 'sites', 'sites'], ['#/rooms', 'Rooms', 'rooms', 'rooms'], ['#/fleet', 'Fleet', 'fleet', 'fleet'], ['#/hire', 'Hire', 'hire', 'hire'], ['#/water', 'Water', 'water', 'water'], ['#/paypartners', 'Pay partners', 'paypartners', 'paypartners'], ['#/procurement', 'Procurement', 'procurement', 'procurement'], ['#/assets', 'Assets', 'assets', 'assets'], ['#/finance', 'Finance', 'accounting'], ['#/audit', 'Audit', 'audit'], ['#/internalaudit', 'Internal audit', 'internal_audit'], ['#/clinic', 'Patients', 'patients', 'patients'], ['#/farm', 'Farm', 'farm', 'farm'], ['#/projects', 'Projects', 'projects', 'projects'], ['#/helpdesk', 'Helpdesk', 'helpdesk', 'helpdesk'], ['#/maintenance', 'Maintenance', 'maintenance', 'maintenance'],
  ['#/crm', 'CRM', 'crm', 'crm'], ['#/partners?type=customer', 'Contacts', 'partners'], ['#/purchases', 'Purchasing', 'purchasing', 'purchasing'], ['#/quotes', 'Sales', 'sales', 'sales'], ['#/invoices?kind=customer_invoice', 'Invoicing', 'invoicing'],
  ['#/governance', 'Organisation', 'governance'], ['#/legal', 'Legal', 'legal'], ['#/accounting', 'Accounting', 'accounting'], ['#/recon', 'Recon', 'recon', 'pos'], ['#/hrm', 'HR', 'hrm', 'hrm'], ['#/butchery', 'Butchery', 'inventory', 'butchery'], ['#/bar', 'Bar', 'inventory', 'bar'], ['#/reports', 'Reports', 'reports'], ['#/settings', 'Settings', 'settings']
];

function shell(html) {
  const h = location.hash.split('?')[0];
  const initials = (state.user.name || '?').split(' ').map(s => s[0]).join('').slice(0, 2).toUpperCase();
  $('#app').innerHTML = `
  <div class="topbar">
    <a class="brand" href="#/">${state.logo ? `<span class="brand-logo"><img src="${state.logo}" alt=""></span>` : '<span class="home-ico">▦</span>'} ${esc(state.company.name || 'S-ERP')}</a>
    <nav>${NAV.filter(n => can(n[2]) && (!n[3] || hasMod(n[3])) && (n[2] !== 'hrm' || (state.hrm && state.hrm.enabled)) && (n[0] !== '#/butchery' || (state.butchery && state.butchery.enabled))).map(n => `<a href="${n[0]}" class="${h === n[0].split('?')[0] ? 'active' : ''}">${n[1]}</a>`).join('')}</nav>
    <div class="user"><select id="lang" class="lang-sel" title="Language of the help notes / Puo ea litaelo">${LANGS.map(([k, l]) => `<option value="${k}" ${lang() === k ? 'selected' : ''}>${k === 'both' ? 'EN + ST' : k.toUpperCase()}</option>`).join('')}</select><a href="#/account" style="color:inherit;text-decoration:none" title="My account – password, two-step sign-in, where I am signed in">${esc(state.user.name)}</a><a class="avatar" href="#/account" style="text-decoration:none" title="${esc(state.user.role)} · my account">${initials}</a>
      <button class="icon-btn" style="color:#fff" id="logout" title="Log out">⏻</button></div>
  </div>
  ${actui.banner(state.activation, can('settings'))}
  <div id="view">${html || ''}</div>`;
  $('#logout').onclick = logout;
  thuso.mountWidget();
  $('#lang').onchange = e => { setLang(e.target.value); route(); };
  return $('#view');
}

async function logout() {
  try { await POST('/logout'); } catch (_) {}
  setToken(null); state.user = null; location.hash = '#/login';
}

const visibleApps = () => APPS.filter(a => (a.orGov && state.myGov) || (!a.mypos || state.myPos) && (!a.queries || state.myQueries) && (!a.actions || state.myActions) && (!a.evals || state.myEvals) && (!a.perm || can(a.perm)) && (!a.noperm || !can(a.noperm)) && (!a.mod || hasMod(a.mod)) && (!a.hrm || (state.hrm && state.hrm.enabled) || can('settings')) && (!a.butchery || (state.butchery && state.butchery.enabled) || can('settings')));
thuso.setScreens(() => visibleApps().map(a => ({ href: a.href, label: typeof a.label === 'function' ? a.label() : a.label })));

function home(view) {
  const apps = visibleApps();
  view.innerHTML = `<div class="home"><h1>Welcome, ${esc(state.user.name.split(' ')[0])}</h1>
    <div class="sub">${esc(state.company.name || '')} · ${new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
    <div id="guideBanner"></div>
    <div class="tiles">${apps.map(a => `<a class="tile" href="${a.href}"><div class="ico" style="background:${a.color}">${a.ico}</div><span>${esc(typeof a.label === 'function' ? a.label() : a.label)}</span></a>`).join('')}</div></div>`;
  if (can('settings')) GET('/setup-guide').then(g => {
    const el = $('#guideBanner'); if (!el || g.dismissed || g.complete) return;
    const next = g.steps.find(x => !x.done && !x.optional);
    el.innerHTML = `<a class="guide-banner" href="#/guide"><span class="gb-ico">🧭</span><span style="flex:1"><b>Finish setting up your business – ${g.done} of ${g.total} steps done</b><br>
      <small>Next: ${esc(next ? next.title : '')}</small></span><span class="gb-bar"><span style="width:${Math.round(g.done / g.total * 100)}%"></span></span><span class="btn btn-primary btn-sm">Continue →</span></a>`;
  }).catch(() => {});
  setTimeout(() => { if (location.hash === '' || location.hash === '#/') welcome.tour(); }, 900);
}

// ---------------- auth screens ----------------
async function loginScreen() {
  const [users, where] = await Promise.all([GET('/pin-users').catch(() => []), GET('/where').catch(() => ({ office: true }))]);
  let mode = users.length ? 'pin' : 'pwd', sel = null, pin = '';
  const render = () => {
    $('#app').innerHTML = `<div class="auth"><div class="auth-card">
      ${state.logo ? `<img class="auth-logo" src="${state.logo}" alt="">` : '<div class="logo">S</div>'}<h1>${esc(state.company.name || 'S-ERP')}</h1><div class="sub">Sign in to continue</div>
      ${where.office ? `<div class="tabs"><a data-m="pin" class="${mode === 'pin' ? 'active' : ''}">Staff PIN</a><a data-m="pwd" class="${mode === 'pwd' ? 'active' : ''}">Username & password</a></div>`
        : '<p class="muted" style="font-size:13px;margin:4px 0 12px">🔒 You are connecting from outside the office. Sign in with your username and password; you may be asked for a code from your phone.</p>'}
      ${mode === 'pin' ? `
        ${users.length ? `<div class="pin-users">${users.map(u => `<div class="pin-user ${sel === u.id ? 'sel' : ''}" data-u="${u.id}"><b>${esc(u.name)}</b><small>${esc(u.role)}</small></div>`).join('')}</div>` : '<p class="muted">No staff have a PIN yet. Use username & password.</p>'}
        ${sel ? `<input id="pin" type="password" readonly value="${'•'.repeat(pin.length)}" style="text-align:center;font-size:22px;letter-spacing:6px;margin-bottom:10px">
        <div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 'C', 0, '→'].map(k => `<button data-k="${k}">${k}</button>`).join('')}</div>` : ''}
      ` : `
        <form id="lf"><label class="field"><span>Username <small class="muted">(owner: or your My Wallet agent number)</small></span><input name="username" autocomplete="username" required></label>
        <label class="field" style="margin-top:10px"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
        <div class="wz-err" id="caps" style="display:none;margin-top:6px">⇪ Caps Lock is on</div>
        <button class="btn btn-primary btn-block btn-lg" style="margin-top:16px">Sign in</button>
        <details style="margin-top:12px"><summary class="muted" style="cursor:pointer">Forgot your password? / U lebetse phasewete?</summary><p class="muted" style="font-size:13px">Staff: ask the owner or manager to set a new one under Settings → Users. Owner: another administrator can reset it; if you are the only administrator, contact your S-ERP / My Wallet support.</p></details></form>`}
      ${users.length ? '<button class="btn btn-block" id="clockBtn" style="margin-top:16px">🕐 Clock in / out (start or end your shift)</button>' : ''}
    </div></div>`;
    const cb = $('#clockBtn'); if (cb) cb.onclick = () => { document.onkeydown = null; att.clockDialog(users); };
    $$('[data-m]').forEach(a => a.onclick = () => { mode = a.dataset.m; render(); });
    $$('[data-u]').forEach(a => a.onclick = () => { sel = Number(a.dataset.u); pin = ''; render(); });
    $$('[data-k]').forEach(b => b.onclick = () => keyPress(b.dataset.k));
    const lf = $('#lf');
    if (lf) lf.password.addEventListener('keyup', e => { const c = e.getModifierState && e.getModifierState('CapsLock'); $('#caps').style.display = c ? 'block' : 'none'; });
    if (lf) lf.onsubmit = async e => {
      e.preventDefault();
      try { const r = await POST('/login', { username: lf.username.value, password: lf.password.value }); if (r.two_factor) secondStep(r); else afterLogin(r); } catch (e2) { err(e2); }
    };
  };
  const keyPress = async k => {
    if (k === 'C') pin = ''; else if (k === '→') { try { afterLogin(await POST('/pin-login', { user_id: sel, pin })); } catch (e) { err(e); pin = ''; } }
    else if (pin.length < 6) pin += k;
    const el = $('#pin'); if (el) el.value = '•'.repeat(pin.length);
  };
  document.onkeydown = e => { if (mode === 'pin' && sel && /^[0-9]$/.test(e.key)) keyPress(e.key); else if (mode === 'pin' && sel && e.key === 'Enter') keyPress('→'); else if (mode === 'pin' && sel && e.key === 'Backspace') { pin = pin.slice(0, -1); const el = $('#pin'); if (el) el.value = '•'.repeat(pin.length); } };
  render();
}

/** password was right; now the code from the authenticator app (or setting it up the first time) */
async function secondStep(r) {
  const card = $('.auth-card');
  const enrol = r.two_factor === 'enrol';
  card.innerHTML = `<div class="logo">🔐</div><h1>${enrol ? 'Set up two-step sign-in' : 'Enter your code'}</h1>
    <div class="sub">${enrol ? `${esc(r.name)}, your role needs a code from your phone when you sign in from here. It takes a minute, once.` : `Open the authenticator app on your phone and type the 6-digit code for S-ERP.`}</div>
    <form id="cf">${enrol ? (await import('./accountui.js')).enrolHtml(r) : '<label class="field"><span>6-digit code</span><input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" style="font-size:24px;letter-spacing:8px;text-align:center"></label>'}
      <button class="btn btn-primary btn-block btn-lg" style="margin-top:14px">${enrol ? 'Switch on and sign in' : 'Sign in'}</button></form>
    <button class="btn btn-block" id="back" style="margin-top:10px">Back</button>
    <p class="muted" style="font-size:12px;margin-top:12px">Lost your phone? Ask an administrator to reset your two-step sign-in.</p>`;
  if (enrol) card.style.maxWidth = '640px';
  $('#code').focus();
  $('#back').onclick = () => loginScreen();
  $('#cf').onsubmit = async e => { e.preventDefault(); try { afterLogin(await POST('/login/code', { ticket: r.ticket, code: $('#code').value })); } catch (e2) { err(e2); $('#code').select(); } };
}

function afterLogin(r) {
  document.onkeydown = null;
  setToken(r.token); state.user = r.user;
  const role = r.user.role;
  const target = role === 'kitchen' ? '#/kitchen' : ['cashier', 'waiter', 'bartender'].includes(role) ? '#/pos' : '#/';
  if (location.hash === target) route(); else location.hash = target; // hashchange triggers route()
}



// ---------------- router ----------------
const ROUTES = {
  '#/': v => home(v),
  '#/dashboard': bo.dashboard,
  '#/products': bo.products,
  '#/inventory': bo.inventory,
  '#/partners': bo.partners,
  '#/purchases': biz.purchases,
  '#/purchase': biz.purchaseForm,
  '#/invoices': biz.invoices,
  '#/invoice': biz.invoiceForm,
  '#/accounting': biz.accounting,
  '#/reports': biz.reports,
  '#/sales': bo.sales,
  '#/vas': bo.vas,
  '#/settings': settings.settings,
  '#/recon': (v, a) => a[0] ? recon.reconDetail(v, a) : recon.reconList(v),
  '#/crm': crm.crm,
  '#/customer': crm.customer360,
  '#/hrm': hr.hrm,
  '#/employee': hr.employee,
  '#/payrun': hr.payrun,
  '#/butchery': bu.butchery,
  '#/guide': guide.guidePage,
  '#/quotes': salesm.quotes,
  '#/quote': salesm.quoteForm,
  '#/promotions': salesm.promotions,
  '#/bank': fin.bank,
  '#/claims': fin.claims,
  '#/approvals': fin.approvals,
  '#/attendance': att.attendance,
  '#/locations': locm.locations,
  '#/transfers': locm.transfers,
  '#/transfer': locm.transferForm,
  '#/mrp': mrpm.mrp,
  '#/bom': mrpm.bomForm,
  '#/wo': mrpm.woForm,
  '#/maintenance': ops.maintenance,
  '#/mr': ops.mrForm,
  '#/rfqs': ops.rfqs,
  '#/rfq': ops.rfqForm,
  '#/projects': svc.projects,
  '#/project': svc.projectForm,
  '#/timesheets': svc.timesheets,
  '#/helpdesk': svc.helpdesk,
  '#/ticket': svc.ticketForm,
  '#/property': rent.property,
  '#/building': rent.building,
  '#/lease': rent.leaseForm,
  '#/school': schoolui.school,
  '#/learner': schoolui.learner,
  '#/sites': sitesui.sites,
  '#/site': sitesui.siteForm,
  '#/reminders': remindui.reminders,
  '#/rooms': roomsui.rooms,
  '#/booking': roomsui.booking,
  '#/fleet': fleetui.fleet,
  '#/vehicle': fleetui.vehicle,
  '#/hire': hireui.hire,
  '#/water': waterui.water,
  '#/paypartners': ppui.paypartners,
  '#/procurement': procui.procurement,
  '#/assets': assetui.assets,
  '#/finance': finui.finance,
  '#/audit': audui.audit,
  '#/myqueries': audui.myQueries,
  '#/internalaudit': iaui.internalAudit,
  '#/iaeng': iaui.iaEngagement,
  '#/myactions': iaui.myActions,
  '#/governance': govui.governance,
  '#/myrole': govui.myRole,
  '#/account': async v => (await import('./accountui.js')).account(v),
  '#/policies': polui.policies,
  '#/legal': legalui.legal,
  '#/asset': assetui.asset,
  '#/assetcount': assetui.assetCount,
  '#/vehiclerequests': fleetplus.myVehicleRequests,
  '#/tender': procui.tender,
  '#/wateraccount': waterui.waterAccount,
  '#/import': importer.importer,
  '#/activation': actui.activationPage,
  '#/smartel': smui.smartelPage,
  '#/mywallet': async v => (await import('./mywalletui.js')).myWalletPage(v),
  '#/calculator': async (v, a) => (await import('./calcui.js')).calculator(v, a),
  '#/tax': taxui.taxPage,
  '#/lekuka': async v => (await import('./lekukaui.js')).lekukaPage(v),
  '#/translations': trui.translationsPage,
  '#/taxreturn': taxui.taxReturn,
  '#/farm': farmui.farm,
  '#/campaigns': campaignui.campaigns,
  '#/campaign': campaignui.campaign,
  '#/recruitment': recruitui.recruitment,
  '#/opening': recruitui.opening,
  '#/applicant': recruitui.applicant,
  '#/appraisal': recruitui.appraisal,
  '#/farmgroup': farmui.farmGroup,
  '#/animal': farmui.animal,
  '#/season': farmui.season,
  '#/clinic': clinicui.clinic,
  '#/patient': clinicui.patient,
  '#/visit': clinicui.visit,
  '#/hireorder': hireui.hireOrder,
  '#/pipeline': grow.pipeline,
  '#/lead': grow.leadForm,
  '#/contracts': grow.contracts,
  '#/contract': grow.contractForm,
  '#/bar': barm.bar,
  '#/assistant': thuso.assistantPage
};

let routeSeq = 0;
export async function route() {
  const seq = ++routeSeq;
  document.onkeydown = null;
  try {
    state.status = await fetch('/api/status').then(r => r.json());
  } catch (e) {
    // no connection: a till that was used on this device keeps selling offline
    const OFF = await import('./offline.js'); const t = await OFF.lastTill().catch(() => null);
    if (t && t.till && state.token) {
      state.user = state.user || t.me.user; state.company = t.me.company || {}; state.logo = t.me.logo || null;
      const want = (location.hash.match(/^#\/pos\/(\d+)/) || [])[1];
      return pos.start(want && (await OFF.loadTill(want)) ? want : t.me.last_terminal);
    }
    $('#app').innerHTML = `<div class="auth"><div class="auth-card"><h1>Server not reachable</h1><p class="muted">${esc(e.message)}</p><button class="btn btn-primary" onclick="location.reload()">Retry</button></div></div>`; return; }
  if (!state.status.connected || !state.status.initialised) return welcome.firstRun();
  state.company = await GET('/company').catch(() => ({}));
  await ensureLogo();
  document.title = (state.company.name || 'S-ERP') + ' · ERP';
  if (!state.token) return loginScreen();
  if (!state.user) {
    try { state.user = await GET('/me'); } catch (_) { setToken(null); return loginScreen(); }
  }
  state.hrm = can('hrm') ? await GET('/hrm/status').catch(() => null) : null;
  state.butchery = await GET('/butchery/status').catch(() => null);
  state.biz = await GET('/business').catch(() => null);
  // staff on a tender evaluation committee get a tile to their evaluations
  // open audit queries and internal-audit actions assigned to this person get a tile on the home screen
  [state.myQueries, state.myActions] = await Promise.all([GET('/audit/queries?status=open').then(r => r.filter(q => q.assigned_to === state.user.id).length).catch(() => 0),
    GET('/ia/actions?mine=1').then(r => r.filter(a => !['verified', 'not_implemented'].includes(a.status) && a.owner_user_id === state.user.id).length).catch(() => 0)]);
  if (!window.__legalBtn) { window.__legalBtn = 1; document.addEventListener('click', e => { const b = e.target.closest('[data-legal]'); if (!b) return; const [template_key, entity_id] = b.dataset.legal.split('|'); legalui.newDocument({ template_key, entity_id: Number(entity_id) }, id => { location.hash = '#/legal/' + id; }); }); }
  [state.myGov, state.unreadPol, state.myPos] = await Promise.all([GET('/gov/inbox').then(r => r.length).catch(() => 0), GET('/policies/unread').then(r => r.length).catch(() => 0), GET('/gov/me').then(r => r.positions.length).catch(() => 0)]);
  state.myEvals = !can('procurement') && (state.biz && (state.biz.modules || []).includes('procurement')) ? (await GET('/procurement/my').catch(() => [])).length : 0;
  state.locations = null;
  state.activation = await GET('/activation').catch(() => null);
  if (seq !== routeSeq) return; // a newer navigation started while we were loading
  const [path] = location.hash.split('?');
  if (path === '#/login') { location.hash = '#/'; return; }
  if (path === '#/pos' || path.startsWith('#/pos/')) return pos.start(path.split('/')[2]);
  if (path === '#/kitchen') return kitchen.start();
  if (state.user.role === 'kitchen') { location.hash = '#/kitchen'; return; }
  const fn = ROUTES[path] || ROUTES['#/' + path.split('/')[1]] || ROUTES['#/'];
  const view = shell('<div class="page"><div class="muted">Loading…</div></div>');
  try { await fn(view, path.split('/').slice(2)); } catch (e) { view.innerHTML = `<div class="page"><div class="empty">${esc(e.message)}</div></div>`; }
}

// "⬇ Excel" on every screen that shows a table: each visible table becomes a sheet
function ensureExcel() {
  const pg = document.querySelector('#app .page'); if (!pg) return;
  const acts = pg.querySelector('.page-actions'); if (!acts || acts.querySelector('[data-xlsx]')) return;
  if (![...pg.querySelectorAll('table')].some(t => t.rows.length > 1)) return;
  const b = document.createElement('button'); b.className = 'btn'; b.dataset.xlsx = '1'; b.title = 'Download the tables on this screen as an Excel file'; b.textContent = '⬇ Excel';
  b.onclick = () => {
    const title = (pg.querySelector('.page-title h2') || {}).textContent || 'S-ERP';
    const sheets = tablesToSheets(pg, title.slice(0, 28));
    if (!sheets.length) return toast('Nothing to export on this screen', 'err');
    const tab = (pg.querySelector('.tabs a.active') || {}).textContent;
    download(workbook(sheets), `${(title + (tab ? ' - ' + tab : '')).replace(/[\\/:*?"<>|]+/g, '-').trim()} ${new Date().toISOString().slice(0, 10)}.xlsx`);
  };
  acts.prepend(b);
}
// "⬆ Import" on each module's main screen, opening the importer for what that screen holds
function ensureImport() {
  const pg = document.querySelector('#app .page'); if (!pg) return;
  const acts = pg.querySelector('.page-actions'); if (!acts || acts.querySelector('[data-imp]')) return;
  const k = importer.ROUTE_KINDS[location.hash.split('?')[0]]; if (!k) return;
  const kind = importer.KINDS.find(x => x.key === k); if (!kind || !can(kind.perm) || (kind.mod && !hasMod(kind.mod))) return;
  const a = document.createElement('a'); a.className = 'btn'; a.dataset.imp = '1'; a.href = '#/import?kind=' + k; a.textContent = '⬆ Import'; a.title = 'Bring in data from another program or Excel';
  acts.prepend(a);
}
let xlTimer; new MutationObserver(() => { clearTimeout(xlTimer); xlTimer = setTimeout(() => { ensureExcel(); ensureImport(); }, 150); }).observe(document.getElementById('app'), { childList: true, subtree: true });

window.addEventListener('hashchange', () => { closeModals(); route(); guide.guideReturnPill(); });
if (window.maluti && window.maluti.onUpdateAvailable) window.maluti.onUpdateAvailable(s => {
  if (state.user && can('settings')) toast(`S-ERP ${s.version} is available – Settings → Updates & backup`, 'ok', 10000);
});
// any action that fails without its own error handling still tells the user in plain words (never a silent button)
window.addEventListener('unhandledrejection', e => { const m = e.reason && (e.reason.message || String(e.reason)); if (m && !/AbortError|ResizeObserver/.test(m)) { err({ message: m }); e.preventDefault(); } });
startTranslator();
route();
