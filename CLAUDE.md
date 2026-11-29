# Notes for Claude Code

Static site with no installed dependencies (the map loads Leaflet from cdnjs at run time, pinned with integrity hashes in `assets/app.js`). The only build step is `npm run build`, which refreshes the saved snapshot from the city's API. Keep it that way unless asked.

- `assets/core.js` holds the counting rules and runs in both the browser and Node. After changing it, run `node scripts/refresh-snapshot.mjs --check` and confirm the figures still match what the live page shows.
- Every number on the page comes from either the live LADBS API, `data/snapshot.json(.gz)`, or `data/context.json`. Don't hard-code figures in `index.html` except as the loading placeholders, which `app.js` overwrites.
- Anything in `data/context.json` needs a date and a source URL.
- When refreshing the snapshot, commit both `snapshot.json` and `snapshot.json.gz`.
- `app.js` keeps everything in one `state` object and every `draw*` function can run again at any time, because the page re-renders itself when the city's data changes. Attach event listeners in `wire()` only.
- The snapshot row format is positional (`FIELDS` in the refresh script, `fromSnapshot` in `core.js`). Add new fields at the end.
- The watchlist, "seen" marker and cached records live in the visitor's localStorage. Nothing is sent anywhere except the city's API, cdnjs and OpenStreetMap tiles.
- Stage wording matters: stages, "stalled" and "never started" are readings of public inspection records. Don't word them as claims about an owner's intentions (no "likely to sell").
- `api/feed.js` is the only server code. It requires `assets/core.js`, so keep `core.js` free of browser-only APIs.
- Test at 390px and 1280px wide. The address table turns into stacked cards under 640px.
- The site address appears in `index.html` (canonical, `og:url`, JSON-LD), `robots.txt` and `sitemap.xml`. Change all of them together if the domain changes.
- The footer must keep saying this is an independent concept project, not affiliated with the City of Los Angeles.
