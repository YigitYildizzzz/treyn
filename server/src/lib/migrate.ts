import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { closePool, pool } from "../db.ts";

/**
 * Migrations: plain numbered SQL files, applied once, recorded by filename.
 *
 * Each file runs inside its own transaction and the ledger row is written in that same
 * transaction, so a half-applied migration is not a reachable state.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(here, "..", "..", "migrations");

/**
 * A lock id for `pg_advisory_lock`. Arbitrary, but fixed: every process that might
 * migrate has to pick the same number or the lock protects nothing.
 */
const MIGRATION_LOCK = 8_314_072;

export async function migrate(): Promise<string[]> {
  const client = await pool().connect();
  const applied: string[] = [];
  try {
    // Two instances booting together would otherwise both read an empty ledger and both
    // run the same CREATE TABLE. The second one fails, and a deploy that fails half the
    // time is a deploy nobody trusts. The lock is released with the connection.
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();

    const { rows } = await client.query<{ filename: string }>(
      "SELECT filename FROM schema_migrations",
    );
    const done = new Set(rows.map((r) => r.filename));

    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
        console.log(`applied ${file}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${(error as Error).message}`, { cause: error });
      }
    }

    if (applied.length === 0) console.log("no pending migrations");
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => {});
    client.release();
  }
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isEntrypoint) {
  try {
    await migrate();
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
