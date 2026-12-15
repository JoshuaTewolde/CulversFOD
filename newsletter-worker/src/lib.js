// Pure helpers for the flavor-alert worker: validation, tokens, calendar parsing,
// alert matching and email rendering. No I/O here, so it is easy to test.

export const MAX_FLAVORS = 5;
export const MAX_LOCATIONS = 3;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const SLUG_RE = /^[a-z0-9-]{1,80}$/;

// ---------- Validation ----------

export function validateSubscription(body) {
    if (!body || typeof body !== "object") return { error: "Invalid request." };

    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
        return { error: "Enter a valid email address." };
    }

    if (!Array.isArray(body.locations)) return { error: "Pick at least one location." };
    const slugs = new Set();
    const locations = [];
    for (const loc of body.locations) {
        const slug = typeof loc?.slug === "string" ? loc.slug.trim().toLowerCase() : "";
        if (!SLUG_RE.test(slug) || slugs.has(slug)) continue;
        slugs.add(slug);
        const name = typeof loc.name === "string" && loc.name.trim() ? loc.name.trim().slice(0, 120) : slug;
        locations.push({ slug, name });
    }
    if (locations.length === 0) return { error: "Pick at least one location." };
    if (locations.length > MAX_LOCATIONS) return { error: `Pick at most ${MAX_LOCATIONS} locations.` };

    if (!Array.isArray(body.flavors)) return { error: "Pick at least one flavor." };
    const keys = new Set();
    const flavors = [];
    for (const f of body.flavors) {
        if (typeof f !== "string") continue;
        const name = f.trim().slice(0, 80);
        const key = normalizeFlavor(name);
        if (!key || keys.has(key)) continue;
        keys.add(key);
        flavors.push(name);
    }
    if (flavors.length === 0) return { error: "Pick at least one flavor." };
    if (flavors.length > MAX_FLAVORS) return { error: `Pick at most ${MAX_FLAVORS} flavors.` };

    return { value: { email, locations, flavors } };
}

// "OREO® Cookie Overload" and "Oreo Cookie Overload" should match.
export function normalizeFlavor(name) {
    return String(name)
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[®™©�]/g, "")
        .replace(/&/g, "and")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "");
}

// ---------- Tokens (HMAC-SHA256, base64url) ----------

