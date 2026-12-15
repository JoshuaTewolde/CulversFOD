import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker, { runScheduled } from "../src/index.js";
import { makeD1 } from "./d1.js";
import { restaurantPage } from "./fixtures.js";

const BASE = "https://alerts.test";
let env, realFetch, pages, fetchedSlugs;

beforeEach(() => {
    env = { DB: makeD1(), TOKEN_SECRET: "test-secret-that-is-long-enough", PUBLIC_BASE_URL: BASE, DRY_RUN: "true", OUTBOX: [] };
    pages = new Map();
    fetchedSlugs = [];
    realFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
        const m = String(url).match(/culvers\.com\/restaurants\/([^?]+)/);
        if (!m) throw new Error(`unexpected fetch ${url}`);
        fetchedSlugs.push(m[1]);
        return pages.has(m[1]) ? new Response(pages.get(m[1])) : new Response("nope", { status: 404 });
    };
});
afterEach(() => { globalThis.fetch = realFetch; });

const call = (path, init) => worker.fetch(new Request(BASE + path, init), env);
const subscribe = body => call("/api/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const linkFrom = (mail, path) => mail.text.match(new RegExp(`${BASE}${path}\\S+`))[0];
// Noon in Chicago on Dec 15, 2026.
const NOON = new Date("2026-12-15T18:00:00Z");

async function subscribeAndConfirm(email, locations, flavors) {
    const res = await subscribe({ email, locations, flavors });
    assert.equal(res.status, 200);
    const mail = env.OUTBOX.at(-1);
    const confirm = await worker.fetch(new Request(linkFrom(mail, "/confirm")), env);
    assert.equal(confirm.status, 200);
}

test("full flow: subscribe, confirm, alert, no repeat, unsubscribe", async () => {
    pages.set("aberdeen", restaurantPage([["2026-12-15", "Butter Pecan"], ["2026-12-17", "Turtle"], ["2026-12-30", "Turtle"]]));
    await subscribeAndConfirm("pat@example.com", [{ slug: "aberdeen", name: "Aberdeen" }], ["Turtle"]);
    assert.equal(env.OUTBOX.length, 1);
    assert.match(env.OUTBOX[0].subject, /Confirm/);

    const s1 = await runScheduled(env, NOON);
    assert.equal(s1.emailed, 1);
    const alert = env.OUTBOX.at(-1);
    assert.equal(alert.subject, "Turtle is coming up at your Culver's");
    assert.match(alert.text, /Thursday, Dec 17: Turtle at Aberdeen/);
    assert.ok(!alert.text.includes("Dec 30"), "outside the 7-day window");
    assert.equal(alert.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");

    // Same day and next day: nothing new to say.
    assert.equal((await runScheduled(env, NOON)).emailed, 0);
    assert.equal((await runScheduled(env, new Date("2026-12-16T18:00:00Z"))).emailed, 0);

    // Unsubscribe: GET only shows a page, POST deletes.
    const unsub = linkFrom(alert, "/unsubscribe");
    const page = await worker.fetch(new Request(unsub), env);
    assert.match(await page.text(), /<form method="post">/);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM subscribers").first()).n, 1);
    const done = await worker.fetch(new Request(unsub, { method: "POST", body: "List-Unsubscribe=One-Click" }), env);
    assert.equal(done.status, 200);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM subscribers").first()).n, 0);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM alerts_sent").first()).n, 0);
});

test("unconfirmed sign-ups get no alerts", async () => {
    pages.set("aberdeen", restaurantPage([["2026-12-16", "Turtle"]]));
    await subscribe({ email: "pat@example.com", locations: [{ slug: "aberdeen" }], flavors: ["Turtle"] });
    assert.equal((await runScheduled(env, NOON)).emailed, 0);
});

