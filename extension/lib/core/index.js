// GENERATED from core/src by scripts/sync-core.mjs. Edit core/src, then run `npm run sync-core`.
// Shared Culver's Flavor of the Day logic.
//
// Plain ES module with no dependencies, so it runs unchanged in the browser
// extension, the Cloudflare Worker backend, Node (Discord bot) and the tray app.
// Everything that knows about culvers.com's page and API shapes lives here, so a
// site change is fixed in one place.

export const CULVERS_ORIGIN = "https://www.culvers.com";
export const IMAGE_ORIGIN = "https://cdn.culvers.com/menu-item-detail/";

// ---------- URLs ----------

export function restaurantUrl(slug, tab) {
    const url = `${CULVERS_ORIGIN}/restaurants/${encodeURIComponent(slug)}`;
    return tab ? `${url}?tab=${tab}` : url;
}

// search: { query } for a city/zip/address, or { lat, lon } for nearby.
export function locatorUrl(search, limit) {
    const params = new URLSearchParams();
    if (search.query != null && String(search.query).trim()) params.set("location", String(search.query).trim());
    else if (Number.isFinite(+search.lat) && Number.isFinite(+search.lon)) {
        params.set("lat", String(+search.lat));
        params.set("long", String(+search.lon));
    } else throw new Error("Search needs a query or lat/lon");
    if (limit) params.set("limit", String(limit));
    return `${CULVERS_ORIGIN}/api/locator/getLocations?${params}`;
}

// ---------- Names and keys ----------

