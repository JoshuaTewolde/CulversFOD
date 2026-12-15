// Flavor Alerts sign-up on the options page. Talks to the server in
// newsletter-worker/. Nothing is sent anywhere until the person submits the form.

const ALERTS_MAX_FLAVORS = 5;
const ALERTS_MAX_LOCATIONS = 3;
// Firefox asks for consent before an extension sends personal data such as an email address.
const ALERTS_DATA_COLLECTION = { data_collection: ["personallyIdentifyingInfo"] };

const alertsState = {
    flavors: [],          // every flavor offered as a choice
    selectedFlavors: new Set(),
    selectedSlugs: new Set(),
    locations: [],
};

document.addEventListener("DOMContentLoaded", async () => {
    if (typeof NEWSLETTER_API_URL !== "string" || !NEWSLETTER_API_URL) return;
    document.getElementById("alertsCard").style.display = "block";

    const [flavorList, stored] = await Promise.all([
        loadFlavorList(),
        chrome.storage.local.get({ flavorAlerts: null }),
    ]);
    const prev = stored.flavorAlerts;
    alertsState.flavors = flavorList;
    if (prev) {
        document.getElementById("alertsEmail").value = prev.email || "";
        (prev.slugs || []).forEach(s => alertsState.selectedSlugs.add(s));
        (prev.flavors || []).forEach(f => {
            alertsState.selectedFlavors.add(f);
            if (!alertsState.flavors.includes(f)) alertsState.flavors.push(f);
        });
    }

    const { locations } = await chrome.storage.sync.get({ locations: [] });
    setAlertLocations(locations);
    renderAlertFlavors();

    // Keep the location choices in step with the Saved Locations list above.
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "sync" && changes.locations) setAlertLocations(changes.locations.newValue || []);
    });

    document.getElementById("alertsAddFlavor").addEventListener("click", addOtherFlavor);
    document.getElementById("alertsOtherFlavor").addEventListener("keydown", e => {
        if (e.key === "Enter") { e.preventDefault(); addOtherFlavor(); }
    });
    document.getElementById("alertsForm").addEventListener("submit", submitAlerts);
});

async function loadFlavorList() {
    try {
        const text = await (await fetch("AllCulversFOD.txt")).text();
        return text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    } catch {
        return [];
    }
}

function setAlertLocations(rawLocations) {
    alertsState.locations = rawLocations.map(normalizeLocation).filter(l => l && l.slug);
    const valid = new Set(alertsState.locations.map(l => l.slug));
    for (const slug of [...alertsState.selectedSlugs]) {
        if (!valid.has(slug)) alertsState.selectedSlugs.delete(slug);
    }
    // Default to the first saved location, the one the popup shows.
    if (alertsState.selectedSlugs.size === 0 && alertsState.locations[0]) {
        alertsState.selectedSlugs.add(alertsState.locations[0].slug);
    }
    renderAlertLocations();
}

function renderChoices(container, items, selected, max, onToggle) {
    container.innerHTML = "";
    for (const item of items) {
        const label = document.createElement("label");
        label.className = "choice";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = selected.has(item.value);
        input.disabled = !input.checked && selected.size >= max;
        input.addEventListener("change", () => onToggle(item.value, input.checked));
        label.append(input, document.createTextNode(item.label));
        container.append(label);
    }
}

function renderAlertLocations() {
    const container = document.getElementById("alertsLocations");
    document.getElementById("alertsNoLocations").style.display = alertsState.locations.length ? "none" : "block";
    renderChoices(
        container,
        alertsState.locations.map(l => ({ value: l.slug, label: l.name })),
        alertsState.selectedSlugs,
        ALERTS_MAX_LOCATIONS,
        (slug, on) => {
            on ? alertsState.selectedSlugs.add(slug) : alertsState.selectedSlugs.delete(slug);
            renderAlertLocations();
        }
    );
}

function renderAlertFlavors() {
    renderChoices(
        document.getElementById("alertsFlavors"),
        alertsState.flavors.map(f => ({ value: f, label: f })),
        alertsState.selectedFlavors,
        ALERTS_MAX_FLAVORS,
        (flavor, on) => {
            on ? alertsState.selectedFlavors.add(flavor) : alertsState.selectedFlavors.delete(flavor);
            renderAlertFlavors();
        }
    );
    document.getElementById("alertsFlavorCount").textContent =
        `(${alertsState.selectedFlavors.size} of ${ALERTS_MAX_FLAVORS} picked)`;
}

function addOtherFlavor() {
    const input = document.getElementById("alertsOtherFlavor");
    const name = input.value.trim().replace(/\s+/g, " ");
    if (!name) return;
    const existing = alertsState.flavors.find(f => f.toLowerCase() === name.toLowerCase());
    if (!existing) alertsState.flavors.push(name);
    const flavor = existing || name;
    if (!alertsState.selectedFlavors.has(flavor)) {
        if (alertsState.selectedFlavors.size >= ALERTS_MAX_FLAVORS) {
            setAlertsStatus(`You can pick up to ${ALERTS_MAX_FLAVORS} flavors. Uncheck one first.`, true);
            renderAlertFlavors();
            return;
        }
        alertsState.selectedFlavors.add(flavor);
    }
    input.value = "";
    setAlertsStatus("");
    renderAlertFlavors();
}

function setAlertsStatus(message, isError = false) {
    const el = document.getElementById("alertsStatus");
    el.textContent = message;
    el.className = isError ? "alerts-status error" : "alerts-status";
}

async function ensureFirefoxDataConsent() {
    // Only Firefox has the data_collection permission; Chrome would reject the key.
    if (typeof browser === "undefined" || !browser.runtime?.getBrowserInfo) return true;
    try {
        // request() resolves true at once if already granted. Don't await anything
        // before it, or Firefox no longer treats it as coming from the click.
        return await browser.permissions.request(ALERTS_DATA_COLLECTION);
    } catch (err) {
        console.error("Data collection permission request failed:", err);
        return false;
    }
}

async function submitAlerts(event) {
    event.preventDefault();
    const email = document.getElementById("alertsEmail").value.trim();
    const locations = alertsState.locations.filter(l => alertsState.selectedSlugs.has(l.slug))
        .map(l => ({ slug: l.slug, name: l.name }));
    const flavors = [...alertsState.selectedFlavors];

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setAlertsStatus("Enter a valid email address.", true);
    if (locations.length === 0) return setAlertsStatus("Pick at least one location.", true);
    if (flavors.length === 0) return setAlertsStatus("Pick at least one flavor.", true);

    // Must run straight from the click, before any other await, for Firefox's prompt to show.
    if (!(await ensureFirefoxDataConsent())) {
        return setAlertsStatus("Firefox needs your permission to send your email address to the alert server.", true);
    }

    const button = document.getElementById("alertsSubmit");
    button.disabled = true;
    setAlertsStatus("Signing you up...");
    try {
        const res = await fetch(`${NEWSLETTER_API_URL.replace(/\/$/, "")}/api/subscribe`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email, locations, flavors }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again later.");

        await chrome.storage.local.set({
            flavorAlerts: { email, slugs: locations.map(l => l.slug), flavors, submittedAt: Date.now() },
        });
        setAlertsStatus(data.message || "Check your email for a link to confirm your alerts.");
    } catch (err) {
        setAlertsStatus(err.message === "Failed to fetch"
            ? "Couldn't reach the alert server. Check your connection and try again."
            : err.message, true);
    } finally {
        button.disabled = false;
    }
}
