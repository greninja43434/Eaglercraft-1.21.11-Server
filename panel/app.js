const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const state = {
  user: null, tab: 'overview', consoleServer: 'paper', path: '', authMode: 'login',
  overviewTimer: null, consoleTimer: null, editorPath: null, uploadDir: null, overview: null
};

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtBytes(n) {
  if (n == null) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = Number(n);
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return v.toFixed(i ? 1 : 0) + ' ' + units[i];
}
function fmtUptime(s) {
  if (s == null) return '—';
  s = Math.max(0, Math.floor(s));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec}s`;
  return `${sec}s`;
}
function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d) ? iso : d.toLocaleString();
}
function toast(msg, bad) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 3500);
}
async function api(path, opts = {}) {
  const headers = { 'X-Panel-Request': '1', ...(opts.headers || {}) };
  if (typeof opts.body === 'string') headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { credentials: 'same-origin', ...opts, headers });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
    err.status = res.status;
    throw err;
  }
  return data;
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied: ' + text);
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Copied: ' + text); } catch (e2) { toast('Copy failed', true); }
    document.body.removeChild(ta);
  }
}

// ------------------------------------------------------------------ auth & shell
function stopTimers() {
  if (state.overviewTimer) clearInterval(state.overviewTimer);
  if (state.consoleTimer) clearInterval(state.consoleTimer);
  state.overviewTimer = null; state.consoleTimer = null;
}
function showAuth(mode) {
  state.authMode = mode || 'login';
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
  $('#tabLogin').classList.toggle('active', state.authMode === 'login');
  $('#tabRegister').classList.toggle('active', state.authMode === 'register');
  $('#authSubmit').textContent = state.authMode === 'login' ? 'Login' : 'Create account';
  $('#authNote').textContent = state.authMode === 'login'
    ? 'Login to your panel account.'
    : 'New accounts are viewers: they can see the panel, console and files, but cannot change anything.';
  $('#authError').classList.add('hidden');
  stopTimers();
}
function showApp() {
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  const admin = state.user.role === 'admin';
  $('#sideUser').innerHTML = `<strong>${esc(state.user.username)}</strong><small>${admin ? 'Administrator' : 'Viewer'}</small>`;
  $('#cmdInput').disabled = !admin;
  $('#cmdSend').disabled = !admin;
  $('#cmdInput').placeholder = admin ? 'Type a Paper console command, for example: say hello' : 'Admin account needed to send commands';
  switchTab(state.tab || 'overview');
  refreshOverview();
  if (state.overviewTimer) clearInterval(state.overviewTimer);
  state.overviewTimer = setInterval(() => { if (state.tab === 'overview') refreshOverview(); }, 3000);
}
async function onAuthSubmit(ev) {
  ev.preventDefault();
  const username = $('#authUser').value.trim(), password = $('#authPass').value;
  $('#authError').classList.add('hidden');
  try {
    const data = await api('/api/' + (state.authMode === 'login' ? 'login' : 'register'), {
      method: 'POST', body: JSON.stringify({ username, password })
    });
    state.user = data.user;
    $('#authPass').value = '';
    if (state.user.role !== 'admin') state.consoleServer = 'paper';
    showApp();
  } catch (e) {
    $('#authError').textContent = e.message;
    $('#authError').classList.remove('hidden');
  }
}
async function logout() {
  try { await api('/api/logout', { method: 'POST', body: '{}' }); } catch (e) { /* ignore */ }
  state.user = null;
  state.path = '';
  showAuth('login');
}

// ------------------------------------------------------------------ tabs
function switchTab(tab) {
  state.tab = tab;
  $$('#tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.view').forEach((v) => v.classList.add('hidden'));
  const view = $('#view-' + tab);
  if (view) view.classList.remove('hidden');
  const titles = {
    overview: ['Overview', 'Server overview and live resources'],
    console: ['Console', 'Live server log and commands'],
    files: ['Files', 'Browse and edit server files'],
    plugins: ['Plugins', 'Plugin jars for Paper and the proxy']
  };
  $('#pageTitle').textContent = titles[tab][0];
  $('#pageSub').textContent = titles[tab][1];
  if (state.consoleTimer) { clearInterval(state.consoleTimer); state.consoleTimer = null; }
  if (tab === 'console') {
    refreshConsole();
    state.consoleTimer = setInterval(refreshConsole, 2500);
  }
  if (tab === 'files') loadFiles(state.path);
  if (tab === 'plugins') loadPlugins();
}

// ------------------------------------------------------------------ overview
function statCard(title, value, sub, percent, color) {
  return `<div class="card stat"><div class="stat-title">${esc(title)}</div><div class="stat-value">${esc(value)}</div>`
    + `<div class="bar"><div class="bar-fill ${color}" style="width:${Math.max(0, Math.min(100, percent || 0))}%"></div></div>`
    + `<div class="stat-sub">${sub}</div></div>`;
}
function renderStats(d) {
  const h = d.host, m = h.memory, disk = h.disk, net = d.network || {};
  const players = net.ok ? `${net.players_online} / ${net.players_max}` : '0 / 500';
  $('#statCards').innerHTML =
    statCard('CPU usage', (h.cpu_percent != null ? h.cpu_percent.toFixed(1) : '0') + '%',
      `${h.cores} vCPU &middot; load ${h.load.map((x) => x.toFixed(2)).join(', ')}`, h.cpu_percent, 'blue') +
    statCard('Memory', `${fmtBytes(m.used)} / ${fmtBytes(m.total)}`,
      `${m.percent}% used &middot; ${fmtBytes(m.available)} free`, m.percent, 'green') +
    statCard('Disk', `${fmtBytes(disk.used)} / ${fmtBytes(disk.total)}`,
      `${disk.percent}% used &middot; ${fmtBytes(disk.free)} free`, disk.percent, 'purple') +
    statCard('Players online', players,
      net.ok ? `MOTD: ${esc(net.motd || '')}` : 'Server ping not ready',
      net.ok && net.players_max ? (100 * net.players_online / net.players_max) : 0, 'orange');
}
function renderSideAddresses(d) {
  const a = d.addresses || {};
  const stateCls = a.state === 'online' ? 'ok' : 'warn';
  $('#sideAddresses').innerHTML = `<span class="pill ${stateCls}">${esc((a.state || 'unknown').toUpperCase())}</span>`
    + (a.java_address ? `<div class="mono small">${esc(a.java_address)}</div>` : '<div class="muted small">Address not ready</div>');
  const rows = [];
  if (a.java_address) {
    rows.push(`<div class="addr-row"><div><div class="addr-label">Java Edition (1.7 - 1.21.11)</div><div class="mono addr-val">${esc(a.java_address)}</div></div><button class="btn small" type="button" data-copy="${esc(a.java_address)}">Copy</button></div>`);
  }
  if (a.web_url) {
    rows.push(`<div class="addr-row"><div><div class="addr-label">Browser Eaglercraft (HTTPS)</div><div class="mono addr-val"><a href="${esc(a.web_url)}" target="_blank" rel="noopener">${esc(a.web_url)}</a></div></div><a class="btn small" href="${esc(a.web_url)}" target="_blank" rel="noopener">Open</a></div>`);
  }
  if (a.panel_url) {
    rows.push(`<div class="addr-row"><div><div class="addr-label">This control panel</div><div class="mono addr-val"><a href="${esc(a.panel_url)}" target="_blank" rel="noopener">${esc(a.panel_url)}</a></div></div><button class="btn small" type="button" data-copy="${esc(a.panel_url)}">Copy</button></div>`);
  }
  $('#addressCard').innerHTML = `<div class="card-head"><h2>Addresses</h2><span class="pill ${stateCls}">${esc((a.state || 'unknown').toUpperCase())}</span></div>`
    + (rows.join('') || '<p class="muted">No address yet. The server is still starting.</p>')
    + `<p class="muted small">Updated: ${esc(fmtTime(a.updated_at))}</p>`;
}
function renderWorld(d) {
  const w = d.world || {}, p = d.plugins || {};
  $('#worldCard').innerHTML = `<div class="card-head"><h2>World &amp; accounts</h2></div><table class="kv"><tbody>`
    + `<tr><td>World name</td><td>${esc(w.name || 'world')}</td></tr>`
    + `<tr><td>World size</td><td>${fmtBytes(w.size_bytes)}</td></tr>`
    + `<tr><td>Paper plugins</td><td>${p.paper != null ? p.paper : '—'} jars</td></tr>`
    + `<tr><td>Proxy plugins</td><td>${p.velocity != null ? p.velocity : '—'} jars</td></tr>`
    + `<tr><td>nLogin database</td><td>${w.nlogin_present ? 'Saved on runner' : 'Not created yet'}${w.nlogin_accounts != null ? ' &middot; ' + w.nlogin_accounts + ' accounts' : ''}</td></tr>`
    + `<tr><td>World saving</td><td>Not saved between restarts yet</td></tr>`
    + `</tbody></table>`;
}
function renderServers(d) {
  const servers = d.servers || [];
  const net = d.network || {};
  $('#serverList').innerHTML = servers.map((s) => `<button type="button" class="server-item ${state.consoleServer === s.console ? 'active' : ''}" data-server="${s.console}"><span class="dot ${s.running ? 'on' : 'off'}"></span><span class="server-item-main"><strong>${esc(s.name)}</strong><small>${esc(s.type)}</small></span></button>`).join('')
    + `<button type="button" class="server-item ${state.consoleServer === 'all' ? 'active' : ''}" data-server="all"><span class="dot ${servers.some((s) => s.running) ? 'on' : 'off'}"></span><span class="server-item-main"><strong>All logs</strong><small>Full stack output</small></span></button>`;
  $('#serverCards').innerHTML = servers.map((s) => `<div class="srv-card"><div class="srv-head"><div><strong>${esc(s.name)}</strong><small>${esc(s.type)}</small></div><span class="pill ${s.running ? 'ok' : 'bad'}">${s.running ? 'Running' : 'Stopped'}</span></div>`
    + `<div class="srv-grid"><div><span>Port</span><b>${esc(s.port)}</b></div><div><span>PID</span><b>${s.pid || '—'}</b></div><div><span>CPU</span><b>${s.cpu_percent != null ? s.cpu_percent.toFixed(1) + '%' : '—'}</b></div><div><span>Memory</span><b>${fmtBytes(s.memory_bytes)}</b></div><div><span>Uptime</span><b>${fmtUptime(s.uptime_seconds)}</b></div><div><span>Players</span><b>${s.console === 'paper' && net.ok ? net.players_online : '—'}</b></div></div>`
    + `<p class="muted small">${esc(s.note || '')}</p><button type="button" class="btn small" data-open-console="${s.console}">Open console</button></div>`).join('');
}
function renderProcesses(d) {
  const procs = d.processes || [];
  $('#procRows').innerHTML = procs.map((p) => `<tr><td><strong>${esc(p.name)}</strong><div class="muted small">${esc(p.role)}</div></td><td>${p.pid}</td><td>${p.cpu_percent.toFixed(1)}%</td><td>${fmtBytes(p.memory_bytes)}</td><td>${p.threads}</td><td>${fmtUptime(p.uptime_seconds)}</td></tr>`).join('')
    || '<tr><td colspan="6" class="muted">No server process found</td></tr>';
}
function renderSpecs(d) {
  const h = d.host;
  const rows = [
    ['Hostname', h.hostname], ['Operating system', h.os], ['Kernel', h.kernel], ['CPU model', h.cpu_model],
    ['CPU cores', h.cores + ' vCPU'], ['Total memory', fmtBytes(h.memory.total)],
    ['Disk', `${fmtBytes(h.disk.total)} (${fmtBytes(h.disk.free)} free)`],
    ['Java', h.java_version || '—'], ['Runner uptime', fmtUptime(h.uptime_seconds)], ['Hosting', h.runner || 'GitHub Actions runner']
  ];
  let html = rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('');
  const runUrl = d.address_json && d.address_json.run_url;
  if (runUrl) html += `<tr><td>Actions run</td><td><a href="${esc(runUrl)}" target="_blank" rel="noopener">Open logs / restart</a></td></tr>`;
  $('#specRows').innerHTML = html;
}
async function refreshOverview() {
  try {
    const d = await api('/api/overview');
    state.overview = d;
    renderSideAddresses(d);
    renderStats(d);
    renderWorld(d);
    renderServers(d);
    renderProcesses(d);
    renderSpecs(d);
    $('#overviewError').classList.add('hidden');
  } catch (e) {
    const el = $('#overviewError');
    el.textContent = 'Could not load overview: ' + e.message;
    el.classList.remove('hidden');
  }
}

// ------------------------------------------------------------------ console
function syncConsoleButtons() {
  $$('#consoleServers .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.cserver === state.consoleServer));
  $$('#serverList .server-item').forEach((b) => b.classList.toggle('active', b.dataset.server === state.consoleServer));
}
async function refreshConsole() {
  try {
    const d = await api('/api/console?server=' + encodeURIComponent(state.consoleServer) + '&lines=400');
    const pre = $('#consoleOut');
    pre.textContent = (d.lines || []).join('\n') || '(no log output yet)';
    if ($('#autoScroll').checked) pre.scrollTop = pre.scrollHeight;
  } catch (e) {
    $('#consoleOut').textContent = 'Could not load console: ' + e.message;
  }
}
async function onCmdSubmit(ev) {
  ev.preventDefault();
  const input = $('#cmdInput');
  const cmd = input.value.trim();
  if (!cmd) return;
  try {
    const d = await api('/api/command', { method: 'POST', body: JSON.stringify({ command: cmd }) });
    input.value = '';
    toast('Command sent' + (d.output ? ': ' + d.output.replace(/\s+/g, ' ').slice(0, 140) : ''));
    setTimeout(refreshConsole, 300);
  } catch (e) {
    toast(e.message, true);
  }
}
// ------------------------------------------------------------------ files
function parentPath(p) {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
}
function renderBreadcrumb() {
  const parts = state.path ? state.path.split('/') : [];
  let acc = '';
  const html = ['<button type="button" class="link" data-dir="">Files</button>'];
  for (const p of parts) {
    acc = acc ? acc + '/' + p : p;
    html.push('<span class="crumb-sep">/</span>', `<button type="button" class="link" data-dir="${esc(acc)}">${esc(p)}</button>`);
  }
  $('#filePath').innerHTML = html.join('');
}
async function loadFiles(path) {
  state.path = path || '';
  const errEl = $('#filesError');
  errEl.classList.add('hidden');
  const admin = state.user.role === 'admin';
  $('#newFileBtn').classList.toggle('hidden', !admin || !state.path);
  $('#newDirBtn').classList.toggle('hidden', !admin || !state.path);
  $('#uploadBtn').classList.toggle('hidden', !admin || !state.path);
  try {
    const d = await api('/api/files?path=' + encodeURIComponent(state.path));
    renderBreadcrumb();
    const rows = [];
    if (state.path) {
      rows.push(`<tr><td><button type="button" class="link" data-dir="${esc(parentPath(state.path))}">.. (up one folder)</button></td><td></td><td></td><td></td></tr>`);
    }
    for (const e of d.entries) {
      const p = (state.path ? state.path + '/' : '') + e.name;
      const nameBtn = e.is_dir
        ? `<button type="button" class="link" data-dir="${esc(p)}">&#128193; ${esc(e.name)}</button>`
        : `<button type="button" class="link" data-file="${esc(p)}">&#128196; ${esc(e.name)}</button>`;
      const dl = e.is_dir ? '' : `<a class="btn tiny" href="/api/file?raw=1&path=${encodeURIComponent(p)}">Download</a> `;
      const del = admin ? `<button class="btn tiny danger" type="button" data-del="${esc(p)}">Delete</button>` : '';
      rows.push(`<tr><td>${nameBtn}</td><td>${e.is_dir ? '—' : fmtBytes(e.size)}</td><td>${esc(fmtTime(e.modified))}</td><td class="right">${dl}${del}</td></tr>`);
    }
    $('#fileRows').innerHTML = rows.join('') || '<tr><td colspan="4" class="muted">Empty folder</td></tr>';
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove('hidden');
    $('#fileRows').innerHTML = '';
  }
}
async function openFile(path) {
  try {
    const d = await api('/api/file?path=' + encodeURIComponent(path));
    if (d.binary) {
      window.location = '/api/file?raw=1&path=' + encodeURIComponent(path);
      return;
    }
    state.editorPath = path;
    $('#editorTitle').textContent = path;
    $('#editorInfo').textContent = `${fmtBytes(d.size)} - ${d.editable ? 'Text file' : 'Read only'}`;
    $('#editorText').value = d.content;
    $('#editorText').readOnly = !d.editable;
    $('#editorSave').classList.toggle('hidden', !d.editable);
    $('#editorModal').classList.remove('hidden');
  } catch (e) {
    toast(e.message, true);
  }
}
function closeEditor() {
  $('#editorModal').classList.add('hidden');
  state.editorPath = null;
}
async function saveEditor() {
  if (!state.editorPath) return;
  try {
    await api('/api/file', { method: 'POST', body: JSON.stringify({ path: state.editorPath, content: $('#editorText').value }) });
    toast('Saved ' + state.editorPath);
    const path = state.editorPath;
    closeEditor();
    if (path.indexOf('server/plugins/') === 0 || path.indexOf('velocity/plugins/') === 0) loadPlugins();
    if (state.tab === 'files') loadFiles(state.path);
  } catch (e) {
    toast(e.message, true);
  }
}
async function deletePath(path) {
  if (!confirm('Delete ' + path + ' ?')) return false;
  try {
    await api('/api/delete', { method: 'POST', body: JSON.stringify({ path, recursive: true }) });
    toast('Deleted ' + path);
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  }
}

