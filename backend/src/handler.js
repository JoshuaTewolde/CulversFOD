// Request routing for the API, independent of Cloudflare so it can be tested in Node.
// Endpoints are the routes in handle() below.

import {
    fetchRestaurant, searchRestaurants, upcoming, matchFavorites, addDays, slugOf,
    NotFoundError, ParseError,
} from "@culversfod/core";
import { KNOWN_FLAVORS } from "@culversfod/core/flavors";
import { flavorCalendar } from "./ics.js";

const UPSTREAM_HEADERS = { "User-Agent": "CulversFOD/1.0 (unofficial fan project)" };
const RESTAURANT_TTL = 60 * 60;     // seconds; flavors are set days ahead, but closures happen
const SEARCH_TTL = 60 * 60;
const MAX_DAYS = 120;

const CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Max-Age": "86400",
};

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function json(body, { status = 200, maxAge = 300 } = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            ...CORS,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": status === 200 ? `public, max-age=${maxAge}` : "no-store",
        },
    });
}

// env: { fetch, cache, now } — cache is optional ({ get(key), put(key, value, ttl) }).
export async function handle(request, env = {}) {
    const fetch = env.fetch || globalThis.fetch;
    const now = env.now ? env.now() : new Date();
    const cached = async (key, ttl, produce) => {
        const hit = await env.cache?.get(key);
        if (hit !== undefined && hit !== null) return hit;
        const value = await produce();
        await env.cache?.put(key, value, ttl);
        return value;
    };
    const restaurant = slug => cached(`restaurant:${slug}`, RESTAURANT_TTL,
        () => fetchRestaurant(slug, { fetch, headers: UPSTREAM_HEADERS }));

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed" }, { status: 405 });

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    let m;

    try {
        if (path === "/" || path === "/v1") {
            return json({
                name: "Culver's FOD API",
                note: "Unofficial fan project, not affiliated with Culver's.",
                endpoints: ["/v1/search?q=", "/v1/search?lat=&lon=", "/v1/restaurants/{slug}", "/v1/restaurants/{slug}/calendar.ics", "/v1/flavors"],
            }, { maxAge: 3600 });
        }

        if (path === "/v1/flavors") return json({ flavors: KNOWN_FLAVORS }, { maxAge: 86400 });

        if (path === "/v1/search") {
            const q = url.searchParams.get("q")?.trim();
            const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "10", 10) || 10, 1), 25);
            let search;
            if (q) {
                if (q.length > 100) throw new HttpError(400, "Query too long");
                search = { query: q.toLowerCase() };
            } else {
                const lat = parseFloat(url.searchParams.get("lat"));
                const lon = parseFloat(url.searchParams.get("lon"));
                if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new HttpError(400, "Give q, or lat and lon");
                // About 1 km: plenty for "nearby", and coordinates aren't kept precisely.
                search = { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 };
            }
            const key = `search:${search.query ?? `${search.lat},${search.lon}`}:${limit}`;
            const results = await cached(key, SEARCH_TTL, () => searchRestaurants(search, { fetch, headers: UPSTREAM_HEADERS, limit }));
            return json({ results }, { maxAge: 900 });
        }

        if ((m = path.match(/^\/v1\/restaurants\/([a-z0-9_-]+)$/i))) {
            const days = Math.min(Math.max(parseInt(url.searchParams.get("days") || "30", 10) || 30, 1), MAX_DAYS);
            const parsed = await restaurant(slugOf(m[1]).toLowerCase());
            const view = upcoming(parsed, { days, now });
            return json({ restaurant: parsed.restaurant, today: view.today, todayFlavor: view.todayFlavor, flavors: view.flavors }, { maxAge: 900 });
        }

        if ((m = path.match(/^\/v1\/restaurants\/([a-z0-9_-]+)\/calendar\.ics$/i))) {
            const parsed = await restaurant(slugOf(m[1]).toLowerCase());
            const { today } = upcoming(parsed, { now, days: 1 });
            // A week of history keeps recent days visible in calendar apps.
            let flavors = parsed.flavors.filter(f => f.date >= addDays(today, -7));
            const favorites = url.searchParams.get("favorites")?.split(",").map(s => s.trim()).filter(Boolean);
            if (favorites?.length) flavors = matchFavorites(flavors, favorites);
            else if (url.searchParams.get("closed") === "0") flavors = flavors.filter(f => !f.closed);
            const name = favorites?.length ? `Culver's favorites – ${parsed.restaurant.name}` : undefined;
            return new Response(flavorCalendar(parsed.restaurant, flavors, { name, now }), {
                headers: {
                    ...CORS,
                    "Content-Type": "text/calendar; charset=utf-8",
                    "Content-Disposition": `inline; filename="culvers-${parsed.restaurant.slug}.ics"`,
                    "Cache-Control": "public, max-age=3600",
                },
            });
        }

        throw new HttpError(404, "Not found");
    } catch (err) {
        if (err instanceof HttpError) return json({ error: err.message }, { status: err.status });
        if (err instanceof NotFoundError) return json({ error: err.message }, { status: 404 });
        if (err instanceof ParseError) {
            console.error("Culver's page format changed?", err.message);
            return json({ error: "Couldn't read Culver's data" }, { status: 502 });
        }
        console.error(err);
        return json({ error: "Upstream request failed" }, { status: 502 });
    }
}
