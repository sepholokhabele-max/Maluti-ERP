// Reverse materials calculator (1.30): the customer's requirement → the materials, labour and extras needed → a quotation.
//
// A calculator (template) has requirements (inputs) and lines. Each line has a formula over the requirements that gives
// the quantity in its own unit (bricks, m³, litres…). Then:
//   need = quantity × (1 + waste %) → ÷ pack size (20 L tins, 6 m lengths, 50-packs…) → rounded up to whole packs (or 0.5, 0.1…)
// Prices: the linked product's selling price (+ markup), or its cost + markup ("cost plus"), or a rate typed on the line
// (labour, hire, fees), or a price formula. Everything can be adjusted for one quotation without changing the calculator.
const db = require('../db');
const F = require('./formula');
const { round2, bad, notFound, today, pad } = require('../util');
const { INDUSTRIES, TEMPLATES } = require('./calc_builtin');

const KEY = /^[a-z_][a-z0-9_]{0,29}$/;
const RESERVED = new Set(['pi', 'if', 'min', 'max', 'ceil', 'floor', 'round', 'abs', 'sqrt']);
const parseJson = v => (typeof v === 'string' ? JSON.parse(v) : v) || [];
const r4 = n => Math.round(n * 10000) / 10000;

async function defaultVat() { return Number(((await db.getSetting('company', {})) || {}).default_vat ?? 15); }

// ------------------------------------------------------------------ checking a calculator
/** clean and check the requirements; returns { inputs, names } (names = every variable a formula may use) */
function cleanInputs(raw) {
  if (!Array.isArray(raw) || !raw.length) throw bad('Add at least one requirement (e.g. length, guests, quantity)');
  if (raw.length > 30) throw bad('At most 30 requirements');
  const out = [], names = new Set();
  for (const [i, x] of raw.entries()) {
    const key = String(x.key || '').trim().toLowerCase();
    const label = String(x.label || '').trim().slice(0, 80);
    if (!KEY.test(key) || RESERVED.has(key)) throw bad(`Requirement ${i + 1}: the short name must be letters, digits and _ (e.g. "length"), not "${x.key || ''}"`);
    if (names.has(key)) throw bad(`The short name "${key}" is used twice`);
    if (!label) throw bad(`Requirement "${key}" needs a label`);
    const type = ['number', 'select', 'calc'].includes(x.type) ? x.type : 'number';
    const v = { key, label, type, unit: String(x.unit || '').slice(0, 20) };
    if (type === 'number') {
      for (const k of ['default', 'min', 'max', 'step']) if (x[k] !== undefined && x[k] !== null && x[k] !== '') v[k] = Number(x[k]);
      if (v.default === undefined) v.default = 0;
    } else if (type === 'select') {
      const opts = (x.options || []).filter(o => o && String(o.label || '').trim());
      if (opts.length < 2) throw bad(`"${label}" needs at least two choices`);
      v.options = opts.slice(0, 20).map(o => {
        const vars = {};
        for (const [k, val] of Object.entries(o.vars || {})) {
          const kk = String(k).trim().toLowerCase();
          if (!KEY.test(kk) || RESERVED.has(kk)) throw bad(`"${label}": "${k}" is not a valid short name`);
          if (!Number.isFinite(Number(val))) throw bad(`"${label}": ${k} must be a number`);
          vars[kk] = Number(val);
        }
        if (!Number.isFinite(Number(o.value))) throw bad(`"${label}": every choice needs a number value`);
        return { label: String(o.label).trim().slice(0, 80), value: Number(o.value), vars };
      });
      const varKeys = Object.keys(v.options[0].vars);
      for (const o of v.options) for (const k of varKeys) if (!(k in o.vars)) o.vars[k] = 0; // missing = 0
      for (const o of v.options) for (const k of Object.keys(o.vars)) names.add(k);
      v.default = x.default !== undefined && v.options.some(o => o.value === Number(x.default)) ? Number(x.default) : v.options[0].value;
    } else {
      v.formula = String(x.formula || '').trim().slice(0, 300);
      let c;
      try { c = F.compile(v.formula); } catch (e) { throw bad(`"${label}": ${e.message}`); }
      const unknown = c.names.filter(n => !names.has(n));
      if (unknown.length) throw bad(`"${label}": ${unknown.map(n => `"${n}"`).join(', ')} must be a requirement above it`);
    }
    names.add(key);
    out.push(v);
  }
  return { inputs: out, names };
}

