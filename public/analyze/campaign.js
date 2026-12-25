/* RankPilot: campaigns. A campaign takes a group of pages through five steps:
     1 choose the pages, 2 see who ranks above them, 3 pick the kinds of change, 4 check the drafts, 5 publish.
   Addresses: #campaigns (the list), #campaign/new, #campaign/<id> (its current step), #campaign/<id>/<step>.
   Text from the server is inserted with textContent only. */
(function () {
  'use strict';
  var RP = window.RP; if (!RP) return;
  var h = RP.h, clear = RP.clear, api = RP.api, num = RP.num;
  var box = document.getElementById('camp-body');
  var STEPS = [
    ['Choose pages', 'Which pages'],
    ['See who wins', 'Who ranks #1, and why'],
    ['Pick changes', 'What we change'],
    ['Check drafts', 'You check figures'],
    ['Publish', 'Tell Google'],
  ];
  var CAMPAIGN = /^[a-f\d]{24}$/i;
  var site, shown = false, camp = null, poll = null, fixTypes = null, ticket = 0;

  function err(e) { return h('p', { class: 'error', role: 'alert', text: e && e.message ? e.message : String(e) }); }
  function sw(on, label, onchange, disabled) {
    var b = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': label, disabled: disabled }, h('span'));
    b.addEventListener('click', function () {
      var next = b.getAttribute('aria-checked') !== 'true';
      b.setAttribute('aria-checked', String(next)); b.disabled = true;
      Promise.resolve(onchange(next)).catch(function (e) { b.setAttribute('aria-checked', String(!next)); alert(e.message); }).then(function () { b.disabled = !!disabled; });
    });
    return b;
  }
  function busy(btn, label, p) {
    var was = btn.textContent; btn.disabled = true; btn.textContent = label;
    return p.then(function (r) { btn.disabled = false; btn.textContent = was; return r; }, function (e) { btn.disabled = false; btn.textContent = was; throw e; });
  }
  function foot(sumTitle, sumText, cost, button) {
    return h('div', { class: 'sticky-foot' }, h('div', { class: 'in' },
      h('div', { class: 'sum' }, h('b', { text: sumTitle }), sumText ? h('span', { text: sumText }) : null),
      cost ? h('span', { class: 'cost', text: cost }) : null, button));
  }
  /** the furthest step that can be opened: publishing opens once the drafts are ready to check */
  function reachOf(c) { return c.stage === 'review' ? 5 : c.step; }
  function patch(body) { return api('/api/v1/campaigns/' + camp.id, 'PATCH', body).then(function (c) { camp = c; return c; }); }
  function stopPoll() { if (poll) { clearTimeout(poll); poll = null; } }

  // ------------------------------------------------------------ the list
  function list() {
    clear(box);
    box.appendChild(h('div', { class: 'page-head' },
      h('div', null, h('h1', { text: 'Campaigns' }), h('p', { text: 'Improve a whole group of pages in one go: see who ranks above them, draft the changes, check them, publish them as one pull request.' })),
      h('button', { type: 'button', onclick: function () { RP.newCampaign = null; RP.go('#campaign/new'); } }, 'New campaign')));
    if (!site) { box.appendChild(h('p', { class: site === undefined ? 'muted' : 'empty', text: site === undefined ? 'Loading…' : 'Pick your website at the top first.' })); return; }
    var p = h('div', { class: 'panel' }, h('p', { class: 'muted', text: 'Loading…' }));
    box.appendChild(p);
    var my = ++ticket;
    api('/api/v1/campaigns?siteUrl=' + encodeURIComponent(site)).then(function (d) {
      if (my !== ticket) return;
      clear(p);
      if (!d.campaigns.length) { p.appendChild(h('p', { class: 'empty', text: 'No campaign yet for ' + site.replace(/^sc-domain:/, '') + '. Start one: choose a group of pages, for example every page under /buy-property/gurgaon/.' })); return; }
      d.campaigns.forEach(function (c) {
        var s = h('span', { class: 'segs', 'aria-hidden': 'true' }); for (var i = 1; i <= 5; i++) s.appendChild(h('span', { class: i <= c.step ? 'on' : '' }));
        p.appendChild(h('a', { class: 'camp-row', href: '#campaign/' + c.id },
          h('span', null, h('b', { text: c.name }), h('span', { class: 'note', style: 'display:block', text: RP.plural(c.pages, 'page') + ' · started ' + RP.day(c.createdAt) })),
          h('span', null, h('span', { class: 'note', style: 'display:block;margin-bottom:6px', text: c.line }), s),
          h('span', { style: 'color:var(--link);font-weight:600', text: 'Open' })));
      });
    }).catch(function (e) { clear(p).appendChild(err(e)); });
  }

  // ------------------------------------------------------------ frame: title and the five steps
  function frame(current, title, sub) {
    clear(box);
    box.appendChild(h('p', { style: 'margin:0 0 6px' }, h('a', { href: '#campaigns' }, '← All campaigns')));
    var actions = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' });
    if (camp && camp.stage !== 'drafting') actions.appendChild(h('button', { type: 'button', class: 'btn2', onclick: function () {
      if (!confirm('Delete the campaign "' + camp.name + '"? Pull requests already opened stay on GitHub.')) return;
      api('/api/v1/campaigns/' + camp.id, 'DELETE').then(function () { RP.go('#campaigns'); }).catch(function (e) { alert(e.message); });
    } }, 'Delete'));
    box.appendChild(h('div', { class: 'page-head' }, h('div', null, h('h1', { text: title }), sub ? h('p', { text: sub }) : null), actions));
    var reach = camp ? reachOf(camp) : 1;
    var ol = h('ol');
    STEPS.forEach(function (s, i) {
      var n = i + 1, b = h('button', { type: 'button', disabled: n > reach || (!camp && n > 1), 'aria-current': n === current ? 'step' : null, onclick: function () { if (camp) RP.go('#campaign/' + camp.id + '/' + n); } },
        h('span', { class: 'num', text: camp && (camp.stage === 'published' || n < camp.step) && n !== current ? '✓' : String(n) }), h('span', { class: 'nm' }, h('b', { text: s[0] }), h('span', { text: s[1] })));
      ol.appendChild(h('li', { class: camp && (camp.stage === 'published' || n < camp.step) ? 'done' : '' }, b));
    });
    box.appendChild(h('nav', { class: 'stepnav', 'aria-label': 'Campaign steps' }, ol));
    var body = h('div'); box.appendChild(body); return body;
  }

  // ------------------------------------------------------------ step 1: choose pages
  function stepPages() {
    var preset = RP.newCampaign || {}; RP.newCampaign = null;
    var st = { source: preset.source || 'template', template: preset.template || null, urls: [], filter: 'all', page: 1, rows: [], total: 0, shown: 0, counts: null, all: true, picked: {}, except: {} };
    var body = frame(1, 'Which pages should we improve?', 'Pick a group. Pages with the best chance come first; untick any you want to leave out.');
    var src = h('div', { class: 'seg', role: 'group', 'aria-label': 'Where the pages come from' });
    var SRC = [['template', 'A category'], ['gsc', 'Best chances in Search Console'], ['paste', 'My own list of links']];
    var cats = h('div', { class: 'pills', style: 'margin-top:14px' });
    var paste = h('div', { hidden: true, style: 'margin-top:14px' });
    var filters = h('div', { class: 'filters', style: 'margin:18px 0 10px' });
    var table = h('div', { class: 'tblwrap' });
    var sumTitle = h('b'), sumText = h('span');
    var next = h('button', { type: 'button', class: 'go' }, 'Next: see who wins');
    SRC.forEach(function (s) {
      src.appendChild(h('button', { type: 'button', 'aria-pressed': String(st.source === s[0]), onclick: function () {
        st.source = s[0]; [].forEach.call(src.children, function (b, i) { b.setAttribute('aria-pressed', String(SRC[i][0] === st.source)); });
        reset(); setup();
      } }, s[1]));
    });
    body.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Where do the pages come from?' }), src, cats, paste));
    body.appendChild(filters); body.appendChild(table);
    var stickyCost = '₹0 · free AI models';
    body.appendChild(h('div', { class: 'sticky-foot' }, h('div', { class: 'in' }, h('div', { class: 'sum' }, sumTitle, sumText), h('span', { class: 'cost', text: stickyCost }), next)));

    var ta = h('textarea', { class: 'textarea', rows: 6, 'aria-label': 'Page addresses, one per line', placeholder: 'https://www.homzrealtor.com/buy-property/gurgaon/sector-57\nhttps://www.homzrealtor.com/...' });
    var show = h('button', { type: 'button', class: 'btn2', style: 'margin-top:8px' }, 'Show these pages');
    paste.appendChild(h('label', { class: 'note', text: 'Page addresses, one per line (up to 1,000).' })); paste.appendChild(ta); paste.appendChild(show);
    show.addEventListener('click', function () { st.urls = ta.value.split(/\s+/).map(function (u) { return u.trim(); }).filter(function (u) { return /^https?:\/\//.test(u); }); reset(); load(); });

    function reset() { st.page = 1; st.rows = []; st.all = true; st.picked = {}; st.except = {}; st.filter = 'all'; }
    function chosen() { if (!st.all) return Object.keys(st.picked).length; return Math.max(0, st.shown - Object.keys(st.except).length); }
    function summary() {
      var n = chosen();
      sumTitle.textContent = RP.plural(n, 'page') + ' chosen';
      sumText.textContent = n ? 'Next, RankPilot checks who ranks above them in Google.' : 'Tick the pages to improve.';
      next.disabled = !n;
    }
    function setup() {
      cats.hidden = st.source !== 'template'; paste.hidden = st.source !== 'paste';
      clear(filters); clear(table); summary();
      if (st.source === 'template') {
        clear(cats).appendChild(h('span', { class: 'note', text: 'Loading the groups…' }));
        api('/api/v1/campaigns/categories?siteUrl=' + encodeURIComponent(site)).then(function (d) {
          clear(cats);
          if (!d.groups.length) { cats.appendChild(h('p', { class: 'empty', text: 'No groups yet: the sitemap has not been read. Open Pages in Google and read it once, or use "Best chances in Search Console" or "My own list of links".' })); return; }
          if (!st.template || !d.groups.some(function (g) { return g.template === st.template; })) st.template = d.groups[0].template;
          d.groups.forEach(function (g) {
            cats.appendChild(h('button', { type: 'button', class: 'cat', 'aria-pressed': String(g.template === st.template), title: g.template, onclick: function () {
              st.template = g.template; [].forEach.call(cats.children, function (b) { b.setAttribute('aria-pressed', String(b.title === st.template)); }); reset(); load();
            } }, g.label, h('span', { class: 'c', text: num(g.total) })));
          });
          load();
        }).catch(function (e) { clear(cats).appendChild(err(e)); });
      } else if (st.source === 'gsc') load();
      else if (st.urls.length) load();
      else table.appendChild(h('p', { class: 'empty', style: 'margin:0;border:0', text: 'Paste the addresses above, then press "Show these pages".' }));
    }
    function body_() { return { siteUrl: site, source: st.source, template: st.source === 'template' ? st.template : undefined, urls: st.source === 'paste' ? st.urls : undefined, filter: st.filter, page: st.page, limit: 50 }; }
    function load(more) {
      if (!more) { clear(table).appendChild(h('p', { class: 'muted', style: 'padding:16px', text: 'Loading the pages…' })); }
      var my = ++ticket;
      return api('/api/v1/campaigns/candidates', 'POST', body_()).then(function (d) {
        if (my !== ticket) return;
        st.total = d.total; st.shown = d.shown; st.counts = d.counts; st.snapshotAt = d.snapshotAt;
        st.rows = more ? st.rows.concat(d.rows) : d.rows;
        drawFilters(); drawTable(); summary();
      }).catch(function (e) { clear(table).appendChild(err(e)); });
    }
    function drawFilters() {
      clear(filters); filters.appendChild(h('span', { text: 'Show' }));
      var c = st.counts || {};
      [['all', 'All', st.total], ['in', 'In Google', c.in], ['out', 'Not in Google', c.out], ['unchecked', 'Not checked', c.unchecked], ['p2', 'Position 8–20'], ['few', 'Seen, few clicks'], ['falling', 'Clicks falling']].forEach(function (f) {
        filters.appendChild(h('button', { type: 'button', 'aria-pressed': String(st.filter === f[0]), onclick: function () { st.filter = f[0]; st.page = 1; st.all = true; st.except = {}; st.picked = {}; load(); } }, f[1] + (f[2] != null ? ' (' + num(f[2]) + ')' : '')));
      });
    }
    function isOn(u) { return st.all ? !st.except[u] : !!st.picked[u]; }
    function drawTable() {
      clear(table);
      if (!st.rows.length) { table.appendChild(h('p', { class: 'empty', style: 'margin:0;border:0', text: st.total ? 'No page matches this filter.' : st.source === 'gsc' ? 'No page sits at positions 8–20 with 50 or more views in the last Search Console sync.' : 'No pages.' })); return; }
      var allBox = h('input', { type: 'checkbox', 'aria-label': 'Choose all ' + st.shown + ' pages' });
      allBox.checked = st.all && !Object.keys(st.except).length; allBox.indeterminate = (st.all && Object.keys(st.except).length > 0) || (!st.all && Object.keys(st.picked).length > 0);
      allBox.addEventListener('change', function () { st.all = allBox.checked; st.except = {}; st.picked = {}; drawTable(); summary(); });
      var tb = h('tbody');
      st.rows.forEach(function (r) {
        var cb = h('input', { type: 'checkbox', 'aria-label': 'Choose ' + r.name });
        cb.checked = isOn(r.url);
        cb.addEventListener('change', function () {
          if (st.all) { if (cb.checked) delete st.except[r.url]; else st.except[r.url] = 1; } else { if (cb.checked) st.picked[r.url] = 1; else delete st.picked[r.url]; }
          allBox.checked = st.all && !Object.keys(st.except).length; allBox.indeterminate = (st.all && Object.keys(st.except).length > 0) || (!st.all && Object.keys(st.picked).length > 0); summary();
        });
        var label = r.status === 'in' ? 'In Google' : r.status === 'out' ? 'Not in Google' : 'Not checked';
        tb.appendChild(h('tr', null,
          h('td', null, cb),
          h('td', null, h('b', { text: r.name }), h('div', { class: 'pth', text: r.path })),
          h('td', null, h('span', { class: 'sdot ' + r.status }), label, h('div', { class: 'note', text: r.reason })),
          h('td', { class: 'n', text: r.position == null ? '—' : String(r.position) }),
          h('td', { class: 'n hide-sm', text: r.clicks == null ? '—' : num(r.clicks) }),
          h('td', { class: 'n hide-sm', text: r.impressions == null ? '—' : num(r.impressions) + (r.falling ? ' ▼' : '') }),
          h('td', { class: 'hide-sm note', text: r.needs || '' })));
      });
      table.appendChild(h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, h('th', null, allBox), h('th', { text: 'Page' }), h('th', { text: 'In Google?' }), h('th', { class: 'n', text: 'Position' }), h('th', { class: 'n hide-sm', text: 'Clicks' }), h('th', { class: 'n hide-sm', text: 'Views' }), h('th', { class: 'hide-sm', text: 'What it needs' }))), tb));
      var footEl = h('div', { class: 'tblfoot' }, h('span', { text: 'Showing ' + num(st.rows.length) + ' of ' + num(st.shown) + (st.snapshotAt ? ' · Search Console figures from ' + RP.when(st.snapshotAt) : ' · no Search Console figures yet') }));
      if (st.rows.length < st.shown) footEl.appendChild(h('button', { type: 'button', class: 'btn2', onclick: function (e) { st.page++; busy(e.target, 'Loading…', load(true)); } }, 'Show 50 more'));
      table.appendChild(footEl);
    }
    // all the pages of the current filter, for "all except" when a filter is on
    function filteredUrls() {
      var out = [], page = 1;
      function more() {
        var b = body_(); b.page = page; b.limit = 200;
        return api('/api/v1/campaigns/candidates', 'POST', b).then(function (d) { d.rows.forEach(function (r) { out.push(r.url); }); if (out.length < d.shown && page < 5) { page++; return more(); } return out; });
      }
      return more();
    }
    next.addEventListener('click', function () {
      var req = { siteUrl: site, source: st.source, template: st.source === 'template' ? st.template : undefined };
      var p;
      if (!st.all) p = Promise.resolve(Object.assign(req, { urls: Object.keys(st.picked) }));
      else if (st.filter === 'all') p = Promise.resolve(Object.assign(req, { urls: st.source === 'paste' ? st.urls : undefined, allExcept: Object.keys(st.except) }));
      else p = filteredUrls().then(function (u) { return Object.assign(req, { urls: u.filter(function (x) { return !st.except[x]; }) }); });
      busy(next, 'Starting…', p.then(function (b) { return api('/api/v1/campaigns', 'POST', b); })).then(function (c) {
        camp = c; RP.autoCompetitors = c.id; RP.go('#campaign/' + c.id + '/2');
      }).catch(function (e) { alert(e.message); });
    });
    setup();
  }

  // a campaign past step 1: its pages (read only)
  function stepPagesDone() {
    var body = frame(1, camp.name, RP.plural(camp.pages, 'page') + ' in this campaign.');
    var ul = h('ul', { class: 'note', style: 'margin:0;padding-left:18px;max-height:420px;overflow:auto' });
    (camp.urls || []).slice(0, 1000).forEach(function (u) { ul.appendChild(h('li', null, h('a', { href: u, target: '_blank', rel: 'noopener', text: u.replace(/^https?:\/\/[^/]+/, '') || '/' }))); });
    body.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Pages' }), ul,
      h('p', { class: 'note', style: 'margin:10px 0 0', text: camp.step > 3 ? 'The drafts have been made, so the pages can no longer change. Start a new campaign for other pages.' : 'To change the pages, start a new campaign; this one keeps its findings.' })));
  }

  // ------------------------------------------------------------ step 2: see who wins
  function stepCompetitors() {
    var body = frame(2, camp.name, 'Step 2: who ranks above you for these pages, and what their pages have that yours do not.');
    var c = camp.competitors, locked = camp.step > 3;
    var run = h('button', { type: 'button', class: c ? 'btn2' : null }, c ? 'Check again' : 'Check now');
    run.addEventListener('click', function () {
      clear(out).appendChild(h('p', { class: 'muted', role: 'status', text: 'Checking Google\'s top 10 for up to 5 searches and reading the top pages. This takes up to a minute…' }));
      busy(run, 'Checking…', api('/api/v1/campaigns/' + camp.id + '/competitors', 'POST', {})).then(function (x) { camp = x; stepCompetitors(); }).catch(function (e) { clear(out).appendChild(err(e)); });
    });
    var out = h('div');
    var deep = h('button', { type: 'button', class: 'btn2' }, c && c.deep ? 'Look deeper again' : 'Look deeper (top 50)');
    deep.addEventListener('click', function () {
      clear(out).appendChild(h('p', { class: 'muted', role: 'status', text: 'Saving the top 50 results, reading the best 20 pages and comparing them with yours. This takes up to two minutes…' }));
      busy(deep, 'Working…', api('/api/v1/campaigns/' + camp.id + '/deep-check', 'POST', {})).then(function (x) { camp = x; stepCompetitors(); }).catch(function (e) { clear(out).appendChild(err(e)); });
    });
    if (!c) {
      body.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Who ranks #1 for these pages?' }),
        h('p', { class: 'note', text: 'RankPilot takes the main search of your ' + Math.min(5, camp.pages) + ' most-viewed pages in this campaign (from Search Console, or from the page address), checks Google India\'s top 10 for each, reads the best competitor pages and yours, and lists what they have that yours do not. It uses the free search services set up in Settings.' }),
        locked ? null : h('div', { class: 'row' }, run, ' ', deep)));
      body.appendChild(out);
      if (RP.autoCompetitors === camp.id && !locked) { RP.autoCompetitors = null; run.click(); }
      body.appendChild(nextFoot());
      return;
    }
    (c.notes || []).forEach(function (n) { body.appendChild(h('p', { class: 'empty', style: 'margin-bottom:12px', text: n })); });
    var main = h('div', { class: 'main-col' }), side = h('div', { class: 'side-col' });
    body.appendChild(h('div', { class: 'cols' }, main, side));
    body.appendChild(out);
    // the searches and their top 10
    var searches = c.searches || [];
    if (searches.length) {
      var p = h('div', { class: 'panel' }, h('h2', { text: 'The searches checked' }));
      var tabs = h('div', { class: 'seg', role: 'group', 'aria-label': 'Search', style: 'margin-bottom:12px' });
      var list = h('div', { class: 'serp' });
      var ours = String(camp.siteUrl).replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
      var showS = function (i) {
        [].forEach.call(tabs.children, function (b, j) { b.setAttribute('aria-pressed', String(i === j)); });
        var s = searches[i]; clear(list);
        list.appendChild(h('p', { class: 'note', style: 'margin:0 0 8px', text: 'For ' + s.page.replace(/^https?:\/\/[^/]+/, '') + ' · search words from ' + (s.queryFrom === 'address' ? 'the page address (no Search Console data yet)' : 'Search Console') + ' · your position: ' + (s.ourPosition == null ? 'not in the top 10' : s.ourPosition + (s.ourPositionFrom === 'search_console' ? ' (Search Console average)' : ' (in these results)')) }));
        if (s.error) list.appendChild(h('p', { class: 'error', text: s.error }));
        else if (!s.results.length) list.appendChild(h('p', { class: 'empty', text: 'Not checked: no Google-results service is set up.' }));
        s.results.forEach(function (r) {
          var mine = r.domain === ours || r.domain.slice(-ours.length - 1) === '.' + ours;
          list.appendChild(h('div', { class: 'r' + (mine ? ' ours' : '') }, h('span', { class: 'pos', text: String(r.position) }),
            h('span', { class: 't' }, h('a', { href: r.url, target: '_blank', rel: 'noopener', text: r.title || r.url }), h('span', { text: r.domain + (mine ? ' (you)' : '') }))));
        });
      };
      searches.forEach(function (s, i) { tabs.appendChild(h('button', { type: 'button', onclick: function () { showS(i); } }, s.query)); });
      p.appendChild(tabs); p.appendChild(list); main.appendChild(p); showS(0);
    }
    // what the top pages have
    var ideas = c.ideas || [], them = (c.example && c.example.them) || [];
    var ip = h('div', { class: 'panel' }, h('h2', { text: 'What the top pages have that yours do not' }));
    if (c.example) ip.appendChild(h('p', { class: 'note', style: 'margin-top:-4px', text: 'Compared for "' + c.example.query + '": your page ' + c.example.page.replace(/^https?:\/\/[^/]+/, '') + ' against ' + RP.plural(them.length, 'competitor page') + '. Switched-on ideas switch their kind of change on in step 3. Nothing is copied: the text is written from your own data.' }));
    if (!ideas.length) ip.appendChild(h('p', { class: 'empty', text: !them.length ? 'Nothing to compare yet: no competitor page could be read.' : 'Your page already has what the top pages have.' }));
    else {
      var grid = h('div', { style: '--n:' + Math.max(1, them.length) });
      var hd = h('div', { class: 'idea head' }, h('span', { text: 'Use' }), h('span', { text: 'Idea' }));
      var src = searches.filter(function (s) { return s.page === c.example.page && s.query === c.example.query; })[0];
      var siteOf = function (u) { var r = src && src.results.filter(function (x) { return x.url === u; })[0]; return r ? r.domain : u.replace(/^https?:\/\/(www\.)?/, '').replace(/[/?#].*$/, ''); };
      them.forEach(function (t) { var r = src && src.results.filter(function (x) { return x.url === t.url; })[0]; hd.appendChild(h('span', { class: 'c comp', title: t.url, text: (r ? '#' + r.position + ' ' : '') + siteOf(t.url) })); });
      hd.appendChild(h('span', { class: 'c', text: 'You' })); grid.appendChild(hd);
      var dot = function (has, detail) { return h('span', { class: 'c', title: detail || '' }, h('span', { class: 'has ' + has, role: 'img', 'aria-label': has === 'yes' ? 'Has it' : has === 'partly' ? 'Partly' : 'Does not have it' })); };
      ideas.forEach(function (i) {
        var row = h('div', { class: 'idea' }, sw(i.on, 'Use: ' + i.signal, function (v) { return patch({ ideas: (function () { var o = {}; o[i.id] = v; return o; })() }); }, locked),
          h('span', { class: 't' }, h('b', { text: i.signal }), h('span', { text: i.ours })));
        them.forEach(function (t) { var x = (i.have || []).filter(function (y) { return y.url === t.url; })[0]; var d = x ? dot(x.has, x.detail) : dot('no'); d.classList.add('comp'); row.appendChild(d); });
        row.appendChild(dot(i.us, i.usDetail)); grid.appendChild(row);
      });
      ip.appendChild(grid);
    }
    main.appendChild(ip);
    (c.read || []).filter(function (r) { return !r.ok; }).forEach(function (r) { main.appendChild(h('p', { class: 'note', text: 'Could not read ' + r.url + ': ' + (r.note || '') })); });
    // who holds the top 3
    var share = c.share || [], n = searches.filter(function (s) { return s.results.length; }).length || 1;
    var sp = h('div', { class: 'panel' }, h('h2', { text: 'Who holds the top 3' }), h('p', { class: 'note', style: 'margin-top:-4px', text: 'How many of the ' + RP.plural(n, 'search') + ' each site is in the top 3 for (and in the top 10).' }));
    if (!share.length) sp.appendChild(h('p', { class: 'empty', text: 'No results to count.' }));
    share.forEach(function (s) {
      sp.appendChild(h('div', { class: 'share' + (s.ours ? ' ours' : '') }, h('span', { text: s.domain + (s.ours ? ' (you)' : '') }),
        h('span', { class: 'note', style: 'text-align:right', text: s.top3 + ' of ' + n + ' (' + s.top10 + ')' }),
        h('span', { class: 'b', style: 'grid-column:1 / -1' }, h('span', { style: 'width:' + Math.round(100 * s.top3 / n) + '%' }))));
    });
    side.appendChild(sp);
    // link gap
    var g = c.gap, gp = h('div', { class: 'panel' }, h('h2', { text: 'Sites that link to them, not to you' }));
    if (!g || !g.sites || !g.sites.length) gp.appendChild(h('p', { class: 'empty', text: (g && g.note) || 'No link data yet.' }));
    else {
      gp.appendChild(h('p', { class: 'note', text: num(g.total) + ' sites link to two or more of the sites above you' + (g.ourSites ? '; ' + num(g.ourSites) + ' link to you' : '') + '. Ask them for a link to your best page.' }));
      g.sites.forEach(function (s) { gp.appendChild(h('div', { class: 'quota' }, h('div', { class: 'qt' }, h('span', { text: s.domain }), h('span', { text: s.authority == null ? '' : 'standing ' + s.authority })), h('span', { class: 'note', text: 'Links to ' + s.linksTo.join(', ') }))); });
    }
    side.appendChild(gp);
    // the deeper look: top 50 saved, top pages read, what the winners share
    var d = c.deep, dp = h('div', { class: 'panel' }, h('h2', { text: 'The top 50, saved' }));
    if (!d) dp.appendChild(h('p', { class: 'note', text: 'Saves what Google shows for the first search (up to 50 results, with the date), reads the best 20 pages and shows what they have in common.' }));
    else {
      dp.appendChild(h('p', { class: 'note', style: 'margin-top:-4px', text: RP.plural(d.returned, 'result') + ' saved (asked for ' + d.requested + '); read ' + d.read + ' of ' + d.tried + ' pages.' + (d.note ? ' ' + d.note : '') }));
      var pr = d.profile || {};
      [['Typical length', num(pr.medianWords) + ' words'], ['Have a FAQ', pr.shareWithFaq + '%'], ['Have a table', pr.shareWithTables + '%'], ['Have breadcrumbs', pr.shareWithBreadcrumb + '%'], ['Show reviews', pr.shareWithReviews + '%'], ['Typical headings (H2)', String(pr.medianHeadings)], ['Typical images', String(pr.medianImages)]].forEach(function (x) {
        dp.appendChild(h('div', { class: 'share' }, h('span', { text: x[0] }), h('span', { class: 'note', style: 'text-align:right', text: x[1] })));
      });
    }
    if (!locked) dp.appendChild(h('div', { style: 'margin-top:10px' }, deep));
    side.appendChild(dp);
    if (!locked) side.appendChild(h('div', null, run));
    body.appendChild(nextFoot());
    function nextFoot() {
      if (locked) return h('span');
      var on = (camp.competitors && camp.competitors.ideas || []).filter(function (i) { return i.on; }).length;
      var b = h('button', { type: 'button', class: 'go' }, 'Next: pick changes');
      b.addEventListener('click', function () { busy(b, 'Saving…', camp.stage === 'competitors' ? patch({ stage: 'fixes' }) : Promise.resolve(camp)).then(function () { RP.go('#campaign/' + camp.id + '/3'); }).catch(function (e) { alert(e.message); }); });
      return foot(camp.competitors ? RP.plural(on, 'idea') + ' switched on' : 'Not checked yet', camp.competitors ? 'They switch on the matching changes in the next step.' : 'You can also skip this and pick the changes yourself.', null, b);
    }
  }

  // ------------------------------------------------------------ step 3: pick changes
  function stepFixes() {
    var locked = camp.step > 3;
    var body = frame(3, camp.name, 'Step 3: what RankPilot may change on these ' + RP.plural(camp.pages, 'page') + '. Every change is checked before it is published, and anything that states a price, RERA number, distance or date waits for your OK.');
    if (locked) body.appendChild(h('p', { class: 'empty', style: 'margin-bottom:12px', text: 'The drafts have been made with these choices. They can no longer change.' }));
    var wrap = h('div', { class: 'cols' }), main = h('div', { class: 'main-col' }), side = h('div', { class: 'side-col' });
    wrap.appendChild(main); wrap.appendChild(side); body.appendChild(wrap);
    var sumTitle = h('b'), sumText = h('span'), go = h('button', { type: 'button', class: 'go' }, 'Make the drafts');
    var suggested = {}; ((camp.competitors && camp.competitors.ideas) || []).forEach(function (i) { if (i.on) suggested[i.changeType] = true; });
    function count() {
      var on = Object.keys(camp.fixes).filter(function (k) { return camp.fixes[k]; }).length;
      var per = camp.useAi ? 5 : 20, runs = Math.ceil(camp.pages / per);
      sumTitle.textContent = RP.plural(on, 'kind of change', 'kinds of change') + ' on · ' + RP.plural(camp.pages, 'page');
      sumText.textContent = 'Made ' + per + ' pages at a time: ' + RP.plural(runs, 'run') + ', one after another.';
      go.disabled = !on || locked;
    }
    (fixTypes ? Promise.resolve(fixTypes) : api('/api/v1/campaigns/fix-types').then(function (d) { fixTypes = d; return d; })).then(function (ft) {
      ft.groups.forEach(function (g) {
        var p = h('div', { class: 'panel' }, h('h2', { text: g.title }), h('p', { class: 'note', style: 'margin-top:-4px', text: g.note }));
        g.items.forEach(function (it) {
          p.appendChild(h('div', { class: 'fix' }, h('div', { class: 'row1' },
            h('span', { class: 't' }, h('b', { text: it.name }), h('span', { text: it.scope + (suggested[it.type] ? ' · suggested by step 2' : '') })),
            sw(!!camp.fixes[it.type], it.name, function (v) { var o = {}; o[it.type] = v; return patch({ fixes: o }).then(count); }, locked))));
        });
        main.appendChild(p);
      });
      count();
    }).catch(function (e) { main.appendChild(err(e)); });
    side.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Writing' }),
      h('div', { class: 'fix' }, h('div', { class: 'row1' }, h('span', { class: 't' }, h('b', { text: 'Write with free AI' }), h('span', { text: 'Off: only what can be filled from your own data (titles, descriptions, links, tables).' })),
        sw(camp.useAi, 'Write with free AI', function (v) { return patch({ useAi: v }).then(count); }, locked))),
      h('p', { class: 'note', text: 'The AI services are the free tiers set up in Settings; when one reaches its daily limit the next one takes over. A sentence with a figure that is not in your data is left out.' })));
    side.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'What happens next' }), h('ol', { class: 'plan' },
      h('li', null, h('span', { class: 'n', text: '1' }), h('span', { class: 't' }, h('b', { text: 'Drafts, a few pages at a time' }), h('span', { text: 'Each page is read, audited and given its changes.' }))),
      h('li', null, h('span', { class: 'n', text: '2' }), h('span', { class: 't' }, h('b', { text: 'Every change is checked' }), h('span', { text: 'Facts against your data; the page must score better after.' }))),
      h('li', null, h('span', { class: 'n', text: '3' }), h('span', { class: 't' }, h('b', { text: 'You read them' }), h('span', { text: 'Nothing is published until you press Publish in step 5.' }))))));
    go.addEventListener('click', function () {
      busy(go, 'Starting…', api('/api/v1/campaigns/' + camp.id + '/drafts', 'POST', {})).then(function (c) { camp = c; RP.go('#campaign/' + camp.id + '/4'); }).catch(function (e) { alert(e.message); });
    });
    if (!locked) body.appendChild(h('div', { class: 'sticky-foot' }, h('div', { class: 'in' }, h('div', { class: 'sum' }, sumTitle, sumText), h('span', { class: 'cost', text: '₹0 · free AI models' }), go)));
  }

  // ------------------------------------------------------------ step 4: check drafts
  var TYPE = { replace_title: 'Search title', replace_meta_description: 'Search description', replace_h1: 'Main heading', insert_section: 'New section', rewrite_text: 'Clearer text', rename_heading: 'Heading', add_table: 'Table', insert_link: 'Link', add_visual_spec: 'Image brief', developer_task: 'Template task' };
  var STATUS = { ready: 'Ready', waits: 'Waits for your OK', held: 'Held back', worse: 'Would make it worse', off: 'Switched off' };
  function stepReview() {
    var body = frame(4, camp.name, 'Step 4: read the drafts. Only changes marked Ready, and the ones you approve, go into the pull request.');
    if (camp.stage === 'drafting') {
      var d = camp.drafting, total = camp.pages || 1;
      var p = h('div', { class: 'panel', role: 'status' }, h('h2', { text: 'Making the drafts' }),
        h('div', { class: 'big', text: num(d.pagesDone) + ' of ' + num(camp.pages) }), h('p', { class: 'note', text: 'pages done. ' + (camp.useAi ? '5' : '20') + ' pages at a time, one run after another. You can close this page: the work carries on, and this page shows the drafts when they are ready.' }),
        h('div', { class: 'bar3', style: 'margin:10px 0' }, h('span', { class: 'in', style: 'width:' + Math.round(100 * d.pagesDone / total) + '%' })));
      (camp.batches || []).forEach(function (b, i) { p.appendChild(h('div', { class: 'quota' }, h('div', { class: 'qt' }, h('span', { text: 'Run ' + (i + 1) + ': ' + RP.plural(b.pages, 'page') }), h('span', { text: b.status === 'running' ? 'Working' : b.status === 'done' ? 'Done' : b.status === 'failed' ? 'Failed' : b.status })), b.note ? h('span', { class: 'note', text: b.note }) : null)); });
      body.appendChild(p);
      stopPoll();
      poll = setTimeout(function () { if (!shown) return; api('/api/v1/campaigns/' + camp.id).then(function (c) { camp = c; if (shown && /#campaign\//.test(location.hash)) stepReview(); }).catch(function () { /* try again on the next round */ }); }, 6000);
      return;
    }
    var out = h('div', null, h('p', { class: 'muted', text: 'Loading the drafts…' }));
    body.appendChild(out);
    api('/api/v1/campaigns/' + camp.id + '/review').then(function (r) {
      clear(out);
      var k = r.counts;
      out.appendChild(h('div', { class: 'kpis' },
        h('div', { class: 'kpi' }, h('span', { class: 'lab', text: 'Ready' }), h('span', { class: 'val st-ready', text: num(k.ready) }), h('span', { class: 'flat', text: 'go into the pull request' })),
        h('div', { class: 'kpi' }, h('span', { class: 'lab', text: 'Wait for your OK' }), h('span', { class: 'val', text: num(k.waits) }), h('span', { class: 'flat', text: 'state a figure to check' })),
        h('div', { class: 'kpi' }, h('span', { class: 'lab', text: 'Held back' }), h('span', { class: 'val', text: num(k.held + k.worse) }), h('span', { class: 'flat', text: 'failed a check or would lower the score' })),
        h('div', { class: 'kpi' }, h('span', { class: 'lab', text: 'SEO score, middle page' }), h('span', { class: 'val', text: r.middle ? r.middle.before + ' → ' + r.middle.after : '—' }), h('span', { class: 'flat', text: r.middle ? 'out of 100, before → after' : 'no scores yet' }))));
      if (r.waiting.length) {
        var w = h('div', { class: 'panel', style: 'margin-bottom:16px' }, h('h2', { text: RP.plural(r.waiting.length, 'change waits', 'changes wait') + ' for your OK' }),
          h('p', { class: 'note', style: 'margin-top:-4px', text: 'Each states a price, RERA number, distance or date. Check it against a current source, then approve or leave it out in Approvals. Changes you leave out are simply not published.' }));
        r.waiting.slice(0, 8).forEach(function (a) {
          w.appendChild(h('div', { class: 'ask' }, h('span', { class: 't' }, h('b', { text: (TYPE[a.type] || RP.words(a.type)) + ' · ' + a.pageUrl.replace(/^https?:\/\/[^/]+/, '') }), h('span', { text: '"' + String(a.text || '').slice(0, 220) + (String(a.text || '').length > 220 ? '…' : '') + '"' }), a.reasons.length ? h('span', { text: a.reasons.join('; ') }) : null),
            h('span', { class: 'acts' }, h('a', { class: 'btn2', href: '#approvals', style: 'display:inline-flex;align-items:center;min-height:38px;padding:0 14px;border-radius:10px;text-decoration:none;font-weight:600', text: 'Check' }))));
        });
        if (r.waiting.length > 8) w.appendChild(h('p', { class: 'note', text: 'And ' + (r.waiting.length - 8) + ' more in Approvals.' }));
        out.appendChild(w);
      }
      var t = h('div', { class: 'tblwrap' });
      if (!r.pages.length) t.appendChild(h('p', { class: 'empty', style: 'margin:0;border:0', text: 'No drafts: the runs made no changes. ' + ((camp.batches || []).map(function (b) { return b.note; }).filter(Boolean)[0] || '') }));
      else {
        var tb = h('tbody');
        r.pages.forEach(function (pg) {
          tb.appendChild(h('tr', null, h('td', { colspan: 4, style: 'background:var(--bg)' }, h('b', { text: pg.name }), ' ', h('a', { class: 'pth', href: pg.pageUrl, target: '_blank', rel: 'noopener', text: pg.pageUrl.replace(/^https?:\/\/[^/]+/, '') }),
            h('span', { class: 'note', style: 'margin-left:8px', text: pg.scoreBefore != null && pg.scoreAfter != null ? 'score ' + pg.scoreBefore + ' → ' + pg.scoreAfter : '' }))));
          pg.changes.forEach(function (x) {
            var after = String(x.after || '');
            tb.appendChild(h('tr', null,
              h('td', { text: TYPE[x.type] || RP.words(x.type) }),
              h('td', { class: 'hide-sm note', text: x.before ? String(x.before).slice(0, 160) : '—' }),
              h('td', null, after.length > 400 ? h('details', null, h('summary', { text: after.slice(0, 160) + '…' }), h('div', { style: 'white-space:pre-wrap', text: after })) : h('span', { style: 'white-space:pre-wrap', text: after })),
              h('td', null, h('span', { class: 'st-' + x.status, text: STATUS[x.status] || x.status }), x.why ? h('div', { class: 'note', text: x.why }) : null)));
          });
        });
        t.appendChild(h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', { text: 'Change' }), h('th', { class: 'hide-sm', text: 'Now' }), h('th', { text: 'Draft' }), h('th', { text: 'Status' }))), tb));
      }
      out.appendChild(h('h2', { class: 'section-title', text: 'Every draft, page by page' }));
      out.appendChild(t);
      var b = h('button', { type: 'button', class: 'go', disabled: !k.ready && !k.waits }, 'Next: publish');
      b.addEventListener('click', function () { RP.go('#campaign/' + camp.id + '/5'); });
      out.appendChild(foot(RP.plural(k.ready, 'change') + ' ready', k.waits ? RP.plural(k.waits, 'more goes', 'more go') + ' in once approved.' : 'Nothing is published until you press Publish.', null, b));
    }).catch(function (e) { clear(out).appendChild(err(e)); });
  }

  // ------------------------------------------------------------ step 5: publish
  var SUBMIT = [
    ['sitemap', 'Ask Google to read the sitemaps again', 'Search Console is told the sitemaps changed. Needs Search Console write access (setup task 4).'],
    ['indexnow', 'Tell Bing and others (IndexNow)', 'The changed addresses are sent to IndexNow, which Bing, Yandex and others read. Needs an IndexNow key (setup task 6).'],
    ['inspect', 'Check the pages in Google again first', 'They go to the front of the daily URL Inspection list, so you see sooner whether Google has them.'],
    ['track', 'Measure clicks for 28 days', 'Clicks, views and position of the changed pages, 28 days before and after.'],
  ];
  function stepPublish() {
    var body = frame(5, camp.name, 'Step 5: the changes join RankPilot\'s open pull request on your website\'s GitHub, or start one. They go live when you merge it; then Google is told to look again.');
    var pub = camp.published;
    if (pub) {
      var p = h('div', { class: 'panel', style: 'margin-bottom:16px' }, h('h2', { text: 'Published ' + RP.when(pub.at) }));
      (pub.pullRequests || []).forEach(function (pr) {
        p.appendChild(h('div', { class: 'quota' }, h('div', { class: 'qt' }, pr.url ? h('a', { href: pr.url, target: '_blank', rel: 'noopener', text: 'Pull request #' + pr.number }) : h('span', { text: 'Run ' + pr.batch + ': no pull request' }), h('span', { text: pr.number ? RP.plural(pr.applied, 'change') + ' on ' + RP.plural(pr.pages, 'page') : '' })), pr.note ? h('span', { class: 'note', text: pr.note }) : null));
      });
      var ol = h('ol', { class: 'plan', style: 'margin-top:14px' });
      (pub.steps || []).forEach(function (s, i) { ol.appendChild(h('li', { class: s.status }, h('span', { class: 'n', text: s.status === 'done' ? '✓' : s.status === 'failed' ? '!' : String(i + 1) }), h('span', { class: 't' }, h('b', { text: s.name }), h('span', { text: s.detail })))); });
      p.appendChild(ol);
      p.appendChild(h('p', { class: 'note', style: 'margin:12px 0 0', text: pub.note }));
      body.appendChild(p);
    }
    var cols = h('div', { class: 'cols' }), main = h('div', { class: 'main-col' }), side = h('div', { class: 'side-col' });
    cols.appendChild(main); cols.appendChild(side); body.appendChild(cols);
    var repoBox = h('div', { class: 'panel' }, h('h2', { text: 'Your website\'s code' }), h('p', { class: 'muted', text: 'Loading your GitHub repositories…' }));
    main.appendChild(repoBox);
    var sel = null, repos = [];
    api('/api/v1/github/repos').then(function (d) {
      repos = d.repos || []; clear(repoBox).appendChild(h('h2', { text: 'Your website\'s code' }));
      if (!repos.length) { repoBox.appendChild(h('p', { class: 'empty', text: 'The RankPilot GitHub app is not installed on any repository you can reach. Install it on the website repository in Settings.' })); go.disabled = true; return; }
      sel = h('select', { 'aria-label': 'Repository' });
      repos.forEach(function (r, i) { var o = h('option', { value: String(i), text: r.fullName + (r.private ? ' (private)' : '') }); if (/homz/i.test(r.fullName) && !/scrape|backend/i.test(r.fullName)) o.selected = true; sel.appendChild(o); });
      repoBox.appendChild(h('label', { class: 'note', style: 'display:block;margin-bottom:6px', text: 'Repository the pull requests go to' })); repoBox.appendChild(sel);
      repoBox.appendChild(h('p', { class: 'note', text: 'Everything goes into one open pull request for the default branch, so there is only one to read. A person merges it; nothing is merged here.' }));
    }).catch(function (e) {
      clear(repoBox).appendChild(h('h2', { text: 'Your website\'s code' }));
      repoBox.appendChild(h('p', { class: 'empty', text: e.status === 401 ? 'Sign in with GitHub first (Settings > Your website\'s code on GitHub). Publishing opens pull requests in your name.' : e.message }));
      if (e.status === 401) repoBox.appendChild(h('a', { href: '#gh' }, 'Sign in with GitHub'));
      go.disabled = true;
    });
    var sp = h('div', { class: 'panel' }, h('h2', { text: 'After the pull request' }));
    sp.appendChild(h('div', { class: 'fix' }, h('div', { class: 'row1' }, h('span', { class: 't' }, h('b', { text: 'Pull request on GitHub' }), h('span', { text: 'Always: this is how changes reach the website.' })), sw(true, 'Pull request on GitHub', function () { return Promise.resolve(); }, true))));
    SUBMIT.forEach(function (s) {
      sp.appendChild(h('div', { class: 'fix' }, h('div', { class: 'row1' }, h('span', { class: 't' }, h('b', { text: s[1] }), h('span', { text: s[2] })),
        sw(!!camp.submit[s[0]], s[1], function (v) { var o = {}; o[s[0]] = v; return api('/api/v1/campaigns/' + camp.id, 'PATCH', { submit: o }).then(function (c) { camp.submit = c.submit; }); }))));
    });
    main.appendChild(sp);
    side.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Good to know' }),
      h('p', { class: 'note', text: 'Google decides when to crawl and whether to rank a page. Asking it to look again speeds up the crawl; it does not guarantee a position.' }),
      h('p', { class: 'note', text: 'Changes waiting for your OK are left out until you approve them. Press Publish again after approving, and they join the open pull request.' })));
    var go = h('button', { type: 'button', class: 'go' }, pub ? 'Publish what is new' : 'Publish');
    go.addEventListener('click', function () {
      if (!sel) return;
      var r = repos[Number(sel.value)];
      var submit = {}; SUBMIT.forEach(function (s) { submit[s[0]] = !!camp.submit[s[0]]; });
      busy(go, 'Adding the changes to the pull request…', api('/api/v1/campaigns/' + camp.id + '/publish', 'POST', { installationId: r.installationId, repo: r.fullName, submit: submit })).then(function (c) { camp = c; stepPublish(); RP.approvalsBadge(); }).catch(function (e) { alert(e.message); });
    });
    body.appendChild(foot(pub ? 'Already published' : 'Ready to publish', pub ? 'Publishing again only adds the runs that are not in a pull request yet.' : 'Pull requests first; Google is told once they are merged and live.', '₹0 · free AI models', go));
  }

  // ------------------------------------------------------------ routing
  function open(parts) {
    stopPoll();
    var id = parts[1], want = Number(parts[2]) || 0;
    if (!site) { clear(box).appendChild(h('p', { class: site === undefined ? 'muted' : 'empty', text: site === undefined ? 'Loading…' : 'Pick your website at the top first.' })); return; }
    if (id === 'new') { camp = null; stepPages(); return; }
    if (!CAMPAIGN.test(id || '')) { list(); return; }
    var my = ++ticket;
    var draw = function () {
      var s = want && want <= reachOf(camp) ? want : camp.step;
      if (s === 1) stepPagesDone(); else if (s === 2) stepCompetitors(); else if (s === 3) stepFixes(); else if (s === 4) stepReview(); else stepPublish();
    };
    if (camp && camp.id === id && want) { draw(); return; }
    clear(box).appendChild(h('p', { class: 'muted', text: 'Loading the campaign…' }));
    api('/api/v1/campaigns/' + id).then(function (c) { if (my !== ticket) return; camp = c; draw(); }).catch(function (e) { clear(box).appendChild(err(e)); });
  }
  var lastParts = null;
  RP.onSite(function (s) { var changed = site && s !== site; site = s; if (shown) { if (changed) RP.go('#campaigns'); else if (lastParts) route(lastParts); } });
  function route(parts) { if (parts[0] === 'campaign') open(parts); else { stopPoll(); list(); } }
  RP.onRoute(function (view, parts) { shown = view === 'campaigns'; lastParts = parts; if (!shown) { stopPoll(); return; } route(parts); });
})();
