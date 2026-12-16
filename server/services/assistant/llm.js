// Connection to the AI model. Claude (Anthropic API) by default; any OpenAI-compatible server (a local Ollama / LM Studio
// on the office network, or another provider) also works. Without a model the assistant still answers from S-ERP's own
// knowledge (see agent.js – offline answers).
const db = require('../../db');

const MODELS = [
  { key: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 – recommended' },
  { key: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 – fastest, lowest cost' },
  { key: 'claude-opus-5-5', label: 'Claude Opus 5.5 – most capable, highest cost' }
];
const DEFAULTS = { enabled: true, provider: 'none', api_key: '', model: 'claude-sonnet-5-5', base_url: '', share_figures: true, max_tokens: 1500, daily_log: true, timeout_s: 60 };

async function settings() { return { ...DEFAULTS, ...((await db.getSetting('assistant', {})) || {}) }; }
/** for the screen: the key is never sent back */
async function publicSettings() { const s = await settings(); return { ...s, api_key: '', api_key_set: !!s.api_key, models: MODELS }; }
async function saveSettings(v) {
  const cur = await settings();
  const out = { ...cur };
  for (const k of ['enabled', 'share_figures', 'daily_log']) if (v[k] !== undefined) out[k] = !!v[k];
  if (['anthropic', 'openai', 'none'].includes(v.provider)) out.provider = v.provider;
  if (typeof v.model === 'string' && v.model.trim()) out.model = v.model.trim().slice(0, 80);
  if (typeof v.base_url === 'string') { const u = v.base_url.trim(); if (u && !/^https?:\/\/\S+$/i.test(u)) throw Object.assign(new Error('The server address must start with http:// or https://'), { status: 400 }); out.base_url = u.replace(/\/+$/, ''); }
  if (typeof v.api_key === 'string' && v.api_key && v.api_key !== '********') out.api_key = v.api_key.trim();
  if (v.clear_key) out.api_key = '';
  if (v.max_tokens) out.max_tokens = Math.min(8000, Math.max(300, Number(v.max_tokens) || 1500));
  if (v.timeout_s) out.timeout_s = Math.min(180, Math.max(10, Number(v.timeout_s) || 60));
  await db.setSetting('assistant', out);
  return publicSettings();
}

/** is a model connected? (an OpenAI-compatible local server may need no key) */
const ready = s => s.enabled && ((s.provider === 'anthropic' && s.api_key) || (s.provider === 'openai' && (s.api_key || s.base_url)));

/**
 * One model call. `messages` are in Anthropic form ({role, content: string | blocks}), tools in Anthropic form
 * ({name, description, input_schema}). Returns { content: blocks, stop_reason, usage }.
 */
async function complete(s, { system, messages, tools }) {
  return s.provider === 'openai' ? openai(s, { system, messages, tools }) : anthropic(s, { system, messages, tools });
}

async function post(url, headers, body, s) {
  let r;
  try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout((s.timeout_s || 60) * 1000) }); }
  catch (e) { throw Object.assign(new Error(e.name === 'TimeoutError' ? 'The AI service took too long to answer' : 'Cannot reach the AI service – check the internet connection'), { offline: true }); }
  const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch (_) {}
  if (!r.ok) {
    const m = (j && (j.error && (j.error.message || j.error))) || txt.slice(0, 200);
    const e = new Error(r.status === 401 || r.status === 403 ? 'The AI service refused the API key – check it under Assistant → Settings' : r.status === 429 ? 'The AI service is busy or the usage limit was reached – try again in a minute' : `AI service error ${r.status}: ${m}`);
    e.status = r.status; e.offline = r.status >= 500 || r.status === 429; throw e;
  }
  return j;
}

async function anthropic(s, { system, messages, tools }) {
  const base = s.base_url || process.env.MALUTI_AI_BASE_URL || 'https://api.anthropic.com';
  const j = await post(base + '/v1/messages', { 'x-api-key': s.api_key, 'anthropic-version': '2023-06-01' },
    { model: s.model, max_tokens: s.max_tokens, system, messages, ...(tools && tools.length ? { tools } : {}) }, s);
  return { content: j.content || [], stop_reason: j.stop_reason, usage: j.usage || {} };
}

/** OpenAI-compatible chat completions, translated to and from the Anthropic form used everywhere else */
async function openai(s, { system, messages, tools }) {
  const base = s.base_url || 'https://api.openai.com/v1';
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    if (m.role === 'user') {
      for (const b of m.content) if (b.type === 'tool_result') out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: typeof b.content === 'string' ? b.content : JSON.stringify(b.content) });
      const t = m.content.filter(b => b.type === 'text').map(b => b.text).join('\n'); if (t) out.push({ role: 'user', content: t });
    } else {
      const calls = m.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
      out.push({ role: 'assistant', content: m.content.filter(b => b.type === 'text').map(b => b.text).join('\n') || null, ...(calls.length ? { tool_calls: calls } : {}) });
    }
  }
  const j = await post(base + '/chat/completions', s.api_key ? { Authorization: 'Bearer ' + s.api_key } : {},
    { model: s.model, max_tokens: s.max_tokens, messages: out, ...(tools && tools.length ? { tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) } : {}) }, s);
  const c = (j.choices && j.choices[0] && j.choices[0].message) || {};
  const content = [];
  if (c.content) content.push({ type: 'text', text: c.content });
  for (const t of c.tool_calls || []) { let input = {}; try { input = JSON.parse(t.function.arguments || '{}'); } catch (_) {} content.push({ type: 'tool_use', id: t.id, name: t.function.name, input }); }
  return { content, stop_reason: content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: j.usage || {} };
}

module.exports = { settings, publicSettings, saveSettings, ready, complete, MODELS, DEFAULTS };
