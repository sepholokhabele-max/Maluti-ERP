// Thuso, the S-ERP assistant: a chat panel on every screen, and the Assistant page (chat, insights, automations,
// WhatsApp, settings). Nothing changes data from the chat until the person presses Confirm on a card.
import { state, GET, POST, PUT, DEL, esc, $, $$, toast, err, can, page, modal, confirmBox, dt, query, money } from './core.js';
import { lang, L } from './i18n.js';

let visible = () => [];           // the screens this person can open (set by main.js)
export const setScreens = fn => { visible = fn; };
let conv = Number(sessionStorage.getItem('thuso_conv')) || null;
let status = null;

/* ---------------- tiny markdown: **bold**, lists, line breaks ---------------- */
function md(t) {
  const lines = esc(t || '').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)_(.+?)_(?=\s|$)/g, '$1<i>$2</i>').split('\n');
  let out = '', list = null;
  for (const l of lines) {
    const m = l.match(/^\s*(\d+[.)]|[-•*])\s+(.*)$/);
    if (m) { const k = /\d/.test(m[1]) ? 'ol' : 'ul'; if (list !== k) { if (list) out += `</${list}>`; out += `<${k}>`; list = k; } out += `<li>${m[2]}</li>`; continue; }
    if (list) { out += `</${list}>`; list = null; }
    out += l.trim() ? `<p>${l}</p>` : '';
  }
  return out + (list ? `</${list}>` : '');
}

const SEV = { bad: ['🔴', 'bad'], warn: ['🟠', 'warn'], good: ['🟢', 'ok'], info: ['🔵', 'info'] };
function insightHtml(i, { compact } = {}) {
  return `<div class="th-ins th-${SEV[i.severity][1]}"><div class="th-ins-h">${SEV[i.severity][0]} <b>${esc(i.title)}</b></div>
    ${i.detail ? `<div class="th-ins-d">${esc(i.detail)}</div>` : ''}
    ${i.items && i.items.length ? `<ul class="th-ins-l">${i.items.slice(0, compact ? 4 : 10).map(x => `<li><span>${esc(x.label)}</span><span class="muted">${esc(x.value || '')}</span></li>`).join('')}</ul>` : ''}
    <div class="th-ins-a">${i.route ? `<a class="btn btn-sm" href="${esc(i.route)}">${L('Open', 'Bula')}</a>` : ''}${i.action ? `<button class="btn btn-sm btn-primary" data-do="${esc(i.action.key)}">${esc(i.action.label)}…</button>` : ''}</div></div>`;
}

function actionHtml(c) {
  const done = c.status === 'done', bad = c.status === 'failed' || c.status === 'cancelled';
  const res = c.result && c.result.message ? c.result.message : '';
  return `<div class="th-act ${done ? 'is-done' : bad ? 'is-off' : ''}" data-act="${c.id}">
    <div class="th-act-h">⚡ <b>${esc(c.title || '')}</b> ${done ? '<span class="badge badge-paid">done</span>' : c.status === 'failed' ? '<span class="badge badge-cancelled">failed</span>' : c.status === 'cancelled' ? '<span class="badge">cancelled</span>' : ''}</div>
    <div>${esc(c.summary || '')}</div>
    ${(c.lines || []).length ? `<pre class="th-act-l">${esc(c.lines.slice(0, 40).join('\n'))}${c.lines.length > 40 ? '\n…' : ''}</pre>` : ''}
    ${(c.warnings || []).map(w => `<div class="th-warn">⚠ ${esc(w)}</div>`).join('')}
    ${res ? `<div class="th-res">${esc(res)}</div>` : ''}
    ${c.status === 'proposed' ? `<div class="row" style="margin-top:8px;gap:6px"><button class="btn btn-sm btn-ok" data-yes="${c.id}">✓ ${L('Confirm', 'Netefatsa')}</button><button class="btn btn-sm" data-no="${c.id}">${L('Cancel', 'Hlakola')}</button></div>` : ''}
  </div>`;
}

function cardsHtml(cards = []) {
  const navs = cards.filter(c => c.type === 'nav');
  return cards.filter(c => c.type === 'insights').map(c => `<div class="th-cards">${c.items.map(i => insightHtml(i, { compact: true })).join('')}</div>`).join('')
    + cards.filter(c => c.type === 'action').map(actionHtml).join('')
    + (navs.length ? `<div class="th-navs">${navs.map(n => `<a class="btn btn-sm" href="${esc(n.route)}">↗ ${esc(n.label)}</a>`).join('')}</div>` : '');
}

