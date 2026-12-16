import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { crawlNext, crawlRestaurant, refreshRestaurantList, crawlStatus } from "../src/crawl.js";

// Minimal D1 look-alike over Node's built-in SQLite, with the real migrations.
function testDb() {
    const sqlite = new DatabaseSync(":memory:");
    const dir = new URL("../migrations/", import.meta.url);
    for (const f of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(new URL(f, dir), "utf8"));
    // D1 binds ?1, ?2 ... positionally; node:sqlite wants them as { 1: ..., 2: ... }.
    const params = args => [Object.fromEntries(args.map((v, i) => [i + 1, v]))];
    const stmt = (sql, args = []) => ({
        bind: (...a) => stmt(sql, a),
        first: async () => sqlite.prepare(sql).get(...params(args)) ?? null,
        all: async () => ({ results: sqlite.prepare(sql).all(...params(args)) }),
        run: async () => sqlite.prepare(sql).run(...params(args)),
        exec: () => sqlite.prepare(sql).run(...params(args)),
    });
    return {
        sqlite,
        prepare: sql => stmt(sql),
        async batch(statements) {
            sqlite.exec("BEGIN");
            try { for (const s of statements) s.exec(); sqlite.exec("COMMIT"); }
            catch (err) { sqlite.exec("ROLLBACK"); throw err; }
        },
        rows: sql => sqlite.prepare(sql).all(),
    };
}

function page(slug, calendar, overrides = []) {
    const data = { props: { pageProps: { page: { customData: {
        restaurantDetails: {
            urlSlug: slug, name: `Culver's of ${slug}`, guestFacingLine1: "Main St", guestFacingLine2: "Town, WI",
            city: "Town", state: "WI", zip: "53000", country: "US", latitude: 43, longitude: -89, timeZoneOffset: -6,
            hoursOverrides: overrides, flavors: [],
        },
        restaurantCalendar: {
            flavors: Object.entries(calendar).map(([date, title]) => ({
                onDate: `${date}T00:00:00`, title, urlSlug: title.toLowerCase().replace(/\W+/g, "-"),
                description: `${title} custard.`, image: { src: `${title}.png` },
            })),
        },
    } } } } };
    return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
}

