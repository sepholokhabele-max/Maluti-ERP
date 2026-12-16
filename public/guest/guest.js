// S-ERP guest page: sign in on the guest Wi-Fi, give your table number, order from the menu, follow and pay your bill.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get: k => { try { return localStorage.getItem(k); } catch (_) { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (_) { /* private mode */ } }
};
const sess = {
  get: k => { try { return sessionStorage.getItem(k); } catch (_) { return null; } },
  set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch (_) { /* private mode */ } }
};

let lang = store.get('serp_guest_lang') === 'st' ? 'st' : 'en';
const L = (en, st) => lang === 'st' && st ? st : en;

const S = { token: store.get('serp_guest'), info: null, me: null, menu: null, cart: new Map(), tab: 'menu', cat: null, q: '', seen: new Map(), wifi: null, poll: null, pay: null };

async function api(method, url, body) {
  let r;
  try {
    r = await fetch('/api/guest' + url, { method, headers: { 'Content-Type': 'application/json', ...(S.token ? { 'X-Guest-Token': S.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch (_) { throw Object.assign(new Error(L('No connection. Check that you are on the Wi-Fi and try again.', 'Ha ho khokahano. Hlahloba hore u Wi-Fi ebe u leka hape.')), { status: 0 }); }
  let d = {}; try { d = await r.json(); } catch (_) { /* empty */ }
  if (r.status === 401 && S.token && !url.startsWith('/login')) { S.token = null; store.set('serp_guest', null); setTimeout(boot, 0); }
  if (!r.ok) throw Object.assign(new Error(d.error || `Error ${r.status}`), { status: r.status });
  return d;
}
const money = n => `${(S.info && S.info.company.currency) || 'M'} ${Number(n || 0).toFixed(2)}`;
function toast(msg, bad) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, bad ? 5000 : 3000);
}
function sheet(html, onOpen) {
  const s = $('#sheet'); $('#sheetCard').innerHTML = html; s.hidden = false;
  s.onclick = e => { if (e.target === s) closeSheet(); };
  if (onOpen) onOpen($('#sheetCard'));
}
function closeSheet() { $('#sheet').hidden = true; $('#sheetCard').innerHTML = ''; if (S.pay) { clearTimeout(S.pay.timer); S.pay = null; } }
const errBox = (el, e) => { el.innerHTML = `<div class="err">${esc(e.message || e)}</div>`; };

// ------------------------------------------------------------------ start
const params = new URLSearchParams(location.search);
if (params.get('t')) store.set('serp_guest_t', params.get('t'));
if (params.get('r')) store.set('serp_guest_r', params.get('r'));
if (params.get('login')) sess.set('serp_guest_hotspot', JSON.stringify({ mac: params.get('mac'), ip: params.get('ip'), login: params.get('login') }));
const cameBackFromWifi = params.get('wifi') === '1';
if ([...params.keys()].length) history.replaceState(null, '', location.pathname);

async function boot() {
  clearInterval(S.poll);
  $('#nav').hidden = true; $('#cartbar').hidden = true;
  const qs = new URLSearchParams();
  if (store.get('serp_guest_t')) qs.set('t', store.get('serp_guest_t'));
  if (store.get('serp_guest_r')) qs.set('r', store.get('serp_guest_r'));
  try { S.info = await api('GET', '/info' + (String(qs) ? '?' + qs : '')); }
  catch (e) { $('#app').innerHTML = `<div class="card center"><h2>${L('Cannot open the guest page', 'Leqephe ha le bulehe')}</h2><p class="muted">${esc(e.message)}</p><button class="btn" onclick="location.reload()">${L('Try again', 'Leka hape')}</button></div>`; return; }
  document.title = (S.info.company.name || 'Guest') + ' – ' + L('Wi-Fi & menu', 'Wi-Fi le lijo');
  header();
  if (!S.info.enabled) { $('#app').innerHTML = `<div class="card center"><h2>${L('Welcome!', 'Rea u amohela!')}</h2><p class="muted">${L('Ordering from your phone is not available right now. Please ask the waiter.', 'Ho odara ka fono ha ho fumanehe hona joale. Ka kopo botsa mosebeletsi.')}</p></div>`; return; }
  if (S.info.room_code_ok === false) { store.set('serp_guest_r', null); toast(L('That room code is old – ask reception', 'Khoutu ea kamore ea khale – botsa reception'), true); }
  if (S.info.table_code_ok === false) { store.set('serp_guest_t', null); toast(L('That table code is old – ask the waiter or type your table number', 'Khoutu ea tafole ea khale – botsa mosebeletsi'), true); }
  if (S.token && S.info.me) return afterAuth();
  authScreen();
}

function header() {
  const i = S.info, c = i.company, t = S.me && S.me.table, st = S.me && S.me.stay;
  const where = [t ? L('Table ', 'Tafole ') + t.name : '', st ? st.room : ''].filter(Boolean).join(' · ');
  $('#hd').innerHTML = `${i.logo ? `<img src="${i.logo}" alt="">` : ''}<div class="nm"><b>${esc(c.name || L('Welcome', 'Rea u amohela'))}</b><small>${where ? esc(where) : esc(c.address || '')}</small></div>
    ${S.token && S.me ? `<button class="tb" id="acct">${t ? '🍽️ ' + esc(t.name) : st ? '🛏️ ' + esc(st.room) : '☰'}</button>` : `<button class="lang" id="lng">${lang === 'st' ? 'English' : 'Sesotho'}</button>`}`;
  const a = $('#acct'); if (a) a.onclick = accountSheet;
  const l = $('#lng'); if (l) l.onclick = switchLang;
}
function switchLang() { lang = lang === 'st' ? 'en' : 'st'; store.set('serp_guest_lang', lang); closeSheet(); header(); render(); }

// ------------------------------------------------------------------ sign up / sign in
let authMode = 'up';
function authScreen() {
  const i = S.info;
  $('#app').innerHTML = `<div class="hero"><h1>${L('Welcome', 'Rea u amohela')}${i.company.name ? ' – ' + esc(i.company.name) : ''}</h1>
    <p>${esc(i.welcome || (i.room ? L('Sign in once to get on the Wi-Fi, order room service and ask us for anything during your stay.', 'Kena hang ho fumana Wi-Fi, ho odara lijo kamoreng le ho kopa thuso.') : L('Sign in once to get on the Wi-Fi, see the menu and order from your table.', 'Kena hang ho fumana Wi-Fi, ho bona lijo le ho odara u le tafoleng.')))}</p>
    ${i.table ? `<p style="margin-top:8px"><b>${L('Table', 'Tafole')} ${esc(i.table.name)}</b> · ${esc(i.table.floor)}</p>` : ''}
    ${i.room ? `<p style="margin-top:8px"><b>🛏️ ${esc(i.room.name)}</b>${i.room.floor ? ' · ' + esc(i.room.floor) : ''}</p>` : ''}</div>
  <div class="card"><div class="seg"><button data-m="up" class="${authMode === 'up' ? 'on' : ''}">${L('I am new', 'Ke mocha')}</button><button data-m="in" class="${authMode === 'in' ? 'on' : ''}">${L('I have been here', 'Ke kile ka tla')}</button></div>
  <form id="af" autocomplete="on">
    ${authMode === 'up' ? `<label>${L('Your name', 'Lebitso la hau')}</label><input name="name" autocomplete="name" required maxlength="80">` : ''}
    <label>${L('Cell number', 'Nomoro ea selefouno')}</label><input name="cell" type="tel" inputmode="numeric" autocomplete="tel" placeholder="5xxx xxxx" required>
    <label>${authMode === 'up' ? L('Choose a password', 'Khetha phasewete') : L('Password', 'Phasewete')}</label><input name="password" type="password" autocomplete="${authMode === 'up' ? 'new-password' : 'current-password'}" required minlength="4">
    ${authMode === 'up' ? `<label class="chk"><input type="checkbox" name="marketing_ok"> ${L('Send me specials and news by SMS', 'Nthomelle litheko tse khethehileng ka SMS')}</label>` : ''}
    <div class="gap"></div><button class="btn" id="go">${authMode === 'up' ? L('Sign up and continue', 'Ingolise ’me u tsoele pele') : L('Sign in', 'Kena')}</button>
    <div id="am"></div>
  </form>
  ${authMode === 'in' ? `<p class="center small"><a href="#" id="fg">${L('Forgot your password?', 'U lebetse phasewete?')}</a></p>` : `<p class="muted small center">${L('We use your number only for your account here.', 'Re sebelisa nomoro ea hau bakeng sa akhaonto ea hau feela.')}</p>`}</div>`;
  document.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { authMode = b.dataset.m; authScreen(); });
  $('#af').onsubmit = async e => {
    e.preventDefault();
    const f = e.target, b = $('#go'); b.disabled = true;
    try {
      const body = { cell: f.cell.value, password: f.password.value };
      if (authMode === 'up') Object.assign(body, { name: f.name.value, marketing_ok: f.marketing_ok.checked });
      const r = await api('POST', authMode === 'up' ? '/register' : '/login', body);
      S.token = r.token; store.set('serp_guest', r.token);
      await afterAuth(true);
    } catch (x) { if (x.status === 409) { authMode = 'in'; authScreen(); toast(x.message); return; } errBox($('#am'), x); b.disabled = false; }
  };
  const fg = $('#fg'); if (fg) fg.onclick = e => { e.preventDefault(); forgotSheet(); };
}

function forgotSheet() {
  sheet(`<h2>${L('Reset your password', 'Fetola phasewete')}</h2><p class="muted small">${L('We send a code to your phone by SMS. If it does not come, a waiter can reset your password.', 'Re romela khoutu ka SMS. Haeba e sa fihle, mosebeletsi a ka u thusa.')}</p>
    <label>${L('Cell number', 'Nomoro ea selefouno')}</label><input id="fc" type="tel" inputmode="numeric"><div class="gap"></div><button class="btn" id="fs">${L('Send code', 'Romela khoutu')}</button><div id="fm"></div>
    <div id="f2" hidden><label>${L('Code from the SMS', 'Khoutu ea SMS')}</label><input id="fk" inputmode="numeric" maxlength="6"><label>${L('New password', 'Phasewete e ncha')}</label><input id="fp" type="password" minlength="4"><div class="gap"></div><button class="btn" id="fr">${L('Save and sign in', 'Boloka ’me u kene')}</button></div>`, c => {
    c.querySelector('#fs').onclick = async () => { try { await api('POST', '/forgot', { cell: c.querySelector('#fc').value }); c.querySelector('#f2').hidden = false; c.querySelector('#fm').innerHTML = `<p class="ok small">${L('If the number is registered, the code is on its way.', 'Haeba nomoro e ngolisitsoe, khoutu e tla.')}</p>`; } catch (e) { errBox(c.querySelector('#fm'), e); } };
    c.querySelector('#fr').onclick = async () => {
      try { const r = await api('POST', '/reset', { cell: c.querySelector('#fc').value, code: c.querySelector('#fk').value, password: c.querySelector('#fp').value }); S.token = r.token; store.set('serp_guest', r.token); closeSheet(); await afterAuth(true); }
      catch (e) { errBox(c.querySelector('#fm'), e); }
    };
  });
}

// ------------------------------------------------------------------ after signing in: Wi-Fi, table, then the menu
async function afterAuth(fresh) {
  // the hotspot sent this phone here: log it in to the Wi-Fi (the router takes over and brings the phone back)
  const hs = sess.get('serp_guest_hotspot');
  if (hs) {
    sess.set('serp_guest_hotspot', null);
    try {
      const h = JSON.parse(hs);
      const w = await api('POST', '/wifi', { ...h, dst: location.origin + '/guest/?wifi=1' });
      if (w.action) {
        $('#app').innerHTML = `<div class="card center"><div class="spin"></div><p>${L('Connecting you to the Wi-Fi…', 'Re u kenya Wi-Fi…')}</p></div>`;
        const f = document.createElement('form'); f.method = 'post'; f.action = w.action;
        for (const [k, v] of Object.entries(w.fields)) { const i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = v; f.appendChild(i); }
        document.body.appendChild(f); f.submit();
        return;
      }
    } catch (e) { toast(e.message, true); }
  }
  if (cameBackFromWifi) toast(L('You are connected to the Wi-Fi ✓', 'U kene Wi-Fi ✓'));
  const tt = store.get('serp_guest_t');
  if (tt) { store.set('serp_guest_t', null); try { await api('POST', '/table', { token: tt }); } catch (e) { toast(e.message, true); } }
  const rr = store.get('serp_guest_r');
  if (rr) { store.set('serp_guest_r', null); try { await api('POST', '/room', { token: rr }); S.tab = 'room'; } catch (e) { toast(e.message, true); } }
  try { S.wifi = await api('POST', '/wifi', {}); } catch (_) { S.wifi = null; }
  S.me = await api('GET', '/me');
  if (S.me.stay && !S.me.table && S.tab === 'menu' && !S.cart.size) S.tab = 'room'; // hotel guests start on their room
  await refresh();
  if (fresh) toast(L(`Welcome, ${S.me.guest.name.split(' ')[0]}!`, `Rea u amohela, ${S.me.guest.name.split(' ')[0]}!`));
  clearInterval(S.poll);
  S.poll = setInterval(() => { if (!document.hidden && S.token) refresh(true).catch(() => {}); }, 8000);
}

async function refresh(quiet) {
  const me = await api('GET', '/me');
  // tell the guest when the waiter accepted or declined an order
  for (const q of me.requests) {
    const was = S.seen.get(q.id);
    if (quiet && was && was !== q.status) {
      if (q.kind === 'order' && (q.status === 'accepted' || q.status === 'info')) toast(L('The waiter confirmed your order 👍', 'Mosebeletsi o amohetse odara ea hau 👍'));
      if (q.kind === 'order' && q.status === 'declined') toast(L('An order could not be taken: ', 'Odara ha ea amoheleha: ') + (q.reason || ''), true);
      if ((q.kind === 'call' || q.kind === 'bill') && q.status === 'done') toast(L('The waiter is on the way', 'Mosebeletsi oa tla'));
      if (q.kind === 'service' && q.status === 'done') toast(L(`Done: ${q.topic_name}`, `E phethiloe: ${q.topic_name}`));
    }
    S.seen.set(q.id, q.status);
  }
  if (me.closed && me.closed.number) store.set('serp_guest_last', JSON.stringify(me.closed));
  const tableChanged = !!(S.me && S.me.table) !== !!me.table || !!(S.me && S.me.stay) !== !!me.stay;
  S.me = me;
  if (!quiet || tableChanged) { header(); render(); } else if (S.tab === 'bill') render(); else nav();
}

function render() {
  if (!S.me) return;
  if (!S.me.table && !S.me.stay) return tableScreen();
  if (S.tab === 'bill' && !S.me.table) S.tab = S.me.stay ? 'room' : 'menu';
  if (S.tab === 'room' && !S.me.stay) S.tab = 'menu';
  nav();
  if (S.tab === 'bill') return billScreen();
  if (S.tab === 'room') return roomScreen();
  if (S.tab === 'wifi') return wifiScreen();
  return menuScreen();
}

// ------------------------------------------------------------------ table
function tableScreen() {
  $('#nav').hidden = true; $('#cartbar').hidden = true;
  const last = (() => { try { return JSON.parse(store.get('serp_guest_last') || 'null'); } catch (_) { return null; } })();
  const reqQr = S.info.require_qr;
  $('#app').innerHTML = `${S.me.closed && S.me.closed.number ? `<div class="card center"><h2 class="ok">${L('Paid – thank you!', 'E lefiloe – re a leboha!')}</h2><p class="muted">${esc(S.me.closed.number)} · ${money(S.me.closed.total)}</p>${S.me.closed.receipt_url ? `<a class="btn ghost" href="${esc(S.me.closed.receipt_url)}">${L('See your receipt', 'Bona rasiti')}</a>` : ''}</div>` : ''}
  ${wifiCard()}
  <div class="card"><h2>${L('Which table are you at?', 'U tafoleng efe?')}</h2>
  ${reqQr ? `<p class="muted">${L('Scan the QR code on your table with your phone’s camera to start ordering.', 'Scan QR khoutu e tafoleng ea hau ka khamera ea fono.')}</p>`
    : `<p class="muted small">${L('The number is on the card on your table.', 'Nomoro e kareteng e tafoleng.')}</p>
    <form id="tf"><input id="tn" class="bigtable" style="font-size:30px;text-align:center" placeholder="T5" autocomplete="off" required maxlength="20"><div class="gap"></div><button class="btn">${L('Continue', 'Tsoela pele')}</button><div id="tm"></div></form>`}
  </div>
  ${last && last.receipt_url && !(S.me.closed && S.me.closed.number) ? `<p class="center small"><a href="${esc(last.receipt_url)}">${L('Your last receipt', 'Rasiti ea hau ea ho qetela')} (${esc(last.number)})</a></p>` : ''}
  ${S.info.has_rooms ? `<div class="card"><h2>🛏️ ${L('Staying with us?', 'U robala mona?')}</h2><p class="muted small">${L('Scan the QR code in your room, or type your room number (your cell number must be the one on your booking).', 'Scan QR e kamoreng, kapa ngola nomoro ea kamore.')}</p>
    <form id="rf"><input id="rn" style="font-size:22px;text-align:center" placeholder="${L('Room number', 'Nomoro ea kamore')}" autocomplete="off" required maxlength="20"><div class="gap"></div><button class="btn dark">${L('Link my room', 'Hokahanya kamore')}</button><div id="rm"></div></form></div>` : ''}
  <div class="card"><h2>${L('The menu', 'Lenane la lijo')}</h2><p class="muted small">${L('You can look at the menu now; to order, tell us your table first.', 'U ka sheba lijo joale; ho odara, re bolelle tafole pele.')}</p><button class="btn ghost" id="peek">${L('See the menu', 'Bona lijo')}</button></div>`;
  const tf = $('#tf');
  if (tf) tf.onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api('POST', '/table', { table: $('#tn').value });
      if (r.choose) {
        $('#tm').innerHTML = `<p class="small muted">${L('Which one?', 'Efe?')}</p>` + r.choose.map(t => `<button type="button" class="btn ghost" style="margin-top:8px" data-t="${t.id}">${esc(t.name)} · ${esc(t.floor)}</button>`).join('');
        document.querySelectorAll('[data-t]').forEach(b => b.onclick = async () => { try { await api('POST', '/table', { table: $('#tn').value, table_id: Number(b.dataset.t) }); S.tab = 'menu'; await refresh(); } catch (x) { errBox($('#tm'), x); } });
        return;
      }
      S.tab = 'menu'; await refresh();
      toast(L(`Table ${r.table.name} – enjoy!`, `Tafole ${r.table.name} – natefeloa!`));
    } catch (x) { errBox($('#tm'), x); }
  };
  const rf = $('#rf');
  if (rf) rf.onsubmit = async e => { e.preventDefault(); try { const r = await api('POST', '/room', { room: $('#rn').value }); S.tab = 'room'; await refresh(); toast(L(`${r.room.name} – welcome!`, `${r.room.name} – rea u amohela!`)); } catch (x) { errBox($('#rm'), x); } };
  if (!S.info.has_tables && tf) tf.closest('.card').hidden = true;
  $('#peek').onclick = async () => { await loadMenu(); sheet(`<h2>${L('Menu', 'Lijo')}</h2>${S.menu.map(c => `<div class="cat">${esc(c.name)}</div>${c.products.map(p => `<div class="item"><div class="nm"><b>${esc(p.name)}</b></div><div class="pr">${money(p.price)}</div></div>`).join('')}`).join('')}<div class="gap"></div><button class="btn ghost" id="cl">${L('Close', 'Koala')}</button>`, c => { c.querySelector('#cl').onclick = closeSheet; }); };
}

// ------------------------------------------------------------------ navigation
function nav() {
  const n = $('#nav'); n.hidden = false;
  const o = S.me.order, pend = S.me.requests.filter(q => q.kind === 'order' && q.status === 'new').length;
  const tabs = [['menu', '📖', L('Menu', 'Lijo')]];
  if (S.me.table) tabs.push(['bill', '🧾', L('My bill', 'Bili')]);
  if (S.me.stay) tabs.push(['room', '🛏️', L('My room', 'Kamore')]);
  if (S.wifi && S.wifi.mode === 'show') tabs.push(['wifi', '📶', 'Wi-Fi']);
  n.innerHTML = tabs.map(([k, i, t]) => `<button data-tab="${k}" class="${S.tab === k ? 'on' : ''}"><span class="i">${i}</span>${t}${k === 'bill' && (pend || (o && o.lines.length)) ? `<span class="dot">${pend ? '…' : o.lines.length}</span>` : ''}</button>`).join('')
    + (S.me.table ? `<button id="callB"><span class="i">🙋</span>${L('Waiter', 'Mosebeletsi')}</button>` : '');
  n.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { S.tab = b.dataset.tab; window.scrollTo(0, 0); render(); });
  if ($('#callB')) $('#callB').onclick = callSheet;
  cartbar();
}

