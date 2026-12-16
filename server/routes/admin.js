// Auth, setup wizard, users, settings, email reports
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const setup = require('../services/setup');
const mailer = require('../services/mailer');
const logo = require('../services/logo');
const { ah, bad, today, pick } = require('../util');

// ---------- public (no login) ----------
const pub = express.Router();
const SEC = require('../services/security');
const ctxOf = req => ({ ip: req.ip, ua: req.get('user-agent') });
/** first-run set-up and database settings: from the office network, or with the set-up key */
async function setupGuard(req) {
  if (process.env.MALUTI_SETUP_KEY) return; // the key is checked where it is needed
  if (!(await SEC.isTrusted(req.ip))) throw Object.assign(new Error('Set S-ERP up from a computer on the office network (or on the server itself). Setting up from outside is switched off for safety.'), { status: 403 });
}

pub.get('/status', ah(async (req, res) => {
  const connected = db.isConnected();
  res.json({ connected, initialised: connected ? await setup.isInitialised() : false, version: require('../../package.json').version,
    db_config_editable: !!req.app.locals.configStore && !process.env.DB_HOST, setup_key_required: !!process.env.MALUTI_SETUP_KEY, embedded_available: !!req.app.locals.embeddedDb,
    embedded_running: !!(req.app.locals.embeddedDb && req.app.locals.embeddedDb.running()) });
}));

// First run: use the MySQL server that ships with the desktop app
pub.post('/db-embedded', ah(async (req, res) => {
  await setupGuard(req);
  const store = req.app.locals.configStore, emb = req.app.locals.embeddedDb;
  if (!store || !emb) throw bad('The built-in database is not available in this copy of S-ERP');
  if (db.isConnected() && await setup.isInitialised().catch(() => false)) throw bad('Already set up.');
  const cfg = await emb.start();
  await db.connect(cfg);
  await db.migrate();
  store.save({ db: cfg });
  res.json({ ok: true, initialised: await setup.isInitialised() });
}));

// Save DB connection (first run). Only allowed when not yet initialised.
pub.post('/db-config', ah(async (req, res) => {
  await setupGuard(req);
  const store = req.app.locals.configStore;
  if (!store || process.env.DB_HOST) throw bad('Database is configured by the server administrator');
  if (db.isConnected() && await setup.isInitialised().catch(() => false)) throw bad('Already set up. Change the database from Settings as an admin.');
  const cfg = pick(req.body, ['host', 'port', 'user', 'password', 'database']);
  cfg.port = Number(cfg.port || 3306); cfg.database = cfg.database || 'maluti_erp';
  await db.connect(cfg);
  await db.migrate();
  store.save({ db: cfg });
  res.json({ ok: true, initialised: await setup.isInitialised() });
}));

pub.post('/setup', ah(async (req, res) => {
  const { company, admin, demo } = req.body;
  await setupGuard(req);
  // hosted (web) version: only the person who has the set-up key from the server administrator can create the business
  if (process.env.MALUTI_SETUP_KEY && String(req.body.setup_key || '') !== process.env.MALUTI_SETUP_KEY) throw Object.assign(new Error('The set-up key is wrong. Ask whoever installed the server for it.'), { status: 403 });
  if (!admin || !admin.username || !admin.password || admin.password.length < 6) throw bad('Admin username and a password of at least 6 characters are required');
  await setup.initialise({ company: company || {}, admin, demo: !!demo });
  // remember the kinds of business for the setup guide; butchery mode is switched on straight away
  const types = Array.isArray(req.body.business_types) ? req.body.business_types : [];
  // a brand-new business: only the modules its types need are switched on
  const ent = require('../services/entity').byKey((company || {}).entity_type);
  if (types.length) { const M = require('../services/modules'); await M.save({ types, modules: [...new Set([...M.defaultsFor(types), ...((ent && ent.suggest) || [])])] }); }
  if (ent) { const T = require('../services/tax'); await T.saveSettings({ ...(await T.settings()), entity: ent.tax }).catch(() => {}); }
  const A = require('../services/activation'); await A.get();
  // activation with the My Wallet agent number and password (the wizard asks for them; demo installs may skip)
  const adminRow = await db.one('SELECT id, role FROM users WHERE username = ?', [admin.username]);
  await A.initialise({ id: adminRow.id, role: 'admin', permissions: ['*'] }, { demo: !!demo, mywallet: req.body.mywallet });
  const k = req.body.kyc || {};
  if (k.path === 'merchant' && k.merchant_no) await A.save({ kyc: { path: 'merchant', merchant_no: String(k.merchant_no).slice(0, 40), merchant_phone: String(k.merchant_phone || '').slice(0, 40) } });
  else if (k.path === 'documents') await A.save({ kyc: { path: 'documents' } });
  if (types.includes('butchery')) { const B = require('../services/butchery'); await db.setSetting('butchery', { ...(await B.settings()), enabled: true }); }
  res.json(await auth.login(admin.username, admin.password));
}));

