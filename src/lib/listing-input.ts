import { z } from "zod";
import { formatMoney } from "./money";
import {
  BIDDING_DAYS,
  CATEGORIES,
  CONDITIONS,
  MAX_PRICE_CENTS,
  MIN_PRICE_CENTS,
} from "./rules";

const trimmed = (max: number) => z.string().trim().max(max);

/** Validates the "post a wanted listing" form. Prices come in as whole dollars. */
export const listingInput = z.object({
  title: trimmed(80).min(3, "Describe the item in at least 3 characters."),
  category: z.enum(CATEGORIES, { error: "Pick a category." }),
  price: z.preprocess(
    (v) => (v === "" || v == null ? undefined : Number(v)),
    z
      .number({ error: "Enter a price." })
      .int("Use a whole-dollar price.")
      .min(MIN_PRICE_CENTS / 100, `The price must be at least ${formatMoney(MIN_PRICE_CENTS)}.`)
      .max(MAX_PRICE_CENTS / 100, `The price can be at most ${formatMoney(MAX_PRICE_CENTS)}.`),
  ),
  condition: z.enum(CONDITIONS, { error: "Pick a condition." }),
  brand: trimmed(40).optional().transform((v) => v || null),
  size: trimmed(20).optional().transform((v) => v || null),
  details: trimmed(500).optional().transform((v) => v || null),
  shipToZip: z
    .string()
    .trim()
    .regex(/^\d{5}$/, "Enter a 5-digit US ZIP code."),
  /** "flat": sellers accept the price. "bids": the price is where bidding starts, and sellers bid down. */
  mode: z.enum(["flat", "bids"]).default("flat"),
  /** How many days bidding runs (bids only). */
  biddingDays: z.preprocess(
    (v) => (v === "" || v == null ? undefined : Number(v)),
    z
      .number()
      .refine((n) => (BIDDING_DAYS as readonly number[]).includes(n), "Pick how long bidding runs.")
      .default(BIDDING_DAYS[0]),
  ),
});

export type ListingInput = z.output<typeof listingInput>;

export type FieldErrors = Partial<Record<keyof z.input<typeof listingInput>, string>>;

export function parseListingForm(form: FormData):
  | { ok: true; data: ListingInput }
  | { ok: false; errors: FieldErrors } {
  const raw = Object.fromEntries(
    ["title", "category", "price", "condition", "brand", "size", "details", "shipToZip", "mode", "biddingDays"].map(
      (k) => [k, form.get(k) ?? undefined],
    ),
  );
  const parsed = listingInput.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: FieldErrors = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path[0] as keyof FieldErrors;
    errors[key] ??= issue.message;
  }
  return { ok: false, errors };
}
