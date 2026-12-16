// Guest Wi-Fi and ordering from the table (1.29.1).
//
// Patrons of a restaurant / bar / lodge join the guest Wi-Fi, sign up once with their name, cell number and a password,
// and say which table they are at (by typing the table number, or by scanning the QR on the table). Then, on their phone:
//   • they browse the online menu (the till's products; categories can be hidden from guests),
//   • they send an order – the waiter is alerted on every restaurant till and accepts it (it then goes to the kitchen/bar
//     display) or declines it with a reason; with "auto-accept" orders from guests who scanned the table QR go straight
//     to the kitchen and the waiter only gets a notice,
//   • they can call the waiter or ask for the bill,
//   • they see their bill live and can pay it from the phone with My Wallet (or another wallet through the switch) –
//     the sale is closed, fiscalised and the receipt shown as soon as the wallet approves.
//
// Wi-Fi: "show" gives signed-in guests the network name and password (and a join QR); "mikrotik" makes S-ERP the
// captive portal of a MikroTik hotspot: the router sends new devices to /guest, and after signing in the phone is logged
// in to the hotspot (trial login, or a shared hotspot user).
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { round2, bad, notFound, HttpError } = require('../util');

const GUEST = { id: null, role: 'guest', name: 'Guest' }; // prices from the server, no overrides or discounts
const WIFI_DEFAULTS = { mode: 'off', ssid: '', password: '', security: 'WPA', login_by: 'trial', hotspot_user: '', hotspot_password: '', router_host: '' };
const DEFAULTS = { enabled: false, terminal_id: null, auto_accept: false, require_qr: false, pay_mywallet: true, add_to_contacts: true, welcome: '', session_hours: 12, rooms: true, room_charge: true, wifi: WIFI_DEFAULTS };
// what hotel / lodge guests can ask for from their room
const TOPICS = { clean: 'Clean my room', towels: 'Fresh towels / linen', maintenance: 'Something needs fixing', laundry: 'Laundry pick-up', late_checkout: 'Late check-out', wakeup: 'Wake-up call', checkout_bill: 'Prepare my bill', other: 'Other' };
const SECRET = '********';
const MAX_ITEMS = 40;

async function settings(raw = false) {
  const st = (await db.getSetting('guest', {})) || {};
  const s = { ...DEFAULTS, ...st, wifi: { ...WIFI_DEFAULTS, ...(st.wifi || {}) } };
  if (!raw) {
    s.wifi.has_hotspot_password = !!s.wifi.hotspot_password;
    s.wifi.hotspot_password = s.wifi.hotspot_password ? SECRET : '';
  }
  return s;
}