function cleanLines(raw, names) {
  if (!Array.isArray(raw) || !raw.length) throw bad('Add at least one line (a material, labour or fee)');
  if (raw.length > 60) throw bad('At most 60 lines');
  return raw.map((l, i) => {
    const label = String(l.label || '').trim().slice(0, 120);
    if (!label) throw bad(`Line ${i + 1} needs a name`);
    const formula = String(l.formula || '').trim().slice(0, 500);
    const check = (src, what) => {
      let c; try { c = F.compile(src); } catch (e) { throw bad(`"${label}" – ${what}: ${e.message}`); }
      const unknown = c.names.filter(n => !names.has(n));
      if (unknown.length) throw bad(`"${label}" – ${what}: ${unknown.map(n => `"${n}"`).join(', ')} is not a requirement`);
    };
    check(formula, 'quantity');
    const priceF = l.price_formula ? String(l.price_formula).trim().slice(0, 300) : null;
    if (priceF) check(priceF, 'price');
    const num = (v, d, lo, hi) => { const n = v === undefined || v === null || v === '' ? d : Number(v); if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`"${label}": a number from ${lo} to ${hi} is needed`); return n; };
    return {
      sort_order: i, kind: ['material', 'labour', 'other'].includes(l.kind) ? l.kind : 'material', label, product_id: Number(l.product_id) || null, formula,
      unit: l.unit ? String(l.unit).slice(0, 20) : null, waste_pct: num(l.waste_pct, 0, 0, 200), pack_size: num(l.pack_size, 1, 0.0001, 1e6), round_to: num(l.round_to, 1, 0, 1e6),
      unit_price: l.unit_price === undefined || l.unit_price === null || l.unit_price === '' ? null : num(l.unit_price, 0, 0, 1e9),
      price_formula: priceF, match_words: l.match_words ? String(l.match_words).slice(0, 160) : (l.match || null), active: l.active === undefined ? 1 : (l.active ? 1 : 0),
      // the menu of products to choose from: words that must be in the product name, or "category: Paint"
      choose_from: l.choose_from !== undefined ? (String(l.choose_from || '').trim().slice(0, 160) || null) : (l.kind === 'material' || !l.kind ? (l.match || null) : null)
    };
  });
}

// ------------------------------------------------------------------ reading and saving
async function list() {
  const rows = await db.query(`SELECT t.id, t.industry, t.name, t.description, t.builtin_key, t.bom_id, t.active, t.pricing, t.markup_pct,
      (SELECT COUNT(*) FROM calc_lines l WHERE l.template_id = t.id AND l.active = 1) line_count,
      (SELECT COUNT(*) FROM calc_lines l WHERE l.template_id = t.id AND l.active = 1 AND l.kind = 'material' AND l.product_id IS NULL AND l.unit_price IS NULL AND l.price_formula IS NULL) unpriced
    FROM calc_templates t WHERE t.active = 1 ORDER BY FIELD(t.industry, 'building', 'workshop', 'catering', 'printing', 'other'), t.sort_order, t.name`);
  return rows;
}

async function get(id) {
  const t = await db.one('SELECT * FROM calc_templates WHERE id = ?', [id]);
  if (!t) throw notFound('Calculator');
  t.inputs = parseJson(t.inputs);
  t.markup_pct = Number(t.markup_pct);
  t.lines = await db.query(`SELECT l.*, p.name product_name, p.uom product_uom, p.price product_price, p.cost product_cost, p.active product_active
    FROM calc_lines l LEFT JOIN products p ON p.id = l.product_id WHERE l.template_id = ? ORDER BY l.sort_order, l.id`, [id]);
  for (const l of t.lines) for (const k of ['waste_pct', 'pack_size', 'round_to']) l[k] = Number(l[k]);
  for (const l of t.lines) l.unit_price = l.unit_price === null ? null : Number(l.unit_price);
  return t;
}

async function save(id, b = {}) {
  const name = String(b.name || '').trim().slice(0, 120);
  if (!name) throw bad('Give the calculator a name');
  const { inputs, names } = cleanInputs(b.inputs);
  const lines = cleanLines(b.lines, names);
  const v = { industry: ['building', 'workshop', 'catering', 'printing', 'other'].includes(b.industry) ? b.industry : 'other', name,
    description: b.description ? String(b.description).slice(0, 300) : null, inputs: JSON.stringify(inputs), pricing: b.pricing === 'cost_plus' ? 'cost_plus' : 'price',
    markup_pct: Math.min(Math.max(Number(b.markup_pct) || 0, -50), 500), notes: b.notes ? String(b.notes).slice(0, 4000) : null };
  return db.tx(async c => {
    for (const l of lines) if (l.product_id && !(await c.one('SELECT id FROM products WHERE id = ?', [l.product_id]))) throw bad(`"${l.label}": the product was not found`);
    if (id) {
      const ex = await c.one('SELECT id FROM calc_templates WHERE id = ? FOR UPDATE', [id]);
      if (!ex) throw notFound('Calculator');
      await c.query('UPDATE calc_templates SET ?, updated_at = NOW() WHERE id = ?', [v, id]);
      await c.query('DELETE FROM calc_lines WHERE template_id = ?', [id]);
    } else id = (await c.query('INSERT INTO calc_templates SET ?', [{ ...v, bom_id: Number(b.bom_id) || null }])).insertId;
    for (const l of lines) await c.query('INSERT INTO calc_lines SET ?', [{ ...l, template_id: id }]);
    return id;
  });
}

