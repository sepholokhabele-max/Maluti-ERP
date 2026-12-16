// Thuso, the S-ERP assistant: chat, insights, actions to confirm, scheduled jobs, AI and WhatsApp settings.
const express = require('express');
const db = require('../db');
const { ah, bad, notFound } = require('../util');
const { requirePerm, can } = require('../auth');
const M = require('../services/modules');
const agent = require('../services/assistant/agent');
const I = require('../services/assistant/insights');
const A = require('../services/assistant/actions');
const llm = require('../services/assistant/llm');
const WA = require('../services/assistant/whatsapp');

const r = express.Router();
const ADMIN = requirePerm('settings');
const json = v => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch (_) { return null; } })() : v);

r.use('/assistant', (req, res, next) => { A.setApp(req.app); next(); });

r.get('/assistant/status', ah(async (req, res) => {
  const s = await llm.settings();
  const unseen = await db.one(`SELECT COUNT(*) n FROM ai_insight_log WHERE day = CURDATE() AND severity IN ('bad','warn') AND created_at > COALESCE((SELECT seen_at FROM ai_user_state WHERE user_id = ?), '2000-01-01')`, [req.user.id]).catch(() => ({ n: 0 }));
  res.json({ enabled: s.enabled, mode: llm.ready(s) ? 'ai' : 'offline', provider: s.provider, model: llm.ready(s) ? s.model : null, share_figures: s.share_figures, name: agent.NAME, unseen: Number(unseen.n || 0), admin: can(req.user, 'settings') });
}));

/* ---- chat ---- */
r.post('/assistant/chat', ah(async (req, res) => {
  const s = await llm.settings(); if (!s.enabled) throw bad('The assistant is switched off (Assistant → Settings)');
  const b = req.body || {};
  const screens = Array.isArray(b.screens) ? b.screens.slice(0, 120).map(x => ({ href: String(x.href || '').slice(0, 80), label: String(x.label || '').slice(0, 80) })).filter(x => x.href.startsWith('#/')) : [];
  res.json(await agent.chat({ user: req.user, message: b.message, conversation_id: Number(b.conversation_id) || null, screens, route: String(b.route || '').slice(0, 80), lang: ['en', 'st', 'both'].includes(b.lang) ? b.lang : 'en', token: req.token, channel: 'web' }));
}));
r.get('/assistant/conversations', ah(async (req, res) => res.json(await db.query(`SELECT id, title, channel, created_at, updated_at FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50`, [req.user.id]))));
r.get('/assistant/conversations/:id', ah(async (req, res) => {
  const c = await db.one('SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]); if (!c) throw notFound('Conversation');
  const msgs = await db.query('SELECT id, role, text, cards, mode, created_at FROM ai_messages WHERE conversation_id = ? ORDER BY id', [c.id]);
  // show each action card with its current state
  const acts = Object.fromEntries((await db.query('SELECT id, status, result FROM ai_actions WHERE conversation_id = ?', [c.id])).map(a => [a.id, a]));
  for (const m of msgs) { m.cards = (json(m.cards) || []).map(k => k.type === 'action' && acts[k.id] ? { ...k, status: acts[k.id].status, result: json(acts[k.id].result) } : k); }
  res.json({ ...c, messages: msgs });
}));
r.delete('/assistant/conversations/:id', ah(async (req, res) => {
  await db.query('DELETE FROM ai_conversations WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]); res.json({ ok: true });
}));

/* ---- insights ---- */
r.get('/assistant/insights', ah(async (req, res) => {
  const list = await I.compute(req.user, { fresh: req.query.fresh === '1' });
  await db.query('INSERT INTO ai_user_state (user_id, seen_at) VALUES (?, NOW()) ON DUPLICATE KEY UPDATE seen_at = NOW()', [req.user.id]).catch(() => {});
  res.json(list);
}));
r.get('/assistant/insights/history', ah(async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 14));
  const rows = await db.query(`SELECT day, ikey, severity, title FROM ai_insight_log WHERE day >= DATE_SUB(CURDATE(), INTERVAL ? DAY) ORDER BY day DESC, FIELD(severity,'bad','warn','good','info')`, [days]);
  const allowed = new Set((await I.compute(req.user)).map(i => i.key));
  const areaOf = k => ({ sales_week: 'sales', sales_category_drop: 'sales', busy_hours: 'sales', top_products: 'sales', gross_margin: 'margin', below_cost: 'margin', low_stock: 'stock', dead_stock: 'stock', expiring: 'stock', unpriced: 'stock',
    overdue_debtors: 'money', payables: 'money', cash_variance: 'cash', stale_sessions: 'cash', refund_pattern: 'cash', lapsed_customers: 'customers', setup: 'setup' })[k];
  res.json(rows.filter(x => allowed.has(x.ikey) || can(req.user, I.AREAS[areaOf(x.ikey)] || 'settings')));
}));

