import { test } from "node:test";
import assert from "node:assert/strict";
import {
    parseRestaurantPage, parseLocatorResponse, flavorKey, slugOf, todayAt, addDays, isClosedFlavor,
    upcoming, matchFavorites, locatorUrl, fetchRestaurant, NotFoundError, ParseError, parseSitemapRestaurants, WrongRestaurantError,
} from "../src/index.js";

// Hand-built to match the shape of culvers.com's restaurant page data.
function page(customData) {
    const json = JSON.stringify({ props: { pageProps: { page: { customData } } } });
    return `<html><body><script id="__NEXT_DATA__" type="application/json">${json}</script></body></html>`;
}

const details = {
    name: "Culver's of Testville - Main St",
    urlSlug: "testville-main-st",
    guestFacingLine1: "Main St",
    guestFacingLine2: "Testville, WI",
    streetAddress: "1 Main St", city: "Testville", state: "WI", zip: "53000", country: "US",
    telephone: "(555) 555-0100",
    latitude: 43.1, longitude: -89.4,
    timeZoneOffset: -6,
    isOpenNow: true,
    isTemporaryClosed: false,
    onlineOrderUrl: "https://orderonline.culvers.com/menu/testville-main-st",
    hoursOverrides: [{ businessDate: "2026-12-25", allDayClosureFlag: true, overrideExternalMessageText: "Merry Christmas!" }],
    flavors: [
        { calendarDate: "2026-12-15T00:00:00", name: "Georgia Peach", urlSlug: "georgia-peach", description: "Peachy.", image: { imagePath: "https://cdn.culvers.com/menu-item-detail/img-Georgia-Peach1.png" } },
    ],
};

const calendar = {
    flavors: [
        { onDate: "2026-01-01T00:00:00", title: "z *Restaurant Closed Today", urlSlug: "restaurant-closed", image: { src: "x.png" } },
        { onDate: "2026-12-15T00:00:00", title: "Old Name", urlSlug: "old", image: { src: "old.png" } },
        { onDate: "2026-12-16T00:00:00", title: "OREO® Cookie Cheesecake", urlSlug: "oreo-cookie-cheesecake", description: "Cheesecake.", image: { src: "https://cdn.culvers.com/menu-item-detail/img-Oreo.png" } },
        { onDate: "2026-12-25T00:00:00", title: "Turtle", urlSlug: "turtle", image: { src: "turtle.png" } },
    ],
};

test("parseRestaurantPage reads restaurant and merged, sorted flavors", () => {
    const { restaurant, flavors } = parseRestaurantPage(page({ restaurantDetails: details, restaurantCalendar: calendar }));
    assert.equal(restaurant.slug, "testville-main-st");
    assert.equal(restaurant.name, "Main St, Testville, WI");
    assert.equal(restaurant.utcOffset, -6);
    assert.equal(restaurant.url, "https://www.culvers.com/restaurants/testville-main-st");
    assert.deepEqual(flavors.map(f => f.date), ["2026-01-01", "2026-12-15", "2026-12-16", "2026-12-25"]);

    assert.equal(flavors[0].closed, true);
    assert.equal(flavors[0].name, null);
    // Details override the calendar on the same date.
    assert.equal(flavors[1].name, "Georgia Peach");
    assert.equal(flavors[1].image, "https://cdn.culvers.com/menu-item-detail/img-Georgia-Peach1.png");
    // Holiday closures win over a listed flavor.
    assert.equal(flavors[3].closed, true);
    assert.equal(flavors[3].note, "Merry Christmas!");
});

test("parseRestaurantPage rejects pages without data", () => {
    assert.throws(() => parseRestaurantPage("<html></html>"), ParseError);
    assert.throws(() => parseRestaurantPage(page({})), ParseError);
});

