/* RankPilot: the Keywords card (ideas with volumes and tail, and keyword export uploads).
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
  function list(s) { return String(s || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
  function num(n) { return n == null ? '–' : Number(n).toLocaleString('en-IN'); }

  /** How far a volume can be trusted, in a few words; the full explanation goes in the tooltip. */
  function sureness(v) {
    if (!v) return { text: 'not looked up', cls: 'muted' };
    if (v.agreement === 'disagree') return { text: '⚠ sources disagree', cls: 'warn' };
    if (v.kind === 'measured') return v.agreement === 'agree' ? { text: '✓ Google, cross-checked', cls: 'ok' } : { text: 'Google (one source)', cls: '' };
    if (v.kind === 'range') return { text: 'Google range ' + num(v.low) + '–' + num(v.high), cls: '' };
    if (v.kind === 'estimate') return { text: 'estimate (from Bing)', cls: 'muted' };
    return { text: 'unknown', cls: 'muted' };
  }
  var KIND = { seed: 'your topic', question: 'question', long_tail: 'long tail', related: 'related' };

  function render(r) {
    var box = $('kw-body'); clear(box);
    var t = r.tails || {};
    box.appendChild(h('p', { class: 'muted', text: r.ideas.length + ' keywords: ' + (t.short || 0) + ' short tail, ' + (t.medium || 0) + ' medium, ' + (t.long || 0) + ' long tail. Short tail: one big page each. Long tail and questions: sections of that page, FAQs, or blog posts.' }));
    var rows = r.ideas.slice().sort(function (a, b) { return (a.kind === 'seed' ? 0 : 1) - (b.kind === 'seed' ? 0 : 1) || (b.searchVolume == null ? -1 : b.searchVolume) - (a.searchVolume == null ? -1 : a.searchVolume); });
    var tbl = h('table', { class: 'mini' });
    tbl.appendChild(h('tr', null, h('th', { text: 'Keyword' }), h('th', { text: 'Tail' }), h('th', { text: 'Type' }), h('th', { text: 'Searches / month' }), h('th', { text: 'How sure' })));
    rows.forEach(function (x) {
      var s = sureness(x.volume);
      tbl.appendChild(h('tr', null,
        h('td', { text: x.keyword }),
        h('td', { text: x.tail }),
        h('td', { class: 'muted', text: KIND[x.kind] || x.kind }),
        h('td', { class: 'n', text: x.searchVolume == null ? '–' : (x.volume && x.volume.kind === 'estimate' ? '~' : '') + num(x.searchVolume) }),
        h('td', { class: s.cls, title: x.volume ? x.volume.detail : '', text: s.text })));
    });
    box.appendChild(tbl);
    if (r.notes && r.notes.length) box.appendChild(h('p', { class: 'muted', text: 'Services skipped: ' + r.notes.join('; ') + '.' }));
    if (!rows.some(function (x) { return x.volume && (x.volume.kind === 'measured' || x.volume.kind === 'range'); }))
      box.appendChild(h('p', { class: 'muted', text: "No Google figures yet. Quickest: download these keywords' volumes from Keyword Planner and upload the file below; or set up the Google Ads API (docs/ops/handoff-access.md)." }));
  }

  /** Keyword Planner exports are UTF-16 with a byte-order mark; other tools use UTF-8. */
  function decode(buf) {
    var b = new Uint8Array(buf);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
    return new TextDecoder('utf-8').decode(buf);
  }
  /** Splits a big export into parts under the upload limit, each with the header line. */
  function parts(text) {
    var lines = text.split(/\r?\n/), at = -1;
    for (var i = 0; i < Math.min(lines.length, 20); i++) if (/(^|[\t,])"?(keyword|keywords|query|search term)"?([\t,]|$)/i.test(lines[i])) { at = i; break; }
    if (at < 0 || text.length < 800000) return [text];
    var head = lines[at], out = [], cur = [head], size = head.length;
    lines.slice(at + 1).forEach(function (l) {
      if (size + l.length > 800000) { out.push(cur.join('\n')); cur = [head]; size = head.length; }
      cur.push(l); size += l.length + 1;
    });
    if (cur.length > 1) out.push(cur.join('\n'));
    return out;
  }

  function wire() {
    $('kw-go').addEventListener('click', function () {
      var seeds = list($('kw-seeds').value).slice(0, 10);
      if (!seeds.length) { $('kw-error').textContent = 'Give at least one topic, e.g. flats in wakad.'; return; }
      var btn = $('kw-go'); btn.disabled = true; $('kw-error').textContent = ''; $('kw-msg').textContent = 'Looking up ideas and volumes (up to a minute)...';
      api('/api/v1/research/keyword-ideas', 'POST', { seeds: seeds, limit: 150, volumes: true })
        .then(function (r) { $('kw-msg').textContent = ''; render(r); })
        .catch(function (e) { $('kw-msg').textContent = ''; $('kw-error').textContent = e.message; })
        .then(function () { btn.disabled = false; });
    });
    $('kw-import').addEventListener('click', function () {
      var f = $('kw-file').files && $('kw-file').files[0];
      if (!f) { $('kw-error').textContent = 'Choose the exported file first.'; return; }
      if (f.size > 20 * 1024 * 1024) { $('kw-error').textContent = 'That file is over 20 MB; export fewer keywords at a time.'; return; }
      var btn = $('kw-import'); btn.disabled = true; $('kw-error').textContent = ''; $('kw-msg').textContent = 'Uploading...';
      var tool = $('kw-tool').value, total = { keywords: 0, skipped: 0, ranges: 0 };
      f.arrayBuffer().then(function (buf) {
        var p = parts(decode(buf));
        return p.reduce(function (chain, csv) {
          return chain.then(function () {
            return api('/api/v1/research/volumes/import', 'POST', { csv: csv, tool: tool }).then(function (r) { total.keywords += r.keywords; total.skipped += r.skipped; total.ranges += r.ranges; });
          });
        }, Promise.resolve());
      }).then(function () {
        $('kw-msg').textContent = 'Saved ' + total.keywords.toLocaleString('en-IN') + ' keywords' + (total.ranges ? ' (' + total.ranges.toLocaleString('en-IN') + ' as ranges such as 1K–10K, which is what Keyword Planner shows without ad spend)' : '') + (total.skipped ? '; ' + total.skipped + ' rows skipped (no keyword or volume)' : '') + '.';
      }).catch(function (e) { $('kw-msg').textContent = ''; $('kw-error').textContent = e.message; })
        .then(function () { btn.disabled = false; });
    });
  }

  window.addEventListener('rp:signed-in', function () {
    $('keywords').hidden = false;
    wire();
  });
})();
