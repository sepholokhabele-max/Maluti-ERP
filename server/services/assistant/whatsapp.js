// WhatsApp for Thuso: people with a linked number can ask questions, get the business brief and run everyday jobs
// from their phone. Uses the official WhatsApp Business Cloud API (Meta).
//
// Safety:
//  • Meta's webhook calls are checked with the app secret (X-Hub-Signature-256) – anything unsigned is ignored.
//  • A number only works once its owner linked it: signed in to S-ERP they get a code, and send "LINK <code>" from that phone.
//  • Each person is limited to their own role's permissions, the remote-work rules (Access & security) and the roles
//    the administrator allowed on WhatsApp. Changes still need a reply "YES <number>" to the preview.
//  • Every message in and out is logged (Assistant → WhatsApp → Log).
const crypto = require('crypto');
const db = require('../../db');
const auth = require('../../auth');

const DEFAULTS = { enabled: false, phone_number_id: '', display_number: '', access_token: '', app_secret: '', verify_token: '', graph_version: 'v21.0',
  roles: ['admin', 'manager'], template_name: '', template_lang: 'en' };
const graphBase = () => process.env.MALUTI_WA_GRAPH_URL || 'https://graph.facebook.com';

async function settings() {
  const s = { ...DEFAULTS, ...((await db.getSetting('whatsapp', {})) || {}) };
  if (!s.verify_token) { s.verify_token = crypto.randomBytes(16).toString('hex'); await db.setSetting('whatsapp', s); }
  return s;
}
async function publicSettings() {
  const s = await settings();
  return { ...s, access_token: '', access_token_set: !!s.access_token, app_secret: '', app_secret_set: !!s.app_secret, webhook_path: '/api/whatsapp/webhook' };
}
async function saveSettings(v) {
  const s = await settings();
  for (const k of ['phone_number_id', 'display_number', 'graph_version', 'template_name', 'template_lang']) if (typeof v[k] === 'string') s[k] = v[k].trim().slice(0, 120);
  for (const k of ['access_token', 'app_secret']) if (typeof v[k] === 'string' && v[k] && v[k] !== '********') s[k] = v[k].trim();
  if (v.enabled !== undefined) s.enabled = !!v.enabled;
  if (Array.isArray(v.roles)) s.roles = v.roles.filter(r => auth.ROLE_PERMS[r]);
  if (v.new_verify_token) s.verify_token = crypto.randomBytes(16).toString('hex');
  if (s.enabled && (!s.phone_number_id || !s.access_token || !s.app_secret)) throw Object.assign(new Error('Fill in the phone number ID, access token and app secret before switching WhatsApp on'), { status: 400 });
  await db.setSetting('whatsapp', s);
  return publicSettings();
}

/** international digits, no +: 58001234 → 26658001234 (Lesotho); 0027… → 27… */
function normalise(phone) {
  let d = String(phone || '').replace(/[^\d]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 8) d = '266' + d;
  return d;
}

