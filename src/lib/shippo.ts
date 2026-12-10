import "server-only";
import type { Address } from "@/db/schema";
import { stripeIsLive } from "@/lib/mode";

// Minimal client for Shippo's REST API (https://docs.goshippo.com).
// Yabe uses it to buy prepaid labels and to check tracking.

const API = "https://api.goshippo.com";

export function shippoConfigured() {
  return Boolean(process.env.SHIPPO_API_KEY);
}

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const key = process.env.SHIPPO_API_KEY;
  if (!key) throw new Error("SHIPPO_API_KEY is not set.");
  if (!key.startsWith("shippo_test_") && process.env.YABE_ALLOW_LIVE_SHIPPING !== "true") {
    throw new Error("Refusing to use a live Shippo key. Yabe is in test mode.");
  }
  if (key.startsWith("shippo_test_") && stripeIsLive()) {
    // Test tracking numbers (SHIPPO_DELIVERED) would count as real deliveries and release real payouts.
    throw new Error("Stripe is live but SHIPPO_API_KEY is a test key. Put the live Shippo key in before taking real orders.");
  }
  const res = await fetch(API + path, {
    method: init?.method ?? "GET",
    headers: { Authorization: `ShippoToken ${key}`, "Content-Type": "application/json" },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) throw new Error(`Shippo ${path} failed: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

/** Carrier names as Shippo writes them, and back. */
const SHIPPO_CARRIER: Record<string, string> = { USPS: "usps", UPS: "ups", FedEx: "fedex", DHL: "dhl_express" };
const CARRIER_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(SHIPPO_CARRIER).map(([name, token]) => [token, name]),
);

const toShippo = (a: Address & { email?: string }) => ({
  name: a.name,
  street1: a.street1,
  street2: a.street2 ?? "",
  city: a.city,
  state: a.state,
  zip: a.zip,
  country: "US",
  ...(a.phone ? { phone: a.phone } : {}),
  ...(a.email ? { email: a.email } : {}),
});

type Rate = { object_id: string; amount: string; provider: string; servicelevel: { name: string } };
type Transaction = {
  object_id: string;
  status: string;
  label_url?: string;
  tracking_number?: string;
  tracking_url_provider?: string;
  messages?: { text: string }[];
};

export type Label = {
  transactionId: string;
  carrier: string;
  service: string;
  trackingNumber: string;
  trackingUrl: string | null;
  labelUrl: string;
  costCents: number;
};

/** Gets rates for the parcel and buys the cheapest label. */
export async function buyLabel(opts: {
  /** USPS requires the sender's email and phone. */
  from: Address & { email: string };
  to: Address;
  parcel: { lb: number; inches: [number, number, number] };
  signature: boolean;
  dealId: string;
}): Promise<Label> {
  const [length, width, height] = opts.parcel.inches;
  const shipment = await call<{ rates: Rate[]; messages?: { text: string }[] }>("/shipments/", {
    method: "POST",
    body: {
      address_from: toShippo(opts.from),
      address_to: toShippo(opts.to),
      parcels: [{ length, width, height, distance_unit: "in", weight: opts.parcel.lb, mass_unit: "lb" }],
      extra: opts.signature ? { signature_confirmation: "STANDARD" } : {},
      metadata: `deal ${opts.dealId}`,
      async: false,
    },
  });
  // Cheapest first. A carrier can still refuse at purchase (for example a carrier
  // account that isn't activated), so fall back to the next few rates.
  const rates = [...shipment.rates].sort((a, b) => Number(a.amount) - Number(b.amount)).slice(0, 3);
  if (rates.length === 0) {
    const why = shipment.messages?.map((m) => m.text).join(" ") || "No carrier could ship between these addresses.";
    throw new LabelError(why);
  }
  let rate: Rate | undefined;
  let tx: Transaction | undefined;
  const refusals: string[] = [];
  for (const r of rates) {
    const t = await call<Transaction>("/transactions/", {
      method: "POST",
      body: { rate: r.object_id, label_file_type: "PDF_4x6", async: false, metadata: `deal ${opts.dealId}` },
    });
    if (t.status === "SUCCESS" && t.label_url && t.tracking_number) {
      rate = r;
      tx = t;
      break;
    }
    refusals.push(t.messages?.map((m) => m.text).join(" ") || `${r.provider} didn't issue a label.`);
  }
  if (!rate || !tx) {
    // A carrier that isn't switched on for Yabe says so, which helps nobody. Show the reason about the parcel or address.
    const useful = refusals.find((r) => !/not yet registered|activate account|account/i.test(r));
    throw new LabelError(useful ?? refusals[refusals.length - 1]);
  }
  return {
    transactionId: tx.object_id,
    carrier: CARRIER_NAME[rate.provider.toLowerCase()] ?? rate.provider,
    service: rate.servicelevel.name,
    trackingNumber: tx.tracking_number!,
    trackingUrl: tx.tracking_url_provider ?? null,
    labelUrl: tx.label_url!,
    costCents: Math.round(Number(rate.amount) * 100),
  };
}

