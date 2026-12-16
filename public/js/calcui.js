// Materials calculator (1.30): the customer's requirement → materials, labour and extras → a quotation in Sales.
//   #/calculator            pick a calculator, fill in the requirement, adjust, make the quotation
//   #/calculator?id=5       open calculator 5;  &from=<quotation id> loads what that quotation was calculated with
//   #/calculator/edit/5     change a calculator (requirements, lines, formulas, products, prices)   …/edit/new
//   #/calculator/install    ready-made calculators per industry
//   #/calculator/job        a job: several calculations (wall + plaster + paint) and items from the product menu → one quotation
import { state, GET, POST, PUT, DEL, esc, $, $$, toast, err, can, money, qty as fq, page, query, debounce, confirmBox, modal, hasMod } from './core.js';

const IND = { building: '🧱 Building & hardware', workshop: '🛠️ Workshops & manufacturing', catering: '🍲 Catering & events', printing: '🖨️ Printing, signage & tailoring', other: '📐 Other' };
const KIND = { material: 'Material', labour: 'Labour', other: 'Hire / fee' };
const manage = () => can('catalog') || can('settings');
const n = v => (v === null || v === undefined || v === '' ? '' : String(+Number(v).toFixed(4)));

export async function calculator(view, args = []) {
  if (args[0] === 'edit') return editor(view, args[1]);
  if (args[0] === 'install') return installPage(view);
  if (args[0] === 'job') return jobPage(view);
  const list = await GET('/calc/templates');
  if (!list.length) return installPage(view, true);
  const q = query();
  let from = null;
  if (q.from) from = await GET('/sales/' + q.from).catch(() => null);
  // a quotation made from a whole job: put the job back in the basket and open it
  const fromSaved = from && from.calc_inputs ? (typeof from.calc_inputs === 'string' ? JSON.parse(from.calc_inputs) : from.calc_inputs) : null;
  if (fromSaved && fromSaved.job) {
    setJob({ ...fromSaved.job, customer: { partner_id: from.partner_id, name: from.partner_name } });
    toast('The job from this quotation is open – change it and make a new quotation'); location.hash = '#/calculator/job'; return;
  }
  const part = q.part !== undefined ? Number(q.part) : null;
  const jobNow = getJob();
  const editingPart = part !== null && jobNow.parts[part] ? jobNow.parts[part] : null;
  const id = Number(q.id || (from && from.calc_template_id) || (editingPart && editingPart.template_id) || 0) || null;
  const acts = [];
  acts.push('<button class="btn" id="menuBtn" title="Add any product to the job from a menu built from your product list">🛒 Product menu</button>');
  if (manage()) acts.push('<a class="btn" href="#/calculator/install">＋ Ready-made</a>', ...(hasMod('manufacturing') ? ['<button class="btn" id="fromBom">🏭 From a bill of materials</button>'] : []), '<a class="btn" href="#/calculator/edit/new">＋ New calculator</a>');
  view.innerHTML = page('Materials calculator', acts.join(''), `<div class="calc-wrap">
    <div><div id="jobBar"></div><div class="card calc-list"><input id="cs" placeholder="Search calculators…" style="width:100%;margin-bottom:8px"><div id="cl"></div></div></div>
    <div id="cw" class="calc-work">${id ? '<div class="muted">Loading…</div>' : `<div class="card empty" style="padding:40px">👈 Choose what the customer wants on the left.<br><small class="muted">The calculator works out the materials, labour and extras, then makes the quotation.</small></div>`}</div></div>`, { back: '#/quotes' });
  const drawList = () => {
    const s = $('#cs').value.toLowerCase();
    const rows = list.filter(t => !s || (t.name + ' ' + (t.description || '')).toLowerCase().includes(s));
    let html = '', last = null;
    for (const t of rows) {
      if (t.industry !== last) { html += `<div class="calc-ind">${IND[t.industry] || t.industry}</div>`; last = t.industry; }
      html += `<a class="calc-item ${t.id === id ? 'on' : ''}" href="#/calculator?id=${t.id}"><b>${esc(t.name)}</b>${t.unpriced ? ` <span class="badge badge-draft" title="Lines without a product or price">${t.unpriced} to price</span>` : ''}<br><small class="muted">${esc(t.description || '')}</small></a>`;
    }
    $('#cl').innerHTML = html || '<div class="muted">Nothing found</div>';
  };
  $('#cs').oninput = drawList; drawList();
  const fb = $('#fromBom'); if (fb) fb.onclick = bomDialog;
  $('#menuBtn').onclick = () => menuDialog(() => drawJobBar());
  drawJobBar();
  if (id) work(id, from, editingPart ? { ...editingPart, index: part } : null);
}

// ------------------------------------------------------------------ the job basket (kept in this browser tab until it is quoted)
const JOB_KEY = 'serp_calc_job';
function getJob() {
  try { const j = JSON.parse(sessionStorage.getItem(JOB_KEY) || 'null'); if (j && Array.isArray(j.parts)) return { extras: [], combine: true, customer: null, ...j }; } catch (_) { /* fresh */ }
  return { parts: [], extras: [], combine: true, customer: null };
}
function setJob(j) { try { sessionStorage.setItem(JOB_KEY, JSON.stringify(j)); } catch (_) { /* private mode */ } }
function drawJobBar() {
  const box = $('#jobBar'); if (!box) return;
  const j = getJob(), n1 = j.parts.length, n2 = j.extras.length;
  box.innerHTML = n1 + n2 ? `<a class="card calc-jobbar" href="#/calculator/job"><b>🧾 Job</b> · ${n1} calculation${n1 === 1 ? '' : 's'}${n2 ? ` · ${n2} item${n2 === 1 ? '' : 's'}` : ''}<br><small>${j.parts.map(p => esc(p.title)).concat(n2 ? ['other items'] : []).join(' + ')}</small><span class="btn btn-sm btn-primary" style="margin-top:6px">Open the job →</span></a>` : '';
}

