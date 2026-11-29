# Pacific Palisades Rebuild Tracker

A one-page tracker for rebuilding in Pacific Palisades after the January 2025 fire: how many homes have a rebuild permit, how many are finished, how long permits take, which streets are furthest along, lot sales, and the City of LA permit process. Anyone can look up an address.

Built for real estate agents to use day to day:

- **Build stages.** Every home is placed at a construction stage (not started, foundation, framing, rough-in, insulation and drywall, final inspections, finished) from the city's inspection records, with its last inspection date and an estimated finish. Stalled builds and permits never acted on are listed separately.

- **Live.** The page re-checks the city's records every 5 minutes while it is open (and when you return to the tab) and updates itself when the city publishes. "Refresh now" forces a full reload.
- **What's new.** A feed of permits issued, homes entering final inspections and homes finished, for the latest 7, 30 or 90 days of records.
- **New since last visit.** Homes that appeared or changed stage since you last selected "Mark as seen" are flagged.
- **Homes and map.** Search, filter (stage, period, ADU, hillside), sort, and see the result on a map. Select a home for declared valuation, zone, rebuild path, parcel number and links to Google Maps, the LADBS record, the county assessor and Zillow.
- **Watchlist.** Star any address, or watch a whole street. Stored in the browser only; "Share watchlist" makes a link that opens the same list for someone else.
- **Alerts.** Browser notifications while the page is open, and an RSS feed (`/api/feed`, optionally narrowed to a watchlist) for feed readers, Slack, Outlook or a feed-to-email service.
- **Printed report.** "Print report" lays out the current list as a client handout with the agent's name, brokerage and logo.
- **Export.** Download the current list as CSV, copy a link to the current view, or copy a ready-made client update.

Concept project by Lerner Works. Not affiliated with the City of Los Angeles.

## How the data works

- **Permits are read live.** The page asks the LADBS open-data API (`data.lacity.org`, dataset `pi9x-tg5x`) from the visitor's browser. It shows the last answer at once, then asks the city for a one-row summary (count and newest dates); only if that changed does it pull the full list again. The city publishes in batches, so "live" means as fresh as the city's own data.
- **Fallback.** If the city's API doesn't answer within 15 seconds, the page loads `data/snapshot.json.gz` and says it's showing a saved copy. Every deploy rebuilds that copy from the city's API (`npm run build`).
- **Hand-entered figures** (other dashboards' totals, lot sales, the destroyed-homes count) live in `data/context.json`, each with its date and source link. Update them by editing that file.

### Counting rules (in `assets/core.js`)

- Permits whose work description includes "2025 WILDFIRE REBUILD", type New Building, use code 1, ZIP 90272.
- One home per address (addresses normalized). Dates come from the address's first permit; stage from its most advanced permit.
- Finished = certificate of occupancy issued. Wait = application to issue, only for applications filed on or after Jan 7, 2025.
- ADU-only addresses are counted separately, not as homes.
- Build stage: LADBS inspections dataset `9w5z-rg2h`, matched by permit number. A home sits at the furthest group in which it has an inspection passed fully, partly or conditionally (groups are in `INSPECTION_CLASS`). Stalled = started, then 120 days with no visit. Never started = 180 days with a permit and no inspection. Estimated finish = date the stage was reached plus the median time finished homes took from that stage; with few finished homes so far, these lean early.
- Declared valuation is the figure on the permit, not a price or build cost. Like-for-like (EO1) is read from the permit's work description.

## Files

```
index.html               page markup and the permit-process content
assets/core.js           counting logic, shared by the browser and Node
assets/app.js            live checks, feed, list, map, watchlist, export, charts
assets/styles.css        styles (light and dark)
data/snapshot.json       saved city records (readable copy)
data/snapshot.json.gz    the same, as the page loads it
data/context.json        hand-entered figures with sources
scripts/refresh-snapshot.mjs   pulls the saved copy (also the deploy build)
api/feed.js                    RSS feed of activity, a Vercel function
package.json                   build script only, no dependencies
vercel.json
robots.txt, sitemap.xml        for search engines; hold the site address
```

## Run locally

No dependencies to install and no build step to run locally. The map loads Leaflet 1.9.4 from cdnjs (with integrity hashes) and OpenStreetMap tiles at run time; if either fails, the rest of the page still works.

```
python3 -m http.server 8000     # then open http://localhost:8000
```

## Refresh the saved copy

```
node scripts/refresh-snapshot.mjs          # pulls from the city, rewrites both snapshot files
node scripts/refresh-snapshot.mjs --check  # prints the headline figures from the saved copy
```

## Deploy

Static files plus one build script. On Vercel, import the folder or repo with framework "Other"; it runs `npm run build`, which refreshes the saved copy. If the city's API is down during a deploy, the build keeps the existing copy and still succeeds.
