// Selling without a connection. While online, each till keeps a copy of what it needs on this device (products,
// prices, payment methods, the open session, the company for receipts). If S-ERP cannot be reached, quick sales go on:
// they are saved here with their own reference and the time they were made, and sent to S-ERP as soon as it can be
// reached again – never twice. Things that need the internet at that moment (My Wallet / Smartel push payments,
// airtime and electricity, the AI assistant) wait until the connection is back.
import { state, esc, money, modal, toast, confirmBox, dt } from './core.js';

const DB = 'serp-offline', VER = 1;
let dbp = null;
function idb() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    if (!('indexedDB' in self)) return rej(new Error('This browser cannot keep sales offline'));
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { keyPath: 'client_ref' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function op(store, mode, fn) {
  const d = await idb();
  return new Promise((res, rej) => { const t = d.transaction(store, mode); const s = t.objectStore(store); const q = fn(s); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); });
}
export const kvGet = k => op('kv', 'readonly', s => s.get(k)).catch(() => null);
export const kvSet = (k, v) => op('kv', 'readwrite', s => s.put(v, k)).catch(() => null);
const outAll = () => op('outbox', 'readonly', s => s.getAll()).then(r => (r || []).sort((a, b) => a.offline_at.localeCompare(b.offline_at))).catch(() => []);
const outPut = v => op('outbox', 'readwrite', s => s.put(v));
const outDel = k => op('outbox', 'readwrite', s => s.delete(k));

/** a network failure (S-ERP not reachable), as opposed to S-ERP saying no */
export const isNetwork = e => !!(e && (e.network || e.name === 'TypeError'));

/** remember what this till needs to sell offline */
export async function saveTill(terminalId, data) {
  await kvSet('till:' + terminalId, { ...data, saved_at: new Date().toISOString() });
  await kvSet('me', { user: state.user, company: state.company, logo: state.logo || null, last_terminal: terminalId });
}
export const loadTill = terminalId => kvGet('till:' + terminalId);
export const lastTill = async () => { const me = await kvGet('me'); return me && me.last_terminal ? { me, till: await loadTill(me.last_terminal) } : null; };

/** payment methods that work without a connection */
export const worksOffline = m => ['cash', 'card', 'mobile_money', 'other', 'account', 'voucher'].includes(m.kind) && !m.plugin_id;

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'off-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

/**
 * Save a quick sale made offline. `sale` = { session_id, terminal_id, mode, partner_id, lines, payments } (the normal
 * /pos/checkout body). Returns a receipt-ready order for printing.
 */
export async function queueSale(sale, { catalog, lineCalc }) {
  const client_ref = uuid(), now = new Date();
  const rec = { ...sale, client_ref, offline_at: now.toISOString(), user_id: state.user.id, user_name: state.user.name, status: 'waiting', error: null, tries: 0 };
  await outPut(rec);
  // receipt from what the till knows
  let subtotal = 0, tax = 0, total = 0;
  const lines = sale.lines.map(l => { const c = lineCalc(l); subtotal += c.net; tax += c.tax; total += c.total; return { ...l, line_total: c.total }; });
  const paid = sale.payments.reduce((s, p) => s + Number(p.amount || 0), 0);
  const methods = Object.fromEntries((catalog.methods || []).map(m => [m.id, m.name]));
  const cashBack = Math.max(0, Math.round((paid - total) * 100) / 100);
  setTimeout(() => syncSoon(), 2000);
  indicate();
  return { order: { id: null, number: 'OFFLINE ' + client_ref.slice(0, 8).toUpperCase(), created_at: now.toISOString().replace('T', ' ').slice(0, 19), paid_at: null, user_name: state.user.name,
    lines, subtotal: Math.round(subtotal * 100) / 100, tax_total: Math.round(tax * 100) / 100, total: Math.round(total * 100) / 100, discount_total: 0, change_given: cashBack,
    payments: sale.payments.map(p => ({ method_name: methods[p.method_id] || 'Payment', reference: p.reference, amount: p.amount })), offline: true }, change: cashBack, client_ref };
}

/* ---------------- sending them to S-ERP ---------------- */
let syncing = false, timer = null, online = true;
export const isOnline = () => online;
export function setOnline(v) { if (online !== v) { online = v; indicate(); if (v) syncSoon(); } }

async function post(body) {
  let r;
  try { r = await fetch('/api/pos/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}) }, body: JSON.stringify(body) }); }
  catch (_) { throw Object.assign(new Error('offline'), { network: true }); }
  if (r.status >= 502 && r.status <= 530 && !(r.headers.get('content-type') || '').includes('json')) throw Object.assign(new Error('offline'), { network: true });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `S-ERP answered ${r.status}`), { status: r.status });
  return j;
}

