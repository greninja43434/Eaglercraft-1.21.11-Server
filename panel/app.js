const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

const PERM_INFO = [
  ['console_view', 'View console'],
  ['console_command', 'Send console commands'],
  ['server_control', 'Start, stop and restart servers'],
  ['files_view', 'View and download files'],
  ['files_edit', 'Create and edit files'],
  ['files_upload', 'Upload files'],
  ['files_delete', 'Delete files'],
  ['plugins_view', 'View plugins'],
  ['plugins_manage', 'Upload and delete plugins'],
  ['versions_manage', 'Change server version and software']
];

const ICON = {
  cpu: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/></svg>',
  ram: '<svg viewBox="0 0 24 24"><rect x="2" y="7" width="20" height="10" rx="2"/><path d="M6 17v3M10 17v3M14 17v3M18 17v3M6 11h2M11 11h2M16 11h2"/></svg>',
  disk: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>',
  players: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M15 20a5 5 0 0 1 6-4.9"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>'
};

const state = {
  user: null, tab: 'console', consoleServer: 'paper', path: '',
  authMode: 'login', overviewTimer: null, consoleTimer: null, meTimer: null,
  editorPath: null, uploadDir: null, uploadToPlugins: false, overview: null,
  usersData: null, powerBusy: false,
  versionData: null, versionTimer: null, versionSoftware: null, versionVersion: null, versionBusy: false,
  moveSrc: null, movePath: '',
  history: { cpu: [], mem: [], net: [] }
};

