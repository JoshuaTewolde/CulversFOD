// Runs analytics queries and prints the results as tables.
//
// Queries run on a local copy of the database (backend/.data/culversfod.sqlite),
// not the live one. The free D1 plan allows 5 million rows read per day, shared
// with the crawler, and one careless query can use all of it and stop crawling
// until midnight UTC. A local query costs nothing, however much it reads.
//
//   npm run query -w backend                       list the saved queries
//   npm run query -w backend -- top-flavors        run queries/top-flavors.sql
//   npm run query -w backend -- --sql "SELECT ..." run your own SQL (one line)
//   npm run query -w backend -- --sql my-query.sql run SQL from a file
//   npm run query -w backend -- --refresh          download a fresh copy
//   npm run query -w backend -- --refresh top-flavors
//   npm run query -w backend -- --live crawl-status   run against live D1
//
// The copy is downloaded on first use and only refreshed when asked: a download
// reads every row once (about 1-2% of the daily allowance). Saved queries whose
// first line is "-- live" (cheap ones that need fresh data, like crawl-status)
// always run against live D1.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const backend = fileURLToPath(new URL("..", import.meta.url));
const queriesDir = backend + "queries/";
const dataDir = backend + ".data/";
const copyPath = dataDir + "culversfod.sqlite";

const args = process.argv.slice(2);
const flag = f => { const i = args.indexOf(f); return i >= 0 && args.splice(i, 1).length > 0; };
const refresh = flag("--refresh");
const forceLive = flag("--live");
const sqlAt = args.indexOf("--sql");
const adHoc = sqlAt >= 0 ? args.splice(sqlAt, 2)[1] : null;
const name = args[0]?.replace(/\.sql$/, "").replace(/^.*[\\/]/, "");

const names = readdirSync(queriesDir).filter(f => f.endsWith(".sql")).map(f => f.slice(0, -4)).sort();
if (sqlAt >= 0 && !adHoc) fail('--sql needs the SQL after it, in quotes.');
if (name && !names.includes(name)) fail(`No query "${name}". Queries: ${names.join(", ")}`);

if (refresh) download();
if (!adHoc && !name) {
    if (!refresh) console.log(`Queries: ${names.join(", ")}\nRun one with: npm run query -w backend -- <name>   (see scripts/query.mjs for options)`);
    process.exit(0);
}

// A path to a .sql file is read; npm on Windows mangles multi-line arguments.
const sql = adHoc && /\.sql$/i.test(adHoc.trim()) ? readFileSync(adHoc.trim(), "utf8")
    : adHoc ?? readFileSync(queriesDir + name + ".sql", "utf8");
if (forceLive || /^\s*--\s*live\b/i.test(sql)) runLive(sql);
else runLocal(sql);

function runLocal(sql) {
    if (!existsSync(copyPath)) download();
    const ageMin = Math.round((Date.now() - statSync(copyPath).mtimeMs) / 60000);
    const age = ageMin < 90 ? `${ageMin} min` : `${(ageMin / 60).toFixed(1)} h`;
    console.log(`(local copy from ${age} ago; --refresh for a new one)`);
    const db = new DatabaseSync(copyPath, { readOnly: true });
    for (const statement of splitStatements(sql)) {
        const rows = db.prepare(statement).all();
        if (rows.length) console.table(rows);
    }
}

// Splits SQL into statements at semicolons outside quotes and comments.
function splitStatements(sql) {
    const out = [];
    let cur = "", quote = null;
    for (let i = 0; i < sql.length; i++) {
        const ch = sql[i];
        if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
        if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
        if (ch === "-" && sql[i + 1] === "-") { const end = sql.indexOf("\n", i); i = end < 0 ? sql.length : end; cur += "\n"; continue; }
        if (ch === ";") { if (cur.trim()) out.push(cur); cur = ""; continue; }
        cur += ch;
    }
    if (cur.trim()) out.push(cur);
    return out;
}

function download() {
    mkdirSync(dataDir, { recursive: true });
    const dump = dataDir + "export.sql";
    // An export left by a load that failed in the last hour is reused rather than
    // downloaded (and paid for in reads) again.
    if (existsSync(dump) && Date.now() - statSync(dump).mtimeMs < 3600000) {
        console.log("Loading the export downloaded earlier...");
    } else {
        console.log("Downloading a copy of the live database...");
        wrangler(["d1", "export", "culversfod", "--remote", "--skip-confirmation", `--output=${dump}`], "inherit");
    }
    const tmp = copyPath + ".tmp";
    rmSync(tmp, { force: true });
    rmSync(tmp + "-journal", { force: true });
    const db = new DatabaseSync(tmp);
    // One transaction, no journal: ~50k inserts committed one by one take minutes.
    db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; BEGIN;");
    db.exec(readFileSync(dump, "utf8"));
    db.exec("COMMIT;");
    const days = db.prepare("SELECT COUNT(*) AS n FROM flavor_days").get().n;
    db.close();
    renameSync(tmp, copyPath);
    rmSync(dump, { force: true });
    console.log(`Saved ${copyPath} (${days} flavor-days).`);
}

function runLive(sql) {
    console.log("(live database)");
    // --command rather than --file: with --file, wrangler returns only a summary.
    const out = wrangler(["d1", "execute", "culversfod", "--remote", "--json", `--command=${sql}`]);
    for (const statement of JSON.parse(out.slice(out.indexOf("[")))) {
        if (statement.results?.length) console.table(statement.results);
    }
}

// Runs wrangler's own script with node (no shell), so multi-line SQL passes through intact.
function wrangler(argv, stdio = "pipe") {
    const pkg = createRequire(import.meta.url).resolve("wrangler/package.json");
    const run = spawnSync(process.execPath, [pkg.replace(/package\.json$/, "bin/wrangler.js"), ...argv], {
        cwd: backend,
        stdio: stdio === "inherit" ? ["ignore", "inherit", "inherit"] : "pipe",
        maxBuffer: 64 * 1024 * 1024,
        encoding: "utf8",
        env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    });
    const output = `${run.stdout || ""}${run.stderr || ""}`;
    if (/code: 7500/.test(output)) fail("D1's free daily read limit is used up; live queries (and the crawler) work again after midnight UTC. Local queries still work.");
    if (run.status !== 0) fail(`wrangler failed.\n${output}`);
    return run.stdout || "";
}

function fail(message) {
    console.error(message);
    process.exit(1);
}
