<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Infrastructure rules (read before changing the database, deploys or settings)

Yabe runs on one Vercel project (production only), one Neon database, Vercel Blob, Stripe, Shippo and
Resend. Keep it that way: every new service, cron or environment is one more thing that can break.

- **Previews don't build.** `vercel.json`'s `ignoreCommand` skips every non-production deployment, because
  previews would share the production database and secrets. CI (GitHub Actions, throwaway Postgres) is
  where branches get tested. Don't turn previews back on without giving them their own database.
- **Migrations run only in the production deploy, after a successful build** (`npm run build && npm run
  db:migrate`). `scripts/migrate.ts` applies every migration file not yet recorded, all in one
  transaction; a failure stops the deploy and the old version keeps serving.
- **Migrations must be additive and backward compatible**: add tables, nullable columns or columns with
  defaults. The old code keeps running for a minute against the new schema, and Vercel's Instant Rollback
  does not roll the database back. Renames and drops take two releases (stop using it, then drop it).
- **Never edit or delete a migration that is on main.** Production has already run it. Add a new one.
  Generate with `npm run db:generate` right before opening the PR; if main got a newer migration
  meanwhile, delete yours and regenerate so the numbers and dates stay in order. CI's
  `npm run db:check` enforces this.
- **New settings** go in `.env.example` with an explanation, and in Vercel's Production environment.
- **Live money safety**: `src/lib/mode.ts` decides "live" from the Stripe key. Code that could move real
  money on test data (test tools, test tracking) must check it.
- **Anything that can fail quietly must tell a person**: email staff (`emailAdmins`) and show it in the
  Staff page's System check (`src/lib/health.ts`).
