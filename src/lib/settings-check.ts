import "server-only";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { moneyIssue } from "@/db/schema";
import { ACCOUNTS, raiseIssue } from "./books";
import { stripeIsLive } from "./mode";
import { getStripe, stripeConfigured } from "./stripe";
import { testToolsOn } from "./test-tools";

/**
 * Settings that live outside Yabe's code (in Stripe, Shippo and Vercel) and would do the wrong
 * thing quietly if someone set them wrong: paying sellers' held money to the bank, missing
 * Stripe's messages, charging no sales tax, losing photos, sending emails nobody reads.
 *
 * Each one is checked by asking the service itself. The Staff page shows the result live, and the
 * daily job turns each failing one into a Money issue (emailed to staff once) that closes itself
 * once the setting is fixed.
 */
export type SettingCheck = { key: string; label: string; ok: boolean; detail: string };

/** Stripe messages Yabe can't run without. */
export const REQUIRED_STRIPE_EVENTS = [
  "checkout.session.completed",
  "checkout.session.expired",
  "account.updated",
  "charge.dispute.created",
  "charge.dispute.closed",
];

const TIMEOUT_MS = 8000;

function siteUrl() {
  return (process.env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "");
}

const isProduction = () => process.env.VERCEL_ENV === "production";

async function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${TIMEOUT_MS / 1000} seconds`)), TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs one check; a check that can't reach its service fails and says why, rather than passing. */
async function run(key: string, label: string, fn: () => Promise<{ ok: boolean; detail: string }>): Promise<SettingCheck> {
  try {
    return { key, label, ...(await withTimeout(fn())) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { key, label, ok: false, detail: `Couldn't check: ${msg.slice(0, 200)}` };
  }
}