function callSheet() {
  sheet(`<h2>${L('Call the waiter', 'Bitsa mosebeletsi')}</h2>
    <button class="btn" id="c1">🙋 ${L('Please come to my table', 'Ke kopa u tle tafoleng ea ka')}</button><div class="gap"></div>
    <button class="btn dark" id="c2">🧾 ${L('Bring the bill', 'Tlisa bili')}</button><div class="gap"></div>
    <label>${L('Message (optional)', 'Molaetsa (ha o hlokahale)')}</label><input id="cn" maxlength="200" placeholder="${L('e.g. more napkins please', 'mohl. li-napkin tse ling')}">
    <div class="gap"></div><button class="btn ghost" id="cx">${L('Cancel', 'Hlakola')}</button><div id="cm"></div>`, c => {
    const go = kind => async () => { try { const r = await api('POST', '/call', { kind, note: c.querySelector('#cn').value }); closeSheet(); toast(r.again ? L('The waiter already knows – coming soon', 'Mosebeletsi o se a tseba') : L('The waiter has been called', 'Mosebeletsi o bitsitsoe')); refresh(true); } catch (e) { errBox(c.querySelector('#cm'), e); } };
    c.querySelector('#c1').onclick = go('call'); c.querySelector('#c2').onclick = go('bill'); c.querySelector('#cx').onclick = closeSheet;
  });
}

