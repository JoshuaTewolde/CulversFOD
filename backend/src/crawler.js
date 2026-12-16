// The crawler Worker: does every scheduled request to culvers.com.
//
// Why a separate Worker: cron jobs run "on underutilized machines" anywhere in
// the world, and culvers.com refuses non-US visitors (HTTP 403 from Amsterdam,
// Warsaw, ...). Placement can pin a Worker near a region, but only for fetch
// handlers, not cron. So the API Worker's crons call this Worker's fetch
// handler over a service binding, and crawler.wrangler.toml places it in the US.
//
// No public route: it's reachable only through the binding.

import { crawlNext, refreshRestaurantList } from "./crawl.js";
import { healthCheck } from "./health.js";

// Where this run executed, for diagnosing failures.
async function location() {
    const trace = await fetch("https://www.cloudflare.com/cdn-cgi/trace").then(r => r.text()).catch(() => "");
    return Object.fromEntries(trace.split("\n").filter(l => /^(colo|loc)=/.test(l)).map(l => l.split("=")));
}

const JOBS = {
    "/crawl-next": env => crawlNext(env.DB),
    "/refresh-list": env => refreshRestaurantList(env.DB),
    "/health": env => healthCheck({ db: env.DB }),
};

export default {
    async fetch(request, env) {
        const job = JOBS[new URL(request.url).pathname];
        if (!job) return new Response("Not found", { status: 404 });
        try {
            const result = await job(env);
            const failed = result.ok === false;
            return Response.json(failed ? { ...result, where: await location() } : result);
        } catch (err) {
            return Response.json({ error: err.message, where: await location() }, { status: 500 });
        }
    },
};
