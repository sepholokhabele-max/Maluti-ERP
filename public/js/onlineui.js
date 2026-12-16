// Settings → Online access: S-ERP on the internet through a Cloudflare Tunnel, and how the browser keeps selling offline.
import { GET, PUT, POST, esc, $, toast, err, dt, confirmBox } from './core.js';

export async function onlineTab(sb) {
  let s;
  const draw = async () => {
    s = await GET('/tunnel');
    const state = s.docker ? ['info', 'Runs as its own container in Docker'] : !s.enabled ? ['', 'Off'] : s.connected ? ['paid', `Online – ${s.connections} connection${s.connections === 1 ? '' : 's'} to Cloudflare`] : s.running ? ['draft', 'Connecting…'] : ['cancelled', 'Not running'];
    sb.innerHTML = `<div class="cols"><div class="card">
      <h3>🌐 Online access with Cloudflare Tunnel</h3>
      <p class="muted" style="margin-top:0">Puts S-ERP on the internet at your own address (e.g. <b>https://erp.yourcompany.co.ls</b>) – for staff working away from the office, the web browser on any device, the customer portal, and WhatsApp. No router changes, no open ports, and the https certificate is handled by Cloudflare. Free for this use.</p>
      <div class="row" style="gap:10px;align-items:center;margin-bottom:10px"><span class="badge badge-${state[0]}">${esc(state[1])}</span>${s.public_url && s.connected ? `<a href="${esc(s.public_url)}" target="_blank" rel="noopener"><b>${esc(s.public_url)}</b> ↗</a>` : ''}</div>
      ${s.docker ? `<div class="th-box">In Docker, put <code>TUNNEL_TOKEN=…</code> in the <code>.env</code> file and start with <code>docker compose --profile tunnel up -d</code>. In Cloudflare, point the public hostname at <code>http://app:8069</code>. Type the address below so S-ERP uses it in links.</div>` : ''}
      <ol class="th-steps">
        <li>Sign in at <a href="https://dash.cloudflare.com" target="_blank" rel="noopener">dash.cloudflare.com</a> (free account). Your domain (e.g. yourcompany.co.ls) must use Cloudflare's name servers.</li>
        <li>Open <b>Zero Trust → Networks → Tunnels → Create a tunnel</b> → type <b>Cloudflared</b>, name it “S-ERP”.</li>
        <li>Copy the install command shown for any system and paste it below – S-ERP takes the token out of it.</li>
        <li>Under <b>Public hostname</b> add e.g. <code>erp</code> . <code>yourcompany.co.ls</code>, type <b>HTTP</b>, URL <code>${esc(s.docker ? 'app:8069' : s.local_service.replace('http://', ''))}</code>.</li>
        <li>Switch it on here. S-ERP downloads cloudflared, starts it now and every time this computer starts.</li>
      </ol>
      <div class="form-grid">
        <label class="field" style="grid-column:span 2"><span>Tunnel token ${s.token_set ? `<small class="muted">(saved – tunnel ${esc((s.tunnel || {}).tunnel_id || '')})</small>` : ''}</span><input id="t_tok" type="password" placeholder="${s.token_set ? '******** – paste a new one to replace' : 'eyJhIjoi…  or the whole install command'}"></label>
        <label class="field"><span>Public address</span><input id="t_host" value="${esc(s.hostname || '')}" placeholder="erp.yourcompany.co.ls"></label>
        <label class="check" style="align-self:end"><input type="checkbox" id="t_auto" ${s.auto_base_url ? 'checked' : ''}> <span>Use it for receipt QR codes and links</span></label>
      </div>
      ${s.docker ? '' : `<div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap">
        <span class="muted" style="font-size:13px">cloudflared: ${s.installed ? `✓ ${esc(s.version || 'installed')} <small>(${esc(s.binary)})</small>` : 'not installed yet'}</span><span class="spacer"></span>
        ${s.can_install ? `<button class="btn" id="t_inst">${s.installed ? '⟳ Update cloudflared' : '⬇ Install cloudflared'}</button>` : ''}
        ${s.enabled ? '<button class="btn" id="t_rst">⟳ Restart</button>' : ''}</div>`}
      <label class="check" style="margin-top:10px"><input type="checkbox" id="t_on" ${s.enabled ? 'checked' : ''} ${s.docker ? 'disabled' : ''}> <b>Online access switched on</b></label>
      <div class="row" style="margin-top:10px"><span class="spacer"></span><button class="btn btn-primary" id="t_save">Save</button></div>
      ${s.last_error ? `<div class="th-warn" style="margin-top:10px">⚠ ${esc(s.last_error)}</div>` : ''}
      ${s.log.length ? `<details style="margin-top:10px"><summary class="muted">cloudflared log</summary><pre class="th-act-l">${esc(s.log.join('\n'))}</pre></details>` : ''}
    </div>
    <div><div class="card"><h3>🔒 Who can come in from outside</h3>
      <p style="margin-top:0">Everyone arriving through the online address counts as <b>away from the office</b>: the rules under <a href="#/settings?tab=access">Access & security</a> apply – two-step sign-in for managers, accountants and auditors, which roles may work remotely, no PIN sign-in, shorter sessions.</p>
      ${s.public_url ? `<p class="muted" style="font-size:13px">WhatsApp webhook: <code>${esc(s.whatsapp_webhook)}</code></p>` : ''}</div>
    <div class="card"><h3>⚡ When the connection drops</h3>
      <ul style="margin:0;padding-left:18px;line-height:1.6">
        <li><b>In the office</b> (on the same network as the S-ERP computer) everything keeps working without internet – only online services wait: My Wallet / Smartel payments, airtime & electricity, RSL e-invoicing, SMS, email, WhatsApp and the AI assistant. They catch up by themselves.</li>
        <li><b>A till in the browser</b> that loses S-ERP keeps selling: quick sales are kept on that device and sent automatically when S-ERP is reachable again – each one only once, at the time it was made. Cash, card and mobile money with a typed reference work offline; tables and bar tabs need the connection.</li>
        <li>Open each till once while connected, so it has its products and prices. Through the online (https) address the app itself also opens with no connection.</li>
      </ul></div></div></div>`;
    $('#t_save').onclick = async () => { try { s = await PUT('/tunnel', { token: $('#t_tok').value, hostname: $('#t_host').value, auto_base_url: $('#t_auto').checked, enabled: $('#t_on').checked }); toast(s.enabled ? 'Saved – starting the tunnel' : 'Saved'); setTimeout(draw, 2500); draw(); } catch (e) { err(e); } };
    const inst = $('#t_inst'); if (inst) inst.onclick = async () => { inst.disabled = true; inst.textContent = 'Downloading… (about 40 MB)'; try { await POST('/tunnel/install'); toast('cloudflared installed'); draw(); } catch (e) { err(e); inst.disabled = false; inst.textContent = '⬇ Install cloudflared'; } };
    const rst = $('#t_rst'); if (rst) rst.onclick = async () => { try { await POST('/tunnel/restart'); toast('Restarting'); setTimeout(draw, 2500); } catch (e) { err(e); } };
  };
  await draw();
  // keep the status fresh while the screen is open
  const t = setInterval(async () => { if (!document.body.contains(sb) || !s || !s.enabled || s.connected) return clearInterval(t); await draw().catch(() => {}); }, 4000);
}
