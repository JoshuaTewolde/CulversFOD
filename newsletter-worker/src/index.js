// Culver's FOD flavor alerts: a Cloudflare Worker with a D1 database.
//
//   POST /api/subscribe     form on the extension's options page (double opt-in)
//   GET  /confirm           link in the confirmation email
//   GET  /unsubscribe       confirm page (so link scanners can't unsubscribe people)
//   POST /unsubscribe       unsubscribes; also handles RFC 8058 one-click from mail apps
//   scheduled (hourly)      refreshes flavor calendars and sends alert emails

import {
    validateSubscription, randomId, makeConfirmToken, verifyConfirmToken,
    makeUnsubToken, verifyUnsubToken, localDate, dateRange, parseCalendar,
    findAlerts, renderConfirmEmail, renderAlertEmail, escapeHtml,
} from "./lib.js";
import { sendEmail } from "./email.js";

const RESEND_COOLDOWN_MS = 10 * 60 * 1000;
const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 10_000;

function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function settings(env) {
    return {
        timeZone: env.TIME_ZONE || "America/Chicago",
        dailyLimit: num(env.DAILY_EMAIL_LIMIT, 290),     // Brevo free plan: 300/day
        confirmReserve: num(env.CONFIRM_RESERVE, 40),    // kept free for sign-up confirmations
        lookaheadDays: num(env.LOOKAHEAD_DAYS, 7),
        fetchBatch: num(env.FETCH_BATCH, 15),            // calendar pages per run
        emailBatch: num(env.EMAIL_BATCH, 20),            // alert emails per run
        sendStartHour: num(env.SEND_START_HOUR, 8),      // no alert emails before this local hour
    };
}

function localHour(now, timeZone) {
    return Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(now));
}

// ---------- HTTP helpers ----------

const CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
};

function json(data, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...CORS } });
}

