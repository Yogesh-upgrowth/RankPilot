/* RankPilot: the Checks card (what was checked about RankPilot's own data and output, and the result).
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
  function api(path) {
    var hd = { accept: 'application/json' }, k = $('apikey') ? $('apikey').value.trim() : '';
    if (k) hd['x-api-key'] = k;
    return fetch(path, { headers: hd, credentials: 'same-origin' }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error && data.error.message) || ('Request failed (' + res.status + ')'));
        return data;
      });
    });
  }
  function short(d) { var t = new Date(d); return isNaN(t.getTime()) ? String(d) : t.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function when(d) { if (!d) return 'never'; var t = new Date(d); return isNaN(t.getTime()) ? String(d) : t.toLocaleString(); }
  var AREA = { keyword_volume: 'Keyword volumes', serp: 'Search results', page: 'Pages as read', change: 'Proposed changes' };
  var ICO = { pass: '✓', warn: '!', fail: '✗', unverified: '?' };
  var CLS = { pass: 'ok', warn: 'warn', fail: 'bad', unverified: 'off' };

  function subject(p) {
    if (p.subjectType === 'change') return (p.context && p.context.pageUrl ? p.context.pageUrl + ' ' : '') + '(' + String(p.context && p.context.type || 'change').replace(/_/g, ' ') + ')';
    if (p.subjectType === 'keyword_volume' || p.subjectType === 'serp') return '"' + String(p.subject).split('|')[0] + '"';
    return p.subject;
  }
  function render(s) {
    var box = $('checks-body'); clear(box);
    var tbl = h('table', { class: 'mini' });
    tbl.appendChild(h('tr', null, h('th', { text: 'What' }), h('th', { class: 'n', text: 'Passed' }), h('th', { class: 'n', text: 'Warnings' }), h('th', { class: 'n', text: 'Failed' }), h('th', { class: 'n', text: 'Unconfirmed', title: 'Only one source so far, or nothing to compare with yet' }), h('th', { class: 'last', text: 'Last checked' })));
    Object.keys(AREA).forEach(function (k) {
      var a = s.areas[k] || {};
      var cell = function (n, cls) { return h('td', { class: 'n' + (n ? ' ' + cls : ''), text: String(n || 0) }); };
      tbl.appendChild(h('tr', null, h('td', { text: AREA[k] }), cell(a.pass, 'ok'), cell(a.warn, 'warn'), cell(a.fail, 'bad'), cell(a.unverified, ''), h('td', { class: 'muted last', text: a.lastCheckedAt ? short(a.lastCheckedAt) : 'never' })));
    });
    box.appendChild(tbl);
    if (!s.latestProblems.length) { box.appendChild(h('p', { class: 'muted', text: 'No failed check and no warning so far.' })); return; }
    box.appendChild(h('h3', { text: 'Latest problems' }));
    var list = h('div', { class: 'checks' });
    s.latestProblems.forEach(function (p) {
      list.appendChild(h('div', { class: 'check ' + CLS[p.status] }, h('span', { class: 'ico', text: ICO[p.status] }),
        h('span', null, h('strong', { text: (AREA[p.subjectType] || p.subjectType) + ': ' + p.title }), h('span', { class: 'det', text: subject(p) + '. ' + p.detail + ' (' + when(p.checkedAt) + ')' }))));
    });
    box.appendChild(list);
  }
  window.addEventListener('rp:signed-in', function () {
    $('checks').hidden = false;
    api('/api/v1/checks/summary').then(render).catch(function (e) { $('checks-error').textContent = e.message; });
  });
})();
