# Culver's FOD API

Cloudflare Worker in front of culvers.com. Read-only, no keys, CORS open (`*`).
Every app that can't run `core/` directly (Android, calendar apps) uses this.
Nothing about requests is stored; nearby-search coordinates are rounded to ~1 km.

Run locally: `npm run dev -w backend` → http://localhost:8787

## Endpoints

### `GET /v1/search?q={city, zip or address}` · `GET /v1/search?lat={lat}&lon={lon}`
Optional `limit` (1–25, default 10). Nearest first.
```json
{ "results": [{
    "slug": "madison-northport", "name": "Madison, WI - Northport Dr",
    "address": { "street": "...", "city": "Madison", "state": "WI", "zip": "53704" },
    "lat": 43.13, "lon": -89.37, "utcOffset": -6, "temporarilyClosed": false,
    "url": "https://www.culvers.com/restaurants/madison-northport",
    "today": { "closed": false, "name": "Caramel Peanut Buttercup", "slug": null, "description": "...", "image": "https://cdn.culvers.com/..." }
}]}
```

### `GET /v1/restaurants/{slug}?days={1–120, default 30}`
`today` is the date **at the restaurant**. Each flavor entry: `date`, `closed`,
`name`, `slug`, `description`, `image`, plus `note` on holiday closures.
Closed days have `closed: true` and `name: null`.
```json
{ "restaurant": { "slug", "name", "fullName", "address", "phone", "lat", "lon",
                  "utcOffset", "isOpenNow", "temporarilyClosed", "url", "orderUrl" },
  "today": "2026-12-15",
  "todayFlavor": { "date": "2026-12-15", "closed": false, "name": "Georgia Peach", ... },
  "flavors": [ ... ] }
```

### `GET /v1/restaurants/{slug}/calendar.ics`
Subscribable iCalendar feed: one all-day event per day, the past week onward.
- `?favorites=Turtle,Georgia Peach`: only those flavors (names matched loosely).
- `?closed=0`: leave out closed days.

### `GET /v1/flavors`
`{ "flavors": ["Andes Mint Avalanche", ...] }`: known flavors, for pickers.

## Errors
`{ "error": "..." }` with 400 (bad input), 404 (unknown restaurant or path),
or 502 (culvers.com failed or changed format; check `npm run smoke -w core`).

## Caching
Restaurant pages and searches are cached for 1 hour in Cloudflare's edge cache.
The edge cache only works on a custom domain, not `*.workers.dev`.
