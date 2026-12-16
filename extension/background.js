import { fetchRestaurant, upcoming, matchFavorites, flavorKey, slugOf, todayAt, restaurantUrl } from "./lib/core/index.js";

// ---------- Favorite flavor watch ----------
// Once a day per saved location, read the flavor calendar from culvers.com.
// Notify once for each upcoming favorite in the next 7 days, and turn the toolbar
// icon blue while a favorite is today's flavor at any saved location.

const WATCH_ALARM = "favoriteWatch";
const LOOKAHEAD_DAYS = 7;
const CULVERS_HOST = { origins: ["https://www.culvers.com/*"] };
const DEFAULT_ICON = { 16: "images/icon16.png", 32: "images/icon32.png" };
const FAVORITE_ICON = { 16: "images/icon16-favorite.png", 32: "images/icon32-favorite.png" };

function nameOf(loc, slug) {
    return (typeof loc === "object" && loc.name) || slug.replace(/-/g, " ");
}

// One restaurant fetch per location per day; on failure keep what we had and
// don't retry until tomorrow.
async function getCalendar(slug, cache, localToday) {
    const cached = cache[slug];
    // (Caches from before 1.1 have no `flavors`; treat them as stale.)
    if (cached?.flavors && cached.fetchedOn === localToday) return cached;
    try {
        const parsed = await fetchRestaurant(slug);
        const restaurantToday = todayAt(parsed.restaurant.utcOffset);
        cache[slug] = {
            fetchedOn: localToday,
            utcOffset: parsed.restaurant.utcOffset,
            flavors: parsed.flavors.filter(f => f.date >= restaurantToday),
        };
    } catch (err) {
        console.error(`Flavor calendar failed for ${slug}:`, err);
        cache[slug] = { fetchedOn: localToday, utcOffset: cached?.utcOffset ?? null, flavors: cached?.flavors || [] };
    }
    return cache[slug];
}

let watchRunning = null;
function checkFavorites() {
    // Coalesce overlapping triggers (alarm + storage change) into one run.
    if (!watchRunning) watchRunning = runFavoriteCheck().finally(() => { watchRunning = null; });
    return watchRunning;
}

async function runFavoriteCheck() {
    const { locations = [], favoriteFlavors = [], notifyFavorites = true } =
        await chrome.storage.sync.get({ locations: [], favoriteFlavors: [], notifyFavorites: true });
    if (favoriteFlavors.length === 0 || locations.length === 0 || !(await chrome.permissions.contains(CULVERS_HOST))) {
        await setFavoriteIcon([]);
        return;
    }

    const today = todayAt(null); // the browser's own date, for once-a-day bookkeeping
    const store = await chrome.storage.local.get({ calendarCache: {}, notifiedFavorites: {} });
    const cache = store.calendarCache;
    const notified = store.notifiedFavorites;

    const matches = [];
    const slugs = new Set();
    for (const loc of locations) {
        const slug = slugOf(loc);
        if (!slug || slugs.has(slug)) continue;
        slugs.add(slug);
        const calendar = await getCalendar(slug, cache, today);
        // Flavor dates are the restaurant's own, so its "today" flips at its midnight.
        const view = upcoming({ restaurant: { utcOffset: calendar.utcOffset }, flavors: calendar.flavors }, { days: LOOKAHEAD_DAYS });
        for (const f of matchFavorites(view.flavors, favoriteFlavors)) {
            matches.push({ slug, location: nameOf(loc, slug), date: f.date, name: f.name, isToday: f.date === view.today });
        }
    }

    // Forget removed locations and past notifications.
    for (const slug of Object.keys(cache)) if (!slugs.has(slug)) delete cache[slug];
    for (const key of Object.keys(notified)) if (notified[key] < today) delete notified[key];

    if (notifyFavorites) {
        for (const m of matches) {
            const key = `${m.slug}|${m.date}|${flavorKey(m.name)}`;
            if (notified[key]) continue;
            notified[key] = m.date;
            const when = m.isToday ? "today"
                : new Date(`${m.date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
            chrome.notifications.create(`fav|${m.slug}|${m.date}|${Date.now()}`, {
                type: "basic",
                iconUrl: "images/icon128-favorite.png",
                title: m.isToday ? `${m.name} is today's flavor` : `${m.name} is coming ${when}`,
                message: `at ${m.location}`,
            });
        }
    }

    await chrome.storage.local.set({ calendarCache: cache, notifiedFavorites: notified });
    await setFavoriteIcon(matches.filter(m => m.isToday));
}

async function setFavoriteIcon(todayMatches) {
    if (todayMatches.length) {
        await chrome.action.setIcon({ path: FAVORITE_ICON });
        const lines = todayMatches.map(m => `${m.name} at ${m.location}`);
        await chrome.action.setTitle({ title: `Favorite today: ${lines.join("; ")}` });
    } else {
        await chrome.action.setIcon({ path: DEFAULT_ICON });
        await chrome.action.setTitle({ title: "Culver's FOD" });
    }
}

chrome.notifications.onClicked.addListener(id => {
    const [kind, slug] = id.split("|");
    if (kind !== "fav") return;
    chrome.tabs.create({ url: restaurantUrl(slug, "upcoming") });
    chrome.notifications.clear(id);
});

chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === WATCH_ALARM) checkFavorites();
});

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && (changes.locations || changes.favoriteFlavors || changes.notifyFavorites)) checkFavorites();
});

chrome.permissions.onAdded?.addListener(() => checkFavorites());

function startFavoriteWatch() {
    chrome.alarms.create(WATCH_ALARM, { delayInMinutes: 1, periodInMinutes: 60 });
    checkFavorites();
}
chrome.runtime.onInstalled.addListener(startFavoriteWatch);
chrome.runtime.onStartup.addListener(startFavoriteWatch);
