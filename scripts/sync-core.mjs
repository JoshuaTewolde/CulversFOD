// Copies core/src into extension/lib/core, since a packaged browser extension
// can't import from outside its own folder. Run `npm run sync-core` after
// changing core; `npm test` runs this with --check and fails if the copy is stale.
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = `${root}core/src/`;
const dest = `${root}extension/lib/core/`;
const check = process.argv.includes("--check");
const header = "// GENERATED from core/src by scripts/sync-core.mjs. Edit core/src, then run `npm run sync-core`.\n";

let stale = [];
await mkdir(dest, { recursive: true });
for (const name of (await readdir(src)).filter(n => n.endsWith(".js"))) {
    const want = header + await readFile(src + name, "utf8");
    const have = await readFile(dest + name, "utf8").catch(() => null);
    const norm = s => s?.replace(/\r\n/g, "\n");
    if (norm(have) === norm(want)) continue; // git may convert line endings on checkout
    if (check) stale.push(name);
    else { await writeFile(dest + name, want); console.log(`synced ${name}`); }
}
if (stale.length) {
    console.error(`extension/lib/core is out of date (${stale.join(", ")}). Run: npm run sync-core`);
    process.exit(1);
}
