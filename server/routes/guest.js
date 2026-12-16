// Guest Wi-Fi and ordering from the table (see services/guest.js).
//   pub   – the guests' phones: /api/guest/* (own sign-in, no staff login) and /t/<table code> (the QR on the table)
//   till  – waiters: /api/pos/guest-requests (alerts, accept / decline / done)
//   admin – Settings → Guest Wi-Fi & table ordering: /api/guest-admin/*
const express = require('express');
const db = require('../db');
const { requirePerm } = require('../auth');
const { ah, bad } = require('../util');
const G = require('../services/guest');

const ctxOf = req => ({ ip: req.ip, ua: req.headers['user-agent'] });
const tokenOf = req => String(req.headers['x-guest-token'] || '');

// ============================================================ guests' phones
const pub = express.Router();
pub.use((req, res, next) => {
  res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
  const heavy = req.method !== 'GET';
  if (G.limited(req.ip, heavy ? 'gpost' : 'gget', heavy ? 40 : 240)) return res.status(429).json({ error: 'Too many requests – wait a minute' });
  next();
});
const signedIn = ah(async (req, res, next) => { req.guest = await G.session(tokenOf(req)); next(); });

pub.get('/info', ah(async (req, res) => {
  const s = await G.settings(true);
  const c = (await db.getSetting('company', {})) || {};
  const logo = await require('../services/logo').get().catch(() => null);
  const table = req.query.t ? await G.tableByToken(req.query.t) : null;
  const room = req.query.r ? await G.roomByToken(req.query.r) : null;
  const counts = await db.one(`SELECT (SELECT COUNT(*) FROM restaurant_tables WHERE active = 1) tables, (SELECT COUNT(*) FROM rooms WHERE active = 1) rooms`).catch(() => ({ tables: 0, rooms: 0 }));
  let me = null;
  if (tokenOf(req)) me = await G.session(tokenOf(req)).then(x => ({ name: x.name })).catch(() => null);
  res.json({ enabled: !!s.enabled, company: { name: c.name || '', address: c.address || '', phone: c.phone || '', currency: c.currency_symbol || 'M' },
    logo: logo ? logo.data_url : null, welcome: s.welcome || '', require_qr: !!s.require_qr, wifi: { mode: s.wifi.mode, ssid: s.wifi.mode === 'off' ? '' : s.wifi.ssid },
    table: table ? { name: table.name, floor: table.floor } : null, table_code_ok: req.query.t ? !!table : null,
    room: room ? { name: room.name, floor: room.floor } : null, room_code_ok: req.query.r ? !!room : null,
    has_tables: Number(counts.tables) > 0, has_rooms: !!s.rooms && Number(counts.rooms) > 0, me });
}));
pub.post('/register', ah(async (req, res) => {
  if (G.limited(req.ip, 'greg', 6)) return res.status(429).json({ error: 'Too many sign-ups from this phone – wait a minute' });
  res.json(await G.register(req.body || {}, ctxOf(req)));
}));
pub.post('/login', ah(async (req, res) => {
  if (G.limited(req.ip, 'glogin', 12)) return res.status(429).json({ error: 'Too many tries – wait a minute' });
  res.json(await G.login(req.body || {}, ctxOf(req)));
}));
pub.post('/forgot', ah(async (req, res) => {
  if (G.limited(req.ip, 'gforgot', 3)) return res.status(429).json({ error: 'Too many tries – wait a minute' });
  res.json(await G.forgot(req.body || {}));
}));
pub.post('/reset', ah(async (req, res) => {
  if (G.limited(req.ip, 'greset', 8)) return res.status(429).json({ error: 'Too many tries – wait a minute' });
  res.json(await G.reset(req.body || {}, ctxOf(req)));
}));
pub.post('/logout', ah(async (req, res) => { await G.logout(tokenOf(req)); res.json({ ok: true }); }));

