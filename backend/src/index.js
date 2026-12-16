// Cloudflare Worker entry point. Caches culvers.com results in the edge cache
// (per data center), so each restaurant is fetched from Culver's at most about
// once an hour per region, however many people use the apps.
// Note: Cloudflare ignores the cache on *.workers.dev; it works on a custom domain.

import { handle } from "./handler.js";
import { healthCheck, reportHealth } from "./health.js";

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

export default {
    async fetch(request) {
        return handle(request, { cache: edgeCache });
    },

    // Cron trigger (see wrangler.toml): daily check that culvers.com still parses.
    async scheduled(controller, env, ctx) {
        ctx.waitUntil(healthCheck().then(result => reportHealth(result, { webhookUrl: env.HEALTH_WEBHOOK_URL })));
    },
};
