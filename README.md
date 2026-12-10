# Yabe

Yabe is a reverse marketplace for resellers. Buyers post what they want and the price they'll pay. A seller accepts,
they chat and swap photos, both confirm, the buyer pays (Yabe holds the money), the seller ships, and the seller is
paid when the buyer is happy or 3 days after delivery.

Build spec: https://claude.ai/artifact/8FAvKJhwhoQPNAaeA1qWQT

## What's built

| Stage | Status |
| --- | --- |
| 1. Accounts and wanted listings | Done |
| 2. Chat, photos and seller counter-offers | Done |
| 3. Stripe test-mode payments and holds | Done, tested against real Stripe test mode (payment, refund, seller sign-up, payout) |
| 4. Shipping labels and tracking | Done, tested against Shippo test mode (webhook not yet registered: needs the live site) |

Also built: a staff page for reported problems (`/admin`), emails for each step of a deal, email confirmation at
sign-up and password reset, and draft Terms of Service and Privacy Policy pages (`/terms`, `/privacy`, pending
lawyer review; their numbers come from `src/lib/rules.ts`).

The marketplace rules (categories, fees, $500 threshold, pickup-only categories) live in `src/lib/rules.ts`.

## Stack

Next.js 16 (App Router, TypeScript), Tailwind CSS, Postgres with Drizzle ORM, Better Auth for accounts, Vitest for tests.
Money is stored in whole cents.

## Pages

| Page | What it's for |
| --- | --- |
| `/` | The wanted board, filterable by category |
| `/post` | Post what you want |
| `/listings/[id]` | A wanted listing; sellers accept it here |
| `/my-listings` | Your wanted listings |
| `/deals`, `/deals/[id]` | Your deals, and a deal's chat, steps and actions |
| `/payouts` | Seller payout setup (Stripe) |
| `/sellers/[id]` | A seller's public page, also sent to Stripe as the seller's website |
| `/terms`, `/privacy` | Draft Terms of Service and Privacy Policy |
| `/forgot-password`, `/reset-password` | Password reset by email |
| `/admin`, `/admin/disputes/[id]` | Staff only: review a reported problem (chat, photos, tracking, money) and pay the seller or refund the buyer |

## Run it on your computer

You need Node.js 22+ and a Postgres database.

```bash
npm install
cp .env.example .env          # then fill in DATABASE_URL and BETTER_AUTH_SECRET
npm run db:migrate            # creates the tables
npm run dev                   # open http://localhost:3000
```

## Payments (Stripe test mode)

Yabe uses Stripe Connect (Accounts v2 "recipient" accounts with the Express dashboard) and "separate charges and
transfers". Before sellers can sign up for payouts, finish the Connect platform profile in the Stripe dashboard
(Settings > Connect > Platform profile).

1. Sellers set up payouts once on the Payouts page (Stripe-hosted onboarding). Yabe fills in a product description
   and, on a public https site, the seller's `/sellers/[id]` page as their website, so Stripe doesn't ask for one.
2. When both sides confirm, the buyer pays on Stripe Checkout. The money sits in Yabe's Stripe balance.
3. When the buyer confirms it's as described, or 3 days after delivery with no problem reported, Yabe transfers the
   price minus the seller fee (8%, at least $2) to the seller. A daily job (`/api/cron/payouts`, see `vercel.json`)
   handles the 3-day case. The buyer pays a 3% + 50¢ protection fee at checkout.
4. A reported problem keeps the money on hold. If the seller misses the 3-business-day ship deadline, the buyer can
   cancel for a full refund.
5. Whoever causes a refund pays for it. A seller who doesn't ship, or sends something not as described, owes Yabe's
   labels and Stripe's card fee (`seller_charge` table), taken from their next payouts. A return that's the buyer's
   choice refunds the item price minus the return label. Each payment records Stripe's actual fee, the seller fee and
   anything kept for what the seller owed, for the books.

To try it locally:

1. Put your `sk_test_` key in `.env` as `STRIPE_SECRET_KEY`, and set `YABE_TEST_TOOLS=true`.
2. Forward webhooks with the Stripe CLI: `stripe listen --forward-to localhost:3000/api/stripe/webhook`
   (add `--forward-connect-to localhost:3000/api/stripe/webhook` for seller account updates), and put the `whsec_`
   secret it prints in `STRIPE_WEBHOOK_SECRET`.
3. Pay with Stripe's test card `4242 4242 4242 4242`, any future date and any CVC.