async function log(direction, phone, user_id, body, status = 'ok', error = null, wa_id = null) {
  try {
    await db.query('INSERT INTO ai_wa_log (direction, phone, user_id, body, status, error, wa_id) VALUES (?, ?, ?, ?, ?, ?, ?)', [direction, phone, user_id || null, String(body || '').slice(0, 4000), status, error ? String(error).slice(0, 300) : null, wa_id]);
    return true;
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') return false; throw e; }
}

async function graph(s, payload) {
  const r = await fetch(`${graphBase()}/${s.graph_version}/${s.phone_number_id}/messages`, { method: 'POST', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.access_token }, body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error((j.error && j.error.message) || `WhatsApp error ${r.status}`); e.code = j.error && j.error.code; throw e; }
  return j;
}

/** send a text (split into WhatsApp-sized parts) */
async function sendText(to, text, user_id = null) {
  const s = await settings(); if (!s.enabled) throw new Error('WhatsApp is switched off');
  const parts = []; let t = String(text || '').trim();
  while (t.length > 3900) { let cut = t.lastIndexOf('\n', 3900); if (cut < 1000) cut = 3900; parts.push(t.slice(0, cut)); t = t.slice(cut).trim(); }
  if (t) parts.push(t);
  for (const p of parts) {
    try { await graph(s, { to, type: 'text', text: { body: p, preview_url: false } }); await log('out', to, user_id, p); }
    catch (e) { await log('out', to, user_id, p, 'failed', e.message); throw e; }
  }
}

/**
 * Message a linked person first (brief, scheduled results). WhatsApp only allows free text within 24 hours of the
 * person's last message; after that an approved template is needed (Settings → template name, one {{1}} body variable).
 */
async function notify(user_id, text) {
  const s = await settings(); if (!s.enabled) return { sent: false, why: 'WhatsApp is off' };
  const l = await db.one(`SELECT * FROM ai_wa_links WHERE user_id = ? AND status = 'active'`, [user_id]);
  if (!l) return { sent: false, why: 'no linked WhatsApp number' };
  const fresh = l.last_inbound_at && (Date.now() - new Date(String(l.last_inbound_at).replace(' ', 'T')).getTime()) < 23.5 * 3600000;
  if (fresh || !s.template_name) {
    try { await sendText(l.phone, text, user_id); return { sent: true }; }
    catch (e) { if (!s.template_name) return { sent: false, why: e.message }; }
  }
  const body = String(text).replace(/\s*\n+\s*/g, ' · ').slice(0, 1000);
  try {
    await graph(s, { to: l.phone, type: 'template', template: { name: s.template_name, language: { code: s.template_lang || 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: body }] }] } });
    await log('out', l.phone, user_id, '[template] ' + body); return { sent: true, template: true };
  } catch (e) { await log('out', l.phone, user_id, '[template] ' + body, 'failed', e.message); return { sent: false, why: e.message }; }
}

/* ---------------- linking a number ---------------- */
async function mayUse(u) {
  const s = await settings();
  if (!s.roles.includes(u.role)) return `WhatsApp is not allowed for the role "${u.role}" – an administrator can allow it under Assistant → WhatsApp.`;
  if (!(await require('../security').mayWorkRemotely(u))) return 'Your account may only work from the office network (Settings → Access & security).';
  return null;
}
async function startLink(user, phone) {
  const s = await settings(); if (!s.enabled) throw Object.assign(new Error('WhatsApp is not switched on yet – an administrator sets it up under Assistant → WhatsApp'), { status: 400 });
  const no = await mayUse(user); if (no) throw Object.assign(new Error(no), { status: 403 });
  const p = normalise(phone); if (p.length < 10) throw Object.assign(new Error('Type your WhatsApp number with the country code, e.g. +266 5800 1234'), { status: 400 });
  const other = await db.one(`SELECT user_id FROM ai_wa_links WHERE phone = ? AND status = 'active' AND user_id <> ?`, [p, user.id]);
  if (other) throw Object.assign(new Error('That number is already linked to another S-ERP user'), { status: 400 });
  const code = String(crypto.randomInt(100000, 1000000));
  await db.query(`DELETE FROM ai_wa_links WHERE user_id = ? AND status = 'pending'`, [user.id]);
  await db.query(`INSERT INTO ai_wa_links (user_id, phone, status, code, code_expires) VALUES (?, ?, 'pending', ?, DATE_ADD(NOW(), INTERVAL 15 MINUTE))`, [user.id, p, code]);
  const biz = normalise(s.display_number);
  return { phone: p, code, message: `LINK ${code}`, expires_minutes: 15, business_number: s.display_number, wa_link: biz ? `https://wa.me/${biz}?text=${encodeURIComponent('LINK ' + code)}` : null };
}
async function myLink(user) {
  const l = await db.query(`SELECT id, phone, status, linked_at, last_inbound_at, code_expires FROM ai_wa_links WHERE user_id = ? ORDER BY id DESC`, [user.id]);
  const s = await settings();
  return { enabled: s.enabled, business_number: s.display_number, allowed: !(await mayUse(user)), why_not: await mayUse(user), active: l.find(x => x.status === 'active') || null, pending: l.find(x => x.status === 'pending') || null };
}
async function unlink(user_id) { await db.query(`UPDATE ai_wa_links SET status = 'unlinked' WHERE user_id = ? AND status IN ('active','pending')`, [user_id]); }

