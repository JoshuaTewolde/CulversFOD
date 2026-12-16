chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === "fetchFlavor") {
        fetch(message.url)
            .then(res => res.text())
            .then(text => sendResponse({ html: text }))
            .catch(err => sendResponse({ error: err.toString() }));
        return true; // keep message channel open for async sendResponse
    }

    if (message.action === "searchLocations") {
        const queryUrl = message.query
            ? `https://www.culvers.com/api/locator/getLocations?location=${encodeURIComponent(message.query)}`
            : `https://www.culvers.com/api/locator/getLocations?lat=${message.lat}&long=${message.long}`;

        fetch(queryUrl)
            .then(res => res.json())
            .then(data => sendResponse({ data }))
            .catch(err => sendResponse({ error: err.toString() }));
        return true;
    }
});

// ---------- Favorite flavor watch ----------
// Once a day per saved location, read the flavor calendar from culvers.com.
// Notify once for each upcoming favorite in the next 7 days, and turn the toolbar
// icon blue while a favorite is today's flavor at any saved location.

const WATCH_ALARM = "favoriteWatch";
const LOOKAHEAD_DAYS = 7;
const CULVERS_HOST = { origins: ["https://www.culvers.com/*"] };
const DEFAULT_ICON = { 16: "images/icon16.png", 32: "images/icon32.png" };
const FAVORITE_ICON = { 16: "images/icon16-favorite.png", 32: "images/icon32-favorite.png" };

function localDateString(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function upcomingDates(days) {
    const out = [];
    const d = new Date();
    for (let i = 0; i < days; i++) {
        out.push(localDateString(d));
        d.setDate(d.getDate() + 1);
    }
    return out;
}

// "OREO® Cookie Overload" and "Oreo cookie overload" should match.
function flavorKey(name) {
    return String(name).normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[®™©�]/g, "")
        .replace(/&/g, "and").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function slugOf(loc) {
    if (typeof loc === "string") return loc.replace("https://www.culvers.com/restaurants/", "").replace(/\/$/, "");
    return loc.slug || (loc.url || "").replace("https://www.culvers.com/restaurants/", "").replace(/\/$/, "");
}

function nameOf(loc, slug) {
    return (typeof loc === "object" && loc.name) || slug.replace(/-/g, " ");
}

// Reads [{date, name}] from the calendar data embedded in a restaurant page.
function parseCalendar(html) {
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) throw new Error("No calendar data on restaurant page");
    const custom = JSON.parse(m[1])?.props?.pageProps?.page?.customData || {};
    const out = new Map();
    for (const f of custom.restaurantCalendar?.flavors || []) {
        if (f?.onDate && f?.title) out.set(f.onDate.slice(0, 10), f.title);
    }
    for (const f of custom.restaurantDetails?.flavors || []) {
        const date = f?.calendarDate?.slice(0, 10);
        if (date && f?.name && !out.has(date)) out.set(date, f.name);
    }
    return [...out].map(([date, name]) => ({ date, name }));
}

async function getCalendar(slug, cache, today) {
    const cached = cache[slug];
    if (cached && cached.fetchedOn === today) return cached.entries;
    try {
        const res = await fetch(`https://www.culvers.com/restaurants/${encodeURIComponent(slug)}?tab=upcoming`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const entries = parseCalendar(await res.text()).filter(e => e.date >= today);
        cache[slug] = { fetchedOn: today, entries };
        return entries;
    } catch (err) {
        console.error(`Flavor calendar failed for ${slug}:`, err);
        // Don't retry until tomorrow; keep whatever we had.
        cache[slug] = { fetchedOn: today, entries: cached?.entries || [] };
        return cache[slug].entries;
    }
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
    const wanted = new Set(favoriteFlavors.map(flavorKey));

    if (wanted.size === 0 || locations.length === 0 || !(await chrome.permissions.contains(CULVERS_HOST))) {
        await setFavoriteIcon([]);
        return;
    }

    const today = localDateString();
    const dates = new Set(upcomingDates(LOOKAHEAD_DAYS));
    const store = await chrome.storage.local.get({ calendarCache: {}, notifiedFavorites: {} });
    const cache = store.calendarCache;
    const notified = store.notifiedFavorites;

    const matches = [];
    const slugs = new Set();
    for (const loc of locations) {
        const slug = slugOf(loc);
        if (!slug || slugs.has(slug)) continue;
        slugs.add(slug);
        for (const e of await getCalendar(slug, cache, today)) {
            if (dates.has(e.date) && wanted.has(flavorKey(e.name))) {
                matches.push({ slug, location: nameOf(loc, slug), date: e.date, name: e.name });
            }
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
            const when = m.date === today ? "today"
                : new Date(`${m.date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
            chrome.notifications.create(`fav|${m.slug}|${m.date}|${Date.now()}`, {
                type: "basic",
                iconUrl: "images/icon128-favorite.png",
                title: m.date === today ? `${m.name} is today's flavor` : `${m.name} is coming ${when}`,
                message: `at ${m.location}`,
            });
        }
    }

    await chrome.storage.local.set({ calendarCache: cache, notifiedFavorites: notified });
    await setFavoriteIcon(matches.filter(m => m.date === today));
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
    chrome.tabs.create({ url: `https://www.culvers.com/restaurants/${slug}?tab=upcoming` });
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
