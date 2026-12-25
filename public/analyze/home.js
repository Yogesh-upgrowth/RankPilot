/* RankPilot: the Home screen. Search Console totals against the period before, what needs a person today, the
   campaigns, how many pages of each group Google has, the free AI left today and the links to the site.
   Every figure comes from the server; where there is none yet the screen says so instead of showing a made-up number. */
(function () {
  'use strict';
  var RP = window.RP; if (!RP) return;
  var h = RP.h, clear = RP.clear, api = RP.api, num = RP.num, short = RP.short;
  var box = document.getElementById('home-body');
  var shown = false;

  function head(sub) {
    return h('div', { class: 'page-head' },
      h('div', null, h('h2', { text: 'Numbers and campaigns' }), h('p', { text: sub })),
      h('button', { type: 'button', onclick: function () { RP.go('#campaign/new'); } }, 'New campaign'));
  }

  function pct(cur, prev) {
    if (cur == null || prev == null || !prev) return null;
    return Math.round(((cur - prev) / prev) * 100);
  }
  function delta(cur, prev, lowerIsBetter, label) {
    if (cur == null || prev == null) return h('span', { class: 'flat', text: 'No earlier period to compare' });
    if (lowerIsBetter) {
      var d = Math.round((prev - cur) * 10) / 10;
      if (!d) return h('span', { class: 'flat', text: 'Same as before' });
      return h('span', { class: d > 0 ? 'up' : 'down', text: (d > 0 ? '▲ ' : '▼ ') + Math.abs(d) + (d > 0 ? ' places higher' : ' places lower') });
    }
    var p = pct(cur, prev);
    if (p === null) return h('span', { class: 'flat', text: label || '' });
    if (!p) return h('span', { class: 'flat', text: 'Same as before' });
    return h('span', { class: p > 0 ? 'up' : 'down', text: (p > 0 ? '▲ ' : '▼ ') + Math.abs(p) + '% vs the ' + (label || 'period before') });
  }
  function kpi(lab, val, sub) { return h('div', { class: 'kpi' }, h('span', { class: 'lab', text: lab }), h('span', { class: 'val', text: val }), sub); }

  function kpis(d) {
    var k = d.kpis, c = d.coverage;
    if (!k) {
      return h('div', { class: 'panel' }, h('h2', { text: 'Search Console has not been read yet' }),
        h('p', { class: 'note', text: 'Clicks, views and positions appear here after the first Search Console sync.' }),
        h('a', { href: '#gsc' }, 'Connect or sync Search Console'));
    }
    var days = k.days ? k.days + ' days before' : 'period before';
    return h('div', null,
      h('div', { class: 'kpis', role: 'group', 'aria-label': 'Last ' + (k.days || 28) + ' days in Google' },
        kpi('Clicks from Google', short(k.clicks), delta(k.clicks, k.prevClicks, false, days)),
        kpi('Times shown in Google', short(k.impressions), delta(k.impressions, k.prevImpressions, false, days)),
        kpi('Average position', k.position == null ? '—' : String(k.position), delta(k.position, k.prevPosition, true)),
        kpi('Pages in Google', c.total ? short(c.inGoogle) : '—', h('span', { class: 'flat', text: c.total ? 'of ' + num(c.total) + ' in the sitemap' + (c.unchecked ? ', ' + num(c.unchecked) + ' not checked yet' : '') : 'Not checked yet' }))),
      h('p', { class: 'note', style: 'margin:-12px 0 20px', text: 'Search Console, ' + RP.day(k.startDate) + ' to ' + RP.day(k.endDate) + '. Synced ' + RP.when(k.at) + '.' }));
  }

  function todo(color, title, sub, href, go) {
    return h('a', { class: 'todo', href: href }, h('span', { class: 'dot', style: 'background:var(' + color + ')' }),
      h('span', { class: 'txt' }, h('b', { text: title }), sub ? h('span', { text: sub }) : null), h('span', { class: 'go', text: go || 'Open' }));
  }
  function needs(d, status) {
    var p = h('div', { class: 'panel' }, h('h2', { text: 'Needs you today' }));
    var n = 0;
    if (d.approvalsPending) { n++; p.appendChild(todo('--run', RP.plural(d.approvalsPending, 'change waits', 'changes wait') + ' for your OK', 'They state a price, RERA number, distance or date. Check them against a current source.', '#approvals', 'Check')); }
    if (!d.kpis) { n++; p.appendChild(todo('--bad', 'Connect Search Console', 'Without it there are no clicks, positions or pages to work on.', '#gsc', 'Connect')); }
    if (d.coverage.total && d.coverage.unchecked) { n++; p.appendChild(todo('--unk', RP.plural(d.coverage.unchecked, 'page has', 'pages have') + ' not been checked in Google yet', 'Google allows 2,000 checks a day; the daily run works through them.', '#inventory', 'See')); }
    if (!d.coverage.total) { n++; p.appendChild(todo('--unk', 'Read the sitemap', 'To see which pages Google has, read the sitemap once.', '#inventory', 'Start')); }
    var open = ((status && status.setup) || []).filter(function (s) { return !s.done; });
    open.slice(0, 3).forEach(function (s) { n++; p.appendChild(todo('--out', 'Set up: ' + s.title, s.detail, '#system', 'How')); });
    if (open.length > 3) p.appendChild(h('p', { class: 'note', text: 'And ' + RP.plural(open.length - 3, 'more setup task') + ' in Settings.' }));
    if (!n) p.appendChild(h('p', { class: 'empty', text: 'Nothing needs you today.' }));
    return p;
  }

  function segs(step) { var s = h('span', { class: 'segs', 'aria-hidden': 'true' }); for (var i = 1; i <= 5; i++) s.appendChild(h('span', { class: i <= step ? 'on' : '' })); return s; }
  function campaigns(d) {
    var p = h('div', { class: 'panel' }, h('h2', { text: 'Campaigns' }));
    if (!d.campaigns.length) {
      p.appendChild(h('p', { class: 'empty', text: 'No campaign yet. A campaign takes a group of pages (for example every "Buy property in Gurgaon" page), looks at who ranks above you for each, and drafts the changes in one go.' }));
      p.appendChild(h('button', { type: 'button', class: 'btn2', style: 'margin-top:12px', onclick: function () { RP.go('#campaign/new'); } }, 'Start the first campaign'));
      return p;
    }
    d.campaigns.forEach(function (c) {
      p.appendChild(h('a', { class: 'camp-row', href: '#campaign/' + c.id },
        h('span', null, h('b', { text: c.name }), h('span', { class: 'note', style: 'display:block', text: RP.plural(c.pages, 'page') })),
        h('span', null, h('span', { class: 'note', style: 'display:block;margin-bottom:6px', text: c.line }), segs(c.step)),
        h('span', { class: 'go', style: 'color:var(--link);font-weight:600', text: 'Open' })));
    });
    p.appendChild(h('p', { style: 'margin:10px 0 0' }, h('a', { href: '#campaigns' }, 'All campaigns')));
    return p;
  }

  function bar(g) {
    var t = g.total || 1, b = h('span', { class: 'bar3', role: 'img', 'aria-label': num(g.inGoogle) + ' in Google, ' + num(g.notInGoogle) + ' not in Google, ' + num(g.unchecked) + ' not checked' });
    [['in', g.inGoogle], ['out', g.notInGoogle], ['unk', g.unchecked]].forEach(function (x) { if (x[1]) b.appendChild(h('span', { class: x[0], style: 'width:' + (100 * x[1] / t).toFixed(2) + '%' })); });
    return b;
  }
  function coverage(d) {
    var c = d.coverage, p = h('div', { class: 'panel' }, h('h2', { text: 'Pages in Google, by group' }));
    if (!c.total) { p.appendChild(h('p', { class: 'empty', text: 'The sitemap has not been read yet. Open Pages in Google and read it once; the daily run then checks the pages in Google.' })); return p; }
    p.appendChild(h('div', { class: 'legend', style: 'margin-bottom:8px' },
      h('span', null, h('i', { class: 'in' }), 'In Google: ' + num(c.inGoogle)),
      h('span', null, h('i', { class: 'out' }), 'Not in Google: ' + num(c.notInGoogle)),
      h('span', null, h('i', { class: 'unk' }), 'Not checked yet: ' + num(c.unchecked))));
    c.groups.forEach(function (g) {
      p.appendChild(h('a', { class: 'cov-row', href: '#campaign/new', title: 'Start a campaign for this group', onclick: function (e) { e.preventDefault(); RP.newCampaign = { source: 'template', template: g.template }; RP.go('#campaign/new'); } },
        h('span', null, h('b', { text: g.label }), h('span', { class: 'note', style: 'display:block', text: g.impressions ? short(g.impressions) + ' views in 28 days' : 'No views yet' })),
        bar(g), h('span', { class: 'n', text: num(g.total) })));
    });
    p.appendChild(h('p', { class: 'note', style: 'margin:10px 0 0', text: 'Click a group to start a campaign for its pages. Checked ' + RP.when(c.lastRunAt) + '.' }));
    return p;
  }

  function freeAi(status) {
    var p = h('div', { class: 'panel' }, h('h2', { text: 'Free AI today' }));
    var ai = status && status.free && status.free.ai;
    if (!ai || !ai.roles || !ai.roles.some(function (r) { return r.entries.length; })) { p.appendChild(h('p', { class: 'empty', text: 'No AI service is set up. Drafts can still be made from your own data without AI.' })); return p; }
    ai.roles.forEach(function (r) {
      p.appendChild(h('p', { class: 'note', style: 'margin:6px 0 2px;font-weight:600', text: r.role === 'brain' ? 'Thinking (audits, plans, checks)' : 'Writing (drafts and text)' }));
      r.entries.forEach(function (e) {
        var st = !e.usable ? (e.blocker || 'Not set up') : e.restingUntil ? 'Resting until ' + RP.when(e.restingUntil) : 'Ready';
        var t = e.today || {};
        p.appendChild(h('div', { class: 'quota' },
          h('div', { class: 'qt' }, h('span', null, h('span', { class: 'sdot ' + (e.usable && !e.restingUntil ? 'in' : e.usable ? 'out' : 'unchecked') }), e.id), h('span', { text: st })),
          h('span', { class: 'note', text: num(t.requests || 0) + ' requests today' + (t.failures ? ', ' + num(t.failures) + ' failed' : '') + (e.free ? ' · free: ' + e.free : '') })));
      });
    });
    return p;
  }

  function links(site) {
    var p = h('div', { class: 'panel' }, h('h2', { text: 'Sites that link to you' }), h('p', { class: 'note', text: 'Loading…' }));
    var dom = String(site || '').replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    if (!dom) { clear(p).appendChild(h('h2', { text: 'Sites that link to you' })); return p; }
    api('/api/v1/backlinks/summary?domain=' + encodeURIComponent(dom)).then(function (s) {
      clear(p); p.appendChild(h('h2', { text: 'Sites that link to you' }));
      if (!s.referringDomains) { p.appendChild(h('p', { class: 'empty', text: 'No link data yet. It comes from Bing Webmaster Tools, a CSV export or the monthly Common Crawl job (Research > Links).' })); return; }
      p.appendChild(h('div', { class: 'big', text: num(s.referringDomains) }));
      p.appendChild(h('p', { class: 'note', style: 'margin:2px 0 10px', text: 'websites link to ' + dom + (s.links && s.links.total ? ', with ' + num(s.links.total) + ' links found' : '') + '.' }));
      if (s.authority && s.authority.score != null) p.appendChild(h('p', { class: 'note', text: 'Standing on the web: ' + s.authority.score + ' of 100 (Common Crawl ' + (s.authority.release || '') + ').' }));
      p.appendChild(h('a', { href: '#backlinks' }, 'Sites that link to competitors but not to you'));
    }).catch(function (e) { clear(p); p.appendChild(h('h2', { text: 'Sites that link to you' })); p.appendChild(h('p', { class: 'note', text: e.message })); });
    return p;
  }

  function render(site) {
    clear(box);
    if (site === undefined) { box.appendChild(h('p', { class: 'muted', text: 'Loading…' })); return; }
    if (!site) {
      box.appendChild(head('Pick your website at the top, or type its Search Console property (for example sc-domain:homzrealtor.com).'));
      box.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Connect Search Console' }), h('p', { class: 'note', text: 'RankPilot reads clicks, positions and pages from Search Console. Connect it once.' }), h('a', { href: '#gsc' }, 'Connect Search Console')));
      return;
    }
    box.appendChild(head(site.replace(/^sc-domain:/, '') + ': how the site does in Google, and what to do next.'));
    var body = h('div', null, h('p', { class: 'muted', text: 'Loading…' }));
    box.appendChild(body);
    Promise.all([
      api('/api/v1/campaigns/home?siteUrl=' + encodeURIComponent(site)),
      api('/api/v1/system/status').catch(function () { return null; }),
    ]).then(function (r) {
      var d = r[0], status = r[1];
      clear(body);
      body.appendChild(kpis(d));
      body.appendChild(h('div', { class: 'cols' },
        h('div', { class: 'main-col' }, needs(d, status), campaigns(d), coverage(d)),
        h('div', { class: 'side-col' }, freeAi(status), links(site))));
    }).catch(function (e) { clear(body); body.appendChild(h('p', { class: 'error', text: e.message })); });
  }

  var current; // undefined until the website list has loaded; null when there is none
  RP.onSite(function (s) { current = s; if (shown) render(s); });
  RP.onRoute(function (view) { var was = shown; shown = view === 'home'; if (shown && !was) render(current); });
})();
