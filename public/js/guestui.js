// Settings → Guest Wi-Fi & table ordering (1.29.1): switch it on, the Wi-Fi (show the password, or MikroTik captive portal),
// QR cards for the tables, and the guests who signed up.
import { state, GET, POST, PUT, esc, $, toast, err, modal, formHtml, readForm, tableHtml, dt, confirmBox, printHtml } from './core.js';
import { L } from './i18n.js';

export async function guestSettingsTab(sb) {
  const [s, terms] = await Promise.all([GET('/guest-admin/settings'), GET('/terminals').catch(() => [])]);
  const rest = terms.filter(t => t.mode === 'restaurant' && t.active !== 0);
  const f1 = [
    { key: 'enabled', label: L('Guests may sign in and order from their table', 'Baeti ba ka kena ’me ba odara ba le tafoleng'), type: 'checkbox' },
    { key: 'auto_accept', label: L('Orders from guests who scanned the table’s QR go straight to the kitchen (the waiter only gets a notice)', 'Liodara tsa ba scan-ileng QR li ea kichineng hang-hang'), type: 'checkbox' },
    { key: 'require_qr', label: L('Guests must scan the QR on the table (typing a table number is not enough)', 'Baeti ba tlameha ho scan QR e tafoleng'), type: 'checkbox' },
    { key: 'pay_mywallet', label: L('Guests may pay their bill from their phone with My Wallet / other wallets', 'Baeti ba ka lefa ka fono ka My Wallet'), type: 'checkbox' },
    { key: 'rooms', label: L('Hotel / lodge guests may link their room (QR in the room): room service, housekeeping and other requests, their room bill', 'Baeti ba kamore ba ka hokahanya kamore'), type: 'checkbox' },
    { key: 'room_charge', label: L('Room service is charged to the room automatically (paid at check-out)', 'Lijo tsa kamore li kenngoa bili ea kamore'), type: 'checkbox' },
    { key: 'add_to_contacts', label: L('Add guests who sign up to Contacts (tag "guest-wifi")', 'Kenya baeti ho Contacts'), type: 'checkbox' },
    { key: 'terminal_id', label: L('Till that takes guest orders when no waiter is involved (auto-accept, phone payments)', 'Till e amohelang liodara tsa baeti'), type: 'select', numeric: true,
      options: [{ value: '', label: L('— any open restaurant till —', '— till efe kapa efe e butsoeng —') }, ...rest.map(t => ({ value: t.id, label: t.name }))] },
    { key: 'session_hours', label: L('Guests stay signed in for (hours – hotel guests: use 72)', 'Nako ea ho lula a kene (lihora)'), type: 'number' },
    { key: 'welcome', label: L('Welcome text on the guest page', 'Mantsoe a kamohelo'), type: 'textarea', rows: 2, span: 2 }
  ];
  const w = s.wifi || {};
  const f2 = [
    { key: 'mode', label: L('Wi-Fi for guests', 'Wi-Fi ea baeti'), type: 'select', options: [
      { value: 'off', label: L('Not through S-ERP', 'Ha e fete ho S-ERP') },
      { value: 'show', label: L('Show the network name and password after signing in (and on the table cards)', 'Bontša lebitso le phasewete') },
      { value: 'mikrotik', label: L('MikroTik hotspot: S-ERP is the sign-in page of the guest Wi-Fi', 'MikroTik hotspot: S-ERP ke leqephe la ho kena') }] },
    { key: 'ssid', label: L('Network name (SSID)', 'Lebitso la marang-rang') },
    { key: 'password', label: L('Wi-Fi password', 'Phasewete ea Wi-Fi') },
    { key: 'security', label: L('Security', 'Tšireletso'), type: 'select', options: [{ value: 'WPA', label: 'WPA / WPA2 / WPA3' }, { value: 'WEP', label: 'WEP' }, { value: 'nopass', label: L('Open (no password)', 'E bulehile') }] },
    { key: 'login_by', label: L('MikroTik: how phones are logged in', 'MikroTik: mokhoa oa ho kena'), type: 'select', options: [
      { value: 'trial', label: L('Trial login (no password; the time limit is set on the router)', 'Trial login') },
      { value: 'user', label: L('One shared hotspot user', 'Mosebelisi a le mong oa hotspot') }] },
    { key: 'hotspot_user', label: L('Hotspot user name', 'Lebitso la mosebelisi') },
    { key: 'hotspot_password', label: L('Hotspot user password', 'Phasewete ea mosebelisi'), type: 'password' },
    { key: 'router_host', label: L('Router address guests are sent back to (e.g. 10.5.50.1 or wifi.mycafe.co.ls) – empty: any address on the local network', 'Aterese ea router') }
  ];
  sb.innerHTML = `<div class="cols cols-2">
    <div class="card"><h3 style="margin-top:0">🍽️ ${L('Ordering from the table', 'Ho odara u le tafoleng')}</h3><div id="g1">${formHtml(f1, { ...s, terminal_id: s.terminal_id || '' }, { ctx: 'guest' })}</div>
      <p class="muted small">${L('Guests sign up once with their name, cell number and a password, say their table (number or QR), order from the menu and follow their bill. Each order alerts the waiters (🔔 on the till and on the table) to accept or decline it. Hide categories from the guests’ menu under Products → Categories.', 'Baeti ba ingolisa hang, ba bolela tafole, ba odara ’me ba latela bili.')}</p></div>
    <div class="card"><h3 style="margin-top:0">📶 Wi-Fi</h3><div id="g2">${formHtml(f2, w, { ctx: 'guestwifi' })}</div>
      <div class="row wrap" style="gap:6px"><button class="btn" id="rtr">🛜 ${L('MikroTik set-up (login page and commands)', 'Ho hlophisa MikroTik')}</button></div></div>
  </div>
  <div style="margin:10px 0 16px"><button class="btn btn-primary" id="gsave">${L('Save', 'Boloka')}</button></div>
  <div class="card"><div class="row"><h3 style="margin:0;flex:1">🔳 ${L('Table and room cards', 'Likarete tsa litafole le likamore')}</h3><button class="btn" id="gprint">🖨️ ${L('Print the cards', 'Hatisa likarete')}</button></div><div id="gtab" style="margin-top:10px"></div></div>
  <div class="card"><h3 style="margin-top:0">👥 ${L('Guests who signed up', 'Baeti ba ngolisitsoeng')}</h3><div id="glist"></div></div>`;

  const showWifi = () => {
    const m = $('#g2 [name=mode]').value, lb = $('#g2 [name=login_by]').value;
    const vis = { ssid: m !== 'off', password: m !== 'off', security: m !== 'off', login_by: m === 'mikrotik', hotspot_user: m === 'mikrotik' && lb === 'user', hotspot_password: m === 'mikrotik' && lb === 'user', router_host: m === 'mikrotik' };
    for (const [k, v] of Object.entries(vis)) { const el = $(`#g2 [name=${k}]`); if (el) el.closest('.field').style.display = v ? '' : 'none'; }
    $('#rtr').style.display = m === 'mikrotik' ? '' : 'none';
  };
  $('#g2 [name=mode]').onchange = showWifi; $('#g2 [name=login_by]').onchange = showWifi; showWifi();

  $('#gsave').onclick = async () => {
    try {
      const a = readForm($('#g1'), f1), b = readForm($('#g2'), f2);
      await PUT('/guest-admin/settings', { ...a, wifi: b });
      toast(L('Saved', 'E bolokiloe')); loadTables();
    } catch (e) { err(e); }
  };
  $('#rtr').onclick = routerDialog;
  $('#gprint').onclick = printCards;
  loadTables(); loadGuests();
}

