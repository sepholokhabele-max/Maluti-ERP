// Thuso – the S-ERP assistant. One conversation turn: the person's message in, an answer plus "cards" out
// (buttons to open screens, actions waiting for Confirm, insight lists, step-by-step guides).
// With an AI model connected it reasons with tools over S-ERP's own data; without one it answers from built-in knowledge.
const db = require('../../db');
const auth = require('../../auth');
const M = require('../modules');
const K = require('./knowledge');
const I = require('./insights');
const A = require('./actions');
const R = require('./reports');
const llm = require('./llm');

const NAME = 'Thuso';
const MAX_STEPS = 8;

/* ---------------- tools the model may use ---------------- */
const TOOLS = [
  { name: 'search_help', description: 'Search S-ERP\'s own help: how-to recipes, screens, setup-guide steps and field explanations. Use before explaining how to do something in S-ERP.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'list_screens', description: 'The screens (apps) this person can open, with what each is for.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_setup_guide', description: 'The setup checklist for this business: steps, which are done, why and how. Admins only.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_business_types', description: 'The kinds of business S-ERP supports and the modules each switches on, plus the modules currently on. Use to recommend a setup.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_insights', description: 'What S-ERP has noticed in the figures: sales trend, margin, products below cost, low / dead / expiring stock, overdue debtors and creditors, cash-up differences, refunds, lapsed customers, setup gaps.',
    input_schema: { type: 'object', properties: { area: { type: 'string', enum: ['sales', 'margin', 'stock', 'money', 'cash', 'customers', 'setup'] } } } },
  { name: 'run_report', description: 'Read figures from S-ERP. Reports: ' + Object.entries(R.REPORTS).map(([k, r]) => `${k} (${r.about})`).join('; ') + '. Dates are YYYY-MM-DD; default the last 30 days.',
    input_schema: { type: 'object', properties: { report: { type: 'string', enum: Object.keys(R.REPORTS) }, from: { type: 'string' }, to: { type: 'string' }, search: { type: 'string' }, limit: { type: 'integer' } }, required: ['report'] } },
  { name: 'open_screen', description: 'Show the person a button that opens a screen (route like "#/purchases" from list_screens or search_help).',
    input_schema: { type: 'object', properties: { route: { type: 'string' }, label: { type: 'string' } }, required: ['route', 'label'] } },
  { name: 'propose_action', description: 'Prepare an action for the person to CONFIRM (you never change data directly). They see a preview and press Confirm or Cancel. Actions available to this person are listed in the system prompt.',
    input_schema: { type: 'object', properties: { action: { type: 'string' }, params: { type: 'object' }, reason: { type: 'string' } }, required: ['action'] } },
  { name: 'list_automations', description: 'The jobs this person has scheduled (brief, reminders, re-order drafts) with their last result.', input_schema: { type: 'object', properties: {} } }
];

async function context(user, extra = {}) {
  const mods = (await M.get()).modules;
  const company = (await db.getSetting('company', {})) || {};
  const guide = auth.can(user, 'settings') ? await require('../guide').guide().catch(() => null) : null;
  return { user, mods, company, guide, can: p => auth.can(user, p), screens: extra.screens || [], route: extra.route || '', lang: extra.lang || 'en', token: extra.token, channel: extra.channel || 'web' };
}

function systemPrompt(ctx, s) {
  const types = (M.TYPES.filter(t => (ctx.guide && ctx.guide.types || []).includes(t.key)).map(t => t.name)).join(', ');
  const acts = A.catalogFor(ctx.user, ctx.mods);
  const lang = ctx.lang === 'st' ? 'Answer in Sesotho (Lesotho), simply and clearly; keep S-ERP screen and button names in English as they appear on screen.'
    : ctx.lang === 'both' ? 'Answer in English, then give the same answer in Sesotho underneath.' : 'Answer in plain English.';
  return [
    `You are ${NAME}, the assistant built into S-ERP (Maluti ERP), an ERP and point of sale for businesses in Lesotho made by Smartel Money. Currency is Maloti (M); VAT is 15% unless set otherwise; tax authority is RSL.`,
    `You help ${ctx.user.name} (role: ${ctx.user.role}) at ${ctx.company.name || 'this business'}${types ? ` (${types})` : ''}. Today is ${I.day(0)}.`,
    ctx.channel === 'whatsapp' ? 'You are talking over WhatsApp: keep answers short (under 120 words), no tables, no markdown headings; use *bold* sparingly. Buttons cannot be shown, so name the screen to open.' : `The person is on screen ${ctx.route || '#/'} of S-ERP.`,
    'What you do: (1) explain how to use and navigate S-ERP, step by step, naming the real screens and buttons – use search_help and list_screens rather than guessing, and offer open_screen buttons; (2) help set S-ERP up for the kind of business – recommend business types and modules (get_business_types), walk through the setup guide, and offer to add company details, products and contacts; (3) run everyday jobs through propose_action – re-order drafts, payment reminders, the business brief, scheduling them; (4) give insights from the figures (get_insights, run_report): say what it means for the business and what to do next.',
    'Rules: Never claim you changed anything – changes only happen when the person confirms a proposed action. Only use figures returned by tools; never invent numbers, prices, tax rules or legal facts – when unsure about Lesotho law or tax, say to confirm with RSL or an accountant. You can only do what this person\'s role allows. Keep answers short and practical; use short lists for steps.',
    s.share_figures ? '' : 'The administrator has NOT allowed business figures to be sent to the AI service: do not call get_insights or run_report; point the person to the Insights tab and the Reports screen instead.',
    acts.length ? 'Actions this person may propose (propose_action): ' + JSON.stringify(acts) : 'This person may not run any actions.',
    lang
  ].filter(Boolean).join('\n\n');
}

