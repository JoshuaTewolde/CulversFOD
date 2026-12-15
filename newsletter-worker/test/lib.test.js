import { test } from "node:test";
import assert from "node:assert/strict";
import {
    validateSubscription, normalizeFlavor, makeConfirmToken, verifyConfirmToken,
    makeUnsubToken, verifyUnsubToken, localDate, dateRange, parseCalendar, findAlerts,
    renderAlertEmail, CONFIRM_TTL_MS,
} from "../src/lib.js";
import { restaurantPage } from "./fixtures.js";

const SECRET = "test-secret-that-is-long-enough";
const loc = (slug, name = slug) => ({ slug, name });

test("validateSubscription accepts a good request and normalizes it", () => {
    const r = validateSubscription({ email: "  Pat@Example.COM ", locations: [loc("aberdeen", "Aberdeen")], flavors: ["Turtle", "turtle", "Butter Pecan"] });
    assert.deepEqual(r.value, { email: "pat@example.com", locations: [{ slug: "aberdeen", name: "Aberdeen" }], flavors: ["Turtle", "Butter Pecan"] });
});

test("validateSubscription enforces limits", () => {
    const base = { email: "a@b.co", locations: [loc("x")], flavors: ["Turtle"] };
    assert.ok(validateSubscription({ ...base, email: "nope" }).error);
    assert.ok(validateSubscription({ ...base, locations: [] }).error);
    assert.ok(validateSubscription({ ...base, locations: [loc("../etc")] }).error);
    assert.ok(validateSubscription({ ...base, locations: ["a", "b", "c", "d"].map(s => loc(s)) }).error);
    assert.ok(validateSubscription({ ...base, flavors: [] }).error);
    assert.ok(validateSubscription({ ...base, flavors: ["a", "b", "c", "d", "e", "f"] }).error);
    assert.ok(validateSubscription({ ...base, flavors: ["a", "b", "c", "d", "e"] }).value);
});

test("normalizeFlavor ignores trademark marks, case and punctuation", () => {
    assert.equal(normalizeFlavor("OREO® Cookie Overload"), normalizeFlavor("Oreo cookie overload"));
    assert.equal(normalizeFlavor("OREO� REESE'S Cheesecake"), normalizeFlavor("Oreo Reeses Cheesecake"));
    assert.notEqual(normalizeFlavor("Turtle"), normalizeFlavor("Turtle Dove"));
});

test("confirm tokens are bound to id and nonce and expire", async () => {
    const now = 1_800_000_000_000;
    const t = await makeConfirmToken(SECRET, "id1", "n1", now);
    assert.equal(await verifyConfirmToken(SECRET, "id1", "n1", t, now + 1000), true);
    assert.equal(await verifyConfirmToken(SECRET, "id1", "n2", t, now), false);
    assert.equal(await verifyConfirmToken(SECRET, "id2", "n1", t, now), false);
    assert.equal(await verifyConfirmToken(SECRET, "id1", "n1", t, now + CONFIRM_TTL_MS + 1), false);
    assert.equal(await verifyConfirmToken("another-secret-long-enough", "id1", "n1", t, now), false);
});

test("unsubscribe tokens verify only for their id", async () => {
    const t = await makeUnsubToken(SECRET, "id1");
    assert.equal(await verifyUnsubToken(SECRET, "id1", t), true);
    assert.equal(await verifyUnsubToken(SECRET, "id2", t), false);
    assert.equal(await verifyUnsubToken(SECRET, "id1", "garbage"), false);
});

test("localDate uses Central time", () => {
    // 03:00 UTC on Dec 16 is still Dec 15 in Chicago.
    assert.equal(localDate(new Date("2026-12-16T03:00:00Z")), "2026-12-15");
    assert.deepEqual(dateRange("2026-12-30", 3), ["2026-12-30", "2026-12-31", "2027-01-01"]);
});

test("parseCalendar reads the calendar and rejects other pages", () => {
    const cal = parseCalendar(restaurantPage([["2026-12-16", "Turtle"], ["2026-12-15", "Butter Pecan"]]));
    assert.deepEqual(cal, [{ date: "2026-12-15", name: "Butter Pecan" }, { date: "2026-12-16", name: "Turtle" }]);
    assert.throws(() => parseCalendar("<html></html>"));
});

test("findAlerts matches window, flavors and skips already-sent", () => {
    const calendars = new Map([
        ["a", [{ date: "2026-12-15", name: "Turtle" }, { date: "2026-12-20", name: "OREO® Cookie Overload" }, { date: "2026-12-30", name: "Turtle" }]],
        ["b", [{ date: "2026-12-16", name: "Turtle Dove" }, { date: "2026-12-17", name: "Turtle" }]],
    ]);
    const sub = { locations: [loc("a", "A"), loc("b", "B")], flavors: ["Turtle", "Oreo Cookie Overload"] };
    const dates = dateRange("2026-12-15", 7);
    const alerts = findAlerts(sub, calendars, dates, new Set(["a|2026-12-15|turtle"]));
    assert.deepEqual(alerts.map(a => `${a.slug} ${a.date} ${a.name}`), ["b 2026-12-17 Turtle", "a 2026-12-20 OREO® Cookie Overload"]);
});

test("alert email escapes HTML and includes the unsubscribe link", () => {
    const { subject, html, text } = renderAlertEmail({
        alerts: [{ slug: "a", locationName: "<script>", date: "2026-12-17", name: "Turtle" }],
        unsubUrl: "https://x.test/unsubscribe?id=1&t=2",
    });
    assert.equal(subject, "Turtle is coming up at your Culver's");
    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes("https://x.test/unsubscribe?id=1&amp;t=2"));
    assert.ok(text.includes("Thursday, Dec 17: Turtle"));
});
