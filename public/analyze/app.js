/* RankPilot analyze page: one URL -> Agent 1 audit (live progress) -> Agent 2 plan -> recommendations.
   No dependencies. Everything derived from a scanned page is inserted with textContent, never as HTML. */
(function () {
  'use strict';
  var A1 = '/api/v1/seo-audits', A2 = '/api/v1/seo-improvement-plans', CB = '/api/v1/competitor-benchmarks';
  var $ = function (id) { return document.getElementById(id); };
  var run = 0; // a new run cancels the polling of an older one
  var PRIORITIES = ['critical', 'high', 'medium', 'low', 'optional'];
  var plan = null, filter = 'all', gscRun = false, snapshotId = null, bench = null, kwTouched = false;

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
  function headers(json) {
    var hd = { accept: 'application/json' }, k = $('apikey').value.trim();
    if (json) hd['content-type'] = 'application/json';
    if (k) hd['x-api-key'] = k;
    return hd;
  }
  function api(base, path, opts) {
    return fetch(base + path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var e = new Error((data && data.error && data.error.message) || ('Request failed (' + res.status + ')'));
          e.status = res.status; throw e;
        }
        return data;
      });
    });
  }
  function words(s) { return String(s || '').replace(/_/g, ' '); }

  // ------------------------------------------------------------ pipeline display
  var ICON = { waiting: '○', running: '◔', done: '✓', failed: '✗' };
  function step(n, state, detail) {
    $('step' + n).className = 'step ' + state;
    $('step' + n).querySelector('.ico').textContent = ICON[state];
    $('d' + n).textContent = detail;
  }
  var lastLog = '', seenLog = {};
  function log(msg) {
    if (msg === lastLog || seenLog[msg]) return; lastLog = msg; seenLog[msg] = true;
    var t = new Date().toLocaleTimeString();
    var ul = $('log'); ul.appendChild(h('li', null, h('time', { text: t }), msg)); ul.scrollTop = ul.scrollHeight;
  }
  function fail(msg) { $('run-error').textContent = msg; $('go').disabled = false; log('Stopped: ' + msg); }

  function pageRows(s) {
    var box = $('pages-box'); clear(box);
    (s.pages || []).forEach(function (p) {
      var state = p.status === 'completed' ? 'Done' + (p.seoScore != null ? ' · score ' + p.seoScore : '')
        : p.status === 'failed' ? 'Failed: ' + ((p.error && p.error.message) || 'see the audit') : (p.stage || 'Waiting in the queue');
      var bar = h('span'); bar.style.width = Math.max(0, Math.min(100, p.progress || 0)) + '%';
      box.appendChild(h('div', { class: 'pg' }, h('span', { class: 'u', text: p.url }), h('span', { class: 'st', text: state }), h('div', { class: 'bar' }, bar)));
    });
  }

  // ------------------------------------------------------------ Agent 1
  function startAgent1(url, site, pages, token) {
    step(1, 'running', 'Submitting…'); log('Agent 1 started for ' + url + (site ? ' (website sample, up to ' + pages + ' pages)' : ' (single page)'));
    var body = site ? { url: url, pages: pages } : { url: url };
    // the keyword and page type let the audit run its search-intent checks; a site sample has one keyword per page, chosen later
    var kw = $('kw').value.trim(), ct = $('ctype').value;
    if (!site && kw) body.targetKeyword = kw;
    if (!site && ct) body.contentType = ct;
    return api(A1, site ? '/site' : '', { method: 'POST', headers: headers(true), body: JSON.stringify(body) }).then(function (doc) {
      return pollAudit(doc.id, site, token);
    });
  }
  function pollAudit(id, site, token) {
    return new Promise(function (resolve, reject) {
      (function tick() {
        if (token !== run) return;
        api(A1, (site ? '/site/' : '/') + id, { headers: headers() }).then(function (a) {
          if (token !== run) return;
          if (site) {
            pageRows(a);
            var done = (a.pages || []).filter(function (p) { return p.status === 'completed' || p.status === 'failed'; }).length;
            var det = a.status === 'selecting' || a.status === 'queued' ? 'Choosing pages from the sitemap…' : done + ' of ' + (a.pages || []).length + ' pages audited';
            step(1, 'running', det); log(det);
            (a.pages || []).forEach(function (p) { if (p.stage && p.status !== 'completed') log(p.url + ': ' + p.stage); });
          } else {
            var cur = (a.stages || []).filter(function (s) { return s.status === 'running'; })[0];
            var n = (a.stages || []).filter(function (s) { return s.status === 'done'; }).length;
            var det2 = cur ? cur.label + '…' : 'Working…';
            step(1, 'running', det2 + ' (' + n + ' of ' + (a.stages || []).length + ' steps done)'); log(det2);
          }
          if (a.status === 'completed') return resolve(a);
          if (a.status === 'failed') return reject(new Error((a.error && a.error.message) || 'The audit failed.'));
          setTimeout(tick, 1000);
        }).catch(reject);
      })();
    });
  }

  // ------------------------------------------------------------ Agent 2
  function startAgent2(audit, site, b) {
    log('Agent 2 started: building the improvement plan from the stored audit' + (b && b.status === 'completed' ? ' and the competitor comparison' : '') + ' (no new scan).');
    step(2, 'running', 'Reading the audit and building recommendations…');
    var body = site ? { siteAuditId: audit.id } : { auditId: audit.id };
    // plans built from Search Console pages carry the snapshot, so recommendations can use what people actually search for
    if (gscRun && snapshotId) body.gscSnapshotId = snapshotId;
    if (b && b.id && b.status !== 'queued' && b.status !== 'running') body.competitorBenchmarkId = b.id;
    if ($('use-ai').checked) body.options = { useAi: true };
    return api(A2, '', { method: 'POST', headers: headers(true), body: JSON.stringify(body) });
  }

  // ------------------------------------------------------------ competitor analysis (between Agent 1 and Agent 2)
  function marketValue() { var m = $('market').value.split('|'); return { country: m[0], language: m[1] }; }
  function pastedUrls() { return $('comp-urls').value.split(/\s+/).map(function (x) { return x.trim(); }).filter(Boolean); }
  /** Starts the comparison for a finished audit and waits for it. Never rejects: a failed comparison must not lose the audit or the plan. */
  function startBenchmark(audit, site, token, refresh) {
    step(1, 'done', site ? 'All pages audited' : 'Audit complete');
    step('c', 'running', 'Finding the pages that rank…'); log('Agent 1 finished. Competitor analysis started.');
    var body = site ? { siteAuditId: audit.id } : { auditId: audit.id };
    var kw = $('kw').value.trim(), urls = pastedUrls(), ct = $('ctype').value;
    if (!site && kw) body.keyword = kw;
    if (!site && urls.length) body.competitorUrls = urls.slice(0, 10);
    if (ct && !site) body.contentType = ct;
    body.market = marketValue();
    if (gscRun && snapshotId) body.gscSnapshotId = snapshotId;
    if (refresh) body.refresh = true;
    return api(CB, '', { method: 'POST', headers: headers(true), body: JSON.stringify(body) })
      .then(function (b) { return b.status === 'queued' || b.status === 'running' ? pollBenchmark(b.id, token) : b; })
      .then(function (b) {
        if (!b || token !== run) return b;
        bench = b; renderCompetition(b);
        var p = b.progress || {};
        if (b.status === 'completed') {
          var gaps = (b.pages || []).reduce(function (n, x) { return n + (x.gaps || []).length; }, 0);
          step('c', 'done', p.done + ' of ' + p.pages + ' page' + (p.pages === 1 ? '' : 's') + ' compared · ' + gaps + ' difference' + (gaps === 1 ? '' : 's') + ' found');
          log('Competitor analysis finished: ' + gaps + ' differences found.');
        } else if (b.status === 'skipped') { step('c', 'done', 'Skipped: ' + ((b.notes || [])[0] || 'nothing to compare with')); log('Competitor analysis skipped.'); }
        else { step('c', 'failed', (b.error && b.error.message) || 'The comparison failed.'); log('Competitor analysis failed; the plan is built without it.'); }
        return b;
      })
      .catch(function (e) {
        if (token !== run) return null;
        step('c', 'failed', e.message); log('Competitor analysis could not run (' + e.message + '); the plan is built without it.');
        return null;
      });
  }
  function pollBenchmark(id, token) {
    return new Promise(function (resolve, reject) {
      (function tick() {
        if (token !== run) return resolve(null);
        api(CB, '/' + id, { headers: headers() }).then(function (b) {
          if (token !== run) return resolve(null);
          var p = b.progress || {};
          var det = (p.current || 'Working') + '…' + (p.pages > 1 ? ' (' + p.done + ' of ' + p.pages + ' pages done)' : '');
          step('c', 'running', det); log(det);
          if (b.status !== 'queued' && b.status !== 'running') return resolve(b);
          setTimeout(tick, 1500);
        }).catch(reject);
      })();
    });
  }

  var SOURCE = { user: 'from the form', search_console: 'your top Search Console query', title: 'the page title', h1: 'the main heading' };
  var STATUS = { ok: 'read', blocked: 'refused automated reading', robots_disallowed: 'robots.txt does not allow it', not_html: 'not a web page', failed: 'could not be read', skipped_budget: 'not read (time limit)', pending: 'not read yet' };
  function marketName(m) { var o = $('market').querySelector('option[value="' + (m.country + '|' + m.language) + '"]'); return m.location || (o ? o.textContent : m.country + ', ' + m.language); }
  function safeLink(url, text) { return /^https?:\/\//i.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer nofollow', text: text }) : document.createTextNode(text); }
  function who(c) { return (c.position != null ? '#' + c.position + ' ' : '') + c.domain + (c.source === 'user' && c.position == null ? ' (added by you)' : ''); }
  function yn(v) { return v == null ? '–' : v ? 'yes' : 'no'; }
  function num(v) { return v == null ? '–' : String(v); }
  function profileCells(pr) {
    if (!pr) return [h('td', { text: '–' }), h('td', { text: '–' }), h('td', { text: '–' }), h('td', { text: '–' }), h('td', { text: '–' }), h('td', { text: '–' })];
    return [h('td', { text: num(pr.wordCount) }), h('td', { text: String((pr.outline || []).length) }), h('td', { text: (pr.schemaTypes || []).join(', ') || 'none' }), h('td', { text: yn(pr.faq && pr.faq.present) }), h('td', { text: num(pr.tables) }), h('td', { text: num(pr.images) })];
  }
  var SERP_LABEL = { dataforseo: 'DataForSEO', serper: 'Serper', serpapi: 'SerpAPI', searxng: 'SearXNG' };
  function benchPageEl(bp, market, dup) {
    var out = [];
    dup = dup || function () { return false; };
    var src = bp.keywordSource ? ' (' + (SOURCE[bp.keywordSource] || words(bp.keywordSource)) + ')' : '';
    out.push(h('p', null, h('strong', { text: 'Keyword: ' }), bp.keyword ? '"' + bp.keyword + '"' + src : 'none could be chosen', bp.serp ? ' · ' + bp.serp.ownNote : ''));
    if (bp.serp) out.push(h('p', { class: 'muted', text: 'Google results via ' + (SERP_LABEL[bp.serp.provider] || bp.serp.provider) + (bp.serp.retrievedAt ? ', checked ' + String(bp.serp.retrievedAt).slice(0, 10) : '') + (bp.serp.cached ? ' (stored copy, no new search used)' : '') + '.' }));
    if (bp.serpError && !dup(bp.serpError)) out.push(h('p', { class: 'error', text: 'Google results: ' + bp.serpError }));
    if (bp.status === 'skipped' || bp.status === 'failed') out.push(h('p', { class: 'muted', text: (bp.error && bp.error.message) || bp.stage || 'Not compared.' }));
    var rows = [];
    var ownPos = bp.serp ? (bp.serp.ownPosition != null ? '#' + bp.serp.ownPosition : 'not in top ' + Math.min(10, bp.serp.organic.length)) : '–';
    if (bp.own) rows.push(h('tr', { class: 'own' }, h('td', { text: ownPos }), h('td', { class: 'dom' }, 'Your page'), profileCells(bp.own.profile), h('td', { text: bp.own.basis === 'fetched' ? 'read' : 'from the audit' })));
    (bp.competitors || []).forEach(function (c) {
      var st = STATUS[c.fetch.status] || words(c.fetch.status);
      rows.push(h('tr', null, h('td', { text: c.position != null ? '#' + c.position : '–' }), h('td', { class: 'dom' }, safeLink(c.url, c.domain + (c.source === 'user' && c.position == null ? ' (added by you)' : '')), c.serpTitle ? h('div', { class: 'meta muted', text: c.serpTitle }) : null), profileCells(c.profile), h('td', { class: c.fetch.status === 'ok' ? '' : 'no', text: st, title: c.fetch.detail || '' })));
    });
    if (rows.length) out.push(h('div', { class: 'ctable-wrap' }, h('table', { class: 'ctable' }, h('thead', null, h('tr', null, ['Position', 'Page', 'Words', 'Headings', 'Markup', 'FAQ', 'Tables', 'Images', 'Read'].map(function (t) { return h('th', { scope: 'col', text: t }); }))), h('tbody', null, rows))));
    if (bp.serp && bp.serp.peopleAlsoAsk && bp.serp.peopleAlsoAsk.length) out.push(h('p', { class: 'muted' }, h('strong', { text: 'People also ask: ' }), bp.serp.peopleAlsoAsk.join(' · ')));
    if ((bp.gaps || []).length) {
      var onlyListed = (bp.competitors || []).every(function (c) { return c.source === 'user'; });
      out.push(h('h3', { text: onlyListed ? "What the pages you listed have that yours doesn't" : "What the top pages have that yours doesn't" }));
      bp.gaps.forEach(function (g) {
        out.push(h('div', { class: 'gap ' + g.strength },
          h('strong', { text: g.label }), h('span', { class: 'meta muted', text: ' · ' + g.strength + ' evidence' }),
          h('p', { text: g.summary }),
          (g.citations || []).length ? h('ul', null, g.citations.slice(0, 6).map(function (c) { return h('li', null, safeLink(c.url, who(c)), ': ' + c.observed); })) : null));
      });
    } else if (bp.status === 'done') out.push(h('p', { class: 'muted', text: 'No clear difference: the pages compared do not share anything this page lacks. That is a valid result.' }));
    var lim = (bp.limitations || []).filter(function (l) { return !dup(l); });
    if (lim.length) out.push(h('ul', { class: 'muted' }, lim.map(function (l) { return h('li', { text: l }); })));
    return out;
  }
  function renderCompetition(b) {
    var box = $('comp-body'); clear(box); $('comp-error').textContent = '';
    $('competition').hidden = false;
    var pages = b.pages || [];
    var kw = pages.length === 1 && pages[0].keyword ? '"' + pages[0].keyword + '"' : 'each page\'s search';
    $('comp-title').textContent = 'Who ranks for ' + kw + ' in ' + marketName(b.market);
    // the reason Google results were not checked is shown once, not on every line that mentions it
    var reason = b.serpSource && !b.serpSource.provider ? (b.serpSource.reason || 'Automatic discovery of Google results is off on this server; only the pages you listed are compared.') : null;
    var dup = function (t) { return !!reason && String(t).indexOf(reason) >= 0; };
    if (reason) box.appendChild(h('p', { class: 'muted', text: 'Google results were not checked. ' + reason }));
    if (b.status === 'skipped' || b.status === 'failed') box.appendChild(h('p', { class: b.status === 'failed' ? 'error' : 'muted', text: (b.error && b.error.message) || (b.notes || []).join(' ') || 'The comparison did not run.' }));
    if (pages.length === 1) benchPageEl(pages[0], b.market, dup).forEach(function (el) { box.appendChild(el); });
    else pages.forEach(function (bp, i) {
      box.appendChild(h('details', { open: i === 0 ? '' : null }, h('summary', { text: bp.url + (bp.keyword ? ' · "' + bp.keyword + '"' : '') + ' · ' + (bp.gaps || []).length + ' differences' }), benchPageEl(bp, b.market, dup)));
    });
    (b.notes || []).forEach(function (n) { var t = reason ? n.replace(reason, '').trim() : n; if (b.status === 'completed' && t) box.appendChild(h('p', { class: 'muted', text: t })); });
    $('comp-rerun').hidden = !plan && !b.auditId && !b.siteAuditId;
  }
  $('comp-rerun-go').addEventListener('click', function () {
    var src = plan || bench; if (!src) return;
    var auditId = src.auditId, siteAuditId = src.siteAuditId;
    if (!auditId && !siteAuditId) return;
    runPipeline(function () { return Promise.resolve({ id: auditId || siteAuditId }); }, !!siteAuditId, true);
  });

  // ------------------------------------------------------------ keyword suggestion (the form)
  function suggestKeyword() {
    var url = $('url').value.trim(), site = document.querySelector('input[name="scope"]:checked').value === 'site';
    if (!url || site || kwTouched) return;
    $('kw-hint').textContent = '(looking it up…)';
    api(CB, '/keyword-suggestion', { method: 'POST', headers: headers(true), body: JSON.stringify({ url: url }) }).then(function (r) {
      if (kwTouched || $('url').value.trim() !== url) return;
      $('kw').value = r.keyword || '';
      $('kw-hint').textContent = r.keyword ? '(from ' + (SOURCE[r.source] || words(r.source)) + '; you can change it)' : '(none found: type the search you want this page to rank for)';
    }).catch(function () { if (!kwTouched) $('kw-hint').textContent = '(type the search you want this page to rank for)'; });
  }
  $('url').addEventListener('change', suggestKeyword);
  $('kw').addEventListener('input', function () { kwTouched = !!$('kw').value.trim(); if (!kwTouched) $('kw-hint').textContent = ''; });
  api(CB, '/providers', { headers: headers() }).then(function (pv) {
    var m = pv.defaults && pv.defaults.market, sel = $('market');
    if (m && sel.querySelector('option[value="' + m.country + '|' + m.language + '"]')) sel.value = m.country + '|' + m.language;
    $('comp-note').textContent = pv.serp && pv.serp.configured
      ? 'The top ' + ((pv.defaults && pv.defaults.topN) || 5) + ' Google results for the keyword (your own site excluded, results via ' + (pv.serp.label || 'a search results service') + ') are read and compared with your page before the plan is made.'
      : (pv.serp && pv.serp.reason) || 'Automatic discovery of Google results is off on this server. Competitor pages you list here are still compared.';
  }).catch(function () { /* the note keeps its default text */ });

  // ------------------------------------------------------------ results
  function renderResults() {
    var rep = plan.report, o = rep.overview, recs = rep.recommendations;
    $('results').hidden = false; updateApproved();
    var by = o.byPriority || {};
    var tiles = [[o.pages, 'pages'], [o.averageSeoScore == null ? 'n/a' : o.averageSeoScore, 'average SEO score'], [recs.length, 'recommendations']];
    PRIORITIES.forEach(function (p) { if (by[p]) tiles.push([by[p], p]); });
    clear($('summary')); tiles.forEach(function (t) { $('summary').appendChild(h('div', { class: 'tile' }, h('b', { text: String(t[0]) }), h('span', { text: t[1] }))); });
    clear($('filters'));
    ['all'].concat(PRIORITIES).forEach(function (p) {
      var n = p === 'all' ? recs.length : recs.filter(function (r) { return r.priority === p; }).length;
      if (p !== 'all' && !n) return;
      var b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(filter === p), text: p + ' (' + n + ')' });
      b.addEventListener('click', function () { filter = p; renderResults(); });
      $('filters').appendChild(b);
    });
    var box = $('recs'); clear(box);
    var shown = recs.filter(function (r) { return filter === 'all' || r.priority === filter; });
    if (!shown.length) box.appendChild(h('p', { class: 'muted', text: 'No recommendations in this group.' }));
    shown.forEach(function (r) { box.appendChild(recCard(r)); });
    clear($('links'));
    $('links').appendChild(h('a', { href: A2 + '/' + plan.id + '/report?format=markdown', target: '_blank', rel: 'noopener', text: 'Download the plan as Markdown' }));
    $('links').appendChild(document.createTextNode(' · '));
    $('links').appendChild(h('a', { href: '/audit/', target: '_blank', rel: 'noopener', text: 'Open the full audit UI' }));
  }
  function basedOn(c) {
    if (!c) return null;
    var head = 'Based on competitors: ' + c.coverage.count + ' of ' + c.coverage.of + ' pages read' + (c.coverage.includesTop1 ? ', including the top result,' : '') + ' for "' + (c.keyword || 'this search') + '"' + (c.source === 'user_urls' ? ' (pages you listed)' : '');
    return h('div', { class: 'based' }, h('strong', { text: head }), h('ul', null, c.items.map(function (i) { return h('li', null, safeLink(i.url, who(i)), ': ' + i.observed); })));
  }
  function recCard(r) {
    var ev = r.evidence || {};
    var d = h('details', null, h('summary', { text: 'Evidence and how to verify' }),
      ev.observed ? h('p', null, h('strong', { text: 'Observed: ' }), ev.observed) : null,
      ev.affectedSection ? h('p', null, h('strong', { text: 'Section: ' }), ev.affectedSection) : null,
      (ev.quotes || []).map(function (q) { return h('blockquote', { text: q }); }),
      (ev.sourceRuleIds || []).length ? h('p', { class: 'meta', text: 'Audit rules: ' + ev.sourceRuleIds.join(', ') }) : null,
      r.affectedUrls && r.affectedUrls.length ? h('p', { class: 'meta', text: 'Pages: ' + r.affectedUrls.join(', ') }) : null,
      r.verification ? h('p', null, h('strong', { text: 'Verify: ' }), r.verification.howToVerify) : null,
      r.requiresResearch ? h('p', { class: 'meta', text: 'Needs research before acting (not verified by this tool).' }) : null);
    return h('div', { class: 'rec ' + r.priority },
      h('h4', null, h('span', { class: 'badge ' + r.priority, text: r.priority }), r.title),
      h('p', { class: 'meta', text: words(r.category) + ' · ' + (r.scope === 'site' ? 'whole site' : r.pageUrl) + ' · effort ' + r.effort + (r.developerAction ? ' · developer work' : '') }),
      h('p', null, h('strong', { text: 'Issue: ' }), r.issue),
      h('p', null, h('strong', { text: 'Do this: ' }), r.recommendedAction),
      basedOn(ev.competitors),
      h('p', { class: 'meta', text: 'Why this priority: ' + r.priorityReason + (r.origin === 'ai' ? ' · AI suggestion: review before use' : '') }), d, reviewButtons(r));
  }

  // ---- human approval (step 4): records the decision on the plan; nothing is changed on any website
  function reviewButtons(r) {
    var box = h('div', { class: 'actions' }, h('span', { class: 'badge status ' + r.status, text: r.status }));
    ['approved', 'rejected', 'pending'].forEach(function (st) {
      var b = h('button', { type: 'button', text: st === 'approved' ? 'Approve' : st === 'rejected' ? 'Reject' : 'Reset', class: r.status === st ? 'on' : '' });
      b.addEventListener('click', function () {
        b.disabled = true;
        api(A2, '/' + plan.id + '/recommendations/' + r.id, { method: 'PATCH', headers: headers(true), body: JSON.stringify({ status: st }) })
          .then(function () { r.status = st; renderResults(); })
          .catch(function (e) { $('draft-error').textContent = e.message; b.disabled = false; });
      });
      box.appendChild(b);
    });
    return box;
  }
  function updateApproved() {
    var n = plan ? plan.report.recommendations.filter(function (x) { return x.status === 'approved'; }).length : 0;
    $('approved-count').textContent = n ? n + ' approved recommendation' + (n === 1 ? '' : 's') + ' will be drafted.' : 'Approve the recommendations you want drafted, then generate drafts.';
    $('make-drafts').disabled = !n;
  }

  // ------------------------------------------------------------ Agent 3: drafts from approved recommendations
  var DR = '/api/v1/page-drafts', draft = null;
  function codeBlock(t) { return h('pre', { text: t }); }
  function changeEl(c) {
    var btns = h('div', { class: 'actions' }, h('span', { class: 'badge status ' + c.status, text: c.status }));
    ['accepted', 'rejected', 'proposed'].forEach(function (st) {
      var b = h('button', { type: 'button', class: c.status === st ? 'on' : '', text: st === 'accepted' ? 'Accept' : st === 'rejected' ? 'Reject' : 'Reset' });
      function send(confirmFacts) {
        return api(DR, '/' + draft.id + '/changes/' + c.id, { method: 'PATCH', headers: headers(true), body: JSON.stringify({ status: st, confirmFacts: confirmFacts }) });
      }
      b.addEventListener('click', function () {
        var held = st === 'accepted' && c.unconfirmedFacts && c.unconfirmedFacts.length;
        if (held && !window.confirm('Check these before accepting:\n\n' + c.unconfirmedFacts.map(function (f) { return '- ' + f.detail; }).join('\n') + '\n\nAccept anyway?')) return;
        b.disabled = true;
        send(!!held)
          .catch(function (e) {
            // a draft made before the guard existed: the server found the figures at accept time
            if (st === 'accepted' && /confirmFacts/.test(e.message) && window.confirm(e.message.replace(/ Accept it again with confirmFacts.*$/, '') + '\n\nAccept anyway?')) return send(true);
            throw e;
          })
          .then(function (d) { draft = d; renderDraft(); }).catch(function (e) { $('draft-error').textContent = e.message; b.disabled = false; });
      });
      btns.appendChild(b);
    });
    return h('div', { class: 'chg' },
      h('div', null, h('strong', { text: c.id + ' · ' + words(c.type) }), document.createTextNode(' · from ' + c.recommendationId + ' · '), c.origin === 'ai' ? h('span', { class: 'ai-tag', text: 'AI draft, review before use' }) : document.createTextNode('rules-based')),
      c.target ? h('p', { class: 'meta', text: 'Target: ' + c.target + (c.placement ? ' · ' + c.placement : '') }) : null,
      c.before !== null ? [h('div', { class: 'lab', text: 'Before' }), codeBlock(c.before)] : null,
      h('div', { class: 'lab', text: 'After' }), codeBlock(c.after),
      h('p', { class: 'meta', text: 'Basis: ' + c.basis }),
      c.unconfirmedFacts && c.unconfirmedFacts.length ? h('div', { class: 'ai-tag' }, h('strong', { text: 'Confirm before accepting: ' }), document.createTextNode(c.unconfirmedFacts.map(function (f) { return f.detail; }).join(' '))) : null,
      c.placeholders.length ? h('p', { class: 'meta', text: 'You need to supply: ' + c.placeholders.join('; ') }) : null, btns);
  }
  // ------------------------------------------------------------ Agent 4: independent re-audit of the accepted changes
  var RA = '/api/v1/draft-audits';
  function acceptedCount() { var n = 0; if (draft) draft.report.pages.forEach(function (p) { p.changes.forEach(function (c) { if (c.status === 'accepted') n++; }); }); return n; }
  function updateReaudit() {
    $('reaudit-box').hidden = !draft;
    var n = acceptedCount();
    $('reaudit').disabled = !n;
    $('reaudit').textContent = n ? 'Re-audit ' + n + ' accepted change' + (n === 1 ? '' : 's') : 'Accept at least one change to re-audit';
  }
  var OUTCOME = { improved: 'Improved', partly_improved: 'Partly improved', no_change: 'No change', worse: 'Got worse', not_measurable: 'Audit cannot measure this', not_applied: 'Could not be applied', confirmed_in_copy: 'Confirmed in the page copy', check_failed: 'Direct check failed' };
  function scoreTile(label, b, a) {
    var d = b == null || a == null ? '' : ' (' + (a - b >= 0 ? '+' : '') + Math.round((a - b) * 10) / 10 + ')';
    return h('div', { class: 'tile' }, h('b', { text: (b == null ? 'n/a' : b) + ' → ' + (a == null ? 'n/a' : a) + d }), h('span', { text: label }));
  }
  function renderReaudit(doc) {
    var box = $('reaudit-out'); clear(box); showHandoff(doc);
    var r = doc.report, s = r.summary;
    box.appendChild(h('p', null, h('strong', { text: s.changesApplied + ' applied, ' + s.changesNotApplied + ' not applied. ' }), document.createTextNode('Audit rules improved: ' + s.improvedRules + '; got worse: ' + s.regressedRules + '.')));
    r.pages.forEach(function (p) {
      box.appendChild(h('h3', { text: p.pageUrl }));
      if (p.status !== 'completed') { box.appendChild(h('p', { class: 'error', text: 'Not re-audited: ' + (p.error || 'unknown error') })); return; }
      box.appendChild(h('div', { class: 'tiles' }, scoreTile('SEO score, before → after', p.before.seo, p.after.seo), scoreTile('AIO readiness', p.before.aio, p.after.aio), scoreTile('Words of main content', p.before.words, p.after.words)));
      if (p.verdicts.length) {
        box.appendChild(h('h3', { text: 'Each recommendation' }));
        p.verdicts.forEach(function (v) {
          box.appendChild(h('div', { class: 'chg' }, h('div', null, h('span', { class: 'badge status ' + (v.outcome === 'improved' || v.outcome === 'confirmed_in_copy' ? 'accepted' : v.outcome === 'worse' || v.outcome === 'check_failed' ? 'rejected' : ''), text: OUTCOME[v.outcome] || v.outcome }), h('strong', { text: v.recommendationId + ' ' + v.title })),
            h('p', { class: 'meta', text: v.explanation + ' (' + v.changeIds.join(', ') + ')' }),
            v.checks && v.checks.length ? h('ul', { class: 'plain' }, v.checks.reduce(function (all, c) { return all.concat(c.items.map(function (i) { return h('li', { text: (i.passed ? '✓ ' : i.caveat ? '• ' : '✗ ') + c.changeId + ': ' + i.name + ' — ' + i.detail }); })); }, [])) : null));
        });
      }
      if (p.improved.length) box.appendChild(h('div', null, h('h3', { text: 'Rules that improved' }), h('ul', { class: 'plain' }, p.improved.map(function (d) { return h('li', { text: d.ruleName + ': ' + d.before + ' → ' + d.after }); }))));
      if (p.regressed.length) box.appendChild(h('div', null, h('h3', { text: 'Rules that got worse' }), h('ul', { class: 'plain' }, p.regressed.map(function (d) { return h('li', { text: d.ruleName + ': ' + d.before + ' → ' + d.after }); }))));
      if (p.editorial && p.editorial.length) box.appendChild(h('div', null, h('h3', { text: 'Editorial checks (a language model\'s second opinion; it can vary between runs)' }), h('ul', { class: 'plain' }, p.editorial.map(function (d) { return h('li', { text: d.ruleName + ': ' + d.before + ' → ' + d.after }); }))));
      if (p.ai && p.ai.requested && p.ai.note) box.appendChild(h('p', { class: 'muted', text: p.ai.note }));
      if (p.stillNeedsWork.length) box.appendChild(h('div', null, h('h3', { text: 'Still needs work' }), h('ul', { class: 'plain' }, p.stillNeedsWork.map(function (i) { return h('li', { text: i.text }); }))));
    });
    box.appendChild(h('p', { class: 'muted' }, h('a', { href: RA + '/' + doc.id + '/report?format=markdown', target: '_blank', rel: 'noopener', text: 'Download the re-audit as Markdown' }), document.createTextNode(' · ' + r.notes[1])));
  }
  $('reaudit').addEventListener('click', function () {
    if (!draft) return;
    $('reaudit-error').textContent = ''; $('reaudit').disabled = true; clear($('reaudit-out')); $('reaudit-out').textContent = 'Fetching the page and auditing it twice…';
    api(RA, '', { method: 'POST', headers: headers(true), body: JSON.stringify({ draftId: draft.id, aiAssist: $('reaudit-ai').checked }) })
      .then(function (doc) { renderReaudit(doc); saveRun({ reauditId: doc.id }); })
      .catch(function (e) { clear($('reaudit-out')); $('reaudit-error').textContent = e.message; })
      .then(updateReaudit);
  });

  function renderDraft() {
    updateReaudit();
    var box = $('drafts'); clear(box);
    var r = draft.report, cv = r.coverage;
    box.appendChild(h('p', null, h('strong', { text: cv.changes + ' change' + (cv.changes === 1 ? '' : 's') }), document.createTextNode(' drafted from ' + cv.drafted + ' of ' + cv.approved + ' approved recommendations' + (cv.ai ? ' (' + cv.ai + ' written by AI)' : '') + '. ' + cv.notDrafted + ' could not be drafted.')));
    r.pages.forEach(function (p) {
      box.appendChild(h('h3', { text: p.pageUrl }));
      p.changes.forEach(function (c) { box.appendChild(changeEl(c)); });
      box.appendChild(h('details', null, h('summary', { text: 'Page preview with these changes marked' }), h('div', { class: 'preview', text: p.preview })));
    });
    if (r.notDrafted.length) {
      box.appendChild(h('h3', { text: 'Not drafted' }));
      box.appendChild(h('ul', { class: 'plain' }, r.notDrafted.map(function (n) { return h('li', null, h('strong', { text: n.recommendationId + ' ' }), document.createTextNode(n.title + ': ' + n.reason)); })));
    }
    var ai = r.ai;
    box.appendChild(h('p', { class: 'muted', text: ai.requested ? 'AI: ' + (ai.ran ? ai.provider + (ai.model ? ' (' + ai.model + ')' : '') + ', ' + ai.accepted + ' of ' + ai.proposed + ' proposals accepted' + (ai.estimatedCostUsd != null ? ', about $' + ai.estimatedCostUsd : '') + '.' : 'requested but did not run.') + (ai.note ? ' ' + ai.note : '') : 'AI was not used: every draft is rules-based.' }));
    box.appendChild(h('p', { class: 'muted' }, h('a', { href: DR + '/' + draft.id + '/report?format=markdown', target: '_blank', rel: 'noopener', text: 'Download the drafts as Markdown' }), document.createTextNode(' · Drafts are proposals; nothing is published. Agent 4 will re-audit them.')));
  }
  $('make-drafts').addEventListener('click', function () {
    if (!plan) return;
    $('draft-error').textContent = ''; $('make-drafts').disabled = true; clear($('drafts')); clear($('reaudit-out')); $('drafts').textContent = 'Drafting…';
    api(DR, '', { method: 'POST', headers: headers(true), body: JSON.stringify({ planId: plan.id, useAi: $('draft-ai').checked }) })
      .then(function (d) { draft = d; renderDraft(); saveRun({ draftId: d.id }); })
      .catch(function (e) { clear($('drafts')); $('draft-error').textContent = e.message; })
      .then(function () { updateApproved(); });
  });

  // ------------------------------------------------------------ form
  Array.prototype.forEach.call(document.querySelectorAll('input[name="scope"]'), function (r) {
    r.addEventListener('change', function () {
      var site = document.querySelector('input[name="scope"]:checked').value === 'site';
      $('pages-wrap').hidden = !site; $('kw-wrap').hidden = site; $('kw-site-note').hidden = !site; $('comp-urls-wrap').hidden = site; $('ctype-wrap').hidden = site;
      if (!site) suggestKeyword();
    });
  });
  $('form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var url = $('url').value.trim();
    $('form-error').textContent = '';
    if (!url) { $('form-error').textContent = 'Enter a URL.'; return; }
    var site = document.querySelector('input[name="scope"]:checked').value === 'site', pages = Number($('pages').value);
    gscRun = false;
    runPipeline(function (token) { return startAgent1(url, site, pages, token); }, site);
  });

  /** Shared by the URL form and the Search Console flow: an audit (started or already running), then the plan. */
  function runPipeline(starter, site, refresh) {
    var token = ++run; plan = null; draft = null; bench = null; filter = 'all'; lastLog = ''; seenLog = {};
    clear($('drafts')); $('draft-error').textContent = '';
    $('go').disabled = true; $('gsc-improve').disabled = true; $('comp-rerun-go').disabled = true; $('results').hidden = true; $('competition').hidden = true; $('run-error').textContent = '';
    $('pipeline').hidden = false; clear($('log')); clear($('pages-box'));
    step(1, 'waiting', 'Waiting'); step('c', 'waiting', 'Waiting'); step(2, 'waiting', 'Waiting');
    var audit = null;
    starter(token)
      .then(function (a) { if (token !== run) return null; audit = a; return startBenchmark(a, site, token, refresh); })
      .then(function (b) { if (token !== run || !audit) return null; return startAgent2(audit, site, b); })
      .then(function (p) {
        if (!p || token !== run) return;
        plan = p; var n = p.report.recommendations.length;
        var backed = p.report.recommendations.filter(function (r) { return r.evidence && r.evidence.competitors; }).length;
        step(2, 'done', n + ' recommendations' + (backed ? ' (' + backed + ' based on competitors)' : '')); log('Agent 2 finished: ' + n + ' recommendations. Nothing was changed on your site.');
        renderResults(); if (bench) renderCompetition(bench);
        saveRun({ planId: p.id, benchmarkId: bench && bench.id, label: $('url').value.trim() || 'Search Console pages' }); $('go').disabled = false; $('gsc-improve').disabled = false; $('comp-rerun-go').disabled = false;
        $('pipeline').scrollIntoView({ block: 'start' });
      })
      .catch(function (e) {
        if (token !== run) return;
        var m = e.status === 401 ? 'Sign in first (top of the page), or enter an API key.' : e.message;
        step($('d2').textContent === 'Waiting' ? 1 : 2, 'failed', m); fail(m); $('gsc-improve').disabled = false; $('comp-rerun-go').disabled = false;
      });
  }

  // ------------------------------------------------------------ Search Console: pages that already get impressions
  var GSC = '/api/v1/gsc', snapshotId = null;
  function gscErr(e) { $('gsc-error').textContent = e.status === 401 ? 'Sign in first (top of the page), or enter an API key.' : e.message; }
  function gscCall(path, method, body) {
    return api(GSC, path, { method: method || 'GET', headers: headers(!!body), body: body ? JSON.stringify(body) : undefined });
  }
  function loadGsc() {
    $('gsc-error').textContent = '';
    gscCall('/status').then(function (s) {
      var q = new URLSearchParams(location.search), r = q.get('gsc');
      if (r === 'connected') $('gsc-error').textContent = '';
      else if (r === 'denied') $('gsc-error').textContent = 'Google sign-in was cancelled.';
      else if (r === 'error') $('gsc-error').textContent = 'Connecting failed (' + (q.get('reason') || 'unknown') + '). Try "Connect Search Console" again.';
      $('gsc-connect').hidden = !s.configured || s.connected; $('gsc-connect').textContent = s.needsReconnect ? 'Reconnect Search Console' : 'Connect Search Console';
      if (s.needsReconnect) { $('gsc-status').textContent = 'Your Search Console sign-in has expired. Reconnect to continue.'; $('gsc-error').textContent = ''; ['gsc-site', 'gsc-days', 'gsc-find'].forEach(function (id) { $(id).hidden = true; }); $('auto-box').hidden = true; return; }
      ['gsc-site', 'gsc-days', 'gsc-find'].forEach(function (id) { $(id).hidden = !s.connected; }); $('auto-box').hidden = !s.connected;
      $('gsc-status').textContent = !s.configured ? (s.note || 'Search Console is not configured on the server.')
        : s.connected ? 'Connected to Search Console (read-only: RankPilot can look at your data but cannot change anything).'
        : 'Not connected. Connect once with your Google account; RankPilot only gets read-only access.';
      if (s.connected) loadSites();
    }).catch(function (e) { $('gsc-status').textContent = 'Search Console is unavailable.'; gscErr(e); });
  }
  function loadSites() {
    gscCall('/properties').then(function (d) {
      var sel = $('gsc-site'); clear(sel);
      d.sites.forEach(function (s) { sel.appendChild(h('option', { value: s.siteUrl, text: s.siteUrl + ' (' + s.permissionLevel + ')' })); });
      if (!d.sites.length) $('gsc-error').textContent = 'This Google account has no Search Console properties.';
    }).catch(function (e) {
      $('gsc-error').textContent = e.message + (e.status === 401 || e.status === 403 ? '' : '');
      $('gsc-connect').hidden = false; $('gsc-connect').textContent = 'Reconnect Search Console';
    });
  }
  $('gsc-connect').addEventListener('click', function () {
    $('gsc-error').textContent = '';
    gscCall('/connect', 'POST', {}).then(function (d) { location.href = d.url; }).catch(gscErr);
  });
  $('gsc-find').addEventListener('click', function () {
    var site = $('gsc-site').value; if (!site) return;
    $('gsc-error').textContent = ''; $('gsc-find').disabled = true; $('gsc-opps').textContent = 'Reading Search Console data…'; $('gsc-improve').hidden = true;
    gscCall('/sync', 'POST', { siteUrl: site, days: Number($('gsc-days').value) }).then(function (snap) {
      snapshotId = snap.id;
      return gscCall('/opportunities?snapshotId=' + snap.id);
    }).then(renderOpps).catch(function (e) { $('gsc-opps').textContent = ''; gscErr(e); }).then(function () { $('gsc-find').disabled = false; });
  });
  var KIND = { low_ctr: 'low click-through rate', striking_distance: 'near the first page', declining: 'losing clicks' };
  function renderOpps(d) {
    var box = $('gsc-opps'); clear(box);
    box.appendChild(h('p', { class: 'muted', text: d.snapshot.totals.pages + ' pages had impressions between ' + d.snapshot.startDate + ' and ' + d.snapshot.endDate + ' (' + d.snapshot.totals.impressions + ' impressions, ' + d.snapshot.totals.clicks + ' clicks). ' + d.opportunities.length + ' look worth improving.' }));
    d.opportunities.slice(0, 15).forEach(function (o) {
      box.appendChild(h('div', { class: 'rec low' },
        h('h4', { text: o.url }),
        h('p', { class: 'meta', text: o.kinds.map(function (k) { return KIND[k]; }).join(' · ') + ' · about ' + o.estimatedExtraClicks + ' possible extra clicks (an estimate)' }),
        h('p', { class: 'meta', text: o.metrics.impressions + ' impressions · ' + o.metrics.clicks + ' clicks · CTR ' + (o.metrics.ctr * 100).toFixed(1) + '% · position ' + o.metrics.position.toFixed(1) }),
        o.reasons.map(function (r) { return h('p', { text: r }); }),
        o.topQueries.length ? h('p', { class: 'meta', text: 'Top queries: ' + o.topQueries.map(function (q) { return q.query + ' (' + q.impressions + ')'; }).join(', ') }) : null));
    });
    box.appendChild(h('p', { class: 'muted', text: d.notes.join(' ') }));
    $('gsc-improve').hidden = !d.opportunities.length;
  }
  $('gsc-improve').addEventListener('click', function () {
    if (!snapshotId) return;
    gscRun = true;
    runPipeline(function (token) {
      step(1, 'running', 'Starting audits of the top pages…'); log('Search Console pages selected; Agent 1 started on the top pages.');
      return gscCall('/improve', 'POST', { snapshotId: snapshotId, top: 10 }).then(function (r) { return pollAudit(r.siteAuditId, true, token); });
    }, true);
  });
  // ------------------------------------------------------------ run history (this browser only)
  var HKEY = 'rankpilot.runs.v1', lastReaudit = null, curRun = null;
  function readRuns() { try { return JSON.parse(localStorage.getItem(HKEY) || '[]') || []; } catch (e) { return []; } }
  function writeRuns(r) { try { localStorage.setItem(HKEY, JSON.stringify(r.slice(0, 12))); } catch (e) { /* storage blocked: history is optional */ } }
  function saveRun(patch) {
    var runs = readRuns();
    if (patch.planId && (!curRun || curRun.planId !== patch.planId)) { curRun = { planId: patch.planId, at: new Date().toISOString(), label: patch.label || '' }; runs.unshift(curRun); }
    if (!curRun) return;
    Object.keys(patch).forEach(function (k) { if (patch[k]) curRun[k] = patch[k]; });
    var i = runs.findIndex(function (r) { return r.planId === curRun.planId; });
    if (i >= 0) runs[i] = curRun; else runs.unshift(curRun);
    writeRuns(runs); renderHistory();
  }
  function renderHistory() {
    var runs = readRuns(), box = $('history-list'); $('history').hidden = !runs.length; clear(box);
    runs.forEach(function (r) {
      var b = h('button', { type: 'button', text: 'Open' });
      b.addEventListener('click', function () { openRun(r); });
      box.appendChild(h('div', { class: 'pg' }, h('span', { class: 'u', text: (r.label || 'Run') + ' · ' + new Date(r.at).toLocaleString() }), h('span', { class: 'st', text: [r.benchmarkId ? 'competitors' : '', r.planId ? 'plan' : '', r.draftId ? 'drafts' : '', r.reauditId ? 're-audit' : ''].filter(Boolean).join(' · ') }), h('div', { class: 'actions' }, b)));
    });
  }
  function openRun(r) {
    curRun = r; $('run-error').textContent = '';
    var hd = { headers: headers() };
    $('competition').hidden = true; bench = null;
    if (r.benchmarkId) api(CB, '/' + r.benchmarkId, hd).then(function (b) { bench = b; renderCompetition(b); }).catch(function () { /* the comparison may have expired */ });
    api(A2, '/' + r.planId, hd).then(function (p) { plan = p; filter = 'all'; renderResults(); if (bench) renderCompetition(bench); return r.draftId ? api(DR, '/' + r.draftId, hd) : null; })
      .then(function (d) { draft = d; if (d) renderDraft(); else { clear($('drafts')); updateReaudit(); } return r.reauditId ? api(RA, '/' + r.reauditId, hd) : null; })
      .then(function (a) { if (a) renderReaudit(a); else clear($('reaudit-out')); $('results').scrollIntoView({ block: 'start' }); })
      .catch(function (e) { $('run-error').textContent = 'That run could not be opened (' + e.message + '). It may have been removed from the server.'; });
  }

  // ------------------------------------------------------------ Agent 5: change pack for hand-off
  var HO = '/api/v1/handoff';
  function showHandoff(doc) { lastReaudit = doc; $('handoff-box').hidden = !(doc && doc.report && doc.report.summary && doc.report.summary.changesApplied > 0); clear($('handoff-out')); }
  $('handoff-make').addEventListener('click', function () {
    if (!lastReaudit) return;
    $('handoff-error').textContent = ''; $('handoff-make').disabled = true; clear($('handoff-out')); $('handoff-out').textContent = 'Preparing the change pack…';
    api(HO, '', { method: 'POST', headers: headers(true), body: JSON.stringify({ reauditId: lastReaudit.id, onlyVerified: $('handoff-verified').checked }) }).then(function (pack) {
      var box = $('handoff-out'); clear(box);
      var s = pack.summary || (pack.report && pack.report.summary) || {};
      box.appendChild(h('p', null, h('strong', { text: 'Change pack ready. ' }), document.createTextNode(Object.keys(s).filter(function (k) { return typeof s[k] === 'number'; }).map(function (k) { return k.replace(/([A-Z])/g, ' $1').toLowerCase() + ': ' + s[k]; }).join(' · '))));
      box.appendChild(h('p', null,
        h('a', { href: HO + '/' + pack.id + '/report?format=html', target: '_blank', rel: 'noopener', text: 'Open the printable change pack' }), document.createTextNode(' · '),
        h('a', { href: HO + '/' + pack.id + '/report?format=markdown', target: '_blank', rel: 'noopener', text: 'Download as Markdown' }), document.createTextNode(' · '),
        h('a', { href: HO + '/' + pack.id + '/report?format=json', target: '_blank', rel: 'noopener', text: 'JSON' })));
      box.appendChild(h('p', { class: 'muted', text: 'Apply the changes in your CMS yourself. Nothing has been published or changed on your website.' }));
      saveRun({ handoffId: pack.id });
      showPr(pack);
    }).catch(function (e) { clear($('handoff-out')); $('handoff-error').textContent = e.message; }).then(function () { $('handoff-make').disabled = false; });
  });

  // ------------------------------------------------------------ GitHub: sign in, choose a repository, open a pull request
  var GH = '/api/v1/github', ghUser = null, ghRepos = [], handoffDoc = null, prPreview = null;
  function ghOpts(method, body) { return { method: method, headers: headers(!!body), body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' }; }
  function loadGithub() {
    var msg = new URLSearchParams(location.search).get('github');
    api(GH, '/status', ghOpts('GET')).then(function (s) {
      ghUser = s.user;
      $('gh-login').hidden = !s.configured || !!s.user;
      $('gh-install').hidden = !s.user; $('gh-install').href = s.installUrl || '#';
      $('gh-logout').hidden = !s.user; $('gh-repo').hidden = true; clear($('gh-repo'));
      if (!s.configured) { $('gh-status').textContent = 'GitHub is not set up on this server yet, so pull requests are not available.'; return null; }
      if (!s.user) { $('gh-status').textContent = 'Not connected. Connect GitHub to let RankPilot propose your changes as a pull request.'; return null; }
      $('gh-status').textContent = 'Signed in as ' + s.user.login + '.';
      return api(GH, '/repos', ghOpts('GET')).then(function (r) {
        ghRepos = r.repos || []; var sel = $('gh-repo');
        if (!ghRepos.length) { $('gh-status').textContent = 'Signed in as ' + s.user.login + ', but no repository is shared yet. Choose repositories, then reload this page.'; return; }
        ghRepos.forEach(function (x, i) { sel.appendChild(h('option', { value: String(i), text: x.fullName + (x.private ? ' (private)' : '') })); });
        sel.hidden = false;
        $('gh-status').textContent = 'Signed in as ' + s.user.login + '. Pull requests will go to the repository chosen here.' + (msg === 'install' ? ' (Install the app on a repository first.)' : '');
      });
    }).catch(function (e) { $('gh-error').textContent = e.message; $('gh-status').textContent = 'GitHub could not be checked.'; })
      .then(function () { if (typeof updatePrState === 'function') updatePrState(); });
  }
  $('gh-logout').addEventListener('click', function () { api(GH, '/logout', ghOpts('POST', {})).then(loadGithub).catch(function (e) { $('gh-error').textContent = e.message; }); });
  function chosenRepo() { var i = Number($('gh-repo').value); return ghRepos[i] || null; }

  var prBusy = false, prDone = false;
  function prChanges() {
    var n = 0, pages = 0;
    ((handoffDoc && handoffDoc.report && handoffDoc.report.pages) || []).forEach(function (p) {
      var k = (p.changes || []).filter(function (c) { return !(c.verdict && c.verdict.doNotPublish) && c.decision !== 'skipped'; }).length;
      if (k) { n += k; pages++; }
    });
    return { changes: n, pages: pages };
  }
  // The button is enabled only when a pull request can be made, and the line under it always says why when it is not.
  function updatePrState() {
    if (!handoffDoc) return;
    var c = prChanges(), why = '';
    $('pr-summary').textContent = c.changes + ' accepted change' + (c.changes === 1 ? '' : 's') + ' on ' + c.pages + ' page' + (c.pages === 1 ? '' : 's') + ' will go in one pull request.';
    if (prBusy) why = '';
    else if (prDone) why = '';
    else if (!c.changes) why = 'There is nothing to put in a pull request: every change was skipped or marked worse by the re-audit.';
    else if (!ghUser) why = 'Connect GitHub (in "Your website\'s code on GitHub" at the top of the page) to open a pull request.';
    else if (!chosenRepo()) why = 'Choose a repository in "Your website\'s code on GitHub" at the top of the page. If none is listed, click "Choose repositories" and add one on GitHub.';
    $('pr-why').textContent = why;
    $('pr-open').disabled = !!why || prBusy || prDone;
    $('pr-preview').disabled = !!why || prBusy;
  }
  function showPr(doc) {
    handoffDoc = doc; prPreview = null; prDone = false; clear($('pr-out')); $('pr-error').textContent = '';
    $('pr-box').hidden = !prChanges().changes && !((doc && doc.report && doc.report.pages) || []).length;
    updatePrState();
  }
  $('gh-repo').addEventListener('change', updatePrState);
  function prRequest(dryRun) {
    var repo = chosenRepo();
    if (!ghUser) return Promise.reject(new Error('Connect GitHub first.'));
    if (!repo) return Promise.reject(new Error('Choose a repository first.'));
    return api(GH, '/publish-all', ghOpts('POST', { handoffId: handoffDoc.id, installationId: repo.installationId, repo: repo.fullName, dryRun: dryRun }));
  }
  function renderPr(o) {
    var box = $('pr-out'); clear(box);
    box.appendChild(h('p', { class: 'muted', text: o.note + ' Repository ' + o.repo + ', base branch ' + o.base + '.' }));
    if (o.reason) box.appendChild(h('p', { class: 'error', text: o.reason }));
    (o.pages || []).forEach(function (p) {
      box.appendChild(h('h3', { text: p.pageUrl }));
      (p.results || []).forEach(function (r) {
        box.appendChild(h('div', { class: 'chg' }, h('div', null, h('span', { class: 'badge status ' + (r.status === 'applied' ? 'accepted' : 'rejected'), text: r.status === 'applied' ? 'applied in code' : 'not applied' }), h('strong', { text: ' ' + r.changeId + ' · ' + words(r.type) + (r.file ? ' · ' + r.file : '') })), r.reason ? h('p', { class: 'meta', text: 'Why not applied: ' + r.reason }) : null));
      });
      (p.hunks || []).forEach(function (x) {
        box.appendChild(h('div', { class: 'chg' }, h('div', null, h('strong', { text: x.changeId + ' in ' + x.file })), h('div', { class: 'lab', text: 'Before' }), codeBlock(x.search), h('div', { class: 'lab', text: 'After' }), codeBlock(x.replace)));
      });
    });
    if (o.pullRequest) box.appendChild(h('p', null, h('strong', { text: 'Pull request opened: ' }), h('a', { href: o.pullRequest.url, target: '_blank', rel: 'noopener', text: o.pullRequest.url })));
  }
  function prRun(dryRun) {
    $('pr-error').textContent = ''; prBusy = true; updatePrState(); clear($('pr-out'));
    $('pr-out').textContent = dryRun ? 'Reading your repository and preparing the edits for all pages… this can take a few minutes.' : 'Preparing the changes and opening the pull request… this can take a few minutes.';
    return prRequest(dryRun).then(function (o) {
      prPreview = o; renderPr(o);
      if (!dryRun && o.pullRequest) prDone = true;
      else if (!o.canOpen && o.reason) $('pr-why').textContent = o.reason;
    }).catch(function (e) { clear($('pr-out')); $('pr-error').textContent = e.message; })
      .then(function () { prBusy = false; updatePrState(); });
  }
  $('pr-preview').addEventListener('click', function () { if (handoffDoc) prRun(true); });
  $('pr-open').addEventListener('click', function () {
    var repo = chosenRepo(), c = prChanges();
    if (!handoffDoc || !repo) return;
    if (!window.confirm('Open one pull request on ' + repo.fullName + ' with all ' + c.changes + ' accepted changes (' + c.pages + ' pages)?\n\nIt adds a new branch. Nothing is merged or published until you merge it on GitHub.')) return;
    prRun(false);
  });
  // loaded once the sign-in gate (loop.js) says this browser may use RankPilot
  window.addEventListener('rp:signed-in', loadGithub);

  // ------------------------------------------------------------ Autopilot: weak pages -> plan -> drafts -> re-audit -> change pack
  var AP = '/api/v1/autopilot', apRun = 0;
  var APICON = { pending: '○', running: '◔', done: '✓', failed: '✗', skipped: '–' };
  function renderAuto(r) {
    var ol = $('auto-steps'); clear(ol);
    (r.steps || []).forEach(function (s) {
      ol.appendChild(h('li', { class: 'step ' + (s.status === 'pending' ? 'waiting' : s.status) }, h('span', { class: 'ico', text: APICON[s.status] || '○' }), h('div', null, h('strong', { text: s.label || words(s.name) }), h('span', { class: 'det', text: s.detail || '' }))));
    });
    var wp = $('auto-weak'); clear(wp);
    if ((r.weakPages || []).length) {
      wp.appendChild(h('h3', { text: 'Weakest pages found' }));
      r.weakPages.forEach(function (p) {
        wp.appendChild(h('div', { class: 'rec medium' }, h('h4', { text: (p.rank ? '#' + p.rank + ' ' : '') + p.url }),
          h('p', { class: 'meta', text: (p.score != null ? 'Audit score ' + p.score : 'Not audited') + ' · ' + (p.impressions != null ? p.impressions + ' impressions · ' + p.clicks + ' clicks' : '') + (p.position != null ? ' · position ' + Number(p.position).toFixed(1) : '') }),
          h('p', { text: p.whyWeak || (p.reasons || []).join(' ') })));
      });
    }
  }
  function pollAuto(id, token) {
    return new Promise(function (resolve, reject) {
      (function tick() {
        if (token !== apRun) return;
        api(AP, '/' + id, { headers: headers() }).then(function (r) {
          if (token !== apRun) return; renderAuto(r); showResume(r);
          if (r.status === 'completed') return resolve(r);
          if (r.status === 'failed') return reject(new Error((r.error && (r.error.message || r.error)) || 'The autopilot run failed.'));
          setTimeout(tick, 2500);
        }).catch(reject);
      })();
    });
  }
  $('auto-go').addEventListener('click', function () {
    var site = $('gsc-site').value; if (!site) return;
    var token = ++apRun; $('auto-error').textContent = ''; $('auto-go').disabled = true; clear($('auto-steps')); clear($('auto-weak'));
    api(AP, '', { method: 'POST', headers: headers(true), body: JSON.stringify({ siteUrl: site, days: Number($('gsc-days').value), top: Number($('auto-top').value), useAi: $('auto-ai').checked, autoApprove: true }) })
      .then(function (d) { return pollAuto(d.id, token); })
      .then(function (r) {
        curRun = null; saveRun({ planId: r.planId, draftId: r.draftId, reauditId: r.reauditId, label: 'Autopilot · ' + site });
        var hd = { headers: headers() };
        return api(A2, '/' + r.planId, hd).then(function (p) { plan = p; filter = 'all'; renderResults(); return r.draftId ? api(DR, '/' + r.draftId, hd) : null; })
          .then(function (d) { draft = d; if (d) renderDraft(); return r.reauditId ? api(RA, '/' + r.reauditId, hd) : null; })
          .then(function (a) { if (a) renderReaudit(a); $('results').scrollIntoView({ block: 'start' }); });
      })
      .catch(function (e) { $('auto-error').textContent = e.status === 401 ? 'Sign in first (top of the page), or enter an API key.' : e.message; })
      .then(function () { $('auto-go').disabled = false; });
  });
  // ------------------------------------------------------------ resume a failed autopilot run
  var lastAutoId = null;
  function showResume(r) { lastAutoId = r.id; var failedReaudit = (r.steps || []).some(function (s) { return s.name === 'reaudit' && s.status === 'failed'; }); $('auto-resume').hidden = !(r.status === 'failed' || failedReaudit); }
  $('auto-resume').addEventListener('click', function () {
    if (!lastAutoId) return;
    var token = ++apRun; $('auto-error').textContent = ''; $('auto-resume').disabled = true; $('auto-go').disabled = true;
    api(AP, '/' + lastAutoId + '/resume', { method: 'POST', headers: headers(true), body: '{}' })
      .then(function (d) { return pollAuto(d.id, token); })
      .then(function (r) {
        curRun = null; saveRun({ planId: r.planId, draftId: r.draftId, reauditId: r.reauditId, label: 'Autopilot (resumed)' });
        var hd = { headers: headers() };
        return api(A2, '/' + r.planId, hd).then(function (p) { plan = p; filter = 'all'; renderResults(); return r.draftId ? api(DR, '/' + r.draftId, hd) : null; })
          .then(function (d) { draft = d; if (d) renderDraft(); return r.reauditId ? api(RA, '/' + r.reauditId, hd) : null; })
          .then(function (a) { if (a) renderReaudit(a); $('results').scrollIntoView({ block: 'start' }); });
      })
      .catch(function (e) { $('auto-error').textContent = e.message; })
      .then(function () { $('auto-resume').disabled = false; $('auto-go').disabled = false; });
  });

  // ------------------------------------------------------------ search gap scan: every page with impressions
  var SG = '/api/v1/search-gaps';
  var GAPKIND = { description: 'meta description', title: 'title', answer_block: 'answer line under the heading' };
  function renderScan(r) {
    var out = $('scan-out'); clear(out);
    var sm = r.summary || { scanned: 0, gaps: 0, unreachable: 0 };
    $('scan-status').textContent = r.status + ': ' + (r.progress ? r.progress.done + ' of ' + r.progress.total + ' pages checked' : '') + ' · ' + sm.gaps + ' with a gap · ' + sm.unreachable + ' could not be reached';
    if ((r.templates || []).length) {
      out.appendChild(h('h3', { text: 'Fixes that repeat across a page template (change the template once)' }));
      r.templates.forEach(function (t) {
        out.appendChild(h('div', { class: 'rec high' },
          h('h4', { text: t.pattern }),
          h('p', { class: 'meta', text: t.pagesWithGap + ' of ' + t.pagesScanned + ' scanned pages of this shape · ' + t.impressions + ' impressions together · gap in the ' + (GAPKIND[t.kind] || t.kind) }),
          h('p', null, h('strong', { text: 'Rule for your developer: ' }), document.createTextNode(t.rule)),
          h('p', null, h('strong', { text: 'Example output on ' + t.example.url.replace(/^https?:\/\/[^/]+/, '') + ': ' }), document.createTextNode(t.example.proposed || '(see the page)'))));
      });
      out.appendChild(h('h3', { text: 'Pages' }));
    }
    (r.pages || []).filter(function (p) { return p.status === 'gap' || p.status === 'unreachable'; }).forEach(function (p) {
      out.appendChild(h('div', { class: 'rec ' + (p.status === 'gap' ? 'medium' : 'optional') }, h('h4', { text: p.url }),
        h('p', { class: 'meta', text: p.impressions + ' impressions · ' + p.clicks + ' clicks · position ' + Number(p.position).toFixed(1) + (p.status === 'unreachable' ? ' · page did not respond (' + (p.error || '') + ')' : '') }),
        (p.gaps || []).map(function (g) { return h('p', null, h('strong', { text: 'Add "' + g.term + '" to the ' + (GAPKIND[g.kind] || g.kind) + ': ' }), document.createTextNode(g.proposed || '(no safe proposal; see the recommendation)')); })));
    });
  }
  $('scan-go').addEventListener('click', function () {
    var site = $('gsc-site').value; if (!site) return;
    $('scan-error').textContent = ''; $('scan-go').disabled = true; clear($('scan-out')); $('scan-status').textContent = 'Starting…';
    api(SG, '', { method: 'POST', headers: headers(true), body: JSON.stringify({ siteUrl: site, days: Number($('gsc-days').value), maxPages: Number($('scan-max').value) }) }).then(function (d) {
      return new Promise(function (resolve, reject) {
        (function tick() {
          api(SG, '/' + d.id, { headers: headers() }).then(function (r) { renderScan(r); if (r.status === 'completed') return resolve(r); if (r.status === 'failed') return reject(new Error((r.error && (r.error.message || r.error)) || 'The scan failed.')); setTimeout(tick, 3000); }).catch(reject);
        })();
      });
    }).catch(function (e) { $('scan-error').textContent = e.status === 401 ? 'Sign in first (top of the page), or enter an API key.' : e.message; }).then(function () { $('scan-go').disabled = false; });
  });

  renderHistory();

  window.addEventListener('rp:signed-in', loadGsc);
})();