let cards = null;
async function loadTables() {
  const box = $('#gtab'); if (!box) return;
  try { cards = await GET('/guest-admin/tables'); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  box.innerHTML = `<p class="muted">${L('Guest page', 'Leqephe la baeti')}: <a href="${esc(cards.guest_url)}" target="_blank" rel="noopener">${esc(cards.guest_url)}</a> · ${L('Each table has its own QR: scanning it opens the menu for that table. Guests can also type the table number.', 'Tafole e ’ngoe le e ’ngoe e na le QR ea eona.')}
    ${/localhost|127\.0\.0\.1/.test(cards.base_url) ? `<br><b style="color:var(--bad)">${L('Set the address phones use to reach S-ERP under Settings → Company → receipt QR (public address), or the QR codes will not work on phones.', 'Beha aterese ea S-ERP')}</b>` : ''}</p>
    ${cards.tables.length ? `<div class="tiles" style="grid-template-columns:repeat(auto-fill,minmax(150px,1fr))">${cards.tables.map(t => `<div class="card" style="text-align:center;padding:10px">
      <div style="width:110px;margin:0 auto">${t.qr_svg}</div><b>${esc(t.name)}</b> <small class="muted">${esc(t.floor)}</small><br>
      <button class="btn btn-sm" data-nc="${t.id}" title="${L('Makes a new QR for this table – the old card stops working', 'QR e ncha')}">${L('New code', 'Khoutu e ncha')}</button></div>`).join('')}</div>`
      : `<div class="empty">${L('No tables yet – add them under Restaurant floors.', 'Ha ho litafole – li kenye ho Restaurant floors.')}</div>`}
    ${cards.rooms && cards.rooms.length ? `<h4 style="margin:16px 0 8px">🛏️ ${L('Rooms – put this QR in each room', 'Likamore – beha QR ena kamoreng')}</h4><div class="tiles" style="grid-template-columns:repeat(auto-fill,minmax(150px,1fr))">${cards.rooms.map(t => `<div class="card" style="text-align:center;padding:10px">
      <div style="width:110px;margin:0 auto">${t.qr_svg}</div><b>${esc(t.name)}</b> <small class="muted">${esc(t.floor || '')}</small><br>
      <button class="btn btn-sm" data-ncr="${t.id}">${L('New code', 'Khoutu e ncha')}</button></div>`).join('')}</div>` : ''}`;
  box.querySelectorAll('[data-ncr]').forEach(b => b.onclick = async () => {
    if (!await confirmBox(L('Make a new QR code for this room? The old card stops working and the phones linked to the room are let go.', 'Etsa QR e ncha bakeng sa kamore ena?'))) return;
    try { await POST(`/guest-admin/rooms/${b.dataset.ncr}/new-code`); toast(L('New code made – print the card again', 'Khoutu e ncha e entsoe')); loadTables(); } catch (e) { err(e); }
  });
  box.querySelectorAll('[data-nc]').forEach(b => b.onclick = async () => {
    if (!await confirmBox(L('Make a new QR code for this table? The printed card on the table stops working – print a new one.', 'Etsa QR e ncha? Karete ea khale e tla emisa.'))) return;
    try { await POST(`/guest-admin/tables/${b.dataset.nc}/new-code`); toast(L('New code made – print the card again', 'Khoutu e ncha e entsoe')); loadTables(); } catch (e) { err(e); }
  });
}

function printCards() {
  if (!cards || !(cards.tables.length + (cards.rooms || []).length)) return toast(L('No tables to print', 'Ha ho litafole'), 'err');
  const w = cards.wifi || {};
  const comp = (state.company && state.company.name) || '';
  printHtml(`<html><head><style>
    @page { size: A4; margin: 10mm } body { font-family: Arial, sans-serif; margin: 0 }
    .g { display: grid; grid-template-columns: 1fr 1fr; gap: 8mm } .c { border: 1.5px dashed #999; border-radius: 6mm; padding: 6mm; text-align: center; page-break-inside: avoid; height: 125mm; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between }
    .t { font-size: 34pt; font-weight: 800; margin: 0 } .q { width: 52mm; margin: 0 auto } .q svg { width: 100%; height: auto } .s { font-size: 12pt; margin: 2mm 0 } .m { font-size: 9.5pt; color: #444 }
    .w { display: flex; gap: 4mm; align-items: center; justify-content: center; font-size: 9.5pt; text-align: left } .w .q { width: 20mm; margin: 0 }
  </style></head><body><div class="g">${cards.tables.map(t => `<div class="c">
    <div><div class="m">${esc(comp)}</div><p class="t">${esc(t.name)}</p><div class="m">${esc(t.floor)}</div></div>
    <div><div class="q">${t.qr_svg}</div><div class="s"><b>Scan to see the menu, order and pay</b><br>Scan ho bona lijo, ho odara le ho lefa</div></div>
    ${w.mode !== 'off' && w.ssid ? `<div class="w">${w.mode === 'show' && w.qr_svg ? `<div class="q">${w.qr_svg}</div>` : ''}<div>📶 Wi-Fi: <b>${esc(w.ssid)}</b>${w.mode === 'show' && w.password ? `<br>Password: <b>${esc(w.password)}</b>` : `<br>Connect, then sign in on the page that opens`}</div></div>` : `<div class="m">Or open ${esc(cards.guest_url)} and enter table <b>${esc(t.name)}</b></div>`}
  </div>`).join('')}${(cards.rooms || []).map(t => `<div class="c">
    <div><div class="m">${esc(comp)}</div><p class="t">${esc(t.name)}</p><div class="m">${esc(t.floor || '')}</div></div>
    <div><div class="q">${t.qr_svg}</div><div class="s"><b>Room service, housekeeping & your bill – scan with your phone</b><br>Lijo kamoreng, ho hloekisa le bili – scan ka fono</div></div>
    ${w.mode !== 'off' && w.ssid ? `<div class="w">${w.mode === 'show' && w.qr_svg ? `<div class="q">${w.qr_svg}</div>` : ''}<div>📶 Wi-Fi: <b>${esc(w.ssid)}</b>${w.mode === 'show' && w.password ? `<br>Password: <b>${esc(w.password)}</b>` : ''}</div></div>` : '<div></div>'}
  </div>`).join('')}</div></body></html>`);
}

async function routerDialog() {
  let r; try { r = await GET('/guest-admin/router'); } catch (e) { return err(e); }
  modal({ title: '🛜 MikroTik hotspot', size: 'lg', body: `<ol style="padding-left:18px;line-height:1.6">
      <li>${L('Set up the hotspot on the guest network (IP → Hotspot → Hotspot Setup) as usual, with an open or WPA guest SSID.', 'Hlophisa hotspot.')}</li>
      <li>${L('Run these commands in the router terminal (Winbox → New Terminal):', 'Kenya litaelo tsena ho terminal:')}<textarea readonly rows="7" style="width:100%;font-family:monospace;font-size:12px;margin-top:6px">${esc(r.commands)}</textarea></li>
      <li>${L('Download login.html and upload it to the router (Files → hotspot folder), replacing the old login.html.', 'Jarolla login.html ’me u e kenye ho router.')}</li>
      <li>${L('Join the guest Wi-Fi with a phone: the S-ERP guest page opens; after signing up the phone is online.', 'Leka ka fono.')}</li></ol>
      <p class="muted small">${L('S-ERP must be reachable from the guest network at', 'S-ERP e tlameha ho fihlelleha ho')} <b>${esc(r.guest_url)}</b>. ${L('If S-ERP is on the internet (web version), add its address to the walled garden instead of the LAN address.', '')}</p>`,
    actions: [{ label: L('Download login.html', 'Jarolla login.html'), onClick: () => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.login_html], { type: 'text/html' })); a.download = 'login.html'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } }, { label: L('Close', 'Koala'), cls: 'btn-primary' }] });
}