function b64url(bytes) {
    let s = "";
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret, message) {
    if (!secret || secret.length < 16) throw new Error("TOKEN_SECRET is missing or too short");
    const key = await crypto.subtle.importKey(
        "raw", new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    return b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

function safeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

export function randomId() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return b64url(bytes);
}

export const CONFIRM_TTL_MS = 48 * 60 * 60 * 1000;

// Confirm tokens expire and are tied to one pending request (nonce), so an old
// confirmation link cannot apply preferences submitted later by someone else.
export async function makeConfirmToken(secret, id, nonce, now = Date.now()) {
    const ts = String(now);
    return `${ts}.${await hmac(secret, `confirm:${id}:${nonce}:${ts}`)}`;
}

export async function verifyConfirmToken(secret, id, nonce, token, now = Date.now()) {
    if (typeof token !== "string" || !nonce) return false;
    const [ts, sig] = token.split(".");
    const issued = Number(ts);
    if (!Number.isFinite(issued) || now - issued > CONFIRM_TTL_MS || issued - now > 60_000) return false;
    return safeEqual(sig, await hmac(secret, `confirm:${id}:${nonce}:${ts}`));
}

// Unsubscribe tokens never expire, so links in old emails keep working.
export async function makeUnsubToken(secret, id) {
    return hmac(secret, `unsub:${id}`);
}

export async function verifyUnsubToken(secret, id, token) {
    return safeEqual(token, await hmac(secret, `unsub:${id}`));
}

// ---------- Dates ----------

// Today's date (YYYY-MM-DD) in the given time zone. Culver's calendars are local
// dates, and most restaurants are on US Central time.
export function localDate(now, timeZone = "America/Chicago") {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(now);
    const get = t => parts.find(p => p.type === t).value;
    return `${get("year")}-${get("month")}-${get("day")}`;
}

// `days` consecutive dates starting at `start` (YYYY-MM-DD).
export function dateRange(start, days) {
    const out = [];
    const d = new Date(`${start}T00:00:00Z`);
    for (let i = 0; i < days; i++) {
        out.push(d.toISOString().slice(0, 10));
        d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
}

// ---------- Flavor calendar ----------

// Reads the flavor calendar out of a culvers.com restaurant page.
// Returns [{ date: "YYYY-MM-DD", name }] or throws if the page changed shape.
export function parseCalendar(html) {
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) throw new Error("No __NEXT_DATA__ on restaurant page");
    const data = JSON.parse(m[1]);
    const custom = data?.props?.pageProps?.page?.customData || {};

    const out = new Map();
    for (const f of custom.restaurantCalendar?.flavors || []) {
        if (f?.onDate && f?.title) out.set(f.onDate.slice(0, 10), f.title);
    }
    // Supplement: the "today and tomorrow" block, in case the calendar lags.
    for (const f of custom.restaurantDetails?.flavors || []) {
        const date = f?.calendarDate?.slice(0, 10);
        if (date && f?.name && !out.has(date)) out.set(date, f.name);
    }
    if (out.size === 0) throw new Error("Restaurant page had no flavor calendar");
    return [...out].map(([date, name]) => ({ date, name })).sort((a, b) => a.date.localeCompare(b.date));
}

// New alerts for one subscriber.
//   calendars: Map slug -> [{date, name}]
//   alreadySent: Set of "slug|date|flavorKey"
// Returns [{ slug, locationName, date, name, flavorKey }] sorted by date.
export function findAlerts({ locations, flavors }, calendars, dates, alreadySent) {
    const wanted = new Set(flavors.map(normalizeFlavor));
    const inWindow = new Set(dates);
    const out = [];
    for (const loc of locations) {
        for (const entry of calendars.get(loc.slug) || []) {
            if (!inWindow.has(entry.date)) continue;
            const flavorKey = normalizeFlavor(entry.name);
            if (!wanted.has(flavorKey)) continue;
            if (alreadySent.has(`${loc.slug}|${entry.date}|${flavorKey}`)) continue;
            out.push({ slug: loc.slug, locationName: loc.name, date: entry.date, name: entry.name, flavorKey });
        }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.locationName.localeCompare(b.locationName));
}

// ---------- Email rendering ----------

export function escapeHtml(s) {
    return String(s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function dayLabel(date) {
    const d = new Date(`${date}T12:00:00Z`);
    return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
}

const FOOTER_NOTE = "Culver's FOD is a fan project and is not affiliated with Culver's.";

function layout(bodyHtml, unsubUrl) {
    const unsub = unsubUrl
        ? `<p style="margin:24px 0 0;font-size:12px;color:#64748b"><a href="${escapeHtml(unsubUrl)}" style="color:#64748b">Unsubscribe</a> from flavor alerts.</p>`
        : "";
    return `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f8fafc;font-family:Helvetica,Arial,sans-serif;color:#0f172a">
<div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:24px">
<p style="margin:0 0 16px;font-size:13px;font-weight:bold;color:#005696">CULVER'S FOD</p>
${bodyHtml}
${unsub}
<p style="margin:12px 0 0;font-size:12px;color:#94a3b8">${FOOTER_NOTE}</p>
</div></body></html>`;
}

export function renderConfirmEmail({ locations, flavors, confirmUrl }) {
    const locs = locations.map(l => l.name);
    const html = layout(`
<h1 style="margin:0 0 12px;font-size:20px">Confirm your flavor alerts</h1>
<p style="margin:0 0 12px;line-height:1.5">Someone (hopefully you) asked to get an email when these flavors are coming up:</p>
<p style="margin:0 0 12px;line-height:1.5"><b>${flavors.map(escapeHtml).join(", ")}</b></p>
<p style="margin:0 0 20px;line-height:1.5">at ${locs.map(escapeHtml).join("; ")}</p>
<p style="margin:0 0 20px"><a href="${escapeHtml(confirmUrl)}" style="background:#005696;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:bold">Confirm alerts</a></p>
<p style="margin:0;font-size:13px;color:#475569">If you didn't ask for this, ignore this email and you won't hear from us. The link expires in 48 hours.</p>`, null);
    const text = `Confirm your flavor alerts

Someone (hopefully you) asked to get an email when these flavors are coming up:
${flavors.join(", ")}
at ${locs.join("; ")}

Confirm: ${confirmUrl}

If you didn't ask for this, ignore this email. The link expires in 48 hours.

${FOOTER_NOTE}`;
    return { subject: "Confirm your Culver's FOD flavor alerts", html, text };
}

export function renderAlertEmail({ alerts, unsubUrl }) {
    const names = [...new Set(alerts.map(a => a.name))];
    const subject = names.length === 1
        ? `${names[0]} is coming up at your Culver's`
        : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are coming up`;
    const rows = alerts.map(a => `<tr>
<td style="padding:8px 12px 8px 0;color:#475569;white-space:nowrap;vertical-align:top">${escapeHtml(dayLabel(a.date))}</td>
<td style="padding:8px 0;vertical-align:top"><b>${escapeHtml(a.name)}</b><br><a href="https://www.culvers.com/restaurants/${escapeHtml(a.slug)}?tab=upcoming" style="color:#005696;font-size:13px">${escapeHtml(a.locationName)}</a></td></tr>`).join("");
    const html = layout(`
<h1 style="margin:0 0 16px;font-size:20px">Your flavors are coming up</h1>
<table style="border-collapse:collapse;font-size:15px">${rows}</table>
<p style="margin:20px 0 0;font-size:13px;color:#475569">Flavors can change, so check the calendar before you go.</p>`, unsubUrl);
    const text = `Your flavors are coming up

${alerts.map(a => `${dayLabel(a.date)}: ${a.name} at ${a.locationName}`).join("\n")}

Flavors can change, so check the calendar before you go.

Unsubscribe: ${unsubUrl}

${FOOTER_NOTE}`;
    return { subject, html, text };
}