/** run one tool; returns text for the model and may add cards */
async function runTool(name, input, ctx, s, cards, conversation_id) {
  const share = s.share_figures;
  switch (name) {
    case 'search_help': return K.search(input.query || '', ctx, 8);
    case 'list_screens': return K.screens(ctx).map(x => ({ route: x.href, label: x.label, about: x.about }));
    case 'get_setup_guide': return ctx.guide ? { done: ctx.guide.done, total: ctx.guide.total, types: ctx.guide.types, steps: ctx.guide.steps.map(x => ({ key: x.key, group: x.group, title: x.title, done: x.done, optional: x.optional, manual: x.manual, link: x.link, why: x.why, how: x.how })) } : 'Only administrators (settings permission) see the setup guide.';
    case 'get_business_types': return { current: await M.get(), types: M.TYPES.map(t => ({ key: t.key, name: t.name, examples: t.desc, modules: t.modules })), modules: M.MODULES.map(m => ({ key: m.key, name: m.name, what: m.desc })) };
    case 'get_insights': {
      if (!share) return 'Not allowed: figures are not shared with the AI service.';
      const l = (await I.compute(ctx.user)).filter(i => !input.area || i.area === input.area);
      if (l.length) cards.push({ type: 'insights', items: l.slice(0, 6) });
      return l.map(i => ({ severity: i.severity, title: i.title, detail: i.detail, items: (i.items || []).slice(0, 8), route: i.route, suggested_action: i.action && i.action.key }));
    }
    case 'run_report': {
      if (!share) return 'Not allowed: figures are not shared with the AI service.';
      return R.run(input.report, input, ctx.user);
    }
    case 'open_screen': {
      const route = String(input.route || '').trim();
      if (!/^#\/[\w\-/?=&.]*$/.test(route)) return 'Invalid route';
      if (!cards.some(c => c.type === 'nav' && c.route === route)) cards.push({ type: 'nav', route, label: String(input.label || route).slice(0, 60) });
      return 'Button shown.';
    }
    case 'propose_action': {
      try {
        const p = await A.propose({ action: input.action, params: input.params || {}, user: ctx.user, mods: ctx.mods, conversation_id, token: ctx.token });
        cards.push({ type: 'action', ...p });
        return p.ok ? { status: 'waiting for the person to press Confirm', summary: p.summary, preview: (p.lines || []).slice(0, 15), warnings: p.warnings } : { status: 'not possible', summary: p.summary, warnings: p.warnings };
      } catch (e) { return 'Could not prepare: ' + e.message; }
    }
    case 'list_automations': return (await db.query('SELECT id, title, every, at_time, enabled, last_run_at, last_status, last_result FROM ai_automations WHERE user_id = ?', [ctx.user.id]));
    default: return 'Unknown tool';
  }
}

/* ---------------- conversations ---------------- */
async function ensureConversation(id, user, firstText, channel = 'web') {
  if (id) { const c = await db.one('SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?', [id, user.id]); if (c) return c.id; }
  const ins = await db.query('INSERT INTO ai_conversations (user_id, title, channel) VALUES (?, ?, ?)', [user.id, String(firstText || 'Conversation').replace(/\s+/g, ' ').slice(0, 80), channel]);
  return ins.insertId;
}
async function history(conversation_id, limit = 16) {
  const rows = await db.query('SELECT role, text FROM ai_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?', [conversation_id, limit]);
  const msgs = rows.reverse().filter(r => r.text).map(r => ({ role: r.role, content: r.text }));
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  // the API wants user / assistant turns to alternate
  const out = []; for (const m of msgs) { if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += '\n\n' + m.content; else out.push(m); }
  return out;
}

/**
 * chat({ user, message, conversation_id, screens, route, lang, token, channel }) →
 * { conversation_id, reply, cards, mode: 'ai' | 'offline', note? }
 */
async function chat(opts) {
  const message = String(opts.message || '').trim().slice(0, 4000);
  if (!message) throw Object.assign(new Error('Type a question'), { status: 400 });
  const ctx = await context(opts.user, opts);
  const conversation_id = await ensureConversation(opts.conversation_id, opts.user, message, ctx.channel);
  const past = await history(conversation_id);
  await db.query('INSERT INTO ai_messages (conversation_id, role, text) VALUES (?, ?, ?)', [conversation_id, 'user', message]);
  const s = await llm.settings();
  let out;
  if (llm.ready(s)) {
    try { out = await aiTurn(ctx, s, past, message, conversation_id); }
    catch (e) {
      console.error('[assistant] AI:', e.message);
      out = await offline(ctx, message, conversation_id);
      out.note = e.message + ' – answered from S-ERP\'s built-in help instead.';
    }
  } else out = await offline(ctx, message, conversation_id);
  await db.query('INSERT INTO ai_messages (conversation_id, role, text, cards, mode, tokens_in, tokens_out) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [conversation_id, 'assistant', out.reply, JSON.stringify(out.cards || []), out.mode, out.usage ? out.usage.input_tokens || 0 : 0, out.usage ? out.usage.output_tokens || 0 : 0]);
  await db.query('UPDATE ai_conversations SET updated_at = NOW() WHERE id = ?', [conversation_id]);
  return { conversation_id, ...out };
}

async function aiTurn(ctx, s, past, message, conversation_id) {
  const system = systemPrompt(ctx, s);
  const messages = [...past, { role: 'user', content: message }];
  if (messages.length > 1 && messages[messages.length - 2].role === 'user') { const last = messages.pop(); messages[messages.length - 1].content += '\n\n' + last.content; }
  const tools = TOOLS.filter(t => s.share_figures || !['get_insights', 'run_report'].includes(t.name));
  const cards = [], usage = { input_tokens: 0, output_tokens: 0 };
  let text = '';
  for (let step = 0; step < MAX_STEPS; step++) {
    const r = await llm.complete(s, { system, messages, tools });
    usage.input_tokens += r.usage.input_tokens || r.usage.prompt_tokens || 0; usage.output_tokens += r.usage.output_tokens || r.usage.completion_tokens || 0;
    const said = r.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    if (said) text = said;
    const calls = r.content.filter(b => b.type === 'tool_use');
    if (!calls.length || r.stop_reason !== 'tool_use') break;
    messages.push({ role: 'assistant', content: r.content });
    const results = [];
    for (const c of calls) {
      let res;
      try { res = await runTool(c.name, c.input || {}, ctx, s, cards, conversation_id); } catch (e) { res = 'Error: ' + e.message; }
      results.push({ type: 'tool_result', tool_use_id: c.id, content: typeof res === 'string' ? res : JSON.stringify(res).slice(0, 24000) });
    }
    messages.push({ role: 'user', content: results });
    if (step === MAX_STEPS - 1) text = text || 'I looked at several things but ran out of steps – please ask a narrower question.';
  }
  return { reply: text || 'Done.', cards, mode: 'ai', usage };
}

/* ---------------- offline answers (no AI model, or the internet is down) ---------------- */
const TYPE_WORDS = {
  retail: 'shop supermarket spaza hardware clothing store retail cafe-shop boutique', butchery: 'butcher butchery meat abattoir', restaurant: 'restaurant takeaway take-away fast-food cafe café kitchen canteen',
  bar: 'bar tavern pub shebeen liquor club', wholesale: 'wholesale wholesaler distributor distribution depot cash-and-carry', manufacturing: 'bakery brick bricks furniture factory manufacturing manufacture textile printing',
  services: 'consulting consultant construction it garage repairs repair workshop', hospitality: 'lodge guesthouse guest-house hotel b&b accommodation', education: 'school creche crèche college training',
  health: 'clinic pharmacy surgery dental optometrist vet doctor', transport: 'taxi taxis bus buses trucking truck courier transport', hire: 'hire tents chairs scaffolding party',
  rental: 'rent rental landlord flats property properties letting', security: 'security guards guarding patrol', cleaning: 'cleaning cleaners hygiene gardening', water: 'water-utility borehole water-scheme',
  agriculture: 'farm farming poultry piggery dairy wool mohair crops chickens'
};
function guessTypes(text) {
  const w = new Set(String(text).toLowerCase().replace(/water (utility|scheme|supplier)/g, 'water-utility').replace(/guest house/g, 'guest-house').replace(/fast food/g, 'fast-food').split(/[^a-z&\-éè]+/));
  return Object.entries(TYPE_WORDS).filter(([, ws]) => ws.split(' ').some(x => w.has(x) || w.has(x + 's'))).map(([k]) => k);
}
const T = (ctx, en, st) => ctx.lang === 'st' && st ? st : en;

async function offline(ctx, message, conversation_id) {
  const m = message.toLowerCase(), cards = [], parts = [];
  const tryAct = async (action, params) => {
    try { const p = await A.propose({ action, params, user: ctx.user, mods: ctx.mods, conversation_id, token: ctx.token }); cards.push({ type: 'action', ...p }); return p; } catch (e) { parts.push(e.message); return null; }
  };
  const every = (m.match(/every\s*(day|morning|week|month)|daily|weekly|monthly|automatic/) || [])[0];
  const ev = every ? (/week/.test(every) ? 'week' : /month/.test(every) ? 'month' : 'day') : null;
  const at = (m.match(/\b([01]?\d|2[0-3])[:h]([0-5]\d)\b/) || []);
  const sched = job => ({ job, every: ev, at: at[1] ? `${String(at[1]).padStart(2, '0')}:${at[2]}` : '07:30', weekday: 1, monthday: 1, job_params: {} });

  if (/^(hi|hello|hey|dumela|lumela|helo)\b/.test(m) && m.length < 25) {
    parts.push(T(ctx, `Hello ${ctx.user.name.split(' ')[0]}! I am ${NAME}, your S-ERP assistant. Ask me how to do something, how the business is doing, or to do an everyday job like re-ordering stock or reminding customers who owe.`,
      `Dumela ${ctx.user.name.split(' ')[0]}! Ke ${NAME}, mothusi oa hao oa S-ERP. Mpotse hore na u etsa ntho joang, hore khoebo e tsamaea joang, kapa hore ke etse mosebetsi oa letsatsi le letsatsi.`));
  } else if (/re-?order|low stock|running (low|out)|out of stock|order stock|restock|purchase orders? for/.test(m)) {
    if (ev) await tryAct('schedule', sched('draft_reorder')); else await tryAct('draft_reorder', { cover_days: Number((m.match(/(\d+)\s*days?/) || [])[1]) || 14 });
    parts.push(T(ctx, 'Here is what I would order. Nothing is sent – the orders are drafts you check in Purchasing.', 'Sena ke seo nka se odang. Ha ho letho le romeloang – ke li-draft.'));
  } else if (/remind|overdue|owe[sd]?\b|debtor|arrears|collect/.test(m) && !/how (do|to|can)/.test(m)) {
    const ch = /email/.test(m) && /sms/.test(m) ? 'both' : /email/.test(m) ? 'email' : 'sms';
    if (ev) await tryAct('schedule', { ...sched('send_reminders'), job_params: { channel: ch, min_days: 7 } }); else await tryAct('send_reminders', { channel: ch, min_days: 1 });
    parts.push(T(ctx, 'These customers are overdue. Check the list and confirm to send the reminders.', 'Bareki bana ba sa lefa. Hlahloba ebe u netefatsa.'));
  } else if (/(send|email|sms|whatsapp).*(brief|summary)|(brief|summary).*(email|send|every|daily)/.test(m)) {
    const to = (m.match(/[\w.+-]+@[\w-]+\.[\w.]+/) || [])[0];
    if (ev) await tryAct('schedule', { ...sched('send_brief'), job_params: to ? { to } : {} }); else await tryAct('send_brief', to ? { to } : {});
  } else if (/set ?up|configure|get(ting)? started|start using|first steps|hlophisa|qala|i (run|have|own) a|we (run|have|own) a|my business is/.test(m)) {
    const types = guessTypes(m);
    if (types.length && ctx.can('settings')) {
      parts.push(T(ctx, `It sounds like ${types.map(t => (M.TYPES.find(x => x.key === t) || {}).name).join(' + ')}. I can switch on the right modules:`, 'Ho utloahala eka khoebo ea hau ke ' + types.join(' + ') + '.'));
      await tryAct('set_business_types', { types });
    }
    if (ctx.guide) {
      const next = ctx.guide.steps.filter(x => !x.done && !x.optional).slice(0, 4);
      parts.push(next.length ? T(ctx, `Setup: ${ctx.guide.done} of ${ctx.guide.total} steps done. Next:`, `Ho hlophisa: ${ctx.guide.done} ho ${ctx.guide.total}. E latelang:`) + '\n' + next.map((x, i) => `${i + 1}. **${x.title}** – ${x.how}`).join('\n') : T(ctx, 'All setup steps are done. 🎉', 'Mehato eohle e phethiloe. 🎉'));
      next.slice(0, 3).forEach(x => cards.push({ type: 'nav', route: x.link, label: x.title }));
      if (!types.length && !ctx.guide.types.length) parts.push(T(ctx, 'Tell me what kind of business you run (for example "a butchery with a small shop") and I will suggest the modules.', 'Mpolelle hore na u etsa khoebo ea mofuta ofe.'));
    } else parts.push(T(ctx, 'Setting S-ERP up is done by an administrator (Settings and the Setup guide).', 'Ho hlophisa ho etsoa ke motsamaisi.'));
  } else if (/how('?s| is| are)? (the )?(business|shop|sales|things)|how are we doing|insight|performance|brief|summary|profit|margin|sales (today|this week)|takings|what should i (know|look at|worry)|anything (wrong|important)/.test(m)) {
    const l = await I.compute(ctx.user);
    if (l.length) { parts.push(T(ctx, 'Here is what I see in the figures:', 'Sena ke seo ke se bonang lipalong:')); cards.push({ type: 'insights', items: l.slice(0, 6) }); }
    else parts.push(T(ctx, 'There is not enough activity yet for insights – once sales, stock and invoices are recorded I will tell you what stands out.', 'Ha ho e-so be le lintlha tse lekaneng.'));
  } else if (/what (is|can i do on) this (screen|page)|where am i|this screen/.test(m) && ctx.route) {
    parts.push(K.ABOUT[ctx.route.split('?')[0]] || T(ctx, 'This screen is part of S-ERP; ask me what you want to do here.', 'Mpotse seo u batlang ho se etsa mona.'));
  }
  if (!parts.length && !cards.length) {
    const hits = K.search(message, ctx, 5);
    const how = hits.find(h => h.kind === 'howto');
    if (how) {
      parts.push(`**${how.title}**\n` + how.steps.map((x, i) => `${i + 1}. ${x}`).join('\n'));
      cards.push({ type: 'nav', route: how.route, label: T(ctx, 'Open', 'Bula') + ' ' + (K.screens(ctx).find(x => x.href.split('?')[0] === how.route.split('?')[0]) || { label: how.route.slice(2) }).label });
    }
    const other = hits.filter(h => h !== how).slice(0, how ? 2 : 4);
    for (const h of other) {
      if (h.kind === 'screen') { if (!how) parts.push(`**${h.title}** – ${h.text}`); cards.push({ type: 'nav', route: h.route, label: h.title }); }
      else if (h.kind === 'setup') { parts.push(`**${h.title}** – ${h.text}`); if (h.route) cards.push({ type: 'nav', route: h.route, label: h.title.replace(/^Setup: /, '') }); }
      else if (h.kind === 'field') parts.push(`**${h.title}** – ${h.text}`);
      else if (h.kind === 'howto') cards.push({ type: 'nav', route: h.route, label: h.title });
    }
    if (!hits.length) parts.push(T(ctx, 'I did not find that in S-ERP\'s help. Try other words – for example "how do I receive stock", "set up my bar", "how is business", "remind customers who owe" or "draft orders for low stock".',
      'Ha ke a fumana seo. Leka mantsoe a mang – mohlala "how do I receive stock" kapa "how is business".'));
  }
  const reply = parts.join('\n\n') || (cards.some(c => c.type === 'action') ? T(ctx, 'Please check and confirm:', 'Hlahloba ebe u netefatsa:') : '');
  return { reply, cards: dedupe(cards), mode: 'offline' };
}
const dedupe = cards => { const seen = new Set(); return cards.filter(c => { const k = c.type === 'nav' ? 'nav' + c.route.split('?')[0] + c.label : c.type + (c.id || Math.random()); if (seen.has(k)) return false; seen.add(k); return true; }); };

module.exports = { chat, context, systemPrompt, TOOLS, offline, guessTypes, NAME };