function page(title, bodyHtml, status = 200) {
    return new Response(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><meta name="robots" content="noindex">
<style>body{margin:0;padding:48px 20px;background:#f8fafc;font-family:Helvetica,Arial,sans-serif;color:#0f172a}
main{max-width:440px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:28px}
h1{font-size:20px;margin:0 0 12px}p{line-height:1.5;color:#475569}
button{background:#005696;color:#fff;border:0;border-radius:6px;padding:10px 16px;font-size:15px;font-weight:bold;cursor:pointer}
.brand{font-size:13px;font-weight:bold;color:#005696;margin:0 0 16px}</style></head>
<body><main><p class="brand">CULVER'S FOD</p><h1>${escapeHtml(title)}</h1>${bodyHtml}</main></body></html>`,
        { status, headers: { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "cache-control": "no-store" } });
}

function baseUrl(env, request) {
    return (env.PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/$/, "");
}

async function unsubUrlFor(env, base, id) {
    return `${base}/unsubscribe?id=${encodeURIComponent(id)}&t=${await makeUnsubToken(env.TOKEN_SECRET, id)}`;
}

// Reserves one email from today's budget. `ceiling` lets alerts stop short of the
// full limit so sign-up confirmations always have room.
async function reserveSend(env, day, ceiling) {
    const res = await env.DB.prepare(
        `INSERT INTO send_log (day, count) VALUES (?1, 1)
         ON CONFLICT(day) DO UPDATE SET count = count + 1 WHERE count < ?2`
    ).bind(day, ceiling).run();
    return (res.meta?.changes ?? 0) > 0 && ceiling > 0;
}

// ---------- Routes ----------

async function handleSubscribe(request, env) {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json({ error: "Request too large." }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ error: "Invalid request." }, 400); }

    const { value, error } = validateSubscription(body);
    if (error) return json({ error }, 400);

    const now = Date.now();
    const cfg = settings(env);
    const existing = await env.DB.prepare("SELECT id, confirm_sent_at FROM subscribers WHERE email = ?1")
        .bind(value.email).first();

    // Same reply whether or not the address is already subscribed.
    const ok = json({ ok: true, message: "Check your email for a link to confirm your alerts." });
    if (existing?.confirm_sent_at && now - existing.confirm_sent_at < RESEND_COOLDOWN_MS) return ok;

    if (!(await reserveSend(env, localDate(new Date(now), cfg.timeZone), cfg.dailyLimit))) {
        return json({ error: "Too many sign-ups today. Please try again tomorrow." }, 503);
    }

    const id = existing?.id || randomId();
    const nonce = randomId();
    const pendingLocations = JSON.stringify(value.locations);
    const pendingFlavors = JSON.stringify(value.flavors);
    if (existing) {
        await env.DB.prepare(
            `UPDATE subscribers SET pending_locations = ?2, pending_flavors = ?3, pending_nonce = ?4, confirm_sent_at = ?5 WHERE id = ?1`
        ).bind(id, pendingLocations, pendingFlavors, nonce, now).run();
    } else {
        await env.DB.prepare(
            `INSERT INTO subscribers (id, email, status, pending_locations, pending_flavors, pending_nonce, confirm_sent_at, created_at)
             VALUES (?1, ?2, 'pending', ?3, ?4, ?5, ?6, ?6)`
        ).bind(id, value.email, pendingLocations, pendingFlavors, nonce, now).run();
    }

    const token = await makeConfirmToken(env.TOKEN_SECRET, id, nonce, now);
    const confirmUrl = `${baseUrl(env, request)}/confirm?id=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`;
    const sent = await sendEmail(env, { to: value.email, ...renderConfirmEmail({ ...value, confirmUrl }) });
    if (!sent.ok) {
        console.error("Confirmation email failed:", sent.error);
        // Let the person retry right away instead of waiting out the cooldown.
        await env.DB.prepare("UPDATE subscribers SET confirm_sent_at = NULL WHERE id = ?1").bind(id).run();
        return json({ error: "We couldn't send the confirmation email. Please try again later." }, 502);
    }
    return ok;
}

async function handleConfirm(request, env) {
    const url = new URL(request.url);
    const id = url.searchParams.get("id") || "";
    const token = url.searchParams.get("t") || "";
    const row = await env.DB.prepare(
        "SELECT id, pending_locations, pending_flavors, pending_nonce FROM subscribers WHERE id = ?1"
    ).bind(id).first();

    const valid = row?.pending_nonce && await verifyConfirmToken(env.TOKEN_SECRET, id, row.pending_nonce, token);
    if (!valid) {
        return page("This link has expired",
            "<p>The link is old, was already used, or was replaced by a newer one. Sign up again from the extension's options page if you still want flavor alerts.</p>", 400);
    }

    await env.DB.prepare(
        `UPDATE subscribers SET status = 'active', locations = pending_locations, flavors = pending_flavors,
         pending_locations = NULL, pending_flavors = NULL, pending_nonce = NULL, confirm_sent_at = NULL,
         confirmed_at = ?2 WHERE id = ?1`
    ).bind(id, Date.now()).run();

    const flavors = JSON.parse(row.pending_flavors);
    const locations = JSON.parse(row.pending_locations);
    return page("You're all set",
        `<p>We'll email you when ${flavors.length === 1 ? "" : "any of "}<b>${flavors.map(escapeHtml).join(", ")}</b> is coming up at ${locations.map(l => escapeHtml(l.name)).join("; ")}.</p>
         <p>Every email has an unsubscribe link.</p>`);
}

async function handleUnsubscribe(request, env) {
    const url = new URL(request.url);
    const id = url.searchParams.get("id") || "";
    const token = url.searchParams.get("t") || "";
    if (!id || !(await verifyUnsubToken(env.TOKEN_SECRET, id, token))) {
        return page("Invalid unsubscribe link", "<p>Use the unsubscribe link from one of your flavor alert emails.</p>", 400);
    }

    if (request.method === "GET") {
        return page("Unsubscribe from flavor alerts?",
            `<p>You'll stop getting flavor alert emails, and your email address will be deleted.</p>
             <form method="post"><button type="submit">Unsubscribe</button></form>`);
    }

    await env.DB.batch([
        env.DB.prepare("DELETE FROM alerts_sent WHERE subscriber_id = ?1").bind(id),
        env.DB.prepare("DELETE FROM subscribers WHERE id = ?1").bind(id),
    ]);
    return page("You're unsubscribed", "<p>Your email address has been deleted. You won't get any more flavor alerts.</p>");
}

// ---------- Scheduled job ----------

async function fetchCalendar(slug) {
    const res = await fetch(`https://www.culvers.com/restaurants/${encodeURIComponent(slug)}?tab=upcoming`, {
        headers: { "user-agent": "CulversFOD-FlavorAlerts/1.0 (fan project)" },
    });
    if (!res.ok) throw new Error(`culvers.com returned ${res.status}`);
    return parseCalendar(await res.text());
}

export async function runScheduled(env, now = new Date()) {
    const cfg = settings(env);
    const today = localDate(now, cfg.timeZone);
    const dates = dateRange(today, cfg.lookaheadDays);
    const summary = { fetched: 0, fetchErrors: 0, emailed: 0, emailErrors: 0, deferred: 0 };

    // Data minimization: drop sign-ups that were never confirmed, and old alert records.
    await env.DB.batch([
        env.DB.prepare("DELETE FROM subscribers WHERE status = 'pending' AND created_at < ?1").bind(now.getTime() - PENDING_TTL_MS),
        env.DB.prepare("DELETE FROM alerts_sent WHERE date < ?1").bind(today),
        env.DB.prepare("DELETE FROM send_log WHERE day < ?1").bind(today),
    ]);

    const subs = (await env.DB.prepare(
        "SELECT id, email, locations, flavors FROM subscribers WHERE locations IS NOT NULL AND flavors IS NOT NULL"
    ).all()).results.map(r => ({ ...r, locations: JSON.parse(r.locations), flavors: JSON.parse(r.flavors) }));
    if (subs.length === 0) return summary;

    // 1. Refresh calendars that weren't fetched today (a batch per run, to stay under subrequest limits).
    const calRows = (await env.DB.prepare("SELECT slug, fetched_on, data FROM calendars").all()).results;
    const calendars = new Map(calRows.map(r => [r.slug, JSON.parse(r.data)]));
    const fresh = new Set(calRows.filter(r => r.fetched_on === today).map(r => r.slug));
    const needed = [...new Set(subs.flatMap(s => s.locations.map(l => l.slug)))];
    const stale = needed.filter(s => !fresh.has(s)).slice(0, cfg.fetchBatch);

    const upserts = [];
    for (const slug of stale) {
        try {
            const cal = (await fetchCalendar(slug)).filter(c => c.date >= today);
            calendars.set(slug, cal);
            upserts.push(env.DB.prepare(
                `INSERT INTO calendars (slug, fetched_on, data, error) VALUES (?1, ?2, ?3, NULL)
                 ON CONFLICT(slug) DO UPDATE SET fetched_on = ?2, data = ?3, error = NULL`
            ).bind(slug, today, JSON.stringify(cal)));
            summary.fetched++;
        } catch (err) {
            // Mark as tried today so a broken page doesn't use up every run's budget; keep old data.
            console.error(`Calendar fetch failed for ${slug}:`, String(err));
            upserts.push(env.DB.prepare(
                `INSERT INTO calendars (slug, fetched_on, data, error) VALUES (?1, ?2, '[]', ?3)
                 ON CONFLICT(slug) DO UPDATE SET fetched_on = ?2, error = ?3`
            ).bind(slug, today, String(err).slice(0, 300)));
            summary.fetchErrors++;
        }
        fresh.add(slug);
    }
    if (upserts.length) await env.DB.batch(upserts);

    // 2. Send alerts, one bundled email per subscriber per day, during the day only.
    if (localHour(now, cfg.timeZone) < cfg.sendStartHour) return summary;

    const sentRows = (await env.DB.prepare(
        "SELECT subscriber_id, slug, date, flavor_key, sent_on FROM alerts_sent WHERE date >= ?1"
    ).bind(today).all()).results;
    const sentBySub = new Map();
    const emailedToday = new Set();
    for (const r of sentRows) {
        if (!sentBySub.has(r.subscriber_id)) sentBySub.set(r.subscriber_id, new Set());
        sentBySub.get(r.subscriber_id).add(`${r.slug}|${r.date}|${r.flavor_key}`);
        if (r.sent_on === today) emailedToday.add(r.subscriber_id);
    }

    const base = (env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
    const alertCeiling = Math.max(0, cfg.dailyLimit - cfg.confirmReserve);
    const records = [];
    let attempts = 0;

    for (const sub of subs) {
        if (emailedToday.has(sub.id)) continue;
        // Wait until every location this person watches is fresh, so one email covers them all.
        if (!sub.locations.every(l => fresh.has(l.slug))) continue;
        const alerts = findAlerts(sub, calendars, dates, sentBySub.get(sub.id) || new Set());
        if (alerts.length === 0) continue;

        if (attempts >= cfg.emailBatch || !(await reserveSend(env, today, alertCeiling))) {
            summary.deferred++;
            continue;
        }
        attempts++;

        const unsubUrl = await unsubUrlFor(env, base, sub.id);
        const result = await sendEmail(env, { to: sub.email, unsubUrl, ...renderAlertEmail({ alerts, unsubUrl }) });
        if (result.ok || result.permanent) {
            for (const a of alerts) records.push([sub.id, a.slug, a.date, a.flavorKey, today]);
        }
        if (result.ok) summary.emailed++;
        else { summary.emailErrors++; console.error("Alert email failed:", result.error); }
    }

    // Multi-row inserts keep the query count low (D1 allows 100 bound values per query).
    const statements = [];
    for (let i = 0; i < records.length; i += 20) {
        const chunk = records.slice(i, i + 20);
        statements.push(env.DB.prepare(
            `INSERT OR IGNORE INTO alerts_sent (subscriber_id, slug, date, flavor_key, sent_on) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?)").join(", ")}`
        ).bind(...chunk.flat()));
    }
    if (statements.length) await env.DB.batch(statements);
    return summary;
}

// ---------- Entry points ----------

export default {
    async fetch(request, env) {
        const { pathname } = new URL(request.url);
        try {
            if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
            if (pathname === "/api/subscribe" && request.method === "POST") return await handleSubscribe(request, env);
            if (pathname === "/confirm" && request.method === "GET") return await handleConfirm(request, env);
            if (pathname === "/unsubscribe" && (request.method === "GET" || request.method === "POST")) {
                return await handleUnsubscribe(request, env);
            }
            if (pathname === "/") return new Response("Culver's FOD flavor alerts", { headers: { "content-type": "text/plain" } });
            return new Response("Not found", { status: 404 });
        } catch (err) {
            console.error(err);
            return pathname.startsWith("/api/")
                ? json({ error: "Something went wrong. Please try again later." }, 500)
                : page("Something went wrong", "<p>Please try again later.</p>", 500);
        }
    },

    async scheduled(event, env, ctx) {
        ctx.waitUntil(runScheduled(env, new Date(event.scheduledTime)).then(s => console.log("Run summary", JSON.stringify(s))));
    },
};
