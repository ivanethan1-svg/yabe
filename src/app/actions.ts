"use server";

import { APIError } from "better-auth/api";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { parseListingForm, type FieldErrors } from "@/lib/listing-input";
import {
  buyYabeLabel,
  cancelUnshipped,
  confirmPickup,
  confirmReceipt,
  markDelivered,
  markHandedOver,
  markShipped,
  payoutSetupLink,
  refreshPayoutStatus,
  reportProblem,
  skipDisputeWindow,
  startCheckout,
} from "@/lib/payments";
import {
  acceptListing,
  answerCounter,
  counterOffer,
  backOut,
  confirmDeal,
  DealError,
  getDealForUser,
  sendMessage,
  undoConfirm,
} from "@/lib/deals";
import { closeListing, createListing } from "@/lib/listings";
import { allowAttempt, clientIp, TOO_MANY } from "@/lib/rate-limit";
import { requireUser, safeNext } from "@/lib/session";
import { testToolsOn } from "@/lib/test-tools";

export type FormState = { error?: string; fieldErrors?: FieldErrors; values?: Record<string, string> };

function formValues(form: FormData) {
  const values: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string" && k !== "password") values[k] = v;
  return values;
}

const signUpInput = z.object({
  name: z.string().trim().min(2, "Enter your name.").max(60),
  email: z.email("Enter a valid email address."),
  password: z.string().min(8, "Use at least 8 characters for your password.").max(128),
});

export async function signUp(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = signUpInput.safeParse({
    name: form.get("name"),
    email: form.get("email"),
    password: form.get("password"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message, values: formValues(form) };
  }
  if (!(await allowAttempt(`sign-up:ip:${await clientIp()}`, 5, 60 * 60))) {
    return { error: TOO_MANY, values: formValues(form) };
  }
  try {
    await auth.api.signUpEmail({ body: parsed.data, headers: await headers() });
  } catch (e) {
    if (e instanceof APIError) {
      const msg = e.body?.code === "USER_ALREADY_EXISTS" || /exist/i.test(e.message)
        ? "An account with that email already exists. Try signing in."
        : e.message;
      return { error: msg, values: formValues(form) };
    }
    throw e;
  }
  redirect(safeNext(form.get("next")));
}

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  // Stops password guessing: 5 tries per account and 20 per address every 15 minutes.
  const okEmail = await allowAttempt(`sign-in:email:${email.trim().toLowerCase()}`, 5, 15 * 60);
  const okIp = await allowAttempt(`sign-in:ip:${await clientIp()}`, 20, 15 * 60);
  if (!okEmail || !okIp) return { error: TOO_MANY, values: formValues(form) };
  try {
    await auth.api.signInEmail({ body: { email, password }, headers: await headers() });
  } catch (e) {
    if (e instanceof APIError) {
      return { error: "That email and password don't match.", values: formValues(form) };
    }
    throw e;
  }
  redirect(safeNext(form.get("next")));
}

export async function signOut() {
  await auth.api.signOut({ headers: await headers() });
  redirect("/");
}

export async function postListing(_prev: FormState, form: FormData): Promise<FormState> {
  const me = await requireUser("/post");
  const parsed = parseListingForm(form);
  if (!parsed.ok) {
    return { error: "Check the highlighted fields.", fieldErrors: parsed.errors, values: formValues(form) };
  }
  if (!(await allowAttempt(`listing:user:${me.id}`, 20, 24 * 60 * 60))) {
    return { error: "You've posted a lot of listings today. Try again tomorrow.", values: formValues(form) };
  }
  const id = await createListing(me.id, parsed.data);
  revalidatePath("/");
  redirect(`/listings/${id}?posted=1`);
}

export async function takeDownListing(form: FormData) {
  const me = await requireUser("/my-listings");
  await closeListing(String(form.get("id")), me.id);
  revalidatePath("/");
  revalidatePath("/my-listings");
}

// ---------------------------------------------------------------------------
// Deals
// ---------------------------------------------------------------------------

async function dealStep(form: FormData, run: (dealId: string, userId: string) => Promise<unknown>): Promise<FormState> {
  const dealId = String(form.get("dealId") ?? "");
  const me = await requireUser(`/deals/${dealId}`);
  try {
    await run(dealId, me.id);
  } catch (e) {
    if (e instanceof DealError) return { error: e.message };
    throw e;
  }
  revalidatePath(`/deals/${dealId}`);
  revalidatePath("/deals");
  revalidatePath("/");
  return {};
}

export async function acceptListingAction(_prev: FormState, form: FormData): Promise<FormState> {
  const listingId = String(form.get("listingId") ?? "");
  const me = await requireUser(`/listings/${listingId}`);
  let dealId: string;
  try {
    dealId = await acceptListing(listingId, me.id, String(form.get("shipFromZip") ?? "").trim());
  } catch (e) {
    if (e instanceof DealError) return { error: e.message, values: formValues(form) };
    throw e;
  }
  revalidatePath("/");
  redirect(`/deals/${dealId}`);
}

export async function sendMessageAction(_prev: FormState, form: FormData): Promise<FormState> {
  const body = String(form.get("body") ?? "").trim();
  if (!body) return {};
  if (body.length > 2000) return { error: "Keep messages under 2,000 characters." };
  const me = await requireUser("/deals");
  if (!(await allowAttempt(`message:user:${me.id}`, 30, 60))) return { error: "Slow down a little: too many messages in a minute." };
  return dealStep(form, (dealId, userId) => sendMessage(dealId, userId, { body }));
}

