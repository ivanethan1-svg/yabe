/**
 * Brings the database up to date with the files in ./drizzle. Run with `npm run db:migrate`.
 *
 * Why not `drizzle-kit migrate`: it only applies files NEWER than the newest one already in
 * the database. If two branches each add a migration and they merge in the other order, the
 * older-dated one is skipped silently and the site runs without its tables. This script applies
 * every file that isn't recorded yet, whatever its date, and fails loudly if anything is off.
 *
 * Safety rules it enforces:
 * - On Vercel it only touches the database for the production deploy (VERCEL_ENV=production).
 *   Preview builds never migrate, so an unmerged branch can't change the live database.
 * - One deploy at a time: a database lock stops two deploys migrating at once.
 * - All pending files run in one transaction: either every one applies or none does, and a
 *   failure stops the deploy so the old version keeps serving.
 * - It writes to drizzle's own table (drizzle.__drizzle_migrations), so the records it keeps are
 *   the same ones drizzle-kit kept before. A file counts as applied when its journal timestamp
 *   ("when") is recorded there.
 */
import "dotenv/config";
import fs from "node:fs";
import { readMigrationFiles } from "drizzle-orm/migrator";
import postgres from "postgres";

const FOLDER = "./drizzle";
// Any fixed number: the key for "a deploy is migrating right now".
const LOCK_KEY = 7_221_986;

async function main() {
  if (process.env.VERCEL && process.env.VERCEL_ENV !== "production") {
    console.log(`Migrations skipped: this is a ${process.env.VERCEL_ENV ?? "non-production"} build, not production.`);
    return;
  }
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");

  const files = readMigrationFiles({ migrationsFolder: FOLDER });
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`select pg_advisory_lock(${LOCK_KEY})`;
    await sql`create schema if not exists drizzle`;
    await sql`create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`;

    const rows = await sql<{ created_at: string }[]>`select created_at from drizzle.__drizzle_migrations`;
    const done = new Set(rows.map((r) => Number(r.created_at)));
    const pending = files.filter((f) => !done.has(f.folderMillis));

    if (pending.length === 0) {
      console.log(`Database is up to date (${files.length} migrations).`);
      return;
    }
    await sql.begin(async (tx) => {
      for (const f of pending) {
        for (const statement of f.sql) {
          if (statement.trim()) await tx.unsafe(statement);
        }
        await tx`insert into drizzle.__drizzle_migrations (hash, created_at) values (${f.hash}, ${f.folderMillis})`;
      }
    });
    const tags = journalTags();
    console.log(`Applied ${pending.length} migration(s): ${pending.map((f) => tags.get(f.folderMillis) ?? f.folderMillis).join(", ")}`);
  } finally {
    await sql`select pg_advisory_unlock(${LOCK_KEY})`.catch(() => {});
    await sql.end();
  }
}

function journalTags() {
  // Only for the log line: maps each file's timestamp to its name.
  const journal = JSON.parse(fs.readFileSync(`${FOLDER}/meta/_journal.json`, "utf8")) as {
    entries: { when: number; tag: string }[];
  };
  return new Map(journal.entries.map((e) => [e.when, e.tag]));
}

main().catch((e) => {
  console.error("Migration failed. Nothing was changed; the deploy stops here.");
  console.error(e);
  process.exit(1);
});