// ------------------------------------------------------------------ plugins & uploads
async function loadPlugins() {
  try {
    const d = await api('/api/plugins');
    const admin = state.user.role === 'admin';
    const row = (p) => `<tr><td><strong>${esc(p.name)}</strong></td><td>${fmtBytes(p.size)}</td><td>${esc(fmtTime(p.modified))}</td><td class="right">${admin ? `<a class="btn tiny" href="/api/file?raw=1&path=${encodeURIComponent(p.path)}">Download</a> <button class="btn tiny danger" type="button" data-del-plugin="${esc(p.path)}">Delete</button>` : ''}</td></tr>`;
    $('#paperPlugins').innerHTML = (d.paper || []).map(row).join('') || '<tr><td colspan="4" class="muted">No plugins</td></tr>';
    $('#velocityPlugins').innerHTML = (d.velocity || []).map(row).join('') || '<tr><td colspan="4" class="muted">No plugins</td></tr>';
  } catch (e) {
    toast(e.message, true);
  }
}
async function uploadFileTo(dir, file, overwrite) {
  return api('/api/upload?path=' + encodeURIComponent(dir) + (overwrite ? '&overwrite=1' : ''), {
    method: 'POST', body: file, headers: { 'X-Filename': encodeURIComponent(file.name) }
  });
}
async function handleUpload(dir, file) {
  try {
    await uploadFileTo(dir, file, false);
    toast('Uploaded ' + file.name);
  } catch (e) {
    if (e.status === 409) {
      if (!confirm('A file with that name already exists. Overwrite ' + file.name + '?')) return;
      try {
        await uploadFileTo(dir, file, true);
        toast('Overwritten ' + file.name);
      } catch (e2) {
        toast(e2.message, true);
        return;
      }
    } else {
      toast(e.message, true);
      return;
    }
  }
  if (state.tab === 'plugins') loadPlugins();
  else loadFiles(state.path);
}