export async function counterAction(_prev: FormState, form: FormData): Promise<FormState> {
  const dollars = Number(String(form.get("price") ?? "").trim());
  if (!Number.isFinite(dollars) || dollars <= 0) return { error: "Enter a price.", values: formValues(form) };
  const result = await dealStep(form, (dealId, userId) => counterOffer(dealId, userId, Math.round(dollars * 100)));
  return result.error ? { ...result, values: formValues(form) } : result;
}

export async function acceptCounterAction(_prev: FormState, form: FormData) {
  return dealStep(form, (dealId, userId) => answerCounter(dealId, userId, true));
}

export async function declineCounterAction(_prev: FormState, form: FormData) {
  return dealStep(form, (dealId, userId) => answerCounter(dealId, userId, false));
}

export async function confirmAction(_prev: FormState, form: FormData) {
  return dealStep(form, confirmDeal);
}

export async function undoConfirmAction(_prev: FormState, form: FormData) {
  return dealStep(form, undoConfirm);
}

export async function backOutAction(_prev: FormState, form: FormData) {
  return dealStep(form, backOut);
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

async function siteOrigin() {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? (host?.startsWith("localhost") ? "http" : "https");
  return process.env.BETTER_AUTH_URL ?? `${proto}://${host}`;
}

export async function setUpPayoutsAction() {
  const me = await requireUser("/payouts");
  redirect(await payoutSetupLink(me.id, await siteOrigin()));
}

export async function refreshPayoutsAction() {
  const me = await requireUser("/payouts");
  await refreshPayoutStatus(me.id);
  revalidatePath("/payouts");
}

export async function payAction(_prev: FormState, form: FormData): Promise<FormState> {
  const dealId = String(form.get("dealId") ?? "");
  const me = await requireUser(`/deals/${dealId}`);
  let url: string;
  try {
    url = await startCheckout(dealId, me.id, await siteOrigin());
  } catch (e) {
    if (e instanceof DealError) return { error: e.message };
    throw e;
  }
  redirect(url);
}

const shippedInput = z.object({
  carrier: z.enum(["USPS", "UPS", "FedEx", "DHL"], { error: "Pick the carrier." }),
  trackingNumber: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{8,40}$/, "Enter the tracking number (letters and numbers only)."),
});

export async function markShippedAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = shippedInput.safeParse({ carrier: form.get("carrier"), trackingNumber: form.get("trackingNumber") });
  if (!parsed.success) return { error: parsed.error.issues[0].message, values: formValues(form) };
  return dealStep(form, (dealId, userId) =>
    markShipped(dealId, userId, parsed.data.carrier, parsed.data.trackingNumber.toUpperCase()),
  );
}

const addressInput = z.object({
  name: z.string().trim().min(2, "Enter the sender name.").max(60),
  street1: z.string().trim().min(3, "Enter the street address.").max(100),
  street2: z.string().trim().max(100).optional().transform((v) => v || undefined),
  city: z.string().trim().min(2, "Enter the city.").max(60),
  state: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Use the 2-letter state, like IL."),
  zip: z.string().trim().regex(/^\d{5}$/, "Enter a 5-digit ZIP code."),
  phone: z
    .string()
    .transform((v) => v.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""))
    .pipe(z.string().regex(/^\d{10}$/, "Enter a 10-digit phone number. The carrier needs it for the label.")),
});

export async function buyLabelAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = addressInput.safeParse(Object.fromEntries(form.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0].message, values: formValues(form) };
  const result = await dealStep(form, (dealId, userId) => buyYabeLabel(dealId, userId, parsed.data));
  return result.error ? { ...result, values: formValues(form) } : result;
}

export async function handOverAction(_prev: FormState, form: FormData) {
  return dealStep(form, markHandedOver);
}

export async function confirmPickupAction(_prev: FormState, form: FormData) {
  return dealStep(form, confirmPickup);
}

export async function confirmReceiptAction(_prev: FormState, form: FormData) {
  return dealStep(form, confirmReceipt);
}

export async function reportProblemAction(_prev: FormState, form: FormData): Promise<FormState> {
  const reason = String(form.get("reason") ?? "").trim();
  if (reason.length < 10) return { error: "Tell us what's wrong in a sentence or two." };
  if (reason.length > 1000) return { error: "Keep it under 1,000 characters." };
  return dealStep(form, (dealId, userId) => reportProblem(dealId, userId, reason));
}

export async function cancelUnshippedAction(_prev: FormState, form: FormData) {
  return dealStep(form, cancelUnshipped);
}

/** Test-mode shortcuts so the whole flow can be tried without waiting on a carrier or 3 days. */

export async function testDeliverAction(_prev: FormState, form: FormData) {
  if (!testToolsOn()) return { error: "Test tools are off." };
  return dealStep(form, async (dealId, userId) => {
    if (!(await getDealForUser(dealId, userId))) throw new DealError("Deal not found.");
    await markDelivered(dealId);
  });
}

export async function testSkipWindowAction(_prev: FormState, form: FormData) {
  if (!testToolsOn()) return { error: "Test tools are off." };
  return dealStep(form, async (dealId, userId) => {
    if (!(await getDealForUser(dealId, userId))) throw new DealError("Deal not found.");
    await skipDisputeWindow(dealId);
  });
}