const QUOTE_CARRIERS = ["USPS"];

/**
 * The cheapest rate for a parcel between two US ZIP codes, in cents, with
 * signature confirmation when asked. Shippo can rate from ZIP codes alone,
 * which is all Yabe knows when a seller accepts.
 */
export async function cheapestRateCents(opts: {
  fromZip: string;
  toZip: string;
  parcel: { lb: number; inches: [number, number, number] };
  signature: boolean;
}): Promise<number> {
  const [length, width, height] = opts.parcel.inches;
  const shipment = await call<{ rates: Rate[] }>("/shipments/", {
    method: "POST",
    body: {
      address_from: { zip: opts.fromZip, country: "US" },
      address_to: { zip: opts.toZip, country: "US" },
      parcels: [{ length, width, height, distance_unit: "in", weight: opts.parcel.lb, mass_unit: "lb" }],
      extra: opts.signature ? { signature_confirmation: "STANDARD" } : {},
      async: false,
    },
  });
  // Quote from the carriers Yabe can actually buy labels from. Only USPS is
  // switched on in Yabe's Shippo account today; add others here once activated.
  const usable = shipment.rates.filter((r) => QUOTE_CARRIERS.includes(r.provider.toUpperCase()));
  const amounts = (usable.length ? usable : shipment.rates).map((r) => Math.round(Number(r.amount) * 100)).filter((c) => c > 0);
  if (amounts.length === 0) throw new LabelError("No carrier quoted a rate between these ZIP codes.");
  return Math.min(...amounts);
}

/** Label download links expire, so fetch a fresh one each time. */
export async function labelUrl(transactionId: string) {
  const tx = await call<Transaction>(`/transactions/${encodeURIComponent(transactionId)}`);
  return tx.label_url ?? null;
}

/** The carrier's current status, e.g. TRANSIT or DELIVERED. Read from Shippo, never from a webhook body. */
export async function trackingStatus(carrier: string, trackingNumber: string) {
  const token = SHIPPO_CARRIER[carrier] ?? carrier.toLowerCase();
  // Shippo's test mode only tracks its made-up "shippo" carrier and answers 400 for
  // real carriers' numbers (which test labels get). Report "no status yet" instead of
  // failing every webhook and daily re-check on the test site.
  if ((process.env.SHIPPO_API_KEY ?? "").startsWith("shippo_test_") && token !== "shippo") return null;
  const t = await call<{ tracking_status?: { status?: string } | null }>(
    `/tracks/${encodeURIComponent(token)}/${encodeURIComponent(trackingNumber)}`,
  );
  return t.tracking_status?.status ?? null;
}

/** The label couldn't be bought. The message is safe to show. */
export class LabelError extends Error {}