pub.post('/login', ah(async (req, res) => {
  // every login, good or bad, goes into the audit trail with the IP address
  try {
    const out = await auth.login(req.body.username, req.body.password, ctxOf(req));
    if (out.token) db.query(`INSERT INTO audit_log (user_id, action, entity, details, ip) VALUES (?, 'login', 'users', ?, ?)`, [out.user.id, JSON.stringify({ username: out.user.username, remote: out.remote }), String(req.ip || '').slice(0, 64)]).catch(() => {});
    res.json(out);
  } catch (e) {
    if (e.status === 401) db.query(`INSERT INTO audit_log (action, entity, details, ip) VALUES ('login_failed', 'users', ?, ?)`, [JSON.stringify({ username: String(req.body.username || '').slice(0, 60) }), String(req.ip || '').slice(0, 64)]).catch(() => {});
    throw e;
  }
}));
// the second step: the code from the authenticator app
pub.post('/login/code', ah(async (req, res) => {
  try {
    const out = await auth.loginCode(req.body.ticket, req.body.code, ctxOf(req));
    db.query(`INSERT INTO audit_log (user_id, action, entity, details, ip) VALUES (?, 'login', 'users', ?, ?)`, [out.user.id, JSON.stringify({ username: out.user.username, remote: out.remote, two_factor: true }), String(req.ip || '').slice(0, 64)]).catch(() => {});
    res.json(out);
  } catch (e) {
    if (e.status === 401) db.query(`INSERT INTO audit_log (action, entity, details, ip) VALUES ('login_failed', 'users', ?, ?)`, [JSON.stringify({ step: 'code' }), String(req.ip || '').slice(0, 64)]).catch(() => {});
    throw e;
  }
}));
pub.post('/pin-login', ah(async (req, res) => res.json(await auth.pinLogin(req.body.user_id, req.body.pin, ctxOf(req)))));
// staff list for the PIN lock screen (names only) – only shown on the office network
pub.get('/pin-users', ah(async (req, res) => {
  if (db.isConnected() && !(await SEC.isTrusted(req.ip)) && !(await SEC.settings()).pin_remote) return res.json([]);
  res.json(await db.query('SELECT id, name, role FROM users WHERE active = 1 AND pin_hash IS NOT NULL ORDER BY name'));
}));
// where am I signing in from? (the sign-in screen explains the rules away from the office)
pub.get('/where', ah(async (req, res) => res.json({ office: await SEC.isTrusted(req.ip) })));
pub.get('/company', ah(async (req, res) => res.json(await logo.companyWithLogo())));
// company logo as an image (used on login screen, receipts, invoices)
pub.get('/company/logo', ah(async (req, res) => {
  const l = db.isConnected() ? await logo.binary() : null;
  if (!l) return res.status(404).json({ error: 'No logo' });
  res.set('Content-Type', l.mime).set('Cache-Control', 'no-cache').set('X-Content-Type-Options', 'nosniff').send(l.buffer);
}));

// ---------- authenticated ----------
const priv = express.Router();