async function loadGuests() {
  const box = $('#glist'); if (!box) return;
  let rows; try { rows = await GET('/guest-admin/guests'); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  box.innerHTML = tableHtml([
    { key: 'name', label: L('Name', 'Lebitso') }, { key: 'cell', label: L('Cell', 'Sele') },
    { key: 'visits', label: L('Visits', 'Ho etela'), right: 1 }, { key: 'orders', label: L('Orders', 'Liodara'), right: 1 },
    { key: 'marketing_ok', label: L('Offers by SMS', 'Litheko ka SMS'), fmt: v => v ? '✓' : '' },
    { key: 'last_seen', label: L('Last seen', 'Ho qetela'), fmt: v => v ? dt(v) : '' }, { key: 'wifi_at', label: 'Wi-Fi', fmt: v => v ? dt(v) : '' },
    { key: 'id', label: '', html: 1, fmt: (v, r) => `<button class="btn btn-sm" data-rp="${v}">${L('Reset password', 'Fetola phasewete')}</button> <button class="btn btn-sm" data-ac="${v}" data-on="${r.active ? 0 : 1}">${r.active ? L('Block', 'Thibela') : L('Unblock', 'Lokolla')}</button>` }
  ], rows, { empty: L('Nobody has signed up yet.', 'Ha ho motho ea ngolisitseng.') });
  box.querySelectorAll('[data-rp]').forEach(b => b.onclick = async () => {
    try { const x = await POST(`/guest-admin/guests/${b.dataset.rp}/reset-password`); modal({ title: L('New password', 'Phasewete e ncha'), body: `<p>${L('Give the guest this password – they can sign in with it now:', 'Fa moeti phasewete ena:')}</p><div style="font-size:34px;font-weight:800;text-align:center;letter-spacing:.1em">${esc(x.password)}</div>`, actions: [{ label: 'OK', cls: 'btn-primary' }] }); } catch (e) { err(e); }
  });
  box.querySelectorAll('[data-ac]').forEach(b => b.onclick = async () => { try { await PUT(`/guest-admin/guests/${b.dataset.ac}`, { active: b.dataset.on === '1' }); loadGuests(); } catch (e) { err(e); } });
}
