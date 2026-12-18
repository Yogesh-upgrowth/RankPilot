/* RankPilot: Trends. What people want for a topic, from Google's top 10, Reddit and Quora, counted into tags, the pages
   of the site those tags point at, and a campaign started from them. Everything from the server is inserted with
   textContent, never as HTML. No dependencies. */
(function () {
  'use strict';
  if (!window.RP) return;
  var RP = window.RP, h = RP.h, clear = RP.clear, $ = function (id) { return document.getElementById(id); };
  var body = $('trends-body');
  if (!body) return;
  var KIND = { topic: 'What people care about', property: 'Kinds of property', sector: 'Sectors', developer: 'Developers', place: 'Places and roads' };
  var SRC = { google: 'Google', suggest: 'Google search box', reddit: 'Reddit', quora: 'Quora' };
  var SRCS = ['google', 'suggest', 'reddit', 'quora'];
  function vol(p) {
    if (p.volume == null) return 'no monthly figure';
    var n = RP.num(p.volume) + ' a month';
    return p.kind === 'estimate' ? '~' + n + ' (estimate)' : p.kind === 'range' ? '~' + n + ' (range)' : n;
  }
  var current = null, started = false;

  function busy(btn, label, p) {
    var t = btn.textContent; btn.disabled = true; btn.textContent = label;
    return p.then(function (x) { btn.disabled = false; btn.textContent = t; return x; }, function (e) { btn.disabled = false; btn.textContent = t; throw e; });
  }
  function err(e) { return h('p', { class: 'error', role: 'alert', text: e && e.message ? e.message : String(e) }); }

  var repos = null;
  /** The person's GitHub repositories (for opening pull requests), loaded once. */
  function loadRepos() {
    if (repos) return Promise.resolve(repos);
    return RP.api('/api/v1/github/repos').then(function (d) { repos = d.repos || []; return repos; });
  }
  function repoPicker() {
    var sel = h('select', { 'aria-label': 'Website repository' }), note = h('span', { class: 'muted', text: 'Loading your repositories…' });
    loadRepos().then(function (rs) {
      clear(note);
      if (!rs.length) { note.textContent = 'The RankPilot GitHub app is not installed on any repository you can reach (see Settings).'; return; }
      rs.forEach(function (r, i) { var o = h('option', { value: String(i), text: r.fullName + (r.private ? ' (private)' : '') }); if (/homz/i.test(r.fullName) && !/scrape|backend/i.test(r.fullName)) o.selected = true; sel.appendChild(o); });
    }).catch(function (e) { repos = null; note.textContent = e && e.status === 401 ? 'Sign in with GitHub (Settings) to open pull requests.' : 'Could not load your repositories: ' + ((e && e.message) || 'unknown error') + ' (reload the page to try again).'; });
    return { el: h('span', null, sel, ' ', note), target: function () { var r = repos && repos[Number(sel.value)]; return r ? { installationId: r.installationId, repo: r.fullName } : null; } };
  }
  function item(i) {
    var label = i.mode === 'update' ? 'Existing pages reworded' : i.mode === 'new' ? 'New page written' : 'Failed';
    var extra = i.campaignId ? h('a', { href: '#campaign/' + i.campaignId, text: '  open the campaign' }) : null;
    return h('li', null, h('strong', { text: i.keyword }), h('span', { class: 'muted', text: '  ' + label + (i.searches ? '  ·  ' + RP.num(i.searches) + ' searches a month' : '') }), h('div', { class: 'note', text: i.note }), extra);
  }

  function autoCard() {
    var how = h('select', { 'aria-label': 'Where the topics come from' }, h('option', { value: 'discover', text: 'Find topics from Google searches (Discover)' }), h('option', { value: 'list', text: 'Pick from my Gurgaon list' }));
    var preview = h('button', { type: 'button', class: 'secondary', text: 'Preview topics' }), pv = h('div');
    var count = h('select', { 'aria-label': 'How many topics' }, [1, 2, 3, 4, 5].map(function (n) { return h('option', { value: String(n), text: n + (n === 1 ? ' topic' : ' topics'), selected: n === 3 }); }));
    var pub = h('input', { type: 'checkbox', id: 'auto-pr' }); pub.checked = true;
    var picker = repoPicker(), go = h('button', { type: 'button', text: 'Run automatically' }), out = h('div'), list = h('div');
    function kw() {
      var s = RP.site(); if (!s) return;
      RP.api('/api/v1/trends/keywords?siteUrl=' + encodeURIComponent(s)).then(function (d) {
        var all = d.keywords || [], cool = Date.now() - 14 * 86400000, done = all.filter(function (k) { return k.lastRunAt && new Date(k.lastRunAt).getTime() > cool; }).length;
        clear(list).appendChild(h('p', { class: 'note', text: all.length + ' Gurgaon topics in the list (' + done + ' looked at in the last 14 days). Each run picks some at random from the others.' }));
      }).catch(function () { /* not signed in yet */ });
    }
    go.addEventListener('click', function () {
      var s = RP.site(); if (!s) { clear(out).appendChild(err(new Error('Choose a website first.'))); return; }
      var b = { siteUrl: s, count: Number(count.value), discover: how.value === 'discover' };
      if (pub.checked) { var t = picker.target(); if (!t) { clear(out).appendChild(err(new Error('Choose a repository, or untick "Open pull requests by themselves".'))); return; } b.publish = t; }
      clear(out).appendChild(h('p', { class: 'muted', role: 'status', text: 'Reading Google, Reddit and Quora for each topic, then rewording pages or writing new ones. This can take a few minutes…' }));
      busy(go, 'Running…', RP.api('/api/v1/trends/auto', 'POST', b)).then(function (r) {
        clear(out).appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Done' }), h('p', { text: r.note }), r.discovered ? h('p', { class: 'note', text: 'Topics found from: ' + r.discovered.seeds.join(', ') + (r.discovered.volumesUsed ? ' (ranked by monthly searches).' : '.') + ' ' + (r.discovered.notes || []).join(' ') }) : null, h('ul', { class: 'plain' }, (r.items || []).map(item)),
          r.pullRequest && r.pullRequest.pullRequest ? h('p', null, 'Pull request for the new pages: ', h('a', { href: r.pullRequest.pullRequest.url, target: '_blank', rel: 'noopener', text: '#' + r.pullRequest.pullRequest.number })) : null,
          r.pullRequestNote ? h('p', { class: 'note', text: r.pullRequestNote }) : null));
        kw(); guides();
      }).catch(function (e) { clear(out).appendChild(err(e)); });
    });
    preview.addEventListener('click', function () {
      var s = RP.site(); if (!s) { clear(pv).appendChild(err(new Error('Choose a website first.'))); return; }
      clear(pv).appendChild(h('p', { class: 'muted', role: 'status', text: "Asking Google's search box what people type, then Keyword Planner for monthly searches…" }));
      busy(preview, 'Looking…', RP.api('/api/v1/trends/discover', 'POST', { siteUrl: s, count: Number(count.value) })).then(function (d) {
        clear(pv).appendChild(h('div', { class: 'panel' }, h('h3', { text: 'Topics Discover would take' }),
          h('p', { class: 'note', text: 'Starting from: ' + d.seeds.join(', ') + '. ' + d.found + ' Gurgaon real estate searches found' + (d.volumesUsed ? '; ranked with monthly searches.' : '; ranked by how strongly Google shows them.') }),
          h('ul', { class: 'plain' }, d.topics.map(function (t) { return h('li', null, h('strong', { text: t.keyword }), h('span', { class: 'muted', text: '  ' + vol(t) }), h('span', { class: 'muted', text: '  ' + t.from.map(function (x) { return SRC[x]; }).join(' + ') })); })),
          (d.notes || []).map(function (n) { return h('p', { class: 'note', text: n }); })));
      }).catch(function (e) { clear(pv).appendChild(err(e)); });
    });
    var gbox = h('div');
    function guides() {
      var s = RP.site(); if (!s) return;
      RP.api('/api/v1/trends/guides?siteUrl=' + encodeURIComponent(s)).then(function (d) {
        clear(gbox); var gs = d.guides || []; if (!gs.length) return;
        var drafts = gs.filter(function (g) { return g.status === 'draft'; }), ul = h('ul', { class: 'plain' });
        gs.forEach(function (g) {
          ul.appendChild(h('li', null, h('strong', { text: g.entry.h1 || g.topic }), h('span', { class: 'muted', text: '  /guides/' + g.slug + '  ·  ' + (g.status === 'in_pr' ? 'in a pull request' : 'waiting for a pull request') }),
            g.pr ? h('a', { href: g.pr.url, target: '_blank', rel: 'noopener', text: '  #' + g.pr.number }) : null,
            (g.dropped || []).length ? h('div', { class: 'note', text: g.dropped.length + ' sentence(s) were left out by the safety checks (prices, RERA, figures, praise, offers).' }) : null));
        });
        var card = h('div', { class: 'card' }, h('h2', { text: 'New pages' }), h('p', { class: 'muted', text: 'Pages written for topics the site had no page for. They hold no prices or project facts, link to related pages of your site, and add a "Related guide" link back on those pages.' }), ul);
        if (drafts.length) {
          var pk = repoPicker(), pr = h('button', { type: 'button', text: 'Open a pull request for ' + drafts.length + ' new page' + (drafts.length === 1 ? '' : 's') }), msg = h('div');
          pr.addEventListener('click', function () {
            var t = pk.target(); if (!t) { clear(msg).appendChild(err(new Error('Choose a repository.'))); return; }
            busy(pr, 'Opening…', RP.api('/api/v1/trends/guides/publish', 'POST', { siteUrl: s, installationId: t.installationId, repo: t.repo })).then(function (o) {
              clear(msg).appendChild(h('p', null, o.pullRequest ? ['Pull request ', h('a', { href: o.pullRequest.url, target: '_blank', rel: 'noopener', text: '#' + o.pullRequest.number }), ' is open. A person reviews and merges it.'] : o.note));
              (o.manualSteps || []).forEach(function (m) { msg.appendChild(h('p', { class: 'note', text: m })); }); guides();
            }).catch(function (e) { clear(msg).appendChild(err(e)); });
          });
          card.appendChild(h('p', null, pk.el)); card.appendChild(pr); card.appendChild(msg);
        }
        gbox.appendChild(card);
      }).catch(function () { /* not signed in yet */ });
    }
    RP.onSite(function () { kw(); guides(); });
    return h('div', null,
      h('div', { class: 'card' },
        h('h2', { text: 'Automatic run' }),
        h('p', { class: 'muted', text: 'Finds the topics for you (no typing): asks Google\'s search box what people type about Gurgaon real estate, and Keyword Planner how many search each, then takes the strongest. For each: reads Google, its search box, Reddit and Quora; if your site has matching pages it rewords their titles, descriptions, headings and sections; if not, it writes a new page that links to the related pages. Then it opens the pull request. Nothing is merged by RankPilot, and prices and RERA details are never changed.' }),
        h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' }, how, count, preview, h('label', null, pub, ' Open pull requests by themselves'), picker.el, go),
        pv, list),
      out, gbox);
  }

  /** The 4-hourly automatic schedule: keywords from the uploaded Keyword Planner export, one pull request per run. */
  function scheduleCard() {
    var picker = repoPicker(), on = h('input', { type: 'checkbox', id: 'sched-on' });
    var count = h('select', { 'aria-label': 'Keywords per run' }, [1, 2, 3, 4].map(function (n) { return h('option', { value: String(n), text: n + (n === 1 ? ' keyword' : ' keywords'), selected: n === 3 }); }));
    var every = h('select', { 'aria-label': 'How often' }, [2, 4, 6, 8, 12, 24].map(function (n) { return h('option', { value: String(n), text: 'every ' + n + ' hours', selected: n === 4 }); }));
    var cap = h('input', { type: 'number', min: '1', max: '50', value: '5', 'aria-label': 'Pause while this many pull requests are open', style: 'width:64px' });
    var save = h('button', { type: 'button', text: 'Save' }), runNow = h('button', { type: 'button', class: 'secondary', text: 'Run now' });
    var status = h('div'), msg = h('div');
    function stamp(iso) { return iso ? new Date(iso).toLocaleString() : ''; }
    function load() {
      var s = RP.site();
      RP.api('/api/v1/trends/schedule' + (s ? '?siteUrl=' + encodeURIComponent(s) : '')).then(function (d) {
        var sc = d.schedule, l = d.last;
        if (sc) { on.checked = !!sc.enabled; count.value = String(sc.count); every.value = String(sc.everyHours); cap.value = String(sc.maxOpenPrs); }
        clear(status).appendChild(h('div', null,
          h('p', { class: 'note', text: sc ? (sc.enabled ? 'On: ' : 'Off: ') + sc.repo + ', ' + sc.count + ' keywords every ' + sc.everyHours + ' hours, paused while ' + sc.maxOpenPrs + ' pull requests are open.' : 'Not set up yet. Choose the repository and press Save, then switch it on.' }),
          (d.next && d.next.length) ? h('p', { class: 'note', text: 'Next keywords from your upload: ' + d.next.map(function (k) { return k.keyword + ' (' + RP.num(k.volume) + ')'; }).join(', ') + '.' }) : h('p', { class: 'note', text: 'No unused keyword in your uploaded Keyword Planner export. Upload one under Keywords.' }),
          l ? h('div', null, h('p', { class: 'note', text: 'Last run ' + stamp(l.at) + ' (' + l.status + '): ' + l.note }), (l.result && l.result.items || []).length ? h('ul', { class: 'plain' }, l.result.items.map(function (i) { return h('li', null, h('strong', { text: i.keyword }), h('span', { class: 'muted', text: '  ' + i.mode + ': ' + i.note })); })) : null) : null));
      }).catch(function (e) { clear(status).appendChild(err(e)); });
    }
    function saveIt() {
      var s = RP.site(); if (!s) { clear(msg).appendChild(err(new Error('Choose a website first.'))); return Promise.resolve(); }
      var t = picker.target(); if (!t) { clear(msg).appendChild(err(new Error('Choose a repository (sign in with GitHub under Settings).'))); return Promise.resolve(); }
      var b = { siteUrl: s, installationId: t.installationId, repo: t.repo, count: Number(count.value), everyHours: Number(every.value), maxOpenPrs: Number(cap.value) || 5 };
      return RP.api('/api/v1/trends/schedule', 'PUT', b).then(function () { return RP.api('/api/v1/trends/schedule/enable', 'POST', { enabled: on.checked }); }).then(function () { clear(msg).appendChild(h('p', { class: 'note', role: 'status', text: 'Saved.' })); load(); }).catch(function (e) { clear(msg).appendChild(err(e)); });
    }
    save.addEventListener('click', function () { busy(save, 'Saving…', saveIt()); });
    runNow.addEventListener('click', function () {
      clear(msg).appendChild(h('p', { class: 'muted', role: 'status', text: 'Running one round now. This can take a few minutes…' }));
      busy(runNow, 'Running…', saveIt().then(function () { return RP.api('/api/v1/trends/schedule/run', 'POST', {}); })).then(function (r) { if (r) clear(msg).appendChild(h('p', { class: 'note', role: 'status', text: r.status + ': ' + r.note })); load(); }).catch(function (e) { clear(msg).appendChild(err(e)); });
    });
    RP.onSite(load); load();
    return h('div', { class: 'card' },
      h('h2', { text: 'Automatic schedule' }),
      h('p', { class: 'muted', text: 'Every few hours RankPilot takes the strongest unused keywords from the Keyword Planner export you uploaded (Keywords page), researches them, rewords matching pages or writes a new guide, checks the drafts and opens the pull request. It never merges, never changes prices or RERA, and pauses by itself while too many of its pull requests are still waiting for you.' }),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' }, h('label', null, on, ' Switched on'), count, every, h('label', null, 'pause at ', cap, ' open pull requests'), picker.el, save, runNow),
      msg, status);
  }

  function form() {
    var topic = h('input', { type: 'text', id: 'trend-topic', placeholder: 'For example: Sector 56 Gurgaon', maxlength: '150', 'aria-label': 'Topic', style: 'min-width:260px' });
    var kind = h('select', { id: 'trend-kind', 'aria-label': 'Kind of page' },
      h('option', { value: '', text: 'Work out the kind of page' }), h('option', { value: 'sector', text: 'Sector pages' }), h('option', { value: 'developer', text: 'Developer pages' }), h('option', { value: 'project', text: 'Project pages' }));
    var go = h('button', { type: 'button', text: 'Find what is trending' });
    var out = h('div', { id: 'trend-out' });
    function run() {
      var s = RP.site(); if (!s) { clear(out).appendChild(err(new Error('Choose a website first.'))); return; }
      if (topic.value.trim().length < 3) { clear(out).appendChild(err(new Error('Type a topic, for example "Sector 56 Gurgaon".'))); return; }
      clear(out).appendChild(h('p', { class: 'muted', role: 'status', text: 'Reading Google, Reddit and Quora. This takes up to half a minute…' }));
      var b = { siteUrl: s, topic: topic.value.trim() }; if (kind.value) b.kind = kind.value;
      busy(go, 'Reading…', RP.api('/api/v1/trends', 'POST', b)).then(function (r) { current = r; show(out, r); loadRuns(); }).catch(function (e) { clear(out).appendChild(err(e)); });
    }
    go.addEventListener('click', run);
    topic.addEventListener('keydown', function (e) { if (e.key === 'Enter') run(); });
    return h('div', null,
      scheduleCard(),
      autoCard(),
      h('div', { class: 'card' },
        h('h2', { text: 'Or look at one topic yourself' }),
        h('p', { class: 'muted', text: 'Reads Google\'s top 10, Reddit and Quora, counts what people ask and care about, finds the pages of your site that match, and starts a campaign for them. Nothing goes live until you review the drafts and merge the pull request.' }),
        h('div', { class: 'row', style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' }, topic, kind, go)),
      out, h('div', { id: 'trend-runs' }));
  }

  function sources(r) {
    var chips = h('div', { class: 'chips' });
    SRCS.forEach(function (k) {
      var s = (r.sources || {})[k] || {};
      chips.appendChild(h('span', { class: 'chip', 'aria-pressed': s.ok ? 'true' : 'false', title: s.note || s.via || '', text: SRC[k] + ': ' + (s.ok ? s.count + ' texts' : 'no data') }));
    });
    var notes = (r.notes || []).map(function (n) { return h('p', { class: 'note', text: n }); });
    var via = ['reddit', 'quora'].map(function (k) { var s = (r.sources || {})[k]; return s && s.ok && s.note ? h('p', { class: 'note', text: SRC[k] + ': ' + s.note }) : null; });
    return h('div', null, chips, notes, via);
  }

  function tags(r) {
    var wrap = h('div', { class: 'panel' }, h('h2', { text: 'Trending tags' }));
    var kinds = Object.keys(KIND), any = false;
    kinds.forEach(function (k) {
      var list = (r.tags || []).filter(function (t) { return t.kind === k; }).slice(0, 8);
      if (!list.length) return; any = true;
      wrap.appendChild(h('h3', { text: KIND[k] }));
      var ul = h('ul', { class: 'plain' });
      list.forEach(function (t) {
        var from = SRCS.filter(function (s) { return t.mentions[s] > 0; }).map(function (s) { return SRC[s] + ' ' + t.mentions[s]; }).join(', ');
        var ev = (t.examples || [])[0];
        ul.appendChild(h('li', null, h('strong', { text: t.label }), h('span', { class: 'muted', text: '  ' + from + (t.sources > 1 ? '  (in ' + t.sources + ' of 4)' : '') }), ev ? h('div', { class: 'note', text: '“' + ev.text + '”' }) : null));
      });
      wrap.appendChild(ul);
    });
    if (!any) wrap.appendChild(h('p', { class: 'muted', text: 'No tags came out of the texts that were found.' }));
    if ((r.questions || []).length) {
      wrap.appendChild(h('h3', { text: 'Questions people ask' }));
      wrap.appendChild(h('ul', { class: 'plain' }, r.questions.slice(0, 8).map(function (q) { return h('li', { text: q.text + '  (' + SRC[q.source] + ')' }); })));
    }
    return wrap;
  }

  function targets(r) {
    var wrap = h('div', { class: 'panel' }, h('h2', { text: 'Pages on your site these tags point at' }));
    var boxes = [];
    (r.targets || []).forEach(function (g) {
      if (!g.pages.length && !g.note) return;
      wrap.appendChild(h('h3', { text: g.label + (g.primary ? ' (what you searched for)' : ' (also named by the tags)') }));
      if (g.note) wrap.appendChild(h('p', { class: 'note', text: g.note }));
      g.pages.forEach(function (p) {
        var cb = h('input', { type: 'checkbox', value: p.url }); cb.checked = g.primary && !p.fallback; boxes.push(cb);
        wrap.appendChild(h('label', { style: 'display:block;margin:4px 0' }, cb, ' ', p.url.replace(/^https?:\/\/[^/]+/, ''), h('span', { class: 'muted', text: '  ' + p.why.join('; ') + (p.impressions ? '  · ' + RP.num(p.impressions) + ' views' : '') })));
      });
    });
    if (!boxes.length) { wrap.appendChild(h('p', { class: 'muted', text: 'No page of the site matches yet. Run the URL inventory under Pages in Google, then try again.' })); return wrap; }
    var make = h('button', { type: 'button', text: 'Start a campaign with the ticked pages' }), msg = h('div');
    make.addEventListener('click', function () {
      var urls = boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.value; });
      if (!urls.length) { clear(msg).appendChild(err(new Error('Tick at least one page.'))); return; }
      busy(make, 'Starting…', RP.api('/api/v1/trends/' + r.id + '/campaign', 'POST', { urls: urls })).then(function (c) { RP.go('#campaign/' + c.id + '/3'); }).catch(function (e) { clear(msg).appendChild(err(e)); });
    });
    wrap.appendChild(h('p', { class: 'note', text: 'The drafts reword titles, descriptions, headings and sections from what people ask. Prices, RERA details, distances, returns and dates are left as they are. The pull request is opened for you to review; RankPilot never merges it.' }));
    wrap.appendChild(make); wrap.appendChild(msg);
    return wrap;
  }

  function show(out, r) {
    clear(out);
    out.appendChild(h('div', { class: 'card' }, h('h2', { text: '“' + r.topic + '”' }), h('p', { class: 'muted', text: 'About ' + (r.kind === 'sector' ? 'sector pages' : r.kind === 'developer' ? 'developer pages' : 'project pages') + '. ' + (r.ownRank && r.ownRank.position ? 'Your site is #' + r.ownRank.position + ' on Google for this search.' : 'Your site is not in Google\'s top 10 for this search.') }), sources(r)));
    if ((r.searches || []).length) {
      out.appendChild(h('div', { class: 'panel' }, h('h2', { text: 'Phrases people search' }), h('p', { class: 'muted', text: 'Ranked by how strongly Google\'s search box and related searches show them, and by monthly searches where Keyword Planner (or an upload) has a figure. These words go into the brief for the drafts.' }),
        h('ul', { class: 'plain' }, r.searches.map(function (p) { return h('li', null, h('strong', { text: p.keyword }), h('span', { class: 'muted', text: '  ' + vol(p) + (p.volumeSource ? '  (' + p.volumeSource + ')' : '') })); }))));
    }
    out.appendChild(tags(r));
    out.appendChild(targets(r));
  }

  function loadRuns() {
    var s = RP.site(), box = $('trend-runs'); if (!s || !box) return;
    RP.api('/api/v1/trends?siteUrl=' + encodeURIComponent(s) + '&limit=8').then(function (d) {
      clear(box); if (!(d.runs || []).length) return;
      var ul = h('ul', { class: 'plain' });
      d.runs.forEach(function (x) {
        var a = h('a', { href: '#trends', text: x.topic }); a.addEventListener('click', function (e) { e.preventDefault(); RP.api('/api/v1/trends/' + x.id).then(function (r) { current = r; show($('trend-out'), r); window.scrollTo(0, 0); }).catch(function (er) { clear($('trend-out')).appendChild(err(er)); }); });
        ul.appendChild(h('li', null, a, h('span', { class: 'muted', text: '  ' + RP.when(x.createdAt) + (x.campaignId ? '  · campaign started' : '') })));
      });
      box.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Earlier looks' }), ul));
    }).catch(function () { /* not signed in yet */ });
  }

  RP.onRoute(function (view) {
    if (view !== 'trends') return;
    if (!started) { started = true; clear(body).appendChild(form()); }
    loadRuns();
  });
  RP.onSite(function () { if (started) loadRuns(); });
})();