function accountSheet() {
  const t = S.me.table;
  sheet(`<h2>${esc(S.me.guest.name)}</h2><p class="muted small">${esc(S.me.guest.cell)}${t ? ` · ${L('Table', 'Tafole')} ${esc(t.name)} (${esc(t.floor)})` : ''}</p>
    ${t ? `<button class="btn ghost" id="ct">${L('Change table', 'Fetola tafole')}</button><div class="gap"></div>` : `<button class="btn ghost" id="at">🍽️ ${L('I am at a table', 'Ke tafoleng')}</button><div class="gap"></div>`}
    ${S.me.stay ? `<button class="btn ghost" id="ur">${L('Unlink my room', 'Khaola kamore')} (${esc(S.me.stay.room)})</button><div class="gap"></div>` : S.info.has_rooms ? `<button class="btn ghost" id="lr">🛏️ ${L('Link my room', 'Hokahanya kamore')}</button><div class="gap"></div>` : ''}
    <button class="btn ghost" id="lg">${lang === 'st' ? 'English' : 'Sesotho'}</button><div class="gap"></div>
    <button class="btn ghost" id="so">${L('Sign out', 'Tsoa')}</button><div class="gap"></div><button class="btn" id="cl">${L('Close', 'Koala')}</button>`, c => {
    const ct = c.querySelector('#ct'); if (ct) ct.onclick = async () => { await api('POST', '/table/leave'); closeSheet(); S.cart.clear(); await refresh(); };
    c.querySelector('#lg').onclick = switchLang;
    const at = c.querySelector('#at'); if (at) at.onclick = () => { closeSheet(); placePrompt('table'); };
    const lr = c.querySelector('#lr'); if (lr) lr.onclick = () => { closeSheet(); placePrompt('room'); };
    const ur = c.querySelector('#ur'); if (ur) ur.onclick = async () => { await api('POST', '/room/leave'); closeSheet(); await refresh(); };
    c.querySelector('#so').onclick = async () => { await api('POST', '/logout').catch(() => {}); S.token = null; store.set('serp_guest', null); S.me = null; S.cart.clear(); closeSheet(); boot(); };
    c.querySelector('#cl').onclick = closeSheet;
  });
}

