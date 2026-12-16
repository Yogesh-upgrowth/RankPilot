/* RankPilot: the page shell. Sections (Home, Campaigns, Approvals, Pages in Google, Research, Settings) switched by the
   address (#home, #campaigns, #campaign/<id>, ...), the website picker, and small helpers the new screens share.
   No dependencies. Everything that comes from the server is inserted with textContent, never as HTML. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else if (k === 'style') el.setAttribute('style', v);
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) (function add(c) {
      if (c == null || c === false) return;
      if (Array.isArray(c)) { c.forEach(add); return; }
      el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    })(arguments[i]);
    return el;
  }
  function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); return el; }
  function api(path, method, body) {
    var hd = { accept: 'application/json' }, k = $('apikey') ? $('apikey').value.trim() : '';
    if (body !== undefined) hd['content-type'] = 'application/json';
    if (k) hd['x-api-key'] = k;
    return fetch(path, { method: method || 'GET', headers: hd, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) { var e = new Error((data && data.error && data.error.message) || ('Request failed (' + res.status + ')')); e.status = res.status; e.code = data && data.error && data.error.code; throw e; }
        return data;
      });
    });
  }
  var nf = new Intl.NumberFormat('en-IN');
  function num(n) { return n == null || isNaN(n) ? '—' : nf.format(Math.round(n)); }
  /** 3,10,000 -> "3.1 L" (lakh), 1,20,00,000 -> "1.2 Cr": how numbers are read in India. */
  function short(n) {
    if (n == null || isNaN(n)) return '—';
    if (n >= 1e7) return (n / 1e7).toFixed(n >= 1e8 ? 0 : 1).replace(/\.0$/, '') + ' Cr';
    if (n >= 1e5) return (n / 1e5).toFixed(n >= 1e6 ? 0 : 1).replace(/\.0$/, '') + ' L';
    return nf.format(Math.round(n));
  }
  function plural(n, w, ws) { return num(n) + ' ' + (n === 1 ? w : (ws || w + 's')); }
  function when(d) { if (!d) return 'never'; var t = new Date(d); return isNaN(t.getTime()) ? String(d) : t.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function day(d) { if (!d) return ''; var t = new Date(d); return isNaN(t.getTime()) ? String(d) : t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  function words(s) { return String(s || '').replace(/_/g, ' '); }

  // ------------------------------------------------------------ website picker
  var site = null, siteWaiters = [];
  function setSite(s, quiet) {
    if (!s || s === site) return;
    site = s;
    try { localStorage.setItem('rp-site', s); } catch (e) { /* private mode */ }
    // keep the older cards on the same property
    ['gsc-site', 'inv-site', 'opp-site'].forEach(function (id) {
      var sel = $(id); if (!sel) return;
      if ([].some.call(sel.options, function (o) { return o.value === s; }) && sel.value !== s) { sel.value = s; sel.dispatchEvent(new Event('change')); }
    });
    if (!quiet) siteWaiters.forEach(function (f) { try { f(s); } catch (e) { /* a screen failed; the others carry on */ } });
  }
  function onSite(f) { siteWaiters.push(f); if (site) f(site); }
  function loadSites() {
    var saved = null; try { saved = localStorage.getItem('rp-site'); } catch (e) { /* private mode */ }
    return api('/api/v1/gsc/properties').then(function (d) {
      var sites = (d.sites || []).map(function (s) { return s.siteUrl; });
      if (!sites.length) throw new Error('no properties');
      var sel = $('site-pick'); clear(sel);
      sites.forEach(function (s) { sel.appendChild(h('option', { value: s, text: s.replace(/^sc-domain:/, '') })); });
      sel.hidden = false;
      var pick = saved && sites.indexOf(saved) >= 0 ? saved : (sites.filter(function (s) { return /homzrealtor/.test(s); })[0] || sites[0]);
      sel.value = pick;
      sel.addEventListener('change', function () { setSite(sel.value); });
      setSite(pick);
    }).catch(function () {
      // Search Console not connected: the property can still be typed (campaigns and the inventory need one)
      var inp = $('site-input'); inp.hidden = false; inp.value = saved || '';
      inp.addEventListener('change', function () { if (inp.value.trim()) setSite(inp.value.trim()); });
      if (saved) setSite(saved);
      else siteWaiters.forEach(function (f) { try { f(null); } catch (e) { /* ignore */ } });
    });
  }

  // ------------------------------------------------------------ sections
  var VIEWS = ['home', 'campaigns', 'trends', 'approvals', 'pages', 'research', 'settings'];
  var routeWaiters = [], lastRoute = null;
  function route() {
    var raw = (location.hash || '#home').slice(1), parts = raw.split('/');
    var view = parts[0] === 'campaign' ? 'campaigns' : parts[0];
    if (VIEWS.indexOf(view) < 0) view = 'home';
    document.querySelectorAll('.view').forEach(function (v) { v.hidden = v.getAttribute('data-view') !== view; });
    document.querySelectorAll('.mainnav a').forEach(function (a) { if (a.getAttribute('data-view') === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    lastRoute = [view, parts];
    routeWaiters.forEach(function (f) { try { f(view, parts); } catch (e) { /* ignore */ } });
  }
  // a screen whose script loads after the first route still learns which section is open
  function onRoute(f) { routeWaiters.push(f); if (lastRoute) { try { f(lastRoute[0], lastRoute[1]); } catch (e) { /* ignore */ } } }
  function go(hash) { if (location.hash === hash) route(); else location.hash = hash; window.scrollTo(0, 0); }
  window.addEventListener('hashchange', function () { route(); window.scrollTo(0, 0); });

  // Approvals waiting: a badge on the menu
  function approvalsBadge() {
    api('/api/v1/approvals?status=pending&limit=1').then(function (d) {
      var n = d.pending != null ? d.pending : (d.approvals || []).length, b = $('nav-approvals');
      b.textContent = n; b.hidden = !n;
    }).catch(function () { /* signed out or not set up */ });
  }

  window.RP = { h: h, clear: clear, api: api, num: num, short: short, plural: plural, when: when, day: day, words: words, onSite: onSite, site: function () { return site; }, setSite: setSite, onRoute: onRoute, go: go, approvalsBadge: approvalsBadge };

  // wait for the sign-in check the other scripts do, then fill the screens
  function start() {
    api('/api/v1/auth/me').then(function (me) {
      if (!me.authenticated && !($('apikey') && $('apikey').value)) return;
      loadSites(); approvalsBadge();
    }).catch(function () { /* the sign-in card says what is wrong */ });
  }
  $('signin-key-go').addEventListener('click', function () { setTimeout(start, 300); });
  // links in the older cards that jumped to a card on the long page now open its section
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a) return;
    var id = a.getAttribute('href').slice(1), el = id && document.getElementById(id);
    var v = el && el.closest && el.closest('.view');
    if (v && VIEWS.indexOf(id) < 0) { e.preventDefault(); go('#' + v.getAttribute('data-view')); setTimeout(function () { el.scrollIntoView({ block: 'start' }); }, 50); }
  });
  route();
  start();
})();