test("\"z *\" placeholder entries are closed days with a note", () => {
    const { flavors } = parseRestaurantPage(page({
        restaurantDetails: { ...details, flavors: [], hoursOverrides: [] },
        restaurantCalendar: { flavors: [
            { onDate: "2026-12-20T00:00:00", title: "z *Restaurant Coming Soon!", urlSlug: "coming-soon", image: { src: "x.png" } },
            { onDate: "2026-12-21T00:00:00", title: "z *Closed Today for Remodel!", urlSlug: "remodel", image: { src: "x.png" } },
            { onDate: "2026-12-22T00:00:00", title: "z *Restaurant Closed Today", urlSlug: "restaurant-closed", image: { src: "x.png" } },
            { onDate: "2026-12-23T00:00:00", title: "Zebra Fudge", urlSlug: "zebra-fudge", image: { src: "z.png" } },
        ] },
    }));
    assert.deepEqual(flavors.map(f => [f.date, f.closed, f.name, f.note ?? null]), [
        ["2026-12-20", true, null, "Restaurant Coming Soon!"],
        ["2026-12-21", true, null, "Closed Today for Remodel!"],
        ["2026-12-22", true, null, null],
        ["2026-12-23", false, "Zebra Fudge", null],
    ]);
    assert.equal(isClosedFlavor("z*Anything"), true);
    assert.equal(isClosedFlavor("Zesty Lemon"), false);
});

test("relative image paths get the CDN origin", () => {
    const { flavors } = parseRestaurantPage(page({
        restaurantDetails: { ...details, flavors: [], hoursOverrides: [] },
        restaurantCalendar: { flavors: [{ onDate: "2026-12-20T00:00:00", title: "Turtle", urlSlug: "turtle", image: { src: "img-Turtle.png" } }] },
    }));
    assert.equal(flavors[0].image, "https://cdn.culvers.com/menu-item-detail/img-Turtle.png");
});

test("upcoming uses the restaurant's own date", () => {
    const parsed = parseRestaurantPage(page({ restaurantDetails: details, restaurantCalendar: calendar }));
    // 03:00 UTC on Dec 16 is still Dec 15 at UTC-6.
    const view = upcoming(parsed, { now: new Date("2026-12-16T03:00:00Z"), days: 2 });
    assert.equal(view.today, "2026-12-15");
    assert.equal(view.todayFlavor.name, "Georgia Peach");
    assert.deepEqual(view.flavors.map(f => f.date), ["2026-12-15", "2026-12-16"]);
});

test("flavorKey and matchFavorites match names loosely", () => {
    assert.equal(flavorKey("OREO® Cookie Overload"), flavorKey("oreo cookie overload"));
    assert.equal(flavorKey("Really Reese's"), flavorKey("really reeses"));
    const parsed = parseRestaurantPage(page({ restaurantDetails: details, restaurantCalendar: calendar }));
    assert.deepEqual(matchFavorites(parsed.flavors, ["oreo cookie cheesecake", "Turtle"]).map(f => f.date), ["2026-12-16"]);
});

test("slugOf handles urls, objects and slugs", () => {
    assert.equal(slugOf("https://www.culvers.com/restaurants/madison-northport/?tab=current"), "madison-northport");
    assert.equal(slugOf({ url: "https://www.culvers.com/restaurants/abc" }), "abc");
    assert.equal(slugOf({ slug: "xyz" }), "xyz");
    assert.equal(slugOf("plain-slug"), "plain-slug");
    assert.equal(slugOf("comstock_park"), "comstock_park");
});