const SERVER_META = {
  paper: { name: 'Survival', type: 'Paper 1.21.11', log: 'Paper console' },
  velocity: { name: 'Proxy', type: 'Velocity 3.5.0 + EaglerXServer', log: 'Proxy console' },
  limbo: { name: 'Auth', type: 'NanoLimbo 1.12.0 + nLogin', log: 'Auth console' },
  all: { name: 'All logs', type: 'Supervisor output', log: 'All logs' }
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
window.toast = toast;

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

// ------------------------------------------------------------------ permissions
function can(perm) {
  const u = state.user;
  if (!u) return false;
  if (u.role === 'admin') return true;
  return (u.perms || []).indexOf(perm) !== -1;
}
function allowedTabs() {
  const tabs = [];
  if (can('console_view')) tabs.push('console');
  if (can('files_view')) tabs.push('files');
  if (can('plugins_view')) tabs.push('plugins');
  if (can('versions_manage')) tabs.push('versions');
  if (state.user && state.user.role === 'admin') tabs.push('users');
  return tabs;
}
function isPendingUser() {
  const u = state.user;
  return !!u && u.role !== 'admin' && !(u.perms || []).length;
}

// ------------------------------------------------------------------ auth & shell
function stopTimers() {
  for (const key of ['overviewTimer', 'consoleTimer', 'versionTimer', 'meTimer']) {
    if (state[key]) clearInterval(state[key]);
    state[key] = null;
  }
}
function showAuth(mode) {
  state.authMode = mode || 'login';
  $('#app').classList.add('hidden');
  $('#pending').classList.add('hidden');
  $('#auth').classList.remove('hidden');
  $('#tabLogin').classList.toggle('active', state.authMode === 'login');
  $('#tabRegister').classList.toggle('active', state.authMode === 'register');
  $('#authSubmit').textContent = state.authMode === 'login' ? 'Login' : 'Register';
  $('#authNote').textContent = state.authMode === 'login'
    ? 'Login to your panel account.'
    : 'Register with a username. The admin then gives your username permissions in the Users tab.';
  $('#authError').classList.add('hidden');
  stopTimers();
}
function showPending() {
  stopTimers();
  $('#auth').classList.add('hidden');
  $('#app').classList.add('hidden');
  $('#pending').classList.remove('hidden');
  $('#pendingUser').textContent = state.user ? state.user.username : '';
  state.meTimer = setInterval(syncMe, 8000);
}
function applyUserToUi() {
  const u = state.user;
  const admin = u.role === 'admin';
  $('#sideUser').innerHTML = `<strong>${esc(u.username)}</strong><small>${admin ? 'Administrator' : ((u.perms || []).length + ' permissions')}</small>`;
  const tabs = allowedTabs();
  $$('#nav .pt-nav-item').forEach((b) => b.classList.toggle('hidden', tabs.indexOf(b.dataset.tab) === -1));
  const canCmd = can('console_command');
  $('#cmdInput').disabled = !canCmd;
  $('#cmdSend').disabled = !canCmd;
  $('#cmdInput').placeholder = canCmd ? 'Type a command...' : 'You do not have permission to send commands';
  $$('#view-console [data-power]').forEach((b) => { b.classList.toggle('hidden', !can('server_control')); });
  $('#newFileBtn').classList.toggle('hidden', !can('files_edit') || !state.path);
  $('#newDirBtn').classList.toggle('hidden', !can('files_edit') || !state.path);
  $('#uploadBtn').classList.toggle('hidden', !can('files_upload') || !state.path);
  $('#uploadFolderBtn').classList.toggle('hidden', !can('files_upload') || !state.path);
  const canDelete = can('files_delete') || can('plugins_manage');
  $('#selectAllBtn').classList.toggle('hidden', !canDelete || !state.path);
  $('#deleteSelBtn').classList.toggle('hidden', !canDelete || !state.path);
  $$('[data-upload-dir]').forEach((b) => b.classList.toggle('hidden', !can('plugins_manage')));
  if (tabs.indexOf(state.tab) === -1) state.tab = tabs[0] || 'console';
}
function showApp() {
  if (isPendingUser()) return showPending();
  $('#auth').classList.add('hidden');
  $('#pending').classList.add('hidden');
  $('#app').classList.remove('hidden');
  applyUserToUi();
  switchTab(state.tab || 'console');
  refreshOverview();
  if (state.overviewTimer) clearInterval(state.overviewTimer);
  state.overviewTimer = setInterval(() => { if (!document.hidden) refreshOverview(); }, 4000);
  if (state.meTimer) clearInterval(state.meTimer);
  state.meTimer = setInterval(syncMe, 12000);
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
async function syncMe() {
  try {
    const me = await api('/api/me');
    const before = JSON.stringify(state.user);
    state.user = me.user;
    if (JSON.stringify(state.user) === before) return;
    if (isPendingUser()) return showPending();
    if (!$('#pending').classList.contains('hidden')) return showApp();
    applyUserToUi();
    switchTab(state.tab);
  } catch (e) {
    if (e.status === 401) { state.user = null; showAuth('login'); }
  }
}

// ------------------------------------------------------------------ tabs
function switchTab(tab) {
  const tabs = allowedTabs();
  if (tabs.indexOf(tab) === -1) tab = tabs[0] || 'console';
  state.tab = tab;
  $$('#nav .pt-nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.view').forEach((v) => v.classList.add('hidden'));
  const view = $('#view-' + tab);
  if (view) view.classList.remove('hidden');
  const titles = { console: 'Console', files: 'Files', plugins: 'Plugins', versions: 'Versions', users: 'Users' };
  $('#pageTitle').textContent = titles[tab] || 'Console';
  if (state.consoleTimer) { clearInterval(state.consoleTimer); state.consoleTimer = null; }
  if (state.versionTimer) { clearInterval(state.versionTimer); state.versionTimer = null; }
  if (tab === 'console') {
    refreshConsole();
    state.consoleTimer = setInterval(() => { if (!document.hidden) refreshConsole(); }, 2500);
    refreshOverview();
  }
  if (tab === 'files') loadFiles(state.path);
  if (tab === 'plugins') loadPlugins();
  if (tab === 'versions') {
    loadVersions();
    state.versionTimer = setInterval(() => { if (!document.hidden) loadVersions(); }, 2500);
  }
  if (tab === 'users') loadUsers();
}

// ------------------------------------------------------------------ console view
function selectedServer(d) {
  return ((d && d.servers) || []).find((s) => s.console === state.consoleServer) || null;
}
function sparkline(values, color, max) {
  if (!values.length) return '<span class="muted small">Waiting for data...</span>';
  const w = 260, h = 70, pad = 4;
  const top = max || Math.max(1, ...values);
  const n = values.length;
  const pts = values.map((v, i) => {
    const x = pad + (n === 1 ? (w - 2 * pad) / 2 : i * (w - 2 * pad) / (n - 1));
    const y = h - pad - Math.max(0, Math.min(1, v / top)) * (h - 2 * pad);
    return [x, y];
  });
  const line = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const areaPts = `${pad},${h - pad} ${line} ${pts[n - 1][0].toFixed(1)},${h - pad}`;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polygon points="${areaPts}" fill="${color}" opacity=".18"/><polyline points="${line}" stroke="${color}"/></svg>`;
}
function renderCharts(d) {
  const sel = selectedServer(d);
  const io = d.net_io || {};
  const cpu = d.host.cpu_percent || 0;
  const mem = sel ? (sel.memory_bytes || 0) : 0;
  const net = (io.rx_bps || 0) + (io.tx_bps || 0);
  const hst = state.history;
  hst.cpu.push(cpu); hst.mem.push(mem); hst.net.push(net);
  if (hst.cpu.length > 60) hst.cpu.shift();
  if (hst.mem.length > 60) hst.mem.shift();
  if (hst.net.length > 60) hst.net.shift();
  $('#chartCpu').innerHTML = sparkline(hst.cpu, '#38bdf8', Math.max(100, ...hst.cpu));
  $('#chartMem').innerHTML = sparkline(hst.mem, '#34d399', Math.max((sel && sel.memory_limit_bytes) || 1, ...hst.mem));
  $('#chartNet').innerHTML = sparkline(hst.net, '#c084fc', Math.max(1024, ...hst.net));
  $('#chartCpuVal').textContent = cpu.toFixed(1) + '%';
  $('#chartMemVal').textContent = sel ? fmtBytes(mem) : '—';
  $('#chartNetVal').textContent = io.available ? fmtBytes(net) + '/s' : '—';
}
function renderOverview(d) {
  const h = d.host, disk = h.disk, io = d.net_io || {}, a = d.addresses || {};
  const cores = h.cores || 0;
  $$('#consoleServers [data-cserver]').forEach((btn) => {
    const role = btn.dataset.cserver;
    btn.classList.toggle('active', role === state.consoleServer);
    if (role === 'all') return;
    const srv = (d.servers || []).find((s) => s.console === role) || {};
    const dot = btn.querySelector('[data-srv-dot]');
    const st = btn.querySelector('[data-srv-state]');
    const memEl = btn.querySelector('[data-use-mem]');
    const cpuEl = btn.querySelector('[data-use-cpu]');
    const typeEl = btn.querySelector('[data-srv-type]');
    if (typeEl && srv.type) typeEl.textContent = srv.type;
    const limitLabel = srv.memory_limit_label || fmtBytes(srv.memory_limit_bytes);
    if (dot) dot.classList.toggle('on', !!srv.running);
    if (st) st.textContent = srv.running ? 'Online' : 'Offline';
    if (memEl) memEl.textContent = `${srv.running ? fmtBytes(srv.memory_bytes) : '0 B'} / ${limitLabel}`;
    if (cpuEl) cpuEl.textContent = `CPU ${(srv.running ? (srv.cpu_percent || 0) : 0).toFixed(1)}%`;
  });
  const meta = SERVER_META[state.consoleServer] || SERVER_META.paper;
  const sel = selectedServer(d);
  const allowed = can('server_control');
  $('#selName').textContent = meta.name;
  $('#selType').textContent = (sel && sel.type) ? sel.type : meta.type;
  $('#selDot').classList.toggle('on', !!(sel && sel.running));
  $$('#view-console [data-power]').forEach((btn) => {
    const action = btn.dataset.power;
    btn.classList.toggle('hidden', !allowed || state.consoleServer === 'all');
    if (!sel) { btn.disabled = true; return; }
    btn.disabled = state.powerBusy || (action === 'start' ? !!sel.running : !sel.running);
  });
  $('#sideAddr').textContent = a.java_address || '—';
  $('#sideUptime').textContent = sel && sel.running ? fmtUptime(sel.uptime_seconds) : 'Offline';
  $('#sideCpu').textContent = `${sel && sel.running ? (sel.cpu_percent || 0).toFixed(1) : '0.0'}%`;
  $('#sideCpuSub').textContent = `${cores} vCPU - host ${(h.cpu_percent || 0).toFixed(1)}%`;
  const limit = (sel && sel.memory_limit_bytes) || 0;
  const used = (sel && sel.memory_bytes) || 0;
  $('#sideMem').textContent = `${fmtBytes(used)} / ${sel ? (sel.memory_limit_label || fmtBytes(limit)) : '—'}`;
  $('#sideMemBar').style.width = Math.max(0, Math.min(100, limit ? 100 * used / limit : 0)) + '%';
  $('#sideDisk').textContent = `${fmtBytes(disk.used)} / ${fmtBytes(disk.total)}`;
  $('#sideDiskSub').textContent = `${disk.percent}% used - ${fmtBytes(disk.free)} free`;
  $('#sideNetIn').textContent = io.available ? fmtBytes(io.rx_bps) + '/s' : '—';
  $('#sideNetOut').textContent = io.available ? fmtBytes(io.tx_bps) + '/s' : '—';
  renderCharts(d);
  renderAddresses(d);
  renderWorld(d);
}
function renderSideState(d) {
  const a = d.addresses || {};
  const paper = (d.servers || []).find((s) => s.console === 'paper') || {};
  const live = a.state === 'online' && paper.running;
  const st = String(a.state || (paper.running ? 'online' : 'offline')).toLowerCase();
  $('#sideState').innerHTML = `<span class="dot ${live ? 'on' : ''}"></span> ${live ? 'Online' : (st === 'starting' ? 'Starting' : 'Offline')}`;
  const pill = $('#topState');
  pill.textContent = (live ? 'ONLINE' : st.toUpperCase());
  pill.className = 'state-pill ' + (live ? 'ok' : (st === 'starting' ? 'warn' : 'bad'));
}
function renderAddresses(d) {
  const a = d.addresses || {};
  const stateCls = a.state === 'online' ? 'ok' : 'warn';
  const rows = [];
  if (a.java_address) {
    rows.push(`<div class="addr-row"><div><div class="addr-label">Java Edition (1.7 - 1.21.11)</div><div class="mono addr-val">${esc(a.java_address)}</div></div><button class="btn small" type="button" data-copy="${esc(a.java_address)}">Copy</button></div>`);
  }
  if (a.web_url) {
    const webLabel = /^https:/i.test(a.web_url) ? 'Browser Eaglercraft (HTTPS)' : 'Browser Eaglercraft (same address as Java)'; 
    rows.push(`<div class="addr-row"><div><div class="addr-label">${webLabel}</div><div class="mono addr-val"><a href="${esc(a.web_url)}" target="_blank" rel="noopener">${esc(a.web_url)}</a></div></div><a class="btn small" href="${esc(a.web_url)}" target="_blank" rel="noopener">Open</a></div>`);
  }
  if (a.panel_url) {
    rows.push(`<div class="addr-row"><div><div class="addr-label">Live panel link</div><div class="mono addr-val"><a href="${esc(a.panel_url)}" target="_blank" rel="noopener">${esc(a.panel_url)}</a></div></div><button class="btn small" type="button" data-copy="${esc(a.panel_url)}">Copy</button></div>`);
  }
  $('#addressCard').innerHTML = `<div class="pt-card-head"><h2>Connection</h2><span class="pill ${stateCls}">${esc((a.state || 'unknown').toUpperCase())}</span></div>`
    + (rows.join('') || '<p class="muted">No address yet. The server is still starting.</p>')
    + `<p class="muted small">Updated: ${esc(fmtTime(a.updated_at))}</p>`;
}
function renderWorld(d) {
  const w = d.world || {}, p = d.plugins || {}, h = d.host || {};
  const rows = [
    ['World name', esc(w.name || 'world')],
    ['World size', fmtBytes(w.size_bytes)],
    ['Paper plugins', (p.paper != null ? p.paper : '—') + ' jars'],
    ['Proxy plugins', (p.velocity != null ? p.velocity : '—') + ' jars'],
    ['nLogin database', (w.nlogin_present ? 'Saved on runner' : 'Not created yet') + (w.nlogin_accounts != null ? ' &middot; ' + w.nlogin_accounts + ' accounts' : '')],
    ['World saving', 'Every 5 minutes and on clean stop, restored on the next run'],
    ['Java', esc(h.java_version || '—')],
    ['Runner', esc(h.runner || 'GitHub Actions runner')],
    ['Runner uptime', fmtUptime(h.uptime_seconds)]
  ];
  $('#worldCard').innerHTML = `<div class="pt-card-head"><h2>Server info</h2></div>`
    + `<table class="kv"><tbody>${rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</tbody></table>`;
}
async function refreshOverview() {
  if (!state.user || isPendingUser()) return;
  try {
    const d = await api('/api/overview');
    state.overview = d;
    renderSideState(d);
    renderOverview(d);
    $('#overviewError').classList.add('hidden');
  } catch (e) {
    const el = $('#overviewError');
    el.textContent = 'Could not load server info: ' + e.message;
    el.classList.remove('hidden');
  }
}

// ------------------------------------------------------------------ console log
function syncConsoleButtons() {
  $$('#consoleServers [data-cserver]').forEach((b) => b.classList.toggle('active', b.dataset.cserver === state.consoleServer));
}
function logClass(line) {
  if (/\b(ERROR|SEVERE|FATAL|Exception)\b/.test(line)) return 'l-err';
  if (/\bWARN(ING)?\b/.test(line)) return 'l-warn';
  if (/joined the game|left the game|Done \(|joined the network/.test(line)) return 'l-ok';
  return 'l-info';
}
async function refreshConsole() {
  if (!can('console_view')) return;
  try {
    const d = await api('/api/console?server=' + encodeURIComponent(state.consoleServer) + '&lines=400');
    const meta = SERVER_META[state.consoleServer] || SERVER_META.paper;
    $('#consoleTitle').textContent = meta.log;
    $('#consoleSource').textContent = d.source ? '(' + d.source + ')' : '';
    const pre = $('#consoleOut');
    const lines = d.lines || [];
    pre.innerHTML = lines.length
      ? lines.map((line) => `<span class="${logClass(line)}">${esc(line)}</span>`).join('\n')
      : '<span class="muted">(no log output yet)</span>';
    if ($('#autoScroll').checked) pre.scrollTop = pre.scrollHeight;
  } catch (e) {
    $('#consoleOut').textContent = 'Could not load console: ' + e.message;
  }
}
async function onCmdSubmit(ev) {
  ev.preventDefault();
  if (!can('console_command')) { toast('You do not have permission to send commands', true); return; }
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

async function powerAction(action) {
  if (state.consoleServer === 'all') { toast('Choose Survival, Proxy or Auth first.', true); return; }
  if (!can('server_control')) { toast('You do not have permission to control servers.', true); return; }
  const meta = SERVER_META[state.consoleServer] || { name: state.consoleServer };
  const word = action.charAt(0).toUpperCase() + action.slice(1);
  if (action !== 'start' && !confirm(word + ' the ' + meta.name + ' server?')) return;
  state.powerBusy = true;
  try {
    await api('/api/power', { method: 'POST', body: JSON.stringify({ server: state.consoleServer, action }) });
    toast(word + ' sent for ' + meta.name);
    setTimeout(() => { refreshOverview(); if (state.tab === 'console') refreshConsole(); }, 1200);
    setTimeout(() => { state.powerBusy = false; refreshOverview(); }, 6000);
  } catch (e) {
    state.powerBusy = false;
    toast(e.message, true);
    refreshOverview();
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
function updateFileButtons() {
  const checks = $$('#fileRows [data-check]');
  const chosen = checks.filter((c) => c.checked).length;
  const all = checks.length > 0 && chosen === checks.length;
  const selBtn = $('#selectAllBtn');
  const delBtn = $('#deleteSelBtn');
  selBtn.textContent = all ? 'Clear selection' : 'Select all';
  selBtn.disabled = checks.length === 0;
  delBtn.disabled = chosen === 0;
  delBtn.textContent = chosen ? `Delete (${chosen})` : 'Delete';
}
function toggleSelectAll() {
  const checks = $$('#fileRows [data-check]');
  const all = checks.length > 0 && checks.every((c) => c.checked);
  checks.forEach((c) => { c.checked = !all; });
  updateFileButtons();
}
async function deleteSelected() {
  const paths = $$('#fileRows [data-check]:checked').map((c) => c.dataset.check);
  if (!paths.length) return;
  if (!can('files_delete') && !can('plugins_manage')) { toast('You do not have permission to delete files', true); return; }
  if (!confirm('Delete ' + paths.length + ' selected item' + (paths.length === 1 ? '' : 's') + '?')) return;
  const btn = $('#deleteSelBtn');
  btn.disabled = true;
  let done = 0;
  const failed = [];
  for (const path of paths) {
    try {
      await api('/api/delete', { method: 'POST', body: JSON.stringify({ path, recursive: true }) });
      done++;
    } catch (e) {
      failed.push(path + ': ' + e.message);
    }
  }
  if (failed.length) toast('Deleted ' + done + ', failed ' + failed.length + ' (' + failed[0] + ')', true);
  else toast('Deleted ' + done + ' item' + (done === 1 ? '' : 's'));
  loadFiles(state.path);
}
async function loadFiles(path) {
  state.path = path || '';
  const errEl = $('#filesError');
  errEl.classList.add('hidden');
  applyUserToUi();
  const canDelete = can('files_delete') || can('plugins_manage');
  const canMove = can('files_edit') || can('plugins_manage');
  $('#filesTable').classList.toggle('no-select', !canDelete);
  try {
    const d = await api('/api/files?path=' + encodeURIComponent(state.path));
    renderBreadcrumb();
    const rows = [];
    if (state.path) {
      rows.push(`<tr><td class="sel-col"></td><td><button type="button" class="link" data-dir="${esc(parentPath(state.path))}">&larr; Up one folder</button></td><td></td><td></td><td></td></tr>`);
    }
    for (const e of d.entries) {
      const p = (state.path ? state.path + '/' : '') + e.name;
      const nameBtn = e.is_dir
        ? `<button type="button" class="link" data-dir="${esc(p)}"><span class="file-ico dir">${ICON.folder}</span>${esc(e.name)}</button>`
        : `<button type="button" class="link" data-file="${esc(p)}"><span class="file-ico">${ICON.file}</span>${esc(e.name)}</button>`;
      const move = canMove ? `<button class="btn tiny" type="button" data-move="${esc(p)}">Move</button> ` : '';
      const dl = e.is_dir || !can('files_view') ? '' : `<a class="btn tiny" href="/api/file?raw=1&path=${encodeURIComponent(p)}">Download</a> `;
      const del = (!e.is_dir && can('files_delete')) ? `<button class="btn tiny danger" type="button" data-del="${esc(p)}">Delete</button>` : '';
      const check = `<td class="sel-col"><input type="checkbox" data-check="${esc(p)}" aria-label="Select ${esc(e.name)}"></td>`;
      rows.push(`<tr>${check}<td>${nameBtn}</td><td>${e.is_dir ? '—' : fmtBytes(e.size)}</td><td>${esc(fmtTime(e.modified))}</td><td class="right">${move}${dl}${del}</td></tr>`);
    }
    $('#fileRows').innerHTML = rows.join('') || '<tr><td colspan="5" class="muted">Empty folder</td></tr>';
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove('hidden');
    $('#fileRows').innerHTML = '';
  }
  updateFileButtons();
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

// ------------------------------------------------------------------ move
function renderMoveBreadcrumb() {
  const parts = state.movePath ? state.movePath.split('/') : [];
  let acc = '';
  const html = ['<button type="button" class="link" data-move-dir="">Files</button>'];
  for (const part of parts) {
    acc = acc ? acc + '/' + part : part;
    html.push('<span class="crumb-sep">/</span>', `<button type="button" class="link" data-move-dir="${esc(acc)}">${esc(part)}</button>`);
  }
  $('#movePath').innerHTML = html.join('');
}
function moveBlockReason(dest) {
  const src = state.moveSrc || '';
  if (!src) return 'Choose an item to move.';
  if (dest === parentPath(src)) return 'The item is already in this folder.';
  if (dest === src || dest.startsWith(src + '/')) return 'Pick a folder that is not inside the item.';
  return '';
}
function updateMoveConfirm() {
  const reason = moveBlockReason(state.movePath);
  const btn = $('#moveConfirm');
  btn.disabled = !!reason;
  const name = state.moveSrc ? state.moveSrc.split('/').pop() : 'item';
  $('#moveInfo').textContent = reason || ('Move ' + name + ' to ' + (state.movePath ? state.movePath + '/' : 'Files') + ' ?');
}
async function loadMoveFolders(path) {
  state.movePath = path || '';
  const errEl = $('#moveError');
  errEl.classList.add('hidden');
  try {
    const d = await api('/api/files?path=' + encodeURIComponent(state.movePath));
    const dirs = (d.entries || []).filter((e) => e.is_dir);
    renderMoveBreadcrumb();
    const rows = [];
    if (state.movePath) {
      rows.push(`<tr><td colspan="2"><button type="button" class="link" data-move-dir="${esc(parentPath(state.movePath))}">&larr; Up one folder</button></td></tr>`);
    }
    for (const e of dirs) {
      const p = (state.movePath ? state.movePath + '/' : '') + e.name;
      rows.push(`<tr><td><button type="button" class="link" data-move-dir="${esc(p)}"><span class="file-ico dir">${ICON.folder}</span>${esc(e.name)}</button></td><td class="right"><button class="btn tiny" type="button" data-move-here="${esc(p)}">Move here</button></td></tr>`);
    }
    $('#moveRows').innerHTML = rows.join('') || '<tr><td colspan="2" class="muted">No subfolders here. Use Move here to pick this folder.</td></tr>';
    updateMoveConfirm();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove('hidden');
  }
}
async function openMove(path) {
  state.moveSrc = path;
  state.movePath = state.path;
  $('#moveTitle').textContent = 'Move ' + path.split('/').pop();
  $('#moveError').classList.add('hidden');
  $('#moveModal').classList.remove('hidden');
  await loadMoveFolders(state.path);
}
async function confirmMove(dest) {
  const target = dest !== undefined ? dest : state.movePath;
  const reason = moveBlockReason(target);
  if (reason) { toast(reason, true); return; }
  const errEl = $('#moveError');
  errEl.classList.add('hidden');
  try {
    const r = await api('/api/move', { method: 'POST', body: JSON.stringify({ path: state.moveSrc, dest: target }) });
    $('#moveModal').classList.add('hidden');
    toast('Moved to ' + r.dest);
    loadFiles(state.path);
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove('hidden');
  }
}

// ------------------------------------------------------------------ plugins & uploads
async function loadPlugins() {
  if (!can('plugins_view')) return;
  try {
    const d = await api('/api/plugins');
    const manage = can('plugins_manage');
    const row = (p) => `<tr><td><strong>${esc(p.name)}</strong></td><td>${fmtBytes(p.size)}</td><td>${esc(fmtTime(p.modified))}</td><td class="right"><a class="btn tiny" href="/api/file?raw=1&path=${encodeURIComponent(p.path)}">Download</a>${manage ? ` <button class="btn tiny danger" type="button" data-del-plugin="${esc(p.path)}">Delete</button>` : ''}</td></tr>`;
    $('#paperPlugins').innerHTML = (d.paper || []).map(row).join('') || '<tr><td colspan="4" class="muted">No plugins</td></tr>';
    $('#velocityPlugins').innerHTML = (d.velocity || []).map(row).join('') || '<tr><td colspan="4" class="muted">No plugins</td></tr>';
  } catch (e) {
    toast(e.message, true);
  }
}
async function uploadLargeFile(dir, file, overwrite, onProgress) {
  const chunkSize = 2 * 1024 * 1024;
  const total = Math.max(1, Math.ceil(file.size / chunkSize));
  const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const base = '/api/upload-chunk?path=' + encodeURIComponent(dir)
    + '&id=' + encodeURIComponent(id) + '&total=' + total
    + '&filename=' + encodeURIComponent(file.name) + '&overwrite=' + (overwrite ? '1' : '0');
  for (let i = 0; i < total; i++) {
    const blob = file.slice(i * chunkSize, Math.min(file.size, (i + 1) * chunkSize));
    const res = await fetch(base + '&index=' + i, {
      method: 'POST', credentials: 'same-origin', body: blob,
      headers: { 'X-Panel-Request': '1', 'Content-Type': 'application/octet-stream' }
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      const err = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
      err.status = res.status;
      throw err;
    }
    if (onProgress) onProgress((i + 1) / total);
  }
  const finish = '/api/upload-finish?path=' + encodeURIComponent(dir)
    + '&id=' + encodeURIComponent(id) + '&total=' + total
    + '&filename=' + encodeURIComponent(file.name) + '&overwrite=' + (overwrite ? '1' : '0');
  return api(finish, { method: 'POST', body: '' });
}
async function uploadFileTo(dir, file, overwrite, onProgress) {
  if (file.size > 2 * 1024 * 1024) return uploadLargeFile(dir, file, overwrite, onProgress);
  return api('/api/upload?path=' + encodeURIComponent(dir) + (overwrite ? '&overwrite=1' : ''), {
    method: 'POST', body: file, headers: { 'X-Filename': encodeURIComponent(file.name) }
  });
}
async function ensureUploadFolder(path, made) {
  if (made.has(path)) return;
  try {
    await api('/api/mkdir', { method: 'POST', body: JSON.stringify({ path }) });
  } catch (e) {
    if (e.status !== 409) throw e;
  }
  made.add(path);
}
async function handleFolderUpload(dir, files) {
  const list = files.map((f) => ({ file: f, rel: (f.webkitRelativePath || f.name).replace(/\\/g, '/') }));
  const total = list.length;
  const made = new Set();
  let overwriteAll = false;
  let askedOverwrite = false;
  let done = 0;
  try {
    for (let i = 0; i < total; i++) {
      const { file, rel } = list[i];
      const parts = rel.split('/').filter(Boolean);
      const fileName = parts.pop();
      if (!fileName) continue;
      let targetDir = dir;
      for (const part of parts) {
        targetDir += '/' + part;
        await ensureUploadFolder(targetDir, made);
      }
      toast('Uploading folder: ' + (i + 1) + '/' + total + ' ' + fileName);
      try {
        await uploadFileTo(targetDir, file, overwriteAll, null);
      } catch (e) {
        if (e.status !== 409) throw e;
        if (!askedOverwrite) {
          askedOverwrite = true;
          overwriteAll = confirm('Some files in this folder already exist. Overwrite them?');
        }
        if (!overwriteAll) { toast('Folder upload stopped', true); break; }
        await uploadFileTo(targetDir, file, true, null);
      }
      done++;
    }
    if (done > 0) toast('Uploaded folder: ' + done + ' file' + (done === 1 ? '' : 's'));
  } catch (e) {
    toast('Folder upload failed after ' + done + ' files: ' + e.message, true);
  }
  if (state.tab === 'plugins') loadPlugins();
  else loadFiles(state.path);
}
async function handleUpload(dir, file) {
  const big = file.size > 2 * 1024 * 1024;
  const onProgress = big ? (p) => toast('Uploading ' + file.name + ' ' + Math.round(p * 100) + '%') : null;
  try {
    await uploadFileTo(dir, file, false, onProgress);
    toast('Uploaded ' + file.name);
  } catch (e) {
    if (e.status === 409) {
      if (!confirm('A file with that name already exists. Overwrite ' + file.name + '?')) return;
      try {
        await uploadFileTo(dir, file, true, onProgress);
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

// ------------------------------------------------------------------ users & permissions (admin)
async function loadUsers() {
  if (!state.user || state.user.role !== 'admin') return;
  $('#usersError').classList.add('hidden');
  try {
    const d = await api('/api/users');
    state.usersData = d;
    renderUsers();
  } catch (e) {
    const el = $('#usersError');
    el.textContent = e.message;
    el.classList.remove('hidden');
    $('#userRows').innerHTML = '';
  }
}
function renderUsers() {
  const d = state.usersData;
  if (!d) return;
  const rows = d.users.map((u) => {
    const admin = u.role === 'admin';
    const perms = admin ? d.all_perms : (u.perms || []);
    const status = admin ? '<span class="pill ok">Admin</span>'
      : (perms.length ? '<span class="pill ok">Active</span>' : '<span class="pill warn">No permissions</span>');
    const checks = PERM_INFO.map(([key, label]) => {
      const on = perms.indexOf(key) !== -1;
      return `<label class="perm-item ${admin ? 'disabled' : ''}"><input type="checkbox" data-perm-user="${esc(u.username)}" data-perm="${key}" ${on ? 'checked' : ''} ${admin ? 'disabled' : ''}>${esc(label)}</label>`;
    }).join('');
    const del = admin ? '' : `<button class="btn tiny danger" type="button" data-del-user="${esc(u.username)}">Delete</button>`;
    return `<tr><td><strong>${esc(u.username)}</strong><div class="muted small">${esc(fmtTime(u.created))}</div></td>`
      + `<td>${status}</td><td><div class="perm-grid">${checks}</div></td><td class="right">${del}</td></tr>`;
  }).join('');
  $('#userRows').innerHTML = rows || '<tr><td colspan="4" class="muted">No users yet</td></tr>';
}
function renderAddUserPerms() {
  const el = $('#addUserPerms');
  if (!el || el.dataset.ready === '1') return;
  el.innerHTML = PERM_INFO.map(([key, label]) =>
    `<label class="perm-item"><input type="checkbox" data-new-perm="${key}">${esc(label)}</label>`).join('');
  el.dataset.ready = '1';
}
async function addUser(ev) {
  ev.preventDefault();
  const username = $('#addUserName').value.trim();
  const password = $('#addUserPass').value;
  const perms = $$('#addUserPerms input[data-new-perm]:checked').map((c) => c.dataset.newPerm);
  const errEl = $('#addUserError');
  const btn = $('#addUserBtn');
  errEl.classList.add('hidden');
  btn.disabled = true;
  try {
    const r = await api('/api/usercreate', { method: 'POST', body: JSON.stringify({ username, password, perms }) });
    toast('Added user ' + r.username);
    $('#addUserName').value = '';
    $('#addUserPass').value = '';
    $$('#addUserPerms input[data-new-perm]').forEach((c) => { c.checked = false; });
    await loadUsers();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}
async function saveUserPerms(username, perms) {
  try {
    const r = await api('/api/userperms', { method: 'POST', body: JSON.stringify({ username, perms }) });
    const u = state.usersData.users.find((x) => x.username.toLowerCase() === r.username.toLowerCase());
    if (u) u.perms = r.perms;
    renderUsers();
    toast('Saved permissions for ' + r.username);
  } catch (e) {
    toast(e.message, true);
    loadUsers();
  }
}
async function deleteUser(username) {
  if (!confirm('Delete panel user ' + username + ' ?')) return;
  try {
    await api('/api/userdelete', { method: 'POST', body: JSON.stringify({ username }) });
    toast('Deleted user ' + username);
    loadUsers();
  } catch (e) {
    toast(e.message, true);
  }
}

// ------------------------------------------------------------------ versions
function initVersionServers() {
  const d = state.versionData;
  if (!d) return;
  const sel = $('#verServer');
  if (sel.dataset.ready === '1') return;
  sel.innerHTML = (d.servers || []).map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${s.changeable ? '' : ' (fixed)'}</option>`).join('');
  sel.value = 'paper';
  sel.dataset.ready = '1';
}
function renderVersionControls() {
  const d = state.versionData;
  if (!d) return;
  const softwareList = d.software || [];
  const serverId = $('#verServer').value || 'paper';
  const srv = (d.servers || []).find((s) => s.id === serverId) || { changeable: serverId === 'paper' };
  const softwareEl = $('#verSoftware');
  const versionEl = $('#verVersion');
  const softwareSig = softwareList.map((s) => s.id).join(',');
  if (softwareEl.dataset.sig !== softwareSig) {
    softwareEl.innerHTML = softwareList.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    softwareEl.dataset.sig = softwareSig;
  }
  if (!state.versionSoftware || !softwareList.some((s) => s.id === state.versionSoftware)) {
    state.versionSoftware = (d.current && d.current.software) || (softwareList[0] && softwareList[0].id) || 'paper';
  }
  softwareEl.value = state.versionSoftware;
  const versions = (d.versions && d.versions[state.versionSoftware]) || [];
  const versionSig = state.versionSoftware + ':' + versions.join(',');
  if (versionEl.dataset.sig !== versionSig) {
    versionEl.innerHTML = versions.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    versionEl.dataset.sig = versionSig;
  }
  if (!state.versionVersion || versions.indexOf(state.versionVersion) === -1) {
    state.versionVersion = (d.current && d.current.version && versions.indexOf(d.current.version) !== -1)
      ? d.current.version : (versions[0] || '');
  }
  versionEl.value = state.versionVersion;
  const meta = softwareList.find((s) => s.id === state.versionSoftware) || {};
  $('#verNote').textContent = (srv && srv.note ? srv.note + ' ' : '') + (meta.note || '');
  const cur = d.current || {};
  $('#verCurrent').textContent = 'Current Survival software: ' + (cur.display || '—');
  $('#verDeleteList').innerHTML = (d.delete_items || []).map((x) => `<li>${esc(x)}</li>`).join('');
  $('#verKeepList').innerHTML = (d.keep_items || []).map((x) => `<li>${esc(x)}</li>`).join('');
  const job = d.job || { status: 'idle' };
  const busy = job.status === 'running' || state.versionBusy;
  const changeable = !!(srv && srv.changeable);
  softwareEl.disabled = busy || !changeable;
  versionEl.disabled = busy || !changeable;
  const btn = $('#verInstall');
  btn.disabled = busy || !changeable || !state.versionSoftware || !state.versionVersion;
  const chosenMeta = softwareList.find((s) => s.id === state.versionSoftware) || { name: state.versionSoftware };
  btn.textContent = busy ? 'Installing...' : ('Install ' + chosenMeta.name + ' ' + state.versionVersion);
  const jobEl = $('#verJob');
  if (job.status && job.status !== 'idle') {
    jobEl.className = 'ver-job ' + esc(job.status);
    jobEl.innerHTML = `<strong>${esc(String(job.status).toUpperCase())}</strong> <span>${esc(job.message || job.step || '')}</span>`;
  } else {
    jobEl.className = 'ver-job hidden';
    jobEl.textContent = '';
  }
}
async function loadVersions() {
  if (!can('versions_manage')) return;
  const errEl = $('#verError');
  errEl.classList.add('hidden');
  try {
    const d = await api('/api/version');
    state.versionData = d;
    initVersionServers();
    renderVersionControls();
  } catch (e) {
    errEl.textContent = 'Could not load versions: ' + e.message;
    errEl.classList.remove('hidden');
  }
}
async function pollVersionJob() {
  try {
    for (let i = 0; i < 90; i++) {
      await new Promise((res) => setTimeout(res, 1500));
      if (state.tab !== 'versions') break;
      const d = await api('/api/version');
      state.versionData = d;
      renderVersionControls();
      const job = d.job || {};
      if (job.status !== 'running') {
        state.versionBusy = false;
        if (job.status === 'done') toast(job.message || 'Version installed');
        else if (job.status === 'failed') toast(job.message || 'Version install failed', true);
        renderVersionControls();
        refreshOverview();
        break;
      }
    }
  } catch (e) {
    toast(e.message, true);
  } finally {
    state.versionBusy = false;
    renderVersionControls();
  }
}
async function installVersion() {
  if (!can('versions_manage')) { toast('You do not have permission to change the server version', true); return; }
  const d = state.versionData;
  if (!d || state.versionBusy) return;
  const serverId = $('#verServer').value || 'paper';
  const srv = (d.servers || []).find((s) => s.id === serverId) || {};
  if (!srv.changeable) { toast('Only the Survival server can change version', true); return; }
  const software = state.versionSoftware, version = state.versionVersion;
  const meta = (d.software || []).find((s) => s.id === software) || { name: software };
  if (!software || !version) return;
  const text = 'Install ' + meta.name + ' ' + version + ' on the Survival server?\n\n'
    + 'This stops the Survival server and deletes:\n- server/plugins\n- server/logs\n- server/versions\n- world folders\n- server/bukkit.yml\n- server/server.jar\n\n'
    + 'It keeps the server/config folder and server/server.properties.\nPlayers will be disconnected.';
  if (!confirm(text)) return;
  state.versionBusy = true;
  renderVersionControls();
  try {
    const r = await api('/api/version-swap', { method: 'POST', body: JSON.stringify({ server: 'paper', software, version }) });
    if (r.job) {
      state.versionData.job = r.job;
      renderVersionControls();
    }
    toast('Install started: ' + meta.name + ' ' + version);
    pollVersionJob();
  } catch (e) {
    state.versionBusy = false;
    toast(e.message, true);
    renderVersionControls();
  }
}

// ------------------------------------------------------------------ events
function bindApp() {
  $('#authForm').addEventListener('submit', onAuthSubmit);
  $('#tabLogin').addEventListener('click', () => showAuth('login'));
  $('#tabRegister').addEventListener('click', () => showAuth('register'));
  $('#pendingRefresh').addEventListener('click', async () => {
    await syncMe();
    if (!isPendingUser() && state.user) showApp();
    else toast('Still no permissions yet', true);
  });
  $('#pendingLogout').addEventListener('click', logout);
  $('#logoutBtn').addEventListener('click', logout);
  $('#cmdForm').addEventListener('submit', onCmdSubmit);
  $('#editorClose').addEventListener('click', closeEditor);
  $('#editorSave').addEventListener('click', saveEditor);
  $('#usersRefresh').addEventListener('click', loadUsers);
  renderAddUserPerms();
  $('#addUserForm').addEventListener('submit', addUser);
  $('#autoScroll').addEventListener('change', () => { if ($('#autoScroll').checked) refreshConsole(); });
  $('#consoleServers').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-cserver]');
    if (!btn) return;
    state.consoleServer = btn.dataset.cserver;
    syncConsoleButtons();
    refreshConsole();
    if (state.overview) renderOverview(state.overview);
  });
  $('#view-console').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-power]');
    if (btn && !btn.disabled) powerAction(btn.dataset.power);
  });
  $('#newFileBtn').addEventListener('click', async () => {
    if (!can('files_edit')) { toast('You do not have permission to create files', true); return; }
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
    if (!can('files_edit')) { toast('You do not have permission to create folders', true); return; }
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
    if (!can('files_upload')) { toast('You do not have permission to upload files', true); return; }
    if (!state.path) { toast('Open a folder first', true); return; }
    state.uploadDir = state.path;
    state.uploadToPlugins = false;
    $('#uploadInput').click();
  });
  $('#uploadInput').addEventListener('change', (ev) => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file || !state.uploadDir) return;
    handleUpload(state.uploadDir, file);
  });
  $('#uploadFolderBtn').addEventListener('click', () => {
    if (!can('files_upload')) { toast('You do not have permission to upload files', true); return; }
    if (!state.path) { toast('Open a folder first', true); return; }
    state.uploadDir = state.path;
    state.uploadToPlugins = false;
    $('#uploadFolderInput').click();
  });
  $('#uploadFolderInput').addEventListener('change', (ev) => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    if (!files.length || !state.uploadDir) return;
    handleFolderUpload(state.uploadDir, files);
  });
  $('#selectAllBtn').addEventListener('click', toggleSelectAll);
  $('#deleteSelBtn').addEventListener('click', deleteSelected);
  $('#verRefresh').addEventListener('click', loadVersions);
  $('#verServer').addEventListener('change', renderVersionControls);
  $('#verSoftware').addEventListener('change', () => {
    state.versionSoftware = $('#verSoftware').value;
    state.versionVersion = null;
    renderVersionControls();
  });
  $('#verVersion').addEventListener('change', () => {
    state.versionVersion = $('#verVersion').value;
    renderVersionControls();
  });
  $('#verInstall').addEventListener('click', installVersion);
  $('#moveClose').addEventListener('click', () => { $('#moveModal').classList.add('hidden'); });
  $('#moveConfirm').addEventListener('click', () => confirmMove());
  document.addEventListener('change', (ev) => {
    const check = ev.target.closest ? ev.target.closest('[data-check]') : null;
    if (check) { updateFileButtons(); return; }
    const cb = ev.target.closest ? ev.target.closest('[data-perm-user]') : null;
    if (!cb) return;
    const username = cb.dataset.permUser;
    const row = cb.closest('tr');
    const perms = Array.from(row.querySelectorAll('[data-perm]:checked')).map((x) => x.dataset.perm);
    saveUserPerms(username, perms);
  });
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-tab],[data-copy],[data-dir],[data-file],[data-del],[data-move],[data-move-dir],[data-move-here],[data-del-plugin],[data-del-user],[data-upload-dir]');
    if (!t) return;
    if (t.dataset.tab) switchTab(t.dataset.tab);
    if (t.dataset.copy !== undefined) copyText(t.dataset.copy);
    if (t.dataset.dir !== undefined) loadFiles(t.dataset.dir);
    if (t.dataset.file) openFile(t.dataset.file);
    if (t.dataset.move) openMove(t.dataset.move);
    if (t.dataset.moveDir !== undefined) loadMoveFolders(t.dataset.moveDir);
    if (t.dataset.moveHere !== undefined) confirmMove(t.dataset.moveHere);
    if (t.dataset.del) deletePath(t.dataset.del).then((ok) => { if (ok) loadFiles(state.path); });
    if (t.dataset.delPlugin) deletePath(t.dataset.delPlugin).then((ok) => { if (ok) loadPlugins(); });
    if (t.dataset.delUser) deleteUser(t.dataset.delUser);
    if (t.dataset.uploadDir) {
      if (!can('plugins_manage')) { toast('You do not have permission to upload plugins', true); return; }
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