/* ---- actions (always confirmed by the person) ---- */
r.get('/assistant/actions/catalog', ah(async (req, res) => res.json(A.catalogFor(req.user, (await M.get()).modules))));
r.post('/assistant/actions', ah(async (req, res) => {
  res.json(await A.propose({ action: req.body.action, params: req.body.params || {}, user: req.user, mods: (await M.get()).modules, conversation_id: req.body.conversation_id || null, token: req.token }));
}));
r.post('/assistant/actions/:id/confirm', ah(async (req, res) => res.json(await A.decide(Number(req.params.id), req.user, req.token, true))));
r.post('/assistant/actions/:id/cancel', ah(async (req, res) => res.json(await A.decide(Number(req.params.id), req.user, req.token, false))));
r.get('/assistant/actions', ah(async (req, res) => {
  const all = can(req.user, 'settings') && req.query.all === '1';
  res.json(await db.query(`SELECT a.id, a.action, a.summary, a.status, a.result, a.created_at, a.decided_at, u.name user_name FROM ai_actions a JOIN users u ON u.id = a.user_id ${all ? '' : 'WHERE a.user_id = ?'} ORDER BY a.id DESC LIMIT 200`, all ? [] : [req.user.id]));
}));

/* ---- scheduled jobs ---- */
r.get('/assistant/automations', ah(async (req, res) => {
  const all = can(req.user, 'settings');
  const rows = await db.query(`SELECT a.*, u.name user_name FROM ai_automations a JOIN users u ON u.id = a.user_id ${all ? '' : 'WHERE a.user_id = ?'} ORDER BY a.id`, all ? [] : [req.user.id]);
  res.json(rows.map(x => ({ ...x, params: json(x.params) || {}, when: A.describeSchedule({ every: x.every, at: x.at_time, weekday: x.weekday, monthday: x.monthday }), mine: x.user_id === req.user.id })));
}));
r.post('/assistant/automations', ah(async (req, res) => {
  // set up from the Automations tab: same checks as from the chat, confirmed straight away by pressing Save
  const p = await A.propose({ action: 'schedule', params: req.body || {}, user: req.user, mods: (await M.get()).modules, token: req.token });
  if (!p.ok) throw bad(p.summary);
  res.json(await A.decide(p.id, req.user, req.token, true));
}));
const own = async (req) => { const a = await db.one('SELECT * FROM ai_automations WHERE id = ?', [req.params.id]); if (!a || (a.user_id !== req.user.id && !can(req.user, 'settings'))) throw notFound('Automation'); return a; };
r.put('/assistant/automations/:id', ah(async (req, res) => {
  const a = await own(req), b = req.body || {};
  const s = A.normSchedule({ every: b.every || a.every, at: b.at || a.at_time, weekday: b.weekday ?? a.weekday, monthday: b.monthday ?? a.monthday });
  await db.query('UPDATE ai_automations SET enabled = ?, every = ?, at_time = ?, weekday = ?, monthday = ?, params = ?, notify_whatsapp = ?, next_run_at = ? WHERE id = ?',
    [b.enabled === undefined ? a.enabled : (b.enabled ? 1 : 0), s.every, s.at, s.weekday, s.monthday, JSON.stringify(b.params || json(a.params) || {}), b.notify_whatsapp === undefined ? a.notify_whatsapp : (b.notify_whatsapp ? 1 : 0), A.nextRun(s), a.id]);
  res.json({ ok: true });
}));
r.post('/assistant/automations/:id/run', ah(async (req, res) => {
  const a = await own(req); await db.query('UPDATE ai_automations SET next_run_at = NOW() WHERE id = ?', [a.id]); await A.runDue();
  res.json(await db.one('SELECT last_run_at, last_status, last_result FROM ai_automations WHERE id = ?', [a.id]));
}));
r.delete('/assistant/automations/:id', ah(async (req, res) => { const a = await own(req); await db.query('DELETE FROM ai_automations WHERE id = ?', [a.id]); res.json({ ok: true }); }));