priv.get('/me', (req, res) => res.json(req.user));
priv.post('/logout', ah(async (req, res) => { await db.query('DELETE FROM auth_tokens WHERE token = ?', [req.token]); res.json({ ok: true }); }));
priv.post('/me/password', ah(async (req, res) => {
  const u = await db.one('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!require('bcryptjs').compareSync(req.body.current || '', u.password_hash)) throw bad('Current password is wrong');
  if (!req.body.password || req.body.password.length < 6) throw bad('New password must be at least 6 characters');
  await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [auth.hash(req.body.password), u.id]);
  res.json({ ok: true });
}));

priv.get('/users', auth.requirePerm('users'), ah(async (req, res) => {
  const rows = await db.query('SELECT * FROM users ORDER BY name');
  res.json(rows.map(auth.publicUser));
}));
priv.post('/users', auth.requirePerm('users'), ah(async (req, res) => {
  const b = req.body;
  if (!b.name || !b.username || !b.password) throw bad('Name, username and password are required');
  if (b.role === 'admin' && req.user.role !== 'admin') throw bad('Only an admin can create admins');
  if (b.pin && !/^\d{4,6}$/.test(String(b.pin))) throw bad('PIN must be 4–6 digits');
  await db.query('INSERT INTO users (name, username, email, password_hash, pin_hash, role, location_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [b.name, b.username, b.email || null, auth.hash(b.password), b.pin ? auth.hash(b.pin) : null, b.role || 'cashier', b.location_id || null]);
  res.json({ ok: true });
}));
priv.put('/users/:id', auth.requirePerm('users'), ah(async (req, res) => {
  const b = req.body; const sets = [], args = [];
  const target = await db.one('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!target) throw bad('User not found');
  if ((target.role === 'admin' || b.role === 'admin') && req.user.role !== 'admin') throw bad('Only an admin can change admins');
  for (const k of ['name', 'username', 'email', 'role', 'active']) if (b[k] !== undefined) { sets.push(`${k} = ?`); args.push(b[k]); }
  if (b.location_id !== undefined) { sets.push('location_id = ?'); args.push(b.location_id || null); }
  if (b.password) { sets.push('password_hash = ?'); args.push(auth.hash(b.password)); }
  if (b.pin) { if (!/^\d{4,6}$/.test(String(b.pin))) throw bad('PIN must be 4–6 digits'); sets.push('pin_hash = ?'); args.push(auth.hash(b.pin)); }
  if (b.clear_pin) sets.push('pin_hash = NULL');
  if (sets.length) await db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...args, req.params.id]);
  if (b.active === 0 || b.active === false) await db.query('DELETE FROM auth_tokens WHERE user_id = ?', [req.params.id]);
  res.json({ ok: true });
}));

