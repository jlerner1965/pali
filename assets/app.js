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
  var INSP_KEY = 'pp-insp-v1', BRAND_KEY = 'pp-brand-v1', NOTIFY_KEY = 'pp-notify-v1';
  var INSP_HOURS = 3;
  var state = {
    ctx: null, data: null, homes: [], byKey: {}, aduOnly: 0, s: null, pace: null,
    progress: null, progressMeta: null, progressFailed: false,
    checkedAt: 0, checking: false, problem: false,
    seen: load(SEEN_KEY),            // { at, map } — what this browser has already been shown
    diff: { added: [], moved: [] }, fresh: {},
    watch: {},                       // address key or 'street:Name' -> true
    shared: null,                    // a list someone sent in a link
    brand: load(BRAND_KEY) || {},
    notify: load(NOTIFY_KEY) === true,
    limit: 50, open: null,
    feedDays: 30, feedKind: '', feedLimit: 12,
    f: { q: '', stage: '', since: '', sort: '', watch: false, fresh: false, adu: false, hill: false, shared: false },
    allStreets: false
  };
  (load(WATCH_KEY) || []).forEach(function (k) { state.watch[k] = true; });
  function inSet(set, h) { return !!(set && (set[h.key] || set['street:' + h.street])); }
  function watched(h) { return inSet(state.watch, h); }
  function saveWatch() { store(WATCH_KEY, Object.keys(state.watch)); }

  /* ---------- data loading ---------- */
  function sodaUrl(params, base) {
    return (base || API) + '?' + Object.keys(params).map(function (k) {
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
      return { mode: 'saved', at: s.pulled, records: s.records.map(C.fromSnapshot), types: s.types, totals: s.totals, progress: s.progress || null };
    });
  }
  /* Construction stages: the city's inspection records for every new-home permit. */
  function refreshProgress(force) {
    var d = state.data, m = state.progressMeta;
    if (!d || d.mode !== 'live') return Promise.resolve();
    if (!force && state.progress && m && m.sig === d.sig && Date.now() - m.at < INSP_HOURS * 3600e3) return Promise.resolve();
    var permits = d.records.filter(function (r) { return r.use === 'SFH'; }).map(function (r) { return r.permit; });
    return Promise.all(C.inspectionQueries(permits).map(function (b) {
      return Promise.all([getJSON(sodaUrl(b.pass, C.INSPECTIONS), 30000), getJSON(sodaUrl(b.last, C.INSPECTIONS), 30000)]);
    })).then(function (got) {
      var pass = [], last = [];
      got.forEach(function (g) { pass = pass.concat(g[0]); last = last.concat(g[1]); });
      state.progress = C.progressFromRows(pass, last);
      state.progressMeta = { sig: d.sig, at: Date.now() };
      state.progressFailed = false;
      store(INSP_KEY, { sig: d.sig, at: state.progressMeta.at, map: state.progress });
      apply(d);
    }).catch(function () {
      state.progressFailed = true;
      drawPipeline();
    });
  }

  /* Ask the city whether anything changed; pull the full list only when it has. */
  function check(force) {
    if (state.checking) return;
    state.checking = true;
    renderStatus();
    var had = state.data;
    var before = had && had.mode === 'live' ? C.seenMap(state.homes) : null;
    loadSignature().then(function (sig) {
      if (!force && had && had.mode === 'live' && had.sig === sig.key) {
        had.refreshed = sig.refreshed;
        return null;
      }
      return loadLive().then(function (d) { d.sig = sig.key; d.refreshed = sig.refreshed; return d; });
    }).then(function (d) {
      state.problem = false;
      state.checkedAt = Date.now();
      var cur = d || had;
      cur.checked = state.checkedAt;
      store(CACHE_KEY, cur);
      if (d) apply(d);
      return refreshProgress(force);
    }).then(function () {
      if (before) announce(C.changes(before, state.homes), force);
    }).catch(function () {
      state.problem = true;
      if (state.data) return;
      return loadSnapshot().then(function (s) { state.progress = s.progress; apply(s); }).catch(fail);
    }).then(function () {
      state.checking = false;
      renderStatus();
      if (force && state.problem) toast('The city’s server didn’t answer. Showing the records already loaded.');
    });
  }
  function announce(ch, asked) {
    var fin = ch.moved.filter(function (m) { return C.stageOf(m.home) === 'Finished'; }).length;
    var parts = [];
    if (ch.added.length) parts.push(plural(ch.added.length, 'new permit', 'new permits'));
    if (fin) parts.push(plural(fin, 'home finished', 'homes finished'));
    if (ch.moved.length - fin) parts.push(plural(ch.moved.length - fin, 'home moved a stage', 'homes moved a stage'));
    if (!parts.length) {
      if (asked) toast('Checked just now. No changes since the city last updated its records' + (state.data.refreshed ? ' on ' + fdate(state.data.refreshed) : '') + '.');
      return;
    }
    var mine = ch.added.filter(watched).map(function (h) { return h.address + ': permit issued'; })
      .concat(ch.moved.filter(function (m) { return watched(m.home); }).map(function (m) { return m.home.address + ': ' + C.stageOf(m.home).toLowerCase(); }));
    var text = 'Updated just now: ' + parts.join(', ') + '.';
    toast(mine.length ? text + ' On your watchlist: ' + mine.slice(0, 2).join('; ') + (mine.length > 2 ? ' and ' + (mine.length - 2) + ' more' : '') + '.' : text);
    if (state.notify && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(mine.length ? 'Watchlist: ' + mine[0] : 'Palisades rebuilds: ' + parts.join(', '), {
          body: mine.length > 1 ? mine.slice(1, 4).join('\n') : parts.join(', '), tag: 'pp-update'
        });
      } catch (e) { /* some browsers only allow this from a service worker */ }
    }
  }
  var toastTimer = null;
  function toast(text) {
    var t = $('#toast');
    if (!t) return;
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 7000);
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

  /* ---------- stages ---------- */
  function stageCls(h) {
    if (h.build) { var i = h.build.idx; return i === 6 ? 'fin' : i === 5 ? 'final' : i === 0 ? 'none' : 'perm'; }
    return h.stage === 'Finished' ? 'fin' : h.stage === 'Permit issued' ? 'perm' : h.stage === 'Final inspections' ? 'final' : 'other';
  }
  function stageMatch(h, v) {
    var b = h.build;
    if (v === 'active') return !!b && b.idx > 0 && b.idx < 6;
    if (v === 'stalled') return !!b && b.stalled;
    if (v === 'notstarted') return !!b && b.notStarted;
    return C.stageOf(h) === v || (!b && h.stage === v);
  }
  function estText(h) {
    var b = h.build;
    if (!b || b.idx === 6) return '';
    if (b.stalled) return 'Stalled, ' + fmt(b.idle) + ' days';
    if (b.notStarted) return 'Not started, ' + fmt(b.idle) + ' days';
    if (!b.est) return '';
    return state.pace && b.est <= state.pace.anchor ? 'Est. any time now' : 'Est. ' + fmonth(b.est.slice(0, 7));
  }
  function drawPipeline() {
    var box = $('#pipeline-bars'), leads = $('#leads'), s = state.s;
    if (!box || !s) return;
    if (!s.hasBuild) {
      box.replaceChildren(el('p', 'note', state.progressFailed ? 'The city’s inspection records didn’t load, so stages aren’t shown. They are retried at the next check.' : 'Loading inspection records…'));
      if (leads) leads.hidden = true;
      return;
    }
    var max = Math.max.apply(null, s.pipeline.map(function (p) { return p.n; }));
    var cls = ['none', 'perm', 'perm', 'perm', 'perm', 'final', 'fin'];
    hbars(box, s.pipeline.map(function (p) {
      return { name: p.label, parts: [[p.n, cls[p.idx]]], label: fmt(p.n) };
    }), max, function (r) { showInList({ stage: r.name }); });
    if (leads) leads.hidden = false;
    setAll('in-finals', fmt(s.inFinals));
    setAll('stalled', fmt(s.stalled));
    setAll('not-started', fmt(s.notStarted));
    setAll('stalled-days', fmt(C.STALLED_DAYS));
    setAll('notstarted-days', fmt(C.NOT_STARTED_DAYS));
    setAll('finals-days', state.pace && state.pace.remaining[5] !== null ? fmt(state.pace.remaining[5]) : '—');
  }

  /* ---------- what's new ---------- */
  function eventLabel(e) {
    if (e.type === 'permit') return ['Permit issued', 'other'];
    if (e.type === 'ground') return ['Broke ground', 'perm'];
    if (e.type === 'build') return [C.BUILD[e.step], 'perm'];
    if (e.type === 'final') return ['Final inspections', 'final'];
    return ['Finished', 'fin'];
  }
  function latestDate() {
    if (state.pace && state.pace.anchor) return state.pace.anchor;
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
    var n = { permit: 0, ground: 0, build: 0, final: 0, finished: 0 };
    all.forEach(function (e) { n[e.type]++; });
    var rows = state.feedKind ? all.filter(function (e) { return e.type === state.feedKind; }) : all;
    list.replaceChildren();
    rows.slice(0, state.feedLimit).forEach(function (e) {
      var h = e.home, li = el('li'), lab = eventLabel(e);
      li.appendChild(el('span', 'when', fday(e.date)));
      li.appendChild(el('span', 'pill ' + lab[1], lab[0]));
      var b = el('button', 'addrbtn', h.address);
      b.type = 'button';
      b.addEventListener('click', function () { showInList({ q: h.address }, h.key); });
      var who = el('span', 'who');
      who.appendChild(b);
      if (state.fresh[h.key]) who.appendChild(el('span', 'tag new', 'New'));
      if (watched(h)) who.appendChild(el('span', 'tag', '★ Watching'));
      li.appendChild(who);
      var bits = [];
      if (h.sqft) bits.push(fmt(h.sqft) + ' sq ft');
      if (h.valuation) bits.push(money(h.valuation) + ' declared');
      if (e.type === 'permit' && h.days !== null) bits.push(fmt(h.days) + ' days to permit');
      if (e.type !== 'permit' && h.issued) bits.push('permitted ' + fdate(h.issued));
      li.appendChild(el('span', 'meta', bits.join(' · ')));
      list.appendChild(li);
    });
    count.textContent = fdate(since) + ' to ' + fdate(end) + ': ' + plural(n.permit, 'permit issued', 'permits issued') + ', ' +
      fmt(n.ground) + ' broke ground, ' + fmt(n.final) + ' entered final inspections, ' + fmt(n.finished) + ' finished.' + (rows.length ? '' : ' Nothing of this kind in the period.');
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
    var fin = d.moved.filter(function (m) { return C.stageOf(m.home) === 'Finished'; }).length;
    var parts = [];
    if (d.added.length) parts.push(plural(d.added.length, 'new permit', 'new permits'));
    if (fin) parts.push(plural(fin, 'home finished', 'homes finished'));
    if (d.moved.length - fin) parts.push(plural(d.moved.length - fin, 'home moved a stage', 'homes moved a stage'));
    $('#since-text').textContent = 'Since you marked the list as seen on ' + fdate(String(state.seen.at).slice(0, 10)) + ': ' + parts.join(', ') + '.';
  }
  /* The streets and addresses this browser is watching, as one row of chips. */
  function drawFarm() {
    var box = $('#farm');
    if (!box) return;
    var keys = Object.keys(state.watch);
    var streets = keys.filter(function (k) { return k.indexOf('street:') === 0; }).map(function (k) { return k.slice(7); }).sort();
    var addrs = keys.filter(function (k) { return k.indexOf('street:') !== 0 && state.byKey[k]; });
    box.hidden = !streets.length && !addrs.length;
    box.replaceChildren();
    if (box.hidden) return;
    box.appendChild(el('span', 'farm-lab', 'Watching'));
    streets.forEach(function (st) {
      var homes = state.homes.filter(function (h) { return h.street === st; });
      var fresh = homes.filter(function (h) { return state.fresh[h.key]; }).length;
      var chip = el('span', 'farmchip');
      var b = el('button', 'farm-go', st + ' · ' + plural(homes.length, 'home', 'homes') + (fresh ? ' · ' + fresh + ' new' : ''));
      b.type = 'button';
      b.addEventListener('click', function () { showInList({ q: st }); });
      var x = el('button', 'farm-x', '×');
      x.type = 'button';
      x.setAttribute('aria-label', 'Stop watching ' + st);
      x.addEventListener('click', function () { delete state.watch['street:' + st]; saveWatch(); redrawWatch(); });
      chip.appendChild(b); chip.appendChild(x);
      box.appendChild(chip);
    });
    if (addrs.length) {
      var chip = el('span', 'farmchip');
      var fresh = addrs.filter(function (k) { return state.fresh[k]; }).length;
      var b = el('button', 'farm-go', plural(addrs.length, 'address', 'addresses') + (fresh ? ' · ' + fresh + ' new' : ''));
      b.type = 'button';
      b.addEventListener('click', function () { showInList({ watch: true }); });
      chip.appendChild(b);
      box.appendChild(chip);
    }
  }
  function redrawWatch() { drawFarm(); drawFeed(); drawHomes(); drawAlerts(); }
  function watchKeys() { return Object.keys(state.watch).filter(function (k) { return k.indexOf('street:') === 0 || state.byKey[k]; }); }
  function packKeys(keys) { return keys.map(function (k) { return k.replace(/~/g, ' '); }).join('~'); }
  function drawAlerts() {
    var url = $('#feed-url'), scope = $('#feed-scope'), nb = $('#notify'), nn = $('#notify-note');
    if (!url) return;
    var keys = watchKeys();
    url.value = location.origin + '/api/feed' + (keys.length ? '?w=' + encodeURIComponent(packKeys(keys.slice(0, 80))) : '');
    scope.textContent = keys.length ? ' for the ' + plural(keys.length, 'street or address', 'streets and addresses') + ' on your watchlist' : ' for all of Pacific Palisades (add to your watchlist to narrow it)';
    var can = typeof Notification !== 'undefined';
    nb.disabled = !can || Notification.permission === 'denied';
    nb.textContent = state.notify && can && Notification.permission === 'granted' ? 'Turn off notifications' : 'Turn on notifications';
    nn.textContent = !can ? 'This browser doesn’t support notifications.' : Notification.permission === 'denied' ? 'Notifications are blocked for this site in your browser settings.' : state.notify && Notification.permission === 'granted' ? 'On. Keep this page open in a tab.' : '';
  }
  function clientUpdate() {
    var s = state.s, d = state.data, dest = state.ctx && state.ctx.destroyed ? state.ctx.destroyed.value : null;
    var lines = [
      'Pacific Palisades rebuild update, ' + fdate(new Date().toISOString().slice(0, 10)),
      '',
      '• ' + fmt(s.homes) + ' homes have a City of LA permit to rebuild' + (dest ? ', about ' + Math.round(s.pctPermitted) + '% of the roughly ' + fmt(dest) + ' destroyed' : '') + '.',
      '• ' + fmt(s.finished) + ' are finished (certificate of occupancy), ' + fmt(s.finished30) + ' of them in the latest 30 days of records.'
    ];
    if (s.hasBuild) lines.push('• ' + fmt(s.started) + ' are under construction, ' + fmt(s.inFinals) + ' of them in final inspections. ' + fmt(s.pipeline[0].n) + ' have a permit but no inspection yet.');
    lines = lines.concat([
      '• ' + fmt(s.recent30) + ' new-home permits were issued in the latest 30 days, against ' + fmt(s.prior30) + ' in the 30 days before.',
      '• Permits issued in the last 90 days took a median of ' + fmt(s.wait90) + ' days from application.',
      '• The typical new home is ' + fmt(s.medianSqft) + ' sq ft.',
      '',
      'Source: City of LA Building and Safety permit and inspection records' + (s.latestPermit ? ', newest permit ' + fdate(s.latestPermit) : '') + (d.mode === 'live' ? '' : ' (saved copy)') + '. Counts one home per address in ZIP 90272.',
      location.origin + location.pathname
    ]);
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
    closest: function (a, b) {
      var ra = a.build && a.build.idx < 6 ? a.build.idx : -1, rb = b.build && b.build.idx < 6 ? b.build.idx : -1;
      if (ra !== rb) return rb - ra;
      var ea = a.build && a.build.est || '9', eb = b.build && b.build.est || '9';
      return ea.localeCompare(eb) || a.issued.localeCompare(b.issued);
    },
    idle: function (a, b) {
      var ia = a.build && a.build.idx < 6 ? a.build.idle : -1, ib = b.build && b.build.idx < 6 ? b.build.idle : -1;
      return ib - ia;
    },
    address: function (a, b) { return a.street.localeCompare(b.street) || a.address.localeCompare(b.address, 'en', { numeric: true }); }
  };
  var NO_FILTER = { q: '', stage: '', since: '', watch: false, fresh: false, adu: false, hill: false, shared: false };
  function matches() {
    var f = state.f;
    var terms = f.q.toUpperCase().trim().split(/\s+/).filter(Boolean);
    var from = f.since ? C.addDays(state.s.latestPermit, -(+f.since - 1)) : '';
    var rows = state.homes.filter(function (h) {
      if (f.stage && !stageMatch(h, f.stage)) return false;
      if (from && h.issued < from) return false;
      if (f.watch && !watched(h)) return false;
      if (f.shared && !inSet(state.shared, h)) return false;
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
    return !!(f.q.trim() || f.stage || f.since || f.watch || f.fresh || f.adu || f.hill || f.shared);
  }
  function describeFilters() {
    var f = state.f, parts = [];
    if (f.q.trim()) parts.push('“' + f.q.trim() + '”');
    if (f.stage) parts.push($('#stage').selectedOptions[0].textContent.toLowerCase());
    if (f.since) parts.push('permit issued in the ' + $('#since-sel').selectedOptions[0].textContent.toLowerCase());
    if (f.watch) parts.push('watchlist');
    if (f.shared) parts.push('shared list');
    if (f.fresh) parts.push('new since last visit');
    if (f.adu) parts.push('with an ADU');
    if (f.hill) parts.push('hillside');
    return parts.join(', ');
  }
  function syncUrl() {
    var f = state.f, p = new URLSearchParams();
    if (f.q.trim()) p.set('q', f.q.trim());
    if (f.stage) p.set('stage', f.stage);
    if (f.since) p.set('since', f.since);
    if (f.sort) p.set('sort', f.sort);
    if (f.adu) p.set('adu', '1');
    if (f.hill) p.set('hillside', '1');
    if (f.shared && state.shared) p.set('w', packKeys(Object.keys(state.shared)));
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
    state.f = Object.assign({}, NO_FILTER, { sort: patch.stage === 'Final inspections' ? 'closest' : patch.stage === 'stalled' || patch.stage === 'notstarted' ? 'idle' : state.f.sort }, patch);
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
    var b = h.build, out = [];
    if (b && b.idx < 6) {
      out.push(['Estimated finish', estText(h).replace(/^Est\. /, '').replace(/^a/, 'A') || 'No estimate']);
      out.push(['Last inspection visit', b.last ? fdate(b.last) + ' (' + fmt(b.idle) + ' days before the newest records)' : 'None yet']);
    }
    if (b) out.push(['Inspection visits', fmt(b.visits)]);
    return out.concat([
      ['Applied', h.applied ? fdate(h.applied) + (h.days !== null ? ' (' + fmt(h.days) + ' days to permit)' : '') : 'Before the fire'],
      ['Declared valuation', h.valuation ? money(h.valuation) + (h.perSqft ? ' (' + money(h.perSqft) + ' per sq ft)' : '') : '—'],
      ['Rebuild path', path],
      ['Zone', h.zone || '—'],
      ['Hillside area', h.hillside ? 'Yes' : 'No'],
      ['ADU permit too', h.adu ? 'Yes' : 'No'],
      ['Parcel (APN)', h.apn || '—'],
      ['New-home permits here', fmt(h.permits)]
    ]);
  }
  function timeline(h) {
    var b = h.build, ol = el('ol', 'timeline');
    var steps = [['Permit', h.issued]].concat(b.dates.map(function (d, i) { return [C.BUILD[i + 1], d]; })).concat([['Finished', b.idx === 6 ? h.completed : '']]);
    steps.forEach(function (s, i) {
      var passed = i <= b.idx;
      var li = el('li', (s[1] ? 'done' : passed ? 'skipped' : '') + (i === b.idx && b.idx < 6 ? ' now' : ''));
      li.appendChild(el('span', 'tl-name', s[0]));
      li.appendChild(el('span', 'tl-date', s[1] ? fdate(s[1]) : passed ? 'no record' : '—'));
      ol.appendChild(li);
    });
    return ol;
  }
  function detail(h) {
    var box = el('div', 'detail');
    if (h.build) box.appendChild(timeline(h));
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
    saveWatch(); redrawWatch();
  }
  var COLS = [
    ['Address', null, 'addr'],
    ['Stage', null, ''],
    ['Permit issued', function (h) { return fdate(h.issued); }, 'nw'],
    ['Last inspection', function (h) { return h.build && h.build.last ? fdate(h.build.last) : ''; }, 'nw'],
    ['Finished or estimate', function (h) { return h.completed && h.stage === 'Finished' ? fdate(h.completed) : estText(h); }, 'nw'],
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
        if (c[1]) {
          td.textContent = c[1](h);
          if (i === 4 && h.build && (h.build.stalled || h.build.notStarted)) td.className += ' warn';
        } else if (i === 0) {
          var on = !!state.watch[h.key];
          var star = el('button', 'star', on || watched(h) ? '★' : '☆');
          star.type = 'button';
          star.setAttribute('aria-pressed', String(on));
          star.setAttribute('aria-label', (on ? 'Stop watching ' : 'Watch ') + h.address);
          if (!on && watched(h)) star.title = 'On a street you are watching';
          star.addEventListener('click', function () { toggleWatch(h); });
          var b = el('button', 'addrbtn', h.address);
          b.type = 'button';
          b.setAttribute('aria-expanded', String(open));
          b.addEventListener('click', function () { state.open = open ? null : h.key; drawHomes(); });
          td.appendChild(star);
          td.appendChild(b);
          if (state.fresh[h.key]) td.appendChild(el('span', 'tag new', 'New'));
          if (h.adu) td.appendChild(el('span', 'tag', 'ADU'));
        } else td.appendChild(el('span', 'pill ' + stageCls(h), C.stageOf(h)));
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
      count.textContent = state.f.watch && !watchKeys().length ? 'Your watchlist is empty. Select the ☆ beside any address, or search a street and select Watch.'
        : state.f.stage && !state.s.hasBuild && C.BUILD.indexOf(state.f.stage) > 0 ? 'Build stages are still loading from the city’s inspection records.'
        : state.f.q.trim() && !state.f.watch && !state.f.fresh && !state.f.stage ? 'No new-home permit found for “' + state.f.q.trim() + '”. See the note below the table.'
        : 'No homes match these filters.';
    }
    more.hidden = shown >= rows.length;
    $('#watch-n').textContent = fmt(state.homes.filter(watched).length);
    $('#new-n').textContent = fmt(Object.keys(state.fresh).length);
    $('#f-clear').hidden = !anyFilter();
    $('#export').disabled = !rows.length;
    $('#print-report').disabled = !rows.length;
    $('#share-watch').hidden = !watchKeys().length;

    var ws = $('#watch-street');
    var street = rows.length && state.f.q.trim() && rows.every(function (h) { return h.street === rows[0].street; }) ? rows[0].street : '';
    ws.hidden = !street;
    if (street) {
      var w = !!state.watch['street:' + street];
      ws.textContent = (w ? '★ Watching ' : '☆ Watch ') + street;
      ws.setAttribute('aria-pressed', String(w));
      ws.setAttribute('data-street', street);
    }
    var sh = $('#shared');
    sh.hidden = !state.f.shared;
    if (state.f.shared) $('#shared-text').textContent = 'Someone shared this list with you: ' + plural(rows.length, 'home', 'homes') + '.';
    drawMap(rows);
  }
  function csvCell(v) {
    var s = v === null || v === undefined ? '' : String(v);
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function exportCsv() {
    var rows = matches();
    var head = ['Address', 'City', 'ZIP', 'Street', 'Build stage', 'Stage reached', 'Last inspection', 'Days since last inspection', 'Estimated finish', 'Flag', 'Applied', 'Permit issued', 'Days to permit', 'Finished', 'Sq ft', 'Declared valuation', 'Rebuild path', 'Zone', 'Hillside', 'ADU permit', 'APN', 'Permit no.', 'Latitude', 'Longitude', 'Watching'];
    var lines = [head.join(',')].concat(rows.map(function (h) {
      var b = h.build || {};
      return [h.address, 'Pacific Palisades', C.ZIP, h.street, C.stageOf(h), b.since || '', b.last || '', b.idle === null || b.idle === undefined ? '' : b.idle, b.est || '',
        b.stalled ? 'Stalled' : b.notStarted ? 'Never started' : '', h.applied, h.issued, h.days, h.completed, h.sqft, h.valuation,
        h.eo1 === 'Y' ? 'Like-for-like (EO1)' : h.eo1 === 'N' ? 'Not EO1' : '', h.zone, h.hillside ? 'Yes' : 'No', h.adu ? 'Yes' : 'No',
        h.apn, h.permit, h.lat, h.lon, watched(h) ? 'Yes' : ''].map(csvCell).join(',');
    }));
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = el('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'palisades-rebuilds-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    toast('Downloaded ' + plural(rows.length, 'home', 'homes') + '.');
  }

  /* ---------- printed report ---------- */
  var REPORT_MAX = 400;
  function buildReport(rows) {
    var box = $('#report'), br = state.brand, s = state.s;
    box.replaceChildren();
    var head = el('header', 'rp-head');
    if (br.logo && /^data:image\/(png|jpeg|webp);base64,/.test(br.logo)) { var img = el('img'); img.src = br.logo; img.alt = ''; head.appendChild(img); }
    var who = el('div', 'rp-who');
    if (br.name) who.appendChild(el('strong', null, br.name));
    [br.firm, br.contact, br.lic ? 'License ' + br.lic : ''].filter(Boolean).forEach(function (t) { who.appendChild(el('span', null, t)); });
    head.appendChild(who);
    box.appendChild(head);
    var what = describeFilters();
    box.appendChild(el('h1', null, 'Pacific Palisades rebuild report'));
    box.appendChild(el('p', 'rp-sub', (what ? 'Homes: ' + what + '. ' : 'All homes with a rebuild permit. ') + 'Prepared ' + fdate(new Date().toISOString().slice(0, 10)) + ' from City of LA records' + (state.data.refreshed ? ' last updated ' + fdate(state.data.refreshed) : '') + '.'));

    var cells = [[fmt(rows.length), rows.length === 1 ? 'home in this report' : 'homes in this report']];
    if (s.hasBuild) {
      cells.push([fmt(rows.filter(function (h) { return h.build.idx > 0 && h.build.idx < 6; }).length), 'under construction']);
      cells.push([fmt(rows.filter(function (h) { return h.build.idx === 5; }).length), 'in final inspections']);
    }
    cells.push([fmt(rows.filter(function (h) { return h.stage === 'Finished'; }).length), 'finished']);
    var sq = C.median(rows.map(function (h) { return h.sqft; }));
    if (sq !== null) cells.push([fmt(Math.round(sq)), 'median sq ft']);
    var grid = el('div', 'rp-cells');
    cells.forEach(function (c) { var d = el('div'); d.appendChild(el('b', null, c[0])); d.appendChild(el('span', null, c[1])); grid.appendChild(d); });
    box.appendChild(grid);
    if (!what) box.appendChild(el('p', 'rp-sub', 'Across Pacific Palisades: ' + fmt(s.homes) + ' homes permitted' + (s.pctPermitted !== null ? ' (' + s.pctPermitted + '% of those destroyed)' : '') + ', ' + fmt(s.recent30) + ' permits in the latest 30 days, median ' + fmt(s.wait90) + ' days from application to permit recently.'));

    var table = el('table'), thead = el('thead'), htr = el('tr'), tb = el('tbody');
    ['Address', 'Stage', 'Permit issued', 'Last inspection', 'Finished or estimate', 'Sq ft'].forEach(function (t) { htr.appendChild(el('th', null, t)); });
    thead.appendChild(htr); table.appendChild(thead);
    rows.slice(0, REPORT_MAX).forEach(function (h) {
      var tr = el('tr');
      [h.address, C.stageOf(h), fdate(h.issued), h.build && h.build.last ? fdate(h.build.last) : '', h.completed && h.stage === 'Finished' ? fdate(h.completed) : estText(h), h.sqft === null ? '' : fmt(h.sqft)]
        .forEach(function (t) { tr.appendChild(el('td', null, t)); });
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    box.appendChild(table);
    if (rows.length > REPORT_MAX) box.appendChild(el('p', 'rp-sub', 'First ' + fmt(REPORT_MAX) + ' of ' + fmt(rows.length) + ' homes shown. Download the CSV for the full list.'));
    box.appendChild(el('p', 'rp-foot', 'Stage is the furthest group of city inspections the home has passed, fully or in part. Estimates use how long finished homes took after the same stage and lean early. One home per address, ZIP 90272, City of LA only. Source: Los Angeles Department of Building and Safety open data, via ' + location.origin + location.pathname + ', an independent project not affiliated with the City of Los Angeles.'));
  }
  function printReport() {
    var rows = matches();
    if (!rows.length) return;
    buildReport(rows);
    document.body.classList.add('printing');
    var done = function () { document.body.classList.remove('printing'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();
  }
  function wireBrand() {
    var fields = { name: '#b-name', firm: '#b-firm', contact: '#b-contact', lic: '#b-lic' };
    Object.keys(fields).forEach(function (k) {
      var input = $(fields[k]);
      input.value = state.brand[k] || '';
      input.addEventListener('input', function () { state.brand[k] = input.value.trim().slice(0, 120); store(BRAND_KEY, state.brand); });
    });
    $('#b-logo').addEventListener('change', function () {
      var file = this.files && this.files[0];
      if (!file) return;
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var k = Math.min(1, 480 / Math.max(img.width, img.height));
        var cv = el('canvas');
        cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        state.brand.logo = cv.toDataURL('image/png');
        store(BRAND_KEY, state.brand);
        URL.revokeObjectURL(url);
        toast('Logo saved for your reports.');
      };
      img.onerror = function () { URL.revokeObjectURL(url); toast('That image couldn’t be read.'); };
      img.src = url;
    });
    $('#b-clear').addEventListener('click', function () {
      state.brand = {};
      store(BRAND_KEY, state.brand);
      Object.keys(fields).forEach(function (k) { $(fields[k]).value = ''; });
      $('#b-logo').value = '';
    });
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
    var sig = pts.length + '|' + pts.slice(0, 40).map(function (h) { return h.key + C.stageOf(h); }).join('|') + '|' + (pts.length ? pts[pts.length - 1].key : '') + '|' + (state.open || '');
    if (sig === map.sig) return;
    var refit = sig.replace(/\|[^|]*$/, '') !== map.sig.replace(/\|[^|]*$/, '');
    map.sig = sig;
    map.layer.clearLayers();
    var colors = { none: cssVar('--empty'), perm: cssVar('--perm'), fin: cssVar('--fin'), final: cssVar('--wait'), other: cssVar('--muted') };
    var order = { none: 0, other: 1, perm: 2, final: 3, fin: 4 };
    pts.slice().sort(function (a, b) { return order[stageCls(a)] - order[stageCls(b)]; }).forEach(function (h) {
      var cls = stageCls(h), sel = state.open === h.key;
      var mk = L.circleMarker([h.lat, h.lon], {
        radius: sel ? 9 : pts.length > 400 ? 4 : 6, color: sel ? cssVar('--ink') : cls === 'none' ? '#7b8a99' : '#ffffff', weight: sel ? 2.5 : 1,
        fillColor: colors[cls], fillOpacity: 0.9
      });
      mk.bindPopup(function () {
        var box = el('div', 'pop');
        box.appendChild(el('strong', null, h.address));
        box.appendChild(el('div', null, C.stageOf(h) + (h.completed && h.stage === 'Finished' ? ' ' + fdate(h.completed) : '') + ' · permit ' + fdate(h.issued)));
        if (estText(h)) box.appendChild(el('div', null, estText(h)));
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
    var hasBuild = state.homes.length && !!state.homes[0].build;
    if (!state.seen || !state.seen.map) {
      state.seen = { at: new Date().toISOString(), map: C.seenMap(state.homes) };
      store(SEEN_KEY, state.seen);
    } else if (hasBuild) {
      // A marker saved before build stages existed holds permit stages; bring it up to date once.
      var map = state.seen.map, changed = false;
      state.homes.forEach(function (h) {
        if (Object.prototype.hasOwnProperty.call(map, h.key) && C.BUILD.indexOf(map[h.key]) === -1) { map[h.key] = C.stageOf(h); changed = true; }
      });
      if (changed) store(SEEN_KEY, state.seen);
    }
    state.diff = C.changes(state.seen.map, state.homes);
    state.fresh = {};
    state.diff.added.forEach(function (h) { state.fresh[h.key] = true; });
    state.diff.moved.forEach(function (m) { state.fresh[m.home.key] = true; });
  }
  function apply(d) {
    var ctx = state.ctx;
    var destroyed = ctx && ctx.destroyed ? ctx.destroyed.value : null;
    var built = C.buildHomes(d.records, state.progress || undefined);
    var s = C.stats(built.homes, destroyed);
    state.data = d; state.homes = built.homes; state.aduOnly = built.aduOnly; state.s = s; state.pace = built.pace;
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
    drawPipeline();
    drawSince();
    drawFarm();
    drawFeed();
    drawHomes();
    drawAlerts();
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
    var w = (params.get('w') || '').split('~').map(function (k) { return k.trim().slice(0, 80); }).filter(Boolean).slice(0, 80);
    if (w.length) { state.shared = {}; w.forEach(function (k) { state.shared[k] = true; }); f.shared = true; }
    syncControls();
    f.stage = $('#stage').value; f.since = $('#since-sel').value;

    var changed = function () { state.limit = 50; state.open = null; drawHomes(); syncUrl(); };
    var timer = null;
    $('#q').addEventListener('input', function () { state.f.q = this.value; clearTimeout(timer); timer = setTimeout(changed, 120); });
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
      state.f = Object.assign({}, NO_FILTER, { sort: state.f.sort });
      syncControls(); changed();
    });
    $('#more').addEventListener('click', function () { state.limit += 100; drawHomes(); });
    $('#export').addEventListener('click', exportCsv);
    $('#print-report').addEventListener('click', printReport);
    $('#copy-link').addEventListener('click', function () { syncUrl(); copyText(location.href, this, 'Link copied'); });
    $('#share-watch').addEventListener('click', function () {
      var keys = watchKeys();
      if (keys.length > 80) { toast('A shared link holds up to 80 entries. Watch whole streets to fit more.'); return; }
      copyText(location.origin + location.pathname + '?w=' + encodeURIComponent(packKeys(keys)), this, 'Link copied');
    });
    $('#watch-street').addEventListener('click', function () {
      var k = 'street:' + this.getAttribute('data-street');
      if (state.watch[k]) delete state.watch[k]; else state.watch[k] = true;
      saveWatch(); redrawWatch();
    });
    $('#shared-add').addEventListener('click', function () {
      Object.keys(state.shared || {}).forEach(function (k) { if (k.indexOf('street:') === 0 || state.byKey[k]) state.watch[k] = true; });
      saveWatch();
      state.f.shared = false; state.f.watch = true;
      syncControls(); redrawWatch(); syncUrl();
      toast('Added to your watchlist.');
    });
    $('#shared-close').addEventListener('click', function () { state.f.shared = false; syncControls(); changed(); });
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
    $$('[data-lead]').forEach(function (c) {
      c.addEventListener('click', function () { showInList({ stage: c.getAttribute('data-lead') }); });
    });
    $('#feed-more').addEventListener('click', function () { state.feedLimit += 25; drawFeed(); });
    $('#since-show').addEventListener('click', function () { showInList({ fresh: true }); });
    $('#since-seen').addEventListener('click', function () {
      state.seen = { at: new Date().toISOString(), map: C.seenMap(state.homes) };
      store(SEEN_KEY, state.seen);
      computeDiff();
      if (state.f.fresh) { state.f.fresh = false; syncControls(); }
      drawSince(); drawFarm(); drawFeed(); drawHomes();
      toast('Marked as seen. New activity from here on will be flagged.');
    });
    $('#copy-update').addEventListener('click', function () { if (state.s) copyText(clientUpdate(), this, 'Copied'); });
    $('#streets-all').addEventListener('click', function () { state.allStreets = !state.allStreets; drawStreets(); });
    $('#refresh').addEventListener('click', function () { check(true); });
    $('#feed-copy').addEventListener('click', function () { copyText($('#feed-url').value, this, 'Copied'); });
    $('#feed-url').addEventListener('focus', function () { this.select(); });
    $('#notify').addEventListener('click', function () {
      if (typeof Notification === 'undefined') return;
      if (state.notify && Notification.permission === 'granted') { state.notify = false; store(NOTIFY_KEY, false); drawAlerts(); return; }
      Notification.requestPermission().then(function (p) {
        state.notify = p === 'granted';
        store(NOTIFY_KEY, state.notify);
        drawAlerts();
        if (state.notify) toast('Notifications are on for this browser.');
      });
    });
    wireBrand();
    drawAlerts();

    if (typeof ResizeObserver !== 'undefined') {
      var last = 0;
      new ResizeObserver(function (entries) {
        var w = entries[0].contentRect.width;
        if (Math.abs(w - last) > 8) { last = w; drawCharts(); }
      }).observe($('#pace') || document.body);
    }

    setInterval(function () { if (!document.hidden || state.notify) check(false); }, CHECK_MINUTES * 60000);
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
      var cached = readCache(), insp = load(INSP_KEY);
      if (insp && insp.map) { state.progress = insp.map; state.progressMeta = { sig: insp.sig, at: insp.at }; }
      if (cached) { cached.mode = 'live'; state.checkedAt = cached.checked || Date.parse(cached.at); apply(cached); }
      check(false);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
  else main();
})();
