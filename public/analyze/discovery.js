/* RankPilot: approvals, opportunities (new pages and work items), URL inventory and page quality.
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
  function pct(x) { return Math.round((x || 0) * 100) + '%'; }
  function path(u) { return String(u || '').replace(/^https?:\/\/[^/]+/, '') || '/'; }
  function link(href, text) { return h('a', { href: href, target: '_blank', rel: 'noopener', text: text }); }

  var sites = [];

  // ------------------------------------------------------------ approvals
  /** "[[price: ₹1.2 Cr]]" markers become highlighted spans (built as nodes, never HTML). */
  function marked(text) {
    var out = h('span'), re = /\[\[(\w+): ([^\]]+)\]\]/g, at = 0, m;
    while ((m = re.exec(text))) {
      out.appendChild(document.createTextNode(text.slice(at, m.index)));
      out.appendChild(h('span', { class: 'claim', title: m[1], text: m[2] }));
      at = m.index + m[0].length;
    }
    out.appendChild(document.createTextNode(text.slice(at)));
    return out;
  }
  function loadApprovals() {
    $('approvals').hidden = false; $('approvals-error').textContent = '';
    return api('/api/v1/approvals?status=pending').then(function (d) {
      var box = $('approvals-body'); clear(box);
      if (!d.approvals.length) { box.appendChild(h('p', { class: 'muted', text: 'Nothing waits for your approval.' })); return; }
      d.approvals.forEach(function (a) { box.appendChild(approvalView(a)); });
    }).catch(function (e) { $('approvals-error').textContent = e.message; });
  }
  function approvalView(a) {
    var el = h('div', { class: 'item' });
    el.appendChild(h('h4', null, h('span', { class: 'badge', text: a.type === 'replace_title' ? 'Title' : 'Description' }), document.createTextNode(path(a.pageUrl))));
    if (a.before) el.appendChild(h('p', { class: 'muted' }, h('strong', { text: 'Now: ' }), document.createTextNode(a.before)));
    el.appendChild(h('p', null, h('strong', { text: 'Proposed: ' }), marked(a.marked)));
    el.appendChild(h('p', { class: 'muted', text: 'Written by ' + (a.origin === 'ai' ? 'the AI model' : "RankPilot's rules") + '. ' + (a.reasons || []).join(' ') }));
    (a.grounding || []).forEach(function (g) {
      el.appendChild(h('p', { class: 'ground ' + g.status }, h('strong', { text: '"' + g.claim.text + '": ' }), document.createTextNode(g.detail + (g.evidence ? ' (' + g.evidence.source + ': "' + g.evidence.excerpt + '")' : ''))));
    });
    var ok = h('input', { type: 'checkbox' }), note = h('input', { type: 'text', placeholder: 'Note (what you checked, or why not)', 'aria-label': 'Note' });
    var yes = h('button', { type: 'button', text: 'Approve' }), no = h('button', { type: 'button', text: 'Reject' });
    yes.disabled = true;
    ok.addEventListener('change', function () { yes.disabled = !ok.checked; });
    function decide(decision) {
      yes.disabled = no.disabled = true;
      api('/api/v1/approvals/' + a.id + '/decision', 'POST', { decision: decision, note: note.value.trim() || undefined, confirmChecked: ok.checked }).then(loadApprovals).catch(function (e) { $('approvals-error').textContent = e.message; yes.disabled = !ok.checked; no.disabled = false; });
    }
    yes.addEventListener('click', function () { decide('approved'); });
    no.addEventListener('click', function () { decide('rejected'); });
    el.appendChild(h('p', null, h('label', { class: 'radio' }, ok, ' I checked every marked figure against a current, reliable source')));
    el.appendChild(h('div', { class: 'actions' }, note, yes, no));
    return el;
  }

  // ------------------------------------------------------------ opportunities
  var KIND = { new_page: 'New pages', technical: 'Technical (developer)', indexing: 'Not indexed', no_impressions: 'No impressions', content_quality: 'Weak quality' };
  var oppKind = 'new_page';
  function fillSites(sel) {
    var cur = sel.value; clear(sel);
    sites.forEach(function (s) { var o = h('option', { value: s, text: s }); if (s === cur) o.selected = true; sel.appendChild(o); });
  }
  function loadOpportunities() {
    var site = $('opp-site').value; if (!site) return Promise.resolve();
    $('opp-error').textContent = '';
    return api('/api/v1/opportunities?siteUrl=' + encodeURIComponent(site) + '&status=active').then(function (d) {
      var chips = $('opp-chips'); clear(chips);
      Object.keys(KIND).forEach(function (k) {
        var b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(k === oppKind), text: KIND[k] + ' (' + (d.counts[k] || 0) + ')' });
        b.addEventListener('click', function () { oppKind = k; loadOpportunities(); });
        chips.appendChild(b);
      });
      var box = $('opp-body'); clear(box);
      if (d.lastRefresh) box.appendChild(h('p', { class: 'muted', text: 'Last refresh ' + when(d.lastRefresh.at) + ': ' + d.lastRefresh.demandRows + ' search rows read, ' + d.lastRefresh.considered + ' combinations considered. ' + (d.lastRefresh.notes || []).join(' ') }));
      else box.appendChild(h('p', { class: 'muted', text: 'Not refreshed yet. It runs weekly; press "Refresh now" to run it.' }));
      var items = d.opportunities.filter(function (o) { return o.kind === oppKind; });
      if (!items.length) box.appendChild(h('p', { class: 'muted', text: 'Nothing here.' }));
      items.forEach(function (o) { box.appendChild(oppView(o)); });
      if (oppKind === 'new_page') {
        var accepted = items.filter(function (o) { return o.status === 'accepted'; });
        if (accepted.length) {
          var dry = h('button', { type: 'button', text: 'Preview the pull request' }), go = h('button', { type: 'button', text: 'Open the pull request (' + accepted.length + ')' });
          dry.addEventListener('click', function () { publish(site, true); });
          go.addEventListener('click', function () { if (window.confirm('Open one pull request on your website repository with ' + plural(accepted.length, 'new page') + '? A person merges it; RankPilot never merges new pages.')) publish(site, false); });
          box.appendChild(h('div', { class: 'row' }, dry, go));
          box.appendChild(h('div', { id: 'opp-publish' }));
        }
        if (d.lastRefresh && (d.lastRefresh.rejected || []).length) {
          var det = h('details', null, h('summary', { text: 'Combinations turned down, and why (' + d.lastRefresh.rejected.length + ')' })), ul = h('ul', { class: 'actionlist' });
          d.lastRefresh.rejected.forEach(function (r) { ul.appendChild(h('li', { text: r.label + ' (' + Math.round(r.impressions) + ' impressions): ' + r.reason })); });
          det.appendChild(ul); box.appendChild(det);
        }
      }
    }).catch(function (e) { $('opp-error').textContent = e.message; });
  }
  function publish(site, dryRun) {
    $('opp-error').textContent = '';
    api('/api/v1/opportunities/publish', 'POST', { siteUrl: site, dryRun: dryRun }).then(function (r) {
      var box = $('opp-publish'); if (!box) return; clear(box);
      box.appendChild(h('p', { text: r.note }));
      if (r.files && r.files.length) box.appendChild(h('p', { class: 'muted', text: 'Files: ' + r.files.join(', ') }));
      (r.manualSteps || []).forEach(function (s) { box.appendChild(h('p', { class: 'error', text: 'For a developer: ' + s })); });
      if (r.pullRequest) { box.appendChild(h('p', null, link(r.pullRequest.url, 'Pull request #' + r.pullRequest.number))); loadOpportunities(); }
    }).catch(function (e) { $('opp-error').textContent = e.message; });
  }
  function oppView(o) {
    var el = h('div', { class: 'item' }), ev = o.evidence || {};
    el.appendChild(h('h4', null, h('span', { class: 'badge status ' + o.status, text: o.status.replace('_', ' ') }), o.developerTask ? h('span', { class: 'badge', text: 'developer' }) : null, document.createTextNode(o.title)));
    if (o.url) el.appendChild(h('p', { class: 'muted', text: o.url }));
    el.appendChild(h('p', { text: o.summary }));
    if (o.kind === 'new_page') {
      (ev.reasons || []).slice(1).forEach(function (r) { el.appendChild(h('p', { class: 'muted', text: r })); });
      if (ev.monthlySearchVolume != null) el.appendChild(h('p', { class: 'muted', text: 'Monthly searches (research provider): ' + ev.monthlySearchVolume }));
      var q = h('details', null, h('summary', { text: 'Searches behind it' })), t = h('table', { class: 'mini' });
      t.appendChild(h('tr', null, h('th', { text: 'Search' }), h('th', { text: 'Impressions' }), h('th', { text: 'Position' })));
      ((ev.demand || {}).queries || []).forEach(function (x) { t.appendChild(h('tr', null, h('td', { text: x.query + (x.exact ? '' : ' (narrower)') }), h('td', { class: 'n', text: String(x.impressions) }), h('td', { class: 'n', text: String(Math.round(x.position)) }))); });
      q.appendChild(t); el.appendChild(q);
    } else {
      el.appendChild(h('p', null, h('strong', { text: 'What to do: ' }), document.createTextNode(o.action)));
      var samples = ev.samples || ev.sample || [];
      if (samples.length) {
        var d2 = h('details', null, h('summary', { text: 'Examples' })), ul = h('ul', { class: 'actionlist' });
        samples.forEach(function (s) { ul.appendChild(h('li', null, link(s.url, path(s.url)), document.createTextNode(s.reason ? ': ' + s.reason : s.score != null ? ' (quality ' + s.score + '/100)' : ''))); });
        d2.appendChild(ul); el.appendChild(d2);
      }
    }
    var row = h('div', { class: 'actions' });
    function decide(decision) { api('/api/v1/opportunities/' + o.id + '/decision', 'POST', { decision: decision }).then(loadOpportunities).catch(function (e) { $('opp-error').textContent = e.message; }); }
    if (o.kind === 'new_page' && o.status === 'open') { var acc = h('button', { type: 'button', text: 'Accept' }); acc.addEventListener('click', function () { decide('accepted'); }); row.appendChild(acc); }
    if (o.status === 'accepted') { var back = h('button', { type: 'button', text: 'Undo accept' }); back.addEventListener('click', function () { decide('open'); }); row.appendChild(back); }
    if (o.status === 'open' || o.status === 'accepted') { var dis = h('button', { type: 'button', text: o.kind === 'new_page' ? 'Dismiss' : 'Done / dismiss' }); dis.addEventListener('click', function () { decide('dismissed'); }); row.appendChild(dis); }
    var brief = h('button', { type: 'button', text: 'Brief for an editor' });
    brief.addEventListener('click', function () {
      var hd = { accept: 'text/markdown' }, k = $('apikey') ? $('apikey').value.trim() : ''; if (k) hd['x-api-key'] = k;
      fetch('/api/v1/opportunities/' + o.id + '/brief', { headers: hd, credentials: 'same-origin' }).then(function (r) { return r.text(); }).then(function (txt) { var pre = h('pre', { class: 'preview', text: txt }); el.appendChild(pre); brief.disabled = true; });
    });
    row.appendChild(brief);
    if (o.publish && o.publish.pullRequest) row.appendChild(link(o.publish.pullRequest.url, 'Pull request #' + o.publish.pullRequest.number));
    el.appendChild(row);
    return el;
  }
  $('opp-refresh').addEventListener('click', function () {
    var b = $('opp-refresh'); b.disabled = true;
    api('/api/v1/opportunities/refresh', 'POST', { siteUrl: $('opp-site').value }).then(function () { $('opp-error').textContent = 'Refresh queued: it runs on the next tick (a few minutes on the heartbeat, or press it again later).'; }).catch(function (e) { $('opp-error').textContent = e.message; }).then(function () { b.disabled = false; });
  });
  $('opp-site').addEventListener('change', loadOpportunities);

  // ------------------------------------------------------------ URL inventory
  var invBucket = null, invTemplate = null;
  function loadInventory() {
    var site = $('inv-site').value; if (!site) return Promise.resolve();
    $('inv-error').textContent = '';
    var box = $('inv-body');
    return api('/api/v1/url-inventory/site?siteUrl=' + encodeURIComponent(site)).then(function (d) {
      clear(box);
      var s = d.summary || { total: 0, inspected: 0, A: 0, B: 0, C: 0, D: 0, unknown: 0, templates: [] };
      var tiles = h('div', { class: 'tiles' });
      [['Total URLs', s.total], ['Inspected', s.inspected], ['A indexed + shown', s.A], ['B indexed, unseen', s.B], ['C blocked', s.C], ['D not indexed', s.D], ['Unknown', s.unknown]].forEach(function (t) { tiles.appendChild(h('div', { class: 'tile' }, h('b', { text: String(t[1]) }), h('span', { text: t[0] }))); });
      box.appendChild(tiles);
      box.appendChild(h('p', { class: 'muted', text: 'URL Inspection today: ' + d.quota.used + ' of ' + d.quota.budget + (d.quota.hitToday ? ' (Google quota reached)' : '') + '. Last run ' + when(d.lastRunAt) + '. ' + (d.notes || []).join(' ') }));
      var t = h('table', { class: 'mini' });
      t.appendChild(h('tr', null, h('th', { text: 'URL pattern' }), h('th', { text: 'URLs' }), h('th', { text: 'A' }), h('th', { text: 'B' }), h('th', { text: 'C' }), h('th', { text: 'D' }), h('th', { text: '?' })));
      (s.templates || []).slice(0, 30).forEach(function (r) {
        var tr = h('tr', null, h('td', null, h('a', { href: '#', text: r.template })), h('td', { class: 'n', text: String(r.total) }), h('td', { class: 'n', text: String(r.A) }), h('td', { class: 'n', text: String(r.B) }), h('td', { class: 'n', text: String(r.C) }), h('td', { class: 'n', text: String(r.D) }), h('td', { class: 'n', text: String(r.unknown) }));
        tr.querySelector('a').addEventListener('click', function (ev) { ev.preventDefault(); invTemplate = r.template; loadPages(); });
        t.appendChild(tr);
      });
      box.appendChild(t);
      if ((d.transitions || []).length) {
        var det = h('details', null, h('summary', { text: 'Recent changes of bucket (' + d.transitions.length + ')' })), ul = h('ul', { class: 'actionlist' });
        d.transitions.forEach(function (x) { ul.appendChild(h('li', { text: path(x.url) + ': ' + x.from + ' → ' + x.to + ' (' + when(x.at) + ')' })); });
        det.appendChild(ul); box.appendChild(det);
      }
      var chips = h('div', { class: 'chips' });
      [null, 'A', 'B', 'C', 'D', 'unknown'].forEach(function (b) {
        var c = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(b === invBucket), text: b === null ? 'All' : b });
        c.addEventListener('click', function () { invBucket = b; loadPages(); });
        chips.appendChild(c);
      });
      box.appendChild(chips);
      box.appendChild(h('div', { id: 'inv-pages' }));
      return loadPages();
    }).catch(function (e) { clear(box); $('inv-error').textContent = e.status === 404 ? 'No inventory yet for this property. Press "Inspect more now" to start it (it then runs daily).' : e.message; });
  }
  function loadPages() {
    var site = $('inv-site').value, out = $('inv-pages'); if (!out) return Promise.resolve();
    var q = '/api/v1/url-inventory/site/pages?limit=50&siteUrl=' + encodeURIComponent(site) + (invBucket ? '&bucket=' + invBucket : '') + (invTemplate ? '&template=' + encodeURIComponent(invTemplate) : '');
    return api(q).then(function (d) {
      clear(out);
      out.appendChild(h('p', { class: 'muted', text: d.total + ' URL' + (d.total === 1 ? '' : 's') + (invTemplate ? ' of ' + invTemplate : '') + (invBucket ? ' in ' + invBucket : '') + (d.total > d.pages.length ? ' (first ' + d.pages.length + ')' : '') }));
      if (invTemplate) { var all = h('button', { type: 'button', class: 'chip', text: 'All patterns' }); all.addEventListener('click', function () { invTemplate = null; loadPages(); }); out.appendChild(all); }
      d.pages.forEach(function (p) { out.appendChild(h('div', { class: 'pg' }, h('span', { class: 'u' }, link(p.url, path(p.url))), h('span', { class: 'st', text: p.bucket + (p.impressions ? ' · ' + p.impressions + ' impr.' : '') }), p.reason ? h('span', { class: 'muted', text: p.reason + (p.action ? ' ' + p.action : '') }) : null)); });
    }).catch(function (e) { $('inv-error').textContent = e.message; });
  }
  $('inv-refresh').addEventListener('click', function () {
    var b = $('inv-refresh'); b.disabled = true;
    api('/api/v1/url-inventory/site/refresh', 'POST', { siteUrl: $('inv-site').value }).then(function () { $('inv-error').textContent = 'Queued: inspections run on the next ticks, within the daily quota.'; }).catch(function (e) { $('inv-error').textContent = e.message; }).then(function () { b.disabled = false; });
  });
  $('inv-site').addEventListener('change', function () { invBucket = null; invTemplate = null; loadInventory(); });

  // ------------------------------------------------------------ page quality
  function hostOf(s) { return String(s || '').replace(/^sc-domain:/, '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, ''); }
  function loadQuality() {
    var site = $('opp-site').value || sites[0]; if (!site) return Promise.resolve();
    $('quality').hidden = false; $('quality-error').textContent = '';
    return api('/api/v1/quality?host=' + encodeURIComponent(hostOf(site)) + '&limit=60').then(function (d) {
      var box = $('quality-body'); clear(box);
      if (!d.pages.length) { box.appendChild(h('p', { class: 'muted', text: 'No page has been scored yet. Pages are scored when a loop cycle audits them.' })); return; }
      box.appendChild(h('p', null, h('strong', { text: 'Average ' + d.average + '/100' }), document.createTextNode(' over ' + plural(d.pages.length, 'page') + '.')));
      var t = h('table', { class: 'mini' });
      t.appendChild(h('tr', null, h('th', { text: 'URL pattern' }), h('th', { text: 'Pages' }), h('th', { text: 'Average' }), h('th', { text: 'Weak' })));
      d.templates.forEach(function (r) { t.appendChild(h('tr', null, h('td', { text: r.template }), h('td', { class: 'n', text: String(r.pages) }), h('td', { class: 'n', text: String(r.average) }), h('td', { class: 'n', text: String(r.weak) }))); });
      box.appendChild(t);
      d.pages.slice(0, 15).forEach(function (p) {
        var el = h('details', { class: 'item' }, h('summary', null, h('span', { class: 'scorebar' }, h('span', { style: 'width:' + p.score + '%' })), document.createTextNode(p.score + '/100 ' + p.grade + ' · ' + path(p.url))));
        (p.dimensions || []).forEach(function (dm) { el.appendChild(h('div', { class: 'dim' }, h('span', { text: dm.label + (dm.assessed ? '' : ' (no data)') }), h('span', { class: 'scorebar' }, h('span', { style: 'width:' + dm.score + '%' })), h('span', { text: String(dm.score) }))); });
        (p.findings || []).forEach(function (f) { el.appendChild(h('p', null, h('span', { class: 'badge ' + (f.severity === 'high' ? 'high' : f.severity === 'medium' ? 'medium' : 'low'), text: f.severity }), h('strong', { text: f.title }), h('br'), h('span', { class: 'muted', text: f.detail + ' ' }), h('span', { text: 'Fix: ' + f.action }))); });
        (p.strengths || []).forEach(function (s) { el.appendChild(h('p', { class: 'muted', text: '✓ ' + s })); });
        box.appendChild(el);
      });
    }).catch(function (e) { $('quality-error').textContent = e.message; });
  }

  // ------------------------------------------------------------ start (after sign-in; sites come from the loop list)
  window.addEventListener('rp:signed-in', function () { loadApprovals(); setInterval(function () { if (!document.hidden) loadApprovals(); }, 120000); });
  var shown = false;
  window.addEventListener('rp:loops', function (ev) {
    sites = (ev.detail || []).slice();
    if (!sites.length) return;
    fillSites($('opp-site')); fillSites($('inv-site'));
    if (shown) return;
    shown = true;
    $('opportunities').hidden = false; $('inventory').hidden = false;
    loadOpportunities(); loadInventory(); loadQuality();
  });
})();
