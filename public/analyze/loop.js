/* RankPilot: sign-in gate, system status and the closed loop.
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
  function headers(json) {
    var hd = { accept: 'application/json' }, k = $('apikey') ? $('apikey').value.trim() : '';
    if (json) hd['content-type'] = 'application/json';
    if (k) hd['x-api-key'] = k;
    return hd;
  }
  function api(path, method, body) {
    return fetch(path, { method: method || 'GET', headers: headers(!!body), body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var e = new Error((data && data.error && data.error.message) || ('Request failed (' + res.status + ')'));
          e.status = res.status; throw e;
        }
        return data;
      });
    });
  }
  function when(d) { if (!d) return 'not set'; var t = new Date(d); return isNaN(t.getTime()) ? String(d) : t.toLocaleString(); }
  function path(u) { return String(u || '').replace(/^https?:\/\/[^/]+/, '') || '/'; }
  function unique(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function showError(e) { $('loop-error').textContent = e.message; }

  // ------------------------------------------------------------ sign-in gate: nothing private is shown before it
  function gate() {
    return api('/api/v1/auth/me').then(function (me) {
      if (me.authenticated) { document.body.classList.remove('signed-out'); $('signin').hidden = true; return me; }
      document.body.classList.add('signed-out'); $('signin').hidden = false;
      if (me.signInUrl) $('signin-btn').href = me.signInUrl; else $('signin-btn').hidden = true;
      var denied = new URLSearchParams(location.search).get('github') === 'denied' || me.reason === 'not_allowed';
      $('signin-text').textContent = denied ? 'This GitHub account is not allowed to use this RankPilot. Sign in with an allowed account.'
        : me.reason === 'not_configured' ? 'This server has no access control configured yet, so it refuses every request. Its operator must set ADMIN_GITHUB_LOGINS or API_KEYS.'
        : 'RankPilot is private. Sign in with an allowed GitHub account to use it.';
      return null;
    });
  }
  $('signin-key-go').addEventListener('click', function () {
    var k = $('signin-key').value.trim(); if (!k) return;
    $('apikey').value = k; // the rest of the page sends it as x-api-key
    boot();
  });

  // ------------------------------------------------------------ system status
  function check(state, title, detail) {
    return h('div', { class: 'check ' + state }, h('span', { class: 'ico', text: state === 'ok' ? '✓' : state === 'warn' ? '!' : '✗' }), h('div', null, h('strong', { text: title }), detail ? h('span', { class: 'det', text: detail }) : null));
  }
  function loadStatus() {
    $('system').hidden = false; $('system-error').textContent = '';
    return api('/api/v1/system/status').then(function (s) {
      var su = $('system-setup'); clear(su);
      var items = s.setup || [];
      var done = items.filter(function (i) { return i.done; }).length;
      $('system-setup-title').textContent = 'Setup: ' + done + ' of ' + items.length + ' done' + (items.length && done === items.length ? '. Everything runs by itself now.' : '');
      items.forEach(function (i) { su.appendChild(check(i.done ? 'ok' : 'warn', i.id + '. ' + i.title, i.detail)); });
      var box = $('system-checks'); clear(box);
      var acc = s.access;
      box.appendChild(check(acc.mode === 'locked' ? 'ok' : acc.mode === 'open' ? 'warn' : 'bad', 'Access',
        acc.mode === 'locked' ? 'Private. ' + (acc.adminLogins.length ? 'GitHub sign-in allowed for ' + acc.adminLogins.join(', ') + '. ' : '') + (acc.apiKeys ? plural(acc.apiKeys, 'API key') + ' for scripts. ' : '') + 'You: ' + (acc.you.login || acc.you.via) + '.'
          : acc.mode === 'open' ? 'Open: developer mode, anyone who can reach the server can use it.' : 'Not configured: every request is refused.'));
      box.appendChild(check(s.database.ok ? 'ok' : 'bad', 'Database', s.database.ok ? 'Connected (' + s.database.latencyMs + ' ms).' : 'Not reachable.'));
      var g = s.searchConsole || {};
      box.appendChild(check(g.configured && g.connected ? 'ok' : g.configured ? 'warn' : 'bad', 'Search Console',
        !g.configured ? (g.note || 'Not configured.') : g.needsReconnect ? 'The sign-in expired: reconnect it below.' : g.connected ? 'Connected, read-only.' : 'Configured but not connected. Google must list this redirect URI: ' + g.redirectUri));
      var gh = s.github || {};
      var ghOk = gh.configured && !gh.error && (gh.installations || []).length;
      box.appendChild(check(ghOk ? 'ok' : gh.configured ? 'warn' : 'bad', 'GitHub App',
        !gh.configured ? (gh.note || 'Not configured.') : gh.error ? gh.error : (gh.installations || []).length
          ? 'Installed for ' + gh.installations.map(function (i) { return i.account; }).join(', ') + '. Build checks readable (needed for auto-merge): ' + (gh.permissions && gh.permissions.statuses && gh.permissions.checks ? 'yes' : 'no') + '.'
          : 'Not installed on any repository yet.'));
      var ai = s.ai || {};
      var aiOk = ai.provider === 'mock' || (ai.configured && ai.keyAccepted !== false && ai.modelAvailable !== false);
      box.appendChild(check(aiOk ? 'ok' : 'warn', 'AI writing (' + ai.provider + (ai.model ? ', ' + ai.model : '') + ')',
        (ai.note || (ai.keyAccepted ? 'Key accepted and model available.' : 'Configured.')) + (ai.suggestions && ai.suggestions.length ? ' Models this key can use: ' + ai.suggestions.join(', ') + '.' : '')));
      var sc = s.schedule || {};
      box.appendChild(check(sc.cronSecretConfigured ? 'ok' : 'bad', 'Schedule',
        (sc.cronSecretConfigured ? 'Daily check configured.' : 'CRON_SECRET is missing.') + (sc.heartbeat ? ' 15-minute heartbeat accepted from ' + (sc.heartbeat.repository || 'this repository') + ' (' + sc.heartbeat.branch + ').' : ' Heartbeat: this server does not know its repository.') + ' Long runs continue in fresh invocations: ' + (sc.continuations === 'available' ? 'yes' : 'no') + '.' + (sc.lastTick ? ' Last check: ' + when(sc.lastTick.at) + ' (' + sc.lastTick.source + ').' : ' No check has run yet.')));
      var jb = s.jobs;
      if (jb) box.appendChild(check(jb.dead ? 'warn' : 'ok', 'Job queue', jb.queued + ' queued (' + jb.due + ' due), ' + jb.running + ' running' + (jb.dead ? ', ' + jb.dead + ' gave up (see the server logs)' : '') + '.'));
      var dv = s.discovery || {};
      box.appendChild(check((s.approvals || {}).pending ? 'warn' : 'ok', 'Approvals', (s.approvals || {}).pending ? plural(s.approvals.pending, 'change') + ' with a price, RERA number or distance wait for you.' : 'Nothing waits for your approval.'));
      if ((dv.inventories || []).length) box.appendChild(check('ok', 'URL inventory', dv.inventories.map(function (i) { return i.siteUrl + ': ' + i.inspected + ' of ' + i.total + ' URLs inspected, ' + i.quotaToday + ' inspections today'; }).join('; ') + '.'));
      var dp = s.dataPolicy || {};
      box.appendChild(check('ok', 'Data policy',
        (dp.aiEgress ? 'AI is used only when a run asks for it.' : 'AI is off: nothing is sent to an AI provider.') + ' Source code sent to AI: ' + (dp.aiCodeEdits ? 'allowed' : 'never') + '. Removed from every AI prompt: ' + (dp.removedFromPrompts || []).join(', ') + '.' + (dp.ledger ? ' AI calls in the last 7 days: ' + dp.ledger.calls + '.' : '')));
      var ul = $('system-actions'); clear(ul);
      (s.actions || []).forEach(function (a) { ul.appendChild(h('li', { class: a.severity, text: (a.severity === 'required' ? 'Required: ' : 'Recommended: ') + a.text })); });
      if (!(s.actions || []).length) ul.appendChild(h('li', { text: 'Nothing: everything is set up.' }));
      var eg = $('system-egress'); clear(eg);
      (dp.outbound || []).forEach(function (o) { eg.appendChild(h('p', { class: 'muted' }, h('strong', { text: o.name + (o.enabled ? '' : ' (off)') + ': ' }), document.createTextNode(o.when))); });
    }).catch(function (e) { $('system-error').textContent = e.message; });
  }

  // ------------------------------------------------------------ the closed loop
  var gscSites = [], ghRepos = [], loops = [], editing = null;
  function loadOptions() {
    return Promise.all([
      api('/api/v1/gsc/properties').then(function (d) { gscSites = d.sites || []; }).catch(function () { gscSites = []; }),
      api('/api/v1/github/repos').then(function (d) { ghRepos = d.repos || []; }).catch(function () { ghRepos = []; }),
    ]);
  }
  function loadLoops() {
    $('loop').hidden = false;
    return api('/api/v1/loops').then(function (d) { loops = d.loops || []; render(); window.dispatchEvent(new CustomEvent('rp:loops', { detail: loops.map(function (l) { return l.siteUrl; }) })); }).catch(showError);
  }
  function render() {
    var box = $('loop-body'); clear(box);
    if (!loops.length) { box.appendChild(form(null)); return; }
    loops.forEach(function (l) { box.appendChild(editing === l.id ? form(l) : loopView(l)); });
  }
  function option(value, text, selected) { var o = h('option', { value: value, text: text }); if (selected) o.selected = true; return o; }
  function toBody(l) { return { siteUrl: l.siteUrl, enabled: l.enabled, cadenceDays: l.cadenceDays, autopilot: l.autopilot, github: l.github, autoMerge: l.autoMerge, autoRevert: l.autoRevert, impactWindowDays: l.impactWindowDays, requiredCheck: l.requiredCheck, previewCheck: l.previewCheck !== false, discovery: l.discovery !== false }; }

  function form(l) {
    var f = h('form', { class: 'draftbox' });
    var sites = gscSites.map(function (s) { return s.siteUrl; });
    if (l && sites.indexOf(l.siteUrl) < 0) sites.unshift(l.siteUrl);
    var site = h('select', { 'aria-label': 'Search Console property' });
    if (!sites.length) site.appendChild(option('', 'Connect Search Console first', true));
    sites.forEach(function (s) { site.appendChild(option(s, s, l ? l.siteUrl === s : /homz/i.test(s))); });
    if (l) site.disabled = true;
    var repo = h('select', { 'aria-label': 'Website repository' });
    repo.appendChild(option('', 'No repository: stop at the change pack', !l || !l.github));
    ghRepos.forEach(function (r, i) { repo.appendChild(option(String(i), r.fullName + (r.private ? ' (private)' : ''), l && l.github ? l.github.repo.toLowerCase() === r.fullName.toLowerCase() : /homz/i.test(r.fullName) && !/scrape|backend/i.test(r.fullName))); });
    if (l && l.github && !ghRepos.some(function (r) { return r.fullName.toLowerCase() === l.github.repo.toLowerCase(); })) repo.appendChild(option('keep', l.github.repo + ' (current)', true));
    var cadence = h('select', { 'aria-label': 'How often' });
    [7, 14, 30].forEach(function (n) { cadence.appendChild(option(String(n), 'Every ' + n + ' days', (l ? l.cadenceDays : 7) === n)); });
    var top = h('select', { 'aria-label': 'Pages per cycle' });
    [3, 5, 10].forEach(function (n) { top.appendChild(option(String(n), n + ' pages per cycle', ((l && l.autopilot && l.autopilot.top) || 5) === n)); });
    var ai = h('input', { type: 'checkbox' }); ai.checked = l ? !!(l.autopilot && l.autopilot.useAi) : false;
    var merge = h('input', { type: 'checkbox' }); merge.checked = l ? !!l.autoMerge : true;
    var revert = h('input', { type: 'checkbox' }); revert.checked = l ? !!l.autoRevert : true;
    var preview = h('input', { type: 'checkbox' }); preview.checked = l ? l.previewCheck !== false : true;
    var discovery = h('input', { type: 'checkbox' }); discovery.checked = l ? l.discovery !== false : true;
    f.appendChild(h('div', { class: 'grid2' }, h('label', null, 'Search Console property', site), h('label', null, 'Website repository on GitHub', repo), h('label', null, 'How often', cadence), h('label', null, 'Pages', top)));
    f.appendChild(h('p', null, h('label', { class: 'radio' }, ai, ' Use AI to write the titles and descriptions (page text only, never your code)')));
    f.appendChild(h('p', null, h('label', { class: 'radio' }, merge, ' Merge title and description pull requests by themselves once the Vercel preview build passes')));
    f.appendChild(h('p', null, h('label', { class: 'radio' }, preview, ' Before merging, open the preview of the pull request and check every changed page shows the new title and description')));
    f.appendChild(h('p', null, h('label', { class: 'radio' }, revert, ' Revert a page automatically if Search Console shows it got worse 4 weeks later')));
    f.appendChild(h('p', null, h('label', { class: 'radio' }, discovery, ' Keep the URL inventory, the opportunity backlog (including new pages) and page quality scores up to date')));
    f.appendChild(h('p', { class: 'muted', text: 'Text with a price, a RERA number or status, a distance, a return or a possession date is never merged by itself: it waits for your approval in the Approvals card, and is then published in its own pull request.' }));
    if (!ghRepos.length) f.appendChild(h('p', { class: 'muted', text: 'To let the loop open pull requests, sign in with GitHub in "Your website\'s code on GitHub" below and install the RankPilot app on your website repository, then reload this page.' }));
    var save = h('button', { type: 'submit', text: l ? 'Save settings' : 'Start the loop' });
    var cancel = null;
    if (l) { cancel = h('button', { type: 'button', text: 'Cancel' }); cancel.addEventListener('click', function () { editing = null; render(); }); }
    f.appendChild(h('div', { class: 'row' }, save, cancel));
    if (!l) f.appendChild(h('p', { class: 'muted', text: 'Starting the loop runs its first cycle right away.' }));
    f.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var siteUrl = l ? l.siteUrl : site.value;
      if (!siteUrl) { $('loop-error').textContent = 'Choose a Search Console property first.'; return; }
      var gh = null;
      if (repo.value === 'keep') gh = l.github;
      else if (repo.value !== '') { var r = ghRepos[Number(repo.value)]; gh = { installationId: r.installationId, repo: r.fullName }; }
      var body = { siteUrl: siteUrl, enabled: l ? l.enabled : true, cadenceDays: Number(cadence.value), autopilot: { days: 28, top: Number(top.value), minImpressions: (l && l.autopilot && l.autopilot.minImpressions) || 15, useAi: ai.checked }, github: gh, autoMerge: merge.checked, autoRevert: revert.checked, impactWindowDays: 28, previewCheck: preview.checked, discovery: discovery.checked };
      save.disabled = true; $('loop-error').textContent = '';
      api('/api/v1/loops', 'PUT', body).then(function () { editing = null; return loadLoops(); }).catch(showError).then(function () { save.disabled = false; });
    });
    return f;
  }

  function loopView(l) {
    var box = h('div');
    box.appendChild(h('p', null, h('span', { class: 'pill ' + (l.enabled ? 'ok' : ''), text: l.enabled ? 'On' : 'Paused' }), h('strong', { text: l.siteUrl }),
      document.createTextNode(' · every ' + l.cadenceDays + ' days · ' + (l.github ? 'pull requests to ' + l.github.repo : 'no repository') + ' · auto-merge ' + (l.autoMerge ? 'on' + (l.previewCheck !== false ? ' (after the preview check)' : '') : 'off') + ' · auto-revert ' + (l.autoRevert ? 'on' : 'off') + ' · discovery ' + (l.discovery !== false ? 'on' : 'off'))));
    box.appendChild(h('p', { class: 'muted', text: (l.enabled ? 'Next cycle: ' + when(l.nextRunAt) + '.' : 'Paused: no new cycle starts.') + (l.note ? ' ' + l.note : '') }));
    var run = h('button', { type: 'button', text: 'Run a cycle now' }), pause = h('button', { type: 'button', text: l.enabled ? 'Pause' : 'Resume' }), edit = h('button', { type: 'button', text: 'Settings' });
    run.addEventListener('click', function () { run.disabled = true; $('loop-error').textContent = ''; api('/api/v1/loops/' + l.id + '/run', 'POST', {}).then(loadLoops).catch(showError).then(function () { run.disabled = false; }); });
    pause.addEventListener('click', function () { var b = toBody(l); b.enabled = !l.enabled; api('/api/v1/loops', 'PUT', b).then(loadLoops).catch(showError); });
    edit.addEventListener('click', function () { editing = l.id; render(); });
    box.appendChild(h('div', { class: 'row' }, run, pause, edit));
    box.appendChild(h('h3', { text: 'Cycles' }));
    if (!(l.cycles || []).length) box.appendChild(h('p', { class: 'muted', text: 'No cycle yet.' }));
    (l.cycles || []).forEach(function (c) { box.appendChild(cycleView(c)); });
    return box;
  }

  var STATUS = { active: ['run', 'In progress'], completed: ['ok', 'Finished'], failed: ['bad', 'Stopped'], cancelled: ['', 'Cancelled'] };
  function cycleView(c) {
    var st = STATUS[c.status] || ['', c.status];
    var el = h('div', { class: 'cycle' });
    el.appendChild(h('h4', null, h('span', { class: 'pill ' + st[0], text: st[1] }), c.kind === 'approved' ? h('span', { class: 'pill ok', text: 'Approved changes' }) : null, document.createTextNode('Started ' + when(c.createdAt) + (c.status === 'active' ? ' · now: ' + c.stageLabel + (c.working ? ' (working)' : c.nextCheckAt ? ' · next check ' + when(c.nextCheckAt) : '') : ''))));
    var bar = h('div', { class: 'stagebar' });
    (c.stages || []).forEach(function (s) { bar.appendChild(h('span', { class: s.state, text: s.label })); });
    el.appendChild(bar);
    if (c.outcome) el.appendChild(h('p', { text: c.outcome }));
    if (c.pullRequest) el.appendChild(h('p', null, document.createTextNode('Pull request '), h('a', { href: c.pullRequest.url, target: '_blank', rel: 'noopener', text: '#' + c.pullRequest.number }), document.createTextNode(c.pullRequest.mergedAt ? ' merged ' + when(c.pullRequest.mergedAt) + '.' : ' is open.')));
    if ((c.applied || []).length) el.appendChild(h('p', { class: 'muted', text: plural(c.applied.length, 'change') + ' on ' + unique(c.applied.map(function (a) { return path(a.pageUrl); })).join(', ') }));
    if ((c.held || []).length) el.appendChild(h('p', { class: 'muted', text: plural(c.held.length, 'change') + ' with a price, RERA number or distance wait' + (c.held.length === 1 ? 's' : '') + ' for approval (Approvals card).' }));
    if (c.preview) el.appendChild(h('p', { class: c.preview.status === 'passed' ? 'muted' : 'error', text: 'Preview check (' + c.preview.status + '): ' + c.preview.note }));
    if (c.measureAfter && !(c.verdicts || []).length) el.appendChild(h('p', { class: 'muted', text: 'Search Console numbers are compared on ' + c.measureAfter + '.' }));
    (c.verdicts || []).forEach(function (v) { el.appendChild(h('p', { class: 'muted', text: path(v.pageUrl) + ': ' + v.verdict + (v.explanation ? ' (' + v.explanation + ')' : '') })); });
    if (c.revert && c.revert.pullRequest) el.appendChild(h('p', null, document.createTextNode('Revert pull request '), h('a', { href: c.revert.pullRequest.url, target: '_blank', rel: 'noopener', text: '#' + c.revert.pullRequest.number })));
    if (c.error && c.status === 'active') el.appendChild(h('p', { class: 'error', text: 'Last problem (it will be retried): ' + c.error.message }));
    var d = h('details', null, h('summary', { text: 'Activity' })), ul = h('ul', { class: 'log' });
    (c.log || []).forEach(function (x) { ul.appendChild(h('li', null, h('time', { text: when(x.at) }), x.text)); });
    d.appendChild(ul); el.appendChild(d);
    if (c.status === 'active') {
      var look = h('button', { type: 'button', text: 'Check now' }), stop = h('button', { type: 'button', text: 'Stop this cycle' });
      look.addEventListener('click', function () { look.disabled = true; api('/api/v1/loops/cycles/' + c.id + '/advance', 'POST', {}).then(loadLoops).catch(showError).then(function () { look.disabled = false; }); });
      stop.addEventListener('click', function () { if (!window.confirm('Stop following this cycle? Anything already on GitHub stays as it is.')) return; api('/api/v1/loops/cycles/' + c.id + '/cancel', 'POST', {}).then(loadLoops).catch(showError); });
      el.appendChild(h('div', { class: 'row' }, look, stop));
    }
    return el;
  }

  // ------------------------------------------------------------ start
  var started = false;
  function boot() {
    gate().then(function (me) {
      if (!me || started) return;
      started = true;
      window.dispatchEvent(new Event('rp:signed-in'));
      loadStatus();
      loadOptions().then(loadLoops);
      setInterval(function () { if (!document.hidden) loadLoops(); }, 60000);
    }).catch(function (e) { document.body.classList.add('signed-out'); $('signin').hidden = false; $('signin-text').textContent = 'RankPilot could not be reached (' + e.message + ').'; });
  }
  boot();
})();