// ------------------------------------------------------------------ events
function bindApp() {
  $('#authForm').addEventListener('submit', onAuthSubmit);
  $('#tabLogin').addEventListener('click', () => showAuth('login'));
  $('#tabRegister').addEventListener('click', () => showAuth('register'));
  $('#logoutBtn').addEventListener('click', logout);
  $('#cmdForm').addEventListener('submit', onCmdSubmit);
  $('#editorClose').addEventListener('click', closeEditor);
  $('#editorSave').addEventListener('click', saveEditor);
  $('#autoScroll').addEventListener('change', () => { if ($('#autoScroll').checked) refreshConsole(); });
  $('#consoleServers').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-cserver]');
    if (!btn) return;
    state.consoleServer = btn.dataset.cserver;
    syncConsoleButtons();
    refreshConsole();
  });
  $('#newFileBtn').addEventListener('click', async () => {
    const name = prompt('New file name');
    if (!name) return;
    try {
      await api('/api/file', { method: 'POST', body: JSON.stringify({ path: state.path + '/' + name, content: '' }) });
      toast('File created');
      loadFiles(state.path);
    } catch (e) {
      toast(e.message, true);
    }
  });
  $('#newDirBtn').addEventListener('click', async () => {
    const name = prompt('New folder name');
    if (!name) return;
    try {
      await api('/api/mkdir', { method: 'POST', body: JSON.stringify({ path: state.path + '/' + name }) });
      toast('Folder created');
      loadFiles(state.path);
    } catch (e) {
      toast(e.message, true);
    }
  });
  $('#uploadBtn').addEventListener('click', () => {
    if (!state.path) { toast('Open a folder first', true); return; }
    state.uploadDir = state.path;
    state.uploadToPlugins = false;
    $('#uploadInput').click();
  });
  $('#uploadInput').addEventListener('change', (ev) => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file || !state.uploadDir) return;
    if (state.uploadToPlugins) state.tab = 'plugins';
    handleUpload(state.uploadDir, file);
  });
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-tab],[data-copy],[data-dir],[data-file],[data-del],[data-del-plugin],[data-server],[data-open-console],[data-upload-dir]');
    if (!t) return;
    if (t.dataset.tab) switchTab(t.dataset.tab);
    if (t.dataset.copy !== undefined) copyText(t.dataset.copy);
    if (t.dataset.dir !== undefined) loadFiles(t.dataset.dir);
    if (t.dataset.file) openFile(t.dataset.file);
    if (t.dataset.del) deletePath(t.dataset.del).then((ok) => { if (ok) loadFiles(state.path); });
    if (t.dataset.delPlugin) deletePath(t.dataset.delPlugin).then((ok) => { if (ok) loadPlugins(); });
    if (t.dataset.openConsole) { state.consoleServer = t.dataset.openConsole; syncConsoleButtons(); switchTab('console'); }
    if (t.dataset.server) { state.consoleServer = t.dataset.server; syncConsoleButtons(); switchTab('console'); }
    if (t.dataset.uploadDir) {
      if (state.user.role !== 'admin') { toast('Admin account needed to upload plugins', true); return; }
      state.uploadDir = t.dataset.uploadDir;
      state.uploadToPlugins = true;
      $('#uploadInput').click();
    }
  });
}
async function boot() {
  bindApp();
  try {
    const me = await api('/api/me');
    state.user = me.user;
    showApp();
  } catch (e) {
    showAuth('login');
  }
}
boot();