// ------------------------------------------------------------------ the calculation and the quotation
async function work(id, from, part = null) {
  const box = $('#cw');
  let t;
  try { t = await GET('/calc/templates/' + id); } catch (e) { box.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
  const saved = part || (from && from.calc_inputs ? (typeof from.calc_inputs === 'string' ? JSON.parse(from.calc_inputs) : from.calc_inputs) : null);
  const st = { inputs: { ...((saved && saved.inputs) || {}) }, overrides: { ...((saved && saved.overrides) || {}) }, markup: saved && saved.markup_pct !== null && saved.markup_pct !== undefined ? saved.markup_pct : t.markup_pct, result: null };
  const field = x => {
    const v = st.inputs[x.key] ?? x.default;
    if (x.type === 'select') return `<label class="calc-f"><span>${esc(x.label)}</span><select data-in="${x.key}">${x.options.map(o => `<option value="${o.value}" ${Number(v) === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
    return `<label class="calc-f"><span>${esc(x.label)}</span><span class="calc-num"><input type="number" data-in="${x.key}" value="${esc(n(v))}" ${x.min !== undefined ? `min="${x.min}"` : ''} ${x.max !== undefined ? `max="${x.max}"` : ''} step="${x.step || 'any'}">${x.unit ? `<em>${esc(x.unit)}</em>` : ''}</span></label>`;
  };
  box.innerHTML = `${part ? `<div class="card" style="border-left:4px solid #0d9488;padding:10px 14px">✏️ Changing <b>${esc(part.title)}</b> in the job – press <b>Update in the job</b> when done, or <a href="#/calculator/job">go back to the job</a>.</div>` : ''}
  <div class="card"><div class="row" style="align-items:flex-start"><div style="flex:1"><h3 style="margin:0">${esc(t.name)}</h3><small class="muted">${esc(t.description || '')}</small></div>
      ${manage() ? `<a class="btn btn-sm" href="#/calculator/edit/${t.id}">✏️ Change calculator</a>` : ''}</div>
    <h4 style="margin:14px 0 6px">What the customer wants</h4>
    <div class="calc-form">${t.inputs.filter(x => x.type !== 'calc').map(field).join('')}</div>
    <div id="cWorked" class="muted small" style="margin-top:6px"></div>
    ${t.notes ? `<details style="margin-top:8px"><summary class="muted small">What this calculator assumes</summary><p class="small" style="white-space:pre-wrap">${esc(t.notes)}</p></details>` : ''}</div>
  <div class="card"><div class="row"><h4 style="margin:0;flex:1">Materials, labour and extras</h4>
    <label class="row small" style="gap:6px">Markup on materials <input id="cMk" type="number" step="0.5" value="${esc(n(st.markup))}" style="width:80px"> %</label>
    <button class="btn btn-sm" id="cReset" title="Undo the quantities and prices you typed">↺ Reset changes</button></div>
    <div id="cRes" style="margin-top:8px"><div class="muted">Working it out…</div></div></div>
  <div class="card"><h4 style="margin-top:0">Quotation</h4><div class="calc-form">
    <label class="calc-f" style="grid-column:span 2"><span>Customer</span><input id="cCust" list="cCustL" placeholder="Search a customer, or type a new name" autocomplete="off"><datalist id="cCustL"></datalist></label>
    <label class="calc-f"><span>Phone (new customer)</span><input id="cPh" type="tel"></label>
    <label class="calc-f"><span>Valid for (days)</span><input id="cVd" type="number" value="30" min="1"></label>
    <label class="calc-f" style="grid-column:1/-1"><span>Note on the quotation (optional)</span><input id="cNt" maxlength="200" placeholder="e.g. Delivery to site in Roma included"></label></div>
    <div class="row wrap" style="margin-top:10px;gap:8px"><button class="btn btn-primary" id="cQuote">📝 Make the quotation</button>
      <button class="btn" id="cJob">${part ? '✓ Update in the job' : '＋ Add to a job (several calculations, one quotation)'}</button><button class="btn" id="cPrint">🖨 Materials list</button><span id="cQm" class="muted"></span></div></div>`;

  // customers
  let customers = [];
  const loadCust = debounce(async () => {
    if (!$('#cCust')) return; // left the screen
    const s = $('#cCust').value;
    try { customers = await GET('/partners?is_customer=1&q=' + encodeURIComponent(s)); } catch (_) { customers = []; }
    if (!$('#cCustL')) return;
    $('#cCustL').innerHTML = customers.slice(0, 30).map(p => `<option value="${esc(p.name)}${p.phone ? ' · ' + esc(p.phone) : ''}"></option>`).join('');
  }, 250);
  $('#cCust').oninput = loadCust;
  if (from && from.partner_name) { $('#cCust').value = from.partner_name; customers = [{ id: from.partner_id, name: from.partner_name }]; }
  loadCust();
  const pickCustomer = () => {
    const v = $('#cCust').value.trim(); if (!v) return {};
    const p = customers.find(c => v === c.name || v === `${c.name}${c.phone ? ' · ' + c.phone : ''}`);
    return p ? { partner_id: p.id } : { customer_name: v, customer_phone: $('#cPh').value.trim() || undefined };
  };

  const recalc = async () => {
    const res = $('#cRes'); if (!res) return;
    try { st.result = await POST(`/calc/templates/${t.id}/compute`, { inputs: st.inputs, overrides: st.overrides, markup_pct: st.markup }); }
    catch (e) { if (res.isConnected) res.innerHTML = `<div class="empty" style="color:var(--bad)">${esc(e.message)}</div>`; return; }
    if (!res.isConnected || !$('#cWorked')) return; // left the screen while it was working
    const r = st.result;
    $('#cWorked').innerHTML = r.requirements.filter(x => x.worked).map(x => `${esc(x.label)}: <b>${esc(x.text)}</b>`).join(' · ');
    const rows = r.lines.filter(l => l.raw > 0 || l.changed || st.overrides[l.line_id]);
    res.innerHTML = `<div class="table-wrap"><table class="grid calc-t"><thead><tr><th></th><th>Item</th><th class="r">Needed</th><th class="r">Quantity</th><th class="r">Price (incl. VAT)</th><th class="r">Total</th></tr></thead><tbody>
      ${rows.map(l => `<tr class="${l.off ? 'calc-off' : ''}" data-l="${l.line_id}">
        <td><input type="checkbox" data-on ${l.off ? '' : 'checked'} title="Include on the quotation"></td>
        <td><b>${esc(l.label)}</b> <span class="badge">${KIND[l.kind]}</span>${l.choices && l.choices.length > 1
          ? `<br><select data-prod class="calc-prod" title="Choose from your products">${(l.choices.some(c => c.id === l.product_id) ? [] : l.product_id ? [{ id: l.product_id, name: l.product_name, price: l.unit_price }] : []).concat(l.choices).map(c => `<option value="${c.id}" ${c.id === l.product_id ? 'selected' : ''}>${esc(c.name)} – ${money(c.price)}${c.stock !== null && c.stock !== undefined ? ` (${fq(c.stock)} in stock)` : ''}</option>`).join('')}</select>`
          : l.product_name ? `<br><small class="muted">${esc(l.product_name)}</small>` : l.kind === 'material' ? '<br><small style="color:var(--bad)">no product linked</small>' : ''}
          ${l.short > 0 ? `<br><small style="color:#b45309">⚠ only ${fq(l.stock)} in stock – short ${fq(l.short)}</small>` : ''}</td>
        <td class="r small muted">${fq(l.raw)} ${esc(l.unit || '')}${l.waste_pct ? `<br>+${n(l.waste_pct)}% waste` : ''}${l.pack_size !== 1 ? `<br>÷ ${n(l.pack_size)} per ${esc(l.uom || 'pack')}` : ''}</td>
        <td class="r"><input type="number" data-q value="${esc(n(l.qty))}" step="any" min="0" style="width:90px;text-align:right"> <small class="muted">${esc(l.pack_size !== 1 || l.product_id ? (l.uom || '') : (l.unit || ''))}</small></td>
        <td class="r"><input type="number" data-p value="${l.unit_price === null ? '' : esc(n(l.unit_price))}" step="0.01" min="0" placeholder="set price" style="width:100px;text-align:right;${l.missing_price ? 'border-color:var(--bad)' : ''}"></td>
        <td class="r"><b>${l.unit_price === null ? '—' : money(l.total)}</b></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Nothing needed for these figures.</td></tr>'}
      </tbody></table></div>
      <div class="calc-tot"><div>Materials <b>${money(r.totals.materials)}</b></div><div>Labour <b>${money(r.totals.labour)}</b></div><div>Hire / fees <b>${money(r.totals.other)}</b></div><div class="muted">VAT included ${money(r.totals.vat)}</div><div class="big">Total <b>${money(r.totals.total)}</b></div></div>
      ${r.missing.length ? `<p style="color:var(--bad);margin:6px 0 0">Set a price for: ${esc(r.missing.join(', '))}${manage() ? ' – type it here, or link a product / set a rate in the calculator so it is always there.' : '.'}</p>` : ''}`;
    $$('#cRes [data-l]').forEach(tr => {
      const lid = tr.dataset.l, o = () => (st.overrides[lid] = st.overrides[lid] || {});
      tr.querySelector('[data-on]').onchange = e => { o().off = !e.target.checked; if (!o().off) delete o().off; recalc(); };
      const ps = tr.querySelector('[data-prod]'); if (ps) ps.onchange = e => { o().product_id = Number(e.target.value); delete o().unit_price; recalc(); };
      tr.querySelector('[data-q]').onchange = e => { o().qty = e.target.value === '' ? undefined : Number(e.target.value); recalc(); };
      tr.querySelector('[data-p]').onchange = e => { o().unit_price = e.target.value === '' ? undefined : Number(e.target.value); recalc(); };
    });
  };
  const later = debounce(recalc, 300);
  $$('#cw [data-in]').forEach(el => { const f = () => { st.inputs[el.dataset.in] = el.value === '' ? '' : Number(el.value); later(); }; el.oninput = f; el.onchange = f; });
  $('#cMk').oninput = e => { st.markup = e.target.value === '' ? null : Number(e.target.value); later(); };
  $('#cReset').onclick = () => { st.overrides = {}; recalc(); };
  $('#cQuote').onclick = async () => {
    const c = pickCustomer();
    if (!c.partner_id && !c.customer_name) { toast('Choose the customer first', 'err'); $('#cCust').focus(); return; }
    const b = $('#cQuote'); b.disabled = true;
    try {
      const q = await POST(`/calc/templates/${t.id}/quote`, { inputs: st.inputs, overrides: st.overrides, markup_pct: st.markup, valid_days: Number($('#cVd').value) || 30, notes: $('#cNt').value || undefined, ...c });
      toast(`Quotation made – ${money(q.total)}`); location.hash = '#/quote/' + q.id;
    } catch (e) { err(e); b.disabled = false; }
  };
  $('#cPrint').onclick = () => printList(t, st.result);
  $('#cJob').onclick = async () => {
    const j = getJob();
    const title = part ? part.title : await (await import('./core.js')).promptBox('Name this part of the job', { label: 'e.g. Boundary wall, Kitchen walls, Ceiling', value: t.name });
    if (title === null) return;
    const entry = { template_id: t.id, title: String(title || t.name).slice(0, 60), inputs: { ...st.inputs }, overrides: JSON.parse(JSON.stringify(st.overrides)), markup_pct: st.markup };
    if (part) j.parts[part.index] = entry; else j.parts.push(entry);
    const c = pickCustomer(); if (c.partner_id || c.customer_name) j.customer = c.partner_id ? { partner_id: c.partner_id, name: $('#cCust').value } : { name: c.customer_name, phone: c.customer_phone };
    setJob(j); drawJobBar();
    toast(part ? 'Updated in the job' : `Added to the job (${j.parts.length} calculation${j.parts.length === 1 ? '' : 's'}) – choose the next calculator, or open the job`, 'ok', 5000);
    if (part) location.hash = '#/calculator/job';
  };
  recalc();
}

function printList(t, r) {
  if (!r) return;
  const inc = r.lines.filter(l => l.included);
  const w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups to print', 'err');
  w.document.write(`<html><head><title>${esc(t.name)}</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#111}table{width:100%;border-collapse:collapse}td,th{padding:6px;border-bottom:1px solid #ddd;text-align:left}.r{text-align:right}h1{font-size:20px}</style></head><body>
    <h1>${esc(state.company.name || '')} – ${esc(t.name)}</h1><p>${r.requirements.map(x => `${esc(x.label)}: <b>${esc(x.text)}</b>`).join(' · ')}</p>
    <table><tr><th>Item</th><th class="r">Quantity</th><th class="r">Price</th><th class="r">Total</th></tr>${inc.map(l => `<tr><td>${esc(l.product_name || l.label)}</td><td class="r">${fq(l.qty)} ${esc(l.uom || l.unit || '')}</td><td class="r">${l.unit_price === null ? '' : money(l.unit_price)}</td><td class="r">${money(l.total)}</td></tr>`).join('')}
    <tr><td colspan="3" class="r"><b>Total (VAT incl.)</b></td><td class="r"><b>${money(r.totals.total)}</b></td></tr></table><p style="font-size:12px;color:#555">${esc(t.notes || '')}</p></body></html>`);
  w.document.close(); setTimeout(() => w.print(), 300);
}

// ------------------------------------------------------------------ ready-made calculators
async function installPage(view, first) {
  const inds = await GET('/calc/industries');
  view.innerHTML = page(first ? 'Materials calculator – get started' : 'Ready-made calculators', first ? '' : '<a class="btn" href="#/calculator">← Calculator</a>', `
    <p class="muted" style="max-width:780px">Each calculator turns what the customer asks for (a 12 m wall, 80 guests, 30 school shirts…) into the materials, labour and extras, priced from your own products, and makes the quotation. Add the ones for your kind of business: S-ERP links each material to your products by name. You can change every figure, formula and product afterwards.</p>
    <div class="cols cols-2">${inds.map(i => `<div class="card"><div class="row"><h3 style="margin:0;flex:1">${i.icon} ${esc(i.name)}</h3>${manage() ? (i.installed < i.total ? `<button class="btn btn-primary" data-ind="${i.key}">Add ${i.installed ? 'the rest' : 'all ' + i.total}</button>` : '<span class="badge badge-ok">added</span>') : ''}</div>
      <p class="muted small">${esc(i.desc)}</p><ul class="list-plain">${i.templates.map(t => `<li><span><b>${esc(t.name)}</b><br><small class="muted">${esc(t.description)}</small></span>${t.installed ? '<span class="badge badge-ok">✓</span>' : manage() ? `<button class="btn btn-sm" data-one="${t.key}">Add</button>` : ''}</li>`).join('')}</ul>
      ${i.key === 'workshop' && hasMod('manufacturing') && manage() ? '<button class="btn btn-sm" data-bom>🏭 Make one from a bill of materials</button>' : ''}</div>`).join('')}</div>`);
  if (!manage()) $('.page').insertAdjacentHTML('beforeend', '<p class="muted">Ask a manager to add the calculators for this business.</p>');
  const go = async body => {
    try { const r = await POST('/calc/install', body); toast(`${r.added} calculator(s) added – ${r.linked} of ${r.lines} lines linked to your products`, 'ok', 6000); if (location.hash === '#/calculator') calculator(view); else location.hash = '#/calculator'; } catch (e) { err(e); }
  };
  $$('[data-ind]').forEach(b => b.onclick = () => go({ industry: b.dataset.ind }));
  $$('[data-one]').forEach(b => b.onclick = () => go({ keys: [b.dataset.one] }));
  const bb = $('[data-bom]'); if (bb) bb.onclick = bomDialog;
}

async function bomDialog() {
  let boms;
  try { boms = await GET('/mrp/boms'); } catch (e) { return err(e); }
  if (!boms.length) return toast('No bills of materials yet – make one under Manufacturing', 'err');
  modal({ title: '🏭 Calculator from a bill of materials', body: `<p class="muted">How many the customer wants → every component, scaled, with its scrap. Materials are priced at cost plus a markup (30% to start – change it in the calculator).</p>
    <select id="bomSel" style="width:100%">${boms.map(b => `<option value="${b.id}">${esc(b.product_name || b.name)} – ${esc(b.name)}</option>`).join('')}</select>`,
    actions: [{ label: 'Cancel' }, { label: 'Make calculator', cls: 'btn-primary', onClick: async (c, r) => { const x = await POST('/calc/from-bom', { bom_id: Number(r.querySelector('#bomSel').value) }); c(); toast('Calculator made'); location.hash = '#/calculator?id=' + x.id; } }] });
}

// ------------------------------------------------------------------ changing a calculator
const optsText = os => (os || []).map(o => `${o.label} = ${n(o.value)}${Object.keys(o.vars || {}).length ? ' ; ' + Object.entries(o.vars).map(([k, v]) => `${k}=${n(v)}`).join(', ') : ''}`).join('\n');
function parseOpts(txt, label) {
  return String(txt || '').split('\n').map(s => s.trim()).filter(Boolean).map(line => {
    const [main, varsPart] = line.split(';');
    const i = main.lastIndexOf('=');
    if (i < 0) throw new Error(`"${label}": write each choice as  Label = number  (e.g. "Single skin = 1")`);
    const vars = {};
    for (const kv of String(varsPart || '').split(',').map(s => s.trim()).filter(Boolean)) { const [k, v] = kv.split('='); if (!k || v === undefined) throw new Error(`"${label}": extra values look like  name=number`); vars[k.trim()] = Number(v); }
    return { label: main.slice(0, i).trim(), value: Number(main.slice(i + 1)), vars };
  });
}

async function editor(view, idArg) {
  if (!manage()) { view.innerHTML = page('Materials calculator', '', '<div class="empty">Only managers can change calculators.</div>', { back: '#/calculator' }); return; }
  const isNew = !idArg || idArg === 'new';
  const [t, products] = await Promise.all([isNew ? Promise.resolve({ name: '', industry: 'other', description: '', pricing: 'price', markup_pct: 0, notes: '',
    inputs: [{ key: 'qty', label: 'How many', type: 'number', unit: '', default: 1, min: 0, step: 1 }], lines: [{ kind: 'material', label: '', formula: 'qty', unit: '', waste_pct: 0, pack_size: 1, round_to: 1 }] })
    : GET('/calc/templates/' + idArg), GET('/products').catch(() => [])]);
  const pName = id => { const p = products.find(x => x.id === Number(id)); return p ? `${p.name} [#${p.id}]` : ''; };
  view.innerHTML = page(isNew ? 'New calculator' : `Change: ${t.name}`, `${!isNew ? '<button class="btn" id="eCopy">Copy</button><button class="btn btn-danger" id="eDel">Delete</button>' : ''}<button class="btn btn-primary" id="eSave">Save and try it</button>`, `
    <datalist id="prodL">${products.filter(p => p.active !== 0).map(p => `<option value="${esc(p.name)} [#${p.id}]"></option>`).join('')}</datalist>
    <div class="card"><div class="calc-form">
      <label class="calc-f" style="grid-column:span 2"><span>Name</span><input id="eName" value="${esc(t.name)}" maxlength="120" placeholder="e.g. Paving with 60 mm interlocking blocks"></label>
      <label class="calc-f"><span>Industry</span><select id="eInd">${Object.entries(IND).map(([k, v]) => `<option value="${k}" ${t.industry === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="calc-f"><span>Materials priced at</span><select id="ePr"><option value="price" ${t.pricing === 'price' ? 'selected' : ''}>Selling price (+ markup)</option><option value="cost_plus" ${t.pricing === 'cost_plus' ? 'selected' : ''}>Cost + markup</option></select></label>
      <label class="calc-f"><span>Markup %</span><input id="eMk" type="number" step="0.5" value="${esc(n(t.markup_pct))}"></label>
      <label class="calc-f" style="grid-column:1/-1"><span>Description</span><input id="eDesc" value="${esc(t.description || '')}" maxlength="300"></label>
      <label class="calc-f" style="grid-column:1/-1"><span>What it assumes (shown to the salesperson)</span><textarea id="eNotes" rows="2">${esc(t.notes || '')}</textarea></label></div></div>
    <div class="card"><div class="row"><h4 style="margin:0;flex:1">Requirements – what the customer tells you</h4><button class="btn btn-sm" id="addIn">＋ Requirement</button></div>
      <p class="muted small">The short name is what formulas use. A <b>choice</b> can carry extra numbers (e.g. <code>Single skin = 1 ; per_m2=52</code>). A <b>worked-out</b> value is a formula over the requirements above it (e.g. <code>length * height - openings</code>).</p>
      <div id="eIns"></div></div>
    <div class="card"><div class="row"><h4 style="margin:0;flex:1">Lines – materials, labour, hire and fees</h4><button class="btn btn-sm" id="addLn">＋ Line</button></div>
      <p class="muted small">Quantity formula → + waste % → ÷ pack size (e.g. 20 for 20 L tins, 6 for 6 m lengths) → rounded up to "round to" (1 = whole, 0.5, 0 = not rounded). Price: the linked product's price, or the rate you type, or a price formula. Functions: ceil floor round min max abs sqrt if(test, yes, no).</p>
      <div id="eLns"></div></div>`, { back: isNew ? '#/calculator' : '#/calculator?id=' + t.id });

  const ins = t.inputs.map(x => ({ ...x })), lns = t.lines.map(l => ({ ...l, product_text: l.product_id ? pName(l.product_id) : '' }));
  const drawIns = () => {
    $('#eIns').innerHTML = `<div class="table-wrap"><table class="grid calc-e"><thead><tr><th>Short name</th><th>Label</th><th>Type</th><th>Unit</th><th>Default</th><th>Min</th><th>Max</th><th>Choices / formula</th><th></th></tr></thead><tbody>
      ${ins.map((x, i) => `<tr data-i="${i}"><td><input data-k="key" value="${esc(x.key)}" style="width:90px"></td><td><input data-k="label" value="${esc(x.label)}"></td>
        <td><select data-k="type">${[['number', 'Number'], ['select', 'Choice'], ['calc', 'Worked out']].map(([v, l]) => `<option value="${v}" ${x.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
        <td><input data-k="unit" value="${esc(x.unit || '')}" style="width:60px"></td>
        <td>${x.type === 'calc' ? '' : `<input data-k="default" value="${esc(n(x.default))}" style="width:70px">`}</td>
        <td>${x.type === 'number' ? `<input data-k="min" value="${esc(n(x.min))}" style="width:60px">` : ''}</td><td>${x.type === 'number' ? `<input data-k="max" value="${esc(n(x.max))}" style="width:60px">` : ''}</td>
        <td>${x.type === 'select' ? `<textarea data-k="options" rows="${Math.max(2, (x.options || []).length)}" style="min-width:300px;font-size:12px">${esc(optsText(x.options))}</textarea>` : x.type === 'calc' ? `<input data-k="formula" value="${esc(x.formula || '')}" style="min-width:260px;font-family:monospace">` : ''}</td>
        <td style="white-space:nowrap"><button class="btn btn-sm" data-up>↑</button><button class="btn btn-sm" data-rm>✕</button></td></tr>`).join('')}</tbody></table></div>`;
    $$('#eIns [data-i]').forEach(tr => {
      const i = Number(tr.dataset.i);
      tr.querySelectorAll('[data-k]').forEach(el => el.onchange = () => {
        const k = el.dataset.k;
        if (k === 'options') ins[i].options_text = el.value;
        else ins[i][k] = ['default', 'min', 'max'].includes(k) ? (el.value === '' ? undefined : Number(el.value)) : el.value;
        if (k === 'type') { if (el.value === 'select' && !ins[i].options) ins[i].options_text = 'Choice A = 1\nChoice B = 2'; drawIns(); }
      });
      tr.querySelector('[data-rm]').onclick = () => { ins.splice(i, 1); drawIns(); };
      tr.querySelector('[data-up]').onclick = () => { if (i) { [ins[i - 1], ins[i]] = [ins[i], ins[i - 1]]; drawIns(); } };
    });
  };
  const drawLns = () => {
    $('#eLns').innerHTML = `<div class="table-wrap"><table class="grid calc-e"><thead><tr><th>Kind</th><th>Name</th><th>Product (sets the price)</th><th title="The salesperson chooses from your products whose names have these words – or type category: Paint">Choose from (menu)</th><th>Quantity formula</th><th>Unit</th><th>Waste %</th><th>Pack</th><th>Round to</th><th>Rate (incl. VAT)</th><th>Price formula</th><th></th></tr></thead><tbody>
      ${lns.map((l, i) => `<tr data-i="${i}" class="${l.active === 0 ? 'calc-off' : ''}"><td><select data-k="kind" style="min-width:105px">${Object.entries(KIND).map(([v, lb]) => `<option value="${v}" ${l.kind === v ? 'selected' : ''}>${lb}</option>`).join('')}</select></td>
        <td><input data-k="label" value="${esc(l.label)}" style="min-width:170px"></td>
        <td><input data-k="product_text" list="prodL" value="${esc(l.product_text || '')}" placeholder="${l.match_words ? 'e.g. ' + esc(l.match_words) : 'search…'}" style="min-width:180px"></td>
        <td><input data-k="choose_from" value="${esc(l.choose_from || '')}" placeholder="e.g. brick, or category: Paint" style="min-width:150px"><small class="muted" data-cnt></small></td>
        <td><input data-k="formula" value="${esc(l.formula)}" style="min-width:220px;font-family:monospace"></td>
        <td><input data-k="unit" value="${esc(l.unit || '')}" style="width:60px"></td><td><input data-k="waste_pct" type="number" value="${esc(n(l.waste_pct))}" style="width:55px"></td>
        <td><input data-k="pack_size" type="number" value="${esc(n(l.pack_size))}" style="width:60px"></td><td><input data-k="round_to" type="number" value="${esc(n(l.round_to))}" style="width:55px"></td>
        <td><input data-k="unit_price" type="number" step="0.01" value="${esc(n(l.unit_price))}" style="width:80px"></td><td><input data-k="price_formula" value="${esc(l.price_formula || '')}" style="width:120px;font-family:monospace"></td>
        <td style="white-space:nowrap"><button class="btn btn-sm" data-up>↑</button><button class="btn btn-sm" data-rm>✕</button></td></tr>`).join('')}</tbody></table></div>`;
    $$('#eLns [data-i]').forEach(tr => {
      const i = Number(tr.dataset.i);
      tr.querySelectorAll('[data-k]').forEach(el => el.onchange = () => {
        const k = el.dataset.k;
        lns[i][k] = ['waste_pct', 'pack_size', 'round_to', 'unit_price'].includes(k) ? (el.value === '' ? null : Number(el.value)) : el.value;
        if (k === 'product_text') { const m = /\[#(\d+)\]\s*$/.exec(el.value); lns[i].product_id = m ? Number(m[1]) : null; if (el.value && !m) toast('Choose the product from the list', 'err'); }
        if (k === 'choose_from') menuCount(el);
      });
      tr.querySelector('[data-rm]').onclick = () => { lns.splice(i, 1); drawLns(); };
      tr.querySelector('[data-up]').onclick = () => { if (i) { [lns[i - 1], lns[i]] = [lns[i], lns[i - 1]]; drawLns(); } };
    });
    $$('#eLns [data-k=choose_from]').forEach(el => menuCount(el));
  };
  // how many of your products a line's menu offers (and which)
  const menuCount = async el => {
    const out = el.parentElement.querySelector('[data-cnt]'); if (!out) return;
    if (!el.value.trim()) { out.textContent = ''; return; }
    try { const m = await GET('/calc/product-menu?from=' + encodeURIComponent(el.value)); out.textContent = ` ${m.length} product${m.length === 1 ? '' : 's'}`; out.title = m.map(x => x.name).join('\n'); } catch (_) { out.textContent = ''; }
  };
  drawIns(); drawLns();
  $('#addIn').onclick = () => { ins.push({ key: '', label: '', type: 'number', unit: '', default: 0, min: 0 }); drawIns(); };
  $('#addLn').onclick = () => { lns.push({ kind: 'material', label: '', formula: '', unit: '', waste_pct: 0, pack_size: 1, round_to: 1 }); drawLns(); };
  const body = () => ({
    name: $('#eName').value, industry: $('#eInd').value, pricing: $('#ePr').value, markup_pct: Number($('#eMk').value) || 0, description: $('#eDesc').value, notes: $('#eNotes').value,
    inputs: ins.map(x => { const o = { ...x }; if (x.type === 'select') o.options = x.options_text !== undefined ? parseOpts(x.options_text, x.label) : x.options; delete o.options_text; return o; }),
    lines: lns.map(l => ({ kind: l.kind, label: l.label, product_id: l.product_id || null, formula: l.formula, unit: l.unit, waste_pct: l.waste_pct, pack_size: l.pack_size, round_to: l.round_to,
      unit_price: l.unit_price, price_formula: l.price_formula || null, match_words: l.match_words || null, choose_from: l.choose_from || null, active: l.active === undefined ? 1 : l.active }))
  });
  $('#eSave').onclick = async () => {
    try { const b = body(); const r = isNew ? await POST('/calc/templates', b) : await PUT('/calc/templates/' + t.id, b); toast('Saved'); location.hash = '#/calculator?id=' + r.id; } catch (e) { err(e); }
  };
  const cp = $('#eCopy'); if (cp) cp.onclick = async () => { try { const r = await POST(`/calc/templates/${t.id}/copy`); toast('Copied'); location.hash = '#/calculator/edit/' + r.id; } catch (e) { err(e); } };
  const dl = $('#eDel'); if (dl) dl.onclick = async () => { if (!await confirmBox(`Delete the calculator "${t.name}"? Quotations made with it stay as they are.`, { danger: true })) return; await DEL('/calc/templates/' + t.id); toast('Deleted'); location.hash = '#/calculator'; };
}

// ------------------------------------------------------------------ the product menu (built from the product list)
async function menuDialog(after) {
  let menu;
  try { menu = await GET('/calc/menu'); } catch (e) { return err(e); }
  if (!menu.length) return toast('No products with a price yet', 'err');
  const picked = new Map(); // product id → qty
  let cat = null;
  modal({ title: '🛒 Add items from the product menu', size: 'lg', body: `<input id="mq" placeholder="Search name, code or barcode…" style="width:100%;margin-bottom:8px">
      <div class="chips-row" id="mc">${menu.map(c => `<button class="btn btn-sm" data-cat="${c.id}">${esc(c.name)} <small class="muted">${c.products.length}</small></button>`).join('')}</div>
      <div id="ml" class="calc-menu"></div>`,
    onOpen: (r) => {
      const draw = () => {
        const q = r.querySelector('#mq').value.toLowerCase().trim();
        const rows = menu.filter(c => cat === null || c.id === cat).flatMap(c => c.products.map(p => ({ ...p, cat: c.name })))
          .filter(p => !q || (p.name + ' ' + (p.sku || '')).toLowerCase().includes(q)).slice(0, 150);
        r.querySelectorAll('[data-cat]').forEach(b => b.classList.toggle('btn-primary', Number(b.dataset.cat) === cat));
        r.querySelector('#ml').innerHTML = rows.map(p => `<div class="calc-mi" data-p="${p.id}"><div style="flex:1"><b>${esc(p.name)}</b><br><small class="muted">${esc(p.cat)}${p.stock !== null ? ` · ${fq(p.stock)} ${esc(p.uom || '')} in stock` : ''}</small></div>
          <span class="r" style="min-width:90px">${money(p.price)}<br><small class="muted">per ${esc(p.uom || 'unit')}</small></span>
          <input type="number" min="0" step="any" data-mq value="${picked.get(p.id) || ''}" placeholder="qty" style="width:80px;text-align:right"></div>`).join('') || '<div class="empty">Nothing found</div>';
        r.querySelectorAll('[data-mq]').forEach(i => i.oninput = () => { const id = Number(i.closest('[data-p]').dataset.p), v = Number(i.value); if (v > 0) picked.set(id, v); else picked.delete(id); r.querySelector('[data-a="1"]').textContent = `Add ${picked.size || ''} to the job`; });
      };
      r.querySelector('#mq').oninput = draw;
      r.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => { cat = cat === Number(b.dataset.cat) ? null : Number(b.dataset.cat); draw(); });
      draw();
    },
    actions: [{ label: 'Cancel' }, { label: 'Add to the job', cls: 'btn-primary', onClick: async c => {
      if (!picked.size) { toast('Type a quantity next to the items you want', 'err'); return; }
      const j = getJob();
      for (const [id, q] of picked) { const ex = j.extras.find(x => x.product_id === id); if (ex) ex.qty = Math.round((Number(ex.qty) + q) * 1000) / 1000; else j.extras.push({ product_id: id, qty: q, unit_price: null }); }
      setJob(j); c(); toast(`${picked.size} item${picked.size === 1 ? '' : 's'} added to the job`); if (after) after();
    } }] });
}

// ------------------------------------------------------------------ the job: several calculations + items → one quotation
async function jobPage(view) {
  const j = getJob();
  view.innerHTML = page('Job – one quotation', `<button class="btn" id="jMenu">🛒 Add from the product menu</button><a class="btn" href="#/calculator">＋ Add a calculation</a><button class="btn btn-danger" id="jClear">Empty the job</button>`, `
    <div id="jParts"></div><div id="jRes"></div>
    <div class="card"><h4 style="margin-top:0">Quotation</h4><div class="calc-form">
      <label class="calc-f" style="grid-column:span 2"><span>Customer</span><input id="cCust" list="cCustL" placeholder="Search a customer, or type a new name" autocomplete="off" value="${esc((j.customer && j.customer.name) || '')}"><datalist id="cCustL"></datalist></label>
      <label class="calc-f"><span>Phone (new customer)</span><input id="cPh" type="tel" value="${esc((j.customer && j.customer.phone) || '')}"></label>
      <label class="calc-f"><span>Valid for (days)</span><input id="cVd" type="number" value="30" min="1"></label>
      <label class="calc-f" style="grid-column:1/-1"><span>Note on the quotation (optional)</span><input id="cNt" maxlength="200"></label></div>
      <div class="row" style="margin-top:10px;gap:8px"><button class="btn btn-primary" id="jQuote">📝 Make one quotation for the whole job</button></div></div>`, { back: '#/calculator' });
  $('#jClear').onclick = async () => { if (!await confirmBox('Empty the job? The calculations and items in it are removed.')) return; setJob({ parts: [], extras: [], combine: true, customer: null }); location.hash = '#/calculator'; };
  $('#jMenu').onclick = () => menuDialog(() => draw());
  let customers = j.customer && j.customer.partner_id ? [{ id: j.customer.partner_id, name: j.customer.name }] : [];
  const loadCust = debounce(async () => {
    if (!$('#cCust')) return;
    try { customers = await GET('/partners?is_customer=1&q=' + encodeURIComponent($('#cCust').value)); } catch (_) { customers = []; }
    if ($('#cCustL')) $('#cCustL').innerHTML = customers.slice(0, 30).map(p => `<option value="${esc(p.name)}${p.phone ? ' · ' + esc(p.phone) : ''}"></option>`).join('');
  }, 250);
  $('#cCust').oninput = loadCust;
  let res = null;
  const draw = async () => {
    const job = getJob();
    if (!job.parts.length && !job.extras.length) { $('#jParts').innerHTML = '<div class="card empty" style="padding:40px">The job is empty. <a href="#/calculator">Add a calculation</a> (e.g. a wall, then its plaster and paint) or items from the product menu.</div>'; $('#jRes').innerHTML = ''; return; }
    try { res = await POST('/calc/job/compute', job); } catch (e) { $('#jRes').innerHTML = `<div class="card empty" style="color:var(--bad)">${esc(e.message)}</div>`; res = null; }
    if (!$('#jParts')) return;
    const prt = res ? res.parts : [];
    $('#jParts').innerHTML = `<div class="card"><h4 style="margin-top:0">What is in the job</h4>
      ${job.parts.map((p, i) => { const r = prt[i]; return `<div class="row wrap calc-jrow" data-i="${i}"><div style="flex:1;min-width:260px"><input data-title value="${esc(p.title)}" style="font-weight:700;width:100%;max-width:320px"><br>
        <small class="muted">${r ? esc(r.template_name) + ' – ' + r.requirements.filter(x => !x.worked).map(x => `${esc(x.label)}: ${esc(x.text)}`).join(' · ') : ''}</small>
        ${r && r.missing.length ? `<br><small style="color:var(--bad)">Set a price for: ${esc(r.missing.join(', '))} – press Change</small>` : ''}</div>
        <b style="min-width:110px;text-align:right">${r ? money(r.totals.total) : ''}</b><a class="btn btn-sm" href="#/calculator?part=${i}">✏️ Change</a><button class="btn btn-sm" data-rm>✕</button></div>`; }).join('')}
      ${job.extras.length ? `<h4 style="margin:14px 0 6px">Other items (from the product menu)</h4><div class="table-wrap"><table class="grid"><thead><tr><th>Item</th><th class="r">Quantity</th><th class="r">Price (incl. VAT)</th><th class="r">Total</th><th></th></tr></thead><tbody>
        ${(res ? res.extras : []).map(x => `<tr data-x="${x.extra}"><td>${esc(x.product_name)}${x.stock !== null && x.stock !== undefined && x.qty > x.stock ? `<br><small style="color:#b45309">⚠ only ${fq(x.stock)} in stock</small>` : ''}</td>
          <td class="r"><input type="number" data-xq value="${esc(n(x.qty))}" min="0" step="any" style="width:80px;text-align:right"> <small class="muted">${esc(x.uom || '')}</small></td>
          <td class="r"><input type="number" data-xp value="${esc(n(x.unit_price))}" min="0" step="0.01" style="width:100px;text-align:right"></td><td class="r"><b>${money(Math.round(x.qty * x.unit_price * 100) / 100)}</b></td><td><button class="btn btn-sm" data-xrm>✕</button></td></tr>`).join('')}</tbody></table></div>` : ''}
      <label class="check small" style="margin-top:10px"><input type="checkbox" id="jComb" ${job.combine !== false ? 'checked' : ''}> <span>Put the same product from different parts on one line (cement for the wall and the plaster together – rounded once, so fewer part-bags)</span></label></div>`;
    if (res) $('#jRes').innerHTML = `<div class="card"><h4 style="margin-top:0">The quotation will show</h4><div class="table-wrap"><table class="grid calc-t"><thead><tr><th>Item</th><th class="r">Quantity</th><th class="r">Price (incl. VAT)</th><th class="r">Total</th></tr></thead><tbody>
      ${res.lines.map(l => `<tr><td>${esc(l.description)}${l.parts_qty ? `<br><small class="muted">${l.parts_qty.map(x => `${esc(x.section)} ${fq(x.qty)}`).join(' + ')} → rounded together</small>` : ''}${l.short > 0 ? `<br><small style="color:#b45309">⚠ short ${fq(l.short)} ${esc(l.uom)} in stock</small>` : ''}</td>
        <td class="r">${fq(l.qty)} ${esc(l.uom)}</td><td class="r">${l.unit_price === null ? '—' : money(l.unit_price)}</td><td class="r"><b>${money(l.total)}</b></td></tr>`).join('')}</tbody></table></div>
      <div class="calc-tot"><div>Materials <b>${money(res.totals.materials)}</b></div><div>Labour <b>${money(res.totals.labour)}</b></div><div>Hire / fees <b>${money(res.totals.other)}</b></div><div class="muted">VAT included ${money(res.totals.vat)}</div><div class="big">Total <b>${money(res.totals.total)}</b></div></div>
      ${res.missing.length ? `<p style="color:var(--bad);margin:6px 0 0">Set a price for: ${esc(res.missing.join(', '))}</p>` : ''}</div>`;
    $$('#jParts [data-i]').forEach(row => {
      const i = Number(row.dataset.i);
      row.querySelector('[data-rm]').onclick = () => { const jj = getJob(); jj.parts.splice(i, 1); setJob(jj); draw(); };
      row.querySelector('[data-title]').onchange = e => { const jj = getJob(); jj.parts[i].title = e.target.value.slice(0, 60) || jj.parts[i].title; setJob(jj); draw(); };
    });
    $$('#jParts [data-x]').forEach(row => {
      const i = Number(row.dataset.x);
      row.querySelector('[data-xrm]').onclick = () => { const jj = getJob(); jj.extras.splice(i, 1); setJob(jj); draw(); };
      row.querySelector('[data-xq]').onchange = e => { const jj = getJob(); jj.extras[i].qty = Number(e.target.value) || 0; setJob(jj); draw(); };
      row.querySelector('[data-xp]').onchange = e => { const jj = getJob(); jj.extras[i].unit_price = e.target.value === '' ? null : Number(e.target.value); setJob(jj); draw(); };
    });
    const cb = $('#jComb'); if (cb) cb.onchange = e => { const jj = getJob(); jj.combine = e.target.checked; setJob(jj); draw(); };
  };
  $('#jQuote').onclick = async () => {
    const v = $('#cCust').value.trim();
    if (!v) { toast('Choose the customer first', 'err'); $('#cCust').focus(); return; }
    const p = customers.find(c => v === c.name || v === `${c.name}${c.phone ? ' · ' + c.phone : ''}`);
    const who = p ? { partner_id: p.id } : { customer_name: v, customer_phone: $('#cPh').value.trim() || undefined };
    const b = $('#jQuote'); b.disabled = true;
    try {
      const q = await POST('/calc/job/quote', { ...getJob(), ...who, valid_days: Number($('#cVd').value) || 30, notes: $('#cNt').value || undefined });
      setJob({ parts: [], extras: [], combine: true, customer: null });
      toast(`Quotation made – ${money(q.total)}`); location.hash = '#/quote/' + q.id;
    } catch (e) { err(e); b.disabled = false; }
  };
  loadCust(); draw();
}
