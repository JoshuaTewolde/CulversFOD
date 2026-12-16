// Checks the parser against the real culvers.com. Not part of `npm test`, since
// it needs the network: run `npm run smoke -w core` after Culver's changes their site.
import { fetchRestaurant, searchRestaurants, upcoming } from "../src/index.js";

const results = await searchRestaurants({ query: process.argv[2] || "53704" }, { limit: 3 });
if (!results.length) throw new Error("Locator returned no restaurants");
console.log("Search:", results.map(r => `${r.slug} (${r.today?.name ?? "no flavor"})`).join(", "));

const parsed = await fetchRestaurant(results[0].slug);
const view = upcoming(parsed, { days: 7 });
if (!view.flavors.length) throw new Error("No upcoming flavors parsed");
console.log(`${parsed.restaurant.name} — today (${view.today}): ${view.todayFlavor?.name ?? "closed/unknown"}`);
for (const f of view.flavors) console.log(`  ${f.date}  ${f.closed ? "(closed)" : f.name}`);
