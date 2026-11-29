// Activity feed (RSS) for the tracker: permits issued, construction milestones, finished homes.
//   /api/feed                         everything in Pacific Palisades
//   /api/feed?w=KEY~KEY~street:Name   only these addresses and streets (the page builds this link)
// Built on request from the city's open data, using the same counting rules as the page.
const C = require('../assets/core.js');

const PERMITS = 'https://data.lacity.org/resource/pi9x-tg5x.json';
const DAYS = 60;
const MAX_ITEMS = 150;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function url(base, params) {
  return base + '?' + Object.entries(params)
    .map(([k, v]) => encodeURIComponent(k).replace('%24', '$') + '=' + encodeURIComponent(v))
    .join('&');
}
async function get(base, params) {
  const r = await fetch(url(base, params), { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('City API answered ' + r.status);
  return r.json();
}
function xml(s) {
  return String(s == null ? '' : s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
}
function fdate(iso) { const p = iso.split('-'); return MONTHS[+p[1] - 1] + ' ' + +p[2] + ', ' + p[0]; }
function num(n) { return Number(n).toLocaleString('en-US'); }

function headline(e) {
  const a = e.home.address;
  if (e.type === 'permit') return 'Permit issued: ' + a;
  if (e.type === 'ground') return 'Broke ground: ' + a;
  if (e.type === 'final') return 'Final inspections: ' + a;
  if (e.type === 'finished') return 'Finished: ' + a;
  return C.BUILD[e.step] + ': ' + a;
}
function summary(e) {
  const h = e.home, bits = [];
  if (e.type === 'permit') bits.push('The city issued a new-home rebuild permit on ' + fdate(e.date) + '.');
  else if (e.type === 'finished') bits.push('The city issued a certificate of occupancy on ' + fdate(e.date) + '.');
  else bits.push('First passed inspection at this stage on ' + fdate(e.date) + '.');
  if (h.sqft) bits.push(num(h.sqft) + ' sq ft.');
  if (h.valuation) bits.push('Declared construction valuation $' + num(h.valuation) + '.');
  if (e.type !== 'permit') bits.push('Permit issued ' + fdate(h.issued) + '.');
  bits.push('Permit ' + h.permit + '.');
  return bits.join(' ');
}

module.exports = async (req, res) => {
  try {
    const origin = 'https://' + (req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
    const q = new URL(req.url, origin).searchParams;
    const want = (q.get('w') || '').split('~').map((k) => k.trim().slice(0, 80)).filter(Boolean).slice(0, 80);

    const recs = await get(PERMITS, { $select: C.SELECT, $limit: '50000', permit_type: 'Bldg-New', use_code: '1', zip_code: C.ZIP, $q: 'WILDFIRE' });
    if (!Array.isArray(recs) || recs.length < 1000) throw new Error('Unexpectedly short answer from the city');
    const records = recs.map(C.fromSoda);

    let progress;
    try {
      const batches = C.inspectionQueries(records.filter((r) => r.use === 'SFH').map((r) => r.permit));
      const got = await Promise.all(batches.map((b) => Promise.all([get(C.INSPECTIONS, b.pass), get(C.INSPECTIONS, b.last)])));
      progress = C.progressFromRows(got.flatMap((g) => g[0]), got.flatMap((g) => g[1]));
    } catch (err) {
      progress = undefined; // permits and finished homes still go out without construction milestones
    }

    const homes = C.buildHomes(records, progress).homes;
    const end = homes.reduce((m, h) => {
      const d = h.build && h.build.last > h.issued ? h.build.last : h.issued;
      return d > m ? d : m;
    }, '');
    const keep = want.length ? new Set(want) : null;
    const events = C.activity(homes, C.addDays(end, -(DAYS - 1)))
      .filter((e) => !keep || keep.has(e.home.key) || keep.has('street:' + e.home.street))
      .slice(0, MAX_ITEMS);

    const title = 'Palisades rebuilds' + (keep ? ': watchlist' : '');
    const items = events.map((e) => {
      const link = origin + '/?q=' + encodeURIComponent(e.home.address);
      return '<item><title>' + xml(headline(e)) + '</title><link>' + xml(link) + '</link>' +
        '<guid isPermaLink="false">' + xml(e.home.key + '|' + e.type + (e.step || '') + '|' + e.date) + '</guid>' +
        '<pubDate>' + new Date(e.date + 'T12:00:00-08:00').toUTCString() + '</pubDate>' +
        '<description>' + xml(summary(e)) + '</description></item>';
    });
    const body = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>' +
      '<title>' + xml(title) + '</title><link>' + xml(origin + '/') + '</link>' +
      '<description>' + xml('Rebuild permits, construction milestones and finished homes in Pacific Palisades, from City of LA permit and inspection records. Independent project, not affiliated with the City of Los Angeles.') + '</description>' +
      '<language>en-us</language><ttl>60</ttl>' + items.join('') + '</channel></rss>\n';

    res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=21600');
    res.statusCode = 200;
    res.end(body);
  } catch (err) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 502;
    res.end('The feed could not be built right now. Try again in a few minutes.');
  }
};
