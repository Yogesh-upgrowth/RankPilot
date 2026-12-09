/* RankPilot: the free services (AI chain, search results chain, keyword volumes, backlink sources) and the backlinks card.
   No dependencies. Everything that comes from the server is inserted with textContent, never as HTML. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') el.className = attrs[k]; else if (k === 'text') el.textContent = attrs[k]; else if (attrs[k] != null) el.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) (function add(c) {
      if (c == null || c === false) return;
      if (Array.isArray(c)) { c.forEach(add); return; }
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    })(arguments[i]);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function api(path, method, body) {
    var hd = { accept: 'application/json' }, k = $('apikey') ? $('apikey').value.trim() : '';
    if (body) hd['content-type'] = 'application/json';
    if (k) hd['x-api-key'] = k;
    return fetch(path, { method: method || 'GET', headers: hd, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) { var e = new Error((data && data.error && data.error.message) || ('Request failed (' + res.status + ')')); e.status = res.status; throw e; }
        return data;
      });
    });
  }
  function when(d) { if (!d) return 'never'; var t = new Date(d); return isNaN(t.getTime()) ? String(d) : t.toLocaleString(); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function domains(s) { return String(s || '').split(/[\s,]+/).map(function (x) { return x.trim(); }).filter(Boolean); }

  // ------------------------------------------------------------ free services (from the system status)
  /** One line per service: ✓ ready, ⏸ resting after a limit (the next one answers meanwhile), – not set up. */
  function serviceRow(name, ready, resting, missing, detail) {
    var ico = !ready ? '–' : resting ? '‖' : '✓', cls = !ready ? 'off' : resting ? 'warn' : 'ok';
    return h('div', { class: 'check ' + cls }, h('span', { class: 'ico', text: ico }),
      h('span', null, h('strong', { text: name }), h('span', { class: 'det', text: missing ? missing : resting ? 'At a limit, resting until ' + when(resting) + '. The next one answers meanwhile.' : detail })));
  }
  function today(t) { return t && t.requests ? 'Today: ' + plural(t.requests, 'request') + (t.failures ? ', ' + t.failures + ' refused' : '') + '.' : 'Not used today.'; }
  function renderFree(free) {
    var box = $('free-body'); clear(box);
    if (!free) { box.appendChild(h('p', { class: 'muted', text: 'This server does not report its free services yet.' })); return; }
    var ai = free.ai;
    box.appendChild(h('h3', { text: 'AI: tried in this order; the next one takes over when one hits a limit' }));
    if (!ai || !ai.roles || !ai.roles.some(function (r) { return r.entries.length; })) box.appendChild(h('p', { class: 'muted', text: 'No AI chain set (AI_CHAIN_BRAIN). See docs/free-stack.md.' }));
    else ai.roles.forEach(function (r) {
      box.appendChild(h('p', { class: 'muted', text: (r.role === 'brain' ? 'Thinking (audits, plans, checks)' : 'Writing (drafts, answers, metadata)') + ': ' + r.usable + ' of ' + r.entries.length + ' ready' + (ai.freeOnly ? ', free tiers only.' : '.') }));
      var list = h('div', { class: 'checks' });
      r.entries.forEach(function (e) { list.appendChild(serviceRow(e.id, e.usable, e.restingUntil, e.blocker, (e.free ? e.free + ' ' : '') + today(e.today))); });
      if (r.invalid && r.invalid.length) list.appendChild(h('p', { class: 'error', text: 'Not understood: ' + r.invalid.join(', ') }));
      box.appendChild(list);
    });
    var s = free.search;
    box.appendChild(h('h3', { text: 'Google results: tried in this order' }));
    if (!s || !s.order || !s.order.length) box.appendChild(h('p', { class: 'muted', text: 'No search chain set (SERP_CHAIN).' }));
    else {
      if (!s.selected) box.appendChild(h('p', { class: 'muted', text: 'Not in use: set SEO_RESEARCH_PROVIDER=free to use it.' }));
      var sl = h('div', { class: 'checks' });
      s.order.forEach(function (x) { sl.appendChild(serviceRow(x.name, x.configured, x.restingUntil, x.missing ? x.missing + ' is not set.' : null, (x.free ? x.free + ' ' : '') + today(x.today))); });
      box.appendChild(sl);
    }
    var k = free.keywords;
    if (k && k.volumes) {
      box.appendChild(h('h3', { text: 'Keyword volumes: your uploads first, then these in order' }));
      if (!k.selected) box.appendChild(h('p', { class: 'muted', text: 'Research runs use them only with SEO_RESEARCH_PROVIDER=free; the Keywords card uses them either way.' }));
      var stored = k.stored && k.stored.bySource && k.stored.bySource.length ? k.stored.bySource.map(function (x) { return x.keywords + ' from ' + x.source; }).join(', ') : 'none yet';
      box.appendChild(h('p', { class: 'muted', text: 'Stored volumes: ' + stored + '.' }));
      var kl = h('div', { class: 'checks' });
      k.volumes.concat(k.ideas.filter(function (x) { return x.name === 'google_suggest' || x.name === 'ddg_suggest'; })).forEach(function (x) { kl.appendChild(serviceRow(x.name, x.configured, x.restingUntil, x.missing ? x.missing + ' not set.' : null, (x.free ? x.free + ' ' : '') + today(x.today))); });
      box.appendChild(kl);
    }
    var b = free.backlinks;
    if (b && b.sources) {
      box.appendChild(h('h3', { text: 'Backlink sources: easiest first' }));
      var bl = h('div', { class: 'checks' });
      b.sources.forEach(function (x) {
        var last = x.lastRun ? 'Last run ' + when(x.lastRun.at) + (x.lastRun.error ? ': failed, ' + x.lastRun.error : '.') : 'Not run yet.';
        bl.appendChild(serviceRow(x.label, x.configured, null, x.missing ? x.missing + ' is not set.' : null, x.schedule + '. ' + last));
      });
      box.appendChild(bl);
    }
  }
  function loadFree() {
    return api('/api/v1/system/status').then(function (d) { renderFree(d.free); }).catch(function (e) { $('free-error').textContent = e.message; });
  }

  // ------------------------------------------------------------ backlinks
  var targets = { ours: [], competitors: [] };
  function tile(n, label) { return h('div', { class: 'tile' }, h('b', { text: n == null ? '–' : String(n) }), h('span', { text: label })); }
  function loadSettings() {
    return api('/api/v1/backlinks/settings').then(function (t) {
      targets = t;
      $('bl-ours').value = (t.ours || []).join(', ');
      $('bl-competitors').value = (t.competitors || []).join(', ');
      if (!$('bl-csv-target').value && t.ours && t.ours[0]) $('bl-csv-target').value = t.ours[0];
    });
  }
  function loadSummary() {
    var ours = targets.ours && targets.ours[0], box = $('bl-summary'); clear(box);
    if (!ours) { box.appendChild(h('p', { class: 'muted', text: 'Say which site is ours above.' })); return Promise.resolve(); }
    return api('/api/v1/backlinks/summary?domain=' + encodeURIComponent(ours)).then(function (s) {
      var tiles = h('div', { class: 'tiles' });
      tiles.appendChild(tile(s.referringDomains, 'sites link to ' + s.domain));
      tiles.appendChild(tile(s.links && s.links.live, 'links checked live'));
      tiles.appendChild(tile(s.links && s.links.gone, 'links gone'));
      tiles.appendChild(tile(s.authority ? s.authority.score : null, 'authority (0-100)'));
      box.appendChild(tiles);
      var src = Object.keys(s.referringDomainsBySource || {}).map(function (k) { return k + ': ' + s.referringDomainsBySource[k]; });
      box.appendChild(h('p', { class: 'muted', text: (src.length ? 'Linking sites by source: ' + src.join(', ') + '. ' : 'No linking sites known yet. ') + (s.authority ? 'Authority is from Common Crawl (' + s.authority.release + '): place ' + Number(s.authority.harmonicPos).toLocaleString() + ' of ' + Number(s.authority.of).toLocaleString() + ' sites.' : '') }));
    });
  }
  function loadGap() {
    var box = $('bl-gap'); clear(box);
    if (!targets.competitors || !targets.competitors.length) { box.appendChild(h('p', { class: 'muted', text: 'Add competitors above to see which sites link to them and not to us.' })); return Promise.resolve(); }
    return api('/api/v1/backlinks/gap?limit=50').then(function (g) {
      if (g.note) { box.appendChild(h('p', { class: 'muted', text: g.note })); return; }
      box.appendChild(h('p', null, h('strong', { text: plural(g.total, 'site') }), document.createTextNode(' link to at least ' + g.min + ' of the competitors and not to ' + g.ours + '. They are the most likely to link to us too. The best 50:')));
      var t = h('table', { class: 'mini' });
      t.appendChild(h('tr', null, h('th', { text: 'Site' }), h('th', { text: 'Links to competitors' }), h('th', { text: 'Authority' })));
      g.opportunities.forEach(function (o) {
        t.appendChild(h('tr', null, h('td', null, h('a', { href: 'https://' + o.domain + '/', target: '_blank', rel: 'noopener noreferrer', text: o.domain })), h('td', null, h('strong', { text: o.competitorCount + ' of ' + g.competitors.length + ' ' }), h('span', { class: 'muted who', text: o.linksTo.join(', ') })), h('td', { class: 'n', text: o.authority == null ? '–' : String(o.authority) })));
      });
      box.appendChild(t);
      if (g.platformsSkipped && g.platformsSkipped.length) box.appendChild(h('p', { class: 'muted', text: 'Left out because nobody there can be asked for a link: ' + g.platformsSkipped.join(', ') + '.' }));
    });
  }
  function refresh() {
    $('bl-error').textContent = '';
    return loadSettings().then(function () { return Promise.all([loadSummary(), loadGap()]); }).catch(function (e) { $('bl-error').textContent = e.message; });
  }
  function busy(btn, p, done) {
    btn.disabled = true; $('bl-error').textContent = ''; $('bl-msg').textContent = '';
    return p.then(function (r) { if (done) $('bl-msg').textContent = done(r); return refresh(); })
      .catch(function (e) { $('bl-error').textContent = e.message; })
      .then(function () { btn.disabled = false; });
  }
  function wire() {
    $('bl-save').addEventListener('click', function () {
      busy($('bl-save'), api('/api/v1/backlinks/settings', 'PUT', { ours: domains($('bl-ours').value), competitors: domains($('bl-competitors').value) }), function () { return 'Saved. The monthly Common Crawl job reads this list.'; });
    });
    $('bl-file').addEventListener('change', function () {
      var f = $('bl-file').files && $('bl-file').files[0];
      if (!f) return;
      if (f.size > 900000) { $('bl-error').textContent = 'That file is over 900 KB. Split it, or keep only the linking page and site columns.'; return; }
      f.text().then(function (txt) { $('bl-csv').value = txt; });
    });
    $('bl-import').addEventListener('click', function () {
      var target = $('bl-csv-target').value.trim(), csv = $('bl-csv').value;
      if (!target || !csv.trim()) { $('bl-error').textContent = 'Give the site the links point to, and paste or choose a CSV.'; return; }
      busy($('bl-import'), api('/api/v1/backlinks/import/csv', 'POST', { target: target, source: $('bl-csv-source').value, csv: csv }), function (r) {
        return 'Imported ' + plural(r.referringDomains || 0, 'linking site') + ' and ' + plural(r.links || 0, 'linking page') + '.';
      });
    });
    $('bl-verify').addEventListener('click', function () {
      busy($('bl-verify'), api('/api/v1/backlinks/verify', 'POST', {}), function (r) {
        return 'Checked ' + plural(r.checked || 0, 'page') + ': ' + (r.live || 0) + ' still link to us, ' + (r.gone || 0) + ' no longer do.';
      });
    });
  }

  window.addEventListener('rp:signed-in', function () {
    $('free').hidden = false; $('backlinks').hidden = false;
    wire(); loadFree(); refresh();
  });
})();