// ------------------------------------------------------------------ menu and the order basket
async function loadMenu() { if (!S.menu) S.menu = await api('GET', '/menu'); return S.menu; }

async function menuScreen() {
  await loadMenu();
  const m = S.menu;
  if (!m.length) { $('#app').innerHTML = `<div class="card center muted">${L('The menu is empty right now – please ask the waiter.', 'Lenane le se nang letho – botsa mosebeletsi.')}</div>`; return; }
  const q = S.q.toLowerCase();
  const cats = m.map(c => ({ ...c, products: c.products.filter(p => !q || p.name.toLowerCase().includes(q)) })).filter(c => c.products.length);
  $('#app').innerHTML = `${!S.me.can_order ? `<div class="card small">${L('Scan the QR code on your table to order. You can still look at the menu.', 'Scan QR khoutu e tafoleng ho odara.')}</div>` : ''}
    <input id="ms" placeholder="🔎 ${L('Search the menu', 'Batla lijong')}" value="${esc(S.q)}" style="margin-bottom:10px">
    <div class="chips">${m.map(c => `<button class="chip" data-c="${c.id}">${esc(c.name)}</button>`).join('')}</div>
    ${cats.map(c => `<div class="cat" id="cat${c.id}">${esc(c.name)}</div><div class="card" style="padding:4px 14px">${c.products.map(p => {
      const n = (S.cart.get(p.id) || {}).qty || 0;
      return `<div class="item"><div class="nm"><b>${esc(p.name)}</b><span class="pr">${money(p.price)}</span></div>
        <div class="qty">${n ? `<button data-minus="${p.id}" aria-label="less">−</button><span>${n}</span>` : ''}<button class="add" data-plus="${p.id}" aria-label="add" ${S.me.can_order ? '' : 'disabled'}>+</button></div></div>`;
    }).join('')}</div>`).join('') || `<p class="center muted">${L('Nothing found', 'Ha ho letho')}</p>`}`;
  const ms = $('#ms');
  ms.oninput = () => { S.q = ms.value; clearTimeout(ms.t); ms.t = setTimeout(() => { menuScreen().then(() => { const x = $('#ms'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }); }, 250); };
  document.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { const el = document.getElementById('cat' + b.dataset.c); if (el) window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - 110, behavior: 'smooth' }); document.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b)); });
  document.querySelectorAll('[data-plus]').forEach(b => b.onclick = () => change(Number(b.dataset.plus), 1));
  document.querySelectorAll('[data-minus]').forEach(b => b.onclick = () => change(Number(b.dataset.minus), -1));
  cartbar();
}
const product = id => (S.menu || []).flatMap(c => c.products).find(p => p.id === id);
function change(id, d) {
  const cur = S.cart.get(id) || { qty: 0, note: '' };
  cur.qty = Math.max(0, Math.min(50, cur.qty + d));
  if (cur.qty) S.cart.set(id, cur); else S.cart.delete(id);
  const y = scrollY; menuScreen().then(() => window.scrollTo(0, y));
}
function cartTotal() { let n = 0, t = 0; for (const [id, x] of S.cart) { const p = product(id); if (p) { n += x.qty; t += x.qty * p.price; } } return { n, t }; }
function cartbar() {
  const cb = $('#cartbar'), { n, t } = cartTotal();
  if (!n || S.tab !== 'menu') { cb.hidden = true; return; }
  cb.hidden = false;
  cb.innerHTML = `<button class="btn" id="rv"><span>🛒 ${n} ${n === 1 ? L('item', 'ntho') : L('items', 'lintho')}</span><span>${L('Review order', 'Sheba odara')} · ${money(t)}</span></button>`;
  $('#rv').onclick = reviewSheet;
}

