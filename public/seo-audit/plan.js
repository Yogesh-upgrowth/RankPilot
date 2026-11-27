/* Improvement plan UI (Agent 2). No dependencies. Page-derived text is only ever inserted with textContent / DOM APIs. Proposals are shown as
   proposals: nothing here edits a website, and approving a recommendation only records the decision. */
(function () {
  'use strict';
  var API = '/api/v1/seo-improvement-plans';
  var RP = window.RP;
  if (!RP) return;
  var h = RP.h, clear = RP.clear;

  function call(method, path, body) {
    var opts = { method: method, headers: RP.headers(!!body) };
    if (body) opts.body = JSON.stringify(body);
    return fetch(API + path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) { var e = new Error((data && data.error && data.error.message) || ('Request failed (' + res.status + ')')); e.status = res.status; throw e; }
        return data;
      });
    });
  }
  function words(s) { return String(s || '').replace(/_/g, ' '); }
  function list(items, cls) { return items && items.length ? h('ul', { class: cls || 'plain' }, items.map(function (t) { return h('li', { text: t }); })) : null; }
  function field(label, value) { return value ? h('p', null, h('strong', { text: label + ' ' }), document.createTextNode(value)) : null; }

  var PRIORITIES = ['critical', 'high', 'medium', 'low', 'optional'];

  function visualEl(v) {
    return h('div', { class: 'note' },
      h('strong', { text: 'Proposed visual (' + v.type + '). ' }), document.createTextNode(v.purpose),
      h('ul', { class: 'plain' },
        h('li', { text: 'Where: ' + v.suggestedLocation }), h('li', { text: 'What it shows: ' + v.description }),
        h('li', { text: 'Caption: ' + v.caption }), h('li', { text: 'Alt text: ' + v.altText }),
        h('li', { text: 'Origin: ' + v.origin + (v.requiredSource ? ' · ' + v.requiredSource : '') })));
  }
  function linkEl(l) {
    return h('li', null, document.createTextNode(l.sourceUrl + ' → ' + l.destinationUrl + ' with the text "' + l.anchorText + '". '),
      h('span', { class: 'muted', text: l.reason + ' Context: ' + l.insertionContext }));
  }

  function recEl(planId, r, onChange) {
    var statusBadge = h('span', { class: 'badge st-' + r.status, text: r.status });
    var buttons = h('div', { class: 'actions rec-actions' });
    function decide(status) {
      return function () {
        call('PATCH', '/' + planId + '/recommendations/' + r.id, { status: status }).then(function (res) {
          r.status = res.recommendation.status; r.review = res.recommendation.review; statusBadge.textContent = r.status; statusBadge.className = 'badge st-' + r.status; onChange();
        }).catch(function (e) { window.alert(e.message); });
      };
    }
    [['approved', 'Approve'], ['rejected', 'Reject'], ['pending', 'Reset']].forEach(function (p) {
      var b = h('button', { type: 'button', class: 'tab', text: p[1] }); b.addEventListener('click', decide(p[0])); buttons.appendChild(b);
    });
    var g = r.guidance || {};
    var body = h('div', { class: 'body' },
      h('p', { class: 'muted', text: words(r.category) + ' · ' + (r.scope === 'site' ? 'site-wide, ' + r.affectedUrls.length + ' pages' : r.pageUrl) + (r.origin === 'ai' ? ' · model suggestion: review before use' : '') }),
      field('Issue.', r.issue),
      field('Evidence.', r.evidence.observed + (r.evidence.sourceRuleIds.length ? ' (rules ' + r.evidence.sourceRuleIds.join(', ') + ')' : '')),
      r.evidence.quotes.length ? h('p', { class: 'muted', text: 'Quoted from the page: ' + r.evidence.quotes.map(function (q) { return '"' + q + '"'; }).join(' · ') }) : null,
      field('Why it matters.', r.whyItMatters),
      field('Recommended action.', r.recommendedAction),
      (g.currentValue || g.proposedValue) ? h('div', { class: 'cmp' },
        h('div', null, h('strong', { text: 'Current' }), h('p', { text: g.currentValue || '(none)' })),
        h('div', null, h('strong', { text: 'Proposed ' + (g.proposalBasis ? '(draft: ' + g.proposalBasis + ')' : '(not verified)') }), h('p', { text: g.proposedValue || 'No draft: the page gives nothing reliable to build one from.' }))) : null,
      g.suggestedHeading ? field('Suggested heading.', g.suggestedHeading) : null,
      g.suggestedPosition ? field('Position.', g.suggestedPosition) : null,
      g.requiredPoints && g.requiredPoints.length ? h('div', null, h('strong', { text: 'Must cover' }), list(g.requiredPoints)) : null,
      g.visual ? visualEl(g.visual) : null,
      g.links && g.links.length ? h('div', null, h('strong', { text: 'Link suggestions' }), h('ul', { class: 'plain' }, g.links.map(linkEl))) : null,
      g.outdated ? h('div', { class: 'note warn' }, h('strong', { text: 'Needs verification (' + words(g.outdated.freshnessClass) + '). ' }), document.createTextNode('"' + g.outdated.existingStatement + '" ' + g.outdated.whyVerify + ' Source needed: ' + g.outdated.sourceNeeded + ' Direction: ' + g.outdated.updateDirection)) : null,
      r.requiresResearch ? h('p', { class: 'muted', text: r.research && r.research.length ? 'Sources: ' + r.research.map(function (x) { return x.title + ' (' + x.url + ', accessed ' + String(x.accessedAt).slice(0, 10) + ')'; }).join('; ') : 'Research required and not done: nothing here has been verified. ' + (r.researchNeeded || '') }) : null,
      field('Why this priority.', r.priorityReason),
      field('How to verify.', r.verification.howToVerify),
      h('p', { class: 'muted', text: 'Effort ' + r.effort + ' · impact ' + r.impact + ' · confidence ' + r.confidence + " (the engine's own estimate, not a probability)" + (r.affectedComponent ? ' · component: ' + r.affectedComponent : '') }),
      buttons);
    return h('details', { class: 'finding rec', 'data-priority': r.priority },
      h('summary', null,
        h('span', { class: 'rid', text: r.id }), h('span', { class: 'ttl', text: r.title }),
        h('span', { class: 'badge ' + (r.priority === 'critical' || r.priority === 'high' ? 'high' : r.priority === 'medium' ? 'medium' : ''), text: r.priority }),
        r.developerAction ? h('span', { class: 'badge', text: 'developer' }) : null, r.requiresResearch ? h('span', { class: 'badge warning', text: 'verify' }) : null, statusBadge),
      body);
  }

  function select(label, options, onChange) {
    var s = h('select', { 'aria-label': label }, h('option', { value: '', text: label + ': all' }), options.map(function (o) { return h('option', { value: o, text: words(o) }); }));
    s.addEventListener('change', onChange); return s;
  }

  function renderPlan(host, res) {
    clear(host);
    var rep = res.report, o = rep.overview, recs = rep.recommendations;
    var head = h('div', { class: 'card' });
    head.appendChild(h('h2', { text: 'Improvement plan' }));
    head.appendChild(h('p', { text: o.headline }));
    head.appendChild(h('p', { class: 'muted', text: 'Proposals only: nothing on the website was changed, and the audit was not modified. Built from audit data' + (rep.ai.requested ? '; AI stage ' + (rep.ai.ran ? (rep.ai.synthetic ? 'ran on a mock provider (output not used)' : 'ran, ' + rep.ai.accepted + ' accepted, ' + rep.ai.rejected.length + ' rejected') : 'did not run') : '; no AI was used') + '.' }));
    head.appendChild(h('div', { class: 'chips' }, PRIORITIES.map(function (p) { return h('span', { class: 'chip ' + (p === 'critical' || p === 'high' ? 'bad' : p === 'medium' ? 'warn' : ''), text: o.byPriority[p] + ' ' + p }); })));
    var quick = (rep.roadmap.filter(function (g) { return g.key === 'quick_wins'; })[0] || { recommendationIds: [] }).recommendationIds.length;
    head.appendChild(h('p', { class: 'muted', text: quick + ' quick win' + (quick === 1 ? '' : 's') + ' · ' + recs.filter(function (r) { return r.developerAction; }).length + ' need a developer · ' + recs.filter(function (r) { return /image|diagram|table/.test(r.category); }).length + ' visual · ' + recs.filter(function (r) { return /^content|heading/.test(r.category); }).length + ' content · ' + recs.filter(function (r) { return r.requiresResearch; }).length + ' need verification' }));
    var dl = h('button', { type: 'button', class: 'link', text: 'Download as Markdown' });
    dl.addEventListener('click', function () {
      fetch(API + '/' + res.id + '/report?format=markdown', { headers: RP.headers(false) }).then(function (r) { return r.text(); }).then(function (t) {
        var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], { type: 'text/markdown' })); a.download = 'improvement-plan-' + res.id + '.md'; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      });
    });
    head.appendChild(dl);
    host.appendChild(head);

    // diagnosis
    var diag = h('div', { class: 'card' }, h('h2', { text: 'Diagnosis' }));
    rep.pages.forEach(function (pg) {
      var d = pg.diagnosis;
      diag.appendChild(h('details', { class: 'finding', open: rep.pages.length === 1 ? '' : null },
        h('summary', null, h('span', { class: 'ttl', text: pg.overview.pageTitle || pg.url }), h('span', { class: 'badge', text: 'SEO ' + (pg.overview.seoScore === null ? 'n/a' : Math.round(pg.overview.seoScore)) }), h('span', { class: 'badge', text: pg.overview.recommendations + ' recommendations' })),
        h('div', { class: 'body' },
          h('p', { class: 'muted', text: pg.url }), h('p', { text: d.summary }),
          d.strengths.length ? h('div', null, h('strong', { text: 'Strengths' }), list(d.strengths)) : null,
          d.weaknesses.length ? h('div', null, h('strong', { text: 'Weaknesses' }), list(d.weaknesses)) : null,
          h('p', null, h('strong', { text: 'Likely intent (an inference, not a fact): ' }), document.createTextNode(words(d.inferredIntent.intent) + '. ' + d.inferredIntent.basis)),
          h('div', null, h('strong', { text: 'Not assessed' }), list(d.notAssessed)))));
    });
    host.appendChild(diag);

    // recommendations with filters
    var recCard = h('div', { class: 'card' }, h('h2', { text: 'Recommendations' }));
    var listEl = h('div');
    var cats = []; recs.forEach(function (r) { if (cats.indexOf(r.category) < 0) cats.push(r.category); });
    var urls = []; recs.forEach(function (r) { var u = r.scope === 'site' ? '(site-wide)' : r.pageUrl; if (urls.indexOf(u) < 0) urls.push(u); });
    var fp = select('Priority', PRIORITIES, apply), fc = select('Category', cats, apply), fs = select('Status', ['pending', 'approved', 'rejected'], apply), fu = select('Page', urls, apply);
    function apply() {
      clear(listEl);
      var shown = recs.filter(function (r) {
        return (!fp.value || r.priority === fp.value) && (!fc.value || r.category === fc.value) && (!fs.value || r.status === fs.value) && (!fu.value || (fu.value === '(site-wide)' ? r.scope === 'site' : r.pageUrl === fu.value));
      });
      count.textContent = shown.length + ' of ' + recs.length + ' shown';
      if (!shown.length) listEl.appendChild(h('p', { class: 'muted', text: recs.length ? 'No recommendation matches these filters.' : 'No recommendation: the audit evidence does not support inventing any.' }));
      shown.forEach(function (r) { listEl.appendChild(recEl(res.id, r, apply)); });
    }
    var count = h('span', { class: 'muted' });
    recCard.appendChild(h('div', { class: 'filters' }, fp, fc, fs, urls.length > 1 ? fu : null, count));
    recCard.appendChild(listEl);
    host.appendChild(recCard);
    apply();

    // roadmap and notes
    var road = h('div', { class: 'card' }, h('h2', { text: 'Implementation roadmap' }));
    rep.roadmap.forEach(function (g) { road.appendChild(h('p', null, h('strong', { text: g.label + ': ' }), document.createTextNode(g.recommendationIds.join(', ') || 'none'))); });
    host.appendChild(road);
    host.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Notes and limits' }), list(rep.notes), h('p', { class: 'muted', text: rep.research.note })));
  }

  /** Adds the "Generate improvement plan" card to `parent`, for one page audit or one site audit. */
  function mount(parent, ref) {
    var out = h('div');
    var ai = h('input', { type: 'checkbox', id: 'plan-ai' });
    var btn = h('button', { type: 'button', class: 'primary', text: 'Generate improvement plan' });
    var err = h('span', { class: 'error', role: 'alert' });
    var card = h('div', { class: 'card' },
      h('h2', { text: 'Improvement plan' }),
      h('p', { class: 'muted', text: 'Turns this audit into specific, evidence-backed recommendations: what to change, where, why, and how to check it. Proposals only; nothing on your website is changed.' }),
      h('label', { class: 'check' }, ai, document.createTextNode(' Also look for content gaps with AI (optional, uses tokens; its suggestions must quote your page)')),
      h('div', { class: 'actions' }, btn, err));
    function run(regenerate) {
      btn.disabled = true; err.textContent = ''; btn.textContent = 'Building plan…';
      var body = { regenerate: !!regenerate, options: { useAi: ai.checked, research: false }, userContext: ref.userContext || {} };
      if (ref.auditId) body.auditId = ref.auditId; else body.siteAuditId = ref.siteAuditId;
      call('POST', '', body).then(function (res) {
        card.hidden = false; renderPlan(out, res);
        if (res.reused) out.insertBefore(h('div', { class: 'note', text: 'A plan already existed for this audit, so it is shown instead of creating a duplicate.' }), out.firstChild);
        btn.textContent = 'Generate a new plan'; btn.onclick = function () { run(true); };
      }).catch(function (e) { err.textContent = e.message; btn.textContent = 'Generate improvement plan'; }).then(function () { btn.disabled = false; });
    }
    btn.addEventListener('click', function () { run(false); });
    parent.appendChild(card); parent.appendChild(out);
  }

  window.RPPlan = { mount: mount };
})();
