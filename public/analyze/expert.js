/* RankPilot: what the expert found on this website. The state of the site in one sentence, what only a person can do,
   every page with its verdict, the reason and the next step, what became of each change, who ranks above the site and
   why, and how AI answers use it. Every word and figure comes from the server (/api/v1/expert). */
(function () {
  'use strict';
  var RP = window.RP; if (!RP) return;
  var h = RP.h, clear = RP.clear, api = RP.api, num = RP.num, plural = RP.plural;
  var box = document.getElementById('expert-body'); if (!box) return;

  var VERDICTS = [
    ['improve', 'Close to more clicks'], ['click', 'Seen, not clicked'], ['grow', 'Hard to find'], ['not_in_google', 'Not in Google'], ['merge', 'Competes with another page'],
    ['answered', 'Views, but no customers'], ['working', 'Being worked on'], ['fix', 'Needs a developer'], ['thin', 'Weighs the site down'], ['winning', 'Winning'], ['quiet', 'No searches yet'], ['unseen', 'Not checked yet'], ['off', 'Not meant for Google'],
  ];
  var NAME = {}; VERDICTS.forEach(function (v) { NAME[v[0]] = v[1]; });
  var STEPS = { pages: 'reading the pages and asking Google about them', market: 'checking the site as a whole', think: 'working out what the business lives from', competitors: 'looking at the pages that rank above yours', judge: 'judging every page', rest: 'reading the remaining pages', settle: 'judging every page again' };
  var ORDER = ['pages', 'market', 'think', 'competitors', 'judge', 'rest', 'settle'];
  var CHANGE = { replace_title: 'title', replace_meta_description: 'description', insert_section: 'new section', add_table: 'table', insert_link: 'links', replace_h1: 'main heading', rename_heading: 'heading', rewrite_text: 'text', new_page: 'new page' };

  var site = null, timer = null, filter = { verdict: '', search: '', page: 1 }, visible = true, asked = 0;
  var day = function (d) { return d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; };
  var path = function (u) { try { var x = new URL(u); return decodeURIComponent(x.pathname) + x.search; } catch (e) { return u; } };
  function link(u, text) { return /^https?:\/\//.test(u || '') ? h('a', { href: u, target: '_blank', rel: 'noopener', text: text }) : h('span', { text: text }); }
  function panel(title, id) { var p = h('section', { class: 'panel x-panel', 'aria-labelledby': id }); p.appendChild(h('h2', { id: id, text: title })); return p; }
  function table(label, heads, rows) {
    return h('div', { class: 'x-wrap', tabindex: '0', role: 'region', 'aria-label': label },
      h('table', { class: 'x-table' }, h('thead', null, h('tr', null, heads.map(function (t) { return h('th', { scope: 'col', text: t }); }))),
        h('tbody', null, rows.map(function (cells) {
          return h('tr', null, cells.map(function (c, i) { return i ? h('td', { 'data-label': heads[i] }, c) : h('th', { scope: 'row' }, c); }));
        }))));
  }
  function fail(e) { return h('p', { class: 'error', role: 'alert', text: e.message }); }

  // ------------------------------------------------------------ the parts
  function top(v) {
    var s = v.study, running = s.stage !== 'done', step = ORDER.indexOf(s.stage) + 1;
    var again = h('button', { type: 'button', class: 'btn2', text: running ? 'Studying…' : 'Study again now', disabled: running });
    again.addEventListener('click', function () { study(again); });
    var name = (s.profile && s.profile.name) || site.replace(/^sc-domain:/, '');
    return h('div', null,
      h('div', { class: 'page-head' }, h('div', null, h('h1', { text: name }), h('p', { class: 'x-headline', text: s.headline || 'The first study is running. The verdicts appear here as soon as it has seen the whole site.' })), again),
      h('p', { class: 'note', role: 'status', text: running ? 'Step ' + step + ' of ' + ORDER.length + ': ' + (STEPS[s.stage] || 'working') + '.' : 'Studied ' + RP.when(s.finishedAt) + '. RankPilot studies the site again every day.' }));
  }
  function needs(list) {
    if (!list.length) return null;
    var p = panel('What only you can do', 'x-needs');
    p.appendChild(h('ol', { class: 'x-needs' }, list.map(function (n) { return h('li', null, n.where ? h('strong', { text: n.where + ': ' }) : null, n.text); })));
    return p;
  }
  // the views a group of searches brings, as a share of all of them
  function groupList(list, all) {
    return h('ul', null, list.slice(0, 8).map(function (g) {
      return h('li', null, '“' + (g.examples[0] || g.words) + '”', g.examples.length > 1 ? ' and searches like it' : '', all ? ' (' + (g.impressions / all < 0.01 ? 'under 1' : Math.round(g.impressions / all * 100)) + '% of the views)' : '', g.why ? ': ' + g.why : '');
    }));
  }
  function business(s) {
    var t = s.strategy, st = s.standing;
    if (!t && !st) return null;
    var p = panel('How RankPilot sees this business', 'x-business'), all = (s.totals || {}).impressions || 0;
    if (t && t.business) p.appendChild(h('p', null, t.business + ' ' + t.customers));
    if (st) p.appendChild(h('p', null, h('strong', { text: st.text }), ' (' + num(st.searches) + ' searches: ' + [[st.top, 'in the first three'], [st.first, 'further down page 1'], [st.second, 'on page 2'], [st.further, 'on page 3 or further']].map(function (x) { return Math.round(x[0] * 100) + '% ' + x[1]; }).join(', ') + '.)'));
    if ((s.strengths || []).length) p.appendChild(h('p', null, h('strong', { text: 'Works best here: ' }), s.strengths.map(function (k) { return k.label + ' (' + num(k.clicks) + ' clicks from ' + num(k.impressions) + ' views)'; }).join(', ') + '. More of this kind is worth more than more of everything.'));
    if (t) {
      var good = t.groups.filter(function (g) { return g.value >= 2; }).sort(function (a, b) { return b.value - a.value || b.impressions - a.impressions; }), none = t.groups.filter(function (g) { return !g.value; });
      if (good.length) p.appendChild(h('details', { open: true }, h('summary', { text: 'Searches that bring customers' }), groupList(good, all)));
      if (none.length) p.appendChild(h('details', { open: true }, h('summary', { text: 'Searches that bring views and no customers' }), groupList(none, all), h('p', { class: 'note', text: 'RankPilot does not write for these. It links from their pages to the ones that can bring customers.' })));
      if (t.by !== 'ai') p.appendChild(h('p', { class: 'note', text: 'Weighed by plain rules. With an AI service set up, RankPilot also thinks through what this very business sells and who buys it.' }));
    }
    return p;
  }
  function pages(s) {
    var p = panel('Every page, and what happens with it', 'x-pages'), out = h('div'), counts = s.counts || {};
    var total = Object.keys(counts).reduce(function (t, k) { return t + counts[k]; }, 0);
    var search = h('input', { type: 'search', id: 'x-search', placeholder: 'Part of the address', autocomplete: 'off', value: filter.search });
    var chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show only' });
    function chip(key, text, n) {
      var b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(filter.verdict === key), text: text + ' ' + num(n) });
      b.addEventListener('click', function () {
        filter.verdict = key; filter.page = 1;
        chips.querySelectorAll('.chip').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        load();
      });
      chips.appendChild(b);
    }
    chip('', 'All pages', total);
    VERDICTS.forEach(function (v) { if (counts[v[0]]) chip(v[0], v[1], counts[v[0]]); });
    var shown = [], wait = null, turn = 0;
    function load(more) {
      if (!more) shown = [];
      var mine = ++turn;
      return api('/api/v1/expert/pages?siteUrl=' + encodeURIComponent(site) + '&page=' + filter.page + (filter.verdict ? '&verdict=' + filter.verdict : '') + (filter.search ? '&search=' + encodeURIComponent(filter.search) : '')).then(function (d) {
        if (mine !== turn) return; // a newer choice was made meanwhile
        shown = shown.concat(d.rows);
        clear(out);
        out.appendChild(h('p', { class: 'note', role: 'status', text: d.total ? 'Showing ' + num(shown.length) + ' of ' + plural(d.total, 'page', 'pages') + ', the ones with the most to gain first.' : 'No page matches.' }));
        if (!d.total) return;
        out.appendChild(table('Pages and their verdicts', ['Page', 'Verdict', 'Why', 'What happens next', 'May gain a month'], shown.map(function (r) {
          return [
            [link(r.url, r.name || path(r.url)), h('span', { class: 'x-sub', text: path(r.url) }), h('span', { class: 'x-sub', text: r.impressions ? num(r.clicks) + ' clicks, ' + num(r.impressions) + ' views, position ' + (r.position == null ? '—' : r.position.toFixed(1)) : 'Not seen in Google' })],
            h('span', { class: 'pill x-' + r.who, text: NAME[r.verdict] || r.verdict }),
            r.why, r.next, r.gain >= 1 ? num(r.gain) + ' clicks' : '—',
          ];
        })));
        if (shown.length < d.total) {
          var b = h('button', { type: 'button', class: 'btn2', text: 'Show more' });
          b.addEventListener('click', function () { b.disabled = true; filter.page++; load(true); });
          out.appendChild(b);
        }
      }).catch(function (e) { if (mine === turn) clear(out).appendChild(fail(e)); });
    }
    search.addEventListener('input', function () { clearTimeout(wait); wait = setTimeout(function () { filter.search = search.value.trim(); filter.page = 1; load(); }, 300); });
    filter.page = 1;
    p.appendChild(chips);
    p.appendChild(h('div', { class: 'row' }, h('label', { for: 'x-search', text: 'Find a page' }), search));
    p.appendChild(out);
    load();
    return p;
  }

  var RESULT = { better: 'Better', worse: 'Worse', no_clear_change: 'No clear change', too_little_data: 'Too few views to say', not_read_yet: 'Google has not read it yet' };
  function stage(r) {
    if (r.status === 'in_pr') return 'Waits for you to merge it, since ' + day(r.openedAt) + '.';
    if (r.status === 'closed' || r.status === 'left_out') return 'You turned it down.';
    if (r.status === 'undone') return 'Taken back. ' + (r.note || '');
    if (r.status === 'withdrawn') return 'RankPilot took this back itself. ' + (r.note || '');
    if (r.status === 'merged') return 'Merged on ' + day(r.mergedAt) + '. RankPilot looks every 15 minutes whether it is live.';
    if (r.status === 'not_live') return 'Merged, but the website does not show it. ' + (r.note || '');
    return 'Live since ' + day(r.liveAt) + '. ' + (r.readByGoogleAt ? 'Google read it on ' + day(r.readByGoogleAt) + '.' : 'Google has not read the new version yet.');
  }
  function results(r) {
    var p = panel('What the changes did', 'x-results'), c = r.counts || {}, msg = h('span', { class: 'note', role: 'status' });
    var live = (c.live || 0) + (c.measured || 0);
    p.appendChild(h('p', { class: 'note', text: 'A change is live minutes after you merge it. Google usually reads it within hours to days. RankPilot compares the page with similar pages after 7, 14 and 28 days, because a good day proves nothing.' }));
    if (!r.recent.length) { p.appendChild(h('p', { class: 'empty', text: 'No change has been proposed yet.' })); return p; }
    p.appendChild(h('p', null, plural(c.in_pr || 0, 'page waits', 'pages wait') + ' for you, ' + num(c.merged || 0) + ' merged and not live yet, ' + num(live) + ' live.'));
    var check = h('button', { type: 'button', class: 'btn2', text: 'Check the live pages now' });
    check.addEventListener('click', function () {
      check.disabled = true; msg.textContent = 'Looking at the live pages and asking Google…';
      api('/api/v1/expert/check', 'POST', {}).then(function () { setTimeout(refresh, 12000); }).catch(function (e) { check.disabled = false; msg.textContent = e.message; });
    });
    p.appendChild(h('div', { class: 'row' }, check, msg));
    p.appendChild(table('Changes and their results', ['Page', 'Changed', 'Where it is', 'Result'], r.recent.map(function (x) {
      return [
        [link(x.url, path(x.url)), h('span', { class: 'x-sub' }, link(x.pr.url, 'Pull request #' + x.pr.number))],
        x.changes.map(function (t) { return CHANGE[t] || t.replace(/_/g, ' '); }).join(', '),
        stage(x),
        x.results.length ? x.results.map(function (q) { return h('span', { class: 'x-line' }, h('strong', { text: 'After ' + q.days + ' days: ' + (RESULT[q.verdict] || q.verdict) + '. ' }), q.text); }) : x.nextCheckAt && x.liveAt ? 'First reading on ' + day(x.nextCheckAt) + '.' : '—',
      ];
    })));
    return p;
  }
  function competitors(c) {
    if (!c || !(c.searches || []).length) return null;
    var p = panel('Who ranks above you, and why', 'x-rivals');
    if (c.rivals && c.rivals.length) p.appendChild(h('p', null, 'Most often in the first ten: ' + c.rivals.slice(0, 6).map(function (r) { return r.domain + ' (' + r.top10 + ' of ' + c.searches.length + ')'; }).join(', ') + '. Checked on ' + day(c.at) + ' in Google ' + (c.country || '') + '.'));
    (c.byType || []).forEach(function (t) {
      if (!t.lacks.length) return;
      p.appendChild(h('h3', { text: t.label }));
      p.appendChild(h('p', { class: 'note', text: 'What the pages above yours have, and yours do not:' }));
      p.appendChild(h('ul', null, t.lacks.map(function (l) { return h('li', { text: l.text + ' (' + l.have + ' of ' + l.of + ')' }); })));
    });
    p.appendChild(table('Searches compared', ['Search', 'Your place', 'Above you'], c.searches.map(function (x) {
      return [x.query, x.ours ? String(x.ours) : 'Not in the first ten', x.results.filter(function (r) { return !x.ours || r.position < x.ours; }).slice(0, 4).map(function (r, i) { return [i ? ', ' : '', link(r.url, r.domain)]; })];
    })));
    return p;
  }
  function ai(s) {
    var a = s.ai; if (!a) return null;
    var p = panel('AI search', 'x-ai');
    p.appendChild(h('p', { text: a.impressions == null ? 'Google gave no figures for its AI answers yet.' : 'Google’s AI answers showed your pages ' + num(a.impressions) + ' times in the last ' + a.days + ' days and brought ' + plural(a.clicks, 'click', 'clicks') + '.' }));
    if (a.bots) p.appendChild(h('p', null, 'Allowed to read the site: ' + (a.bots.filter(function (b) { return b.allowed; }).map(function (b) { return b.what; }).join(', ') || 'none') + '.' + (a.bots.some(function (b) { return !b.allowed; }) ? ' Shut out by robots.txt: ' + a.bots.filter(function (b) { return !b.allowed; }).map(function (b) { return b.what; }).join(', ') + '.' : '')));
    if ((s.answerGaps || []).length) p.appendChild(h('ul', null, s.answerGaps.map(function (g) { return h('li', { text: num(g.pages) + ' of ' + num(g.of) + ' pages lack ' + g.text + '.' }); })));
    p.appendChild(h('p', { class: 'note', text: 'AI answers quote pages that rank, that state something plainly and that say what others do not. The same work on the pages serves both.' }));
    return p;
  }
  function more(s) {
    var p = panel('Also found', 'x-more'), any = false;
    function part(title, items) { if (!items.length) return; any = true; p.appendChild(h('details', null, h('summary', { text: title }), h('ul', null, items.map(function (t) { return h('li', null, t); })))); }
    part('Faults for a developer', (s.fixes || []).map(function (f) { return [h('strong', { text: f.type + ' (' + plural(f.pages, 'page', 'pages') + '): ' }), f.why + ' ' + f.next + ' For example: ', f.examples.map(function (u, i) { return [i ? ', ' : '', link(u, path(u))]; })]; }));
    part('What people look for that no page is about', (s.topics || []).map(function (t) { return t.topic + ' (' + num(t.impressions) + ' views or searches)'; }));
    part('Searches Google answers on its own page', (s.answered || []).map(function (a) { return '“' + a.word + '”: ' + num(a.impressions) + ' views, ' + plural(a.clicks, 'click', 'clicks'); }));
    part('Pages that compete with each other', (s.splits || []).map(function (x) { return ['“' + x.query + '”: ', link(x.main, path(x.main)), ' should win it, and ', x.others.map(function (u, i) { return [i ? ', ' : '', link(u, path(u))]; }), ' takes views from it.']; }));
    part('What works on this site', (s.learned || []).map(function (l) { return (CHANGE[l.change] || l.change.replace(/_/g, ' ')) + ': better on ' + l.better + ', worse on ' + l.worse + ', no clear change on ' + l.same + (l.stopped ? '. RankPilot no longer does this here.' : '') ; }));
    return any ? p : null;
  }

  // ------------------------------------------------------------ loading
  function study(button) {
    button.disabled = true;
    api('/api/v1/expert/study', 'POST', { siteUrl: site }).then(function () { setTimeout(refresh, 1500); }).catch(function (e) { button.disabled = false; box.insertBefore(fail(e), box.firstChild); });
  }
  var seen = null;
  function render(v) {
    // while a study runs, only its own line changes: nobody loses the page they are reading or typing on
    var now = v.study ? [site, v.study.judgedAt, JSON.stringify(v.results.counts), v.needs.length].join('|') : null;
    if (now && now === seen && box.firstChild) { box.replaceChild(top(v), box.firstChild); return; }
    seen = now;
    clear(box);
    if (!v.study) {
      var b = h('button', { type: 'button', text: 'Study this website' });
      b.addEventListener('click', function () { study(b); });
      box.appendChild(h('div', { class: 'page-head' }, h('div', null, h('h1', { text: site.replace(/^sc-domain:/, '') }), h('p', { text: 'RankPilot reads every page, asks Google about each of them, looks at the pages that rank above yours, and then says for every single page what it needs. The first verdicts take a few minutes.' })), b));
      return;
    }
    [top(v), needs(v.needs), business(v.study), v.study.counts ? pages(v.study) : null, results(v.results), competitors(v.study.competitors), ai(v.study), more(v.study)].forEach(function (x) { if (x) box.appendChild(x); });
  }
  function refresh() {
    clearTimeout(timer);
    if (!site || !visible) return;
    var mine = ++asked;
    api('/api/v1/expert?siteUrl=' + encodeURIComponent(site)).then(function (v) {
      if (mine !== asked) return;
      if (v.study && v.study.stage !== 'done') timer = setTimeout(refresh, 10000);
      render(v);
    }).catch(function (e) { if (mine === asked && e.status !== 401) clear(box).appendChild(fail(e)); });
  }
  RP.onSite(function (s) { if (s === site) return; site = s; filter = { verdict: '', search: '', page: 1 }; if (s) refresh(); else clear(box); });
  RP.onRoute(function (view) { var was = visible; visible = view === 'home'; if (visible && !was) refresh(); });
})();
