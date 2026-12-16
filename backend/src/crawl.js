// Daily crawl of every Culver's restaurant into D1 (schema: migrations/).
//
// A cron runs crawlNext() every minute: it reads the one restaurant checked
// longest ago, so all ~1,130 restaurants are covered once a day at a steady
// ~1 request/minute to culvers.com. Only new or changed forecast rows are
// written, which keeps D1 writes far under the free tier's 100k/day.
// Each run is a few ms of CPU and a handful of D1 queries.

import { fetchRestaurant, fetchRestaurantSlugs, todayAt, flavorKey, NotFoundError, WrongRestaurantError } from "@culversfod/core";

const HEADERS = { "User-Agent": "CulversFOD/1.0 (unofficial fan project; daily flavor calendar, ~1 request/minute)" };
const RECRAWL_AFTER_MS = 20 * 3600_000; // next check after a good crawl; spare minutes stay idle
const MIN_SITEMAP_RESTAURANTS = 500;    // a much shorter list means the sitemap changed, not the chain

const iso = d => d.toISOString();

// Syncs the restaurant list with culvers.com's sitemap. Restaurants that drop
// out are marked inactive (kept, with their history).
export async function refreshRestaurantList(db, { fetch = globalThis.fetch, now = new Date() } = {}) {
    const slugs = await fetchRestaurantSlugs({ fetch, headers: HEADERS });
    if (slugs.length < MIN_SITEMAP_RESTAURANTS) {
        throw new Error(`Sitemap listed only ${slugs.length} restaurants; not updating the list`);
    }
    const t = iso(now);
    await db.batch([
        db.prepare(`
            INSERT INTO restaurants (slug, first_listed_at, last_listed_at)
            SELECT value, ?1, ?1 FROM json_each(?2) WHERE true
            ON CONFLICT (slug) DO UPDATE SET last_listed_at = excluded.last_listed_at, active = 1
        `).bind(t, JSON.stringify(slugs)),
        db.prepare(`UPDATE restaurants SET active = 0 WHERE active = 1 AND last_listed_at < ?1`).bind(t),
    ]);
    return { listed: slugs.length };
}

// Crawls the restaurant due next, if any. Bootstraps the list on first run.
export async function crawlNext(db, { fetch = globalThis.fetch, now = new Date() } = {}) {
    // Never-crawled restaurants (NULL) sort first.
    const due = await db.prepare(`
        SELECT slug, consecutive_failures FROM restaurants
        WHERE active = 1 AND (next_crawl_at IS NULL OR next_crawl_at <= ?1)
        ORDER BY next_crawl_at LIMIT 1
    `).bind(iso(now)).first();
    if (due) return crawlRestaurant(db, due.slug, { fetch, now, failures: due.consecutive_failures });

    const { n } = await db.prepare(`SELECT COUNT(*) AS n FROM restaurants`).first();
    if (n === 0) return { bootstrap: await refreshRestaurantList(db, { fetch, now }) };
    return { idle: true };
}

// After the nth failure in a row, wait 2^(n-1) hours (1h, 2h, 4h ...), at most
// a day. A missing page waits a full day: it won't fix itself in an hour.
function retryDelay(failures, notFound) {
    return notFound ? RECRAWL_AFTER_MS : Math.min(2 ** (failures - 1) * 3600_000, RECRAWL_AFTER_MS);
}

