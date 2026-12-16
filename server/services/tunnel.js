// Cloudflare Tunnel, built in: puts S-ERP online at https://<your address> (e.g. erp.yourcompany.co.ls) without opening the
// router or buying a certificate. S-ERP downloads `cloudflared`, runs it with the tunnel token from the Cloudflare
// dashboard, watches it and restarts it if it stops. People coming in through the tunnel count as "away from the office"
// (two-step sign-in, remote roles, shorter sessions – Settings → Access & security).
// In Docker the tunnel runs as its own container instead: docker compose --profile tunnel up -d
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const db = require('../db');

const DEFAULTS = { enabled: false, token: '', hostname: '', auto_base_url: true };
const ASSETS = { 'win32-x64': 'cloudflared-windows-amd64.exe', 'win32-ia32': 'cloudflared-windows-386.exe', 'linux-x64': 'cloudflared-linux-amd64', 'linux-arm64': 'cloudflared-linux-arm64', 'linux-arm': 'cloudflared-linux-arm' };
const releases = () => process.env.MALUTI_CLOUDFLARED_URL || 'https://github.com/cloudflare/cloudflared/releases/latest/download/';

let APP = null, child = null, stopping = false, restartTimer = null, backoff = 5000;
const st = { running: false, connected: false, connections: 0, started_at: null, last_error: null, version: null, log: [] };
const inDocker = () => (APP && APP.locals.mode === 'docker') || fs.existsSync('/.dockerenv');

async function settings() { return { ...DEFAULTS, ...((await db.getSetting('tunnel', {})) || {}) }; }
const dir = () => path.join((APP && APP.locals.dataDir) || path.join(require('os').homedir(), '.maluti-erp'), 'cloudflared');
const ownBinary = () => path.join(dir(), process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');

/** cloudflared to use: ours, or one already installed on the computer */
function binary() {
  if (fs.existsSync(ownBinary())) return ownBinary();
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['cloudflared'], { encoding: 'utf8', timeout: 5000 });
  const p = r.status === 0 && String(r.stdout || '').split(/\r?\n/)[0].trim();
  return p || null;
}
function version(bin) { try { const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 8000 }); return (String(r.stdout || r.stderr || '').match(/version\s+([\d.]+)/) || [])[1] || null; } catch (_) { return null; } }

/** what the token says (it is base64 JSON: account, tunnel id, secret) */
function readToken(t) {
  try { const j = JSON.parse(Buffer.from(String(t).trim(), 'base64').toString('utf8')); if (j && j.a && j.t && j.s) return { account: j.a, tunnel_id: j.t }; } catch (_) {}
  return null;
}

async function install() {
  const asset = ASSETS[`${process.platform}-${process.arch}`];
  if (!asset) throw Object.assign(new Error(`No ready-made cloudflared for ${process.platform}/${process.arch} – install it yourself (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) and S-ERP will use it.`), { status: 400 });
  fs.mkdirSync(dir(), { recursive: true });
  const r = await fetch(releases() + asset, { redirect: 'follow', signal: AbortSignal.timeout(180000) }).catch(e => { throw Object.assign(new Error('Could not download cloudflared – check the internet connection (' + e.message + ')'), { status: 400 }); });
  if (!r.ok) throw Object.assign(new Error(`Could not download cloudflared (${r.status})`), { status: 400 });
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 1e6) throw Object.assign(new Error('The download looks incomplete – try again'), { status: 400 });
  const tmp = ownBinary() + '.download'; fs.writeFileSync(tmp, buf); fs.chmodSync(tmp, 0o755);
  if (child) await stop(true);
  fs.renameSync(tmp, ownBinary());
  st.version = version(ownBinary());
  return { installed: true, path: ownBinary(), version: st.version };
}

function logLine(line, token) {
  const clean = String(line).replace(token ? new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : /$^/, '***').replace(/\s+$/, '');
  if (!clean) return;
  st.log.push(clean.slice(0, 300)); if (st.log.length > 60) st.log.shift();
  if (/Registered tunnel connection|Connection [\w-]+ registered/i.test(clean)) { st.connections++; st.connected = true; st.last_error = null; backoff = 5000; onConnected().catch(() => {}); }
  if (/Unregistered tunnel connection|Connection terminated|lost connection/i.test(clean)) { st.connections = Math.max(0, st.connections - 1); if (!st.connections) st.connected = false; }
  if (/\bERR\b|error=|Unauthorized|failed to/i.test(clean)) st.last_error = clean.replace(/^\S+\s+/, '').slice(0, 200);
}

