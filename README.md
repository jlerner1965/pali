# Pacific Palisades Rebuild Tracker

A one-page tracker for rebuilding in Pacific Palisades after the January 2025 fire: how many homes have a rebuild permit, how many are finished, how long permits take, which streets are furthest along, lot sales, and the City of LA permit process. Anyone can look up an address.

Built for real estate agents to use day to day:

- **Live.** The page re-checks the city's records every 5 minutes while it is open (and when you return to the tab) and updates itself when the city publishes. "Refresh now" forces a full reload.
- **What's new.** A feed of permits issued, homes entering final inspections and homes finished, for the latest 7, 30 or 90 days of records.
- **New since last visit.** Homes that appeared or changed stage since you last selected "Mark as seen" are flagged.
- **Homes and map.** Search, filter (stage, period, ADU, hillside), sort, and see the result on a map. Select a home for declared valuation, zone, rebuild path, parcel number and links to Google Maps, the LADBS record, the county assessor and Zillow.
- **Watchlist.** Star any address to follow it. Stored in the browser only.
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
package.json                   build script only, no dependencies
vercel.json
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