async function saveSettings(b = {}) {
  const cur = await settings(true);
  const flag = (v, d) => v === undefined ? d : (v === true || v === 1 || v === '1' || v === 'true');
  const w = { ...cur.wifi, ...(b.wifi || {}) };
  if (b.wifi && (b.wifi.hotspot_password === SECRET || b.wifi.hotspot_password === undefined)) w.hotspot_password = cur.wifi.hotspot_password;
  const n = {
    enabled: flag(b.enabled, cur.enabled), auto_accept: flag(b.auto_accept, cur.auto_accept), require_qr: flag(b.require_qr, cur.require_qr),
    pay_mywallet: flag(b.pay_mywallet, cur.pay_mywallet), add_to_contacts: flag(b.add_to_contacts, cur.add_to_contacts),
    rooms: flag(b.rooms, cur.rooms), room_charge: flag(b.room_charge, cur.room_charge),
    terminal_id: b.terminal_id === undefined ? cur.terminal_id : (Number(b.terminal_id) || null),
    welcome: String(b.welcome ?? cur.welcome ?? '').slice(0, 300),
    session_hours: Math.min(Math.max(Number(b.session_hours ?? cur.session_hours) || 12, 1), 72),
    wifi: {
      mode: ['off', 'show', 'mikrotik'].includes(w.mode) ? w.mode : 'off',
      ssid: String(w.ssid || '').slice(0, 32), password: String(w.password || '').slice(0, 63),
      security: ['WPA', 'WEP', 'nopass'].includes(w.security) ? w.security : 'WPA',
      login_by: w.login_by === 'user' ? 'user' : 'trial',
      hotspot_user: String(w.hotspot_user || '').slice(0, 60), hotspot_password: String(w.hotspot_password || '').slice(0, 60),
      router_host: String(w.router_host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').slice(0, 120)
    }
  };
  if (n.terminal_id) {
    const t = await db.one('SELECT id, mode FROM pos_terminals WHERE id = ? AND active = 1', [n.terminal_id]);
    if (!t) throw bad('Choose an active till');
  }
  if (n.wifi.mode === 'mikrotik' && n.wifi.login_by === 'user' && !n.wifi.hotspot_user) throw bad('Enter the hotspot user name the router should log guests in with (or use trial login)');
  await db.setSetting('guest', n);
  return settings();
}

// ------------------------------------------------------------------ small helpers
const hits = new Map();
/** per-IP requests per minute (public pages) */
function limited(ip, key, max) {
  const k = `${key}|${ip}|${Math.floor(Date.now() / 60000)}`;
  const n = (hits.get(k) || 0) + 1; hits.set(k, n);
  if (hits.size > 8000) { const now = '|' + Math.floor(Date.now() / 60000); for (const x of hits.keys()) if (!x.endsWith(now)) hits.delete(x); }
  return n > max;
}
const fails = new Map(); // cell -> { n, until }
function checkFails(cell) {
  const f = fails.get(cell);
  if (f && f.until > Date.now()) throw new HttpError(429, 'Too many wrong passwords – wait 15 minutes, or ask a waiter to reset your password');
}
function recordFail(cell) {
  const f = fails.get(cell) || { n: 0, until: 0 };
  f.n += 1; if (f.n >= 5) { f.until = Date.now() + 15 * 60000; f.n = 0; }
  fails.set(cell, f);
}

function cleanCell(v) {
  const d = String(v || '').replace(/\D+/g, '').replace(/^266(?=[56]\d{7}$)/, '');
  return /^[56]\d{7}$/.test(d) ? d : null;
}
const cleanMac = v => { const m = String(v || '').toUpperCase().replace(/[^0-9A-F]/g, ''); return m.length === 12 ? m.match(/../g).join(':') : null; };
const wifiEsc = s => String(s || '').replace(/([\\;,:"])/g, '\\$1');

function isPrivateHost(h) {
  h = String(h || '').toLowerCase();
  if (/^10\.\d+\.\d+\.\d+$/.test(h) || /^192\.168\.\d+\.\d+$/.test(h) || /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h)) return true;
  return !h.includes('.') || h.endsWith('.local') || h.endsWith('.lan');
}

async function company() {
  const c = (await db.getSetting('company', {})) || {};
  return { name: c.name || '', address: c.address || '', phone: c.phone || '', currency: c.currency_symbol || 'M' };
}

// ------------------------------------------------------------------ accounts and sessions
async function newSession(guestId, ctx = {}) {
  const s = await settings(true);
  const token = crypto.randomBytes(32).toString('hex');
  await db.query(`INSERT INTO guest_sessions (token, guest_id, ip, user_agent, last_seen, expires_at) VALUES (?, ?, ?, ?, NOW(), DATE_ADD(NOW(), INTERVAL ? HOUR))`,
    [token, guestId, String(ctx.ip || '').slice(0, 64) || null, ctx.ua ? String(ctx.ua).slice(0, 160) : null, s.session_hours]);
  await db.query('UPDATE guests SET visits = visits + 1, last_seen = NOW() WHERE id = ?', [guestId]);
  await db.query('DELETE FROM guest_sessions WHERE expires_at < NOW()');
  return token;
}

async function ensureContact(g) {
  const ex = await db.one(`SELECT id, tags FROM partners WHERE active = 1 AND REPLACE(REPLACE(phone, ' ', ''), '+266', '') = ? ORDER BY id LIMIT 1`, [g.cell]);
  if (ex) {
    if (!/\bguest-wifi\b/.test(ex.tags || '')) await db.query('UPDATE partners SET tags = LEFT(CONCAT_WS(\', \', NULLIF(tags, \'\'), \'guest-wifi\'), 255) WHERE id = ?', [ex.id]);
    return ex.id;
  }
  const r = await db.query(`INSERT INTO partners (name, is_customer, phone, email, tags, notes) VALUES (?, 1, ?, ?, 'guest-wifi', ?)`,
    [g.name, g.cell, g.email || null, `Signed up on the guest Wi-Fi${g.marketing_ok ? ' – agreed to receive offers' : ''}`]);
  return r.insertId;
}

async function register(b = {}, ctx = {}) {
  const s = await settings(true);
  if (!s.enabled) throw bad('Guest sign-up is switched off');
  const name = String(b.name || '').trim().replace(/\s+/g, ' ');
  const cell = cleanCell(b.cell);
  const password = String(b.password || '');
  const email = String(b.email || '').trim().slice(0, 160) || null;
  if (name.length < 2 || name.length > 80) throw bad('Enter your name');
  if (!cell) throw bad('Enter a Lesotho cell number (8 digits, starting with 5 or 6)');
  if (password.length < 4) throw bad('Choose a password of at least 4 characters');
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('That email address does not look right');
  if (await db.one('SELECT id FROM guests WHERE cell = ?', [cell])) throw new HttpError(409, 'This cell number is already registered – sign in instead');
  const g = { name, cell, email, marketing_ok: b.marketing_ok ? 1 : 0 };
  const partnerId = s.add_to_contacts ? await ensureContact(g).catch(() => null) : null;
  const r = await db.query('INSERT INTO guests (name, cell, email, password_hash, partner_id, marketing_ok) VALUES (?, ?, ?, ?, ?, ?)',
    [name, cell, email, bcrypt.hashSync(password, 10), partnerId, g.marketing_ok]);
  return { token: await newSession(r.insertId, ctx), guest: { id: r.insertId, name, cell } };
}

async function login(b = {}, ctx = {}) {
  const s = await settings(true);
  if (!s.enabled) throw bad('Guest sign-in is switched off');
  const cell = cleanCell(b.cell);
  if (!cell) throw bad('Enter your cell number');
  checkFails(cell);
  const g = await db.one('SELECT * FROM guests WHERE cell = ? AND active = 1', [cell]);
  if (!g || !bcrypt.compareSync(String(b.password || ''), g.password_hash)) { recordFail(cell); throw new HttpError(401, 'Wrong cell number or password'); }
  fails.delete(cell);
  return { token: await newSession(g.id, ctx), guest: { id: g.id, name: g.name, cell: g.cell } };
}

const resetCodes = new Map(); // cell -> { code, until, tries }
async function forgot(b = {}) {
  const cell = cleanCell(b.cell);
  if (!cell) throw bad('Enter your cell number');
  const g = await db.one('SELECT id FROM guests WHERE cell = ? AND active = 1', [cell]);
  const sms = require('./sms');
  if ((await sms.settings()).mode === 'off') throw bad('Ask a waiter to reset your password');
  if (g) {
    const code = String(crypto.randomInt(100000, 1000000));
    resetCodes.set(cell, { code, until: Date.now() + 10 * 60000, tries: 0 });
    const c = await company();
    await sms.send(cell, `${c.name || 'Guest Wi-Fi'}: your code to reset your password is ${code}`).catch(() => { throw bad('The SMS could not be sent – ask a waiter to reset your password'); });
  }
  return { ok: true }; // same answer whether or not the number is registered
}
async function reset(b = {}, ctx = {}) {
  const cell = cleanCell(b.cell);
  const r = cell && resetCodes.get(cell);
  if (!r || r.until < Date.now()) throw bad('The code expired – ask for a new one');
  if (String(b.code || '').trim() !== r.code) { r.tries += 1; if (r.tries >= 5) resetCodes.delete(cell); throw bad('That code is not right'); }
  if (String(b.password || '').length < 4) throw bad('Choose a password of at least 4 characters');
  resetCodes.delete(cell);
  const g = await db.one('SELECT id, name, cell FROM guests WHERE cell = ? AND active = 1', [cell]);
  if (!g) throw bad('Not found');
  await db.query('UPDATE guests SET password_hash = ? WHERE id = ?', [bcrypt.hashSync(String(b.password), 10), g.id]);
  return { token: await newSession(g.id, ctx), guest: g };
}

/** the signed-in guest for a request token (or a 401) */
async function session(token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) throw new HttpError(401, 'Please sign in');
  const s = await db.one(`SELECT s.*, g.name, g.cell, g.partner_id FROM guest_sessions s JOIN guests g ON g.id = s.guest_id
    WHERE s.token = ? AND s.expires_at > NOW() AND g.active = 1`, [token]);
  if (!s) throw new HttpError(401, 'Please sign in again');
  if (!s.last_seen || Date.now() - new Date(s.last_seen) > 60000) db.query('UPDATE guest_sessions SET last_seen = NOW() WHERE token = ?', [token]).catch(() => {});
  return s;
}
const logout = token => db.query('DELETE FROM guest_sessions WHERE token = ?', [String(token || '')]);

// ------------------------------------------------------------------ Wi-Fi
function wifiQrText(w) {
  if (!w.ssid) return null;
  return `WIFI:T:${w.security === 'nopass' ? 'nopass' : w.security};S:${wifiEsc(w.ssid)};${w.security === 'nopass' ? '' : `P:${wifiEsc(w.password)};`};`;
}

/**
 * What the phone does about Wi-Fi after signing in.
 * mikrotik: the form the browser posts to the hotspot's login address (link-login-only) – the router then lets the phone out.
 * show: the network name / password and a join QR.
 */
async function wifi(sess, b = {}) {
  const s = await settings(true), w = s.wifi;
  if (w.mode === 'off') return { mode: 'off' };
  if (w.mode === 'show') {
    const txt = wifiQrText(w);
    return { mode: 'show', ssid: w.ssid, password: w.security === 'nopass' ? '' : w.password, qr_svg: txt ? await require('./qr').svg(txt) : null };
  }
  // MikroTik hotspot
  const mac = cleanMac(b.mac);
  const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(String(b.ip || '')) ? String(b.ip) : null;
  if (mac || ip) await db.query('UPDATE guest_sessions SET mac = COALESCE(?, mac), ip = COALESCE(?, ip), wifi_at = NOW() WHERE token = ?', [mac, ip, sess.token]);
  if (!b.login) return { mode: 'mikrotik', connected: true };
  let u;
  try { u = new URL(String(b.login)); } catch (_) { throw bad('The Wi-Fi login address from the router is not valid'); }
  if (!/^https?:$/.test(u.protocol)) throw bad('The Wi-Fi login address from the router is not valid');
  const okHost = w.router_host ? u.host.toLowerCase() === w.router_host.toLowerCase() || u.hostname.toLowerCase() === w.router_host.toLowerCase() : isPrivateHost(u.hostname);
  if (!okHost) throw bad('This Wi-Fi router is not the one set up for guests (Settings → Guest Wi-Fi & table ordering → router address)');
  const fields = w.login_by === 'user'
    ? { username: w.hotspot_user, password: w.hotspot_password }
    : { username: `T-${mac || ''}`, password: '' };
  if (w.login_by === 'trial' && !mac) throw bad('The router did not send this phone’s address – reconnect to the Wi-Fi and try again');
  const dst = String(b.dst || '');
  return { mode: 'mikrotik', action: u.toString(), fields: { ...fields, dst: /^https?:\/\//i.test(dst) ? dst : '', popup: 'false' } };
}

// ------------------------------------------------------------------ tables
async function tableRow(id) {
  return db.one(`SELECT t.id, t.name, t.seats, f.name floor FROM restaurant_tables t JOIN floors f ON f.id = t.floor_id WHERE t.id = ? AND t.active = 1`, [id]);
}
async function tableByToken(tok) {
  if (!/^[A-Za-z0-9_-]{20}$/.test(String(tok || ''))) return null;
  return db.one(`SELECT t.id, t.name, t.seats, f.name floor FROM restaurant_tables t JOIN floors f ON f.id = t.floor_id WHERE t.guest_token = ? AND t.active = 1`, [tok]);
}
async function ensureTableToken(id) {
  const t = await db.one('SELECT guest_token FROM restaurant_tables WHERE id = ?', [id]);
  if (!t) return null;
  if (t.guest_token) return t.guest_token;
  const tok = crypto.randomBytes(15).toString('base64url').slice(0, 20);
  await db.query('UPDATE restaurant_tables SET guest_token = ? WHERE id = ? AND guest_token IS NULL', [tok, id]);
  return (await db.one('SELECT guest_token FROM restaurant_tables WHERE id = ?', [id])).guest_token;
}

/** "5", "T5", "table 5", "t 5" → the table(s) with that name */
async function findTables(q) {
  const raw = String(q || '').trim().slice(0, 40);
  if (!raw) return [];
  const all = await db.query(`SELECT t.id, t.name, f.name floor FROM restaurant_tables t JOIN floors f ON f.id = t.floor_id WHERE t.active = 1 ORDER BY f.sort_order, t.id`);
  const norm = s => String(s).toLowerCase().replace(/^table\s*/, '').replace(/\s+/g, '');
  const n = norm(raw);
  let hit = all.filter(t => norm(t.name) === n);
  if (!hit.length && /^\d+$/.test(n)) hit = all.filter(t => norm(t.name).replace(/^[a-z]+/, '') === n);
  return hit;
}

async function joinTable(sess, b = {}) {
  const s = await settings(true);
  let t = null, viaQr = false;
  if (b.token) { t = await tableByToken(b.token); viaQr = !!t; if (!t) throw bad('This table code is not valid any more – ask the waiter'); }
  else if (b.table_id) {
    const hit = await findTables(b.table);
    t = hit.find(x => x.id === Number(b.table_id)) ? await tableRow(Number(b.table_id)) : null;
  } else {
    const hit = await findTables(b.table);
    if (!hit.length) throw bad('There is no table with that number – look at the card on your table, or ask the waiter');
    if (hit.length > 1) return { choose: hit.map(x => ({ id: x.id, name: x.name, floor: x.floor })) };
    t = await tableRow(hit[0].id);
  }
  if (!t) throw bad('There is no table with that number');
  if (s.require_qr && !viaQr) throw bad('Scan the QR code on your table to order from it');
  const open = await db.one(`SELECT id FROM orders WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`, [t.id]);
  await db.query('UPDATE guest_sessions SET table_id = ?, order_id = ?, via_qr = ?, joined_at = NOW() WHERE token = ?', [t.id, open ? open.id : null, viaQr ? 1 : 0, sess.token]);
  return { table: t, via_qr: viaQr };
}

/**
 * The open order this guest is at, or null. A guest is attached to the table's open order when they join, or to the first
 * order opened at the table after they joined. When that order is paid (or voided) the guest is let go of the table, so the
 * next party at the table does not see their bill.
 */
async function currentOrder(sess) {
  if (!sess.table_id) return { order_id: null };
  if (sess.order_id) {
    const o = await db.one('SELECT id, status, number, total, receipt_token FROM orders WHERE id = ?', [sess.order_id]);
    if (o && o.status === 'open') return { order_id: o.id };
    await db.query('UPDATE guest_sessions SET table_id = NULL, order_id = NULL, joined_at = NULL, via_qr = 0 WHERE token = ?', [sess.token]);
    sess.table_id = null; sess.order_id = null;
    return { order_id: null, closed: o && o.status === 'paid' ? { number: o.number, total: Number(o.total), receipt_url: o.receipt_token ? `/r/${o.receipt_token}` : null } : (o ? { voided: true } : null) };
  }
  const o = await db.one(`SELECT id FROM orders WHERE table_id = ? AND status = 'open' AND created_at >= DATE_SUB(?, INTERVAL 1 MINUTE) ORDER BY id DESC LIMIT 1`, [sess.table_id, sess.joined_at || new Date()]);
  if (o) { await db.query('UPDATE guest_sessions SET order_id = ? WHERE token = ?', [o.id, sess.token]); sess.order_id = o.id; return { order_id: o.id }; }
  // nobody ordered for 8 hours: let the table go
  if (sess.joined_at && Date.now() - new Date(sess.joined_at) > 8 * 3600000) {
    await db.query('UPDATE guest_sessions SET table_id = NULL, joined_at = NULL, via_qr = 0 WHERE token = ?', [sess.token]);
    sess.table_id = null;
  }
  return { order_id: null };
}

// ------------------------------------------------------------------ the menu
async function menu() {
  const cats = await db.query('SELECT id, name, color FROM categories WHERE active = 1 AND guest_menu = 1 ORDER BY sort_order, name');
  const products = await db.query(`SELECT p.id, p.name, p.price, p.category_id, p.uom FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.active = 1 AND p.pos_visible = 1 AND p.price > 0 AND p.sold_by_weight = 0 AND (p.category_id IS NULL OR (c.active = 1 AND c.guest_menu = 1))
    ORDER BY p.name`);
  const out = cats.map(c => ({ ...c, products: products.filter(p => p.category_id === c.id).map(p => ({ id: p.id, name: p.name, price: Number(p.price), uom: p.uom })) })).filter(c => c.products.length);
  const other = products.filter(p => !p.category_id);
  if (other.length) out.push({ id: 0, name: 'Other', color: '#64748b', products: other.map(p => ({ id: p.id, name: p.name, price: Number(p.price), uom: p.uom })) });
  return out;
}

/** checked and priced guest items: [{ product_id, qty, note }] */
async function priceItems(conn, items, partnerId) {
  if (!Array.isArray(items) || !items.length) throw bad('Choose something from the menu first');
  if (items.length > MAX_ITEMS) throw bad(`At most ${MAX_ITEMS} different items in one order`);
  const clean = [];
  for (const i of items) {
    const pid = Number(i.product_id), q = Number(i.qty);
    if (!Number.isInteger(pid) || pid <= 0) throw bad('Choose items from the menu');
    if (!Number.isInteger(q) || q < 1 || q > 50) throw bad('Quantities must be whole numbers from 1 to 50');
    const p = await conn.one(`SELECT p.id FROM products p LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.id = ? AND p.active = 1 AND p.pos_visible = 1 AND p.price > 0 AND p.sold_by_weight = 0 AND (p.category_id IS NULL OR (c.active = 1 AND c.guest_menu = 1))`, [pid]);
    if (!p) throw bad('One of the items is not on the menu any more – refresh the menu');
    clean.push({ product_id: pid, qty: q, note: i.note ? String(i.note).trim().slice(0, 120) || undefined : undefined });
  }
  const lines = await require('./pos').buildLines(conn, clean, GUEST, { partner_id: partnerId || null });
  return { clean, lines, total: round2(lines.reduce((a, l) => a + Number(l.line_total), 0)) };
}

/** the open session that takes guest orders and payments when no waiter is involved */
async function guestSessionId(conn) {
  const s = await settings(true);
  if (s.terminal_id) {
    const x = await conn.one(`SELECT id FROM pos_sessions WHERE terminal_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`, [s.terminal_id]);
    if (x) return x.id;
  }
  const y = await conn.one(`SELECT s.id FROM pos_sessions s JOIN pos_terminals t ON t.id = s.terminal_id WHERE s.status = 'open' AND t.mode = 'restaurant' ORDER BY s.id DESC LIMIT 1`);
  return y ? y.id : null;
}

// ------------------------------------------------------------------ guest actions
async function submitOrder(sess, b = {}) {
  const s = await settings(true);
  if (!s.enabled) throw bad('Ordering from the table is switched off');
  if (b.to === 'room' || (!sess.table_id && sess.room_id)) return roomOrder(sess, b, s);
  if (!sess.table_id) throw bad('Tell us your table number first');
  if (s.require_qr && !sess.via_qr) throw bad('Scan the QR code on your table to order from it');
  const cur = await currentOrder(sess);
  if (!sess.table_id) throw bad('Tell us your table number first');
  if (cur.order_id && await db.one(`SELECT id FROM guest_requests WHERE order_id = ? AND kind = 'pay' AND status = 'waiting'`, [cur.order_id]))
    throw bad('A payment for this bill is waiting for approval – finish or cancel it before ordering more');
  const pending = await db.one(`SELECT COUNT(*) n FROM guest_requests WHERE table_id = ? AND kind = 'order' AND status = 'new'`, [sess.table_id]);
  if (Number(pending.n) >= 5) throw bad('The waiter has not seen your earlier orders yet – please wait a moment');
  const priced = await db.tx(c => priceItems(c, b.items, sess.partner_id));
  const note = b.note ? String(b.note).trim().slice(0, 250) : null;
  const r = await db.query(`INSERT INTO guest_requests (kind, status, table_id, order_id, guest_id, items, total, note) VALUES ('order', 'new', ?, ?, ?, ?, ?, ?)`,
    [sess.table_id, cur.order_id, sess.guest_id, JSON.stringify(priced.clean), priced.total, note]);
  let auto = false;
  if (s.auto_accept && sess.via_qr) {
    try { await accept(null, r.insertId, { auto: true }); auto = true; } catch (_) { /* no till open: the waiter accepts it */ }
  }
  return { id: r.insertId, total: priced.total, status: auto ? 'accepted' : 'new' };
}

async function call(sess, b = {}) {
  if (!sess.table_id) throw bad('Tell us your table number first');
  const kind = b.kind === 'bill' ? 'bill' : 'call';
  const dup = await db.one(`SELECT id FROM guest_requests WHERE table_id = ? AND kind = ? AND status = 'new' AND created_at > DATE_SUB(NOW(), INTERVAL 10 MINUTE)`, [sess.table_id, kind]);
  if (dup) return { id: dup.id, again: true };
  const cur = await currentOrder(sess);
  const r = await db.query(`INSERT INTO guest_requests (kind, status, table_id, order_id, guest_id, note) VALUES (?, 'new', ?, ?, ?, ?)`,
    [kind, sess.table_id, cur.order_id, sess.guest_id, b.note ? String(b.note).trim().slice(0, 250) : null]);
  return { id: r.insertId };
}

const LINE_STATUS = { pending: 'with the waiter', sent: 'ordered', preparing: 'being prepared', ready: 'ready', served: 'served' };

async function view(sess) {
  const s = await settings(true);
  const cur = await currentOrder(sess);
  const table = sess.table_id ? await tableRow(sess.table_id) : null;
  let order = null;
  if (cur.order_id) {
    const o = await db.one('SELECT id, subtotal, tax_total, total, guests, created_at FROM orders WHERE id = ?', [cur.order_id]);
    const lines = await db.query('SELECT name, qty, unit_price, line_total, note, kitchen_status, station FROM order_lines WHERE order_id = ? ORDER BY id', [cur.order_id]);
    order = { id: o.id, subtotal: Number(o.subtotal), tax_total: Number(o.tax_total), total: Number(o.total), opened: o.created_at,
      lines: lines.map(l => ({ name: l.name, qty: Number(l.qty), unit_price: Number(l.unit_price), line_total: Number(l.line_total), note: l.note,
        status: l.station === 'none' && l.kitchen_status === 'pending' ? 'on the bill' : (LINE_STATUS[l.kitchen_status] || l.kitchen_status) })) };
  }
  if (sess.room_id) await currentStay(sess);
  const reqs = sess.table_id || sess.room_id ? await db.query(`SELECT id, kind, status, total, note, reason, items, topic, room_id, created_at FROM guest_requests
    WHERE guest_id = ? AND ((table_id IS NOT NULL AND table_id = ?) OR (room_id IS NOT NULL AND room_id = ?)) AND created_at > DATE_SUB(NOW(), INTERVAL 24 HOUR) ORDER BY id DESC LIMIT 30`,
  [sess.guest_id, sess.table_id || 0, sess.room_id || 0]) : [];
  const names = new Map();
  for (const q of reqs) for (const i of (typeof q.items === 'string' ? JSON.parse(q.items) : q.items) || []) names.set(i.product_id, null);
  if (names.size) for (const p of await db.query('SELECT id, name FROM products WHERE id IN (?)', [[...names.keys()]])) names.set(p.id, p.name);
  const mw = await require('./mywallet').settings(true);
  return {
    guest: { name: sess.name, cell: sess.cell }, table, via_qr: !!sess.via_qr, closed: cur.closed || null, order,
    requests: reqs.map(q => ({ id: q.id, kind: q.kind, status: q.status, topic: q.topic, topic_name: q.topic ? TOPICS[q.topic] || q.topic : null, to: q.room_id ? 'room' : 'table', total: q.total == null ? null : Number(q.total), note: q.note, reason: q.reason, at: q.created_at,
      items: ((typeof q.items === 'string' ? JSON.parse(q.items) : q.items) || []).map(i => ({ name: names.get(i.product_id) || 'Item', qty: i.qty, note: i.note || null })) })),
    can_order: !!(s.enabled && table && (!s.require_qr || sess.via_qr)) || !!(sess.room_id && s.rooms),
    stay: sess.room_id && s.rooms ? await stayView(sess) : null, topics: TOPICS,
    pay: { mywallet: !!(s.pay_mywallet && mw.enabled), demo: mw.mode === 'demo', members: require('./mywallet').MEMBERS.filter(m => m[0] !== '2010002').map(([code, name]) => ({ code, name })) }
  };
}

// ------------------------------------------------------------------ paying the bill from the phone (My Wallet)
async function startPay(sess, b = {}) {
  const s = await settings(true);
  const MW = require('./mywallet');
  if (!s.pay_mywallet || !(await MW.settings(true)).enabled) throw bad('Paying from your phone is not available here – ask the waiter for the bill');
  const cur = await currentOrder(sess);
  if (!cur.order_id) throw bad('There is no open bill at your table');
  const o = await db.one('SELECT id, total, session_id, partner_id, status FROM orders WHERE id = ?', [cur.order_id]);
  if (!(Number(o.total) > 0)) throw bad('There is nothing to pay yet');
  if (await db.one(`SELECT id FROM guest_requests WHERE table_id = ? AND kind = 'order' AND status = 'new'`, [sess.table_id]))
    throw bad('The waiter still has to confirm an order from your table – wait a moment, then pay');
  const open = await db.one(`SELECT id, mywallet_payment_id FROM guest_requests WHERE order_id = ? AND kind = 'pay' AND status = 'waiting' ORDER BY id DESC LIMIT 1`, [o.id]);
  if (open) {
    const st = await settlePay(open.id);
    if (st.status === 'waiting') return payView(open.id);
  }
  const channel = b.channel === 'switch' ? 'switch' : 'wallet';
  const m = await db.one('SELECT id FROM payment_methods WHERE plugin_id = ? AND active = 1', [`mywallet:${channel}`]);
  if (!m) throw bad('This way of paying is not available');
  const cell = cleanCell(b.cell) || sess.cell;
  const p = await MW.createPayment(null, { method_id: m.id, amount: Number(o.total), payer_cell: channel === 'wallet' ? cell : null, payer_member: b.member, session_id: o.session_id, partner_id: o.partner_id });
  const r = await db.query(`INSERT INTO guest_requests (kind, status, table_id, order_id, guest_id, total, mywallet_payment_id) VALUES ('pay', 'waiting', ?, ?, ?, ?, ?)`,
    [sess.table_id, o.id, sess.guest_id, Number(o.total), p.id]);
  return payView(r.insertId);
}

async function payView(reqId) {
  const q = await db.one('SELECT * FROM guest_requests WHERE id = ?', [reqId]);
  const p = q.mywallet_payment_id ? await require('./mywallet').view(q.mywallet_payment_id) : null;
  const o = q.order_id ? await db.one('SELECT status, number, receipt_token FROM orders WHERE id = ?', [q.order_id]) : null;
  return { id: q.id, status: q.status, amount: Number(q.total), reason: q.reason,
    code: p ? p.code : null, qr_svg: p ? p.qr_svg : null, instructions: p ? p.instructions : null, wallet_status: p ? p.status : null, channel: p ? p.channel : null, demo: p ? p.mode === 'demo' : false,
    paid: !!(o && o.status === 'paid' && ['info', 'done'].includes(q.status)), number: o && o.status === 'paid' ? o.number : null,
    receipt_url: o && o.status === 'paid' && o.receipt_token ? `/r/${o.receipt_token}` : null };
}

/** check a waiting phone payment; once My Wallet says PAID, close the sale (fiscal receipt and all) */
async function settlePay(reqId) {
  const q = await db.one('SELECT * FROM guest_requests WHERE id = ?', [reqId]);
  if (!q || q.kind !== 'pay') throw notFound('Payment');
  if (q.status !== 'waiting') return { status: q.status };
  const MW = require('./mywallet');
  const v = await MW.refresh(q.mywallet_payment_id);
  if (!v.final) return { status: 'waiting' };
  if (!v.paid) {
    await db.query(`UPDATE guest_requests SET status = 'declined', reason = ? WHERE id = ? AND status = 'waiting'`, [`Payment ${String(v.status).toLowerCase()}`, q.id]);
    return { status: 'declined' };
  }
  try {
    const out = await db.tx(async c => {
      const qq = await c.one('SELECT * FROM guest_requests WHERE id = ? FOR UPDATE', [q.id]);
      if (qq.status !== 'waiting') return null;
      const o = await c.one('SELECT * FROM orders WHERE id = ? FOR UPDATE', [q.order_id]);
      if (!o || o.status !== 'open') throw bad(`The guest paid ${v.amount.toFixed(2)} by My Wallet (code ${v.code}) but the bill was already closed at the till – refund or use it at the till`);
      if (Math.round(Number(o.total) * 100) !== Math.round(v.amount * 100))
        throw bad(`The guest paid ${v.amount.toFixed(2)} by My Wallet (code ${v.code}) but the bill is now ${Number(o.total).toFixed(2)} – finish it at the till`);
      let sid = o.session_id;
      const sOpen = sid ? await c.one(`SELECT id, user_id FROM pos_sessions WHERE id = ? AND status = 'open'`, [sid]) : null;
      const alt = sOpen || await c.one(`SELECT id, user_id FROM pos_sessions WHERE terminal_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`, [o.terminal_id]);
      if (!alt) throw bad(`The guest paid ${v.amount.toFixed(2)} by My Wallet (code ${v.code}) but no till session is open – open the till and finish the sale`);
      const user = { id: o.user_id || alt.user_id, role: 'cashier', name: 'Guest' };
      const r = await require('./pos').payOrder(c, user, o.id, { payments: [{ method_id: v.method_id, amount: v.amount, mywallet_payment_id: v.id }] });
      r.smartel = await require('./smartel').afterSale(c, user, o.id, {}, r);
      await require('./qr').ensureReceiptToken(c, o.id);
      await c.query(`UPDATE guest_requests SET status = 'info', note = ? WHERE id = ?`, [`Paid ${v.amount.toFixed(2)} by ${v.channel === 'switch' ? 'wallet (switch)' : 'My Wallet'} from the phone – ${r.number}`, q.id]);
      return r;
    });
    if (out && out.smartel) require('./smartel').pushSoon();
    return { status: 'info', paid: true };
  } catch (e) {
    // the money is in, but the sale could not be closed automatically: the waiter finishes it
    await db.query(`UPDATE guest_requests SET status = 'new', note = ? WHERE id = ? AND status = 'waiting'`, [String(e.message).slice(0, 250), q.id]);
    return { status: 'new', error: e.message };
  }
}

async function payStatus(sess, reqId) {
  const q = await db.one(`SELECT id FROM guest_requests WHERE id = ? AND guest_id = ? AND kind = 'pay'`, [reqId, sess.guest_id]);
  if (!q) throw notFound('Payment');
  await settlePay(q.id).catch(() => {});
  return payView(q.id);
}

async function cancelPay(sess, reqId) {
  const q = await db.one(`SELECT * FROM guest_requests WHERE id = ? AND guest_id = ? AND kind = 'pay'`, [reqId, sess.guest_id]);
  if (!q) throw notFound('Payment');
  if (q.status === 'waiting') {
    const v = await require('./mywallet').cancel(q.mywallet_payment_id);
    if (v.status === 'PAID') { await settlePay(q.id); return payView(q.id); }
    await db.query(`UPDATE guest_requests SET status = 'done', reason = 'Cancelled by the guest' WHERE id = ? AND status = 'waiting'`, [q.id]);
  }
  return payView(q.id);
}

/** demo mode only: play the customer's part in the wallet */
async function simulatePay(sess, reqId, outcome) {
  const q = await db.one(`SELECT * FROM guest_requests WHERE id = ? AND guest_id = ? AND kind = 'pay'`, [reqId, sess.guest_id]);
  if (!q) throw notFound('Payment');
  await require('./mywallet').simulate(q.mywallet_payment_id, outcome);
  return payStatus(sess, reqId);
}

// ------------------------------------------------------------------ the waiter's side
/** alerts for the tills: orders to accept, calls, bill requests and notices (newest last) */
async function alerts() {
  // phone payments the guest walked away from are finished here too
  for (const w of await db.query(`SELECT id FROM guest_requests WHERE status = 'waiting' AND created_at > DATE_SUB(NOW(), INTERVAL 2 HOUR)`)) await settlePay(w.id).catch(() => {});
  const rows = await db.query(`SELECT q.*, t.name table_name, f.name floor, rm.name room_name, rm.floor room_floor, g.name guest_name, g.cell guest_cell, o.user_id waiter_id, u.name waiter
    FROM guest_requests q LEFT JOIN restaurant_tables t ON t.id = q.table_id LEFT JOIN floors f ON f.id = t.floor_id LEFT JOIN rooms rm ON rm.id = q.room_id LEFT JOIN guests g ON g.id = q.guest_id
    LEFT JOIN orders o ON o.id = q.order_id LEFT JOIN users u ON u.id = o.user_id
    WHERE q.status IN ('new','info') AND q.created_at > DATE_SUB(NOW(), INTERVAL 1 DAY) ORDER BY q.id`);
  const ids = new Set();
  for (const q of rows) { q.items = (typeof q.items === 'string' ? JSON.parse(q.items) : q.items) || []; q.items.forEach(i => ids.add(i.product_id)); q.total = q.total == null ? null : Number(q.total); }
  const names = new Map();
  if (ids.size) for (const p of await db.query('SELECT id, name, price FROM products WHERE id IN (?)', [[...ids]])) names.set(p.id, p);
  for (const q of rows) {
    q.items = q.items.map(i => ({ ...i, name: (names.get(i.product_id) || {}).name || 'Item', price: Number((names.get(i.product_id) || {}).price || 0) }));
    q.place = q.room_id ? q.room_name : `Table ${q.table_name}`;
    if (q.room_id) { q.floor = q.room_floor || 'Rooms'; q.table_name = q.room_name; }
    q.topic_name = q.topic ? TOPICS[q.topic] || q.topic : null;
  }
  return rows;
}

/** accept a guest's order: it joins the table's open order (or opens one) and, by default, goes to the kitchen / bar */
async function accept(user, id, { session_id, send = true, auto = false } = {}) {
  return db.tx(async c => {
    const q = await c.one('SELECT * FROM guest_requests WHERE id = ? FOR UPDATE', [id]);
    if (!q) throw notFound('Request');
    if (q.kind !== 'order' || q.status !== 'new') throw bad('This request was already handled');
    if (q.room_id) return acceptRoom(c, user, q, { session_id, send, auto });
    const items = (typeof q.items === 'string' ? JSON.parse(q.items) : q.items) || [];
    const g = q.guest_id ? await c.one('SELECT partner_id FROM guests WHERE id = ?', [q.guest_id]) : null;
    const open = await c.one(`SELECT id, partner_id FROM orders WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1 FOR UPDATE`, [q.table_id]);
    let orderId;
    if (open) {
      const { lines } = await priceItems(c, items, open.partner_id);
      await require('./pos').appendLines(c, open.id, lines, { send });
      orderId = open.id;
      if (!open.partner_id && g && g.partner_id) await c.query('UPDATE orders SET partner_id = ? WHERE id = ?', [g.partner_id, open.id]);
    } else {
      let sid = null;
      if (session_id) sid = (await c.one(`SELECT id FROM pos_sessions WHERE id = ? AND status = 'open'`, [session_id]) || {}).id || null;
      if (!sid) sid = await guestSessionId(c);
      if (!sid) throw bad('Open a till session first');
      orderId = await require('./pos').saveOrder(c, user || GUEST, { session_id: sid, table_id: q.table_id, mode: 'restaurant', guests: 1, partner_id: g ? g.partner_id : null, notes: null, lines: items });
      if (send) await require('./pos').sendToKitchen(c, orderId);
    }
    if (q.note) await c.query(`UPDATE orders SET notes = LEFT(CONCAT_WS(' | ', NULLIF(notes, ''), ?), 250) WHERE id = ?`, [`Guest: ${q.note}`, orderId]);
    await c.query(`UPDATE guest_requests SET status = ?, order_id = ?, handled_by = ?, handled_at = NOW() WHERE id = ?`, [auto ? 'info' : 'accepted', orderId, user ? user.id : null, id]);
    await c.query(`UPDATE guest_sessions SET order_id = ? WHERE table_id = ? AND order_id IS NULL AND joined_at IS NOT NULL AND expires_at > NOW()`, [orderId, q.table_id]);
    return { order_id: orderId, sent: !!send };
  });
}

async function decline(user, id, reason) {
  const q = await db.one('SELECT * FROM guest_requests WHERE id = ?', [id]);
  if (!q) throw notFound('Request');
  if (q.status !== 'new') throw bad('This request was already handled');
  await db.query(`UPDATE guest_requests SET status = 'declined', reason = ?, handled_by = ?, handled_at = NOW() WHERE id = ? AND status = 'new'`,
    [String(reason || '').trim().slice(0, 160) || 'Not available', user.id, id]);
  return { ok: true };
}

async function done(user, id) {
  const q = await db.one('SELECT * FROM guest_requests WHERE id = ?', [id]);
  if (!q) throw notFound('Request');
  if (q.kind === 'order' && q.status === 'new') throw bad('Accept or decline the order');
  await db.query(`UPDATE guest_requests SET status = 'done', handled_by = COALESCE(handled_by, ?), handled_at = COALESCE(handled_at, NOW()) WHERE id = ? AND status IN ('new','info')`, [user.id, id]);
  return { ok: true };
}

// ------------------------------------------------------------------ settings screen helpers
async function tableCards(req) {
  const base = await require('./qr').baseUrl(req);
  const s = await settings(true);
  const wifiTxt = s.wifi.mode !== 'off' ? wifiQrText(s.wifi) : null;
  const wifiSvg = wifiTxt ? await require('./qr').svg(wifiTxt) : null;
  const rows = await db.query(`SELECT t.id, t.name, t.seats, f.name floor FROM restaurant_tables t JOIN floors f ON f.id = t.floor_id WHERE t.active = 1 ORDER BY f.sort_order, f.id, t.id`);
  for (const t of rows) { t.token = await ensureTableToken(t.id); t.url = `${base}/t/${t.token}`; t.qr_svg = await require('./qr').svg(t.url); }
  return { base_url: base, guest_url: `${base}/guest/`, rooms: s.rooms ? await roomCards(req) : [], wifi: { mode: s.wifi.mode, ssid: s.wifi.ssid, password: s.wifi.security === 'nopass' ? '' : s.wifi.password, qr_svg: wifiSvg }, tables: rows };
}
async function newTableToken(id) {
  await db.query('UPDATE restaurant_tables SET guest_token = NULL WHERE id = ?', [id]);
  await db.query('UPDATE guest_sessions SET table_id = NULL, order_id = NULL, joined_at = NULL, via_qr = 0 WHERE table_id = ?', [id]);
  return ensureTableToken(id);
}

/** the login.html for the MikroTik hotspot (it only forwards the phone to S-ERP) and the RouterOS commands */
async function routerFiles(req) {
  const base = await require('./qr').baseUrl(req);
  const host = new URL(base).hostname;
  const target = `${base}/guest/?mac=$(mac-esc)&ip=$(ip)&login=$(link-login-only-esc)&dst=$(link-orig-esc)`;
  const login = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Guest Wi-Fi</title>
<meta http-equiv="refresh" content="0; url=${target}">
</head><body style="font-family:sans-serif;text-align:center;padding:40px">
$(if error)<p style="color:#b91c1c">$(error)</p>$(endif)
<p>Opening the guest page…</p><p><a href="${target}">Tap here if nothing happens</a></p>
</body></html>
`;
  const s = await settings(true);
  const commands = [
    '# 1. let phones reach S-ERP before they sign in',
    `/ip hotspot walled-garden ip add dst-address=${/^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : '<S-ERP server IP>'} action=accept comment="S-ERP guest page"`,
    ...(/^\d+\.\d+\.\d+\.\d+$/.test(host) ? [] : [`/ip hotspot walled-garden add dst-host=${host} action=allow comment="S-ERP guest page"`]),
    '# 2. how S-ERP logs the phone in',
    s.wifi.login_by === 'user'
      ? `/ip hotspot profile set [find default=no] login-by=http-pap\n/ip hotspot user add name=${s.wifi.hotspot_user || 'guest'} password=<same as in S-ERP> profile=default limit-uptime=4h`
      : '/ip hotspot profile set [find default=no] login-by=http-pap,trial trial-uptime-limit=4h trial-uptime-reset=1d',
    '# 3. upload login.html (below) to the router: Files → hotspot/login.html (replace the old one)'
  ].join('\n');
  return { login_html: login, commands, guest_url: `${base}/guest/` };
}

async function guestList() {
  return db.query(`SELECT g.id, g.name, g.cell, g.email, g.marketing_ok, g.visits, g.active, g.created_at, g.last_seen, p.name partner_name,
      (SELECT MAX(s.wifi_at) FROM guest_sessions s WHERE s.guest_id = g.id) wifi_at,
      (SELECT COUNT(*) FROM guest_requests q WHERE q.guest_id = g.id AND q.kind = 'order' AND q.status IN ('accepted','info','done')) orders
    FROM guests g LEFT JOIN partners p ON p.id = g.partner_id ORDER BY COALESCE(g.last_seen, g.created_at) DESC LIMIT 500`);
}
async function resetGuestPassword(id) {
  const pw = String(crypto.randomInt(1000, 10000));
  const r = await db.query('UPDATE guests SET password_hash = ? WHERE id = ?', [bcrypt.hashSync(pw, 10), id]);
  if (!r.affectedRows) throw notFound('Guest');
  await db.query('DELETE FROM guest_sessions WHERE guest_id = ?', [id]);
  return { password: pw };
}
async function setGuestActive(id, active) {
  await db.query('UPDATE guests SET active = ? WHERE id = ?', [active ? 1 : 0, id]);
  if (!active) await db.query('DELETE FROM guest_sessions WHERE guest_id = ?', [id]);
  return { ok: true };
}


// ------------------------------------------------------------------ hotel / lodge rooms
const normRoom = v => String(v || '').toLowerCase().replace(/^(room|rm|kamore)\s*/, '').replace(/[\s#.-]+/g, '');
async function roomByToken(tok) {
  if (!/^[A-Za-z0-9_-]{20}$/.test(String(tok || ''))) return null;
  return db.one('SELECT id, name, floor FROM rooms WHERE guest_token = ? AND active = 1', [tok]);
}
async function ensureRoomToken(id) {
  const t = await db.one('SELECT guest_token FROM rooms WHERE id = ?', [id]);
  if (!t) return null;
  if (t.guest_token) return t.guest_token;
  await db.query('UPDATE rooms SET guest_token = ? WHERE id = ? AND guest_token IS NULL', [crypto.randomBytes(15).toString('base64url').slice(0, 20), id]);
  return (await db.one('SELECT guest_token FROM rooms WHERE id = ?', [id])).guest_token;
}
async function newRoomToken(id) {
  await db.query('UPDATE rooms SET guest_token = NULL WHERE id = ?', [id]);
  await db.query('UPDATE guest_sessions SET room_id = NULL, booking_id = NULL WHERE room_id = ?', [id]);
  return ensureRoomToken(id);
}
const phoneDigits = p => String(p || '').replace(/\D+/g, '').replace(/^266(?=[56]\d{7}$)/, '');

/**
 * Link the phone to a room the guest is staying in. The QR in the room is enough (it is inside the room); a typed room
 * number also needs the guest's cell number to be the one on the booking, so nobody can order on someone else's room.
 */
async function joinRoom(sess, b = {}) {
  const s = await settings(true);
  if (!s.enabled || !s.rooms) throw bad('Room requests from the phone are switched off');
  let room = null, viaQr = false;
  if (b.token) { room = await roomByToken(b.token); viaQr = !!room; if (!room) throw bad('This room code is not valid any more – ask reception'); }
  else {
    const n = normRoom(b.room);
    if (!n) throw bad('Enter your room number');
    room = (await db.query('SELECT id, name, floor FROM rooms WHERE active = 1')).find(x => normRoom(x.name) === n || normRoom(x.name).replace(/^[a-z]+/, '') === n) || null;
    if (!room) throw bad('There is no room with that number – ask reception');
  }
  const bk = await db.one(`SELECT b.id, p.phone FROM bookings b JOIN partners p ON p.id = b.guest_id WHERE b.room_id = ? AND b.status = 'checked_in' ORDER BY b.id DESC LIMIT 1`, [room.id]);
  if (!bk) throw bad(`Nobody is checked in to ${room.name} – ask reception`);
  if (!viaQr && phoneDigits(bk.phone) !== sess.cell) throw bad('Scan the QR code in your room, or ask reception to put your cell number on your booking');
  // a hotel guest stays signed in until the day after check-out
  await db.query(`UPDATE guest_sessions s JOIN bookings b ON b.id = ? SET s.room_id = ?, s.booking_id = b.id,
    s.expires_at = GREATEST(s.expires_at, DATE_ADD(b.check_out, INTERVAL 36 HOUR)) WHERE s.token = ?`, [bk.id, room.id, sess.token]);
  sess.room_id = room.id; sess.booking_id = bk.id;
  return { room: { id: room.id, name: room.name, floor: room.floor }, via_qr: viaQr };
}

/** the stay this phone is linked to, or null once the guest has checked out */
async function currentStay(sess) {
  if (!sess.room_id) return null;
  const bk = sess.booking_id ? await db.one(`SELECT b.*, x.name room_name, x.floor room_floor, p.name guest_name FROM bookings b JOIN rooms x ON x.id = b.room_id JOIN partners p ON p.id = b.guest_id WHERE b.id = ?`, [sess.booking_id]) : null;
  if (!bk || bk.status !== 'checked_in' || bk.room_id !== sess.room_id) {
    await db.query('UPDATE guest_sessions SET room_id = NULL, booking_id = NULL WHERE token = ?', [sess.token]);
    sess.room_id = null; sess.booking_id = null;
    return null;
  }
  return bk;
}

/** the running room bill: nights so far, extras, restaurant / bar charged to the room, what was paid in advance */
async function stayView(sess) {
  const bk = await currentStay(sess);
  if (!bk) return null;
  const d = x => String(x).slice(0, 10);
  const nightsSoFar = Math.max(1, Math.round((Math.min(Date.now(), new Date(d(bk.check_out) + 'T12:00:00')) - new Date(d(bk.check_in) + 'T12:00:00')) / 86400000));
  const extras = await db.query('SELECT charge_date, description, amount FROM booking_charges WHERE booking_id = ? ORDER BY charge_date, id', [bk.id]);
  const pos = await db.query(`SELECT o.number, o.paid_at, o.total, o.tab_name FROM orders o JOIN payments p ON p.order_id = o.id JOIN payment_methods m ON m.id = p.method_id
    WHERE o.partner_id = ? AND m.kind = 'account' AND o.status = 'paid' AND o.paid_at >= ? GROUP BY o.id ORDER BY o.paid_at`, [bk.guest_id, d(bk.check_in)]);
  const bal = await db.one(`SELECT COALESCE(SUM(l.debit - l.credit), 0) b FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = '1100' AND l.partner_id = ?`, [bk.guest_id]);
  const room = round2(nightsSoFar * Number(bk.rate)), ex = round2(extras.reduce((a, x) => a + Number(x.amount), 0));
  const posTotal = round2(pos.reduce((a, x) => a + Number(x.total), 0));
  // the account balance already holds the restaurant charges (debit) and any deposit (credit)
  const paidAhead = round2(Math.max(0, posTotal - Number(bal.b)));
  return { booking: bk.number, room: bk.room_name, floor: bk.room_floor, check_in: d(bk.check_in), check_out: d(bk.check_out), rate: Number(bk.rate), nights: nightsSoFar,
    room_total: room, extras: extras.map(x => ({ date: d(x.charge_date), description: x.description, amount: Number(x.amount) })), extras_total: ex,
    restaurant: pos.map(x => ({ number: x.number, at: x.paid_at, total: Number(x.total), label: x.tab_name })), restaurant_total: posTotal,
    paid: paidAhead, balance: round2(room + ex + posTotal - paidAhead), company: !!bk.company_id };
}

async function roomOrder(sess, b, s) {
  const bk = await currentStay(sess);
  if (!bk) throw bad('Link your room first (scan the QR in your room)');
  const pending = await db.one(`SELECT COUNT(*) n FROM guest_requests WHERE room_id = ? AND kind = 'order' AND status = 'new'`, [sess.room_id]);
  if (Number(pending.n) >= 5) throw bad('Reception has not seen your earlier orders yet – please wait a moment');
  const priced = await db.tx(c => priceItems(c, b.items, bk.guest_id));
  const note = b.note ? String(b.note).trim().slice(0, 250) : null;
  const r = await db.query(`INSERT INTO guest_requests (kind, status, room_id, booking_id, guest_id, items, total, note) VALUES ('order', 'new', ?, ?, ?, ?, ?, ?)`,
    [sess.room_id, bk.id, sess.guest_id, JSON.stringify(priced.clean), priced.total, note]);
  let auto = false;
  if (s.auto_accept) { try { await accept(null, r.insertId, { auto: true }); auto = true; } catch (_) { /* reception accepts it */ } }
  return { id: r.insertId, total: priced.total, status: auto ? 'accepted' : 'new' };
}

/** room service: the order goes to the kitchen / bar, labelled with the room, and (by default) is charged to the room */
async function acceptRoom(c, user, q, { session_id, send = true, auto = false }) {
  const s = await settings(true);
  const bk = await c.one(`SELECT b.*, x.name room_name FROM bookings b JOIN rooms x ON x.id = b.room_id WHERE b.id = ?`, [q.booking_id]);
  if (!bk || bk.status !== 'checked_in') throw bad('The guest has checked out');
  const items = (typeof q.items === 'string' ? JSON.parse(q.items) : q.items) || [];
  let sid = null;
  if (session_id) sid = (await c.one(`SELECT id FROM pos_sessions WHERE id = ? AND status = 'open'`, [session_id]) || {}).id || null;
  if (!sid) sid = await guestSessionId(c);
  if (!sid) throw bad('Open a till session first');
  const pos = require('./pos');
  const orderId = await pos.saveOrder(c, user || GUEST, { session_id: sid, tab_name: `${bk.room_name} – room service`, mode: 'restaurant', partner_id: bk.guest_id,
    notes: q.note ? `Guest: ${q.note}`.slice(0, 250) : null, lines: items });
  if (send) await pos.sendToKitchen(c, orderId);
  let charged = false;
  if (s.room_charge) {
    const acct = await c.one(`SELECT id FROM payment_methods WHERE kind = 'account' AND active = 1 ORDER BY sort_order, id LIMIT 1`);
    if (acct) {
      const o = await c.one('SELECT total FROM orders WHERE id = ?', [orderId]);
      const sess = await c.one('SELECT user_id FROM pos_sessions WHERE id = ?', [sid]);
      // charging to the room keeps the kitchen tickets as they are (payOrder only sends lines that were still waiting)
      const who = user && user.id ? user : { id: sess.user_id, role: 'cashier' };
      const paid = await pos.payOrder(c, who, orderId, { payments: [{ method_id: acct.id, amount: Number(o.total) }] });
      if (await require('./smartel').afterSale(c, who, orderId, {}, paid)) setImmediate(() => require('./smartel').pushSoon());
      if (!send) await c.query(`UPDATE order_lines SET kitchen_status = 'pending', sent_at = NULL WHERE order_id = ? AND kitchen_status = 'sent'`, [orderId]);
      charged = true;
    }
  }
  await c.query(`UPDATE guest_requests SET status = ?, order_id = ?, handled_by = ?, handled_at = NOW() WHERE id = ?`, [auto ? 'info' : 'accepted', orderId, user ? user.id : null, q.id]);
  return { order_id: orderId, sent: !!send, charged_to_room: charged };
}

/** housekeeping, towels, maintenance, laundry, late check-out, wake-up call, the bill */
async function service(sess, b = {}) {
  const bk = await currentStay(sess);
  if (!bk) throw bad('Link your room first (scan the QR in your room)');
  const topic = TOPICS[b.topic] ? b.topic : 'other';
  const note = b.note ? String(b.note).trim().slice(0, 250) : null;
  if (topic === 'other' && !note) throw bad('Tell us what you need');
  const dup = await db.one(`SELECT id FROM guest_requests WHERE room_id = ? AND kind = 'service' AND topic = ? AND status = 'new' AND created_at > DATE_SUB(NOW(), INTERVAL 30 MINUTE)`, [sess.room_id, topic]);
  if (dup && topic !== 'other') return { id: dup.id, again: true };
  const r = await db.query(`INSERT INTO guest_requests (kind, status, room_id, booking_id, guest_id, topic, note) VALUES ('service', 'new', ?, ?, ?, ?, ?)`,
    [sess.room_id, bk.id, sess.guest_id, topic, note]);
  // "clean my room" also puts the room on the housekeeping list
  if (topic === 'clean') await db.query(`UPDATE rooms SET housekeeping = 'dirty' WHERE id = ? AND housekeeping = 'clean'`, [sess.room_id]);
  return { id: r.insertId };
}

async function roomCards(req) {
  const base = await require('./qr').baseUrl(req);
  const rows = await db.query('SELECT id, name, floor FROM rooms WHERE active = 1 ORDER BY name').catch(() => []);
  for (const x of rows) { x.token = await ensureRoomToken(x.id); x.url = `${base}/room/${x.token}`; x.qr_svg = await require('./qr').svg(x.url); }
  return rows;
}

let timer = null;
function startScheduler() {
  if (timer) clearInterval(timer);
  timer = setInterval(async () => {
    try {
      if (!db.isConnected()) return;
      for (const w of await db.query(`SELECT id FROM guest_requests WHERE status = 'waiting' AND created_at > DATE_SUB(NOW(), INTERVAL 2 HOUR)`)) await settlePay(w.id).catch(() => {});
    } catch (_) { /* table missing before the first migration */ }
  }, 30000);
  if (timer.unref) timer.unref();
}

module.exports = { settings, saveSettings, limited, register, login, forgot, reset, session, logout, wifi, wifiQrText, findTables, joinTable, tableByToken, currentOrder, menu,
  submitOrder, call, view, startPay, payStatus, cancelPay, simulatePay, settlePay, alerts, accept, decline, done, tableCards, newTableToken, routerFiles, guestList,
  resetGuestPassword, setGuestActive, startScheduler, cleanCell, cleanMac, isPrivateHost, joinRoom, currentStay, stayView, service, roomByToken, newRoomToken, TOPICS };