/* ---- AI settings ---- */
r.get('/assistant/settings', ADMIN, ah(async (req, res) => res.json(await llm.publicSettings())));
r.put('/assistant/settings', ADMIN, ah(async (req, res) => res.json(await llm.saveSettings(req.body || {}))));
r.post('/assistant/settings/test', ADMIN, ah(async (req, res) => {
  const s = await llm.settings(); if (!llm.ready(s)) throw bad('Choose a provider and enter the API key first');
  const t0 = Date.now();
  try {
    const r2 = await llm.complete(s, { system: 'Reply with one short sentence.', messages: [{ role: 'user', content: 'Say hello to the S-ERP team in Lesotho.' }], tools: [] });
    res.json({ ok: true, ms: Date.now() - t0, reply: r2.content.filter(b => b.type === 'text').map(b => b.text).join(' ').slice(0, 300) });
  } catch (e) { throw bad(e.message); }
}));
r.get('/assistant/usage', ADMIN, ah(async (req, res) => res.json(await db.query(`SELECT DATE(m.created_at) day, COUNT(*) answers, SUM(m.mode = 'ai') ai_answers, SUM(m.tokens_in) tokens_in, SUM(m.tokens_out) tokens_out
  FROM ai_messages m WHERE m.role = 'assistant' AND m.created_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY) GROUP BY day ORDER BY day DESC`))));

/* ---- WhatsApp ---- */
r.get('/assistant/whatsapp/settings', ADMIN, ah(async (req, res) => res.json(await WA.publicSettings())));
r.put('/assistant/whatsapp/settings', ADMIN, ah(async (req, res) => res.json(await WA.saveSettings(req.body || {}))));
r.get('/assistant/whatsapp/me', ah(async (req, res) => res.json(await WA.myLink(req.user))));
r.post('/assistant/whatsapp/link', ah(async (req, res) => res.json(await WA.startLink(req.user, req.body.phone))));
r.delete('/assistant/whatsapp/link', ah(async (req, res) => { await WA.unlink(req.user.id); res.json({ ok: true }); }));
r.post('/assistant/whatsapp/test', ah(async (req, res) => { const out = await WA.notify(req.user.id, `Test message from S-ERP for ${req.user.name}. WhatsApp works ✅`); if (!out.sent) throw bad('Not sent: ' + out.why); res.json(out); }));
r.get('/assistant/whatsapp/links', ADMIN, ah(async (req, res) => res.json(await db.query(`SELECT l.id, l.user_id, u.name, u.role, l.phone, l.status, l.linked_at, l.last_inbound_at FROM ai_wa_links l JOIN users u ON u.id = l.user_id WHERE l.status IN ('active','pending') ORDER BY u.name`))));
r.delete('/assistant/whatsapp/links/:user_id', ADMIN, ah(async (req, res) => { await WA.unlink(Number(req.params.user_id)); res.json({ ok: true }); }));
r.get('/assistant/whatsapp/log', ADMIN, ah(async (req, res) => res.json(await db.query(`SELECT g.id, g.direction, g.phone, u.name user_name, g.body, g.status, g.error, g.created_at FROM ai_wa_log g LEFT JOIN users u ON u.id = g.user_id ORDER BY g.id DESC LIMIT 200`))));

/* ---- Meta's webhook (public: checked with the app secret) ---- */
const pub = express.Router();
pub.get('/whatsapp/webhook', ah(async (req, res) => {
  const s = await WA.settings();
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] && req.query['hub.verify_token'] === s.verify_token) return res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
  res.sendStatus(403);
}));
pub.post('/whatsapp/webhook', ah(async (req, res) => {
  const s = await WA.settings();
  if (!s.enabled || !WA.verifySignature(s, req.rawBody, req.headers['x-hub-signature-256'])) return res.sendStatus(s.enabled ? 401 : 404);
  A.setApp(req.app);
  res.sendStatus(200); // answer Meta at once; replies go out as new messages
  WA.receive(req.body).catch(e => console.error('[whatsapp] webhook:', e.message));
}));

/* ---- background: due jobs every minute, the day's insights logged each morning ---- */
let started = false;
function startScheduler(app) {
  if (started) return; started = true; A.setApp(app);
  setInterval(() => A.runDue().catch(e => console.error('[assistant] jobs:', e.message)), 60000).unref();
  let lastLog = null;
  setInterval(async () => {
    if (!db.isConnected()) return;
    const d = I.day(0); if (lastLog === d || new Date().getHours() < 6) return;
    try { if ((await llm.settings()).daily_log) await I.logToday(); lastLog = d; } catch (e) { console.error('[assistant] insights log:', e.message); }
  }, 300000).unref();
}

module.exports = { router: r, pub, startScheduler };
