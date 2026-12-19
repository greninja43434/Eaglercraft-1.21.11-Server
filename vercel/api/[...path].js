// Fixed-address proxy for SleepyPanel.
// The live server and its panel get new tunnel links over time; this function
// reads the current link from the GitHub "status" branch and forwards requests
// to it, so https://<project>.vercel.app always reaches the current live panel.
const REPO = 'greninja43434/Eaglercraft-1.21.11-Server';
const STATUS_TTL_MS = 8000;
// The server publishes its status every 60 s. If the status is older than this,
// the GitHub job has stopped (cancelled, crashed or hit the 6-hour limit).
const STALE_MS = 240000;
let statusCache = { data: null, at: 0 };

function effectiveState(d) {
  if (!d) return 'unknown';
  const state = String(d.state || 'unknown').toLowerCase();
  if (state === 'online' || state === 'starting') {
    const t = Date.parse(d.updated_at || '');
    if (!Number.isNaN(t) && Date.now() - t > STALE_MS) return 'stopped';
  }
  return state;
}

async function fetchStatus() {
  const now = Date.now();
  if (statusCache.data && now - statusCache.at < STATUS_TTL_MS) return statusCache.data;
  let data = null;
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/contents/address.json?ref=status&x=${now}`, {
      headers: { Accept: 'application/vnd.github.raw+json', 'User-Agent': 'sleepy-panel-vercel' },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) data = await res.json();
  } catch (err) { /* try fallback below */ }
  if (!data) {
    try {
      const res = await fetch(`https://raw.githubusercontent.com/${REPO}/status/address.json?x=${now}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) data = await res.json();
    } catch (err) { /* use cached value */ }
  }
  if (data) statusCache = { data, at: now };
  return data || statusCache.data;
}

function statusPayload(d) {
  const state = effectiveState(d);
  return {
    state,
    online: state === 'online' && !!d.online,
    stale: state === 'stopped',
    updated_at: d.updated_at || null,
    fetched_at: new Date().toISOString(),
    java_address: d.java_address || '',
    web_url: d.web_url || '',
    raw_url: d.raw_url || '',
    panel_url: d.panel_url || '',
    run_url: d.run_url || '',
    checks: d.checks || null,
    server: d.server || null,
    runner: d.runner || null,
    note: d.note || '',
  };
}

function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function offlinePage(status, reason) {
  const state = effectiveState(status) || 'unknown';
  const title = state === 'starting' ? 'The server is starting'
    : state === 'stopped' ? 'The server job stopped'
    : 'The live panel is offline right now';
  const hint = state === 'starting'
    ? 'GitHub is booting the server. This page reloads by itself in a few seconds.'
    : state === 'stopped'
      ? 'The GitHub job that runs the server has stopped. A new job starts within a few minutes. This page reloads by itself every 8 seconds.'
      : 'This page reloads by itself every 8 seconds. When the server comes back, the panel opens here.';
  const panel = status && status.panel_url ? `<p>Last live panel link: <a href="${escapeHtml(status.panel_url)}">${escapeHtml(status.panel_url)}</a></p>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SleepyPanel - Eaglercraft 1.21.11</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0d1117;color:#e6edf7;font-family:"Segoe UI",system-ui,sans-serif;text-align:center;padding:24px}
.card{max-width:560px;background:#161d29;border:1px solid #263144;border-radius:16px;padding:30px}h1{margin:0 0 10px;font-size:22px}p{color:#8b9bb4;line-height:1.55;margin:8px 0}a{color:#2dd4bf}
.badge{display:inline-block;padding:3px 10px;border-radius:99px;font-size:11px;font-weight:800;background:rgba(245,158,11,.14);color:#fcd34d;border:1px solid rgba(245,158,11,.35);margin-bottom:14px}</style>
</head><body><div class="card"><div class="badge">${escapeHtml(state.toUpperCase())}</div><h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(reason || hint)}</p>${panel}<p>${escapeHtml(hint)}</p></div>
<script src="/status-bar.js"></script>
<script>setTimeout(function(){ location.reload(); }, 8000);</script>
</body></html>`;
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === 'string') return Buffer.from(req.body);
    return Buffer.from(JSON.stringify(req.body));
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks);
}

async function readText(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
    return res.ok ? await res.text() : null;
  } catch (err) {
    return null;
  }
}