/** confirm / cancel buttons and "do this" buttons inside an element */
function wire(root, onChange) {
  $$('[data-yes]', root).forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = L('Working…', 'Ke sebetsa…');
    try {
      const r = await POST(`/assistant/actions/${b.dataset.yes}/confirm`);
      toast(r.message || (r.status === 'done' ? 'Done' : r.status), r.status === 'done' ? 'ok' : 'err', 6000);
      const box = b.closest('[data-act]');
      if (box) {
        box.classList.add(r.status === 'done' ? 'is-done' : 'is-off'); const row = b.closest('.row'); if (row) row.remove();
        box.querySelector('.th-act-h').insertAdjacentHTML('beforeend', r.status === 'done' ? ' <span class="badge badge-paid">done</span>' : ' <span class="badge badge-cancelled">failed</span>');
        box.insertAdjacentHTML('beforeend', `<div class="th-res">${esc(r.message || '')}</div>${(r.links || []).length ? `<div class="th-navs">${r.links.map(l => `<a class="btn btn-sm" href="${esc(l.route)}">↗ ${esc(l.label)}</a>`).join('')}</div>` : ''}`);
      }
      if (r.reload) setTimeout(() => { location.hash = '#/'; location.reload(); }, 1200);
      onChange && onChange();
    } catch (e) { err(e); b.disabled = false; }
  });
  $$('[data-no]', root).forEach(b => b.onclick = async () => { try { await POST(`/assistant/actions/${b.dataset.no}/cancel`); const box = b.closest('[data-act]'); box.classList.add('is-off'); box.querySelector('.row').remove(); } catch (e) { err(e); } });
  $$('[data-do]', root).forEach(b => b.onclick = async () => {
    try { const p = await POST('/assistant/actions', { action: b.dataset.do, params: {} }); actionDialog(p); } catch (e) { err(e); }
  });
}
function actionDialog(p) {
  modal({ title: p.title, size: 'lg', body: `<div id="ad">${actionHtml(p)}</div>`, onOpen: r => wire(r.querySelector('#ad')) });
}

/* ---------------- chat (used by the panel and the page) ---------------- */
const CHIPS = () => [
  L('How is business this week?', 'Khoebo e tsamaea joang bekeng ena?'),
  ...(can('settings') ? [L('What should I set up next?', 'Ke hlophise eng hape?')] : []),
  ...(can('purchasing') ? [L('Draft orders for low stock', 'Etsa li-order tsa thepa e fokolang')] : []),
  ...(can('reminders') ? [L('Remind customers who owe', 'Hopotsa bareki ba kolotang')] : []),
  L('How do I receive stock?', 'Ke amohela thepa joang?'),
  L('What can I do on this screen?', 'Nka etsa eng skrineng sena?')
];

function chatBox(el, { full } = {}) {
  el.innerHTML = `<div class="th-chat ${full ? 'th-full' : ''}">
    <div class="th-log" id="thLog"></div>
    <div class="th-chips" id="thChips">${CHIPS().map(c => `<button class="th-chip">${esc(c)}</button>`).join('')}</div>
    <form class="th-in" id="thForm"><textarea id="thMsg" rows="1" placeholder="${esc(L('Ask Thuso… e.g. "how do I add a product?"', 'Botsa Thuso…'))}"></textarea><button class="btn btn-primary" id="thSend">➤</button></form>
  </div>`;
  const log = el.querySelector('#thLog'), msg = el.querySelector('#thMsg');
  const add = (role, html) => { log.insertAdjacentHTML('beforeend', `<div class="th-m th-${role}">${html}</div>`); log.scrollTop = log.scrollHeight; return log.lastElementChild; };
  const greet = () => add('assistant', md(L(`Dumela ${state.user.name.split(' ')[0]}! I am **Thuso**, your S-ERP assistant. I can show you how to do things, help set S-ERP up for your business, do everyday jobs for you (you confirm first) and tell you what I notice in the figures.`,
    `Dumela ${state.user.name.split(' ')[0]}! Ke **Thuso**, mothusi oa hao oa S-ERP.`)) + (status && status.mode === 'offline' ? `<div class="th-note">${esc(L('Built-in answers (no AI model connected).', 'Likarabo tse kahare.'))}${status.admin ? ' <a href="#/assistant?tab=settings">' + esc(L('Connect one', 'Hokahanya')) + '</a>' : ''}</div>` : ''));
  const load = async () => {
    log.innerHTML = '';
    if (!conv) return greet();
    try {
      const c = await GET('/assistant/conversations/' + conv);
      if (!c.messages.length) return greet();
      for (const m of c.messages) { const b = add(m.role, m.role === 'user' ? esc(m.text) : md(m.text) + cardsHtml(m.cards || [])); wire(b); }
      el.querySelector('#thChips').style.display = 'none';
    } catch (_) { conv = null; sessionStorage.removeItem('thuso_conv'); greet(); }
  };
  const send = async text => {
    text = String(text || '').trim(); if (!text) return;
    el.querySelector('#thChips').style.display = 'none';
    add('user', esc(text)); msg.value = ''; msg.style.height = '';
    const wait = add('assistant', '<span class="th-dots"><i></i><i></i><i></i></span>');
    try {
      const r = await POST('/assistant/chat', { message: text, conversation_id: conv, route: location.hash.split('?')[0] || '#/', screens: visible(), lang: lang() });
      conv = r.conversation_id; sessionStorage.setItem('thuso_conv', conv);
      wait.innerHTML = md(r.reply) + cardsHtml(r.cards) + (r.note ? `<div class="th-note">${esc(r.note)}</div>` : '');
      wire(wait);
    } catch (e) {
      wait.innerHTML = `<div class="th-warn">${esc(e.network ? L('S-ERP cannot be reached right now – the assistant needs the connection. (The till keeps selling offline.)', 'S-ERP ha e fumanehe hajoale.') : e.message)}</div>`;
    }
    log.scrollTop = log.scrollHeight;
  };
  el.querySelector('#thForm').onsubmit = e => { e.preventDefault(); send(msg.value); };
  msg.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(msg.value); } };
  msg.oninput = () => { msg.style.height = ''; msg.style.height = Math.min(140, msg.scrollHeight) + 'px'; };
  $$('.th-chip', el).forEach(b => b.onclick = () => send(b.textContent));
  load();
  return { send, reset: () => { conv = null; sessionStorage.removeItem('thuso_conv'); load(); } };
}