function reviewSheet() {
  const rows = [...S.cart].map(([id, x]) => ({ p: product(id), ...x, id })).filter(r => r.p);
  const { t } = cartTotal();
  const both = !!(S.me.table && S.me.stay);
  let dest = S.me.table ? 'table' : 'room';
  sheet(`<h2>${L('Your order', 'Odara ea hau')} · ${S.me.table ? `${L('Table', 'Tafole')} ${esc(S.me.table.name)}` : esc(S.me.stay.room)}</h2>
    ${both ? `<div class="seg" id="dst"><button data-d="table" class="on">🍽️ ${L('To my table', 'Tafoleng')} ${esc(S.me.table.name)}</button><button data-d="room">🛏️ ${L('Room service', 'Kamoreng')}</button></div>` : ''}
    ${!S.me.table ? `<p class="small muted">🛏️ ${L('Room service to', 'Ho tlisoa ho')} ${esc(S.me.stay.room)}${S.me.stay.company ? '' : ' – ' + L('charged to your room', 'ho bili ea kamore')}</p>` : ''}
    ${rows.map(r => `<div class="line"><span class="q">${r.qty}×</span><div class="n"><b>${esc(r.p.name)}</b><input data-note="${r.id}" value="${esc(r.note || '')}" maxlength="120" placeholder="${L('Note, e.g. no onions', 'Tlhaloso, mohl. ntle le eiee')}" style="margin-top:6px;padding:9px 11px;font-size:14px"></div><span class="a">${money(r.qty * r.p.price)}</span></div>`).join('')}
    <div class="tot big"><span>${L('Total', 'Kakaretso')}</span><span>${money(t)}</span></div>
    <p class="muted small">${L('Prices are confirmed by the till; specials are taken off automatically.', 'Litheko li netefatsoa ke till.')}</p>
    <label>${L('Anything else for the waiter?', 'Ho hong bakeng sa mosebeletsi?')}</label><input id="on" maxlength="200">
    <div class="gap"></div><button class="btn" id="send">${L('Send order to the waiter', 'Romela odara ho mosebeletsi')}</button><div class="gap"></div><button class="btn ghost" id="more">${L('Add more', 'Eketsa')}</button><div id="om"></div>`, c => {
    c.querySelectorAll('[data-note]').forEach(i => i.oninput = () => { const x = S.cart.get(Number(i.dataset.note)); if (x) x.note = i.value; });
    c.querySelector('#more').onclick = closeSheet;
    c.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { dest = b.dataset.d; c.querySelectorAll('[data-d]').forEach(x => x.classList.toggle('on', x === b)); });
    c.querySelector('#send').onclick = async () => {
      const b = c.querySelector('#send'); b.disabled = true;
      try {
        const r = await api('POST', '/order', { to: dest, items: [...S.cart].map(([id, x]) => ({ product_id: id, qty: x.qty, note: x.note || undefined })), note: c.querySelector('#on').value });
        S.cart.clear(); closeSheet(); S.tab = dest === 'room' ? 'room' : 'bill';
        toast(r.status === 'accepted' ? L('Sent to the kitchen 👨‍🍳', 'E rometsoe kichineng 👨‍🍳') : L('Sent! The waiter will confirm your order.', 'E rometsoe! Mosebeletsi o tla netefatsa.'));
        await refresh();
      } catch (e) { errBox(c.querySelector('#om'), e); b.disabled = false; }
    };
  });
}

