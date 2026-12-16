import { test } from "node:test";
import assert from "node:assert/strict";
import { healthCheck, reportHealth } from "../src/health.js";

function page(flavorCount) {
    const flavors = Array.from({ length: flavorCount }, (_, i) => ({
        onDate: `2026-12-${String(15 + i).padStart(2, "0")}T00:00:00`, title: `Flavor ${i}`, urlSlug: `f${i}`, image: { src: `f${i}.png` },
    }));
    const data = { props: { pageProps: { page: { customData: {
        restaurantDetails: { urlSlug: "madison-northport", timeZoneOffset: -6, flavors: [] },
        restaurantCalendar: { flavors },
    } } } } };
    return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
}

const locator = { isSuccessful: true, data: { geofences: [{ description: "x", metadata: { slug: "madison-northport", flavorOfDayName: "Turtle" } }] } };

function fakeFetch(html, search = locator) {
    return async url => url.includes("/api/locator/") ? Response.json(search) : new Response(html);
}
const now = () => new Date("2026-12-15T18:00:00Z");

test("healthy site passes", async () => {
    const r = await healthCheck({ fetch: fakeFetch(page(14)), now });
    assert.equal(r.ok, true, r.problems.join("; "));
    assert.equal(r.summary.restaurant.today, "Flavor 0");
});

test("too few upcoming days and empty search are reported", async () => {
    const r = await healthCheck({ fetch: fakeFetch(page(2), { isSuccessful: true, data: { geofences: [] } }), now });
    assert.equal(r.ok, false);
    assert.match(r.problems.join("\n"), /only 2 upcoming days/);
    assert.match(r.problems.join("\n"), /returned nothing/);
});

test("changed page format is reported", async () => {
    const r = await healthCheck({ fetch: fakeFetch("<html>redesigned</html>"), now });
    assert.match(r.problems[0], /restaurant page/);
});

test("failures post to the webhook, successes don't", async () => {
    const posted = [];
    const fetch = async (url, init) => { posted.push(JSON.parse(init.body).content); return new Response(""); };
    await reportHealth({ ok: true, problems: [], summary: {} }, { webhookUrl: "https://hook", fetch });
    await reportHealth({ ok: false, problems: ["boom"], summary: {}, checkedAt: "t" }, { webhookUrl: "https://hook", fetch });
    assert.equal(posted.length, 1);
    assert.match(posted[0], /boom/);
});