/** Plain settings in Vercel (Settings, Environment Variables). No outside calls. */
export function envChecks(): SettingCheck[] {
  const out: SettingCheck[] = [];
  const add = (key: string, label: string, ok: boolean, good: string, bad: string) =>
    out.push({ key, label, ok, detail: ok ? good : bad });
  const live = stripeIsLive();
  const url = siteUrl();

  const staff = (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  add(
    "env:staff",
    "Owner emails",
    staff.length > 0,
    `${staff.length} owner address${staff.length === 1 ? "" : "es"} set in Vercel always get${staff.length === 1 ? "s" : ""} alerts. Invited staff are on the Team page.`,
    "ADMIN_EMAILS is empty in Vercel, so there is no owner who can open Staff, and alerts about chargebacks, failed payouts or problems may reach no one.",
  );
  add(
    "env:site-url",
    "Site address",
    !isProduction() || (url.startsWith("https://") && !url.includes("localhost")),
    `Links in emails point to ${url || "this computer"}.`,
    `BETTER_AUTH_URL in Vercel is "${url || "missing"}". Set it to https://yabeshop.com or links in emails and Stripe go nowhere.`,
  );
  add(
    "env:photos",
    "Photo storage",
    !isProduction() || Boolean(process.env.BLOB_READ_WRITE_TOKEN),
    process.env.BLOB_READ_WRITE_TOKEN ? "Vercel Blob (private)." : "This computer's uploads folder (development).",
    "BLOB_READ_WRITE_TOKEN is missing in Vercel, so chat photos can't be saved. Reconnect the Blob store to the project.",
  );
  add(
    "env:cron",
    "Daily job key",
    Boolean(process.env.CRON_SECRET),
    "Set.",
    "CRON_SECRET is missing in Vercel, so the daily job (payouts, refunds, books) is refused every day.",
  );
  add(
    "env:stripe",
    "Stripe keys",
    stripeConfigured() && Boolean(process.env.STRIPE_WEBHOOK_SECRET),
    "Both set.",
    "STRIPE_SECRET_KEY or STRIPE_WEBHOOK_SECRET is missing in Vercel, so payments or Stripe's messages fail.",
  );
  const shippoKey = process.env.SHIPPO_API_KEY ?? "";
  add(
    "env:shippo",
    "Shippo",
    live ? shippoKey !== "" && !shippoKey.startsWith("shippo_test_") && Boolean(process.env.SHIPPO_WEBHOOK_TOKEN) : true,
    !shippoKey ? "Off (test mode: sellers type their own tracking)." : shippoKey.startsWith("shippo_test_") ? "Test key." : "Live key.",
    "Stripe is live, so Shippo must be live too (live SHIPPO_API_KEY and SHIPPO_WEBHOOK_TOKEN). Without real labels, a typed or test tracking number could release a real payout.",
  );
  add(
    "env:test-buttons",
    "Test buttons",
    !(live && testToolsOn()),
    testToolsOn() ? "On (test mode only)." : "Off.",
    "YABE_TEST_TOOLS is on with a live Stripe key. Turn it off in Vercel.",
  );
  const bc = bcAccountsProblem();
  add("env:bc-accounts", "Business Central account numbers", bc === null, process.env.BC_ACCOUNT_NUMBERS ? "Custom numbers set." : "Suggested numbers.", bc ?? "");
  return out;
}

/** A typo in BC_ACCOUNT_NUMBERS would quietly put the CSV's lines on the suggested numbers instead. */
function bcAccountsProblem(): string | null {
  const raw = process.env.BC_ACCOUNT_NUMBERS;
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "BC_ACCOUNT_NUMBERS in Vercel isn't valid JSON, so the Business Central CSV ignores it and uses the suggested numbers.";
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "BC_ACCOUNT_NUMBERS must look like {\"Stripe balance\":\"10150\"}.";
  const known = new Set<string>(Object.values(ACCOUNTS));
  const unknown = Object.keys(parsed).filter((k) => !known.has(k));
  return unknown.length ? `BC_ACCOUNT_NUMBERS names accounts Yabe doesn't have (${unknown.join(", ")}); check the spelling.` : null;
}

/** Stripe: where the money goes, whether its messages reach Yabe, and sales tax. */
async function stripeChecks(): Promise<SettingCheck[]> {
  if (!stripeConfigured()) return [];
  const stripe = getStripe();
  const live = stripeIsLive();
  const url = siteUrl();

  return Promise.all([
    run("stripe:payouts", "Stripe bank payouts", async () => {
      const s = await stripe.balanceSettings.retrieve();
      const p = s.payments?.payouts;
      const interval = p?.schedule?.interval ?? "unknown";
      if (interval !== "manual") {
        return {
          ok: false,
          detail: `Stripe pays Yabe's whole balance to the bank automatically (${interval}), sellers' held money included. In Stripe: Settings, Payouts, set the schedule to Manual. Yabe then sends only its own share each day.`,
        };
      }
      if (live && p?.status !== "enabled") {
        return { ok: false, detail: `Manual, but Stripe payouts are ${p?.status ?? "unknown"}: add or fix the bank account in Stripe.` };
      }
      return { ok: true, detail: "Manual: Yabe sends only its own share to the bank each day." };
    }),

    run("stripe:webhook", "Stripe messages setup", async () => {
      if (!url) return { ok: false, detail: "BETTER_AUTH_URL is missing, so Yabe can't tell which Stripe webhook is its own." };
      const target = `${url}/api/stripe/webhook`;
      const all = await stripe.webhookEndpoints.list({ limit: 100 });
      const mine = all.data.filter((w) => w.url.replace(/\/+$/, "") === target);
      const on = mine.filter((w) => w.status === "enabled");
      if (on.length === 0) {
        return {
          ok: false,
          detail: mine.length
            ? `Stripe's webhook to ${target} is turned off. Turn it back on in Stripe (Developers, Webhooks).`
            : `Stripe has no webhook sending to ${target}, so Yabe never hears that a buyer paid. Add it in Stripe (Developers, Webhooks) and put its signing secret in Vercel.`,
        };
      }
      const events = new Set(on.flatMap((w) => w.enabled_events));
      const missing = events.has("*") ? [] : REQUIRED_STRIPE_EVENTS.filter((e) => !events.has(e));
      return missing.length
        ? { ok: false, detail: `Stripe's webhook doesn't send ${missing.join(", ")}. Add them in Stripe (Developers, Webhooks).` }
        : { ok: true, detail: "Sends every message Yabe needs." };
    }),

    run("stripe:tax", "Sales tax", async () => {
      const settings = await stripe.tax.settings.retrieve();
      if (settings.status !== "active") {
        return {
          ok: !live,
          detail: live
            ? "Stripe Tax isn't set up, so checkout is paused. In Stripe: Tax, add Yabe's head office address."
            : "Stripe Tax isn't set up (test mode: checkout charges no tax).",
        };
      }
      const regs = await stripe.tax.registrations.list({ status: "active", limit: 100 });
      const texas = regs.data.some((r) => r.country === "US" && r.country_options.us?.state === "TX");
      if (!texas) {
        return {
          ok: !live,
          detail: live
            ? "Stripe Tax has no active Texas registration, so it charges $0 tax on every order. In Stripe: Tax, Registrations, add Texas with the permit number."
            : "No Texas registration in Stripe Tax (fine in test mode; needed before real orders).",
        };
      }
      return { ok: true, detail: "Texas registration active: tax is added at checkout." };
    }),
  ]);
}

/** Shippo: whether tracking updates reach Yabe. The daily job also re-checks every package. */
async function shippoChecks(): Promise<SettingCheck[]> {
  const key = process.env.SHIPPO_API_KEY ?? "";
  if (!key) return [];
  return [
    await run("shippo:webhook", "Shippo tracking messages", async () => {
      const url = siteUrl();
      const res = await fetch("https://api.goshippo.com/webhooks", { headers: { Authorization: `ShippoToken ${key}` } });
      if (!res.ok) throw new Error(`Shippo said ${res.status}`);
      const body = (await res.json()) as { results?: { url?: string; event?: string; active?: boolean }[] };
      const hook = (body.results ?? []).find(
        (w) => w.event === "track_updated" && w.active !== false && (w.url ?? "").startsWith(`${url}/api/shippo/webhook`),
      );
      return hook
        ? { ok: true, detail: "Tracking updates come straight in (and the daily job re-checks every package)." }
        : {
            ok: false,
            detail: `Shippo has no active track_updated webhook to ${url}/api/shippo/webhook?token=…, so deliveries only show up once a day. Add it in Shippo (Settings, Webhooks).`,
          };
    }),
  ];
}

/** Every outside setting, checked now. */
export async function settingsCheck(): Promise<SettingCheck[]> {
  const [stripe, shippo] = await Promise.all([
    stripeChecks().catch((e): SettingCheck[] => [
      { key: "stripe:client", label: "Stripe", ok: false, detail: `Couldn't check: ${e instanceof Error ? e.message : String(e)}` },
    ]),
    shippoChecks(),
  ]);
  return [...envChecks(), ...stripe, ...shippo];
}

/**
 * The daily job's part: each failing setting becomes one Money issue (so staff get one email, not
 * one a day), and an open issue whose setting is now right closes itself. If staff mark one handled
 * but the setting is still wrong, it comes back the next day. Returns how many are new.
 */
export async function raiseSettingIssues(checks: SettingCheck[], now = new Date()) {
  let fresh = 0;
  // Moves a closed issue's key aside, so the same setting can be raised again if it breaks later.
  const archive = sql`${moneyIssue.key} || ':closed:' || ${moneyIssue.id}`;
  for (const c of checks) {
    const key = `setting:${c.key}`;
    if (c.ok) {
      await db
        .update(moneyIssue)
        .set({ resolvedAt: now, resolution: "Fixed: the setting checked out fine.", key: archive })
        .where(and(eq(moneyIssue.key, key), isNull(moneyIssue.resolvedAt)));
    } else if (!c.detail.startsWith("Couldn't check")) {
      // "Couldn't check" isn't raised: the service was down for a moment, and tomorrow's run tries again.
      await db
        .update(moneyIssue)
        .set({ key: archive })
        .where(and(eq(moneyIssue.key, key), isNotNull(moneyIssue.resolvedAt)));
      if (await raiseIssue(db, key, `${c.label}: ${c.detail}`)) fresh++;
    }
  }
  return fresh;
}
