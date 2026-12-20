const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

const PERM_INFO = [
  ['console_view', 'View console'],
  ['console_command', 'Send console commands'],
  ['files_view', 'View and download files'],
  ['files_edit', 'Create and edit files'],
  ['files_upload', 'Upload files'],
  ['files_delete', 'Delete files'],
  ['plugins_view', 'View plugins'],
  ['plugins_manage', 'Upload and delete plugins']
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
  usersData: null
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
  if (state.user && state.user.role === 'admin') tabs.push('users');
  return tabs;
}
function isPendingUser() {
  const u = state.user;
  return !!u && u.role !== 'admin' && !(u.perms || []).length;
}

// ------------------------------------------------------------------ auth & shell
function stopTimers() {
  for (const key of ['overviewTimer', 'consoleTimer', 'meTimer']) {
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
  $('#cmdInput').placeholder = canCmd ? 'Type a Paper console command, for example: say hello' : 'You do not have permission to send commands';
  $('#newFileBtn').classList.toggle('hidden', !can('files_edit') || !state.path);
  $('#newDirBtn').classList.toggle('hidden', !can('files_edit') || !state.path);
  $('#uploadBtn').classList.toggle('hidden', !can('files_upload') || !state.path);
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
  const titles = { console: 'Console', files: 'Files', plugins: 'Plugins', users: 'Users' };
  $('#pageTitle').textContent = titles[tab] || 'Console';
  if (state.consoleTimer) { clearInterval(state.consoleTimer); state.consoleTimer = null; }
  if (tab === 'console') {
    refreshConsole();
    state.consoleTimer = setInterval(() => { if (!document.hidden) refreshConsole(); }, 2500);
    refreshOverview();
  }
  if (tab === 'files') loadFiles(state.path);
  if (tab === 'plugins') loadPlugins();
  if (tab === 'users') loadUsers();
}

// ------------------------------------------------------------------ console view
function statCard(title, icon, value, sub, percent, color) {
  const pct = Math.max(0, Math.min(100, percent || 0));
  const fill = (color === 'red' || pct >= 90) ? 'red' : color;
  return `<div class="pt-card stat"><div class="stat-top"><span>${esc(title)}</span>${icon}</div>`
    + `<div class="stat-value">${esc(value)}</div>`
    + `<div class="bar"><div class="bar-fill ${fill}" style="width:${pct}%"></div></div>`
    + `<div class="stat-sub">${sub}</div></div>`;
}
function renderStats(d) {
  const h = d.host, m = h.memory, disk = h.disk, net = d.network || {};
  const players = net.ok ? `${net.players_online} / ${net.players_max}` : '0 / 500';
  const paper = (d.servers || []).find((s) => s.console === 'paper') || {};
  const heapCap = 6 * 1024 * 1024 * 1024;
  const heapUsed = paper.memory_bytes || 0;
  $('#statCards').innerHTML =
    statCard('CPU', ICON.cpu, (h.cpu_percent != null ? h.cpu_percent.toFixed(1) : '0') + '%',
      `${h.cores} vCPU &middot; load ${h.load.map((x) => x.toFixed(2)).join(', ')}`, h.cpu_percent, 'blue') +
    statCard('Memory (Paper)', ICON.ram, fmtBytes(heapUsed) + ' / 6 GB',
      `${fmtBytes(Math.max(0, heapCap - heapUsed))} left of Paper limit &middot; host ${fmtBytes(m.available)} free`, 100 * Math.min(1, heapUsed / heapCap), 'green') +
    statCard('Disk', ICON.disk, fmtBytes(disk.used) + ' / ' + fmtBytes(disk.total),
      `${disk.percent}% used &middot; ${fmtBytes(disk.free)} free`, disk.percent, 'purple') +
    statCard('Players online', ICON.players, players,
      net.ok ? `MOTD: ${esc(net.motd || '')}` : 'Server ping not ready',
      net.ok && net.players_max ? (100 * net.players_online / net.players_max) : 0, 'orange');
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
    rows.push(`<div class="addr-row"><div><div class="addr-label">Browser Eaglercraft (HTTPS)</div><div class="mono addr-val"><a href="${esc(a.web_url)}" target="_blank" rel="noopener">${esc(a.web_url)}</a></div></div><a class="btn small" href="${esc(a.web_url)}" target="_blank" rel="noopener">Open</a></div>`);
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
    renderStats(d);
    renderSideState(d);
    renderAddresses(d);
    renderWorld(d);
    $('#overviewError').classList.add('hidden');
  } catch (e) {
    const el = $('#overviewError');
    el.textContent = 'Could not load server info: ' + e.message;
    el.classList.remove('hidden');
  }
}

// ------------------------------------------------------------------ console log
function syncConsoleButtons() {
  $$('#consoleServers .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.cserver === state.consoleServer));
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
  applyUserToUi();
  try {
    const d = await api('/api/files?path=' + encodeURIComponent(state.path));
    renderBreadcrumb();
    const rows = [];
    if (state.path) {
      rows.push(`<tr><td><button type="button" class="link" data-dir="${esc(parentPath(state.path))}">&larr; Up one folder</button></td><td></td><td></td><td></td></tr>`);
    }
    for (const e of d.entries) {
      const p = (state.path ? state.path + '/' : '') + e.name;
      const nameBtn = e.is_dir
        ? `<button type="button" class="link" data-dir="${esc(p)}"><span class="file-ico dir">${ICON.folder}</span>${esc(e.name)}</button>`
        : `<button type="button" class="link" data-file="${esc(p)}"><span class="file-ico">${ICON.file}</span>${esc(e.name)}</button>`;
      const dl = e.is_dir || !can('files_view') ? '' : `<a class="btn tiny" href="/api/file?raw=1&path=${encodeURIComponent(p)}">Download</a> `;
      const del = (!e.is_dir && can('files_delete')) ? `<button class="btn tiny danger" type="button" data-del="${esc(p)}">Delete</button>` : '';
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
  document.addEventListener('change', (ev) => {
    const cb = ev.target.closest ? ev.target.closest('[data-perm-user]') : null;
    if (!cb) return;
    const username = cb.dataset.permUser;
    const row = cb.closest('tr');
    const perms = Array.from(row.querySelectorAll('[data-perm]:checked')).map((x) => x.dataset.perm);
    saveUserPerms(username, perms);
  });
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-tab],[data-copy],[data-dir],[data-file],[data-del],[data-del-plugin],[data-del-user],[data-upload-dir]');
    if (!t) return;
    if (t.dataset.tab) switchTab(t.dataset.tab);
    if (t.dataset.copy !== undefined) copyText(t.dataset.copy);
    if (t.dataset.dir !== undefined) loadFiles(t.dataset.dir);
    if (t.dataset.file) openFile(t.dataset.file);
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