pub.get('/me', signedIn, ah(async (req, res) => res.json(await G.view(req.guest))));
pub.post('/wifi', signedIn, ah(async (req, res) => res.json(await G.wifi(req.guest, req.body || {}))));
pub.post('/table', signedIn, ah(async (req, res) => res.json(await G.joinTable(req.guest, req.body || {}))));
pub.post('/table/leave', signedIn, ah(async (req, res) => {
  await db.query('UPDATE guest_sessions SET table_id = NULL, order_id = NULL, joined_at = NULL, via_qr = 0 WHERE token = ?', [req.guest.token]);
  res.json({ ok: true });
}));
pub.post('/room', signedIn, ah(async (req, res) => res.json(await G.joinRoom(req.guest, req.body || {}))));
pub.post('/room/leave', signedIn, ah(async (req, res) => {
  await db.query('UPDATE guest_sessions SET room_id = NULL, booking_id = NULL WHERE token = ?', [req.guest.token]);
  res.json({ ok: true });
}));
pub.post('/service', signedIn, ah(async (req, res) => res.json(await G.service(req.guest, req.body || {}))));
pub.get('/menu', ah(async (req, res) => {
  if (!(await G.settings(true)).enabled) throw bad('The online menu is switched off');
  res.json(await G.menu());
}));
pub.post('/order', signedIn, ah(async (req, res) => res.json(await G.submitOrder(req.guest, req.body || {}))));
pub.post('/call', signedIn, ah(async (req, res) => res.json(await G.call(req.guest, req.body || {}))));
pub.post('/pay', signedIn, ah(async (req, res) => res.json(await G.startPay(req.guest, req.body || {}))));
pub.get('/pay/:id(\\d+)', signedIn, ah(async (req, res) => res.json(await G.payStatus(req.guest, Number(req.params.id)))));
pub.post('/pay/:id(\\d+)/cancel', signedIn, ah(async (req, res) => res.json(await G.cancelPay(req.guest, Number(req.params.id)))));
pub.post('/pay/:id(\\d+)/simulate', signedIn, ah(async (req, res) => res.json(await G.simulatePay(req.guest, Number(req.params.id), (req.body || {}).outcome))));

/** the QR on each table: /t/<code> opens the guest page for that table */
const page = express.Router();
page.get('/t/:token', (req, res) => res.redirect(302, `/guest/?t=${encodeURIComponent(String(req.params.token).slice(0, 40))}`));
// the QR in each hotel / lodge room
page.get('/room/:token', (req, res) => res.redirect(302, `/guest/?r=${encodeURIComponent(String(req.params.token).slice(0, 40))}`));

// ============================================================ waiters (mounted under /api/pos – needs POS access)
const till = express.Router();
till.get('/guest-requests', ah(async (req, res) => res.json(await G.alerts())));
till.post('/guest-requests/:id(\\d+)/accept', ah(async (req, res) => res.json(await G.accept(req.user, Number(req.params.id), { session_id: req.body.session_id, send: req.body.send !== false }))));
till.post('/guest-requests/:id(\\d+)/decline', ah(async (req, res) => res.json(await G.decline(req.user, Number(req.params.id), req.body.reason))));
till.post('/guest-requests/:id(\\d+)/done', ah(async (req, res) => res.json(await G.done(req.user, Number(req.params.id)))));

// ============================================================ front desk (Rooms → Front desk): requests from guests in their rooms
const RM = requirePerm('rooms');
const desk = express.Router();
desk.get('/rooms/guest-requests', RM, ah(async (req, res) => res.json((await G.alerts()).filter(q => q.room_id))));
desk.post('/rooms/guest-requests/:id(\\d+)/accept', RM, ah(async (req, res) => res.json(await G.accept(req.user, Number(req.params.id), { send: req.body.send !== false }))));
desk.post('/rooms/guest-requests/:id(\\d+)/decline', RM, ah(async (req, res) => res.json(await G.decline(req.user, Number(req.params.id), req.body.reason))));
desk.post('/rooms/guest-requests/:id(\\d+)/done', RM, ah(async (req, res) => res.json(await G.done(req.user, Number(req.params.id)))));

// ============================================================ settings
const admin = express.Router();
admin.use(desk);
const SET = requirePerm('settings');
admin.get('/guest-admin/settings', SET, ah(async (req, res) => res.json(await G.settings())));
admin.put('/guest-admin/settings', SET, ah(async (req, res) => res.json(await G.saveSettings(req.body || {}))));
admin.get('/guest-admin/tables', SET, ah(async (req, res) => res.json(await G.tableCards(req))));
admin.post('/guest-admin/rooms/:id(\\d+)/new-code', SET, ah(async (req, res) => res.json({ token: await G.newRoomToken(Number(req.params.id)) })));
admin.post('/guest-admin/tables/:id(\\d+)/new-code', SET, ah(async (req, res) => res.json({ token: await G.newTableToken(Number(req.params.id)) })));
admin.get('/guest-admin/router', SET, ah(async (req, res) => res.json(await G.routerFiles(req))));
admin.get('/guest-admin/guests', requirePerm('settings|crm'), ah(async (req, res) => res.json(await G.guestList())));
admin.post('/guest-admin/guests/:id(\\d+)/reset-password', requirePerm('settings|pos'), ah(async (req, res) => res.json(await G.resetGuestPassword(Number(req.params.id)))));
admin.put('/guest-admin/guests/:id(\\d+)', SET, ah(async (req, res) => res.json(await G.setGuestActive(Number(req.params.id), !!req.body.active))));
// waiters find a guest by cell number to reset a forgotten password at the table
admin.get('/guest-admin/find', requirePerm('settings|pos'), ah(async (req, res) => {
  const cell = G.cleanCell(req.query.cell);
  if (!cell) throw bad('Enter the guest’s cell number');
  res.json(await db.one('SELECT id, name, cell, active FROM guests WHERE cell = ?', [cell]) || null);
}));

module.exports = { pub, page, till, admin };