In a cloud sandbox whose outbound traffic goes through a proxy, run Node with `NODE_USE_ENV_PROXY=1` so Stripe calls
use it.

The app refuses to start payments with a live key unless `YABE_ALLOW_LIVE_PAYMENTS=true`.

## Shipping (Shippo test mode)

- When a seller accepts, they enter the ZIP they ship from. Yabe's quote (`src/lib/shipping-quote.ts`: a base price
  per category, plus 25% per region crossed, plus a $4 signature fee over $500) is fixed on the deal and the
  buyer pays it at checkout. An accepted counter-offer that crosses $500 adds or removes the signature fee.
- Stripe Checkout collects the buyer's street address.
- The seller confirms their return address and phone (USPS requires the sender's phone and email; Yabe sends the
  seller's account email) and clicks "Get prepaid label". Yabe buys the cheapest label through Shippo, with
  signature confirmation over $500. If a carrier refuses at purchase (for example UPS before it is activated in
  Shippo), Yabe tries the next cheapest rate. The seller can still choose to ship with their own label.
- In Shippo test mode, real carrier tracking numbers can't be looked up. To try tracking, use carrier `shippo` with
  Shippo's test numbers (`SHIPPO_TRANSIT`, `SHIPPO_DELIVERED`, ...).
- Shippo's `track_updated` webhook marks delivery, which starts the 3-day problem window. Yabe re-reads the status
  from Shippo rather than trusting the webhook body.
- To turn it on, put a `shippo_test_` key in `SHIPPO_API_KEY` and register
  `https://<site>/api/shippo/webhook?token=<SHIPPO_WEBHOOK_TOKEN>` for `track_updated` in Shippo. Without a key,
  sellers type in their own tracking number.
- Furniture is local pickup only: the seller's ZIP must share its first three digits with the buyer's.

## Emails (Resend)

- Each step of a deal emails the person who needs to act: offer accepted, counter-offer, confirmed, paid, shipped,
  delivered, problem reported, settled, paid out, and new chat messages (at most one email per deal every 30 minutes).
- Deal emails are saved in the `email_outbox` table in the same transaction as the change, then sent right after
  the response. Failed sends are retried by the daily job.
- With `RESEND_API_KEY` and `EMAIL_FROM` set, new accounts must confirm their email before they can sign in.
  Without them, nothing is sent (emails go to the server log) and confirmation is off.
- Staff: accounts listed in `ADMIN_EMAILS` (with a confirmed email) see a "Staff" link and get an email for each
  reported problem.

## Put it online (Vercel + Neon)

1. Import the GitHub repo as a Vercel project (framework: Next.js). `vercel.json` runs the database migrations
   before each build and schedules the daily payout job.
2. Add Neon from the Vercel Marketplace and connect it to the project. It sets `DATABASE_URL` (pooled, used by the
   app) and `DATABASE_URL_UNPOOLED` (direct, used for migrations). Yabe has its own sign-in, so Neon Auth can stay off.
3. Add a Vercel Blob store (private) to the project for chat photos. It sets `BLOB_READ_WRITE_TOKEN`.
4. Set the other settings from `.env.example` in the project's Environment Variables, with `BETTER_AUTH_URL` set to
   the site's address. For a private test site, set `SITE_PASSWORD` and `YABE_TEST_TOOLS=true`.
5. Add the domain in the project's Domains settings and point DNS at it as Vercel shows.
6. Webhooks: in Stripe (test mode) add an endpoint `https://<site>/api/stripe/webhook` for
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired` and
   `account.updated` (connected accounts too), and put its `whsec_` secret in `STRIPE_WEBHOOK_SECRET`. In Shippo add
   `https://<site>/api/shippo/webhook?token=<SHIPPO_WEBHOOK_TOKEN>` for `track_updated`.

Vercel's free Hobby plan is for non-commercial use, so move to Pro before taking real orders.

## Settings

Every setting is listed with an explanation in `.env.example`. Keys go in the hosting settings, never in the code.

## Tests

Tests use a separate database, `yabe_test` by default (set `TEST_DATABASE_URL` to change it).

```bash
createdb yabe_test
DATABASE_URL=postgres://postgres:postgres@localhost:5432/yabe_test npm run db:migrate
npm test
```

## Changing the database

Edit `src/db/schema.ts`, then run `npm run db:generate` to write a migration into `drizzle/`, and `npm run db:migrate`
to apply it.
