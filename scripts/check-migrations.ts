/**
 * CI check for the migration files, so mistakes are caught before they reach production:
 * - every journal entry has its .sql file, and every .sql file is in the journal;
 * - names are numbered 0000, 0001, ... with no gaps or repeats;
 * - timestamps ("when") go up in journal order;
 * - with a base branch given (BASE_REF), no migration that already exists there was edited or
 *   deleted. Production has already run those; editing one does nothing there and leaves
 *   production different from a fresh database. Add a new migration instead.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";

const FOLDER = "drizzle";
const journal = JSON.parse(fs.readFileSync(`${FOLDER}/meta/_journal.json`, "utf8")) as {
  entries: { idx: number; when: number; tag: string }[];
};
const problems: string[] = [];

const files = fs.readdirSync(FOLDER).filter((f) => f.endsWith(".sql"));
const tags = journal.entries.map((e) => e.tag);
for (const f of files) if (!tags.includes(f.replace(/\.sql$/, ""))) problems.push(`${f} is not in drizzle/meta/_journal.json`);

journal.entries.forEach((e, i) => {
  if (!fs.existsSync(`${FOLDER}/${e.tag}.sql`)) problems.push(`${e.tag}.sql is missing`);
  const number = String(i).padStart(4, "0");
  if (!e.tag.startsWith(`${number}_`)) problems.push(`${e.tag} should be numbered ${number} (journal position ${i})`);
  const prev = journal.entries[i - 1];
  if (prev && e.when <= prev.when) problems.push(`${e.tag} is dated before ${prev.tag}; regenerate it so it is the newest`);
});

const base = process.env.BASE_REF;
if (base) {
  const changed = execSync(`git diff --name-only --diff-filter=MDR ${base}...HEAD -- ${FOLDER}/*.sql`, { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  for (const f of changed) problems.push(`${f} already exists on ${base} and was changed; add a new migration instead`);
}

if (problems.length) {
  console.error("Migration check failed:\n- " + problems.join("\n- "));
  process.exit(1);
}
console.log(`Migration check passed (${journal.entries.length} migrations).`);