export async function syncNow({ quiet = true } = {}) {
  if (syncing) return; syncing = true;
  let sent = 0, failed = 0;
  try {
    for (const s of await outAll()) {
      if (s.status === 'failed' && quiet) continue; // waits for someone to look at it
      try {
        const { status, error, tries, user_name, user_id, ...body } = s;
        await post(body); await outDel(s.client_ref); sent++; setOnline(true);
      } catch (e) {
        if (e.network) { setOnline(false); break; }
        if (e.status === 401) { toast('Sign in again to send the offline sales', 'err', 6000); break; }
        failed++; await outPut({ ...s, status: 'failed', error: e.message, tries: (s.tries || 0) + 1 });
      }
    }
  } finally { syncing = false; indicate(); }
  if (sent) toast(`${sent} offline sale${sent > 1 ? 's' : ''} sent to S-ERP ✓`);
  if (failed) toast(`${failed} offline sale${failed > 1 ? 's' : ''} need attention – tap the offline badge`, 'err', 7000);
  return { sent, failed };
}
export function syncSoon() { clearTimeout(timer); timer = setTimeout(() => syncNow(), 500); }

/** is S-ERP reachable? (cheap check) */
export async function ping() {
  try { const r = await fetch('/api/status', { cache: 'no-store', signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined }); const ok = r.ok && (r.headers.get('content-type') || '').includes('json'); setOnline(ok); return ok; }
  catch (_) { setOnline(false); return false; }
}

/* ---------------- the badge (bottom left) ---------------- */
async function indicate() {
  const list = await outAll(); const waiting = list.filter(x => x.status !== 'failed').length, failed = list.length - waiting;
  let el = document.getElementById('offlineBadge');
  if (online && !list.length) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('button'); el.id = 'offlineBadge'; el.className = 'offline-badge'; el.onclick = outboxDialog; document.body.appendChild(el); }
  el.className = 'offline-badge ' + (!online ? 'is-off' : failed ? 'is-bad' : 'is-wait');
  el.innerHTML = !online ? `⚡ Offline – selling continues${waiting ? ` · ${waiting} to send` : ''}` : failed ? `⚠ ${failed} offline sale${failed > 1 ? 's' : ''} need attention` : `⟳ Sending ${waiting} offline sale${waiting > 1 ? 's' : ''}…`;
}

async function outboxDialog() {
  const list = await outAll();
  const close = modal({ title: 'Sales made offline', size: 'lg', body: `
    <p class="muted" style="margin-top:0">${online ? 'S-ERP can be reached.' : 'S-ERP cannot be reached right now – these sales are safe on this device and are sent automatically when the connection is back.'}</p>
    ${list.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th>Time</th><th>Cashier</th><th class="r">Total</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.map(s => { const tot = s.lines.reduce((a, l) => a + Number(l.qty) * Number(l.unit_price) * (1 - Number(l.discount_pct || 0) / 100), 0);
      return `<tr><td>${dt(s.offline_at)}</td><td>${esc(s.user_name || '')}</td><td class="r">${money(tot)}</td><td>${s.status === 'failed' ? `<span class="badge badge-cancelled">Needs attention</span><br><small>${esc(s.error || '')}</small>` : '<span class="badge badge-draft">Waiting</span>'}</td>
      <td>${s.status === 'failed' ? `<button class="btn btn-sm" data-retry="${s.client_ref}">Try again</button> <button class="btn btn-sm btn-danger" data-del="${s.client_ref}">Remove</button>` : ''}</td></tr>`; }).join('')}
    </tbody></table></div>` : '<div class="empty">Nothing waiting.</div>'}`,
    actions: [{ label: 'Close' }, { label: '⟳ Send now', cls: 'btn-primary', onClick: async c => { for (const s of list.filter(x => x.status === 'failed')) await outPut({ ...s, status: 'waiting' }); await ping(); await syncNow(); c(); } }],
    onOpen: r => {
      r.querySelectorAll('[data-retry]').forEach(b => b.onclick = async () => { const s = list.find(x => x.client_ref === b.dataset.retry); await outPut({ ...s, status: 'waiting' }); await syncNow(); close(); outboxDialog(); });
      r.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
        if (!(await confirmBox('Remove this offline sale? It will NOT be booked in S-ERP – only do this if it was entered again by hand or was never really made.', { danger: true, okLabel: 'Remove' }))) return;
        await outDel(b.dataset.del); close(); indicate(); outboxDialog();
      });
    } });
}

/** start watching the connection (once) */
let started = false;
export function startWatching() {
  if (started) return; started = true;
  addEventListener('online', () => { ping(); });
  addEventListener('offline', () => setOnline(false));
  setInterval(async () => { const l = await outAll(); if (l.some(x => x.status !== 'failed') || !online) { if (await ping()) syncNow(); } }, 30000);
  indicate(); ping().then(ok => { if (ok) syncNow(); });
}
