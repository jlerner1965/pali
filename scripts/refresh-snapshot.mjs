#!/usr/bin/env node
// Pulls the latest Pacific Palisades wildfire-rebuild permits from LADBS open data and
// rewrites data/snapshot.json and data/snapshot.json.gz. The page reads the city's API
// live; the .gz copy is only its fallback when that API doesn't answer.
//
//   node scripts/refresh-snapshot.mjs          pull, write, print the headline figures
//   node scripts/refresh-snapshot.mjs --check  print the figures from the saved snapshot
//   node scripts/refresh-snapshot.mjs --soft   as the deploy build runs it: if the city's API
//                                              fails, keep any existing snapshot and carry on
//
// Node 18+ (uses built-in fetch). No dependencies.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const C = require(join(root, 'assets/core.js'));
const API = 'https://data.lacity.org/resource/pi9x-tg5x.json';
const SNAP = join(root, 'data/snapshot.json');
const FIELDS = ['permit', 'address', 'zip', 'use', 'submitted', 'issued', 'status', 'cofo', 'sqft', 'valuation', 'lat', 'lon', 'statusDate', 'apn', 'zone', 'hillside', 'eo1'];

function sodaUrl(params, base) {
  return (base || API) + '?' + Object.entries(params)
    .map(([k, v]) => encodeURIComponent(k).replace('%24', '$') + '=' + encodeURIComponent(v))
    .join('&');
}
async function get(params, base) {
  const u = sodaUrl(params, base);
  const r = await fetch(u);
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${u}`);
  return r.json();
}

async function pull() {
  const where = { zip_code: C.ZIP, $q: 'WILDFIRE' };
  const [recs, types, tot] = await Promise.all([
    get({
      $select: C.SELECT,
      permit_type: 'Bldg-New', use_code: '1', $limit: '50000', ...where,
    }),
    get({ $select: 'permit_type,count(*) as n', $group: 'permit_type', ...where }),
    get({ $select: 'count(*) as n,count(distinct primary_address) as a', ...where }),
  ]);
  if (!Array.isArray(recs) || recs.length < 1000) {
    throw new Error(`Only ${recs.length} records came back, so the snapshot was left alone.`);
  }
  const records = recs
    .map(C.fromSoda)
    .filter((r) => r.use !== 'OTHER')
    .map((r) => [r.permit, r.address, r.zip, r.use === 'ADU' ? 'A' : 'S', r.submitted, r.issued, r.status, r.cofo, r.sqft == null ? '' : String(r.sqft),
      r.valuation == null ? '' : String(r.valuation), r.lat == null ? '' : String(r.lat), r.lon == null ? '' : String(r.lon),
      r.statusDate, r.apn, r.zone, r.hillside ? 1 : 0, r.eo1])
    .sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : 1));
  // Construction stage per permit, from the city's inspection records. Homes only, not ADUs.
  let progress = null;
  try {
    const batches = C.inspectionQueries(records.filter((r) => r[3] === 'S').map((r) => r[0]));
    const got = await Promise.all(batches.map((b) => Promise.all([get(b.pass, C.INSPECTIONS), get(b.last, C.INSPECTIONS)])));
    progress = C.progressFromRows(got.flatMap((g) => g[0]), got.flatMap((g) => g[1]));
  } catch (err) {
    console.warn(`Inspection records not pulled (${err.message}); the snapshot has no construction stages.`);
  }
  return {
    progress,
    pulled: new Date().toISOString().slice(0, 10),
    source: 'LADBS Building Permits Issued from 2020 to Present (data.lacity.org pi9x-tg5x)',
    fields: FIELDS,
    records,
    types: types
      .map((t) => ({ label: C.TYPE_LABELS[t.permit_type] || t.permit_type, n: +t.n }))
      .sort((a, b) => b.n - a.n),
    totals: { permits: +tot[0].n, addresses: +tot[0].a },
  };
}

function report(snap) {
  const ctx = JSON.parse(readFileSync(join(root, 'data/context.json'), 'utf8'));
  const built = C.buildHomes(snap.records.map(C.fromSnapshot), snap.progress || undefined);
  const s = C.stats(built.homes, ctx.destroyed && ctx.destroyed.value);
  console.log(`Snapshot pulled ${snap.pulled}: ${snap.records.length} records`);
  console.log(`Homes with a rebuild permit  ${s.homes} (${s.pctPermitted}% of destroyed)`);
  console.log(`Finished                     ${s.finished} (${s.pctFinished}%)`);
  console.log(`Permits last 30 / prior 30   ${s.recent30} / ${s.prior30}`);
  console.log(`Median wait (all / 90 days)  ${s.medianWait} / ${s.wait90} days`);
  console.log(`Median declared valuation    $${s.medianValuation} ($${s.medianPerSqft}/sq ft)`);
  console.log(`In final inspections         ${s.finalInspections}`);
  if (s.hasBuild) {
    console.log(`Build stages                 ${s.pipeline.map((p) => `${p.label} ${p.n}`).join(' · ')}`);
    console.log(`Stalled / never started      ${s.stalled} / ${s.notStarted}`);
    console.log(`Days to finish after stage   ${built.pace.remaining.join(' / ')} (samples ${built.pace.samples.join(' / ')})`);
  }
  console.log(`ADU-only addresses           ${built.aduOnly}`);
  console.log(`Newest permit                ${s.latestPermit}`);
}

if (process.argv.includes('--check')) {
  report(JSON.parse(readFileSync(SNAP, 'utf8')));
} else {
  try {
    const snap = await pull();
    const json = JSON.stringify(snap);
    writeFileSync(SNAP, json);
    writeFileSync(SNAP + '.gz', gzipSync(json, { level: 9 }));
    report(snap);
  } catch (err) {
    if (!process.argv.includes('--soft')) throw err;
    console.warn(`Snapshot not refreshed (${err.message}). The page still reads the city's API live.`);
  }
}
