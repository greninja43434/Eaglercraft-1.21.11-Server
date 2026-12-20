// Fixed top status bar for the Vercel address of SleepyPanel.
// Always shows the current Java address, browser link and the current live panel link.
(function () {
  if (document.getElementById('vstatus')) return;
  var bar = document.createElement('div');
  bar.id = 'vstatus';
  document.body.appendChild(bar);
  function syncPad() {
    var h = bar.offsetHeight || 46;
    document.documentElement.style.setProperty('--vstatus-h', h + 'px');
    document.body.style.paddingTop = h + 'px';
  }
  var style = document.createElement('style');
  style.textContent = [
    '#vstatus{position:fixed;top:0;left:0;right:0;z-index:9999;display:flex;align-items:center;gap:12px;padding:8px 14px;background:#0b1220;border-bottom:1px solid #263144;font:12px/1.4 "Segoe UI",system-ui,sans-serif;color:#e6edf7;flex-wrap:wrap;min-height:44px;box-sizing:border-box}',
    '#vstatus .vs-pill{padding:2px 8px;border-radius:99px;font-weight:800;font-size:11px;letter-spacing:.05em}',
    '#vstatus .vs-ok{background:rgba(34,197,94,.15);color:#86efac;border:1px solid rgba(34,197,94,.35)}',
    '#vstatus .vs-warn{background:rgba(245,158,11,.14);color:#fcd34d;border:1px solid rgba(245,158,11,.35)}',
    '#vstatus .vs-bad{background:rgba(239,68,68,.14);color:#fca5a5;border:1px solid rgba(239,68,68,.35)}',
    '#vstatus .vs-item{display:flex;align-items:center;gap:6px;white-space:nowrap}',
    '#vstatus .vs-label{color:#8b9bb4;font-weight:600}',
    '#vstatus code{font-family:ui-monospace,Menlo,Consolas,monospace;color:#dbeafe;background:#11161f;border:1px solid #263144;border-radius:6px;padding:2px 6px;font-size:11.5px}',
    '#vstatus a{color:#2dd4bf;text-decoration:none;max-width:340px;overflow:hidden;text-overflow:ellipsis}',
    '#vstatus a:hover{text-decoration:underline}',
    '#vstatus button{background:#1c2534;border:1px solid #263144;color:#e6edf7;border-radius:6px;padding:2px 7px;font-size:11px;cursor:pointer;font-family:inherit}',
    '#vstatus button:hover{border-color:#2dd4bf}',
    '#vstatus .vs-new{background:#f59e0b;color:#111;border-radius:5px;padding:1px 5px;font-size:10px;font-weight:800}',
    '@media(max-width:800px){#vstatus{position:sticky;min-height:0}body{padding-top:0 !important}}'
  ].join('');
  document.head.appendChild(style);

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var lastPanel = null;
  var changedAt = 0;

  function render(d) {
    var st = String((d && d.state) || 'unknown').toLowerCase();
    var cls = st === 'online' ? 'vs-ok' : (st === 'starting' ? 'vs-warn' : 'vs-bad');
    var live = !!(d && d.online);
    var items = ['<span class="vs-pill ' + cls + '">' + esc(st.toUpperCase()) + '</span>'];
    if (live && d.java_address) {
      items.push('<span class="vs-item"><span class="vs-label">Java IP:</span><code>' + esc(d.java_address) + '</code><button type="button" data-vs-copy="' + esc(d.java_address) + '">Copy</button></span>');
    } else {
      items.push('<span class="vs-item"><span class="vs-label">Java IP:</span><span class="vs-label">' + (st === 'starting' ? 'starting...' : 'not online now') + '</span></span>');
    }
    if (live && d.web_url) {
      items.push('<span class="vs-item"><span class="vs-label">Browser:</span><a href="' + esc(d.web_url) + '" target="_blank" rel="noopener">' + esc(d.web_url) + '</a></span>');
    }
    if (d && d.panel_url) {
      var isNew = lastPanel && lastPanel !== d.panel_url && (Date.now() - changedAt) < 30000;
      items.push('<span class="vs-item"><span class="vs-label">' + (live ? 'Live panel link:' : 'Last live panel link:') + '</span><a href="' + esc(d.panel_url) + '" target="_blank" rel="noopener">' + esc(d.panel_url) + '</a>' + (isNew ? '<span class="vs-new">NEW</span>' : '') + '</span>');
    }
    if (d && d.updated_at) {
      items.push('<span class="vs-item vs-label">Status updated ' + esc(new Date(d.updated_at).toLocaleTimeString()) + '</span>');
    }
    bar.innerHTML = items.join('');
    syncPad();
  }

  async function refresh() {
    try {
      var res = await fetch('/api/status', { cache: 'no-store' });
      var d = await res.json();
      if (d && d.panel_url) {
        if (lastPanel && lastPanel !== d.panel_url) {
          changedAt = Date.now();
          if (typeof window.toast === 'function') {
            window.toast('Live panel link changed. The bar shows the new link.');
          }
        }
        lastPanel = d.panel_url;
      }
      statusCode = d;
      render(d);
    } catch (err) {
      bar.innerHTML = '<span class="vs-pill vs-bad">OFFLINE</span><span class="vs-item">Could not read the server status. Retrying...</span>';
    }
  }
  var statusCode = null;

  bar.addEventListener('click', function (ev) {
    var btn = ev.target.closest ? ev.target.closest('[data-vs-copy]') : null;
    if (!btn) return;
    var text = btn.getAttribute('data-vs-copy');
    var done = function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy'; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () {});
    }
  });

  syncPad();
  window.addEventListener('resize', syncPad);
  refresh();
  setInterval(refresh, 8000);
})();