function withBar(html, barJs) {
  if (html.includes('id="vstatus"') || html.includes('/status-bar.js')) return html;
  const tag = barJs ? `<script>${barJs.replace(/<\/script>/gi, '<\\/script>')}</script>` : '<script src="/status-bar.js"></script>';
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${tag}</body>`);
  return html + tag;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  let url;
  try {
    url = new URL(req.url, 'https://eaglercraft-panel.vercel.app');
  } catch (err) {
    res.statusCode = 400;
    return res.end('Bad request');
  }
  // Vercel sends /api/<name> directly to this function. Static files and / are
  // rewritten to single-segment names: root, app.js, style.css, status-bar.js.
  let sub = url.pathname.startsWith('/api/') ? url.pathname.slice(5) : url.pathname.slice(1);
  const isHead = req.method === 'HEAD';

  // ---------------- local routes (work even when the live panel is down)
  if (sub === 'status-bar.js' && req.method === 'GET') {
    const js = await readText('https://raw.githubusercontent.com/' + REPO + '/main/vercel/status-bar.js');
    res.statusCode = js ? 200 : 502;
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=60');
    return res.end(js || '/* status bar unavailable */');
  }
  if (sub === 'status' && req.method === 'GET') {
    const raw = await fetchStatus();
    if (!raw) {
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({ error: 'Could not read server status from GitHub.' }));
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify(statusPayload(raw)));
  }

  // ---------------- proxy to the live panel
  const raw = await fetchStatus();
  const rawState = effectiveState(raw);
  const panel = raw && rawState === 'online' && raw.panel_url ? String(raw.panel_url).replace(/\/+$/, '') : '';
  const wantsHtml = sub === '' || sub === 'root' || sub === 'index';
  if (!panel) {
    if (wantsHtml && (req.method === 'GET' || isHead)) {
      const fallback = offlinePage(raw, raw ? '' : 'Could not read the server status from GitHub yet. Retrying...');
      const js = await readText('https://raw.githubusercontent.com/' + REPO + '/main/vercel/status-bar.js');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(isHead ? '' : fallback.replace('<script src="/status-bar.js"></script>', js ? `<script>${js.replace(/<\/script>/gi, '<\\/script>')}</script>` : '<script src="/status-bar.js"></script>'));
    }
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'The live server panel is offline right now. Wait for the next GitHub run, then try again.' }));
  }

  let upstreamPath;
  if (wantsHtml) upstreamPath = '/';
  else if (sub === 'app.js' || sub === 'style.css') upstreamPath = '/' + sub;
  else upstreamPath = '/api/' + sub; // login -> /api/login, overview -> /api/overview, ...
  const target = panel + upstreamPath + url.search;

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      body = await readBody(req);
    } catch (err) {
      body = undefined;
    }
  }
  const headers = { Accept: req.headers['accept'] || '*/*', 'User-Agent': 'sleepy-panel-vercel' };
  for (const name of ['content-type', 'x-panel-request', 'x-filename', 'cookie']) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }

  let upstream;
  try {
    upstream = await fetch(target, { method: req.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(9000) });
  } catch (err) {
    if (wantsHtml && (req.method === 'GET' || isHead)) {
      const fallback = offlinePage(Object.assign({}, raw, { state: 'online' }), 'The server status says online, but the live panel link does not answer. The link may be changing, or the job just stopped. This page reloads by itself every 8 seconds.');
      const js = await readText('https://raw.githubusercontent.com/' + REPO + '/main/vercel/status-bar.js');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(isHead ? '' : fallback.replace('<script src="/status-bar.js"></script>', js ? `<script>${js.replace(/<\/script>/gi, '<\\/script>')}</script>` : '<script src="/status-bar.js"></script>'));
    }
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'Could not reach the live server panel. Its link may be changing; wait a few seconds and try again.' }));
  }

  const contentType = upstream.headers.get('content-type') || '';
  let buf = Buffer.from(await upstream.arrayBuffer());
  if (wantsHtml && contentType.includes('text/html')) {
    const bar = await readText('https://raw.githubusercontent.com/' + REPO + '/main/vercel/status-bar.js');
    buf = Buffer.from(withBar(buf.toString('utf-8'), bar), 'utf-8');
  }
  res.statusCode = upstream.status;
  for (const name of ['content-type', 'content-disposition', 'x-content-type-options']) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  let cookiesList = [];
  if (typeof upstream.headers.getSetCookie === 'function') cookiesList = upstream.headers.getSetCookie();
  else if (upstream.headers.get('set-cookie')) cookiesList = [upstream.headers.get('set-cookie')];
  if (cookiesList.length) res.setHeader('Set-Cookie', cookiesList);
  res.setHeader('Cache-Control', 'no-store');
  if (isHead) return res.end();
  return res.end(buf);
};

module.exports.config = { api: { bodyParser: false }, maxDuration: 30 };
