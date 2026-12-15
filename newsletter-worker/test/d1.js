// Minimal stand-in for Cloudflare D1, backed by node:sqlite, for tests.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

class Stmt {
    constructor(db, sql) { this.db = db; this.sql = sql; this.args = []; }
    bind(...args) { const s = new Stmt(this.db, this.sql); s.args = args; return s; }
    // D1 supports numbered ?1 params (reusable, any order); node:sqlite here doesn't,
    // so rewrite them to plain ? and line the values up in order of appearance.
    #prep() {
        const order = [];
        const sql = this.sql.replace(/\?(\d+)/g, (_, n) => { order.push(Number(n) - 1); return "?"; });
        const args = order.length ? order.map(i => this.args[i]) : this.args;
        return { stmt: this.db.prepare(sql), args };
    }
    async first() { const { stmt, args } = this.#prep(); return stmt.get(...args) ?? null; }
    async all() { const { stmt, args } = this.#prep(); return { results: stmt.all(...args), success: true }; }
    async run() { const { stmt, args } = this.#prep(); const r = stmt.run(...args); return { success: true, meta: { changes: Number(r.changes) } }; }
}

export function makeD1() {
    const db = new DatabaseSync(":memory:");
    db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
    return {
        raw: db,
        prepare: sql => new Stmt(db, sql),
        async batch(stmts) {
            db.exec("BEGIN");
            try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec("COMMIT"); return out; }
            catch (e) { db.exec("ROLLBACK"); throw e; }
        },
    };
}