/* ---------------- incoming messages ---------------- */
function verifySignature(s, raw, header) {
  if (!s.app_secret || !raw || !header) return false;
  const want = 'sha256=' + crypto.createHmac('sha256', s.app_secret).update(raw).digest('hex');
  const a = Buffer.from(want), b = Buffer.from(String(header));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Meta's webhook body → handle each text message (answers are sent back as WhatsApp messages) */
async function receive(body) {
  const msgs = [];
  for (const e of (body && body.entry) || []) for (const c of e.changes || []) for (const m of (c.value && c.value.messages) || []) {
    const text = m.type === 'text' ? m.text && m.text.body : m.type === 'button' ? m.button && m.button.text : m.type === 'interactive' ? ((m.interactive || {}).button_reply || (m.interactive || {}).list_reply || {}).title : null;
    msgs.push({ from: normalise(m.from), id: m.id, text: text ? String(text).slice(0, 2000) : null, type: m.type });
  }
  for (const m of msgs) {
    if (!(await log('in', m.from, null, m.text || `[${m.type}]`, 'ok', null, m.id))) continue; // Meta re-sent it: already handled
    try { const reply = await handle(m); if (reply) await sendText(m.from, reply, reply.user_id); }
    catch (e) { console.error('[whatsapp]', e.message); }
  }
  return msgs.length;
}

const HELP = '*Thuso on WhatsApp* – ask in your own words, e.g.\n• _sales today?_\n• _how is business this week?_\n• _who owes us money?_\n• _draft orders for low stock_\n• _remind customers who are overdue_\n• _how do I receive stock?_\n\nShortcuts: *brief* · *new* (fresh conversation) · *stop* (unlink this number)\nChanges only happen after you reply *YES* and the number shown.';

async function handle(m) {
  const s = await settings(); if (!s.enabled) return null;
  const text = (m.text || '').trim();
  const link = await db.one(`SELECT l.*, u.active u_active FROM ai_wa_links l JOIN users u ON u.id = l.user_id WHERE l.phone = ? AND l.status = 'active'`, [m.from]);
  // linking: "LINK 123456" from the phone being linked
  const lm = text.match(/^link\s*(\d{6})$/i);
  if (lm) {
    const p = await db.one(`SELECT * FROM ai_wa_links WHERE status = 'pending' AND code = ? AND code_expires > NOW()`, [lm[1]]);
    if (!p) return 'That code is not valid or has expired. In S-ERP open Assistant → WhatsApp and ask for a new code.';
    if (p.phone !== m.from) return 'This code was made for a different phone number. In S-ERP, type the number of THIS phone and ask for a new code.';
    await db.query(`UPDATE ai_wa_links SET status = 'unlinked' WHERE phone = ? AND status = 'active'`, [m.from]);
    await db.query(`UPDATE ai_wa_links SET status = 'active', code = NULL, linked_at = NOW(), last_inbound_at = NOW() WHERE id = ?`, [p.id]);
    const u = await db.one('SELECT name FROM users WHERE id = ?', [p.user_id]);
    await db.query('UPDATE ai_wa_log SET user_id = ? WHERE wa_id = ?', [p.user_id, m.id]);
    return Object.assign(new String(`✅ Linked to S-ERP as ${u.name}.\n\n${HELP}`), { user_id: p.user_id });
  }
  if (!link) {
    // answer an unknown number at most once a day
    const told = await db.one(`SELECT id FROM ai_wa_log WHERE direction = 'out' AND phone = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 DAY)`, [m.from]);
    return told ? null : 'This number is not linked to S-ERP. Sign in to S-ERP, open Assistant → WhatsApp and follow the steps to link it.';
  }
  await db.query('UPDATE ai_wa_links SET last_inbound_at = NOW() WHERE id = ?', [link.id]);
  await db.query('UPDATE ai_wa_log SET user_id = ? WHERE wa_id = ?', [link.user_id, m.id]);
  const reply = r => Object.assign(new String(r), { user_id: link.user_id });
  const u = await db.one('SELECT * FROM users WHERE id = ? AND active = 1', [link.user_id]);
  if (!u) { await unlink(link.user_id); return reply('Your S-ERP account is no longer active, so this number was unlinked.'); }
  const user = auth.publicUser(u);
  const no = await mayUse(u); if (no) return reply(no);
  if (!text) return reply('I can only read text messages for now.');
  const low = text.toLowerCase();
  if (/^(help|menu|\?|thuso)$/.test(low)) return reply(HELP);
  if (/^(stop|unlink)$/.test(low)) { await unlink(link.user_id); return reply('This number is unlinked from S-ERP. You can link it again any time under Assistant → WhatsApp.'); }
  if (/^(new|reset)$/.test(low)) { await db.query('UPDATE ai_wa_links SET conversation_id = NULL WHERE id = ?', [link.id]); return reply('OK – starting a fresh conversation.'); }
  if (/^(brief|summary|report)$/.test(low)) {
    const I = require('./insights'); const c = (await db.getSetting('company', {})) || {};
    return reply(I.brief(await I.compute(user, { fresh: true }), c.name));
  }
  // confirming or cancelling a proposed action: "YES 45", "NO 45", or just "yes" for the latest one
  const ym = low.match(/^(yes|y|ok|confirm|ee|eya|no|n|cancel|che|tjhe)\b\s*#?(\d+)?$/);
  if (ym) {
    const yes = /^(yes|y|ok|confirm|ee|eya)$/.test(ym[1]);
    const act = ym[2] ? await db.one(`SELECT * FROM ai_actions WHERE id = ? AND user_id = ?`, [ym[2], user.id])
      : await db.one(`SELECT * FROM ai_actions WHERE user_id = ? AND status = 'proposed' AND created_at > DATE_SUB(NOW(), INTERVAL 1 DAY) ORDER BY id DESC LIMIT 1`, [user.id]);
    if (!act) return reply(ym[2] ? `There is nothing number ${ym[2]} waiting for you.` : 'There is nothing waiting for your confirmation.');
    if (act.status !== 'proposed') return reply(`Number ${act.id} was already ${act.status}.`);
    // a short session just for this change, marked as remote / WhatsApp in the activity log
    const token = await auth.issueToken(user.id, { remote: true, method: 'whatsapp', ip: 'whatsapp', ua: 'WhatsApp ' + m.from });
    try {
      const r = await require('./actions').decide(act.id, user, token, yes);
      if (!yes) return reply(`Cancelled number ${act.id}.`);
      return reply((r.status === 'done' ? '✅ ' : '⚠️ ') + (r.message || r.status));
    } finally { await db.query('DELETE FROM auth_tokens WHERE token = ?', [token]); }
  }
  const agent = require('./agent');
  const out = await agent.chat({ user, message: text, conversation_id: link.conversation_id, channel: 'whatsapp', lang: link.lang || 'en' });
  if (out.conversation_id !== link.conversation_id) await db.query('UPDATE ai_wa_links SET conversation_id = ? WHERE id = ?', [out.conversation_id, link.id]);
  return reply(await render(out));
}

/** chat answer + cards → one WhatsApp message */
async function render(out) {
  const qr = (await db.getSetting('qr', {})) || {}; const base = (qr.base_url || '').replace(/\/+$/, '');
  const md = t => String(t || '').replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/^#+\s*/gm, '');
  const lines = [md(out.reply)];
  const icon = { bad: '🔴', warn: '🟠', good: '🟢', info: '🔵' };
  for (const c of out.cards || []) {
    if (c.type === 'insights') lines.push(c.items.map(i => `${icon[i.severity] || '•'} ${i.title}${i.items && i.items.length && i.severity !== 'info' ? '\n   ' + i.items.slice(0, 3).map(x => x.label).join(', ') : ''}`).join('\n'));
    if (c.type === 'action') {
      if (c.status !== 'proposed') { lines.push(`(${c.summary})`); continue; }
      lines.push([`*${c.id}. ${c.title}*`, c.summary, ...(c.lines || []).slice(0, 10).map(x => '  ' + x.trim()), (c.lines || []).length > 10 ? `  …and ${c.lines.length - 10} more` : '',
        ...(c.warnings || []).slice(0, 3).map(w => '⚠ ' + w), `Reply *YES ${c.id}* to do it, or *NO ${c.id}*.`].filter(Boolean).join('\n'));
    }
  }
  const navs = (out.cards || []).filter(c => c.type === 'nav');
  if (navs.length) lines.push('In S-ERP: ' + navs.slice(0, 3).map(n => { const l = n.label.replace(/^(Open|Bula) /, ''); return base ? `${l} – ${base}/${n.route}` : l; }).join(base ? '\n' : ' · '));
  if (out.note) lines.push('_' + out.note + '_');
  return lines.filter(Boolean).join('\n\n');
}

module.exports = { settings, publicSettings, saveSettings, sendText, notify, startLink, myLink, unlink, verifySignature, receive, handle, render, normalise, mayUse, HELP };