async function remove(id) { await db.query('UPDATE calc_templates SET active = 0, builtin_key = NULL WHERE id = ?', [id]); return { ok: true }; }

async function copy(id) {
  const t = await get(id);
  return save(null, { ...t, name: `${t.name} (copy)`.slice(0, 120), lines: t.lines.map(l => ({ ...l })) });
}

// ------------------------------------------------------------------ matching product names
/**
 * Words that must all be in a product's name, as whole words: "brick" finds "Stock brick NFX" and "Face bricks", not
 * "Brickforce"; "sand" not "Sandpaper". A number only has to start a word: "20" finds "PVA paint 20L".
 */
function nameWords(words, col = 'p.name') {
  const ws = String(words || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const re = w => {
    const e = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return /^\d/.test(w) ? `(^|[^a-z0-9])${e}` : `(^|[^a-z0-9])${e}(s|es)?([^a-z0-9]|$)`;
  };
  return { sql: ws.map(() => `LOWER(${col}) REGEXP ?`).join(' AND '), args: ws.map(re), n: ws.length };
}

// ------------------------------------------------------------------ ready-made calculators
/** find the business's product for a ready-made line: every word must be in the product name */
async function matchProduct(c, words, label = '') {
  const m = nameWords(words, 'name');
  if (!m.n) return null;
  const rows = await c.query(`SELECT id, name, pos_visible FROM products WHERE active = 1 AND ${m.sql} ORDER BY pos_visible DESC, CHAR_LENGTH(name), id LIMIT 30`, m.args);
  if (!rows.length) return null;
  // several fit ("sand": building sand and plaster sand) – take the one that shares most words with the line's name
  const lw = String(label || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
  const score = r => lw.filter(w => new RegExp(`(^|[^a-z0-9])${w}`).test(r.name.toLowerCase())).length;
  return rows.map((r, i) => ({ r, i, s: score(r) })).sort((a, b) => b.s - a.s || a.i - b.i)[0].r.id;
}

async function industries() {
  const have = await db.query('SELECT builtin_key FROM calc_templates WHERE builtin_key IS NOT NULL');
  const set = new Set(have.map(x => x.builtin_key));
  return INDUSTRIES.map(i => {
    const ts = TEMPLATES.filter(t => t.industry === i.key);
    return { ...i, templates: ts.map(t => ({ key: t.key, name: t.name, description: t.description, installed: set.has(t.key) })), installed: ts.filter(t => set.has(t.key)).length, total: ts.length };
  });
}

async function install(industry, keys = null) {
  const pick = TEMPLATES.filter(t => (!industry || t.industry === industry) && (!keys || keys.includes(t.key)));
  if (!pick.length) throw bad('Choose an industry');
  let added = 0, linked = 0, lines = 0;
  for (const [i, t] of pick.entries()) {
    if (await db.one('SELECT id FROM calc_templates WHERE builtin_key = ?', [t.key])) continue;
    const { inputs, names } = cleanInputs(t.inputs);
    const ls = cleanLines(t.lines, names);
    await db.tx(async c => {
      for (const l of ls) { if (l.kind === 'material' && l.match_words) { l.product_id = await matchProduct(c, l.match_words, l.label); if (l.product_id) linked++; } lines++; }
      const id = (await c.query('INSERT INTO calc_templates SET ?', [{ industry: t.industry, name: t.name, description: t.description, notes: t.notes, inputs: JSON.stringify(inputs),
        pricing: t.pricing || 'price', markup_pct: t.markup_pct || 0, builtin_key: t.key, sort_order: TEMPLATES.indexOf(t) }])).insertId;
      for (const l of ls) await c.query('INSERT INTO calc_lines SET ?', [{ ...l, template_id: id }]);
    });
    added++;
    void i;
  }
  return { added, lines, linked };
}

/** a calculator from a bill of materials (Manufacturing): quantity to make → each component, scaled, with its scrap */
async function fromBom(bomId) {
  const bom = await db.one('SELECT b.*, p.name product_name, p.uom FROM boms b JOIN products p ON p.id = b.product_id WHERE b.id = ?', [bomId]);
  if (!bom) throw notFound('Bill of materials');
  const comps = await db.query('SELECT l.*, p.name, p.uom FROM bom_lines l JOIN products p ON p.id = l.product_id WHERE l.bom_id = ? ORDER BY l.id', [bomId]);
  if (!comps.length) throw bad('This bill of materials has no components');
  const out = Number(bom.output_qty) || 1;
  const labour = round2((Number(bom.labour_cost) + Number(bom.overhead_cost)) / out);
  const unitish = u => !u || /^(unit|units|each|ea|pc|pcs|piece|pieces|item)s?$/i.test(String(u).trim());
  const id = await save(null, {
    industry: 'workshop', name: `${bom.product_name} – from the bill of materials`.slice(0, 120), bom_id: bom.id, pricing: 'cost_plus', markup_pct: 30,
    description: `How many ${bom.product_name} the customer wants → every component from the bill of materials "${bom.name}".`,
    notes: `Quantities from the bill of materials "${bom.name}" (makes ${out} ${bom.uom || ''}), scrap included. Materials are priced at cost plus the markup; making is the labour and overhead cost of the bill of materials – set your selling rate.`,
    inputs: [{ key: 'qty', label: `How many ${bom.product_name}`, type: 'number', unit: bom.uom || '', default: 1, min: 0, step: 1 }],
    lines: [...comps.map(cm => ({ kind: 'material', label: cm.name, product_id: cm.product_id, formula: `qty * ${r4(Number(cm.qty) / out)}`, unit: cm.uom || '',
      waste_pct: Number(cm.scrap_pct) || 0, round_to: unitish(cm.uom) ? 1 : 0 })),
    ...(labour > 0 ? [{ kind: 'labour', label: 'Making', formula: 'qty', unit: bom.uom || 'units', unit_price: labour }] : [{ kind: 'labour', label: 'Making', formula: 'qty', unit: bom.uom || 'units' }])]
  });
  return { id };
}

// ------------------------------------------------------------------ calculating
/** requirement values: typed numbers (checked against min / max), choices (and the numbers they carry), worked-out values */
function resolve(t, given = {}) {
  const vars = {}, shown = [];
  for (const x of t.inputs) {
    if (x.type === 'number') {
      let v = given[x.key] === undefined || given[x.key] === '' || given[x.key] === null ? Number(x.default) : Number(given[x.key]);
      if (!Number.isFinite(v)) throw bad(`Enter a number for "${x.label}"`);
      if (x.min !== undefined && v < x.min) throw bad(`"${x.label}" must be at least ${x.min}`);
      if (x.max !== undefined && v > x.max) throw bad(`"${x.label}" can be at most ${x.max}`);
      vars[x.key] = v; shown.push({ key: x.key, label: x.label, value: v, text: `${+v.toFixed(4)}${x.unit ? ' ' + x.unit : ''}` });
    } else if (x.type === 'select') {
      const want = given[x.key] === undefined ? x.default : Number(given[x.key]);
      const o = x.options.find(y => y.value === want) || x.options.find(y => y.value === x.default) || x.options[0];
      vars[x.key] = o.value; Object.assign(vars, o.vars);
      shown.push({ key: x.key, label: x.label, value: o.value, text: o.label });
    } else {
      let v;
      try { v = F.evaluate(x.formula, vars); } catch (e) { throw bad(`"${x.label}": ${e.message}`); }
      v = Math.round(v * 1e9) / 1e9; // 12 × 2.4 − 2 is 26.8, not 26.799999999999997
      vars[x.key] = v; shown.push({ key: x.key, label: x.label, value: v, text: `${+v.toFixed(3)}${x.unit ? ' ' + x.unit : ''}`, worked: true });
    }
  }
  return { vars, shown };
}

/**
 * Work out a quotation's lines.
 * opts: { inputs, overrides: { [line_id]: { qty, unit_price, off } }, markup_pct }
 */
async function compute(id, opts = {}) {
  const t = await get(id);
  if (!t.active) throw bad('This calculator was deleted');
  const { vars, shown } = resolve(t, opts.inputs || {});
  const markup = opts.markup_pct === undefined || opts.markup_pct === null || opts.markup_pct === '' ? t.markup_pct : Number(opts.markup_pct);
  if (!Number.isFinite(markup) || markup < -50 || markup > 500) throw bad('Markup must be between -50% and 500%');
  const ov = opts.overrides || {};
  const vat = await defaultVat();
  const out = [];
  const menus = new Map();
  for (const l of t.lines.filter(x => x.active)) {
    let raw;
    try { raw = F.evaluate(l.formula, vars); } catch (e) { throw bad(`"${l.label}": ${e.message}`); }
    raw = Math.max(0, Math.round(raw * 1e9) / 1e9);
    const need = raw * (1 + l.waste_pct / 100);
    const units = need / (l.pack_size || 1);
    let qty = l.round_to > 0 ? Math.ceil(units / l.round_to - 1e-9) * l.round_to : units;
    qty = Math.round(qty * 1000) / 1000;
    const o = ov[l.id] || {};
    if (o.qty !== undefined && o.qty !== '' && o.qty !== null) { const q = Number(o.qty); if (!Number.isFinite(q) || q < 0) throw bad(`"${l.label}": enter a quantity`); qty = q; }
    // which product: the one chosen from the line's menu, else the linked one, else the first on the menu
    let choices = null, productId = l.product_id, autoChosen = false;
    if (l.choose_from) {
      if (!menus.has(l.choose_from)) menus.set(l.choose_from, await productMenu(l.choose_from));
      choices = menus.get(l.choose_from);
      if (o.product_id) {
        if (!choices.some(c => c.id === Number(o.product_id)) && Number(o.product_id) !== l.product_id) throw bad(`"${l.label}": choose a product from its list`);
        productId = Number(o.product_id);
      } else if (!productId && choices.length) { productId = choices[0].id; autoChosen = true; }
    }
    // price (VAT included, like the till)
    let p = null, taxRate = vat, basis = null, prod = null;
    if (productId) {
      prod = await db.one(`SELECT p.id, p.name, p.price, p.cost, p.uom, p.type, p.stock_qty, p.active, t.rate, t.price_includes_tax FROM products p LEFT JOIN taxes t ON t.id = p.tax_id WHERE p.id = ?`, [productId]);
      if (prod) {
        taxRate = Number(prod.rate ?? vat);
        const incl = prod.price_includes_tax == null ? 1 : Number(prod.price_includes_tax);
        const priceIncl = incl ? Number(prod.price) : Number(prod.price) * (1 + taxRate / 100);
        if (l.kind === 'material' && t.pricing === 'cost_plus') { p = Number(prod.cost) * (1 + markup / 100) * (1 + taxRate / 100); basis = 'cost'; }
        else { p = l.kind === 'material' ? priceIncl * (1 + markup / 100) : priceIncl; basis = 'price'; }
      }
    }
    if (l.price_formula) { try { p = F.evaluate(l.price_formula, vars); basis = 'formula'; } catch (e) { throw bad(`"${l.label}" price: ${e.message}`); } }
    else if (l.unit_price !== null && !(prod && basis)) { p = l.unit_price * (l.kind === 'material' ? 1 + markup / 100 : 1); basis = 'rate'; }
    if (o.unit_price !== undefined && o.unit_price !== '' && o.unit_price !== null) { const q = Number(o.unit_price); if (!Number.isFinite(q) || q < 0) throw bad(`"${l.label}": enter a price`); p = q; basis = 'typed'; }
    const price = p === null ? null : Math.round(p * 100) / 100;
    const off = !!o.off || qty <= 0;
    const line = {
      line_id: l.id, kind: l.kind, label: l.label, product_id: prod ? prod.id : null, product_name: prod ? prod.name : null, unit: l.unit, uom: prod ? prod.uom : (l.unit || ''),
      raw: Math.round(raw * 1000) / 1000, need: Math.round(need * 1000) / 1000, waste_pct: l.waste_pct, pack_size: l.pack_size, round_to: l.round_to, units: Math.round(units * 1e6) / 1e6,
      qty, unit_price: price, tax_rate: taxRate, basis, choices: choices && choices.length ? choices : null, auto_chosen: autoChosen,
      total: price === null ? 0 : round2(qty * price), off, included: !off, missing_price: !off && (price === null || price === 0), changed: !!(o.qty !== undefined || o.unit_price !== undefined)
    };
    line.chosen = !!o.product_id;
    if (prod && prod.type === 'stock' && !off) { line.stock = Number(prod.stock_qty); line.short = Math.max(0, Math.round((qty - Number(prod.stock_qty)) * 1000) / 1000); }
    if (prod && !prod.active) line.inactive = true;
    out.push(line);
  }
  const inc = out.filter(x => x.included);
  const sum = k => round2(inc.filter(x => x.kind === k).reduce((a, x) => a + x.total, 0));
  const total = round2(inc.reduce((a, x) => a + x.total, 0));
  const vatTotal = round2(inc.reduce((a, x) => a + (x.total - x.total / (1 + x.tax_rate / 100)), 0));
  return { template: { id: t.id, name: t.name, industry: t.industry, pricing: t.pricing, markup_pct: t.markup_pct, notes: t.notes, inputs: t.inputs },
    requirements: shown, markup_pct: markup, lines: out,
    totals: { materials: sum('material'), labour: sum('labour'), other: sum('other'), vat: vatTotal, total },
    missing: inc.filter(x => x.missing_price).map(x => x.label), short: inc.filter(x => x.short > 0).map(x => ({ label: x.product_name || x.label, short: x.short, uom: x.uom })) };
}

// ------------------------------------------------------------------ menus built from the product list
/** price with VAT a customer pays for a product (as at the till) */
const inclPrice = (p, vat) => {
  const rate = Number(p.rate ?? vat);
  return Math.round((p.price_includes_tax == null || Number(p.price_includes_tax) ? Number(p.price) : Number(p.price) * (1 + rate / 100)) * 100) / 100;
};
/**
 * The products a calculator line offers: words that must all be in the name ("paint 20"), or "category: Paint".
 * Cheapest first, so the default is the budget option and the salesperson can go up.
 */
async function productMenu(spec) {
  const s = String(spec || '').trim();
  if (!s) return [];
  const vat = await defaultVat();
  let rows;
  const cat = /^(category|cat)\s*:\s*(.+)$/i.exec(s);
  if (cat) rows = await db.query(`SELECT p.id, p.name, p.price, p.uom, p.stock_qty, p.type, t.rate, t.price_includes_tax FROM products p JOIN categories c ON c.id = p.category_id LEFT JOIN taxes t ON t.id = p.tax_id
      WHERE p.active = 1 AND LOWER(c.name) = LOWER(?) ORDER BY p.price, p.name LIMIT 60`, [cat[2].trim()]);
  else {
    const m = nameWords(s);
    rows = await db.query(`SELECT p.id, p.name, p.price, p.uom, p.stock_qty, p.type, t.rate, t.price_includes_tax FROM products p LEFT JOIN taxes t ON t.id = p.tax_id
      WHERE p.active = 1 AND ${m.sql} ORDER BY p.price, p.name LIMIT 60`, m.args);
  }
  return rows.map(p => ({ id: p.id, name: p.name, price: inclPrice(p, vat), uom: p.uom, stock: p.type === 'stock' ? Number(p.stock_qty) : null }));
}

/** the whole product list as a menu, by category (to add items to a job that no calculator covers) */
async function catalogMenu() {
  const vat = await defaultVat();
  const cats = await db.query('SELECT id, name, color FROM categories WHERE active = 1 ORDER BY sort_order, name');
  const prods = await db.query(`SELECT p.id, p.name, p.sku, p.barcode, p.price, p.uom, p.stock_qty, p.type, p.category_id, t.rate, t.price_includes_tax FROM products p LEFT JOIN taxes t ON t.id = p.tax_id
    WHERE p.active = 1 AND p.price > 0 ORDER BY p.name`);
  const item = p => ({ id: p.id, name: p.name, sku: p.sku || null, price: inclPrice(p, vat), uom: p.uom, stock: p.type === 'stock' ? Number(p.stock_qty) : null });
  const out = cats.map(c => ({ id: c.id, name: c.name, color: c.color, products: prods.filter(p => p.category_id === c.id).map(item) })).filter(c => c.products.length);
  const other = prods.filter(p => !p.category_id || !cats.some(c => c.id === p.category_id));
  if (other.length) out.push({ id: 0, name: 'Other', color: '#64748b', products: other.map(item) });
  return out;
}

// ------------------------------------------------------------------ a job: several calculators and extra items, one quotation
/**
 * parts:  [{ template_id, title, inputs, overrides, markup_pct }]   – e.g. the wall, its plaster and the paint
 * extras: [{ product_id, qty, unit_price }]                         – anything else from the product menu
 * combine: the same product at the same price from different parts becomes one line (8 + 6 bags → 14 bags; when nobody
 *          typed a quantity, the parts' exact needs are added first and rounded once: 3.4 + 5.2 bags → 9, not 4 + 6 = 10)
 */
async function jobCompute(b = {}) {
  const parts = Array.isArray(b.parts) ? b.parts.slice(0, 20) : [];
  const extras = Array.isArray(b.extras) ? b.extras.slice(0, 100) : [];
  if (!parts.length && !extras.length) throw bad('Add a calculation or an item to the job');
  const combine = b.combine !== false && b.combine !== 0;
  const vat = await defaultVat();
  const results = [], rows = [];
  for (const [i, pt] of parts.entries()) {
    const r = await compute(Number(pt.template_id), pt);
    const title = String(pt.title || r.template.name).trim().slice(0, 60) || r.template.name;
    results.push({ index: i, template_id: r.template.id, title, template_name: r.template.name, requirements: r.requirements, totals: r.totals, missing: r.missing, markup_pct: r.markup_pct, lines: r.lines });
    for (const l of r.lines.filter(x => x.included)) rows.push({ ...l, section: title, part: i });
  }
  const extraRows = [];
  for (const [i, x] of extras.entries()) {
    const q = Number(x.qty);
    if (!(q > 0)) continue;
    const p = await db.one(`SELECT p.id, p.name, p.price, p.uom, p.type, p.stock_qty, p.active, t.rate, t.price_includes_tax FROM products p LEFT JOIN taxes t ON t.id = p.tax_id WHERE p.id = ?`, [Number(x.product_id)]);
    if (!p || !p.active) throw bad('One of the extra items is no longer sold – remove it');
    const rate = Number(p.rate ?? vat);
    const price = x.unit_price !== undefined && x.unit_price !== null && x.unit_price !== '' ? Math.round(Number(x.unit_price) * 100) / 100 : inclPrice(p, vat);
    if (!Number.isFinite(price) || price < 0) throw bad(`${p.name}: enter a price`);
    const row = { line_id: null, extra: i, kind: 'material', label: p.name, product_id: p.id, product_name: p.name, uom: p.uom, unit: p.uom, qty: Math.round(q * 1000) / 1000, unit_price: price, tax_rate: rate,
      section: 'Other items', part: null, changed: true, included: true, missing_price: price === 0, stock: p.type === 'stock' ? Number(p.stock_qty) : null };
    extraRows.push(row); rows.push(row);
  }
  // one quotation line per product (when combining), or per part
  const lines = [];
  const many = results.length + (extraRows.length ? 1 : 0) > 1;
  for (const r of rows) {
    const key = combine && r.kind === 'material' && r.product_id ? `${r.product_id}|${r.unit_price}|${r.tax_rate}` : null;
    const hit = key && lines.find(x => x.key === key);
    if (hit) { hit.from.push(r); continue; }
    lines.push({ key, from: [r] });
  }
  const out = lines.map(g => {
    const f = g.from[0];
    let qty;
    if (g.from.length === 1) qty = f.qty;
    else if (g.from.every(x => !x.changed && x.units !== undefined && x.round_to !== undefined)) {
      const units = g.from.reduce((a, x) => a + x.units, 0), rt = Math.max(...g.from.map(x => x.round_to));
      qty = Math.round((rt > 0 ? Math.ceil(units / rt - 1e-9) * rt : units) * 1000) / 1000;
    } else qty = Math.round(g.from.reduce((a, x) => a + x.qty, 0) * 1000) / 1000;
    const sections = [...new Set(g.from.map(x => x.section))];
    const name = f.product_name || f.label;
    const description = (g.from.length > 1 || !many ? name : `${f.section} – ${name}`) + (f.kind !== 'material' && f.unit ? ` (${f.unit})` : '');
    const total = f.unit_price === null ? 0 : round2(qty * f.unit_price);
    const ln = { kind: f.kind, product_id: f.product_id || null, description: description.slice(0, 200), sections, qty, uom: f.uom || f.unit || '', unit_price: f.unit_price, tax_rate: f.tax_rate, total,
      missing_price: f.unit_price === null || f.unit_price === 0, combined: g.from.length > 1, parts_qty: g.from.length > 1 ? g.from.map(x => ({ section: x.section, qty: x.qty })) : null };
    if (f.stock !== undefined && f.stock !== null) { ln.stock = f.stock; ln.short = Math.max(0, Math.round((qty - f.stock) * 1000) / 1000); }
    return ln;
  });
  const sum = k => round2(out.filter(x => x.kind === k).reduce((a, x) => a + x.total, 0));
  const total = round2(out.reduce((a, x) => a + x.total, 0));
  return { parts: results, extras: extraRows, lines: out, combine,
    totals: { materials: sum('material'), labour: sum('labour'), other: sum('other'), vat: round2(out.reduce((a, x) => a + (x.total - x.total / (1 + x.tax_rate / 100)), 0)), total },
    missing: out.filter(x => x.missing_price).map(x => x.description), short: out.filter(x => x.short > 0).map(x => ({ label: x.description, short: x.short, uom: x.uom })) };
}

async function makeJobQuote(user, b = {}) {
  const r = await jobCompute(b);
  if (!r.lines.length) throw bad('Nothing to quote – every line is zero or switched off');
  if (r.missing.length) throw bad(`Set a price for: ${r.missing.join(', ')}`);
  const summary = r.parts.map(p => `${p.title}: ${p.requirements.filter(x => !x.worked).map(x => `${x.label} ${x.text}`).join(', ')}`).join(' | ');
  return createQuote(user, b, {
    notes: summary + (r.extras.length ? ` | plus ${r.extras.length} other item${r.extras.length > 1 ? 's' : ''}` : ''),
    template_id: r.parts.length ? r.parts[0].template_id : null,
    saved: { job: { parts: (b.parts || []).map(p => ({ template_id: Number(p.template_id), title: p.title || null, inputs: p.inputs || {}, overrides: p.overrides || {}, markup_pct: p.markup_pct ?? null })),
      extras: (b.extras || []).map(x => ({ product_id: Number(x.product_id), qty: Number(x.qty), unit_price: x.unit_price ?? null })), combine: r.combine } },
    lines: r.lines.map(x => ({ product_id: x.product_id, description: x.description, qty: x.qty, unit_price: x.unit_price, tax_rate: x.tax_rate, discount_pct: 0 })),
    total: r.totals.total
  });
}

/** the quotation in Sales (prices without VAT, as Sales keeps them) – for one calculation or a whole job */
async function createQuote(user, b, { notes, template_id, saved, lines, total }) {
  let partnerId = Number(b.partner_id) || null;
  const valid = Math.min(Math.max(Number(b.valid_days) || 30, 1), 365);
  return db.tx(async c => {
    if (!partnerId) {
      const name = String(b.customer_name || '').trim().slice(0, 160);
      if (!name) throw bad('Choose the customer, or type a new customer\'s name');
      partnerId = (await c.query('INSERT INTO partners (name, phone, is_customer) VALUES (?, ?, 1)', [name, b.customer_phone ? String(b.customer_phone).slice(0, 40) : null])).insertId;
    } else if (!(await c.one('SELECT id FROM partners WHERE id = ?', [partnerId]))) throw bad('Customer not found');
    const date = today();
    const until = new Date(Date.now() + valid * 86400000).toISOString().slice(0, 10);
    const ins = await c.query(`INSERT INTO sale_orders (partner_id, order_date, valid_until, customer_ref, notes, terms, user_id, calc_template_id, calc_inputs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [partnerId, date, until, b.customer_ref ? String(b.customer_ref).slice(0, 80) : null, `${notes}${b.notes ? `\n${String(b.notes)}` : ''}`.slice(0, 500), b.terms ? String(b.terms).slice(0, 1000) : null,
        user.id, template_id, JSON.stringify(saved)]);
    // calculator quotations keep their prices with VAT, like the till: every line is exactly quantity × price
    await c.query('UPDATE sale_orders SET prices_incl = 1 WHERE id = ?', [ins.insertId]);
    await c.query('UPDATE sale_orders SET quote_number = ? WHERE id = ?', [`Q/${date.slice(0, 4)}/${pad(ins.insertId, 5)}`, ins.insertId]);
    await require('../routes/sales').saveLines(c, ins.insertId, lines, true);
    return { id: ins.insertId, total };
  });
}

/** make a quotation in Sales from one calculation */
async function makeQuote(user, id, b = {}) {
  const r = await compute(id, b);
  const inc = r.lines.filter(x => x.included);
  if (!inc.length) throw bad('Nothing to quote – every line is zero or switched off');
  if (r.missing.length) throw bad(`Set a price for: ${r.missing.join(', ')} (type it in the line, or link a product in the calculator)`);
  const req = r.requirements.filter(x => !x.worked).map(x => `${x.label}: ${x.text}`).join(' · ');
  return createQuote(user, b, {
    notes: `${r.template.name} – ${req}`, template_id: id,
    saved: { inputs: Object.fromEntries(r.requirements.filter(x => !x.worked).map(x => [x.key, x.value])), overrides: b.overrides || {}, markup_pct: r.markup_pct },
    lines: inc.map(x => ({ product_id: x.product_id || null, description: `${x.product_name || x.label}${x.kind !== 'material' && x.unit ? ` (${x.unit})` : ''}`.slice(0, 200),
      qty: x.qty, unit_price: x.unit_price, tax_rate: x.tax_rate, discount_pct: 0 })),
    total: r.totals.total
  });
}
module.exports = { list, get, save, remove, copy, industries, install, fromBom, compute, makeQuote, jobCompute, makeJobQuote, productMenu, catalogMenu, resolve, cleanInputs, cleanLines };