test("changing preferences needs a new confirmation, and old links stop working", async () => {
    pages.set("a", restaurantPage([["2026-12-16", "Turtle"], ["2026-12-17", "Mint Explosion"]]));
    await subscribeAndConfirm("pat@example.com", [{ slug: "a" }], ["Turtle"]);
    const firstLink = linkFrom(env.OUTBOX[0], "/confirm");

    // Someone else submits new preferences for this address after the cooldown.
    const later = Date.now() + 11 * 60 * 1000;
    const realNow = Date.now;
    Date.now = () => later;
    try {
        await subscribe({ email: "pat@example.com", locations: [{ slug: "a" }], flavors: ["Mint Explosion"] });
    } finally { Date.now = realNow; }
    assert.equal(env.OUTBOX.length, 2);

    // Live preferences are unchanged until the new link is used.
    const s = await runScheduled(env, NOON);
    assert.equal(s.emailed, 1);
    assert.match(env.OUTBOX.at(-1).subject, /^Turtle/);

    const reused = await worker.fetch(new Request(firstLink), env);
    assert.equal(reused.status, 400);
});

test("resubmitting within the cooldown sends no second email", async () => {
    const body = { email: "pat@example.com", locations: [{ slug: "a" }], flavors: ["Turtle"] };
    await subscribe(body);
    const res = await subscribe(body);
    assert.equal(res.status, 200);
    assert.equal(env.OUTBOX.length, 1);
});

test("bad input is rejected with a message", async () => {
    const res = await subscribe({ email: "nope", locations: [], flavors: [] });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
});

test("alerts wait until morning, bundle locations, and respect the daily cap", async () => {
    pages.set("a", restaurantPage([["2026-12-16", "Turtle"]]));
    pages.set("b", restaurantPage([["2026-12-18", "Turtle"]]));
    for (let i = 0; i < 5; i++) {
        await subscribeAndConfirm(`p${i}@example.com`, [{ slug: "a", name: "A" }, { slug: "b", name: "B" }], ["Turtle"]);
    }
    const confirms = env.OUTBOX.length;

    // 3 a.m. Chicago: calendars refresh, nothing is sent.
    const early = await runScheduled(env, new Date("2026-12-15T09:00:00Z"));
    assert.equal(early.fetched, 2);
    assert.equal(early.emailed, 0);

    // Cap leaves room for only 2 alerts today (limit 7 - reserve 0 - 5 confirmations).
    env.DAILY_EMAIL_LIMIT = "7";
    env.CONFIRM_RESERVE = "0";
    const s = await runScheduled(env, NOON);
    assert.equal(s.fetched, 0, "calendars are cached for the day");
    assert.equal(s.emailed, 2);
    assert.equal(s.deferred, 3);
    const alert = env.OUTBOX[confirms];
    assert.match(alert.text, /Wednesday, Dec 16: Turtle at A/);
    assert.match(alert.text, /Friday, Dec 18: Turtle at B/);

    // Next day the rest go out, and the first two don't get repeats.
    const next = await runScheduled(env, new Date("2026-12-16T18:00:00Z"));
    assert.equal(next.emailed, 3);
});

test("calendar fetches are batched per run", async () => {
    env.FETCH_BATCH = "2";
    for (const s of ["a", "b", "c"]) pages.set(s, restaurantPage([["2026-12-16", "Turtle"]]));
    await subscribeAndConfirm("pat@example.com", [{ slug: "a" }, { slug: "b" }, { slug: "c" }], ["Turtle"]);
    const s1 = await runScheduled(env, NOON);
    assert.equal(s1.fetched, 2);
    assert.equal(s1.emailed, 0, "waits until all three locations are fresh");
    const s2 = await runScheduled(env, NOON);
    assert.equal(s2.fetched, 1);
    assert.equal(s2.emailed, 1);
});

test("a broken restaurant page is not retried all day", async () => {
    await subscribeAndConfirm("pat@example.com", [{ slug: "gone" }], ["Turtle"]);
    assert.equal((await runScheduled(env, NOON)).fetchErrors, 1);
    assert.equal((await runScheduled(env, NOON)).fetchErrors, 0);
    assert.deepEqual(fetchedSlugs, ["gone"]);
});