export async function crawlRestaurant(db, slug, { fetch = globalThis.fetch, now = new Date(), failures = 0 } = {}) {
    const t = iso(now);
    let parsed;
    try {
        parsed = await fetchRestaurant(slug, { fetch, headers: HEADERS });
    } catch (err) {
        const notFound = err instanceof NotFoundError;
        const status = notFound ? "not_found"
            : err instanceof WrongRestaurantError ? `wrong_restaurant: ${err.message}`.slice(0, 200)
            : `error: ${err.message}`.slice(0, 200);
        const next = iso(new Date(now.getTime() + retryDelay(failures + 1, notFound)));
        await db.prepare(`
            UPDATE restaurants SET last_crawled_at = ?2, next_crawl_at = ?3, last_status = ?4,
                consecutive_failures = consecutive_failures + 1
            WHERE slug = ?1
        `).bind(slug, t, next, status).run();
        return { slug, ok: false, status };
    }

    const r = parsed.restaurant;
    // Only today onward: the page also carries stale past entries.
    const today = todayAt(r.utcOffset, now);
    const days = parsed.flavors.filter(f => f.date >= today);

    const { results: stored } = await db.prepare(`
        SELECT date, closed, flavor, flavor_key FROM flavor_days WHERE slug = ?1 AND date >= ?2
    `).bind(slug, today).all();
    const existing = new Map(stored.map(row => [row.date, row]));

    const upserts = [];
    const changes = [];
    const catalog = new Map();
    for (const f of days) {
        const row = {
            date: f.date,
            closed: f.closed ? 1 : 0,
            flavor: f.closed ? null : f.name,
            flavor_key: f.closed ? null : flavorKey(f.name),
            note: f.note ?? null,
        };
        if (row.flavor_key && !catalog.has(row.flavor_key)) {
            catalog.set(row.flavor_key, { flavor_key: row.flavor_key, name: f.name, slug: f.slug, description: f.description, image: f.image });
        }
        const old = existing.get(f.date);
        if (!old) {
            upserts.push(row);
        } else if (old.closed !== row.closed || old.flavor_key !== row.flavor_key) {
            // Spelling-only differences (same flavor_key) aren't changes.
            upserts.push(row);
            changes.push({ date: f.date, old_closed: old.closed, old_flavor: old.flavor, new_closed: row.closed, new_flavor: row.flavor });
        }
    }

    const statements = [
        db.prepare(`
            UPDATE restaurants SET
                name = ?2, full_name = ?3, street = ?4, city = ?5, state = ?6, zip = ?7, country = ?8,
                lat = ?9, lon = ?10, utc_offset = ?11,
                last_crawled_at = ?12, next_crawl_at = ?13, last_status = 'ok', consecutive_failures = 0
            WHERE slug = ?1
        `).bind(slug, r.name, r.fullName, r.address.street, r.address.city, r.address.state, r.address.zip,
            r.address.country, r.lat, r.lon, r.utcOffset, t, iso(new Date(now.getTime() + RECRAWL_AFTER_MS))),
    ];
    if (upserts.length) {
        statements.push(db.prepare(`
            INSERT INTO flavor_days (slug, date, closed, flavor, flavor_key, note, first_seen_at, updated_at)
            SELECT ?1, j.value ->> 'date', j.value ->> 'closed', j.value ->> 'flavor', j.value ->> 'flavor_key',
                   j.value ->> 'note', ?2, ?2
            FROM json_each(?3) AS j WHERE true
            ON CONFLICT (slug, date) DO UPDATE SET
                closed = excluded.closed, flavor = excluded.flavor, flavor_key = excluded.flavor_key,
                note = excluded.note, updated_at = excluded.updated_at
        `).bind(slug, t, JSON.stringify(upserts)));
    }
    if (changes.length) {
        statements.push(db.prepare(`
            INSERT INTO forecast_changes (slug, date, old_closed, old_flavor, new_closed, new_flavor, detected_at)
            SELECT ?1, j.value ->> 'date', j.value ->> 'old_closed', j.value ->> 'old_flavor',
                   j.value ->> 'new_closed', j.value ->> 'new_flavor', ?2
            FROM json_each(?3) AS j
        `).bind(slug, t, JSON.stringify(changes)));
    }
    if (catalog.size) {
        statements.push(db.prepare(`
            INSERT INTO flavors (flavor_key, name, slug, description, image, first_seen_at)
            SELECT j.value ->> 'flavor_key', j.value ->> 'name', j.value ->> 'slug', j.value ->> 'description',
                   j.value ->> 'image', ?1
            FROM json_each(?2) AS j WHERE true
            ON CONFLICT (flavor_key) DO NOTHING
        `).bind(t, JSON.stringify([...catalog.values()])));
    }
    await db.batch(statements);

    return { slug, ok: true, days: days.length, written: upserts.length, changed: changes.length };
}

// For the health check: how far behind the crawl is.
export async function crawlStatus(db, { now = new Date() } = {}) {
    return db.prepare(`
        SELECT
            COUNT(*) AS active,
            -- Newly listed restaurants get 48 hours before they count as behind.
            COALESCE(SUM(COALESCE(last_crawled_at, first_listed_at) < ?1), 0) AS stale,
            COALESCE(SUM(last_status IS NOT NULL AND last_status != 'ok'), 0) AS failing
        FROM restaurants WHERE active = 1
    `).bind(iso(new Date(now.getTime() - 48 * 3600_000))).first();
}
