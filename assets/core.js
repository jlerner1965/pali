/* Palisades Rebuild Tracker — data logic.
 * Shared by the browser (window.PPCore) and Node scripts (require).
 * Turns raw LADBS permit records into one row per home and the headline stats.
 */
(function (root) {
  'use strict';

  var FIRE_DATE = '2025-01-07';
  var ZIP = '90272';

  var RANK = {
    'CofO Issued': 5,
    'CofO in Progress': 4,
    'Permit Finaled': 3,
    'Issued': 2,
    'Permit Closed': 1,
    'Refund in Progress': 0
  };
  var STAGE = {
    'CofO Issued': 'Finished',
    'CofO in Progress': 'Final inspections',
    'Permit Finaled': 'Permit finaled',
    'Issued': 'Permit issued',
    'Permit Closed': 'Permit closed',
    'Refund in Progress': 'Withdrawn'
  };
  var TYPE_LABELS = {
    'Bldg-New': 'New building',
    'Grading': 'Grading',
    'Bldg-Alter/Repair': 'Alteration / repair',
    'Nonbldg-New': 'New non-building (walls etc.)',
    'Swimming-Pool/Spa': 'Pool / spa',
    'Bldg-Addition': 'Addition',
    'Nonbldg-Alter/Repair': 'Non-building repair',
    'Bldg-Demolition': 'Demolition',
    'Sign': 'Sign',
    'Nonbldg-Addition': 'Non-building addition',
    'Nonbldg-Demolition': 'Non-building demolition'
  };

  // Construction stage, read from the city's inspection records for the home's permits.
  var BUILD = ['Not started', 'Foundation', 'Framing', 'Rough-in', 'Insulation and drywall', 'Final inspections', 'Finished'];
  var INSPECTION_CLASS = {
    'Footing/Foundation/Slab': 1, 'Excavation/Setback/Form/Re-Bar': 1, 'Piling/Pier/Caisson': 1, 'Deputy Reinf. Concrete': 1,
    'Floor/Roof Diaphrgm/Shear Wall': 2, 'Wood Frame': 2, 'Structural Steel Frame': 2, 'Reinforced Concrete Frame': 2,
    'Light Gage Steel Frame': 2, 'Reinforced Masonry Frame': 2, 'Deputy Wood Construction': 2,
    'BUILDING-Rough-Frame': 3, 'ELECTRICAL-Rough': 3, 'HVAC-Rough': 3, 'Rough-Elec/Plmb/HVAC': 3, 'Green Building Rough': 3,
    'Insulation': 4, 'Drywall Nailing': 4, 'Interior/Exterior Lathing': 4,
    'Final': 5, 'ELECTRICAL-Final': 5, 'PLUMBING-Final': 5, 'HVAC-Final': 5, 'Green Building Final': 5, 'CofO Issuance': 5
  };
  // Results that mean the inspector signed off at least part of the work.
  var PASSED = ['Approved', 'Partial Approval', 'Conditional Approval', 'OK to Issue CofO', 'OK for CofO', 'CofO Issued', 'CofO in Progress', 'Permit Finaled', 'Approved Pending GreenApproval'];
  // Results that are bookings or cancellations rather than a visit.
  var NOT_A_VISIT = ['Insp Scheduled', 'Insp Cancelled', 'Cancelled', 'Not Applicable', 'Not Required'];
  var STALLED_DAYS = 120, NOT_STARTED_DAYS = 180;

  function d10(s) { return s ? String(s).slice(0, 10) : ''; }
  function dayNum(s) { return Date.parse(s + 'T00:00:00Z') / 864e5; }
  function rank(status) { return Object.prototype.hasOwnProperty.call(RANK, status) ? RANK[status] : -1; }

  // Python-style round half to even, so Node checks match the original analysis.
  function roundHalfEven(x) {
    var f = Math.floor(x), diff = x - f;
    if (diff > 0.5) return f + 1;
    if (diff < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
  }

  function normAddr(a) {
    a = String(a || '').toUpperCase().trim();
    a = a.replace(/\s+(-|N\/A|90272|1-2)$/i, '').trim();
    return a.replace(/\s+/g, ' ');
  }
  var NUM = /^\d+(?:\s+1\/2)?(?:\s*-\s*\d+(?:\s+1\/2)?)?\s+/;
  var DIR = /^(N|S|E|W)\s+/;
  function streetOf(a) { return a.replace(NUM, '').replace(DIR, ''); }
  function titleCase(s) {
    var out = s.split(' ').map(function (w) {
      if (w === 'N' || w === 'S' || w === 'E' || w === 'W') return w;
      if (/^[\d\-\/]+$/.test(w)) return w;
      if (w === 'DE' || w === 'LA' || w === 'LOS' || w === 'LAS' || w === 'DEL') return w.toLowerCase();
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(' ');
    return out ? out.charAt(0).toUpperCase() + out.slice(1) : out;
  }

  function useOf(desc) {
    desc = String(desc || '');
    if (/accessory dwelling/i.test(desc)) return 'ADU';
    if (/single family/i.test(desc)) return 'SFH';
    return 'OTHER';
  }

  function numOrNull(v) { return v === undefined || v === null || v === '' || isNaN(+v) ? null : +v; }
  // Whether the permit was filed as a like-for-like rebuild under Emergency Order 1.
  function eo1Of(desc) {
    desc = String(desc || '').toUpperCase();
    if (!/EO\s*-?\s*1(?!\d)/.test(desc)) return '';
    return /INELIGIBLE|NOT\s+ELIGIBLE/.test(desc) ? 'N' : 'Y';
  }

  function fromSoda(r) {
    return {
      permit: r.permit_nbr || '',
      address: r.primary_address || '',
      zip: r.zip_code || '',
      use: useOf(r.use_desc),
      submitted: d10(r.submitted_date),
      issued: d10(r.issue_date),
      status: r.status_desc || '',
      cofo: d10(r.cofo_date),
      sqft: numOrNull(r.square_footage),
      valuation: numOrNull(r.valuation),
      lat: numOrNull(r.lat),
      lon: numOrNull(r.lon),
      statusDate: d10(r.status_date),
      apn: r.apn || '',
      zone: r.zone || '',
      hillside: r.hl === 'YES',
      eo1: eo1Of(r.work_desc)
    };
  }

  function fromSnapshot(a) {
    return {
      permit: a[0], address: a[1], zip: a[2], use: a[3] === 'A' ? 'ADU' : 'SFH',
      submitted: a[4] || '', issued: a[5] || '', status: a[6] || '', cofo: a[7] || '',
      sqft: numOrNull(a[8]),
      valuation: numOrNull(a[9]), lat: numOrNull(a[10]), lon: numOrNull(a[11]),
      statusDate: a[12] || '', apn: a[13] || '', zone: a[14] || '', hillside: a[15] === 1 || a[15] === '1', eo1: a[16] || ''
    };
  }

  // Inspection permit numbers use spaces where permit records use dashes.
  function permitKey(p) { return String(p || '').trim().replace(/\s+/g, '-'); }
  // passRows: {permit, inspection, f} = first passed date per permit and inspection type.
  // lastRows: {permit, d, n} = latest visit and number of visits per permit.
  // Returns permit -> [foundation, framing, rough-in, close-in, finals, last visit, visits].
  function progressFromRows(passRows, lastRows) {
    var out = {};
    var slot = function (p) { var k = permitKey(p); return out[k] || (out[k] = ['', '', '', '', '', '', 0]); };
    (passRows || []).forEach(function (r) {
      var c = INSPECTION_CLASS[r.inspection], d = d10(r.f);
      if (!c || !d) return;
      var a = slot(r.permit);
      if (!a[c - 1] || d < a[c - 1]) a[c - 1] = d;
    });
    (lastRows || []).forEach(function (r) {
      var a = slot(r.permit), d = d10(r.d);
      if (d > a[5]) a[5] = d;
      a[6] += +r.n || 0;
    });
    return out;
  }

  // The inspection queries for a list of permit numbers, in URL-sized batches.
  var INSPECTIONS = 'https://data.lacity.org/resource/9w5z-rg2h.json';
  function quoted(list) { return list.map(function (v) { return "'" + String(v).replace(/'/g, "''") + "'"; }).join(','); }
  function inspectionQueries(permits, size) {
    var out = [];
    for (var i = 0; i < permits.length; i += size || 150) {
      var inList = 'permit in (' + quoted(permits.slice(i, i + (size || 150)).map(function (p) { return String(p).replace(/-/g, ' '); })) + ')';
      out.push({
        pass: { $select: 'permit,inspection,min(inspection_date) as f', $group: 'permit,inspection', $limit: '50000',
          $where: inList + ' AND inspection_result in (' + quoted(PASSED) + ')' },
        last: { $select: 'permit,max(inspection_date) as d,count(*) as n', $group: 'permit', $limit: '50000',
          $where: inList + ' AND inspection_result not in (' + quoted(NOT_A_VISIT) + ')' }
      });
    }
    return out;
  }

  // One row per address with a new single-family-home permit.
  // `progress` (optional) is the map from progressFromRows; with it each home gets `build`.
  function buildHomes(records, progress) {
    var homes = new Map();
    var adus = new Set();
    records.forEach(function (r) {
      if (r.zip !== ZIP || !r.issued) return;
      var a = normAddr(r.address);
      if (r.use === 'ADU') { adus.add(a); return; }
      if (r.use !== 'SFH') return;
      if (!homes.has(a)) homes.set(a, []);
      homes.get(a).push(r);
    });

    var out = [];
    homes.forEach(function (ps, a) {
      ps.sort(function (x, y) {
        if (x.issued !== y.issued) return x.issued < y.issued ? -1 : 1;
        return x.permit < y.permit ? -1 : x.permit > y.permit ? 1 : 0;
      });
      var first = ps[0];
      var best = ps[0];
      ps.forEach(function (p) {
        var rp = rank(p.status), rb = rank(best.status);
        if (rp > rb || (rp === rb && p.cofo > best.cofo)) best = p;
      });
      var sub = first.submitted;
      var postFire = sub && sub >= FIRE_DATE;
      var cofo = ps.reduce(function (m, p) { return p.cofo > m ? p.cofo : m; }, '');
      var sq = ps.reduce(function (m, p) { return p.sqft !== null && p.sqft > m ? p.sqft : m; }, 0);
      var finishedish = best.status === 'CofO Issued' || best.status === 'CofO in Progress';
      var val = ps.reduce(function (m, p) { return p.valuation !== null && p.valuation > m ? p.valuation : m; }, 0);
      var geo = ps.filter(function (p) { return p.lat !== null && p.lon !== null; })[0];
      var sqr = sq >= 400 ? roundHalfEven(sq) : null;
      var build = null;
      if (progress) {
        var dates = ['', '', '', '', ''], lastVisit = '', visits = 0;
        ps.forEach(function (p) {
          var g = progress[p.permit];
          if (!g) return;
          for (var k = 0; k < 5; k++) if (g[k] && (!dates[k] || g[k] < dates[k])) dates[k] = g[k];
          if (g[5] > lastVisit) lastVisit = g[5];
          visits += g[6] || 0;
        });
        if (best.status === 'CofO in Progress' && !dates[4]) dates[4] = best.statusDate || '';
        var idx = 0;
        for (var q = 0; q < 5; q++) if (dates[q]) idx = q + 1;
        var isDone = best.status === 'CofO Issued';
        if (isDone) idx = 6;
        build = {
          idx: idx, label: BUILD[idx], dates: dates, last: lastVisit, visits: visits,
          since: isDone ? cofo : idx ? dates[idx - 1] : first.issued,
          est: '', idle: null, stalled: false, notStarted: false
        };
      }
      out.push({
        key: a,
        build: build,
        address: titleCase(a),
        street: titleCase(streetOf(a)),
        stage: STAGE[best.status] || best.status,
        issued: first.issued,
        applied: postFire ? sub : '',
        days: postFire ? Math.round(dayNum(first.issued) - dayNum(sub)) : null,
        completed: finishedish && cofo ? cofo : '',
        sqft: sqr,
        valuation: val > 0 ? Math.round(val) : null,
        perSqft: val > 0 && sqr ? Math.round(val / sqr) : null,
        lat: geo ? geo.lat : null,
        lon: geo ? geo.lon : null,
        statusDate: best.statusDate || '',
        apn: first.apn || '',
        zone: first.zone || '',
        hillside: ps.some(function (p) { return p.hillside; }),
        eo1: ps.some(function (p) { return p.eo1 === 'N'; }) ? 'N' : ps.some(function (p) { return p.eo1 === 'Y'; }) ? 'Y' : '',
        adu: adus.has(a),
        permit: first.permit,
        permits: ps.length
      });
    });
    out.sort(function (x, y) {
      if (x.issued !== y.issued) return x.issued < y.issued ? 1 : -1;
      return x.address < y.address ? -1 : 1;
    });
    var aduOnly = 0;
    adus.forEach(function (a) { if (!homes.has(a)) aduOnly++; });
    var pace = progress ? project(out) : null;
    return { homes: out, aduOnly: aduOnly, pace: pace };
  }

  // Estimated finish and stalled flags, from how long finished homes took after each stage.
  // The finished homes so far are the quickest builds, so the estimates lean early.
  function project(homes) {
    var anchor = homes.reduce(function (m, h) {
      var d = h.build && h.build.last > h.issued ? h.build.last : h.issued;
      return d > m ? d : m;
    }, '');
    var remaining = [], samples = [];
    for (var k = 0; k <= 5; k++) {
      var spans = [];
      homes.forEach(function (h) {
        if (!h.build || h.build.idx !== 6 || !h.completed) return;
        var from = k === 0 ? h.issued : h.build.dates[k - 1];
        if (from && from <= h.completed) spans.push(dayNum(h.completed) - dayNum(from));
      });
      remaining.push(spans.length >= 5 ? Math.round(median(spans)) : null);
      samples.push(spans.length);
    }
    homes.forEach(function (h) {
      var b = h.build;
      if (!b || b.idx === 6) return;
      var lastSeen = b.last && b.last > h.issued ? b.last : h.issued;
      b.idle = Math.max(0, Math.round(dayNum(anchor) - dayNum(lastSeen)));
      b.notStarted = b.idx === 0 && b.idle >= NOT_STARTED_DAYS;
      b.stalled = b.idx > 0 && b.idle >= STALLED_DAYS;
      if (remaining[b.idx] !== null && b.since && !b.stalled && !b.notStarted) b.est = addDays(b.since, remaining[b.idx]);
    });
    return { anchor: anchor, remaining: remaining, samples: samples };
  }

  function median(arr) {
    var s = arr.filter(function (v) { return typeof v === 'number' && isFinite(v); }).sort(function (a, b) { return a - b; });
    if (!s.length) return null;
    var k = Math.floor(s.length / 2);
    return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
  }
  function rnd(v) { return v === null ? null : Math.round(v); }
  function addDays(iso, n) { return new Date((dayNum(iso) + n) * 864e5).toISOString().slice(0, 10); }

  function monthList(from, to) {
    var out = [], y = +from.slice(0, 4), m = +from.slice(5, 7);
    var ty = +to.slice(0, 4), tm = +to.slice(5, 7);
    while (y < ty || (y === ty && m <= tm)) {
      out.push(y + '-' + (m < 10 ? '0' : '') + m);
      m++; if (m > 12) { m = 1; y++; }
    }
    return out;
  }

  function stats(homes, destroyed) {
    var done = homes.filter(function (h) { return h.stage === 'Finished'; });
    var last = homes.reduce(function (m, h) { return h.issued > m ? h.issued : m; }, '');
    var ago = function (h) { return dayNum(last) - dayNum(h.issued); };
    var waits = function (lo, hi) {
      return median(homes.filter(function (h) { return h.issued >= lo && h.issued <= hi; }).map(function (h) { return h.days; }));
    };
    var start90 = addDays(last, -89);

    var permitted = {}, finished = {}, dayLists = {};
    homes.forEach(function (h) {
      var m = h.issued.slice(0, 7);
      permitted[m] = (permitted[m] || 0) + 1;
      if (h.days !== null) (dayLists[m] = dayLists[m] || []).push(h.days);
      if (h.stage === 'Finished' && h.completed) {
        var c = h.completed.slice(0, 7);
        finished[c] = (finished[c] || 0) + 1;
      }
    });
    var firstMonth = homes.reduce(function (m, h) { return !m || h.issued < m ? h.issued : m; }, '').slice(0, 7);
    var lastMonth = [last.slice(0, 7)].concat(Object.keys(finished)).sort().pop();
    var monthly = firstMonth ? monthList(firstMonth, lastMonth).map(function (m) {
      return { month: m, permitted: permitted[m] || 0, finished: finished[m] || 0, medianDays: dayLists[m] ? median(dayLists[m]) : null };
    }) : [];

    var st = {};
    homes.forEach(function (h) {
      st[h.street] = st[h.street] || { street: h.street, permitted: 0, finished: 0 };
      st[h.street].permitted++;
      if (h.stage === 'Finished') st[h.street].finished++;
    });
    var streets = Object.keys(st).map(function (k) { return st[k]; }).sort(function (a, b) {
      return b.permitted - a.permitted || (a.street < b.street ? -1 : 1);
    });

    var hasBuild = homes.length > 0 && !!homes[0].build;
    var pipeline = BUILD.map(function (label, i) {
      return { idx: i, label: label, n: hasBuild ? homes.filter(function (h) { return h.build.idx === i; }).length : 0 };
    });
    var active = hasBuild ? homes.filter(function (h) { return h.build.idx < 6; }) : [];

    return {
      hasBuild: hasBuild,
      pipeline: pipeline,
      started: active.filter(function (h) { return h.build.idx > 0; }).length,
      stalled: active.filter(function (h) { return h.build.stalled; }).length,
      notStarted: active.filter(function (h) { return h.build.notStarted; }).length,
      inFinals: active.filter(function (h) { return h.build.idx === 5; }).length,
      homes: homes.length,
      finished: done.length,
      pctPermitted: destroyed ? Math.round((1000 * homes.length) / destroyed) / 10 : null,
      pctFinished: destroyed ? Math.round((1000 * done.length) / destroyed) / 10 : null,
      recent30: homes.filter(function (h) { return ago(h) < 30; }).length,
      prior30: homes.filter(function (h) { var g = ago(h); return g >= 30 && g < 60; }).length,
      medianWait: rnd(median(homes.map(function (h) { return h.days; }))),
      wait90: rnd(waits(start90, last)),
      waitSummer2025: rnd(waits('2025-06-01', '2025-08-31')),
      medianBuild: rnd(median(done.filter(function (h) { return h.completed; }).map(function (h) { return dayNum(h.completed) - dayNum(h.issued); }))),
      medianSqft: rnd(median(homes.map(function (h) { return h.sqft; }))),
      medianValuation: rnd(median(homes.map(function (h) { return h.valuation; }))),
      medianPerSqft: rnd(median(homes.map(function (h) { return h.perSqft; }))),
      totalValuation: homes.reduce(function (t, h) { return t + (h.valuation || 0); }, 0),
      finalInspections: homes.filter(function (h) { return h.stage === 'Final inspections'; }).length,
      recent7: homes.filter(function (h) { return ago(h) < 7; }).length,
      finished30: done.filter(function (h) { return h.completed && dayNum(last) - dayNum(h.completed) < 30; }).length,
      withAdu: homes.filter(function (h) { return h.adu; }).length,
      streetCount: streets.length,
      latestPermit: last,
      monthly: monthly,
      streets: streets
    };
  }

  // Dated events for the activity feed, newest first: a permit issued, a home entering
  // final inspections, a home finished. `since` is an ISO date; earlier events are dropped.
  function activity(homes, since) {
    var out = [];
    homes.forEach(function (h) {
      if (h.issued && h.issued >= since) out.push({ date: h.issued, type: 'permit', home: h });
      if (h.build) {
        h.build.dates.forEach(function (d, k) {
          if (d && d >= since) out.push({ date: d, type: k === 0 ? 'ground' : k === 4 ? 'final' : 'build', step: k + 1, home: h });
        });
      } else if (h.stage === 'Final inspections' && h.statusDate && h.statusDate >= since) out.push({ date: h.statusDate, type: 'final', step: 5, home: h });
      if (h.stage === 'Finished' && h.completed && h.completed >= since) out.push({ date: h.completed, type: 'finished', home: h });
    });
    var order = { finished: 0, final: 1, build: 2, ground: 3, permit: 4 };
    out.sort(function (x, y) {
      if (x.date !== y.date) return x.date < y.date ? 1 : -1;
      if (x.type !== y.type) return order[x.type] - order[y.type];
      if (x.step !== y.step) return (y.step || 0) - (x.step || 0);
      return x.home.address < y.home.address ? -1 : 1;
    });
    return out;
  }

  // Compact record of what a visitor has already seen: address key -> stage.
  function stageOf(h) { return h.build ? h.build.label : h.stage; }
  function seenMap(homes) {
    var m = {};
    homes.forEach(function (h) { m[h.key] = stageOf(h); });
    return m;
  }
  // What changed against an earlier seenMap: brand-new homes and homes whose stage moved.
  function changes(prev, homes) {
    var added = [], moved = [];
    if (!prev) return { added: added, moved: moved };
    homes.forEach(function (h) {
      if (!Object.prototype.hasOwnProperty.call(prev, h.key)) added.push(h);
      else if (prev[h.key] !== stageOf(h) && (BUILD.indexOf(prev[h.key]) !== -1) === !!h.build) moved.push({ home: h, from: prev[h.key] });
    });
    return { added: added, moved: moved };
  }

  var SELECT = 'permit_nbr,primary_address,zip_code,use_desc,submitted_date,issue_date,status_desc,status_date,cofo_date,square_footage,valuation,lat,lon,apn,zone,hl,work_desc';

  var api = {
    SELECT: SELECT, FIRE_DATE: FIRE_DATE, ZIP: ZIP, TYPE_LABELS: TYPE_LABELS,
    normAddr: normAddr, streetOf: streetOf, titleCase: titleCase,
    fromSoda: fromSoda, fromSnapshot: fromSnapshot,
    buildHomes: buildHomes, stats: stats, median: median,
    BUILD: BUILD, PASSED: PASSED, NOT_A_VISIT: NOT_A_VISIT, STALLED_DAYS: STALLED_DAYS, NOT_STARTED_DAYS: NOT_STARTED_DAYS,
    INSPECTIONS: INSPECTIONS, inspectionQueries: inspectionQueries, progressFromRows: progressFromRows, permitKey: permitKey, stageOf: stageOf,
    activity: activity, seenMap: seenMap, changes: changes, addDays: addDays, eo1Of: eo1Of
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PPCore = api;
})(this);