// ------------------------------------------------------------------ the bill
const ST = () => ({ new: L('waiting for the waiter', 'e emetse mosebeletsi'), accepted: L('confirmed', 'e amohetsoe'), info: L('confirmed', 'e amohetsoe'), declined: L('not taken', 'ha ea amoheloa'), done: L('done', 'e phethiloe'), waiting: L('waiting for approval', 'e emetse tumello') });
function billScreen() {
  $('#cartbar').hidden = true;
  const o = S.me.order, reqs = S.me.requests;
  const pending = reqs.filter(q => q.kind === 'order' && q.status === 'new');
  const declined = reqs.filter(q => q.kind === 'order' && q.status === 'declined').slice(0, 3);
  $('#app').innerHTML = `
  ${pending.map(q => `<div class="card"><div class="row" style="justify-content:space-between"><b>${L('Order sent', 'Odara e rometsoe')}</b><span class="st new">${ST().new}</span></div>
    ${q.items.map(i => `<div class="small">${i.qty}× ${esc(i.name)}${i.note ? ` <span class="muted">(${esc(i.note)})</span>` : ''}</div>`).join('')}<div class="small muted" style="margin-top:4px">${money(q.total)}</div></div>`).join('')}
  ${declined.map(q => `<div class="card"><div class="row" style="justify-content:space-between"><b>${L('Not taken', 'Ha ea amoheloa')}</b><span class="st declined">${ST().declined}</span></div>
    <div class="small">${q.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ')}</div>${q.reason ? `<div class="small bad" style="margin-top:4px">${esc(q.reason)}</div>` : ''}</div>`).join('')}
  <div class="card"><h2>${L('Your bill', 'Bili ea hau')} · ${L('Table', 'Tafole')} ${esc(S.me.table.name)}</h2>
  ${o && o.lines.length ? `${o.lines.map(l => `<div class="line"><span class="q">${+l.qty}×</span><div class="n">${esc(l.name)}${l.note ? `<div class="small muted">${esc(l.note)}</div>` : ''}<div><span class="st ${l.status === 'ready' ? 'ready' : l.status === 'being prepared' ? 'preparing' : ''}">${esc(statusName(l.status))}</span></div></div><span class="a">${money(l.line_total)}</span></div>`).join('')}
    <div class="tot muted"><span>${L('VAT included', 'VAT e kenyelelitsoe')}</span><span>${money(o.tax_total)}</span></div>
    <div class="tot big"><span>${L('To pay', 'Ho lefuoa')}</span><span>${money(o.total)}</span></div>`
    : `<p class="muted">${L('Nothing on your bill yet. Choose from the menu and send your order.', 'Ha ho letho bilini. Khetha lijong ’me u romele odara.')}</p>`}
  </div>
  ${o && o.total > 0 ? `<div class="card">${S.me.pay.mywallet ? `<button class="btn" id="pay">📲 ${L('Pay now from your phone', 'Lefa joale ka fono')} · ${money(o.total)}</button><div class="gap"></div>` : ''}
    <button class="btn ghost" id="askbill">🧾 ${L('Pay the waiter (cash / card)', 'Lefa mosebeletsi (chelete / karete)')}</button></div>` : ''}
  ${wifiCard()}`;
  const p = $('#pay'); if (p) p.onclick = paySheet;
  const ab = $('#askbill'); if (ab) ab.onclick = async () => { try { const r = await api('POST', '/call', { kind: 'bill' }); toast(r.again ? L('The waiter already knows', 'Mosebeletsi o se a tseba') : L('The waiter is bringing your bill', 'Mosebeletsi o tlisa bili')); } catch (e) { toast(e.message, true); } };
}
function statusName(s) {
  const m = { 'with the waiter': L('with the waiter', 'ho mosebeletsi'), ordered: L('ordered', 'e odaretsoe'), 'being prepared': L('being prepared', 'ea lokisoa'), ready: L('ready', 'e loketse'), served: L('served', 'e fanoe'), 'on the bill': L('on the bill', 'bilini') };
  return m[s] || s;
}

// ------------------------------------------------------------------ paying from the phone
function paySheet() {
  const o = S.me.order, pay = S.me.pay;
  sheet(`<h2>${L('Pay your bill', 'Lefa bili')} · ${money(o.total)}</h2>
    <div class="seg"><button data-ch="wallet" class="on">My Wallet</button><button data-ch="switch">${L('Other wallet', 'Wallet e ’ngoe')}</button></div>
    <div id="chw"><label>${L('My Wallet number', 'Nomoro ea My Wallet')}</label><input id="pc" type="tel" inputmode="numeric" value="${esc(S.me.guest.cell)}">
      <p class="muted small">${L('You get a request in the My Wallet app – approve it there.', 'U tla fumana kopo ho app ea My Wallet – e amohele moo.')}</p></div>
    <div id="chs" hidden><label>${L('Your wallet', 'Wallet ea hau')}</label><select id="pm">${pay.members.map(m => `<option value="${esc(m.code)}">${esc(m.name)}</option>`).join('')}</select>
      <p class="muted small">${L('You get a code to send the money with from your wallet.', 'U tla fumana khoutu ea ho romela chelete.')}</p></div>
    <div class="gap"></div><button class="btn" id="pgo">${L('Pay', 'Lefa')} ${money(o.total)}</button><div class="gap"></div><button class="btn ghost" id="px">${L('Cancel', 'Hlakola')}</button><div id="pmsg"></div>`, c => {
    let ch = 'wallet';
    c.querySelectorAll('[data-ch]').forEach(b => b.onclick = () => { ch = b.dataset.ch; c.querySelectorAll('[data-ch]').forEach(x => x.classList.toggle('on', x === b)); c.querySelector('#chw').hidden = ch !== 'wallet'; c.querySelector('#chs').hidden = ch !== 'switch'; });
    c.querySelector('#px').onclick = closeSheet;
    c.querySelector('#pgo').onclick = async () => {
      const b = c.querySelector('#pgo'); b.disabled = true;
      try { const r = await api('POST', '/pay', { channel: ch, cell: c.querySelector('#pc').value, member: c.querySelector('#pm') ? c.querySelector('#pm').value : undefined }); payWaiting(r); }
      catch (e) { errBox(c.querySelector('#pmsg'), e); b.disabled = false; }
    };
  });
}

function payWaiting(p) {
  S.pay = { id: p.id, timer: null };
  const draw = x => {
    const c = $('#sheetCard'); if (!c || !S.pay) return;
    if (x.paid) {
      c.innerHTML = `<div class="center"><div style="font-size:52px">✅</div><h2 class="ok">${L('Paid – thank you!', 'E lefiloe – re a leboha!')}</h2><p class="muted">${esc(x.number || '')} · ${money(x.amount)}</p>
        ${x.receipt_url ? `<a class="btn" href="${esc(x.receipt_url)}">${L('See your receipt', 'Bona rasiti')}</a><div class="gap"></div>` : ''}<button class="btn ghost" id="pd">${L('Done', 'Ho lokile')}</button></div>`;
      if (x.receipt_url) store.set('serp_guest_last', JSON.stringify({ number: x.number, total: x.amount, receipt_url: x.receipt_url }));
      c.querySelector('#pd').onclick = () => { closeSheet(); refresh(); };
      return true;
    }
    if (x.status === 'new') { c.innerHTML = `<div class="center"><h2>${L('Payment received', 'Tefo e amohetsoe')}</h2><p class="muted">${L('The waiter will finish your bill at the till in a moment.', 'Mosebeletsi o tla qeta bili ea hau hang-hang.')}</p><button class="btn" id="pd">OK</button></div>`; c.querySelector('#pd').onclick = () => { closeSheet(); refresh(); }; return true; }
    if (['declined', 'done'].includes(x.status)) { c.innerHTML = `<div class="center"><h2 class="bad">${L('Not paid', 'Ha ea lefuoa')}</h2><p class="muted">${esc(x.reason || '')}</p><button class="btn" id="pd">OK</button></div>`; c.querySelector('#pd').onclick = () => { closeSheet(); refresh(); }; return true; }
    c.innerHTML = `<h2>${L('Approve the payment', 'Amohela tefo')} · ${money(x.amount)}</h2>
      ${x.channel === 'wallet' ? `<p>${L('Open the My Wallet app on your phone and approve the request. Or pay with this code:', 'Bula app ea My Wallet ’me u amohele kopo. Kapa lefa ka khoutu ena:')}</p>` : `<p>${esc(x.instructions || '')}</p>`}
      ${x.code ? `<div class="code">${esc(x.code)}</div>` : ''}
      ${x.qr_svg ? `<details><summary class="small muted">${L('Show the QR code (to scan from another phone)', 'Bontša QR khoutu')}</summary><div class="qrbox">${x.qr_svg}</div></details>` : ''}
      <p class="center muted"><span class="spin"></span> ${L('Waiting for approval…', 'Re emetse tumello…')}</p>
      ${x.demo ? `<div class="row"><button class="btn sm" id="sa">${L('Demo: approve', 'Demo: amohela')}</button><button class="btn sm ghost" id="sd">${L('Demo: decline', 'Demo: hana')}</button></div><div class="gap"></div>` : ''}
      <button class="btn ghost" id="pc2">${L('Cancel payment', 'Hlakola tefo')}</button>`;
    c.querySelector('#pc2').onclick = async () => { try { draw(await api('POST', `/pay/${x.id}/cancel`)); } catch (e) { toast(e.message, true); } };
    const sa = c.querySelector('#sa'); if (sa) sa.onclick = async () => { try { draw(await api('POST', `/pay/${x.id}/simulate`, { outcome: 'approve' })); } catch (e) { toast(e.message, true); } };
    const sd = c.querySelector('#sd'); if (sd) sd.onclick = async () => { try { draw(await api('POST', `/pay/${x.id}/simulate`, { outcome: 'decline' })); } catch (e) { toast(e.message, true); } };
    return false;
  };
  const tick = async () => {
    if (!S.pay) return;
    try { const x = await api('GET', `/pay/${S.pay.id}`); if (draw(x)) { if (S.pay) S.pay.done = true; return; } } catch (_) { /* try again */ }
    if (S.pay && !S.pay.done) S.pay.timer = setTimeout(tick, 3000);
  };
  if (!draw(p)) S.pay.timer = setTimeout(tick, 3000);
}

// ------------------------------------------------------------------ Wi-Fi
function wifiCard() {
  const w = S.wifi;
  if (!w || w.mode !== 'show' || !w.ssid) return '';
  return `<div class="card"><div class="wifi">${w.qr_svg ? `<div class="qr">${w.qr_svg}</div>` : ''}<div><h2>📶 Wi-Fi</h2><div class="small muted">${L('Network', 'Marang-rang')}</div><b>${esc(w.ssid)}</b>
    ${w.password ? `<div class="small muted" style="margin-top:6px">${L('Password', 'Phasewete')}</div><b style="font-family:ui-monospace,monospace">${esc(w.password)}</b>` : ''}</div></div>
    <p class="small muted" style="margin:10px 0 0">${L('Friends at your table can scan the QR with their camera to join.', 'Metsoalle ea hau e ka scan QR ho kena.')}</p></div>`;
}
function wifiScreen() { $('#cartbar').hidden = true; $('#app').innerHTML = wifiCard() || `<div class="card muted">${L('You are on the Wi-Fi.', 'U Wi-Fi.')}</div>`; }

document.addEventListener('visibilitychange', () => { if (!document.hidden && S.token && S.me) refresh(true).catch(() => {}); });
boot();

// ------------------------------------------------------------------ hotel / lodge: my room
function placePrompt(kind) {
  sheet(`<h2>${kind === 'room' ? '🛏️ ' + L('Link my room', 'Hokahanya kamore') : '🍽️ ' + L('Which table are you at?', 'U tafoleng efe?')}</h2>
    <input id="pp" style="font-size:24px;text-align:center" placeholder="${kind === 'room' ? L('Room number', 'Nomoro ea kamore') : 'T5'}" maxlength="20">
    <div class="gap"></div><button class="btn" id="pgo2">${L('Continue', 'Tsoela pele')}</button><div class="gap"></div><button class="btn ghost" id="px2">${L('Cancel', 'Hlakola')}</button><div id="pm2"></div>`, c => {
    c.querySelector('#px2').onclick = closeSheet;
    c.querySelector('#pgo2').onclick = async () => {
      try {
        const r = await api('POST', kind === 'room' ? '/room' : '/table', kind === 'room' ? { room: c.querySelector('#pp').value } : { table: c.querySelector('#pp').value });
        if (r.choose) throw new Error(L('More than one table has that name – type it as on the card (e.g. P1)', 'Ngola joalo ka kareteng'));
        closeSheet(); S.tab = kind === 'room' ? 'room' : 'menu'; await refresh();
      } catch (e) { errBox(c.querySelector('#pm2'), e); }
    };
  });
}

const TOPIC_ICO = { clean: '🧹', towels: '🛁', maintenance: '🔧', laundry: '👕', late_checkout: '🕐', wakeup: '⏰', checkout_bill: '🧾', other: '💬' };
const TOPIC_ST = { clean: 'Hloekisa kamore', towels: 'Lithaole tse ncha', maintenance: 'Ho hong ho senyehile', laundry: 'Ho hlatsoa liaparo', late_checkout: 'Ho tsamaea ka morao', wakeup: 'Ntsose', checkout_bill: 'Lokisa bili ea ka', other: 'Ho hong' };
function roomScreen() {
  $('#cartbar').hidden = true;
  const st = S.me.stay, topics = S.me.topics || {};
  const reqs = S.me.requests.filter(q => q.to === 'room').slice(0, 8);
  $('#app').innerHTML = `<div class="hero"><h1>🛏️ ${esc(st.room)}</h1><p>${esc(st.check_in)} → ${esc(st.check_out)} · ${esc(st.booking)}</p></div>
  <div class="card"><h2>${L('How can we help?', 'Re ka u thusa joang?')}</h2>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">${Object.entries(topics).map(([k, v]) => `<button class="btn ghost" style="flex-direction:column;gap:2px;padding:12px 6px;font-size:14px" data-topic="${k}"><span style="font-size:22px">${TOPIC_ICO[k] || '🛎️'}</span>${esc(L(v, TOPIC_ST[k]))}</button>`).join('')}</div>
    <div class="gap"></div><button class="btn" id="rsv">🍽️ ${L('Order room service', 'Odara lijo kamoreng')}</button></div>
  ${reqs.length ? `<div class="card"><h2>${L('Your requests', 'Likopo tsa hau')}</h2>${reqs.map(q => `<div class="line"><div class="n">${q.kind === 'order' ? '🍽️ ' + q.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ') : `${TOPIC_ICO[q.topic] || '🛎️'} ${esc(L(q.topic_name || '', TOPIC_ST[q.topic]))}`}${q.note ? `<div class="small muted">${esc(q.note)}</div>` : ''}${q.reason ? `<div class="small bad">${esc(q.reason)}</div>` : ''}</div>
    <span class="st ${q.status === 'declined' ? 'declined' : q.status === 'new' ? 'new' : 'ready'}">${esc(q.status === 'new' ? L('sent', 'e rometsoe') : q.status === 'declined' ? L('not possible', 'ha ho khonehe') : q.status === 'done' ? L('done', 'e phethiloe') : L('confirmed', 'e amohetsoe'))}</span></div>`).join('')}</div>` : ''}
  <div class="card"><h2>${L('Your room bill so far', 'Bili ea kamore ho fihlela joale')}</h2>
    <div class="line"><div class="n">${L('Room', 'Kamore')} – ${st.nights} ${st.nights === 1 ? L('night', 'bosiu') : L('nights', 'masiu')} × ${money(st.rate)}</div><span class="a">${money(st.room_total)}</span></div>
    ${st.extras.map(x => `<div class="line"><div class="n">${esc(x.description)} <span class="small muted">${esc(x.date)}</span></div><span class="a">${money(x.amount)}</span></div>`).join('')}
    ${st.restaurant.map(x => `<div class="line"><div class="n">${esc(x.label || L('Restaurant / bar', 'Reschorente / bar'))} <span class="small muted">${esc(x.number)}</span></div><span class="a">${money(x.total)}</span></div>`).join('')}
    ${st.paid ? `<div class="tot muted"><span>${L('Paid in advance', 'E lefiloe pele')}</span><span>− ${money(st.paid)}</span></div>` : ''}
    <div class="tot big"><span>${L('So far', 'Ho fihlela joale')}</span><span>${money(st.balance)}</span></div>
    <p class="small muted">${st.company ? L('Your company is billed for this stay.', 'K’hamphani ea hau e tla lefa.') : L('You pay at reception when you check out.', 'U lefa reception ha u tsamaea.')}</p></div>
  ${wifiCard()}`;
  document.querySelectorAll('[data-topic]').forEach(b => b.onclick = () => serviceSheet(b.dataset.topic));
  $('#rsv').onclick = () => { S.tab = 'menu'; render(); window.scrollTo(0, 0); };
}

function serviceSheet(topic) {
  const name = (S.me.topics || {})[topic] || topic;
  const ph = { wakeup: L('What time? e.g. 06:30', 'Nako? mohl. 06:30'), late_checkout: L('Until what time? e.g. 14:00', 'Ho fihlela neng? mohl. 14:00'), maintenance: L('What is not working?', 'Ke eng e sa sebetseng?'), other: L('What do you need?', 'U hloka eng?') }[topic] || L('Anything we should know (optional)', 'Ho hong hape (ha ho hlokahale)');
  sheet(`<h2>${TOPIC_ICO[topic] || '🛎️'} ${esc(L(name, TOPIC_ST[topic]))}</h2><label>${L('Message', 'Molaetsa')}</label><input id="sn" maxlength="200" placeholder="${esc(ph)}">
    <div class="gap"></div><button class="btn" id="ss">${L('Send to reception', 'Romela ho reception')}</button><div class="gap"></div><button class="btn ghost" id="sx">${L('Cancel', 'Hlakola')}</button><div id="sm"></div>`, c => {
    c.querySelector('#sx').onclick = closeSheet;
    c.querySelector('#ss').onclick = async () => {
      try { const r = await api('POST', '/service', { topic, note: c.querySelector('#sn').value }); closeSheet(); toast(r.again ? L('Reception already has this – coming soon', 'Reception e se e tseba') : L('Sent – reception has your request', 'E rometsoe ho reception')); await refresh(); }
      catch (e) { errBox(c.querySelector('#sm'), e); }
    };
  });
}
