/* Palisades Rebuild Tracker — page logic. Needs assets/core.js first. */
(function () {
  'use strict';
  var C = window.PPCore;
  var API = 'https://data.lacity.org/resource/pi9x-tg5x.json';
  var CACHE_KEY = 'pp-live-v2';
  var SEEN_KEY = 'pp-seen-v1';
  var WATCH_KEY = 'pp-watch-v1';
  var CHECK_MINUTES = 5;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var LEAFLET = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/';
  var LEAFLET_JS_SRI = 'sha512-puJW3E/qXDqYp9IfhAI54BJEaWIfloJ7JWs7OeD5i6ruC9JZL1gERT1wjtwXFlh7CjE7ZJ+/vcRZRkIYIb6p4g==';
  var LEAFLET_CSS_SRI = 'sha512-h9FcoyWjHcOcmEVkxOfTLnmZFWIH0iZhZT1H2TbOq55xssQGEJHEaIm+PgoUaZbRvQTNTluNOEfb1ZRy6D3BOw==';

  function $(s, el) { return (el || document).querySelector(s); }
  function $$(s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function fmt(n) { return n === null || n === undefined || isNaN(n) ? '—' : Number(n).toLocaleString('en-US'); }
  function money(n) { return n === null || n === undefined || isNaN(n) ? '' : '$' + Number(n).toLocaleString('en-US'); }
  function fdate(iso) {
    if (!iso) return '';
    var p = iso.split('-');
    return p[2] ? MONTHS[+p[1] - 1] + ' ' + (+p[2]) + ', ' + p[0] : MONTHS[+p[1] - 1] + ' ' + p[0];
  }
  function fday(iso) { var p = iso.split('-'); return MONTHS[+p[1] - 1] + ' ' + (+p[2]); }
  function fmonth(ym) { return MONTHS[+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4); }
  function fmonthShort(ym) { return MONTHS[+ym.slice(5, 7) - 1] + " '" + ym.slice(2, 4); }
  function safeUrl(u) { return /^https?:\/\//.test(u || '') ? u : null; }
  function plural(n, one, many) { return fmt(n) + ' ' + (n === 1 ? one : many); }
  function store(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* full or blocked */ } }
  function load(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } }
  function ago(ms) {
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    return h < 24 ? h + (h === 1 ? ' hour ago' : ' hours ago') : Math.round(h / 24) + ' days ago';
  }

  /* ---------- state ---------- */
  var state = {
    ctx: null, data: null, homes: [], aduOnly: 0, s: null,
    checkedAt: 0, checking: false, problem: false,
    seen: load(SEEN_KEY),            // { at, map } — what this browser has already been shown
    diff: { added: [], moved: [] }, fresh: {},
    watch: {},
    limit: 50, open: null,
    feedDays: 30, feedKind: '', feedLimit: 12,
    f: { q: '', stage: '', since: '', sort: '', watch: false, fresh: false, adu: false, hill: false },
    allStreets: false
  };
  (load(WATCH_KEY) || []).forEach(function (k) { state.watch[k] = true; });

  /* ---------- data loading ---------- */
  function sodaUrl(params) {
    return API + '?' + Object.keys(params).map(function (k) {
      return encodeURIComponent(k).replace('%24', '$') + '=' + encodeURIComponent(params[k]);
    }).join('&');
  }
  function fetchOk(u, ms) {
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var t = ctl ? setTimeout(function () { ctl.abort(); }, ms || 15000) : null;
    return fetch(u, ctl ? { signal: ctl.signal } : {}).then(function (r) {
      if (t) clearTimeout(t);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    }, function (e) { if (t) clearTimeout(t); throw e; });
  }
  function getJSON(u, ms) { return fetchOk(u, ms).then(function (r) { return r.json(); }); }
  var WHERE = { zip_code: C.ZIP, $q: 'WILDFIRE' };
  var HOMES = { permit_type: 'Bldg-New', use_code: '1' };

  /* One small row that changes whenever the city adds or updates a rebuild permit. */
  function loadSignature() {
    var u = sodaUrl(Object.assign({
      $select: 'count(*) as n,max(issue_date) as i,max(status_date) as s,max(cofo_date) as c,max(refresh_time) as r'
    }, HOMES, WHERE));
    return getJSON(u, 12000).then(function (rows) {
      var r = rows && rows[0];
      if (!r || !r.n) throw new Error('No signature');
      return { key: [r.n, r.i, r.s, r.c, r.r].join('|'), refreshed: String(r.r || '').slice(0, 10) };
    });
  }
  function loadLive() {
    var recUrl = sodaUrl(Object.assign({ $select: C.SELECT, $limit: '50000' }, HOMES, WHERE));
    var typeUrl = sodaUrl(Object.assign({ $select: 'permit_type,count(*) as n', $group: 'permit_type' }, WHERE));
    var totUrl = sodaUrl(Object.assign({ $select: 'count(*) as n,count(distinct primary_address) as a' }, WHERE));
    return Promise.all([getJSON(recUrl, 25000), getJSON(typeUrl), getJSON(totUrl)]).then(function (res) {
      var recs = res[0];
      if (!Array.isArray(recs) || recs.length < 1000) throw new Error('Unexpectedly short answer');
      return {
        mode: 'live',
        at: new Date().toISOString(),
        records: recs.map(C.fromSoda),
        types: res[1].map(function (t) { return { label: C.TYPE_LABELS[t.permit_type] || t.permit_type, n: +t.n }; }).sort(function (a, b) { return b.n - a.n; }),
        totals: { permits: +res[2][0].n, addresses: +res[2][0].a }
      };
    });
  }
  function readCache() {
    var c = load(CACHE_KEY);
    return c && c.at && c.records && c.records.length > 1000 ? c : null;
  }
  /* The saved copy ships gzipped; some hosts decompress it on the way, so check the bytes. */
  function loadSnapshot() {
    return fetchOk('data/snapshot.json.gz', 20000).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
      var b = new Uint8Array(buf);
      if (b[0] === 0x1f && b[1] === 0x8b) {
        if (typeof DecompressionStream === 'undefined') throw new Error('Browser cannot unzip the saved copy');
        return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
      }
      return new TextDecoder().decode(b);
    }).then(function (text) {
      var s = JSON.parse(text);
      return { mode: 'saved', at: s.pulled, records: s.records.map(C.fromSnapshot), types: s.types, totals: s.totals };
    });
  }

  /* Ask the city whether anything changed; pull the full list only when it has. */
  function check(force) {
    if (state.checking) return;
    state.checking = true;
    renderStatus();
    var had = state.data;
    loadSignature().then(function (sig) {
      if (!force && had && had.mode === 'live' && had.sig === sig.key) {
        had.refreshed = sig.refreshed;
        return null;
      }
      return loadLive().then(function (d) { d.sig = sig.key; d.refreshed = sig.refreshed; return d; });
    }).then(function (d) {
      state.problem = false;
      state.checkedAt = Date.now();
      if (!d) { had.checked = state.checkedAt; store(CACHE_KEY, had); return; }
      d.checked = state.checkedAt;
      var before = had && had.mode === 'live' ? C.seenMap(state.homes) : null;
      store(CACHE_KEY, d);
      apply(d);
      if (before) announce(C.changes(before, state.homes), force);
    }).catch(function () {
      state.problem = true;
      if (state.data) return;
      return loadSnapshot().then(apply).catch(fail);
    }).then(function () {
      state.checking = false;
      renderStatus();
      if (force && state.problem) toast('The city’s server didn’t answer. Showing the records already loaded.');
    });
  }
  function announce(ch, asked) {
    var fin = ch.moved.filter(function (m) { return m.home.stage === 'Finished'; }).length;
    var parts = [];
    if (ch.added.length) parts.push(plural(ch.added.length, 'new permit', 'new permits'));
    if (fin) parts.push(plural(fin, 'home finished', 'homes finished'));
    if (ch.moved.length - fin) parts.push(plural(ch.moved.length - fin, 'stage change', 'stage changes'));
    if (parts.length) toast('Updated just now: ' + parts.join(', ') + '.');
    else if (asked) toast('Checked just now. No changes since the city last updated its records' + (state.data.refreshed ? ' on ' + fdate(state.data.refreshed) : '') + '.');
  }
  var toastTimer = null;
  function toast(text) {
    var t = $('#toast');
    if (!t) return;
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 6000);
  }

  /* ---------- small renderers ---------- */
  function setAll(key, text) { $$('[data-k="' + key + '"]').forEach(function (n) { n.textContent = text; }); }

  function renderStatus() {
    var box = $('#status'), btn = $('#refresh');
    if (btn) { btn.disabled = state.checking; btn.textContent = state.checking ? 'Checking…' : 'Refresh now'; }
    if (!box || !state.data) return;
    var d = state.data;
    box.classList.remove('is-loading');
    box.classList.toggle('is-saved', d.mode !== 'live' || state.problem);
    var text;
    if (d.mode !== 'live') {
      text = 'Saved copy from ' + fdate(d.at) + ' (the city’s server didn’t answer) · retrying every ' + CHECK_MINUTES + ' minutes';
    } else if (state.problem) {
      text = 'Showing records loaded ' + ago(Date.parse(d.at)) + ' · the city’s server didn’t answer the last check';
    } else {
      text = 'Live from City of LA permit records · checked ' + ago(state.checkedAt || d.checked || Date.parse(d.at));
      if (d.refreshed) text += ' · city last updated ' + fdate(d.refreshed);
    }
    if (box.textContent !== text) box.textContent = text;
  }

  function renderProgress(s, destroyed) {
    var bar = $('#pbar');
    if (!bar || !destroyed) return;
    var underway = s.homes - s.finished;
    var pct = function (n) { return Math.min(100, (100 * n) / destroyed) + '%'; };
    $('.seg.fin', bar).style.width = pct(s.finished);
    $('.seg.perm', bar).style.width = pct(underway);
    setAll('underway', fmt(underway));
    setAll('nopermit', 'about ' + fmt(Math.max(0, Math.round((destroyed - s.homes) / 10) * 10)));
    bar.setAttribute('aria-label', fmt(s.finished) + ' finished and ' + fmt(underway) + ' more permitted, out of about ' + fmt(destroyed) + ' destroyed homes.');
  }

  /* ---------- charts ---------- */
  function niceMax(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(v)));
    var m = [1, 2, 2.5, 5, 10].find(function (k) { return k * p >= v; });
    return m * p;
  }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function sv(tag, attrs, text) {
    var n = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function chart(box, rows, opts) {
    box.replaceChildren();
    if (!rows.length) return;
    var W = Math.max(260, box.clientWidth), H = 210;
    var m = { t: 20, r: opts.type === 'line' ? 30 : 10, b: 26, l: 34 };
    var iw = W - m.l - m.r, ih = H - m.t - m.b;
    var max = niceMax(Math.max.apply(null, rows.map(function (r) { return r.v; })));
    var y = function (v) { return m.t + ih - (v / max) * ih; };
    var svg = sv('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': opts.label });
    for (var g = 0; g <= 4; g++) {
      var gv = (max / 4) * g;
      svg.appendChild(sv('line', { x1: m.l, x2: W - m.r, y1: y(gv), y2: y(gv), class: 'grid' }));
      svg.appendChild(sv('text', { x: m.l - 6, y: y(gv) + 4, 'text-anchor': 'end', class: 'tick' }, fmt(Math.round(gv))));
    }
    var n = rows.length, step = W < 420 ? 6 : W < 680 ? 4 : 2;
    var band = iw / n;
    var cx = function (i) { return m.l + band * i + band / 2; };
    rows.forEach(function (r, i) {
      if ((n - 1 - i) % step === 0) svg.appendChild(sv('text', { x: cx(i), y: H - 8, 'text-anchor': 'middle', class: 'tick' }, fmonthShort(r.m)));
    });
    var tip = el('div', 'tip');
    var show = function (i) {
      var r = rows[i];
      tip.textContent = fmonth(r.m) + ': ' + fmt(r.v) + ' ' + opts.unit;
      tip.style.left = Math.min(Math.max(cx(i) - 70, 0), W - 150) + 'px';
      tip.style.top = Math.max(y(r.v) - 38, 0) + 'px';
      tip.classList.add('on');
    };
    var hide = function () { tip.classList.remove('on'); };
    if (opts.type === 'line') {
      var pts = rows.map(function (r, i) { return (i ? 'L' : 'M') + cx(i).toFixed(1) + ' ' + y(r.v).toFixed(1); }).join(' ');
      svg.appendChild(sv('path', { d: pts, class: 'line ' + opts.cls }));
      rows.forEach(function (r, i) {
        var c = sv('circle', { cx: cx(i), cy: y(r.v), r: 4, class: 'dot ' + opts.cls, tabindex: 0 });
        c.addEventListener('pointerenter', function () { show(i); });
        c.addEventListener('pointerdown', function () { show(i); });
        c.addEventListener('focus', function () { show(i); });
        c.addEventListener('pointerleave', hide);
        c.addEventListener('blur', hide);
        svg.appendChild(c);
      });
      svg.appendChild(sv('text', { x: cx(n - 1) + 7, y: y(rows[n - 1].v) + 4, 'text-anchor': 'start', class: 'val' }, fmt(rows[n - 1].v)));
    } else {
      var bw = Math.max(2, band * 0.74);
      var peak = rows.reduce(function (a, r, i) { return r.v > rows[a].v ? i : a; }, 0);
      rows.forEach(function (r, i) {
        var b = sv('rect', { x: cx(i) - bw / 2, y: y(r.v), width: bw, height: Math.max(0, m.t + ih - y(r.v)), rx: 2, class: 'bar ' + opts.cls, tabindex: 0 });
        b.addEventListener('pointerenter', function () { show(i); });
        b.addEventListener('pointerdown', function () { show(i); });
        b.addEventListener('focus', function () { show(i); });
        b.addEventListener('pointerleave', hide);
        b.addEventListener('blur', hide);
        svg.appendChild(b);
      });
      (peak === n - 1 ? [n - 1] : [peak, n - 1]).forEach(function (i) {
        svg.appendChild(sv('text', { x: cx(i), y: y(rows[i].v) - 6, 'text-anchor': 'middle', class: 'val' }, fmt(rows[i].v)));
      });
    }
    box.appendChild(svg);
    box.appendChild(tip);
  }
  function drawCharts() {
    if (!state.s) return;
    var monthly = state.s.monthly;
    var p = $('#chart-permits'), f = $('#chart-finished'), w = $('#chart-wait');
    if (p) chart(p, monthly.map(function (r) { return { m: r.month, v: r.permitted }; }), { unit: 'homes permitted', cls: 'perm', label: 'New-home permits issued per month' });
    if (f) chart(f, monthly.filter(function (r) { return r.month >= '2025-11'; }).map(function (r) { return { m: r.month, v: r.finished }; }), { unit: 'homes finished', cls: 'fin', label: 'Homes finished per month' });
    if (w) chart(w, monthly.filter(function (r) { return r.medianDays !== null; }).map(function (r) { return { m: r.month, v: r.medianDays }; }), { unit: 'days (median)', cls: 'wait', type: 'line', label: 'Median days from application to permit, by month issued' });
  }

  function hbars(box, rows, max, onPick) {
    box.replaceChildren();
    rows.forEach(function (r) {
      var row = el(onPick ? 'button' : 'div', 'hrow');
      if (onPick) { row.type = 'button'; row.addEventListener('click', function () { onPick(r); }); }
      row.appendChild(el('span', 'nm', r.name));
      var tr = el('span', 'track');
      r.parts.forEach(function (p) {
        var f = el('span', 'fill ' + p[1]);
        f.style.width = (100 * p[0] / max) + '%';
        tr.appendChild(f);
      });
      row.appendChild(tr);
      row.appendChild(el('span', 'v', r.label));
      box.appendChild(row);
    });
  }
  function drawStreets() {
    var sb = $('#streets-bars'), s = state.s;
    if (!sb || !s) return;
    var list = state.allStreets ? s.streets : s.streets.slice(0, 15);
    var max = s.streets.length ? s.streets[0].permitted : 1;
    hbars(sb, list.map(function (r) {
      return { name: r.street, parts: [[r.permitted, 'perm'], [r.finished, 'fin']], label: fmt(r.permitted) + ' · ' + fmt(r.finished) + ' done' };
    }), max, function (r) { showInList({ q: r.name }); });
    var sbtn = $('#streets-all');
    if (sbtn) sbtn.textContent = state.allStreets ? 'Show top 15' : 'Show all ' + fmt(s.streets.length) + ' streets';
  }

  /* ---------- what's new ---------- */
  function stageClass(stage) { return stage === 'Finished' ? 'fin' : stage === 'Permit issued' ? 'perm' : stage === 'Final inspections' ? 'final' : 'other'; }
  var EVENT = { permit: ['Permit issued', 'perm'], final: ['Final inspections', 'final'], finished: ['Finished', 'fin'] };
  function latestDate() {
    return state.homes.reduce(function (m, h) {
      var d = h.completed > h.issued ? h.completed : h.issued;
      return d > m ? d : m;
    }, '');
  }
  function drawFeed() {
    var list = $('#feed'), count = $('#feed-count'), more = $('#feed-more');
    if (!list || !state.s) return;
    var end = latestDate();
    var since = C.addDays(end, -(state.feedDays - 1));
    var all = C.activity(state.homes, since);
    var n = { permit: 0, final: 0, finished: 0 };
    all.forEach(function (e) { n[e.type]++; });
    var rows = state.feedKind ? all.filter(function (e) { return e.type === state.feedKind; }) : all;
    list.replaceChildren();
    rows.slice(0, state.feedLimit).forEach(function (e) {
      var h = e.home, li = el('li');
      li.appendChild(el('span', 'when', fday(e.date)));
      li.appendChild(el('span', 'pill ' + EVENT[e.type][1], EVENT[e.type][0]));
      var b = el('button', 'addrbtn', h.address);
      b.type = 'button';
      b.addEventListener('click', function () { showInList({ q: h.address }, h.key); });
      var who = el('span', 'who');
      who.appendChild(b);
      if (state.fresh[h.key]) who.appendChild(el('span', 'tag new', 'New'));
      if (state.watch[h.key]) who.appendChild(el('span', 'tag', '★ Watching'));
      li.appendChild(who);
      var bits = [];
      if (h.sqft) bits.push(fmt(h.sqft) + ' sq ft');
      if (h.valuation) bits.push(money(h.valuation) + ' declared');
      if (e.type === 'permit' && h.days !== null) bits.push(fmt(h.days) + ' days to permit');
      if (e.type === 'finished' && h.issued) bits.push('permitted ' + fdate(h.issued));
      li.appendChild(el('span', 'meta', bits.join(' · ')));
      list.appendChild(li);
    });
    count.textContent = fdate(since) + ' to ' + fdate(end) + ': ' + plural(n.permit, 'permit issued', 'permits issued') + ', ' +
      fmt(n.final) + ' entered final inspections, ' + fmt(n.finished) + ' finished.' + (rows.length ? '' : ' Nothing of this kind in the period.');
    more.hidden = rows.length <= state.feedLimit;
    if (!more.hidden) more.textContent = 'Show ' + fmt(Math.min(25, rows.length - state.feedLimit)) + ' more';
    $$('[data-range]').forEach(function (c) { c.setAttribute('aria-pressed', String(+c.getAttribute('data-range') === state.feedDays)); });
    $$('[data-kind]').forEach(function (c) { c.setAttribute('aria-pressed', String(c.getAttribute('data-kind') === state.feedKind)); });
  }
  function drawSince() {
    var box = $('#since'), d = state.diff;
    if (!box) return;
    var total = d.added.length + d.moved.length;
    box.hidden = !total;
    if (!total) return;
    var fin = d.moved.filter(function (m) { return m.home.stage === 'Finished'; }).length;
    var parts = [];
    if (d.added.length) parts.push(plural(d.added.length, 'new permit', 'new permits'));
    if (fin) parts.push(plural(fin, 'home finished', 'homes finished'));
    if (d.moved.length - fin) parts.push(plural(d.moved.length - fin, 'other stage change', 'other stage changes'));
    $('#since-text').textContent = 'Since you marked the list as seen on ' + fdate(String(state.seen.at).slice(0, 10)) + ': ' + parts.join(', ') + '.';
  }
  function clientUpdate() {
    var s = state.s, d = state.data, dest = state.ctx && state.ctx.destroyed ? state.ctx.destroyed.value : null;
    var lines = [
      'Pacific Palisades rebuild update, ' + fdate(new Date().toISOString().slice(0, 10)),
      '',
      '• ' + fmt(s.homes) + ' homes have a City of LA permit to rebuild' + (dest ? ', about ' + Math.round(s.pctPermitted) + '% of the roughly ' + fmt(dest) + ' destroyed' : '') + '.',
      '• ' + fmt(s.finished) + ' are finished (certificate of occupancy), ' + fmt(s.finished30) + ' of them in the latest 30 days of records.',
      '• ' + fmt(s.recent30) + ' new-home permits were issued in the latest 30 days, against ' + fmt(s.prior30) + ' in the 30 days before.',
      '• Permits issued in the last 90 days took a median of ' + fmt(s.wait90) + ' days from application.',
      '• The typical new home is ' + fmt(s.medianSqft) + ' sq ft.',
      '',
      'Source: City of LA Building and Safety permit records' + (s.latestPermit ? ', newest permit ' + fdate(s.latestPermit) : '') + (d.mode === 'live' ? '' : ' (saved copy)') + '. Counts one home per address in ZIP 90272.',
      location.origin + location.pathname
    ];
    return lines.join('\n');
  }
  function copyText(text, btn, done) {
    var label = btn.textContent;
    var ok = function () { btn.textContent = done; setTimeout(function () { btn.textContent = label; }, 1800); };
    var fallback = function () {
      var ta = el('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { if (document.execCommand('copy')) ok(); else toast('Copying isn’t available in this browser.'); } catch (e) { toast('Copying isn’t available in this browser.'); }
      ta.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, fallback);
    else fallback();
  }

  /* ---------- homes list ---------- */
  var SORTS = {
    finished: function (a, b) { return (b.completed || '').localeCompare(a.completed || '') || b.issued.localeCompare(a.issued); },
    sqft: function (a, b) { return (b.sqft || 0) - (a.sqft || 0); },
    valuation: function (a, b) { return (b.valuation || 0) - (a.valuation || 0); },
    wait: function (a, b) { return (b.days === null ? -1 : b.days) - (a.days === null ? -1 : a.days); },
    address: function (a, b) { return a.street.localeCompare(b.street) || a.address.localeCompare(b.address, 'en', { numeric: true }); }
  };
  function matches() {
    var f = state.f;
    var terms = f.q.toUpperCase().trim().split(/\s+/).filter(Boolean);
    var from = f.since ? C.addDays(state.s.latestPermit, -(+f.since - 1)) : '';
    var rows = state.homes.filter(function (h) {
      if (f.stage && h.stage !== f.stage) return false;
      if (from && h.issued < from) return false;
      if (f.watch && !state.watch[h.key]) return false;
      if (f.fresh && !state.fresh[h.key]) return false;
      if (f.adu && !h.adu) return false;
      if (f.hill && !h.hillside) return false;
      var hay = (h.address + ' ' + h.permit + ' ' + h.apn).toUpperCase();
      return terms.every(function (t) { return hay.indexOf(t) !== -1; });
    });
    if (SORTS[f.sort]) rows = rows.slice().sort(SORTS[f.sort]);
    return rows;
  }
  function anyFilter() {
    var f = state.f;
    return !!(f.q.trim() || f.stage || f.since || f.watch || f.fresh || f.adu || f.hill);
  }
  function syncUrl() {
    var f = state.f, p = new URLSearchParams();
    if (f.q.trim()) p.set('q', f.q.trim());
    if (f.stage) p.set('stage', f.stage);
    if (f.since) p.set('since', f.since);
    if (f.sort) p.set('sort', f.sort);
    if (f.adu) p.set('adu', '1');
    if (f.hill) p.set('hillside', '1');
    var qs = p.toString();
    try { history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash); } catch (e) { /* ignore */ }
  }
  function syncControls() {
    var f = state.f;
    $('#q').value = f.q; $('#stage').value = f.stage; $('#since-sel').value = f.since; $('#sort').value = f.sort;
    $('#f-watch').setAttribute('aria-pressed', String(f.watch));
    $('#f-new').setAttribute('aria-pressed', String(f.fresh));
    $('#f-adu').setAttribute('aria-pressed', String(f.adu));
    $('#f-hill').setAttribute('aria-pressed', String(f.hill));
    $('#f-clear').hidden = !anyFilter();
  }
  function showInList(patch, openKey) {
    state.f = Object.assign({ q: '', stage: '', since: '', sort: state.f.sort, watch: false, fresh: false, adu: false, hill: false }, patch);
    state.limit = 50;
    state.open = openKey || null;
    syncControls(); drawHomes(); syncUrl();
    var sec = $('#lookup');
    if (sec) sec.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function fullAddress(h) { return h.address + ', Pacific Palisades, CA 90272'; }
  function links(h) {
    var out = [['Google Maps', 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(fullAddress(h))]];
    var p = /^(\d{5})-(\d{5})-(\d{5})$/.exec(h.permit);
    if (p) out.push(['LADBS permit record', 'https://www.ladbsservices2.lacity.org/OnlineServices/PermitReport/PcisPermitDetail?id1=' + p[1] + '&id2=' + p[2] + '&id3=' + p[3]]);
    if (/^\d{10}$/.test(h.apn)) out.push(['County assessor parcel', 'https://portal.assessor.lacounty.gov/parceldetail/' + h.apn]);
    out.push(['Zillow', 'https://www.zillow.com/homes/' + encodeURIComponent(fullAddress(h).replace(/,/g, '').replace(/\s+/g, '-')) + '_rb/']);
    return out;
  }
  function facts(h) {
    var path = h.eo1 === 'Y' ? 'Like-for-like (EO1)' : h.eo1 === 'N' ? 'Not eligible for EO1' : 'Not stated on the permit';
    return [
      ['Applied', h.applied ? fdate(h.applied) : 'Before the fire'],
      ['Declared valuation', h.valuation ? money(h.valuation) + (h.perSqft ? ' (' + money(h.perSqft) + ' per sq ft)' : '') : '—'],
      ['Rebuild path', path],
      ['Zone', h.zone || '—'],
      ['Hillside area', h.hillside ? 'Yes' : 'No'],
      ['ADU permit too', h.adu ? 'Yes' : 'No'],
      ['Parcel (APN)', h.apn || '—'],
      ['New-home permits here', fmt(h.permits)]
    ];
  }
  function detail(h) {
    var box = el('div', 'detail');
    var dl = el('dl', 'facts');
    facts(h).forEach(function (f) {
      var d = el('div');
      d.appendChild(el('dt', null, f[0]));
      d.appendChild(el('dd', null, f[1]));
      dl.appendChild(d);
    });
    box.appendChild(dl);
    var p = el('p', 'links');
    links(h).forEach(function (l) {
      var a = el('a', null, l[0]);
      a.href = l[1]; a.target = '_blank'; a.rel = 'noopener';
      p.appendChild(a);
    });
    var cp = el('button', 'btn link', 'Copy address');
    cp.type = 'button';
    cp.addEventListener('click', function () { copyText(fullAddress(h), cp, 'Copied'); });
    p.appendChild(cp);
    box.appendChild(p);
    return box;
  }
  function toggleWatch(h) {
    if (state.watch[h.key]) delete state.watch[h.key]; else state.watch[h.key] = true;
    store(WATCH_KEY, Object.keys(state.watch));
    drawHomes(); drawFeed();
  }
  var COLS = [
    ['Address', null, 'addr'],
    ['Stage', null, ''],
    ['Permit issued', function (h) { return fdate(h.issued); }, 'nw'],
    ['Days to permit', function (h) { return h.days === null ? '' : fmt(h.days); }, 'r'],
    ['Finished', function (h) { return fdate(h.completed); }, 'nw'],
    ['Sq ft', function (h) { return h.sqft === null ? '' : fmt(h.sqft); }, 'r'],
    ['Declared valuation', function (h) { return money(h.valuation); }, 'r'],
    ['Permit no.', function (h) { return h.permit; }, 'nw mono']
  ];
  function drawHomes() {
    var body = $('#homes-body'), count = $('#homes-count'), more = $('#more');
    if (!body || !state.s) return;
    var rows = matches();
    var shown = Math.min(state.limit, rows.length);
    var frag = document.createDocumentFragment();
    rows.slice(0, state.limit).forEach(function (h) {
      var open = state.open === h.key;
      var tr = el('tr', open ? 'is-open' : '');
      COLS.forEach(function (c, i) {
        var td = el('td', c[2]);
        td.setAttribute('data-l', c[0]);
        if (c[1]) td.textContent = c[1](h);
        else if (i === 0) {
          var star = el('button', 'star', state.watch[h.key] ? '★' : '☆');
          star.type = 'button';
          star.setAttribute('aria-pressed', String(!!state.watch[h.key]));
          star.setAttribute('aria-label', (state.watch[h.key] ? 'Stop watching ' : 'Watch ') + h.address);
          star.addEventListener('click', function () { toggleWatch(h); });
          var b = el('button', 'addrbtn', h.address);
          b.type = 'button';
          b.setAttribute('aria-expanded', String(open));
          b.addEventListener('click', function () { state.open = open ? null : h.key; drawHomes(); });
          td.appendChild(star);
          td.appendChild(b);
          if (state.fresh[h.key]) td.appendChild(el('span', 'tag new', 'New'));
          if (h.adu) td.appendChild(el('span', 'tag', 'ADU'));
        } else td.appendChild(el('span', 'pill ' + stageClass(h.stage), h.stage));
        tr.appendChild(td);
      });
      frag.appendChild(tr);
      if (open) {
        var dr = el('tr', 'detail-row');
        var dtd = el('td', 'detail-cell');
        dtd.colSpan = COLS.length;
        dtd.appendChild(detail(h));
        dr.appendChild(dtd);
        frag.appendChild(dr);
      }
    });
    body.replaceChildren(frag);
    if (rows.length) {
      var text = 'Showing ' + fmt(shown) + ' of ' + plural(rows.length, 'home', 'homes');
      if (anyFilter()) {
        var fin = rows.filter(function (h) { return h.stage === 'Finished'; }).length;
        var sq = C.median(rows.map(function (h) { return h.sqft; }));
        var val = C.median(rows.map(function (h) { return h.valuation; }));
        text += ' · ' + fmt(fin) + ' finished';
        if (sq !== null) text += ' · median ' + fmt(Math.round(sq)) + ' sq ft';
        if (val !== null) text += ' · median declared valuation ' + money(Math.round(val));
      }
      count.textContent = text;
    } else {
      count.textContent = state.f.q.trim() && !state.f.watch && !state.f.fresh
        ? 'No new-home permit found for “' + state.f.q.trim() + '”. See the note below the table.'
        : state.f.watch && !Object.keys(state.watch).length ? 'Your watchlist is empty. Select the ☆ beside any address to watch it.'
        : 'No homes match these filters.';
    }
    more.hidden = shown >= rows.length;
    $('#watch-n').textContent = fmt(Object.keys(state.watch).filter(function (k) { return state.byKey[k]; }).length);
    $('#new-n').textContent = fmt(Object.keys(state.fresh).length);
    $('#f-clear').hidden = !anyFilter();
    $('#export').disabled = !rows.length;
    drawMap(rows);
  }
  function csvCell(v) {
    var s = v === null || v === undefined ? '' : String(v);
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function exportCsv() {
    var rows = matches();
    var head = ['Address', 'City', 'ZIP', 'Street', 'Stage', 'Applied', 'Permit issued', 'Days to permit', 'Finished', 'Sq ft', 'Declared valuation', 'Rebuild path', 'Zone', 'Hillside', 'ADU permit', 'APN', 'Permit no.', 'Latitude', 'Longitude', 'Watching'];
    var lines = [head.join(',')].concat(rows.map(function (h) {
      return [h.address, 'Pacific Palisades', C.ZIP, h.street, h.stage, h.applied, h.issued, h.days, h.completed, h.sqft, h.valuation,
        h.eo1 === 'Y' ? 'Like-for-like (EO1)' : h.eo1 === 'N' ? 'Not EO1' : '', h.zone, h.hillside ? 'Yes' : 'No', h.adu ? 'Yes' : 'No',
        h.apn, h.permit, h.lat, h.lon, state.watch[h.key] ? 'Yes' : ''].map(csvCell).join(',');
    }));
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = el('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'palisades-rebuilds-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    toast('Downloaded ' + plural(rows.length, 'home', 'homes') + '.');
  }

  /* ---------- map ---------- */
  var map = { state: 'idle', L: null, m: null, layer: null, rows: null, sig: '' };
  function loadLeaflet() {
    if (map.state !== 'idle') return;
    map.state = 'loading';
    var css = el('link');
    css.rel = 'stylesheet'; css.href = LEAFLET + 'leaflet.min.css'; css.integrity = LEAFLET_CSS_SRI; css.crossOrigin = 'anonymous';
    document.head.appendChild(css);
    var js = el('script');
    js.src = LEAFLET + 'leaflet.min.js'; js.integrity = LEAFLET_JS_SRI; js.crossOrigin = 'anonymous';
    js.onload = function () {
      var L = window.L, box = $('#map');
      if (!L || !box) { map.state = 'failed'; return; }
      map.L = L;
      map.m = L.map(box, { preferCanvas: true, scrollWheelZoom: false }).setView([34.047, -118.527], 14);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }).addTo(map.m);
      map.m.on('click', function () { map.m.scrollWheelZoom.enable(); });
      map.layer = L.layerGroup().addTo(map.m);
      map.state = 'ready';
      if (map.rows) drawMap(map.rows);
    };
    js.onerror = function () {
      map.state = 'failed';
      var note = $('#map-note'); if (note) note.textContent = 'The map didn’t load. The list below is complete.';
      var box = $('#map'); if (box) box.hidden = true;
    };
    document.head.appendChild(js);
  }
  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function drawMap(rows) {
    map.rows = rows;
    var wrap = $('#map-wrap');
    if (!wrap || wrap.hidden) return;
    if (map.state === 'idle') { loadLeaflet(); return; }
    if (map.state !== 'ready') return;
    var L = map.L, pts = rows.filter(function (h) { return h.lat !== null && h.lon !== null; });
    var sig = pts.length + '|' + pts.slice(0, 40).map(function (h) { return h.key + h.stage; }).join('|') + '|' + (pts.length ? pts[pts.length - 1].key : '') + '|' + (state.open || '');
    if (sig === map.sig) return;
    var refit = sig.replace(/\|[^|]*$/, '') !== map.sig.replace(/\|[^|]*$/, '');
    map.sig = sig;
    map.layer.clearLayers();
    var colors = { perm: cssVar('--perm'), fin: cssVar('--fin'), final: cssVar('--wait'), other: cssVar('--muted') };
    var order = { perm: 0, other: 1, final: 2, fin: 3 };
    pts.slice().sort(function (a, b) { return order[stageClass(a.stage)] - order[stageClass(b.stage)]; }).forEach(function (h) {
      var cls = stageClass(h.stage), sel = state.open === h.key;
      var mk = L.circleMarker([h.lat, h.lon], {
        radius: sel ? 9 : pts.length > 400 ? 4 : 6, color: sel ? cssVar('--ink') : '#ffffff', weight: sel ? 2.5 : 1,
        fillColor: colors[cls], fillOpacity: 0.9
      });
      mk.bindPopup(function () {
        var box = el('div', 'pop');
        box.appendChild(el('strong', null, h.address));
        box.appendChild(el('div', null, h.stage + (h.completed ? ' ' + fdate(h.completed) : '') + ' · permit ' + fdate(h.issued)));
        var bits = [];
        if (h.sqft) bits.push(fmt(h.sqft) + ' sq ft');
        if (h.valuation) bits.push(money(h.valuation) + ' declared');
        if (bits.length) box.appendChild(el('div', null, bits.join(' · ')));
        var b = el('button', 'btn link', 'Show details in the list');
        b.type = 'button';
        b.addEventListener('click', function () { showInList({ q: h.address }, h.key); });
        box.appendChild(b);
        return box;
      });
      mk.addTo(map.layer);
    });
    var note = $('#map-note');
    if (note) note.textContent = pts.length ? plural(pts.length, 'home', 'homes') + ' on the map' : 'Nothing to map for these filters';
    if (refit && pts.length) {
      map.m.fitBounds(L.latLngBounds(pts.map(function (h) { return [h.lat, h.lon]; })).pad(0.08), { maxZoom: 17, animate: false });
    }
  }

  /* ---------- tables of sourced figures ---------- */
  function sourceCell(td, text, url) {
    var u = safeUrl(url);
    if (u) {
      var a = el('a', null, text);
      a.href = u; a.target = '_blank'; a.rel = 'noopener';
      td.appendChild(a);
    } else td.textContent = text;
  }
  function renderContext(ctx) {
    var dash = $('#dash-body'), sales = $('#sales-body');
    if (dash && ctx.dashboards) {
      dash.replaceChildren();
      ctx.dashboards.forEach(function (r) {
        var tr = el('tr');
        tr.appendChild(el('td', null, r.label));
        tr.appendChild(el('td', 'r', fmt(r.value)));
        var s = el('td'); sourceCell(s, r.source, r.url); tr.appendChild(s);
        dash.appendChild(tr);
      });
    }
    if (sales && ctx.sales) {
      sales.replaceChildren();
      ctx.sales.forEach(function (r) {
        var tr = el('tr');
        tr.appendChild(el('td', 'nw', fdate(r.as_of)));
        tr.appendChild(el('td', null, r.measure));
        tr.appendChild(el('td', null, r.value));
        var s = el('td'); sourceCell(s, r.source, r.url); tr.appendChild(s);
        sales.appendChild(tr);
      });
    }
    var dl = $('#destroyed-link');
    if (dl && ctx.destroyed && safeUrl(ctx.destroyed.url)) dl.href = ctx.destroyed.url;
  }

  /* ---------- render everything from state ---------- */
  function computeDiff() {
    if (!state.seen || !state.seen.map) {
      state.seen = { at: new Date().toISOString(), map: C.seenMap(state.homes) };
      store(SEEN_KEY, state.seen);
    }
    state.diff = C.changes(state.seen.map, state.homes);
    state.fresh = {};
    state.diff.added.forEach(function (h) { state.fresh[h.key] = true; });
    state.diff.moved.forEach(function (m) { state.fresh[m.home.key] = true; });
  }
  function apply(d) {
    var ctx = state.ctx;
    var destroyed = ctx && ctx.destroyed ? ctx.destroyed.value : null;
    var built = C.buildHomes(d.records);
    var s = C.stats(built.homes, destroyed);
    state.data = d; state.homes = built.homes; state.aduOnly = built.aduOnly; state.s = s;
    state.byKey = {};
    built.homes.forEach(function (h) { state.byKey[h.key] = h; });
    if (d.mode === 'live') computeDiff();

    setAll('homes', fmt(s.homes));
    setAll('finished', fmt(s.finished));
    setAll('pct', s.pctPermitted === null ? '—' : s.pctPermitted + '%');
    setAll('pct-fin', s.pctFinished === null ? '—' : s.pctFinished + '%');
    setAll('destroyed', fmt(destroyed));
    setAll('recent', fmt(s.recent30));
    setAll('prior', fmt(s.prior30));
    setAll('wait', fmt(s.medianWait));
    setAll('wait90', fmt(s.wait90));
    setAll('wait-summer', fmt(s.waitSummer2025));
    setAll('build', fmt(s.medianBuild));
    setAll('sqft', fmt(s.medianSqft));
    setAll('adu', fmt(s.withAdu));
    setAll('streets', fmt(s.streetCount));
    setAll('adu-only', fmt(built.aduOnly));
    setAll('all-permits', fmt(d.totals && d.totals.permits));
    setAll('all-addresses', fmt(d.totals && d.totals.addresses));
    setAll('latest', fdate(s.latestPermit));
    $$('[data-k="dir"]').forEach(function (n) {
      var up = s.wait90 > s.waitSummer2025, down = s.wait90 < s.waitSummer2025;
      n.textContent = up ? 'up from' : down ? 'down from' : 'the same as';
      n.className = up ? 'bad' : 'ok';
    });
    $$('.skel').forEach(function (n) { n.classList.remove('skel'); });

    renderStatus();
    renderProgress(s, destroyed);
    drawSince();
    drawFeed();
    drawHomes();
    drawCharts();
    drawStreets();

    var tb = $('#types-bars');
    if (tb && d.types) {
      var tmax = Math.max.apply(null, d.types.map(function (t) { return t.n; }));
      hbars(tb, d.types.map(function (t) { return { name: t.label, parts: [[t.n, 'perm']], label: fmt(t.n) }; }), tmax);
    }
    if (ctx) renderContext(ctx);
  }

  function fail() {
    var box = $('#status');
    if (box) { box.classList.remove('is-loading'); box.classList.add('is-saved'); box.textContent = 'The permit data didn’t load. Check your connection and select Refresh now.'; }
  }

  /* ---------- wiring (once) ---------- */
  function wire() {
    var f = state.f, params = new URLSearchParams(location.search);
    f.q = params.get('q') || '';
    f.stage = params.get('stage') || '';
    f.since = params.get('since') || '';
    f.sort = SORTS[params.get('sort')] ? params.get('sort') : '';
    f.adu = params.get('adu') === '1';
    f.hill = params.get('hillside') === '1';
    syncControls();
    f.stage = $('#stage').value; f.since = $('#since-sel').value;

    var changed = function () { state.limit = 50; state.open = null; drawHomes(); syncUrl(); };
    var timer = null;
    $('#q').addEventListener('input', function () { f = state.f; f.q = this.value; clearTimeout(timer); timer = setTimeout(changed, 120); });
    $('#stage').addEventListener('change', function () { state.f.stage = this.value; changed(); });
    $('#since-sel').addEventListener('change', function () { state.f.since = this.value; changed(); });
    $('#sort').addEventListener('change', function () { state.f.sort = this.value; changed(); });
    [['#f-watch', 'watch'], ['#f-new', 'fresh'], ['#f-adu', 'adu'], ['#f-hill', 'hill']].forEach(function (p) {
      $(p[0]).addEventListener('click', function () {
        state.f[p[1]] = !state.f[p[1]];
        this.setAttribute('aria-pressed', String(state.f[p[1]]));
        changed();
      });
    });
    $('#f-clear').addEventListener('click', function () {
      state.f = { q: '', stage: '', since: '', sort: state.f.sort, watch: false, fresh: false, adu: false, hill: false };
      syncControls(); changed();
    });
    $('#more').addEventListener('click', function () { state.limit += 100; drawHomes(); });
    $('#export').addEventListener('click', exportCsv);
    $('#copy-link').addEventListener('click', function () { syncUrl(); copyText(location.href, this, 'Link copied'); });
    $('#map-toggle').addEventListener('click', function () {
      var wrap = $('#map-wrap');
      wrap.hidden = !wrap.hidden;
      this.setAttribute('aria-expanded', String(!wrap.hidden));
      this.textContent = wrap.hidden ? 'Show map' : 'Hide map';
      if (!wrap.hidden) { drawMap(map.rows || matches()); if (map.m) map.m.invalidateSize(); }
    });

    $$('[data-range]').forEach(function (c) {
      c.addEventListener('click', function () { state.feedDays = +c.getAttribute('data-range'); state.feedLimit = 12; drawFeed(); });
    });
    $$('[data-kind]').forEach(function (c) {
      c.addEventListener('click', function () { state.feedKind = c.getAttribute('data-kind'); state.feedLimit = 12; drawFeed(); });
    });
    $('#feed-more').addEventListener('click', function () { state.feedLimit += 25; drawFeed(); });
    $('#since-show').addEventListener('click', function () { showInList({ fresh: true }); });
    $('#since-seen').addEventListener('click', function () {
      state.seen = { at: new Date().toISOString(), map: C.seenMap(state.homes) };
      store(SEEN_KEY, state.seen);
      computeDiff();
      if (state.f.fresh) { state.f.fresh = false; syncControls(); }
      drawSince(); drawFeed(); drawHomes();
      toast('Marked as seen. New activity from here on will be flagged.');
    });
    $('#copy-update').addEventListener('click', function () { if (state.s) copyText(clientUpdate(), this, 'Copied'); });
    $('#streets-all').addEventListener('click', function () { state.allStreets = !state.allStreets; drawStreets(); });
    $('#refresh').addEventListener('click', function () { check(true); });

    if (typeof ResizeObserver !== 'undefined') {
      var last = 0;
      new ResizeObserver(function (entries) {
        var w = entries[0].contentRect.width;
        if (Math.abs(w - last) > 8) { last = w; drawCharts(); }
      }).observe($('#pace') || document.body);
    }

    setInterval(function () { if (!document.hidden) check(false); }, CHECK_MINUTES * 60000);
    setInterval(renderStatus, 30000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && Date.now() - state.checkedAt > 60000) check(false);
    });
    window.addEventListener('online', function () { check(false); });
  }

  function main() {
    wire();
    getJSON('data/context.json', 15000).catch(function () { return null; }).then(function (ctx) {
      state.ctx = ctx;
      var cached = readCache();
      if (cached) { cached.mode = 'live'; state.checkedAt = cached.checked || Date.parse(cached.at); apply(cached); }
      check(false);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
  else main();
})();
