// Daily check that culvers.com still looks the way core expects, so a site
// change is caught within a day instead of by users. Kept to one page and one
// search: scheduled runs get the same 10 ms CPU budget as requests on the free plan.

import { fetchRestaurant, searchRestaurants, upcoming } from "@culversfod/core";
import { crawlStatus } from "./crawl.js";

const PROBE_RESTAURANT = "madison-northport";
const PROBE_SEARCH = "53704";
const HEADERS = { "User-Agent": "CulversFOD/1.0 (unofficial fan project; daily health check)" };

// env: { fetch, now, db }. Returns { ok, problems[], summary }.
export async function healthCheck(env = {}) {
    const fetch = env.fetch || globalThis.fetch;
    const now = env.now ? env.now() : new Date();
    const problems = [];
    const summary = {};

    try {
        const parsed = await fetchRestaurant(PROBE_RESTAURANT, { fetch, headers: HEADERS });
        const view = upcoming(parsed, { days: 14, now });
        summary.restaurant = { slug: PROBE_RESTAURANT, today: view.todayFlavor?.name ?? null, upcomingDays: view.flavors.length };
        if (!parsed.restaurant.slug) problems.push("restaurant details missing slug");
        if (!Number.isFinite(parsed.restaurant.utcOffset)) problems.push("restaurant time zone missing");
        if (view.flavors.length < 7) problems.push(`only ${view.flavors.length} upcoming days parsed (expected 7+)`);
        if (view.flavors.some(f => !f.closed && (!f.name || !f.image))) problems.push("some flavors missing name or image");
    } catch (err) {
        problems.push(`restaurant page: ${err.message}`);
    }

    try {
        const results = await searchRestaurants({ query: PROBE_SEARCH }, { fetch, headers: HEADERS, limit: 3 });
        summary.search = { query: PROBE_SEARCH, results: results.length, firstHasFlavor: !!results[0]?.today?.name };
        if (!results.length) problems.push("locator search returned nothing");
        else if (!results[0].today?.name) problems.push("locator results missing today's flavor");
    } catch (err) {
        problems.push(`locator search: ${err.message}`);
    }

    if (env.db) {
        try {
            const c = await crawlStatus(env.db, { now });
            summary.crawl = c;
            if (c.active > 0 && c.stale > c.active * 0.05) problems.push(`crawl is behind: ${c.stale} of ${c.active} restaurants not checked in 48h`);
            if (c.active > 0 && c.failing > c.active * 0.05) problems.push(`${c.failing} of ${c.active} restaurants failed their last crawl`);
        } catch (err) {
            problems.push(`crawl status: ${err.message}`);
        }
    }

    return { ok: problems.length === 0, problems, summary, checkedAt: now.toISOString() };
}

// Posts failures to a Discord webhook when HEALTH_WEBHOOK_URL is set
// (`npx wrangler secret put HEALTH_WEBHOOK_URL`); always logs.
export async function reportHealth(result, { webhookUrl, fetch = globalThis.fetch } = {}) {
    if (result.ok) {
        console.log("Health check OK", JSON.stringify(result.summary));
        return;
    }
    console.error("Health check FAILED", JSON.stringify(result));
    if (!webhookUrl) return;
    await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            content: `⚠️ **Culver's FOD health check failed** (${result.checkedAt})\n` +
                result.problems.map(p => `• ${p}`).join("\n") +
                "\nRun `npm run smoke -w core` to investigate.",
        }),
    });
}
