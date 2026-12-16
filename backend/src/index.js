// Cloudflare Worker entry point. Caches culvers.com results in the edge cache
// (per data center), so each restaurant is fetched from Culver's at most about
// once an hour per region, however many people use the apps.
// Note: Cloudflare ignores the cache on *.workers.dev; it works on a custom domain.

import { handle } from "./handler.js";
import { reportHealth } from "./health.js";

const edgeCache = {
    key: k => new Request(`https://cache.culversfod.internal/${encodeURIComponent(k)}`),
    async get(k) {
        const res = await caches.default.match(this.key(k));
        return res ? res.json() : undefined;
    },
    async put(k, value, ttl) {
        await caches.default.put(this.key(k), new Response(JSON.stringify(value), {
            headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${ttl}` },
        }));
    },
};

// Cron expressions from wrangler.toml. The jobs themselves run in the
// US-placed crawler Worker (src/crawler.js), since cron runs can land outside
// the US, where culvers.com refuses requests.
const CRAWL = "* * * * *";
const HEALTH = "0 14 * * *";
const RESTAURANT_LIST = "0 9 * * 1";

async function crawler(env, job) {
    const res = await env.CRAWLER.fetch(`https://crawler${job}`, { method: "POST" });
    const body = await res.json();
    if (!res.ok) throw new Error(`crawler ${job}: ${body.error} ${JSON.stringify(body.where || {})}`);
    return body;
}

async function runScheduled(cron, env) {
    const crawling = env.CRAWL_ENABLED !== "false";
    if (cron === CRAWL) {
        if (!crawling) return;
        const result = await crawler(env, "/crawl-next");
        if (result.ok === false) console.warn("Crawl failed", JSON.stringify(result));
        else if (result.changed || result.bootstrap) console.log("Crawl", JSON.stringify(result));
    } else if (cron === RESTAURANT_LIST) {
        if (!crawling) return;
        console.log("Restaurant list", JSON.stringify(await crawler(env, "/refresh-list")));
    } else if (cron === HEALTH) {
        const result = await crawler(env, "/health").catch(err => ({ ok: false, problems: [err.message], summary: {}, checkedAt: new Date().toISOString() }));
        await reportHealth(result, { webhookUrl: env.HEALTH_WEBHOOK_URL });
    } else {
        console.warn(`No job for cron "${cron}"`);
    }
}

export default {
    async fetch(request) {
        return handle(request, { cache: edgeCache });
    },

    async scheduled(controller, env, ctx) {
        ctx.waitUntil(runScheduled(controller.cron, env).catch(err => console.error(`Cron "${controller.cron}" failed:`, err)));
    },
};