/* ---------------- the floating button + panel ---------------- */
export async function mountWidget() {
  if (!state.user || ['kitchen'].includes(state.user.role)) return;
  if (document.getElementById('thFab')) { refreshBadge(); return; }
  try { status = await GET('/assistant/status'); } catch (_) { return; }
  if (!status.enabled) return;
  const fab = document.createElement('button'); fab.id = 'thFab'; fab.className = 'th-fab'; fab.title = 'Thuso – your S-ERP assistant';
  fab.innerHTML = '<span class="th-fab-i">✦</span><span class="th-fab-t">Thuso</span><span class="th-fab-n" id="thN" hidden></span>';
  document.body.appendChild(fab);
  const panel = document.createElement('div'); panel.id = 'thPanel'; panel.className = 'th-panel'; panel.hidden = true;
  panel.innerHTML = `<div class="th-head"><b>✦ Thuso</b><span class="muted" style="font-size:12px">${esc(status.mode === 'ai' ? 'AI · ' + (status.model || '') : L('built-in answers', 'likarabo tse kahare'))}</span><span class="spacer"></span>
    <button class="icon-btn" id="thNew" title="${esc(L('New conversation', 'Puisano e ncha'))}">＋</button><a class="icon-btn" href="#/assistant" title="${esc(L('Open the Assistant page', 'Bula leqephe'))}">⤢</a><button class="icon-btn" id="thX" title="Close">✕</button></div><div class="th-body" id="thBody"></div>`;
  document.body.appendChild(panel);
  let box = null;
  const open = () => { panel.hidden = false; fab.classList.add('on'); if (!box) box = chatBox(panel.querySelector('#thBody')); setTimeout(() => { const m = panel.querySelector('#thMsg'); m && m.focus(); }, 50); };
  fab.onclick = () => panel.hidden ? open() : (panel.hidden = true, fab.classList.remove('on'));
  panel.querySelector('#thX').onclick = () => { panel.hidden = true; fab.classList.remove('on'); };
  panel.querySelector('#thNew').onclick = () => box && box.reset();
  addEventListener('hashchange', () => { const h = location.hash; fab.style.display = /^#\/(pos|kitchen|login)/.test(h) || h.startsWith('#/assistant') ? 'none' : ''; if (fab.style.display === 'none') panel.hidden = true; });
  dispatchEvent(new HashChangeEvent('hashchange'));
  refreshBadge();
}
async function refreshBadge() {
  try { const s = await GET('/assistant/status'); const n = document.getElementById('thN'); if (n) { n.hidden = !s.unseen; n.textContent = s.unseen; } } catch (_) {}
}

/* ---------------- the Assistant page ---------------- */
export async function assistantPage(view) {
  status = await GET('/assistant/status').catch(() => ({ mode: 'offline' }));
  const tab = query().tab || 'chat';
  const tabs = [['chat', L('Chat', 'Moqoqo')], ['insights', L('Insights', 'Seo ke se bonang')], ['automations', L('Automations', 'Mesebetsi e iketsang')], ['whatsapp', 'WhatsApp'], ...(can('settings') ? [['settings', L('Settings', 'Litlhophiso')], ['history', L('Activity', 'Nalane')]] : [])];
  view.innerHTML = page('✦ Thuso – ' + L('your S-ERP assistant', 'mothusi oa hao oa S-ERP'), `<span class="badge ${status.mode === 'ai' ? 'badge-paid' : ''}">${status.mode === 'ai' ? 'AI · ' + esc(status.model || '') : L('Built-in answers', 'Likarabo tse kahare')}</span>`,
    `<div class="tabs">${tabs.map(([k, l]) => `<a href="#/assistant?tab=${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}</div><div id="ab"></div>`);
  const ab = $('#ab');
  if (tab === 'chat') return chatTab(ab);
  if (tab === 'insights') return insightsTab(ab);
  if (tab === 'automations') return automationsTab(ab);
  if (tab === 'whatsapp') return whatsappTab(ab);
  if (tab === 'settings') return settingsTab(ab);
  if (tab === 'history') return historyTab(ab);
}

async function chatTab(ab) {
  const list = await GET('/assistant/conversations').catch(() => []);
  ab.innerHTML = `<div class="th-page"><div class="card th-convs"><div class="row"><b style="flex:1">${L('Conversations', 'Lipuisano')}</b><button class="btn btn-sm" id="nc">＋ ${L('New', 'E ncha')}</button></div>
    <div class="th-clist">${list.map(c => `<a href="#" data-c="${c.id}" class="${c.id === conv ? 'on' : ''}"><span>${c.channel === 'whatsapp' ? '🟢 ' : ''}${esc(c.title || 'Conversation')}</span><small class="muted">${dt(c.updated_at)}</small></a>`).join('') || `<div class="muted" style="font-size:13px">${L('None yet.', 'Ha ho e-so be.')}</div>`}</div></div>
    <div class="card th-main" id="cm"></div></div>`;
  const box = chatBox($('#cm'), { full: true });
  $('#nc').onclick = () => { box.reset(); $$('[data-c]').forEach(a => a.classList.remove('on')); };
  $$('[data-c]').forEach(a => a.onclick = e => { e.preventDefault(); conv = Number(a.dataset.c); sessionStorage.setItem('thuso_conv', conv); chatTab(ab); });
}

async function insightsTab(ab) {
  ab.innerHTML = '<div class="muted">Looking at the figures…</div>';
  const [list, hist] = await Promise.all([GET('/assistant/insights?fresh=1'), GET('/assistant/insights/history?days=14').catch(() => [])]);
  const byDay = {}; for (const h of hist) (byDay[h.day] = byDay[h.day] || []).push(h);
  ab.innerHTML = `<p class="muted" style="margin-top:0">${L('What Thuso notices in sales, margins, stock, money owed, cash-ups and setup. Worked out by S-ERP itself – no AI service needed.', 'Seo Thuso a se bonang lipalong.')}</p>
    <div class="th-grid">${list.map(i => insightHtml(i)).join('') || `<div class="empty">${L('Nothing stands out yet – once sales, stock and invoices are recorded, insights appear here.', 'Ha ho letho hajoale.')}</div>`}</div>
    ${Object.keys(byDay).length ? `<div class="card" style="margin-top:14px"><h3>${L('The last two weeks', 'Libeke tse peli tse fetileng')}</h3>${Object.entries(byDay).map(([d, l]) => `<div class="th-hist"><b>${esc(String(d).slice(0, 10))}</b> ${l.filter(x => x.severity !== 'info').map(x => `<span class="th-pill th-${SEV[x.severity][1]}">${esc(x.title)}</span>`).join('') || '<span class="muted">nothing urgent</span>'}</div>`).join('')}</div>` : ''}`;
  wire(ab);
}

const JOBS = { send_brief: 'Business brief', send_reminders: 'Payment reminders', draft_reorder: 'Re-order drafts' };
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
async function automationsTab(ab) {
  const [list, cat, wa] = await Promise.all([GET('/assistant/automations'), GET('/assistant/actions/catalog'), GET('/assistant/whatsapp/me').catch(() => ({}))]);
  const jobs = cat.filter(c => c.schedulable);
  ab.innerHTML = `<div class="cols"><div class="card"><h3>${L('Jobs that run by themselves', 'Mesebetsi e iketsang')}</h3>
    ${list.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th>Job</th><th>When</th><th>Last run</th><th>WhatsApp</th><th></th></tr></thead><tbody>${list.map(a => `<tr>
      <td><b>${esc(a.title)}</b>${a.mine ? '' : `<br><small class="muted">${esc(a.user_name)}</small>`}<br><small class="muted">${esc(Object.entries(a.params || {}).map(([k, v]) => k + ': ' + v).join(' · '))}</small></td>
      <td>${esc(a.when)}${a.enabled ? '' : ' <span class="badge">paused</span>'}<br><small class="muted">next ${esc(dt(a.next_run_at))}</small></td>
      <td>${a.last_run_at ? `${dt(a.last_run_at)}<br><small class="${a.last_status === 'ok' ? 'muted' : 'th-bad-t'}">${esc(a.last_result || '')}</small>` : '<span class="muted">–</span>'}</td>
      <td><input type="checkbox" data-wa="${a.id}" ${a.notify_whatsapp ? 'checked' : ''} ${wa.active ? '' : 'disabled title="Link your WhatsApp first"'}></td>
      <td style="white-space:nowrap"><button class="btn btn-sm" data-run="${a.id}">▶ ${L('Run now', 'Etsa hona joale')}</button> <button class="btn btn-sm" data-pause="${a.id}" data-on="${a.enabled}">${a.enabled ? '⏸' : '▶︎ on'}</button> <button class="icon-btn" data-del="${a.id}">✕</button></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${L('No jobs yet. Add one here, or just tell Thuso, e.g. "send me the brief every morning at 7".', 'Ha ho e-so be.')}</div>`}</div>
    <div class="card"><h3>＋ ${L('New job', 'Mosebetsi o mocha')}</h3>${jobs.length ? `
      <label class="field"><span>Job</span><select id="aj">${jobs.map(j => `<option value="${j.key}">${esc(JOBS[j.key] || j.title)}</option>`).join('')}</select></label>
      <div class="form-grid" style="margin-top:8px"><label class="field"><span>Every</span><select id="ae"><option value="day">day</option><option value="week">week</option><option value="month">month</option></select></label>
      <label class="field"><span>At</span><input id="at" type="time" value="07:30"></label>
      <label class="field" id="awd" hidden><span>On</span><select id="aw">${DAYS.map((d, i) => `<option value="${i + 1}">${d}</option>`).join('')}</select></label>
      <label class="field" id="amd" hidden><span>Day of month</span><input id="am" type="number" min="1" max="28" value="1"></label></div>
      <div id="ap" style="margin-top:8px"></div>
      <label class="check" style="margin-top:8px"><input type="checkbox" id="anw" ${wa.active ? '' : 'disabled'}> <span>${L('Send me the result on WhatsApp', 'Nthomelle sephetho ka WhatsApp')}${wa.active ? '' : ' <small class="muted">(link WhatsApp first)</small>'}</span></label>
      <button class="btn btn-primary" id="asave" style="margin-top:12px">${L('Save', 'Boloka')}</button>` : `<div class="muted">${L('Your role cannot schedule jobs.', 'Ha u na tumello.')}</div>`}</div></div>`;
  const params = () => { const j = $('#aj').value; $('#ap').innerHTML = j === 'send_brief' ? `<label class="field"><span>Email to</span><input id="p_to" placeholder="${esc(state.user.email || 'owner@example.co.ls')}"></label>${wa.active ? '<label class="check"><input type="checkbox" id="p_wa"> <span>Also to my WhatsApp</span></label>' : ''}`
    : j === 'send_reminders' ? `<div class="form-grid"><label class="field"><span>By</span><select id="p_ch"><option value="sms">SMS</option><option value="email">email</option><option value="both">SMS + email</option></select></label><label class="field"><span>At least … days overdue</span><input id="p_md" type="number" value="7"></label></div>`
    : `<label class="field"><span>Order enough for … days of sales</span><input id="p_cd" type="number" value="14"></label><small class="muted">Makes DRAFT purchase orders only – you confirm them in Purchasing.</small>`; };
  if ($('#aj')) {
    $('#aj').onchange = params; params();
    $('#ae').onchange = () => { $('#awd').hidden = $('#ae').value !== 'week'; $('#amd').hidden = $('#ae').value !== 'month'; };
    $('#asave').onclick = async () => {
      const j = $('#aj').value;
      const job_params = j === 'send_brief' ? { ...($('#p_to').value ? { to: $('#p_to').value } : {}), ...($('#p_wa') && $('#p_wa').checked ? { whatsapp: true } : {}) } : j === 'send_reminders' ? { channel: $('#p_ch').value, min_days: Number($('#p_md').value) } : { cover_days: Number($('#p_cd').value) };
      try { const r = await POST('/assistant/automations', { job: j, every: $('#ae').value, at: $('#at').value, weekday: Number($('#aw').value), monthday: Number($('#am').value), job_params, notify_whatsapp: $('#anw').checked });
        if (r.status !== 'done') throw new Error(r.message); toast(r.message); automationsTab(ab); } catch (e) { err(e); }
    };
  }
  $$('[data-run]').forEach(b => b.onclick = async () => { b.disabled = true; try { const r = await POST(`/assistant/automations/${b.dataset.run}/run`); toast(`${r.last_status}: ${r.last_result}`, r.last_status === 'ok' ? 'ok' : 'err', 6000); automationsTab(ab); } catch (e) { err(e); b.disabled = false; } });
  $$('[data-pause]').forEach(b => b.onclick = async () => { try { await PUT('/assistant/automations/' + b.dataset.pause, { enabled: b.dataset.on !== '1' }); automationsTab(ab); } catch (e) { err(e); } });
  $$('[data-wa]').forEach(b => b.onchange = async () => { try { await PUT('/assistant/automations/' + b.dataset.wa, { notify_whatsapp: b.checked }); } catch (e) { err(e); } });
  $$('[data-del]').forEach(b => b.onclick = async () => { if (await confirmBox('Delete this job?', { danger: true, okLabel: 'Delete' })) { await DEL('/assistant/automations/' + b.dataset.del); automationsTab(ab); } });
}

async function whatsappTab(ab) {
  const me = await GET('/assistant/whatsapp/me');
  const admin = can('settings');
  const [s, links, tun] = admin ? await Promise.all([GET('/assistant/whatsapp/settings'), GET('/assistant/whatsapp/links'), GET('/tunnel').catch(() => null)]) : [null, [], null];
  ab.innerHTML = `<div class="cols">
    <div class="card"><h3>📱 ${L('My WhatsApp', 'WhatsApp ea ka')}</h3>
      ${!me.enabled ? `<p class="muted">${L('WhatsApp is not set up yet.', 'WhatsApp ha e e-so hlophisoe.')} ${admin ? L('Set it up below.', '') : L('Ask the administrator.', 'Botsa motsamaisi.')}</p>`
      : me.active ? `<p>✅ ${L('Linked', 'E hokahantsoe')}: <b>+${esc(me.active.phone)}</b><br><small class="muted">${L('since', 'ho tloha')} ${dt(me.active.linked_at)}${me.active.last_inbound_at ? ' · last message ' + dt(me.active.last_inbound_at) : ''}</small></p>
        <p class="muted" style="font-size:13px">${L('Send a message to', 'Romela molaetsa ho')} <b>${esc(me.business_number || '')}</b>: “help”, “brief”, “sales today?”, “draft orders for low stock”… ${L('Changes only happen after you reply YES with the number shown.', '')}</p>
        <div class="row" style="gap:6px"><button class="btn" id="wt">${L('Send me a test message', 'Nthomelle molaetsa oa teko')}</button><button class="btn btn-danger" id="wu">${L('Unlink', 'Khaola')}</button></div>`
      : !me.allowed ? `<p class="muted">${esc(me.why_not || '')}</p>`
      : `<ol class="th-steps"><li>${L('Type the number of the phone you use WhatsApp on.', 'Ngola nomoro ea fono.')}<div class="row" style="gap:6px;margin-top:6px"><input id="wp" placeholder="+266 5800 1234" style="max-width:220px"><button class="btn btn-primary" id="wl">${L('Get my code', 'Fumana khoutu')}</button></div></li>
          <li>${L('From that phone, send the code to the business WhatsApp number', 'Romela khoutu ho nomoro ea khoebo')} <b>${esc(me.business_number || '')}</b>.</li><li>${L('You get a welcome message – done.', 'U tla fumana molaetsa – ho phethehile.')}</li></ol><div id="wcode"></div>`}
    </div>
    ${admin ? `<div class="card"><h3>⚙ ${L('WhatsApp Business connection', 'Khokahano ea WhatsApp Business')}</h3>
      <p class="muted" style="font-size:13px;margin-top:0">Uses the official <b>WhatsApp Business Cloud API</b> (Meta). In <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">Meta for Developers</a>: create a Business app, add WhatsApp, add your business phone number, create a permanent access token (System user), then set the webhook below and subscribe to <b>messages</b>.</p>
      <div class="form-grid">
        <label class="field"><span>Phone number ID</span><input id="w_pid" value="${esc(s.phone_number_id)}"></label>
        <label class="field"><span>Business WhatsApp number (shown to staff)</span><input id="w_num" value="${esc(s.display_number)}" placeholder="+266 2800 0000"></label>
        <label class="field" style="grid-column:span 2"><span>Permanent access token ${s.access_token_set ? '<small class="muted">(saved – leave empty to keep)</small>' : ''}</span><input id="w_tok" type="password" placeholder="${s.access_token_set ? '********' : 'EAAG…'}"></label>
        <label class="field"><span>App secret ${s.app_secret_set ? '<small class="muted">(saved)</small>' : ''}</span><input id="w_sec" type="password" placeholder="${s.app_secret_set ? '********' : ''}"></label>
        <label class="field"><span>Graph API version</span><input id="w_ver" value="${esc(s.graph_version)}"></label>
        <label class="field"><span>Template for messages after 24 h (optional)</span><input id="w_tpl" value="${esc(s.template_name)}" placeholder="serp_update"></label>
        <label class="field"><span>Template language</span><input id="w_tl" value="${esc(s.template_lang)}"></label>
      </div>
      <div class="field" style="margin-top:8px"><span>Roles that may use WhatsApp</span><div class="row wrap" style="gap:10px">${['admin', 'manager', 'accountant', 'supervisor', 'cashier', 'staff', 'technician', 'receptionist', 'auditor'].map(r => `<label class="check"><input type="checkbox" data-role="${r}" ${s.roles.includes(r) ? 'checked' : ''}> ${r}</label>`).join('')}</div></div>
      <div class="th-box"><b>Webhook for Meta</b><br>Callback URL: <code>${esc(tun && tun.public_url ? tun.public_url + s.webhook_path : 'https://<your online address>' + s.webhook_path)}</code><br>Verify token: <code>${esc(s.verify_token)}</code>
        ${tun && tun.public_url ? '' : `<br><small class="th-bad-t">S-ERP must be reachable from the internet – set up <a href="#/settings?tab=online">Online access (Cloudflare Tunnel)</a> first.</small>`}</div>
      <label class="check" style="margin-top:10px"><input type="checkbox" id="w_on" ${s.enabled ? 'checked' : ''}> <b>${L('WhatsApp switched on', 'WhatsApp e butsoe')}</b></label>
      <div class="row" style="margin-top:10px"><span class="spacer"></span><button class="btn btn-primary" id="wsave">${L('Save', 'Boloka')}</button></div>
      ${links.length ? `<h3 style="margin-top:16px">${L('Linked numbers', 'Linomoro tse hokahantsoeng')}</h3>${links.map(l => `<div class="row" style="padding:4px 0;border-bottom:1px solid var(--line)"><span style="flex:1">${esc(l.name)} <small class="muted">${esc(l.role)}</small></span><span>+${esc(l.phone)} ${l.status === 'pending' ? '<span class="badge">pending</span>' : ''}</span><button class="icon-btn" data-ul="${l.user_id}" title="Unlink">✕</button></div>`).join('')}` : ''}
      <div style="margin-top:10px"><a href="#" id="wlog">${L('Message log', 'Nalane ea melaetsa')}</a></div></div>` : ''}</div>`;
  const wl = $('#wl'); if (wl) wl.onclick = async () => {
    try { const r = await POST('/assistant/whatsapp/link', { phone: $('#wp').value });
      $('#wcode').innerHTML = `<div class="th-box" style="text-align:center"><div class="muted">${L('Send this message from', 'Romela molaetsa ona ho tloha')} +${esc(r.phone)}</div><div class="th-code">${esc(r.message)}</div>
        ${r.wa_link ? `<a class="btn btn-ok" href="${esc(r.wa_link)}" target="_blank" rel="noopener">${L('Open WhatsApp with the message', 'Bula WhatsApp')}</a>` : ''}<div class="muted" style="font-size:12px;margin-top:6px">${L('The code works for 15 minutes.', 'Khoutu e sebetsa metsotso e 15.')}</div></div>`;
      const poll = setInterval(async () => { if (!document.body.contains($('#wcode'))) return clearInterval(poll); const m = await GET('/assistant/whatsapp/me').catch(() => null); if (m && m.active) { clearInterval(poll); toast('WhatsApp linked ✓'); whatsappTab(ab); } }, 4000);
    } catch (e) { err(e); }
  };
  const wt = $('#wt'); if (wt) wt.onclick = async () => { try { await POST('/assistant/whatsapp/test'); toast('Sent – check your phone'); } catch (e) { err(e); } };
  const wu = $('#wu'); if (wu) wu.onclick = async () => { if (await confirmBox('Unlink your WhatsApp number from S-ERP?', { okLabel: 'Unlink' })) { await DEL('/assistant/whatsapp/link'); whatsappTab(ab); } };
  if (!admin) return;
  $('#wsave').onclick = async () => {
    try { await PUT('/assistant/whatsapp/settings', { phone_number_id: $('#w_pid').value, display_number: $('#w_num').value, access_token: $('#w_tok').value, app_secret: $('#w_sec').value, graph_version: $('#w_ver').value,
      template_name: $('#w_tpl').value, template_lang: $('#w_tl').value, roles: $$('[data-role]').filter(x => x.checked).map(x => x.dataset.role), enabled: $('#w_on').checked }); toast('Saved'); whatsappTab(ab); } catch (e) { err(e); }
  };
  $$('[data-ul]').forEach(b => b.onclick = async () => { if (await confirmBox('Unlink this person\'s WhatsApp?', { okLabel: 'Unlink' })) { await DEL('/assistant/whatsapp/links/' + b.dataset.ul); whatsappTab(ab); } });
  $('#wlog').onclick = async e => { e.preventDefault(); const l = await GET('/assistant/whatsapp/log');
    modal({ title: 'WhatsApp messages', size: 'lg', body: `<div class="table-wrap"><table class="grid"><thead><tr><th>Time</th><th></th><th>Number</th><th>Person</th><th>Message</th></tr></thead><tbody>${l.map(x => `<tr><td>${dt(x.created_at)}</td><td>${x.direction === 'in' ? '⬅' : '➡'}</td><td>+${esc(x.phone)}</td><td>${esc(x.user_name || '')}</td><td style="white-space:pre-wrap;max-width:420px">${esc(String(x.body || '').slice(0, 400))}${x.status !== 'ok' ? `<br><span class="th-bad-t">${esc(x.error || x.status)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>` }); };
}

async function settingsTab(ab) {
  const [s, usage] = await Promise.all([GET('/assistant/settings'), GET('/assistant/usage').catch(() => [])]);
  ab.innerHTML = `<div class="cols"><div class="card"><h3>${L('AI model', 'Mohlala oa AI')}</h3>
    <p class="muted" style="font-size:13px;margin-top:0">Without a model Thuso still answers from S-ERP's built-in help, shows insights and runs jobs. With one, it holds real conversations, reads reports for you and explains what the figures mean.</p>
    <div class="form-grid">
      <label class="field"><span>Provider</span><select id="s_p"><option value="none" ${s.provider === 'none' ? 'selected' : ''}>None – built-in answers only</option><option value="anthropic" ${s.provider === 'anthropic' ? 'selected' : ''}>Claude (Anthropic) – recommended</option><option value="openai" ${s.provider === 'openai' ? 'selected' : ''}>OpenAI-compatible server (e.g. Ollama on your network)</option></select></label>
      <label class="field"><span>Model</span><input id="s_m" list="s_ml" value="${esc(s.model)}"><datalist id="s_ml">${s.models.map(m => `<option value="${m.key}">${esc(m.label)}</option>`).join('')}</datalist></label>
      <label class="field" style="grid-column:span 2"><span>API key ${s.api_key_set ? '<small class="muted">(saved – leave empty to keep)</small>' : ''}</span><input id="s_k" type="password" placeholder="${s.api_key_set ? '********' : 'sk-ant-…'}"><small class="help-note">Claude: create a key at console.anthropic.com → API keys. The key stays on the S-ERP server and is never shown again.</small></label>
      <label class="field" style="grid-column:span 2"><span>Server address (only for an OpenAI-compatible server or a proxy)</span><input id="s_u" value="${esc(s.base_url)}" placeholder="http://192.168.1.20:11434/v1"></label>
      <label class="field"><span>Longest answer (tokens)</span><input id="s_t" type="number" value="${s.max_tokens}"></label>
      <label class="field"><span>Wait at most (seconds)</span><input id="s_w" type="number" value="${s.timeout_s}"></label>
    </div>
    <label class="check" style="margin-top:8px"><input type="checkbox" id="s_f" ${s.share_figures ? 'checked' : ''}> <span>Let the AI model read business figures (sales, stock, debtors) to answer questions. <small class="muted">Off: figures never leave this server; Thuso still explains and guides.</small></span></label>
    <label class="check"><input type="checkbox" id="s_d" ${s.daily_log ? 'checked' : ''}> <span>Keep a daily log of insights</span></label>
    <label class="check"><input type="checkbox" id="s_e" ${s.enabled ? 'checked' : ''}> <b>Assistant switched on</b></label>
    <div class="row" style="margin-top:12px;gap:6px"><span class="spacer"></span><button class="btn" id="s_test">Test the connection</button><button class="btn btn-primary" id="s_save">Save</button></div></div>
    <div class="card"><h3>${L('Use in the last 30 days', 'Tšebeliso matsatsing a 30')}</h3>${usage.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th>Day</th><th class="r">Answers</th><th class="r">by AI</th><th class="r">Tokens in / out</th></tr></thead><tbody>${usage.map(u => `<tr><td>${esc(String(u.day).slice(0, 10))}</td><td class="r">${u.answers}</td><td class="r">${u.ai_answers}</td><td class="r">${Number(u.tokens_in).toLocaleString()} / ${Number(u.tokens_out).toLocaleString()}</td></tr>`).join('')}</tbody></table></div>` : '<div class="muted">Nothing yet.</div>'}
    <p class="muted" style="font-size:12px">AI providers charge per token; the provider's own dashboard shows the cost.</p></div></div>`;
  const body = () => ({ provider: $('#s_p').value, model: $('#s_m').value, api_key: $('#s_k').value, base_url: $('#s_u').value, max_tokens: Number($('#s_t').value), timeout_s: Number($('#s_w').value), share_figures: $('#s_f').checked, daily_log: $('#s_d').checked, enabled: $('#s_e').checked });
  $('#s_save').onclick = async () => { try { await PUT('/assistant/settings', body()); toast('Saved'); location.reload(); } catch (e) { err(e); } };
  $('#s_test').onclick = async () => { try { await PUT('/assistant/settings', body()); const r = await POST('/assistant/settings/test'); toast(`✓ ${r.ms} ms: ${r.reply}`, 'ok', 8000); } catch (e) { err(e); } };
}

async function historyTab(ab) {
  const l = await GET('/assistant/actions?all=1');
  ab.innerHTML = `<div class="card"><h3>${L('What Thuso prepared and what was done', 'Seo Thuso a se lokisitseng')}</h3>${l.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th>Time</th><th>Person</th><th>Action</th><th>Status</th><th>Result</th></tr></thead><tbody>
    ${l.map(a => { let r = a.result; try { r = typeof r === 'string' ? JSON.parse(r) : r; } catch (_) {} return `<tr><td>${dt(a.created_at)}</td><td>${esc(a.user_name)}</td><td><b>${esc(a.action)}</b><br><small>${esc(a.summary || '')}</small></td><td>${esc(a.status)}</td><td><small>${esc((r && r.message) || '')}</small></td></tr>`; }).join('')}</tbody></table></div>` : '<div class="muted">Nothing yet.</div>'}
    <p class="muted" style="font-size:12px">Every change is also in Settings → Logs, under the person who confirmed it.</p></div>`;
}
