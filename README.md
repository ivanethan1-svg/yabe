# Yabe

Yabe is a reverse marketplace for resellers. Buyers post what they want and the price they'll pay. A seller accepts,
they chat and swap photos, both confirm, the buyer pays (Yabe holds the money), the seller ships, and the seller is
paid when the buyer is happy or 3 days after delivery.

Build spec: https://claude.ai/artifact/8FAvKJhwhoQPNAaeA1qWQT

## What's built

| Stage | Status |
| --- | --- |
| 1. Accounts and wanted listings | Done |
| 2. Chat and photos | Done |
| 3. Stripe test-mode payments and holds | Done |
| 4. Shipping labels and tracking | Done |

The marketplace rules (categories, fees, $500 threshold, pickup-only categories) live in `src/lib/rules.ts`.

## Stack

Next.js 16 (App Router, TypeScript), Tailwind CSS, Postgres with Drizzle ORM, Better Auth for accounts, Vitest for tests.
Money is stored in whole cents.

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

1. Sellers set up payouts once on the Payouts page (Stripe-hosted onboarding).
2. When both sides confirm, the buyer pays on Stripe Checkout. The money sits in Yabe's Stripe balance.
3. When the buyer confirms it's as described, or 3 days after delivery with no problem reported, Yabe transfers the
   price minus the 8% fee to the seller. A daily job (`/api/cron/payouts`, see `vercel.json`) handles the 3-day case.
4. A reported problem keeps the money on hold. If the seller misses the 3-business-day ship deadline, the buyer can
   cancel for a full refund.

To try it locally:

1. Put your `sk_test_` key in `.env` as `STRIPE_SECRET_KEY`, and set `YABE_TEST_TOOLS=true`.
2. Forward webhooks with the Stripe CLI: `stripe listen --forward-to localhost:3000/api/stripe/webhook`
   (add `--forward-connect-to localhost:3000/api/stripe/webhook` for seller account updates), and put the `whsec_`
   secret it prints in `STRIPE_WEBHOOK_SECRET`.
3. Pay with Stripe's test card `4242 4242 4242 4242`, any future date and any CVC.

The app refuses to start payments with a live key unless `YABE_ALLOW_LIVE_PAYMENTS=true`.

## Shipping (Shippo test mode)

- When a seller accepts, they enter the ZIP they ship from. Yabe's quote (`src/lib/shipping-quote.ts`: a base price
  per category, plus 25% per region crossed) is fixed on the deal and the buyer pays it at checkout.
- Stripe Checkout collects the buyer's street address.
- The seller confirms their return address and clicks "Get prepaid label". Yabe buys the cheapest label through
  Shippo, with signature confirmation over $500. The seller can still choose to ship with their own label.
- Shippo's `track_updated` webhook marks delivery, which starts the 3-day problem window. Yabe re-reads the status
  from Shippo rather than trusting the webhook body.
- Furniture is local pickup only: the seller's ZIP must share its first three digits with the buyer's.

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
