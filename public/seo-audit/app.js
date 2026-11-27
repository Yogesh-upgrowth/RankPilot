/* SEO & AIO Auditor UI. No dependencies. All page-derived text is inserted with textContent and DOM APIs, never as raw HTML strings. */
(function () {
  'use strict';
  var API = '/api/v1/seo-audits';
  var $ = function (id) { return document.getElementById(id); };
  var pollTimer = null;
  var currentId = null;

  // ---------------------------------------------------------------- helpers
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') el.className = attrs[k];
      else if (k === 'text') el.textContent = attrs[k];
      else if (attrs[k] !== undefined && attrs[k] !== null) el.setAttribute(k, attrs[k]);
    });
    // children may be nodes, strings, null/false (skipped) or arrays of those (flattened)
    function add(c) {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) { c.forEach(add); return; }
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    for (var i = 2; i < arguments.length; i++) add(arguments[i]);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function key() { try { return sessionStorage.getItem('rp_api_key') || ''; } catch (e) { return ''; } }
  function saveKey(v) { try { if (v) sessionStorage.setItem('rp_api_key', v); } catch (e) { /* storage unavailable: key is used for this request only */ } }
  function headers(json) {
    var hd = { accept: 'application/json' };
    if (json) hd['content-type'] = 'application/json';
    var k = $('apikey').value.trim() || key();
    if (k) hd['x-api-key'] = k;
    return hd;
  }
  function api(path, opts) {
    return fetch(API + path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok) {
          var e = new Error((body && body.error && body.error.message) || ('Request failed (' + res.status + ')'));
          e.status = res.status; throw e;
        }
        return body;
      });
    });
  }
  /** Only official Google documentation links are rendered as links. */
  function safeHref(u) { return /^https:\/\/developers\.google\.com\/(search|crawling)\//.test(u || '') ? u : null; }
  function scoreClass(s) { return s === null || s === undefined ? 'none' : s >= 75 ? 'good' : s >= 60 ? 'okay' : 'poor'; }
  /** the same rating bands as the server's scoring config (90 / 75 / 60) */
  function band(s) { return s === null || s === undefined ? null : s >= 90 ? 'excellent' : s >= 75 ? 'good' : s >= 60 ? 'needs_improvement' : 'poor'; }
  function fmtScore(s) { return s === null || s === undefined ? 'n/a' : String(Math.round(s)); }
  function pct(x) { return x === null || x === undefined ? 'n/a' : Math.round(x) + '%'; }
  function short(v, n) { var s; try { s = typeof v === 'string' ? v : JSON.stringify(v, null, 2); } catch (e) { s = String(v); } if (s === undefined) s = 'null'; return s.length > n ? s.slice(0, n) + '…' : s; }

  // shared with plan.js (the improvement-plan UI); plan.js only uses these three
  window.RP = { h: h, clear: clear, headers: headers };
  function mountPlan(parent, ref) { if (window.RPPlan) window.RPPlan.mount(parent, ref); }

  // ---------------------------------------------------------------- progress
  var ICON = { pending: '○', running: '◔', done: '✓', failed: '✗', skipped: '–' };
  function renderStages(a) {
    var ol = $('stages'); clear(ol);
    (a.stages || []).forEach(function (s) {
      ol.appendChild(h('li', { class: 'st-' + s.status },
        h('span', { class: 'ico', 'aria-hidden': 'true', text: ICON[s.status] || '○' }),
        h('span', { text: s.label + (s.status === 'running' ? '…' : '') }),
        s.detail ? h('span', { class: 'det', text: s.detail }) : null));
    });
  }

  function stopPolling() { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } }
  function poll(id) {
    stopPolling();
    api('/' + id, { headers: headers() }).then(function (a) {
      if (id !== currentId) return;
      renderStages(a);
      if (a.status === 'completed') { finish(id); }
      else if (a.status === 'failed') {
        $('progress-error').textContent = (a.error && a.error.message) || 'The audit failed.';
        $('go').disabled = false; loadHistory();
      } else { pollTimer = setTimeout(function () { poll(id); }, 800); }
    }).catch(function (e) {
      $('progress-error').textContent = e.message; $('go').disabled = false;
    });
  }
  function finish(id) {
    api('/' + id + '/report', { headers: headers() }).then(function (r) {
      if (id !== currentId) return;
      renderResults(r); $('go').disabled = false; loadHistory();
    }).catch(function (e) { $('progress-error').textContent = e.message; $('go').disabled = false; });
  }

  // ---------------------------------------------------------------- results
  function scoreCard(label, score, rating, note) {
    return h('div', { class: 'score' },
      h('div', { class: 'lbl', text: label }),
      h('div', { class: 'num ' + scoreClass(score), text: fmtScore(score) }),
      h('div', { class: 'rating', text: rating ? rating.replace(/_/g, ' ') : 'not available' }),
      note ? h('div', { class: 'muted', text: note }) : null);
  }

  function findingEl(f) {
    var src = safeHref(f.source && f.source.url);
    var aff = [f.affects.seo ? 'SEO score' : null, f.affects.aio ? 'AIO score' : null].filter(Boolean).join(' + ') || 'neither score';
    var details = h('details', { class: 'finding' },
      h('summary', null,
        h('span', { class: 'rid', text: f.ruleId }),
        h('span', { class: 'ttl', text: f.ruleName }),
        h('span', { class: 'badge ' + f.status, text: f.status.replace('_', ' ') }),
        h('span', { class: 'badge ' + f.severity, text: f.severity })),
      h('div', { class: 'body' },
        h('p', { text: f.explanation }),
        h('dl', null,
          h('dt', { text: 'Evidence' }), h('dd', null, h('pre', { text: short(f.evidence && f.evidence.observed, 1500) })),
          f.evidence && f.evidence.location ? h('dt', { text: 'Where' }) : null, f.evidence && f.evidence.location ? h('dd', { text: f.evidence.location }) : null,
          f.recommendedAction ? h('dt', { text: 'Recommendation' }) : null, f.recommendedAction ? h('dd', { text: f.recommendedAction }) : null,
          h('dt', { text: 'Checked by' }), h('dd', { text: f.validationMethod.replace(/_/g, ' ') + ' · confidence ' + (f.confidence === 0 ? 'n/a' : f.confidence) + ' · affects ' + aff }),
          h('dt', { text: 'Google source' }),
          h('dd', null, src ? h('a', { href: src, target: '_blank', rel: 'noopener noreferrer', text: f.source.title }) : (f.source ? f.source.title : ''), f.source ? ' — ' + f.source.section : ''))));
    return details;
  }

  function recEl(r) {
    var src = safeHref(r.source && r.source.url);
    return h('details', { class: 'finding' },
      h('summary', null,
        h('span', { class: 'rid', text: '#' + r.rank }),
        h('span', { class: 'ttl', text: r.title }),
        h('span', { class: 'badge ' + r.severity, text: r.severity }),
        h('span', { class: 'badge', text: 'effort ' + r.effort })),
      h('div', { class: 'body' },
        h('p', { text: r.action }),
        h('p', { class: 'muted', text: 'Not applied automatically. Rule ' + r.ruleId + ' · confidence ' + r.confidence }),
        src ? h('a', { href: src, target: '_blank', rel: 'noopener noreferrer', text: r.source.title }) : null));
  }

  function renderResults(report) {
    var o = report.overview, dash = $('dash'); clear(dash);
    if (fromSite) { var back = h('button', { type: 'button', class: 'link back', text: '← Back to the site summary' }); back.addEventListener('click', function () { renderSite(fromSite); }); dash.appendChild(back); }
    var c = report.coverage;
    var card = h('div', { class: 'card' });
    card.appendChild(h('h2', { text: o.pageTitle || o.finalUrl }));
    card.appendChild(h('p', { class: 'muted', text: o.submittedUrl + (o.finalUrl !== o.submittedUrl ? ' → ' + o.finalUrl : '') + ' · HTTP ' + o.httpStatus + ' · audited ' + new Date(o.auditedAt).toLocaleString() + ' · knowledge base v' + o.knowledgeBaseVersion }));
    card.appendChild(h('div', { class: 'scores' },
      scoreCard('Technical & on-page health', o.overallSeoScore, o.overallRating, report.scores.overall.capsApplied.length ? 'Capped — see notes' : 'Not a ranking prediction'),
      scoreCard('AIO readiness', o.aioReadinessScore, o.aioRating, 'Internal assessment'),
      h('div', { class: 'score' }, h('div', { class: 'lbl', text: 'Audit coverage' }), h('div', { class: 'num', text: pct(o.coveragePct) }),
        h('div', { class: 'muted', text: c.evaluated + ' evaluated · ' + c.dataUnavailable + ' lacked data · ' + c.needsManualReview + ' need a human · ' + c.notApplicable + ' n/a' }))));
    card.appendChild(h('div', { class: 'chips' },
      h('span', { class: 'chip bad', text: report.criticalFindings.length + ' critical / high' }),
      h('span', { class: 'chip bad', text: c.failed + ' failed' }),
      h('span', { class: 'chip warn', text: c.warning + ' warnings' }),
      h('span', { class: 'chip good', text: c.passed + ' passed' }),
      h('span', { class: 'chip', text: c.notVerifiable + ' unverifiable' }),
      h('span', { class: 'chip', text: c.notApplicable + ' not applicable' })));
    if (report.scores.overall.note && report.scores.overall.capsApplied.length) card.appendChild(h('div', { class: 'note warn', text: report.scores.overall.note }));
    if (report.scores.aio.capsApplied.length) card.appendChild(h('div', { class: 'note warn', text: report.scores.aio.note }));
    if (o.overallSeoScore === null) card.appendChild(h('div', { class: 'note warn', text: report.scores.overall.note }));
    var rr = report.rankingReadiness;
    if (rr) {
      var rbox = h('div', { class: 'note warn' });
      rbox.appendChild(h('strong', { text: 'What this score does not cover. ' }));
      rbox.appendChild(document.createTextNode(rr.summary));
      var rlist = h('ul', { class: 'drivers' });
      rr.drivers.forEach(function (d) {
        var tag = d.status === 'assessed' ? 'assessed' : d.status === 'partly_assessed' ? 'partly assessed' : 'not assessed';
        rlist.appendChild(h('li', null,
          h('strong', { text: d.name + ': ' }),
          document.createTextNode(tag + (d.issuesFound ? ' · ' + d.issuesFound + ' issue' + (d.issuesFound === 1 ? '' : 's') : '') + (d.whatItTakes ? ' — ' + d.whatItTakes : ''))));
      });
      rbox.appendChild(rlist);
      card.appendChild(rbox);
    }

    var tbody = h('tbody');
    report.scores.categories.forEach(function (k) {
      tbody.appendChild(h('tr', null,
        h('td', { text: k.label }),
        h('td', null, k.score === null ? '—' : h('div', { class: 'bar', title: String(k.score) }, h('span', { style: 'width:' + Math.max(0, Math.min(100, k.score)) + '%' }))),
        h('td', { text: k.score === null ? '—' : String(Math.round(k.score)) }),
        h('td', { text: k.baseWeight ? k.effectiveWeight + ' / ' + k.baseWeight : '—' }),
        h('td', { text: k.coverage === null ? '—' : Math.round(k.coverage * 100) + '%' }),
        h('td', { text: k.counts.passed + ' / ' + k.counts.warning + ' / ' + k.counts.failed + ' / ' + k.counts.notVerifiable }),
        h('td', { class: 'muted', text: k.note })));
    });
    card.appendChild(h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, ['Category', '', 'Score', 'Weight used', 'Coverage', 'Pass / warn / fail / unverifiable', 'Note'].map(function (t) { return h('th', { text: t }); }))), tbody)));
    dash.appendChild(card);
    dash.appendChild(oppCard('What to do next', 'Beyond the failed and warned checks below, so a clean score still comes with a to-do list. It never changes a score.', report.improvementOpportunities));
    mountPlan(dash, { auditId: report.auditId, userContext: { targetKeyword: (o.inputs && o.inputs.targetKeyword) || undefined, targetAudience: (o.inputs && o.inputs.targetAudience) || undefined, contentType: (o.inputs && o.inputs.contentType) || undefined } });

    // findings
    var groups = [
      ['Critical', report.criticalFindings], ['Failed', report.failedChecks], ['Warnings', report.warnings],
      ['Passed', report.passedChecks], ['Unverifiable', report.unverifiableChecks], ['Recommendations', report.recommendations]
    ];
    var list = h('div'); var tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Filter findings' });
    function show(idx) {
      clear(list);
      Array.prototype.forEach.call(tabs.children, function (b, i) { b.setAttribute('aria-pressed', String(i === idx)); });
      var items = groups[idx][1];
      if (!items.length) list.appendChild(h('p', { class: 'muted', text: 'Nothing in this group.' }));
      items.forEach(function (f) { list.appendChild(idx === 5 ? recEl(f) : findingEl(f)); });
    }
    groups.forEach(function (g, i) {
      var b = h('button', { type: 'button', class: 'tab', 'aria-pressed': 'false', text: g[0] + ' (' + g[1].length + ')' });
      b.addEventListener('click', function () { show(i); });
      tabs.appendChild(b);
    });
    var fcard = h('div', { class: 'card' }, h('h2', { text: 'Findings' }), tabs, list);
    dash.appendChild(fcard);
    show(report.criticalFindings.length ? 0 : report.warnings.length ? 2 : 3);

    // technical / content / aio detail + limitations
    var lim = h('div', { class: 'card' }, h('h2', { text: 'Limitations of this audit' }), h('ul', null, o.limitations.map(function (t) { return h('li', { text: t }); })));
    lim.appendChild(h('p', { class: 'muted', text: report.scores.methodology }));
    var dl = h('p', null, h('a', { href: API + '/' + report.auditId + '/report', target: '_blank', rel: 'noopener', text: 'Full JSON report' }), ' · ', h('a', { href: API + '/' + report.auditId + '/report?format=markdown', target: '_blank', rel: 'noopener', text: 'Markdown report' }), ' (open in a new tab; send the x-api-key header if your server requires one).');
    lim.appendChild(dl);
    dash.appendChild(lim);
    $('results').hidden = false;
    $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---------------------------------------------------------------- history
  function loadHistory() {
    loadSiteHistory();
    api('?limit=20', { headers: headers() }).then(function (r) {
      var box = $('history'); clear(box);
      if (!r.items.length) { box.appendChild(h('p', { class: 'muted', text: 'No audits yet.' })); return; }
      var tb = h('tbody');
      r.items.forEach(function (a) {
        var btn = h('button', { type: 'button', class: 'hist-link', text: a.submittedUrl });
        btn.addEventListener('click', function () { fromSite = null; $('site-progress').hidden = true; $('stages').hidden = false; openAudit(a.id); });
        tb.appendChild(h('tr', null,
          h('td', null, a.status === 'completed' ? btn : h('span', { text: a.submittedUrl })),
          h('td', { text: a.status }),
          h('td', { text: fmtScore(a.scores.overallSeoScore) }),
          h('td', { text: fmtScore(a.scores.aioReadinessScore) }),
          h('td', { text: new Date(a.createdAt).toLocaleString() })));
      });
      box.appendChild(h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ['URL', 'Status', 'SEO', 'AIO', 'When'].map(function (t) { return h('th', { text: t }); }))), tb)));
    }).catch(function (e) {
      var box = $('history'); clear(box); box.appendChild(h('p', { class: 'error', text: e.status === 401 ? 'An API key is required: enter it under "Options and access".' : e.message }));
    });
  }
  function openAudit(id) {
    currentId = id; stopPolling(); $('progress').hidden = false; $('results').hidden = true; $('progress-error').textContent = '';
    api('/' + id, { headers: headers() }).then(function (a) {
      $('progress-url').textContent = a.submittedUrl; renderStages(a);
      if (a.status === 'completed') finish(id); else if (a.status === 'failed') $('progress-error').textContent = (a.error && a.error.message) || 'The audit failed.'; else poll(id);
    }).catch(function (e) { $('progress-error').textContent = e.message; });
    try { history.replaceState(null, '', '#/audit/' + id); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- submit
  $('audit-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var url = $('url').value.trim(); $('form-error').textContent = '';
    var sc = scope();
    if (sc === 'list') { submitSite(); return; }
    if (!url) { $('form-error').textContent = 'Enter a page URL.'; return; }
    if (sc === 'site') { submitSite(); return; }
    saveKey($('apikey').value.trim());
    var body = { url: url, options: { linkCheck: $('o-links').checked, pageSpeed: $('o-psi').checked, aiAssist: $('o-ai').checked } };
    if ($('keyword').value.trim()) body.targetKeyword = $('keyword').value.trim();
    if ($('audience').value.trim()) body.targetAudience = $('audience').value.trim();
    if ($('ctype').value) body.contentType = $('ctype').value;
    $('go').disabled = true; $('results').hidden = true; $('progress-error').textContent = ''; fromSite = null; $('site-progress').hidden = true; $('stages').hidden = false;
    api('', { method: 'POST', headers: headers(true), body: JSON.stringify(body) }).then(function (a) {
      currentId = a.id; $('progress').hidden = false; $('progress-url').textContent = a.submittedUrl; renderStages(a);
      try { history.replaceState(null, '', '#/audit/' + a.id); } catch (e) { /* ignore */ }
      poll(a.id);
    }).catch(function (e) {
      $('form-error').textContent = e.status === 401 ? 'An API key is required: enter it under "Options and access".' : e.message; $('go').disabled = false;
    });
  });
  // ---------------------------------------------------------------- site sample (several pages of one site)
  var fromSite = null; // the site audit the open page audit was reached from (for the back button)
  function scope() { var r = document.querySelector('input[name="scope"]:checked'); return r ? r.value : 'page'; }
  Array.prototype.forEach.call(document.querySelectorAll('input[name="scope"]'), function (r) {
    r.addEventListener('change', function () { $('urls').hidden = scope() !== 'list'; $('url').required = scope() !== 'list'; });
  });

  function submitSite() {
    var sc = scope();
    var body = { options: { linkCheck: $('o-links').checked, pageSpeed: $('o-psi').checked, aiAssist: $('o-ai').checked } };
    if (sc === 'list') {
      var list = $('urls').value.split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
      if (!list.length) { $('form-error').textContent = 'Enter at least one URL.'; return; }
      if (list.length > 10) { $('form-error').textContent = 'At most 10 URLs can be audited at once (you entered ' + list.length + ').'; return; }
      body.urls = list;
    } else { body.url = $('url').value.trim(); body.pages = Number($('pages').value); }
    if ($('keyword').value.trim()) body.targetKeyword = $('keyword').value.trim();
    if ($('audience').value.trim()) body.targetAudience = $('audience').value.trim();
    if ($('ctype').value) body.contentType = $('ctype').value;
    saveKey($('apikey').value.trim());
    $('go').disabled = true; $('results').hidden = true; $('progress-error').textContent = ''; fromSite = null;
    api('/site', { method: 'POST', headers: headers(true), body: JSON.stringify(body) }).then(function (a) {
      currentId = a.id; $('progress').hidden = false;
      try { history.replaceState(null, '', '#/site/' + a.id); } catch (e) { /* ignore */ }
      pollSite(a.id);
    }).catch(function (e) {
      $('form-error').textContent = e.status === 401 ? 'An API key is required: enter it under "Options and access".' : e.message; $('go').disabled = false;
    });
  }

  function renderSiteProgress(s) {
    var box = $('site-progress'); clear(box); box.hidden = false; $('stages').hidden = true;
    $('progress-url').textContent = (s.mode === 'list' ? s.pagesRequested + ' URLs' : s.startUrl) + ' · ' +
      (s.status === 'selecting' || s.status === 'queued' ? 'choosing pages…' : s.status === 'auditing' ? 'auditing pages…' : s.status);
    if (s.selection) box.appendChild(h('p', { class: 'muted', text: s.selection.note }));
    s.pages.forEach(function (p) {
      var state = p.status === 'completed' ? 'Done' : p.status === 'failed' ? 'Failed: ' + ((p.error && p.error.message) || 'see the audit') : (p.stage || 'Waiting in the queue…');
      box.appendChild(h('div', { class: 'pg' },
        h('span', { class: 'u', text: p.url }),
        h('span', { class: 'mini-score', text: p.seoScore === null || p.seoScore === undefined ? '' : fmtScore(p.seoScore) }),
        h('span', { class: 'st', text: state }),
        h('div', { class: 'bar' }, h('span', { style: 'width:' + Math.max(0, Math.min(100, p.progress)) + '%' }))));
    });
  }

  function pollSite(id) {
    stopPolling();
    api('/site/' + id, { headers: headers() }).then(function (s) {
      if (id !== currentId) return;
      renderSiteProgress(s);
      if (s.status === 'completed') { renderSite(s); $('go').disabled = false; loadHistory(); }
      else if (s.status === 'failed') { $('progress-error').textContent = (s.error && s.error.message) || 'The site audit failed.'; $('go').disabled = false; loadHistory(); }
      else { pollTimer = setTimeout(function () { pollSite(id); }, 1000); }
    }).catch(function (e) { $('progress-error').textContent = e.message; $('go').disabled = false; });
  }

  function openSite(id) {
    currentId = id; stopPolling(); fromSite = null; $('progress').hidden = false; $('results').hidden = true; $('progress-error').textContent = '';
    try { history.replaceState(null, '', '#/site/' + id); } catch (e) { /* ignore */ }
    pollSite(id);
  }

  function openPageFromSite(s, auditId) {
    fromSite = s; $('stages').hidden = false; $('site-progress').hidden = true; openAudit(auditId);
  }

  function oppCard(title, intro, list) {
    var c = h('div', { class: 'card' }, h('h2', { text: title }));
    if (intro) c.appendChild(h('p', { class: 'muted', text: intro }));
    if (!list || !list.length) { c.appendChild(h('p', { class: 'muted', text: 'Nothing to add.' })); return c; }
    list.forEach(function (x) {
      var kind = x.kind === 'needs_data' ? 'needs data' : x.kind === 'optional' ? 'optional' : 'fix';
      c.appendChild(h('details', { class: 'finding' },
        h('summary', null, h('span', { class: 'ttl', text: x.title }), h('span', { class: 'badge ' + (x.impact === 'high' ? 'high' : x.impact === 'medium' ? 'medium' : 'low'), text: x.impact + ' impact' }), h('span', { class: 'badge', text: kind })),
        h('div', { class: 'body' },
          h('p', null, h('strong', { text: 'Do this: ' }), document.createTextNode(x.action)),
          h('p', null, h('strong', { text: 'Why: ' }), document.createTextNode(x.why)),
          h('p', { class: 'muted', text: 'Evidence: ' + x.evidence }),
          x.urls && x.urls.length ? h('ul', null, x.urls.slice(0, 25).map(function (u) { return h('li', { text: u }); })) : null)));
    });
    return c;
  }

  function renderSite(s) {
    var sum = s.summary, dash = $('dash'); clear(dash);
    var card = h('div', { class: 'card' });
    card.appendChild(h('h2', { text: 'Site sample: ' + s.startUrl }));
    card.appendChild(h('p', { class: 'muted', text: s.selection ? s.selection.note : '' }));
    card.appendChild(h('div', { class: 'scores' },
      scoreCard('Average SEO score', sum.averageSeoScore, band(sum.averageSeoScore), sum.pagesScored + ' of ' + sum.pagesRequested + ' pages scored'),
      scoreCard('Lowest page', sum.lowest ? sum.lowest.seoScore : null, band(sum.lowest ? sum.lowest.seoScore : null), sum.lowest ? sum.lowest.url : 'no page was scored'),
      scoreCard('Average AIO readiness', sum.averageAioScore, band(sum.averageAioScore), 'Internal assessment'),
      h('div', { class: 'score' }, h('div', { class: 'lbl', text: 'Spread' }), h('div', { class: 'num', text: sum.spread === null ? 'n/a' : String(Math.round(sum.spread)) }),
        h('div', { class: 'muted', text: 'highest minus lowest scored page' }))));

    var tb = h('tbody');
    sum.rows.forEach(function (r) {
      var btn = h('button', { type: 'button', class: 'hist-link', text: r.url });
      btn.addEventListener('click', function () { openPageFromSite(s, r.auditId); });
      tb.appendChild(h('tr', null,
        h('td', null, r.status === 'completed' ? btn : h('span', { text: r.url })),
        h('td', { text: r.seoScore === null ? 'n/a' : String(Math.round(r.seoScore)) }),
        h('td', { text: r.aioScore === null ? 'n/a' : String(Math.round(r.aioScore)) }),
        h('td', { text: r.status === 'completed' ? r.failed + ' / ' + r.warnings : '—' }),
        h('td', { class: 'muted', text: r.note || (r.httpStatus ? 'HTTP ' + r.httpStatus : '') })));
    });
    card.appendChild(h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, ['Page', 'SEO', 'AIO', 'Failed / warnings', 'Note'].map(function (t) { return h('th', { text: t }); }))), tb)));
    dash.appendChild(card);

    var rep = h('div', { class: 'card' }, h('h2', { text: 'Issues repeated across pages' }));
    if (!sum.repeatedIssues.length) rep.appendChild(h('p', { class: 'muted', text: 'No scored issue appears on more than one audited page.' }));
    sum.repeatedIssues.forEach(function (i) {
      var src = safeHref(i.source && i.source.url);
      rep.appendChild(h('details', { class: 'finding' },
        h('summary', null, h('span', { class: 'rid', text: i.ruleId }), h('span', { class: 'ttl', text: i.ruleName }),
          h('span', { class: 'badge ' + i.status, text: i.status }), h('span', { class: 'badge ' + i.severity, text: i.severity }),
          h('span', { class: 'badge', text: i.pages + ' of ' + i.of + ' pages' })),
        h('div', { class: 'body' },
          i.recommendation ? h('p', { text: i.recommendation }) : null,
          h('ul', null, i.urls.map(function (u) { return h('li', { text: u }); })),
          src ? h('a', { href: src, target: '_blank', rel: 'noopener noreferrer', text: i.source.title }) : null)));
    });
    dash.appendChild(rep);

    var cross = h('div', { class: 'card' }, h('h2', { text: 'Across the audited pages' }));
    if (!sum.crossPage.length) cross.appendChild(h('p', { class: 'muted', text: 'No duplicate titles, descriptions, main headings or shared canonicals were found among the audited pages.' }));
    sum.crossPage.forEach(function (f) {
      var src = safeHref(f.source && f.source.url);
      cross.appendChild(h('details', { class: 'finding' },
        h('summary', null, h('span', { class: 'ttl', text: f.id.replace(/_/g, ' ') }), h('span', { class: 'badge ' + f.severity, text: f.severity })),
        h('div', { class: 'body' }, h('p', { text: f.explanation }), h('ul', null, f.urls.map(function (u) { return h('li', { text: u }); })),
          src ? h('a', { href: src, target: '_blank', rel: 'noopener noreferrer', text: f.source.title }) : null)));
    });
    cross.appendChild(h('p', { class: 'muted', text: 'These are findings only: they do not change any page score.' }));
    dash.appendChild(cross);
    dash.appendChild(oppCard('What to do next across the site', 'A to-do list built from the audited pages, ordered by impact. It never changes a score.', sum.opportunities));
    mountPlan(dash, { siteAuditId: s.id });

    dash.appendChild(h('div', { class: 'card' }, h('h2', { text: 'About this sample' }), h('ul', null, sum.notes.map(function (n) { return h('li', { text: n }); })),
      h('p', null, h('a', { href: API + '/site/' + s.id, target: '_blank', rel: 'noopener', text: 'Site summary JSON' }), ' (send the x-api-key header if your server requires one).')));
    $('results').hidden = false; $('stages').hidden = true;
    $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function loadSiteHistory() {
    api('/sites?limit=10', { headers: headers() }).then(function (r) {
      var box = $('site-history'); clear(box);
      if (!r.items.length) { box.appendChild(h('p', { class: 'muted', text: 'No site audits yet.' })); return; }
      var tb = h('tbody');
      r.items.forEach(function (a) {
        var btn = h('button', { type: 'button', class: 'hist-link', text: a.startUrl });
        btn.addEventListener('click', function () { openSite(a.id); });
        tb.appendChild(h('tr', null, h('td', null, btn), h('td', { text: a.status + ' · ' + a.mode }), h('td', { text: fmtScore(a.averageSeoScore) }),
          h('td', { text: a.lowest ? fmtScore(a.lowest.seoScore) : 'n/a' }), h('td', { text: new Date(a.createdAt).toLocaleString() })));
      });
      box.appendChild(h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ['Start URL', 'Status', 'Avg SEO', 'Lowest', 'When'].map(function (t) { return h('th', { text: t }); }))), tb)));
    }).catch(function () { /* the page audit history already explains auth errors */ });
  }

  $('hist-refresh').addEventListener('click', function () { loadHistory(); });

  loadHistory();
  var m = /^#\/audit\/([a-f0-9]{24})$/.exec(location.hash);
  if (m) openAudit(m[1]);
  var siteHash = location.hash.indexOf('#/site/') === 0 ? location.hash.slice(7) : '';
  if (/^[a-f0-9]{24}$/.test(siteHash)) openSite(siteHash);
})();