// A fake culvers.com: a sitemap plus restaurant pages that tests can change.
function site(pages) {
    const calls = [];
    return {
        calls,
        pages,
        listed: Object.keys(pages),
        fetch: async url => {
            calls.push(url);
            if (url.endsWith("/sitemap.xml")) {
                const many = Array.from({ length: 600 }, (_, i) => `filler-${String(i).padStart(3, "0")}`);
                const slugs = [...site.current.listed, ...(site.current.padSitemap ? many : [])];
                return new Response(`<urlset>${slugs.map(s => `<url><loc>https://www.culvers.com/restaurants/${s}</loc></url>`).join("")}</urlset>`);
            }
            const slug = url.match(/restaurants\/([^?]+)/)[1];
            return pages[slug] ? new Response(pages[slug]) : new Response("no", { status: 404 });
        },
    };
}

// 18:00 UTC = noon at UTC-6, on Dec 15.
const DAY1 = new Date("2026-12-15T18:00:00Z");
const hoursLater = (d, h) => new Date(d.getTime() + h * 3600_000);

function setup(pages) {
    const db = testDb();
    const s = site(pages);
    site.current = s;
    s.padSitemap = true; // real sitemaps list 1,100+; short lists are rejected
    return { db, s };
}

test("bootstraps the restaurant list, then crawls one restaurant per run", async () => {
    const { db, s } = setup({
        "aaa": page("aaa", { "2026-12-14": "Turtle", "2026-12-15": "Georgia Peach", "2026-12-16": "OREO® Cookie Cheesecake" }),
    });

    const boot = await crawlNext(db, { fetch: s.fetch, now: DAY1 });
    assert.equal(boot.bootstrap.listed, 601);

    const first = await crawlNext(db, { fetch: s.fetch, now: DAY1 });
    assert.deepEqual(first, { slug: "aaa", ok: true, days: 2, written: 2, changed: 0 });

    // Past dates on the page are ignored.
    assert.deepEqual(db.rows("SELECT date, flavor, flavor_key FROM flavor_days ORDER BY date").map(r => ({ ...r })), [
        { date: "2026-12-15", flavor: "Georgia Peach", flavor_key: "georgiapeach" },
        { date: "2026-12-16", flavor: "OREO® Cookie Cheesecake", flavor_key: "oreocookiecheesecake" },
    ]);
    const r = db.rows("SELECT * FROM restaurants WHERE slug = 'aaa'")[0];
    assert.equal(r.name, "Main St, Town, WI");
    assert.equal(r.utc_offset, -6);
    assert.equal(r.last_status, "ok");
    assert.equal(db.rows("SELECT COUNT(*) AS n FROM flavors")[0].n, 2);

    // The next run moves on to another restaurant (a filler that 404s).
    const second = await crawlNext(db, { fetch: s.fetch, now: hoursLater(DAY1, 0.02) });
    assert.equal(second.slug, "filler-000");
    assert.equal(second.ok, false);
    assert.equal(second.status, "not_found");
});

test("records forecast changes, ignores spelling-only differences", async () => {
    const { db, s } = setup({ "aaa": page("aaa", { "2026-12-15": "Turtle", "2026-12-16": "Mint Explosion", "2026-12-17": "Butter Pecan" }) });
    await refreshRestaurantList(db, { fetch: s.fetch, now: DAY1 });
    await crawlRestaurant(db, "aaa", { fetch: s.fetch, now: DAY1 });

    s.pages.aaa = page("aaa",
        { "2026-12-15": "turtle", "2026-12-16": "Caramel Cashew", "2026-12-17": "Butter Pecan", "2026-12-18": "Turtle Dove" },
        [{ businessDate: "2026-12-17", allDayClosureFlag: true, overrideExternalMessageText: "Closed for a snow day" }]);
    const result = await crawlRestaurant(db, "aaa", { fetch: s.fetch, now: hoursLater(DAY1, 21) });
    // Dec 15 is past by now (21h later is Dec 16 at the restaurant).
    assert.deepEqual(result, { slug: "aaa", ok: true, days: 3, written: 3, changed: 2 });

    const changes = db.rows("SELECT date, old_flavor, new_flavor, old_closed, new_closed FROM forecast_changes ORDER BY date").map(r => ({ ...r }));
    assert.deepEqual(changes, [
        { date: "2026-12-16", old_flavor: "Mint Explosion", new_flavor: "Caramel Cashew", old_closed: 0, new_closed: 0 },
        { date: "2026-12-17", old_flavor: "Butter Pecan", new_flavor: null, old_closed: 0, new_closed: 1 },
    ]);
    const dec17 = db.rows("SELECT * FROM flavor_days WHERE date = '2026-12-17'")[0];
    assert.equal(dec17.closed, 1);
    assert.equal(dec17.note, "Closed for a snow day");
    assert.equal(dec17.first_seen_at, DAY1.toISOString(), "first_seen_at survives updates");

    // Same page again: nothing written.
    const again = await crawlRestaurant(db, "aaa", { fetch: s.fetch, now: hoursLater(DAY1, 42) });
    assert.equal(again.written, 0);
});

test("waits ~a day before re-crawling, then idles", async () => {
    const { db, s } = setup({ "aaa": page("aaa", { "2026-12-15": "Turtle" }) });
    s.padSitemap = true;
    await refreshRestaurantList(db, { fetch: s.fetch, now: DAY1 });
    db.sqlite.exec("DELETE FROM restaurants WHERE slug != 'aaa'");
    await crawlNext(db, { fetch: s.fetch, now: DAY1 });
    assert.deepEqual(await crawlNext(db, { fetch: s.fetch, now: hoursLater(DAY1, 1) }), { idle: true });
    assert.equal((await crawlNext(db, { fetch: s.fetch, now: hoursLater(DAY1, 21) })).slug, "aaa");
});

test("restaurants that leave the sitemap become inactive; short sitemaps are rejected", async () => {
    const { db, s } = setup({ "aaa": page("aaa", {}), "bbb": page("bbb", {}) });
    await refreshRestaurantList(db, { fetch: s.fetch, now: DAY1 });
    s.listed = ["aaa"];
    await refreshRestaurantList(db, { fetch: s.fetch, now: hoursLater(DAY1, 168) });
    assert.deepEqual(db.rows("SELECT slug, active FROM restaurants WHERE slug IN ('aaa','bbb') ORDER BY slug").map(r => ({ ...r })),
        [{ slug: "aaa", active: 1 }, { slug: "bbb", active: 0 }]);

    s.padSitemap = false;
    await assert.rejects(refreshRestaurantList(db, { fetch: s.fetch, now: hoursLater(DAY1, 336) }), /only 1 restaurants/);
});

test("crawlStatus counts stale and failing restaurants", async () => {
    const { db, s } = setup({ "aaa": page("aaa", { "2026-12-15": "Turtle" }) });
    await refreshRestaurantList(db, { fetch: s.fetch, now: DAY1 });
    await crawlRestaurant(db, "aaa", { fetch: s.fetch, now: DAY1 });
    await crawlRestaurant(db, "filler-000", { fetch: s.fetch, now: DAY1 });

    const fresh = await crawlStatus(db, { now: hoursLater(DAY1, 1) });
    assert.equal(fresh.active, 601);
    assert.equal(fresh.stale, 0, "never-crawled restaurants get a grace period");
    assert.equal(fresh.failing, 1);

    const later = await crawlStatus(db, { now: hoursLater(DAY1, 49) });
    assert.equal(later.stale, 601);
});

test("another restaurant's page is rejected, then retried after 1h, 2h ...", async () => {
    const { db, s } = setup({ "aaa": page("west-baraboo", { "2026-12-15": "Turtle" }) });
    await refreshRestaurantList(db, { fetch: s.fetch, now: DAY1 });
    db.sqlite.exec("DELETE FROM restaurants WHERE slug != 'aaa'");

    const first = await crawlNext(db, { fetch: s.fetch, now: DAY1 });
    assert.equal(first.ok, false);
    assert.match(first.status, /^wrong_restaurant: .*west-baraboo/);
    assert.equal(db.rows("SELECT COUNT(*) AS n FROM flavor_days")[0].n, 0, "nothing stored from the wrong page");
    const next1 = db.rows("SELECT next_crawl_at FROM restaurants")[0].next_crawl_at;
    assert.equal(next1, hoursLater(DAY1, 1).toISOString());

    assert.deepEqual(await crawlNext(db, { fetch: s.fetch, now: hoursLater(DAY1, 0.5) }), { idle: true });
    await crawlNext(db, { fetch: s.fetch, now: hoursLater(DAY1, 1) });
    assert.equal(db.rows("SELECT next_crawl_at FROM restaurants")[0].next_crawl_at, hoursLater(DAY1, 3).toISOString());

    // Fixed upstream: next try succeeds and the backoff resets.
    s.pages.aaa = page("aaa", { "2026-12-15": "Turtle" });
    const ok = await crawlNext(db, { fetch: s.fetch, now: hoursLater(DAY1, 3) });
    assert.equal(ok.ok, true);
    const r = db.rows("SELECT consecutive_failures, next_crawl_at FROM restaurants")[0];
    assert.equal(r.consecutive_failures, 0);
    assert.equal(r.next_crawl_at, hoursLater(DAY1, 23).toISOString());
});