async function onConnected() {
  const s = await settings(); if (!s.hostname || !s.auto_base_url) return;
  const q = (await db.getSetting('qr', {})) || {}; const url = 'https://' + s.hostname;
  if (!q.base_url || q.base_url_auto) await db.setSetting('qr', { ...q, base_url: url, base_url_auto: true });
}

async function start() {
  if (child || inDocker()) return status();
  const s = await settings();
  if (!s.enabled || !s.token) return status();
  const bin = binary(); if (!bin) { st.last_error = 'cloudflared is not installed – press "Install cloudflared"'; return status(); }
  stopping = false; clearTimeout(restartTimer);
  // the token goes in the environment, not the command line (other users of the computer can see command lines)
  child = spawn(bin, ['tunnel', '--no-autoupdate', 'run'], { env: { ...process.env, TUNNEL_TOKEN: s.token }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  Object.assign(st, { running: true, connected: false, connections: 0, started_at: new Date().toISOString(), last_error: null });
  let buf = '';
  const feed = d => { buf += d; const lines = buf.split(/\r?\n/); buf = lines.pop(); lines.forEach(l => logLine(l, s.token)); };
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); child.stdout.on('data', feed); child.stderr.on('data', feed);
  child.on('error', e => { st.last_error = e.message; });
  child.on('exit', code => {
    child = null; Object.assign(st, { running: false, connected: false, connections: 0 });
    if (!stopping) {
      st.last_error = st.last_error || `cloudflared stopped (code ${code})`;
      restartTimer = setTimeout(() => start().catch(() => {}), backoff); backoff = Math.min(backoff * 2, 120000);
      restartTimer.unref && restartTimer.unref();
    }
  });
  return status();
}
function stop(keepState) {
  stopping = true; clearTimeout(restartTimer);
  return new Promise(res => {
    if (!child) return res(status());
    const c = child; const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch (_) {} }, 5000);
    c.once('exit', () => { clearTimeout(t); res(status()); });
    try { c.kill(); } catch (_) { res(status()); }
  });
}
process.once('exit', () => { if (child) try { child.kill(); } catch (_) {} });

async function save(v) {
  const s = await settings();
  if (typeof v.token === 'string' && v.token && v.token !== '********') {
    const t = v.token.trim().replace(/^.*--token\s+/, '').replace(/^.*service install\s+/, '').trim(); // the whole install command may be pasted
    if (!readToken(t)) throw Object.assign(new Error('That is not a Cloudflare tunnel token. In the Cloudflare dashboard open Networks → Tunnels → your tunnel, and copy the token (the long text after --token).'), { status: 400 });
    s.token = t;
  }
  if (typeof v.hostname === 'string') {
    const h = v.hostname.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
    if (h && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)) throw Object.assign(new Error('The public address should look like erp.yourcompany.co.ls'), { status: 400 });
    s.hostname = h;
  }
  if (v.auto_base_url !== undefined) s.auto_base_url = !!v.auto_base_url;
  if (v.enabled !== undefined) s.enabled = !!v.enabled;
  if (s.enabled && !s.token) throw Object.assign(new Error('Paste the tunnel token first'), { status: 400 });
  await db.setSetting('tunnel', s);
  await stop(); if (s.enabled) await start();
  return status();
}

async function status() {
  const s = await settings(); const bin = inDocker() ? null : binary();
  if (bin && !st.version) st.version = version(bin);
  const port = APP && APP.locals.port;
  return { enabled: s.enabled, token_set: !!s.token, tunnel: s.token ? readToken(s.token) : null, hostname: s.hostname, auto_base_url: s.auto_base_url,
    public_url: s.hostname ? 'https://' + s.hostname : null, docker: inDocker(), installed: !!bin, binary: bin, version: st.version, can_install: !!ASSETS[`${process.platform}-${process.arch}`],
    running: st.running, connected: st.connected, connections: st.connections, started_at: st.started_at, last_error: st.last_error, log: st.log.slice(-25),
    local_service: `http://localhost:${port || 8069}`, whatsapp_webhook: s.hostname ? `https://${s.hostname}/api/whatsapp/webhook` : null };
}

/** called once the database is connected */
function boot(app) { APP = app; settings().then(s => { if (s.enabled) return start(); }).catch(e => console.error('[tunnel]', e.message)); }
const setApp = app => { APP = app; };

module.exports = { settings, status, save, start, stop, install, boot, setApp, readToken };
