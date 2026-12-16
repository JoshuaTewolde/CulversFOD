// Favorite Flavors on the options page. The background script watches saved
// locations for these flavors (icon color and notifications).

let favoriteFlavors = [];
let flavorChoices = [];

document.addEventListener("DOMContentLoaded", async () => {
    const [list, stored] = await Promise.all([
        fetch("AllCulversFOD.txt").then(r => r.text()).catch(() => ""),
        chrome.storage.sync.get({ favoriteFlavors: [], notifyFavorites: true }),
    ]);
    flavorChoices = list.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    favoriteFlavors = stored.favoriteFlavors;
    for (const f of favoriteFlavors) if (!flavorChoices.includes(f)) flavorChoices.push(f);
    renderFavorites();

    const notify = document.getElementById("notifyFavorites");
    notify.checked = stored.notifyFavorites;
    notify.addEventListener("change", () => {
        chrome.storage.sync.set({ notifyFavorites: notify.checked });
        showToast(notify.checked ? "Notifications on" : "Notifications off");
    });

    document.getElementById("addOtherFlavorBtn").addEventListener("click", addOtherFlavor);
    document.getElementById("otherFlavorInput").addEventListener("keydown", e => {
        if (e.key === "Enter") { e.preventDefault(); addOtherFlavor(); }
    });
});

function renderFavorites() {
    const container = document.getElementById("favoriteList");
    container.innerHTML = "";
    for (const flavor of flavorChoices) {
        const label = document.createElement("label");
        label.className = "choice";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = favoriteFlavors.includes(flavor);
        input.addEventListener("change", () => toggleFavorite(flavor, input.checked));
        label.append(input, document.createTextNode(flavor));
        container.append(label);
    }
    document.getElementById("favoriteCount").textContent = `(${favoriteFlavors.length})`;
}

function toggleFavorite(flavor, on) {
    favoriteFlavors = on ? [...new Set([...favoriteFlavors, flavor])] : favoriteFlavors.filter(f => f !== flavor);
    chrome.storage.sync.set({ favoriteFlavors });
    renderFavorites();
}

function addOtherFlavor() {
    const input = document.getElementById("otherFlavorInput");
    const name = input.value.trim().replace(/\s+/g, " ");
    if (!name) return;
    const existing = flavorChoices.find(f => f.toLowerCase() === name.toLowerCase());
    if (!existing) flavorChoices.push(name);
    input.value = "";
    toggleFavorite(existing || name, true);
    showToast(`Added ${existing || name}`);
}