priv.get('/settings', auth.requirePerm('settings'), ah(async (req, res) => {
  const email = await mailer.getEmailSettings();
  res.json({ company: await db.getSetting('company', {}), email: { ...email, smtp_pass: email.smtp_pass ? '********' : '' },
    pos: await db.getSetting('pos', { require_pin_between_sales: false, print_kitchen_tickets: false, allow_negative_stock: true }) });
}));
priv.put('/settings/:key', auth.requirePerm('settings'), ah(async (req, res) => {
  const key = req.params.key;
  if (!['company', 'email', 'pos'].includes(key)) throw bad('Unknown settings group');
  let v = req.body;
  if (key === 'email') {
    const cur = await mailer.getEmailSettings();
    if (v.smtp_pass === '********') v.smtp_pass = cur.smtp_pass;
    if (typeof v.recipients === 'string') v.recipients = v.recipients.split(/[,;\s]+/).filter(Boolean);
    v = { ...cur, ...v };
  }
  let entityChanged = null;
  if (key === 'company') {
    const E = require('../services/entity'), cur = (await db.getSetting('company', {})) || {};
    if (v.entity_type !== undefined && v.entity_type !== '' && v.entity_type !== null && !E.byKey(v.entity_type)) throw bad('Unknown kind of organisation');
    if (v.entity_type && v.entity_type !== cur.entity_type) entityChanged = E.byKey(v.entity_type);
  }
  await db.setSetting(key, v);
  if (key === 'email') await mailer.schedule();
  // a new kind of organisation changes the income-tax treatment in the tax centre
  if (entityChanged) { const T = require('../services/tax'); await T.saveSettings({ ...(await T.settings()), entity: entityChanged.tax }).catch(() => {}); }
  res.json({ ok: true });
}));
priv.get('/settings-qr', auth.requirePerm('settings'), ah(async (req, res) => {
  const q = require('../services/qr');
  res.json({ settings: await q.settings(), lan_urls: q.lanUrls(req.app.locals.port || 8069), effective_base_url: await q.baseUrl(req) });
}));
priv.put('/settings-qr', auth.requirePerm('settings'), ah(async (req, res) => {
  const q = require('../services/qr');
  const v = { ...(await q.settings()), ...pick(req.body, ['receipt_qr', 'base_url', 'receipt_qr_text', 'pay_qr']) };
  v.receipt_qr = !!v.receipt_qr; v.pay_qr = !!v.pay_qr;
  if (v.base_url && !/^https?:\/\/[^\s]+$/i.test(v.base_url)) throw bad('Public address must start with http:// or https://');
  await db.setSetting('qr', v);
  res.json(v);
}));
priv.put('/settings-logo', auth.requirePerm('settings'), ah(async (req, res) => {
  const r = await logo.save(req.body.data_url);
  await db.query(`INSERT INTO audit_log (user_id, action, entity) VALUES (?, 'logo.upload', 'settings')`, [req.user.id]);
  res.json(r);
}));
priv.delete('/settings-logo', auth.requirePerm('settings'), ah(async (req, res) => {
  await logo.remove();
  await db.query(`INSERT INTO audit_log (user_id, action, entity) VALUES (?, 'logo.remove', 'settings')`, [req.user.id]);
  res.json({ ok: true });
}));
priv.post('/email/test', auth.requirePerm('settings'), ah(async (req, res) => {
  if (!req.body.to) throw bad('Enter an address to send the test to');
  await mailer.sendTest(req.body.to);
  res.json({ ok: true });
}));
priv.post('/email/eod', auth.requirePerm('reports'), ah(async (req, res) => {
  res.json(await mailer.sendEod(req.body.date || today(), { recipients: req.body.recipients, kind: 'eod-manual' }));
}));
priv.get('/email/log', auth.requirePerm('settings'), ah(async (req, res) => {
  res.json(await db.query('SELECT * FROM email_log ORDER BY id DESC LIMIT 100'));
}));
priv.get('/audit', auth.requirePerm('settings'), ah(async (req, res) => {
  res.json(await db.query('SELECT a.*, u.name user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300'));
}));

// Online access: Cloudflare Tunnel (S-ERP runs and watches cloudflared)
const tunnel = require('../services/tunnel');
priv.use('/tunnel', (req, res, next) => { tunnel.setApp(req.app); next(); });
priv.get('/tunnel', auth.requirePerm('settings'), ah(async (req, res) => res.json(await tunnel.status())));
priv.put('/tunnel', auth.requirePerm('settings'), ah(async (req, res) => res.json(await tunnel.save(req.body || {}))));
priv.post('/tunnel/install', auth.requirePerm('settings'), ah(async (req, res) => { await tunnel.install(); res.json(await tunnel.status()); }));
priv.post('/tunnel/restart', auth.requirePerm('settings'), ah(async (req, res) => { await tunnel.stop(); await tunnel.start(); res.json(await tunnel.status()); }));

// Store setup guide
priv.get('/setup-guide', auth.requirePerm('settings'), ah(async (req, res) => res.json(await require('../services/guide').guide())));
priv.put('/setup-guide', auth.requirePerm('settings'), ah(async (req, res) => res.json(await require('../services/guide').save(req.body || {}))));

// Back up the built-in database (desktop app with built-in MySQL)
priv.post('/backup', auth.requirePerm('settings'), ah(async (req, res) => {
  const emb = req.app.locals.embeddedDb;
  if (!emb || !emb.running()) throw bad('Backups from here are for the built-in database. For your own MySQL server use mysqldump or MySQL Workbench.');
  res.json({ file: await emb.backup() });
}));

module.exports = { pub, priv };