test("dates", () => {
    assert.equal(todayAt(-5, new Date("2026-12-16T04:59:00Z")), "2026-12-15");
    assert.equal(todayAt(-5, new Date("2026-12-16T05:00:00Z")), "2026-12-16");
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("locatorUrl", () => {
    assert.equal(locatorUrl({ query: "53704" }), "https://www.culvers.com/api/locator/getLocations?location=53704");
    assert.equal(locatorUrl({ lat: 43, lon: -89.5 }, 5), "https://www.culvers.com/api/locator/getLocations?lat=43&long=-89.5&limit=5");
    assert.throws(() => locatorUrl({}));
});

test("parseLocatorResponse", () => {
    const list = parseLocatorResponse({
        isSuccessful: true,
        data: {
            geofences: [{
                description: "Madison, WI - Northport Dr",
                geometryCenter: { type: "Point", coordinates: [-89.37, 43.13] },
                metadata: {
                    slug: "madison-northport", street: "1325 Northport Drive", city: "Madison", state: "WI", postalCode: "53704",
                    utcOffset: -6, flavorOfDayName: "Caramel Peanut Buttercup", flavorOfTheDayDescription: "Yum.",
                    flavorOfDaySlug: "caramel-peanut-butter.png",
                },
            }, { description: "no slug", metadata: {} }],
        },
    });
    assert.equal(list.length, 1);
    assert.equal(list[0].lat, 43.13);
    assert.equal(list[0].lon, -89.37);
    assert.equal(list[0].today.name, "Caramel Peanut Buttercup");
    assert.equal(list[0].today.image, "https://cdn.culvers.com/menu-item-detail/caramel-peanut-butter.png");
});

test("parseSitemapRestaurants keeps only restaurant pages", () => {
    const xml = `<urlset>
        <url><loc>https://www.culvers.com/</loc></url>
        <url><loc>https://www.culvers.com/restaurants/madison-northport</loc></url>
        <url><loc>https://www.culvers.com/restaurants/comstock_park/</loc></url>
        <url><loc>https://www.culvers.com/restaurants/madison-northport</loc></url>
        <url><loc>https://www.culvers.com/flavor-of-the-day/turtle</loc></url>
    </urlset>`;
    assert.deepEqual(parseSitemapRestaurants(xml), ["comstock_park", "madison-northport"]);
});

test("fetchRestaurant rejects another restaurant's page", async () => {
    const other = page({ restaurantDetails: { ...details, urlSlug: "west-baraboo" }, restaurantCalendar: calendar });
    const fetchOther = async () => new Response(other);
    await assert.rejects(fetchRestaurant("lenexa", { fetch: fetchOther }), WrongRestaurantError);
    const ok = await fetchRestaurant("west-baraboo", { fetch: fetchOther });
    assert.equal(ok.restaurant.slug, "west-baraboo");
    // Following a redirect to a renamed restaurant is fine.
    const redirected = async () => Object.defineProperty(new Response(other), "url", { value: "https://www.culvers.com/restaurants/west-baraboo" });
    assert.equal((await fetchRestaurant("old-name", { fetch: redirected })).restaurant.slug, "west-baraboo");
});

test("fetchRestaurant retries a wrong page up to 3 tries in all, then gives up", async () => {
    const wrong = page({ restaurantDetails: { ...details, urlSlug: "south-haven" }, restaurantCalendar: calendar });
    const right = page({ restaurantDetails: { ...details, urlSlug: "chanhassen" }, restaurantCalendar: calendar });

    // Wrong twice, then right: the last retry succeeds.
    let calls = 0;
    const flaky = async () => new Response(calls++ < 2 ? wrong : right);
    assert.equal((await fetchRestaurant("chanhassen", { fetch: flaky })).restaurant.slug, "chanhassen");
    assert.equal(calls, 3);

    // Wrong three times: error, and no fourth request.
    calls = 0;
    const alwaysWrong = async () => { calls++; return new Response(wrong); };
    await assert.rejects(fetchRestaurant("chanhassen", { fetch: alwaysWrong }), WrongRestaurantError);
    assert.equal(calls, 3);

    // Other errors aren't retried.
    calls = 0;
    const down = async () => { calls++; return new Response("", { status: 500 }); };
    await assert.rejects(fetchRestaurant("chanhassen", { fetch: down }), /HTTP 500/);
    assert.equal(calls, 1);
});

test("fetchRestaurant rejects another restaurant's calendar, even with the right details", async () => {
    const cal = slug => ({ ...calendar, restaurant: { id: 1, title: "x", slug } });
    const mixed = page({ restaurantDetails: details, restaurantCalendar: cal("conroe") });
    const right = page({ restaurantDetails: details, restaurantCalendar: cal("testville-main-st") });

    let calls = 0;
    const alwaysMixed = async () => { calls++; return new Response(mixed); };
    await assert.rejects(fetchRestaurant("testville-main-st", { fetch: alwaysMixed }), /flavor calendar for "conroe"/);
    assert.equal(calls, 3, "three tries");

    const parsed = await fetchRestaurant("testville-main-st", { fetch: async () => new Response(right) });
    assert.equal(parsed.calendarFor, "testville-main-st");
    // Pages without a calendar owner (older layout) are still accepted.
    assert.equal((await fetchRestaurant("testville-main-st", { fetch: async () => new Response(page({ restaurantDetails: details, restaurantCalendar: calendar })) })).calendarFor, null);
});

test("fetchRestaurant maps 404 and rejects bad slugs", async () => {
    const fetch404 = async () => new Response("nope", { status: 404 });
    await assert.rejects(fetchRestaurant("missing", { fetch: fetch404 }), NotFoundError);
    await assert.rejects(fetchRestaurant("../etc", { fetch: fetch404 }), NotFoundError);
});
