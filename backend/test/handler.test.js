import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../src/handler.js";

function page(customData) {
    const json = JSON.stringify({ props: { pageProps: { page: { customData } } } });
    return `<script id="__NEXT_DATA__" type="application/json">${json}</script>`;
}

const PAGE = page({
    restaurantDetails: {
        name: "Culver's of Testville", urlSlug: "testville", guestFacingLine1: "Main St", guestFacingLine2: "Testville, WI",
        streetAddress: "1 Main St", city: "Testville", state: "WI", zip: "53000", timeZoneOffset: -6,
        hoursOverrides: [{ businessDate: "2026-12-25", allDayClosureFlag: true, overrideExternalMessageText: "Merry Christmas!" }],
        flavors: [],
    },
    restaurantCalendar: {
        flavors: [
            { onDate: "2026-12-01T00:00:00", title: "Turtle", urlSlug: "turtle", image: { src: "t.png" } },
            { onDate: "2026-12-15T00:00:00", title: "Georgia Peach", urlSlug: "georgia-peach", description: "Peaches, sweet; summery.", image: { src: "p.png" } },
            { onDate: "2026-12-16T00:00:00", title: "OREO® Cookie Cheesecake", urlSlug: "oreo", image: { src: "o.png" } },
            { onDate: "2026-12-17T00:00:00", title: "Turtle", urlSlug: "turtle", image: { src: "t.png" } },
        ],
    },
});

const LOCATOR = {
    isSuccessful: true,
    data: { geofences: [{ description: "Testville", geometryCenter: { coordinates: [-89, 43] }, metadata: { slug: "testville", flavorOfDayName: "Georgia Peach" } }] },
};

function env() {
    const calls = [];
    const store = new Map();
    return {
        calls,
        now: () => new Date("2026-12-15T18:00:00Z"),
        cache: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); } },
        fetch: async url => {
            calls.push(url);
            if (url.includes("/api/locator/")) return Response.json(LOCATOR);
            if (url.includes("/restaurants/testville")) return new Response(PAGE);
            return new Response("missing", { status: 404 });
        },
    };
}

const get = (path, e) => handle(new Request(`https://api.test${path}`), e);

test("restaurant endpoint returns today and upcoming, and caches", async () => {
    const e = env();
    const res = await get("/v1/restaurants/testville?days=3", e);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = await res.json();
    assert.equal(body.today, "2026-12-15");
    assert.equal(body.todayFlavor.name, "Georgia Peach");
    assert.deepEqual(body.flavors.map(f => f.date), ["2026-12-15", "2026-12-16", "2026-12-17"]);

    await get("/v1/restaurants/testville", e);
    assert.equal(e.calls.length, 1, "second request served from cache");
});

test("unknown restaurant is a 404, bad path is a 404", async () => {
    assert.equal((await get("/v1/restaurants/nowhere", env())).status, 404);
    assert.equal((await get("/v1/restaurants/../x", env())).status, 404);
    assert.equal((await get("/nope", env())).status, 404);
});

test("search by query and by rounded coordinates", async () => {
    const e = env();
    const res = await get("/v1/search?q=53000", e);
    assert.equal((await res.json()).results[0].today.name, "Georgia Peach");
    await get("/v1/search?lat=43.123456&lon=-89.987654", e);
    assert.match(e.calls[1], /lat=43\.12&long=-89\.99/);
    assert.equal((await get("/v1/search", e)).status, 400);
});

test("calendar feed is valid-looking iCalendar", async () => {
    const res = await get("/v1/restaurants/testville/calendar.ics", env());
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/calendar/);
    const ics = await res.text();
    assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n"));
    assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
    assert.ok(!ics.includes("20261201"), "older than a week is dropped");
    assert.ok(ics.includes("SUMMARY:🍦 Georgia Peach"));
    assert.ok(ics.includes("Peaches\\, sweet\\; summery."));
    assert.ok(ics.includes("SUMMARY:Culver's closed: Merry Christmas!"));
    assert.ok(ics.includes("UID:2026-12-15-testville@culversfod"));
    for (const line of ics.split("\r\n")) assert.ok(new TextEncoder().encode(line).length <= 75, `line too long: ${line}`);
});

test("favorites-only calendar feed", async () => {
    const ics = await (await get("/v1/restaurants/testville/calendar.ics?favorites=turtle,oreo%20cookie%20cheesecake", env())).text();
    const summaries = ics.split("\r\n").filter(l => l.startsWith("SUMMARY:"));
    assert.deepEqual(summaries, ["SUMMARY:🍦 OREO® Cookie Cheesecake", "SUMMARY:🍦 Turtle"]);
});

test("flavors list and CORS preflight", async () => {
    const body = await (await get("/v1/flavors", env())).json();
    assert.ok(body.flavors.includes("Turtle"));
    const pre = await handle(new Request("https://api.test/v1/flavors", { method: "OPTIONS" }), env());
    assert.equal(pre.status, 204);
});
