// Runs a saved analytics query from queries/ against the live D1 database and
// prints the results as tables.
//   npm run query -w backend                  list the queries
//   npm run query -w backend -- top-flavors   run queries/top-flavors.sql
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../queries/", import.meta.url));
const names = readdirSync(dir).filter(f => f.endsWith(".sql")).map(f => f.slice(0, -4)).sort();
const name = process.argv[2]?.replace(/\.sql$/, "").replace(/^.*[\\/]/, "");

if (!name || !names.includes(name)) {
    if (name) console.error(`No query "${name}".`);
    console.log(`Queries: ${names.join(", ")}\nRun one with: npm run query -w backend -- <name>`);
    process.exit(name ? 1 : 0);
}

// Run wrangler's own script with node (no shell), so multi-line SQL passes through intact.
// --command rather than --file: with --file, wrangler returns only a summary.
const wranglerPkg = createRequire(import.meta.url).resolve("wrangler/package.json");
const wrangler = wranglerPkg.replace(/package\.json$/, "bin/wrangler.js");
const sql = readFileSync(dir + name + ".sql", "utf8");
const run = spawnSync(process.execPath, [wrangler, "d1", "execute", "culversfod", "--remote", "--json", `--command=${sql}`], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    maxBuffer: 64 * 1024 * 1024,
    encoding: "utf8",
    env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
});
const out = run.stdout || "";
const start = out.indexOf("[");
if (run.status !== 0 || start < 0) {
    console.error(out || run.stderr);
    process.exit(1);
}
for (const statement of JSON.parse(out.slice(start))) {
    if (statement.results?.length) console.table(statement.results);
}