// Accepts a slug, a restaurant URL, or a saved location object.
export function slugOf(loc) {
    const raw = typeof loc === "string" ? loc : (loc?.slug || loc?.url || "");
    return raw.replace(/^https?:\/\/(www\.)?culvers\.com\/restaurants\//i, "")
        .replace(/[?#].*$/, "").replace(/\/+$/, "");
}

// "OREO® Cookie Overload" and "Oreo cookie overload" should match.
export function flavorKey(name) {
    return String(name).normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[®™©�]/g, "")
        .replace(/&/g, "and").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

// Culver's marks days without a flavor with placeholder "flavors" whose names
// start with "z *": "z *Restaurant Closed Today", "z *Restaurant Coming Soon!",
// "z *Closed Today for Remodel!" ... All of them count as closed.
const PLACEHOLDER = /^\s*z\s*\*\s*/i;

export function isClosedFlavor(name, urlSlug) {
    const text = String(name || "");
    return urlSlug === "restaurant-closed" || PLACEHOLDER.test(text) || /restaurant\s+closed/i.test(text);
}

// The message in a placeholder worth showing ("Restaurant Coming Soon!"), or
// null for plain closures and real flavors.
export function placeholderNote(name) {
    const text = String(name || "");
    if (!PLACEHOLDER.test(text)) return null;
    const note = text.replace(PLACEHOLDER, "").trim();
    return /^restaurant\s+closed(\s+today)?\.?$/i.test(note) || !note ? null : note;
}

// How to describe a closed day: "Closed", "Closed: Merry Christmas!", or a
// notice that already says what's happening ("Restaurant Coming Soon!").
export function closedMessage(entry) {
    const note = entry?.note?.trim();
    if (!note) return "Closed";
    return /closed|coming soon|remodel|opening/i.test(note) ? note : `Closed: ${note}`;
}

function imageUrl(src) {
    if (!src) return null;
    return /^https?:\/\//.test(src) ? src : IMAGE_ORIGIN + src.replace(/^\/+/, "");
}

// ---------- Dates ----------

export function dateString(d) {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

// Today's date at a restaurant, from its UTC offset in hours (Culver's gives one).
// Without an offset, falls back to the caller's own local date.
export function todayAt(utcOffsetHours, now = new Date()) {
    if (!Number.isFinite(utcOffsetHours)) {
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    }
    return dateString(new Date(now.getTime() + utcOffsetHours * 3600_000));
}

export function addDays(date, days) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return dateString(d);
}

// ---------- Parsing ----------

function nextData(html) {
    const m = String(html).match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) throw new ParseError("No __NEXT_DATA__ on restaurant page");
    try {
        return JSON.parse(m[1]);
    } catch {
        throw new ParseError("Unreadable __NEXT_DATA__ on restaurant page");
    }
}

export class ParseError extends Error {
    constructor(message) { super(message); this.name = "ParseError"; }
}

function flavorEntry(date, name, urlSlug, description, image) {
    const closed = isClosedFlavor(name, urlSlug);
    const entry = {
        date,
        closed,
        name: closed ? null : String(name).trim(),
        slug: closed ? null : (urlSlug || null),
        description: closed ? null : (description || null),
        image: closed ? null : imageUrl(image),
    };
    const note = closed && placeholderNote(name);
    if (note) entry.note = note;
    return entry;
}

// Reads a restaurant page (culvers.com/restaurants/<slug>, any tab) into
// { restaurant, flavors }. flavors is every dated entry on the page, sorted,
// one per date: [{ date, closed, name, slug, description, image }].
export function parseRestaurantPage(html) {
    const custom = nextData(html)?.props?.pageProps?.page?.customData;
    const d = custom?.restaurantDetails;
    if (!d) throw new ParseError("No restaurant details on page");

    const byDate = new Map();
    // The calendar is the long list; details only has today and tomorrow, but is
    // the fresher of the two, so it wins on overlap.
    for (const f of custom.restaurantCalendar?.flavors || []) {
        const date = f?.onDate?.slice(0, 10);
        if (date && f?.title) byDate.set(date, flavorEntry(date, f.title, f.urlSlug, f.description, f.image?.src));
    }
    for (const f of d.flavors || []) {
        const date = f?.calendarDate?.slice(0, 10);
        if (date && f?.name) byDate.set(date, flavorEntry(date, f.name, f.urlSlug, f.description, f.image?.imagePath));
    }

    const holidays = new Map();
    for (const o of d.hoursOverrides || []) {
        if (o?.businessDate && o.allDayClosureFlag) holidays.set(o.businessDate.slice(0, 10), o.overrideExternalMessageText || o.overrideReasonText || "Closed");
    }
    for (const [date, note] of holidays) {
        const e = byDate.get(date) || flavorEntry(date, "Restaurant Closed", "restaurant-closed");
        byDate.set(date, { ...e, closed: true, name: null, slug: null, description: null, image: null, note });
    }

    const restaurant = {
        slug: d.urlSlug || null,
        name: [d.guestFacingLine1, d.guestFacingLine2].filter(Boolean).join(", ") || d.name || null,
        fullName: d.name || null,
        address: {
            street: d.streetAddress || null,
            city: d.city || null,
            state: d.state || null,
            zip: d.zip || null,
            country: d.country || null,
        },
        phone: d.telephone || null,
        lat: Number.isFinite(d.latitude) ? d.latitude : null,
        lon: Number.isFinite(d.longitude) ? d.longitude : null,
        utcOffset: Number.isFinite(d.timeZoneOffset) ? d.timeZoneOffset : null,
        isOpenNow: typeof d.isOpenNow === "boolean" ? d.isOpenNow : null,
        temporarilyClosed: !!d.isTemporaryClosed,
        url: d.urlSlug ? restaurantUrl(d.urlSlug) : null,
        orderUrl: d.onlineOrderUrl || null,
    };

    const flavors = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    // The calendar names its own restaurant; it can disagree with the details
    // (see fetchRestaurant).
    const calendarFor = custom.restaurantCalendar?.restaurant?.slug || null;
    return { restaurant, flavors, calendarFor };
}

// Reads a locator API response into a list of restaurants, nearest first, each
// with today's flavor when Culver's included it.
export function parseLocatorResponse(json) {
    if (!json?.isSuccessful && !json?.data) throw new ParseError("Locator request failed");
    return (json.data?.geofences || []).filter(g => g?.metadata?.slug).map(g => {
        const m = g.metadata;
        const [lon, lat] = g.geometryCenter?.coordinates || [];
        const today = m.flavorOfDayName ? flavorEntry(null, m.flavorOfDayName, null, m.flavorOfTheDayDescription, m.flavorOfDaySlug) : null;
        if (today) delete today.date;
        return {
            slug: m.slug,
            name: g.description || m.slug,
            address: {
                street: m.street || null,
                city: m.city || null,
                state: m.state || null,
                zip: m.postalCode || null,
            },
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
            utcOffset: Number.isFinite(m.utcOffset) ? m.utcOffset : null,
            temporarilyClosed: !!m.isTemporarilyClosed,
            url: restaurantUrl(m.slug),
            today,
        };
    });
}

// ---------- Fetching ----------
// Pass { fetch } to use a different fetch (tests, or the extension's background).

export class NotFoundError extends Error {
    constructor(message) { super(message); this.name = "NotFoundError"; }
}

// culvers.com's origin randomly (~1-3% of requests) renders another restaurant's
// page: a normal 200, no redirect, a CDN cache miss. Such a page is never trusted;
// it's retried right away, up to FETCH_ATTEMPTS tries in all, and if every one is
// wrong the error goes to the caller (the crawler backs off and retries later; the API returns an error).
export const FETCH_ATTEMPTS = 3;

export async function fetchRestaurant(slug, { fetch = globalThis.fetch, headers } = {}) {
    slug = slugOf(slug);
    if (!/^[a-z0-9_-]+$/i.test(slug)) throw new NotFoundError(`Bad restaurant slug: ${slug}`);
    for (let attempt = 1; ; attempt++) {
        try {
            return await fetchRestaurantOnce(slug, fetch, headers);
        } catch (err) {
            if (!(err instanceof WrongRestaurantError) || attempt >= FETCH_ATTEMPTS) throw err;
        }
    }
}

async function fetchRestaurantOnce(slug, fetch, headers) {
    const res = await fetch(restaurantUrl(slug, "upcoming"), { headers });
    if (res.status === 404) throw new NotFoundError(`No restaurant "${slug}"`);
    if (!res.ok) throw new Error(`culvers.com returned HTTP ${res.status}`);
    const parsed = parseRestaurantPage(await res.text());
    // Both the restaurant details and the flavor calendar must be for the
    // restaurant asked for: culvers.com has served correct details with another
    // restaurant's calendar. A redirect to a renamed restaurant's new URL is fine.
    const finalSlug = res.url ? slugOf(res.url).toLowerCase() : "";
    const ours = s => !s || s.toLowerCase() === slug.toLowerCase() || s.toLowerCase() === finalSlug;
    if (!ours(parsed.restaurant.slug)) {
        throw new WrongRestaurantError(`Asked culvers.com for "${slug}" but got the page for "${parsed.restaurant.slug}"`);
    }
    if (!ours(parsed.calendarFor)) {
        throw new WrongRestaurantError(`Asked culvers.com for "${slug}" but got the flavor calendar for "${parsed.calendarFor}"`);
    }
    return parsed;
}

export class WrongRestaurantError extends Error {
    constructor(message) { super(message); this.name = "WrongRestaurantError"; }
}

export async function searchRestaurants(search, { fetch = globalThis.fetch, headers, limit } = {}) {
    const res = await fetch(locatorUrl(search, limit), { headers });
    if (!res.ok) throw new Error(`Culver's locator returned HTTP ${res.status}`);
    return parseLocatorResponse(await res.json());
}

// Every restaurant slug listed in culvers.com's sitemap (about 1,100).
export function parseSitemapRestaurants(xml) {
    const slugs = new Set();
    for (const m of String(xml).matchAll(/<loc>\s*https?:\/\/(?:www\.)?culvers\.com\/restaurants\/([^<\s]+?)\/?\s*<\/loc>/gi)) {
        const slug = slugOf(m[1]);
        if (/^[a-z0-9_-]+$/i.test(slug)) slugs.add(slug.toLowerCase());
    }
    return [...slugs].sort();
}

export async function fetchRestaurantSlugs({ fetch = globalThis.fetch, headers } = {}) {
    const res = await fetch(`${CULVERS_ORIGIN}/sitemap.xml`, { headers });
    if (!res.ok) throw new Error(`culvers.com sitemap returned HTTP ${res.status}`);
    return parseSitemapRestaurants(await res.text());
}

// ---------- Views ----------

// Today's entry and the next `days` entries (today included) for a parsed page.
export function upcoming(parsed, { days = 30, now = new Date() } = {}) {
    const today = todayAt(parsed.restaurant.utcOffset, now);
    const end = addDays(today, days);
    const flavors = parsed.flavors.filter(f => f.date >= today && f.date < end);
    return { today, todayFlavor: flavors.find(f => f.date === today) || null, flavors };
}

// Entries whose flavor is one of `favorites` (names, matched loosely).
export function matchFavorites(flavors, favorites) {
    const wanted = new Set([...favorites].map(flavorKey));
    return flavors.filter(f => !f.closed && f.name && wanted.has(flavorKey(f.name)));
}
