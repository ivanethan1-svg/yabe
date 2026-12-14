"use server";

import { APIError } from "better-auth/api";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { isStaffAccount, removeListing, signOutOtherSessions, renameMember, requireAdmin, suspendedEmail, suspendMember, unsuspendMember, waiveSellerCharge } from "@/lib/admin";
import { logStaffAction } from "@/lib/audit";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { emailConfigured, emailOwners, flushEmailsSoon } from "@/lib/email";
import { inviteStaff, removeStaff, staffHome, type StaffArea } from "@/lib/staff";
import { finishCodesReset, requestCodesReset } from "@/lib/staff-codes-reset";
import { parseListingForm, type FieldErrors } from "@/lib/listing-input";
import {
  acceptReturn,
  buyYabeLabel,
  cancelUnshipped,
  cancelYabeLabel,
  confirmPickup,
  confirmReceipt,
  markHandedOver,
  markShipped,
  payoutSetupLink,
  refreshPayoutStatus,
  reportProblem,
  reportReturnProblem,
  resolveDispute,
  handOverWithCode,
  settleLostChargeback,
  skipDisputeWindow,
  skipReturnInspection,
  staffCancelDeal,
  startCheckout,
  testDeliverPackage,
  testScanPackage,
  type DisputeDecision,
  type Fault,
} from "@/lib/payments";
import {
  acceptListing,
  answerCounter,
  counterOffer,
  backOut,
  confirmDeal,
  DealError,
  getDealForUser,
  hasOpenChargeback,
  OPEN_CHARGEBACK_BLOCK,
  sendMessage,
  undoConfirm,
} from "@/lib/deals";
import { closeListing, createListing } from "@/lib/listings";
import { pickBid, placeBid } from "@/lib/bids";
import { isLabelPrint, lengthPlusGirth, MAX_LENGTH_PLUS_GIRTH, MAX_PARCEL_INCHES, MAX_PARCEL_LB } from "@/lib/label-rules";
import {
  aiScreeningOn,
  dismissCase,
  fileReport,
  removeCaseListing,
  reopenCase,
  screenListing,
  setAiBudget,
  setAiMode,
  suspendCaseMember,
  triageCase,
  warnCaseMember,
} from "@/lib/moderation";
import { isProblemKind } from "@/lib/rules";
import { after } from "next/server";
import { allowAttempt, clientIp, TOO_MANY } from "@/lib/rate-limit";
import { requireUser, safeNext } from "@/lib/session";
import { resolveMoneyIssue } from "@/lib/money-report";
import { emailNewIssues, syncStripe } from "@/lib/stripe-sync";
import { resetTestData } from "@/lib/test-reset";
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
  const next = safeNext(form.get("next"));
  try {
    await auth.api.signUpEmail({
      body: { ...parsed.data, callbackURL: `/verified?next=${encodeURIComponent(next)}` },
      headers: await headers(),
    });
  } catch (e) {
    if (e instanceof APIError) {
      const msg = e.body?.code === "USER_ALREADY_EXISTS" || /exist/i.test(e.message)
        ? "An account with that email already exists. Try signing in."
        : e.message;
      return { error: msg, values: formValues(form) };
    }
    throw e;
  }
  // With email confirmation on, the account can't be used until the link in the email is clicked.
  if (emailConfigured()) redirect(`/check-email?email=${encodeURIComponent(parsed.data.email)}`);
  redirect(next);
}

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  // Stops password guessing: 5 tries per account and 20 per address every 15 minutes.
  const okEmail = await allowAttempt(`sign-in:email:${email.trim().toLowerCase()}`, 5, 15 * 60);
  const okIp = await allowAttempt(`sign-in:ip:${await clientIp()}`, 20, 15 * 60);
  if (!okEmail || !okIp) return { error: TOO_MANY, values: formValues(form) };
  if (await suspendedEmail(email)) {
    return { error: "This account is suspended. Email Yabe support if you think that's a mistake.", values: formValues(form) };
  }
  let needsCode = false;
  try {
    const callbackURL = `/verified?next=${encodeURIComponent(safeNext(form.get("next")))}`;
    const result = await auth.api.signInEmail({ body: { email, password, callbackURL }, headers: await headers() });
    // Staff accounts sign in with a code from their authenticator app too: the password
    // only earned a short-lived "code needed" cookie, not a session.
    needsCode = typeof result === "object" && result !== null && "twoFactorRedirect" in result && Boolean(result.twoFactorRedirect);
  } catch (e) {
    if (e instanceof APIError && e.body?.code === "EMAIL_NOT_VERIFIED") {
      return {
        error: "Confirm your email first. We just sent you a new link: check your inbox (and spam folder).",
        values: formValues(form),
      };
    }
    if (e instanceof APIError) {
      return { error: "That email and password don't match.", values: formValues(form) };
    }
    throw e;
  }
  if (needsCode) redirect(`/sign-in/code?next=${encodeURIComponent(safeNext(form.get("next")))}`);
  redirect(safeNext(form.get("next")));
}

/** The second sign-in step for staff: the 6-digit code from their authenticator app, or one of their backup codes. */
export async function signInCode(_prev: FormState, form: FormData): Promise<FormState> {
  const backup = form.get("kind") === "backup";
  const code = String(form.get("code") ?? "").replace(/\s/g, "");
  if (!code) return { error: backup ? "Enter one of your backup codes." : "Enter the 6-digit code from your app." };
  if (!(await allowAttempt(`sign-in-code:ip:${await clientIp()}`, 10, 15 * 60))) return { error: TOO_MANY };
  try {
    if (backup) await auth.api.verifyBackupCode({ body: { code }, headers: await headers() });
    else await auth.api.verifyTOTP({ body: { code }, headers: await headers() });
  } catch (e) {
    if (e instanceof APIError) {
      if (/cookie|TOO_MANY/i.test(`${e.body?.code ?? ""} ${e.message}`)) {
        return { error: "This sign-in timed out or had too many wrong codes. Sign in with your password again." };
      }
      return { error: backup ? "That backup code didn't work. Each one works only once." : "That code didn't work. Use the newest code from your app." };
    }
    throw e;
  }
  redirect(safeNext(form.get("next")));
}

export type StaffCodesState = FormState & { qrSvg?: string; setupKey?: string; backupCodes?: string[] };

/**
 * Staff turn on sign-in codes, step 1: their password again, then Yabe shows a QR code
 * for the authenticator app and the one-time backup codes. Codes aren't on until step 2.
 */
export async function startStaffCodes(_prev: StaffCodesState, form: FormData): Promise<StaffCodesState> {
  const me = await requireUser("/staff-codes");
  if (!isStaffAccount(me)) return { error: "Only Yabe staff accounts use sign-in codes." };
  if (me.twoFactorEnabled) redirect(staffHome(me.staffRole!));
  if (!(await allowAttempt(`staff-codes:user:${me.id}`, 5, 15 * 60))) return { error: TOO_MANY };
  let res: Awaited<ReturnType<typeof auth.api.enableTwoFactor>>;
  try {
    res = await auth.api.enableTwoFactor({ body: { password: String(form.get("password") ?? ""), issuer: "Yabe" }, headers: await headers() });
  } catch (e) {
    if (e instanceof APIError) return { error: "That password isn't right." };
    throw e;
  }
  if (res.method !== "totp") throw new Error("Better Auth did not return an authenticator setup.");
  const QRCode = (await import("qrcode")).default;
  return {
    qrSvg: await QRCode.toString(res.totpURI, { type: "svg", margin: 1, errorCorrectionLevel: "M" }),
    setupKey: new URL(res.totpURI).searchParams.get("secret") ?? undefined,
    backupCodes: res.backupCodes,
  };
}

/** Step 2: the first code from the app proves it's set up. Codes are on from now on, and other sign-ins end. */
export async function finishStaffCodes(prev: StaffCodesState, form: FormData): Promise<StaffCodesState> {
  const me = await requireUser("/staff-codes");
  if (!isStaffAccount(me)) return { error: "Only Yabe staff accounts use sign-in codes." };
  const code = String(form.get("code") ?? "").replace(/\s/g, "");
  if (!(await allowAttempt(`staff-codes:user:${me.id}`, 5, 15 * 60))) return { ...prev, error: TOO_MANY };
  try {
    await auth.api.verifyTOTP({ body: { code }, headers: await headers() });
  } catch (e) {
    if (e instanceof APIError) return { ...prev, error: "That code didn't work. Check the app shows Yabe and use the newest code." };
    throw e;
  }
  // Anyone else signed in to this account (a stolen session, an old laptop) is signed out.
  // Turning codes on just gave this browser a fresh session, the newest one; every other goes.
  await signOutOtherSessions(me.id);
  await logStaffAction(me.id, "Turned on sign-in codes", { type: "member", id: me.id });
  await emailOwners(
    db,
    "Sign-in codes are on for a Yabe staff account",
    `${me.name} (${me.email}) turned on sign-in codes. From now on that account needs a code from its authenticator app to sign in. If this wasn't you, email the other staff right away.`,
    { href: "/admin", label: "Open the Staff page" },
  );
  flushEmailsSoon();
  redirect(staffHome(me.staffRole!));
}

/**
 * Lost the phone and the backup codes, step 1: the email and password again, then Yabe emails
 * that address a one-time link. Three tries a day per account, so it can't be used to guess passwords.
 */
export async function requestStaffCodesReset(_prev: FormState, form: FormData): Promise<FormState & { sent?: boolean }> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!z.email().safeParse(email).success) return { error: "Enter a valid email address.", values: formValues(form) };
  if (!emailConfigured()) return { error: "Yabe can't send email right now, so codes can't be reset this way. Contact a Yabe owner." };
  const okEmail = await allowAttempt(`codes-reset:email:${email}`, 3, 24 * 60 * 60);
  const okIp = await allowAttempt(`codes-reset:ip:${await clientIp()}`, 10, 60 * 60);
  if (!okEmail || !okIp) return { error: "Too many tries. Wait a day and try again, or ask a Yabe owner for help.", values: formValues(form) };
  const result = await requestCodesReset(email, String(form.get("password") ?? ""));
  if (result === "bad_login") return { error: "That email and password don't match.", values: formValues(form) };
  if (result === "no_codes") return { error: "This account has no sign-in codes to reset. Just sign in with your password." };
  return { sent: true };
}

/** Step 2: the button on the page the emailed link opens. Codes go off and every device is signed out. */
export async function confirmStaffCodesReset(_prev: FormState, form: FormData): Promise<FormState> {
  if (!(await allowAttempt(`codes-reset-use:ip:${await clientIp()}`, 10, 15 * 60))) return { error: TOO_MANY };
  const done = await finishCodesReset(String(form.get("token") ?? ""));
  if (!done) return { error: "This link expired or was already used. Ask for a new one." };
  flushEmailsSoon();
  redirect(`/sign-in?codes=reset&next=${encodeURIComponent(done.next)}`);
}

export async function forgotPassword(_prev: FormState, form: FormData): Promise<FormState & { sent?: boolean }> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!z.email().safeParse(email).success) return { error: "Enter a valid email address.", values: formValues(form) };
  if (!emailConfigured()) return { error: "Password reset emails aren't switched on yet. Contact Yabe support." };
  const okEmail = await allowAttempt(`reset:email:${email}`, 3, 60 * 60);
  const okIp = await allowAttempt(`reset:ip:${await clientIp()}`, 10, 60 * 60);
  if (!okEmail || !okIp) return { error: TOO_MANY, values: formValues(form) };
  // Same answer whether or not an account exists, so nobody can check who has one.
  await auth.api.requestPasswordReset({ body: { email, redirectTo: "/reset-password" }, headers: await headers() });
  return { sent: true };
}

export async function resetPassword(_prev: FormState, form: FormData): Promise<FormState> {
  const token = String(form.get("token") ?? "");
  const password = String(form.get("password") ?? "");
  if (password.length < 8) return { error: "Use at least 8 characters for your password." };
  if (password.length > 128) return { error: "Use at most 128 characters." };
  if (!(await allowAttempt(`reset-use:ip:${await clientIp()}`, 10, 15 * 60))) return { error: TOO_MANY };
  try {
    await auth.api.resetPassword({ body: { token, newPassword: password }, headers: await headers() });
  } catch (e) {
    if (e instanceof APIError) return { error: "That reset link expired or was already used. Ask for a new one." };
    throw e;
  }
  redirect("/sign-in?reset=1");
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
  if (await hasOpenChargeback(db, me.id)) return { error: OPEN_CHARGEBACK_BLOCK, values: formValues(form) };
  if (!(await allowAttempt(`listing:user:${me.id}`, 20, 24 * 60 * 60))) {
    return { error: "You've posted a lot of listings today. Try again tomorrow.", values: formValues(form) };
  }
  // With the AI checker on, the post waits (a few seconds, 2 minutes at most) for its check.
  const screening = (await aiScreeningOn()) ? "pending" : "clear";
  const id = await createListing(me.id, parsed.data, screening);
  if (screening === "pending") {
    after(() =>
      screenListing(id)
        .then(() => {
          revalidatePath("/");
          flushEmailsSoon();
        })
        .catch((e) => console.error("Listing check failed", e)),
    );
  }
  revalidatePath("/");
  redirect(`/listings/${id}?posted=1`);
}

export async function takeDownListing(form: FormData) {
  const me = await requireUser("/my-listings");
  await closeListing(String(form.get("id")), me.id, String(form.get("reason") ?? ""));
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
  flushEmailsSoon();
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
  flushEmailsSoon();
  revalidatePath("/");
  redirect(`/deals/${dealId}`);
}

/** A seller bids on (or lowers their bid on) a post that takes bids. Prices are whole dollars. */
export async function placeBidAction(_prev: FormState & { done?: string }, form: FormData): Promise<FormState & { done?: string }> {
  const listingId = String(form.get("listingId") ?? "");
  const me = await requireUser(`/listings/${listingId}`);
  const raw = String(form.get("price") ?? "").trim();
  const dollars = Number(raw);
  if (!raw || !Number.isFinite(dollars) || dollars <= 0) return { error: "Enter your bid.", values: formValues(form) };
  if (!Number.isInteger(dollars)) return { error: "Bid a whole-dollar price.", values: formValues(form) };
  if (!(await allowAttempt(`bid:user:${me.id}`, 60, 60 * 60))) return { error: TOO_MANY, values: formValues(form) };
  let result: Awaited<ReturnType<typeof placeBid>>;
  try {
    result = await placeBid(listingId, me.id, dollars * 100, String(form.get("shipFromZip") ?? "").trim());
  } catch (e) {
    if (e instanceof DealError) return { error: e.message, values: formValues(form) };
    throw e;
  }
  flushEmailsSoon();
  revalidatePath(`/listings/${listingId}`);
  revalidatePath("/");
  return {
    done: result.extended
      ? "Your bid is in. It came near the end, so bidding now runs a few more minutes for everyone."
      : "Your bid is in. We'll email you if another seller bids lower.",
  };
}

/** The buyer picks a bid, which opens the deal chat with that seller. */
export async function pickBidAction(_prev: FormState, form: FormData): Promise<FormState> {
  const listingId = String(form.get("listingId") ?? "");
  const me = await requireUser(`/listings/${listingId}`);
  let dealId: string;
  try {
    dealId = await pickBid(listingId, String(form.get("bidId") ?? ""), me.id);
  } catch (e) {
    if (e instanceof DealError) return { error: e.message };
    throw e;
  }
  flushEmailsSoon();
  revalidatePath("/");
  revalidatePath(`/listings/${listingId}`);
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
  const reason = String(form.get("reason") ?? "");
  return dealStep(form, (dealId, userId) => backOut(dealId, userId, reason));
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

const inches = z.coerce
  .number({ error: "Enter the box size in inches." })
  .positive("Enter the box size in inches.")
  .max(MAX_PARCEL_INCHES, `USPS takes boxes up to ${MAX_PARCEL_INCHES} inches long.`)
  .transform((n) => Math.ceil(n * 4) / 4); // to the quarter inch, rounded up
const boxInput = z.object({
  lb: z.coerce
    .number({ error: "Enter the weight in pounds." })
    .positive("Enter the weight in pounds.")
    .max(MAX_PARCEL_LB, `USPS takes packages up to ${MAX_PARCEL_LB} lb.`)
    .transform((n) => Math.ceil(n * 10) / 10),
  length: inches,
  width: inches,
  height: inches,
}).refine((b) => lengthPlusGirth([b.length, b.width, b.height]) <= MAX_LENGTH_PLUS_GIRTH, {
  message: `That box is too big for USPS: the longest side plus twice the other two must be ${MAX_LENGTH_PLUS_GIRTH} inches or less.`,
});

export async function buyLabelAction(_prev: FormState, form: FormData): Promise<FormState> {
  const entries = Object.fromEntries(form.entries());
  const parsed = addressInput.safeParse(entries);
  if (!parsed.success) return { error: parsed.error.issues[0].message, values: formValues(form) };
  const print = form.get("print");
  if (!isLabelPrint(print)) return { error: "Choose how you'll print the label.", values: formValues(form) };
  // The box fields only come in when the seller changed Yabe's guess.
  let box: { lb: number; inches: [number, number, number] } | undefined;
  if (form.get("boxChanged") === "1") {
    const b = boxInput.safeParse(entries);
    if (!b.success) return { error: b.error.issues[0].message, values: formValues(form) };
    box = { lb: b.data.lb, inches: [b.data.length, b.data.width, b.data.height] as [number, number, number] };
  }
  const result = await dealStep(form, (dealId, userId) => buyYabeLabel(dealId, userId, parsed.data, { box, print }));
  return result.error ? { ...result, values: formValues(form) } : result;
}

export async function cancelLabelAction(_prev: FormState, form: FormData) {
  return dealStep(form, cancelYabeLabel);
}

/** Local pickup: the seller types the buyer's pickup code. */
export async function handOverAction(_prev: FormState, form: FormData): Promise<FormState> {
  const code = String(form.get("code") ?? "").trim();
  if (!/^\d{4}$/.test(code)) return { error: "Enter the 4-digit code the buyer shows you." };
  return dealStep(form, (dealId, userId) => handOverWithCode(dealId, userId, code));
}

/** Local pickup without the code: the buyer must confirm, or staff decide. */
export async function handOverNoCodeAction(_prev: FormState, form: FormData) {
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
  const kind = String(form.get("kind") ?? "");
  if (!isProblemKind(kind)) return { error: "Choose what happened." };
  return dealStep(form, (dealId, userId) => reportProblem(dealId, userId, reason, kind));
}

/** The seller says a return came back as they sent it: the buyer is refunded now. */
export async function acceptReturnAction(_prev: FormState, form: FormData) {
  return dealStep(form, acceptReturn);
}

/** The seller says a return isn't what they sent: the refund waits for staff. */
export async function reportReturnProblemAction(_prev: FormState, form: FormData): Promise<FormState> {
  const reason = String(form.get("reason") ?? "").trim();
  if (reason.length < 10) return { error: "Tell us what's wrong in a sentence or two." };
  if (reason.length > 1000) return { error: "Keep it under 1,000 characters." };
  return dealStep(form, (dealId, userId) => reportReturnProblem(dealId, userId, reason));
}

export async function cancelUnshippedAction(_prev: FormState, form: FormData) {
  return dealStep(form, cancelUnshipped);
}

/** Test-mode shortcuts so the whole flow can be tried without waiting on a carrier or 3 days. */

export async function testScanAction(_prev: FormState, form: FormData) {
  if (!testToolsOn()) return { error: "Test tools are off." };
  return dealStep(form, async (dealId, userId) => {
    if (!(await getDealForUser(dealId, userId))) throw new DealError("Deal not found.");
    await testScanPackage(dealId);
  });
}

export async function testDeliverAction(_prev: FormState, form: FormData) {
  if (!testToolsOn()) return { error: "Test tools are off." };
  return dealStep(form, async (dealId, userId) => {
    if (!(await getDealForUser(dealId, userId))) throw new DealError("Deal not found.");
    await testDeliverPackage(dealId);
  });
}

export async function testReturnDeliveredAction(_prev: FormState, form: FormData) {
  if (!testToolsOn()) return { error: "Test tools are off." };
  return dealStep(form, async (dealId, userId) => {
    if (!(await getDealForUser(dealId, userId))) throw new DealError("Deal not found.");
    await testDeliverPackage(dealId, true);
  });
}

export async function testSkipReturnCheckAction(_prev: FormState, form: FormData) {
  if (!testToolsOn()) return { error: "Test tools are off." };
  return dealStep(form, async (dealId, userId) => {
    if (!(await getDealForUser(dealId, userId))) throw new DealError("Deal not found.");
    await skipReturnInspection(dealId);
  });
}

export async function testSkipWindowAction(_prev: FormState, form: FormData) {
  if (!testToolsOn()) return { error: "Test tools are off." };
  return dealStep(form, async (dealId, userId) => {
    if (!(await getDealForUser(dealId, userId))) throw new DealError("Deal not found.");
    await skipDisputeWindow(dealId);
  });
}

// ---------------------------------------------------------------------------
// Yabe staff
// ---------------------------------------------------------------------------

function staffExplanation(form: FormData): string | FormState {
  const explanation = String(form.get("explanation") ?? "").trim();
  if (explanation.length < 10) {
    return { error: "Explain the decision in a sentence or two. Both sides see it.", values: formValues(form) };
  }
  if (explanation.length > 1000) return { error: "Keep it under 1,000 characters.", values: formValues(form) };
  return explanation;
}

function parseDecision(form: FormData): DisputeDecision | string {
  switch (form.get("decision")) {
    case "seller":
      return { kind: "seller" };
    case "buyer": {
      const fault = form.get("sellerAtFault");
      if (fault !== "yes" && fault !== "no") return "Choose whether the seller was at fault.";
      return { kind: "buyer", sellerAtFault: fault === "yes" };
    }
    case "partial": {
      const dollars = Number(String(form.get("refund") ?? "").replace(/[$,\s]/g, ""));
      if (!Number.isFinite(dollars) || dollars <= 0) return "Enter how much to refund.";
      return { kind: "partial", refundCents: Math.round(dollars * 100) };
    }
    case "return": {
      const paidBy = form.get("returnPaidBy");
      if (paidBy !== "buyer" && paidBy !== "seller") return "Choose who pays for the return label.";
      return { kind: "return", returnPaidBy: paidBy };
    }
    default:
      return "Choose a decision.";
  }
}

type Audit = { action: string; target: { type: string; id: string }; details?: Record<string, unknown> };

/** Runs a staff step, and writes it to the staff activity log once it worked. */
async function staffStep(
  form: FormData,
  returnTo: string,
  audit: Audit,
  run: (staffId: string) => Promise<unknown>,
  paths: string[],
  area: StaffArea = "support",
): Promise<FormState> {
  const me = await requireAdmin(returnTo, area);
  try {
    await run(me.id);
  } catch (e) {
    if (e instanceof DealError) return { error: e.message, values: formValues(form) };
    throw e;
  }
  await logStaffAction(me.id, audit.action, audit.target, audit.details);
  flushEmailsSoon();
  for (const p of paths) revalidatePath(p);
  return {};
}

export async function resolveDisputeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const dealId = String(form.get("dealId") ?? "");
  await requireAdmin(`/admin/deals/${dealId}`);
  const decision = parseDecision(form);
  if (typeof decision === "string") return { error: decision, values: formValues(form) };
  const explanation = staffExplanation(form);
  if (typeof explanation !== "string") return explanation;
  return staffStep(form, `/admin/deals/${dealId}`, { action: `Settled a problem: ${decision.kind}`, target: { type: "deal", id: dealId }, details: { decision, explanation } }, (staffId) => resolveDispute(dealId, staffId, decision, explanation), [
    "/admin",
    `/admin/deals/${dealId}`,
    `/deals/${dealId}`,
  ]);
}

export async function staffCancelDealAction(_prev: FormState, form: FormData): Promise<FormState> {
  const dealId = String(form.get("dealId") ?? "");
  await requireAdmin(`/admin/deals/${dealId}`);
  const explanation = staffExplanation(form);
  if (typeof explanation !== "string") return explanation;
  const raw = form.get("fault") ?? "none";
  if (raw !== "none" && raw !== "buyer" && raw !== "seller") return { error: "Choose whose side it fell through on.", values: formValues(form) };
  const fault: Fault = raw;
  return staffStep(form, `/admin/deals/${dealId}`, { action: "Ended a deal", target: { type: "deal", id: dealId }, details: { fault, explanation } }, (staffId) => staffCancelDeal(dealId, staffId, explanation, fault), [
    "/admin",
    `/admin/deals/${dealId}`,
    `/deals/${dealId}`,
    "/",
  ]);
}

export async function settleChargebackAction(_prev: FormState, form: FormData): Promise<FormState> {
  const dealId = String(form.get("dealId") ?? "");
  await requireAdmin(`/admin/deals/${dealId}`);
  const explanation = staffExplanation(form);
  if (typeof explanation !== "string") return explanation;
  const outcome = form.get("outcome");
  if (outcome !== "recovered" && outcome !== "absorbed") return { error: "Choose who was at fault.", values: formValues(form) };
  return staffStep(
    form,
    `/admin/deals/${dealId}`,
    { action: outcome === "recovered" ? "Took a payout back after a lost chargeback" : "Absorbed a lost chargeback", target: { type: "deal", id: dealId }, details: { outcome, explanation } },
    (staffId) => settleLostChargeback(dealId, staffId, outcome, explanation),
    ["/admin", `/admin/deals/${dealId}`, `/deals/${dealId}`, "/admin/money"],
  );
}

export async function suspendMemberAction(_prev: FormState, form: FormData): Promise<FormState> {
  const id = String(form.get("memberId") ?? "");
  return staffStep(form, `/admin/members/${id}`, { action: "Suspended a member", target: { type: "member", id } }, (staffId) => suspendMember(staffId, id), [`/admin/members/${id}`, "/"]);
}

export async function unsuspendMemberAction(_prev: FormState, form: FormData): Promise<FormState> {
  const id = String(form.get("memberId") ?? "");
  return staffStep(form, `/admin/members/${id}`, { action: "Unsuspended a member", target: { type: "member", id } }, () => unsuspendMember(id), [`/admin/members/${id}`]);
}

export async function renameMemberAction(_prev: FormState, form: FormData): Promise<FormState> {
  const id = String(form.get("memberId") ?? "");
  return staffStep(form, `/admin/members/${id}`, { action: "Renamed a member", target: { type: "member", id }, details: { name: String(form.get("name") ?? "") } }, () => renameMember(id, String(form.get("name") ?? "")), [`/admin/members/${id}`]);
}

export async function waiveSellerChargeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const chargeId = String(form.get("chargeId") ?? "");
  const memberId = String(form.get("memberId") ?? "");
  return staffStep(form, `/admin/members/${memberId}`, { action: "Waived a cancellation fee", target: { type: "member", id: memberId }, details: { chargeId } }, (staffId) => waiveSellerCharge(staffId, chargeId), [`/admin/members/${memberId}`]);
}

export async function removeListingAction(_prev: FormState, form: FormData): Promise<FormState> {
  const id = String(form.get("listingId") ?? "");
  const reason = String(form.get("reason") ?? "").trim();
  if (reason.length < 10 || reason.length > 1000) {
    return { error: "Tell the buyer why in a sentence or two (they get it by email).", values: formValues(form) };
  }
  return staffStep(form, `/listings/${id}`, { action: "Removed a listing", target: { type: "listing", id }, details: { reason } }, () => removeListing(id, reason), [`/listings/${id}`, "/"]);
}

export async function syncMoneyAction(_prev: FormState, form: FormData): Promise<FormState> {
  void form;
  const me = await requireAdmin("/admin/money", "money");
  try {
    const r = await syncStripe();
    await emailNewIssues(r.newIssues);
  } catch (e) {
    return { error: `Couldn't check with Stripe: ${e instanceof Error ? e.message : String(e)}` };
  }
  await logStaffAction(me.id, "Checked the books against Stripe", { type: "money", id: "sync" });
  flushEmailsSoon();
  revalidatePath("/admin/money");
  return {};
}

export async function resolveMoneyIssueAction(_prev: FormState, form: FormData): Promise<FormState> {
  const id = String(form.get("issueId") ?? "");
  const note = String(form.get("note") ?? "").trim();
  if (note.length < 5 || note.length > 1000) return { error: "Say in a sentence what you found or did.", values: formValues(form) };
  return staffStep(form, "/admin/money", { action: "Closed a money issue", target: { type: "money_issue", id }, details: { note } }, (staffId) => resolveMoneyIssue(id, staffId, note), [
    "/admin/money",
  ], "money");
}

// ---------------------------------------------------------------------------
// Reports and AI screening
// ---------------------------------------------------------------------------

export async function reportAction(_prev: FormState & { done?: boolean }, form: FormData): Promise<FormState & { done?: boolean }> {
  const targetType = String(form.get("targetType") ?? "");
  const targetId = String(form.get("targetId") ?? "");
  const me = await requireUser(`/report?${targetType}=${encodeURIComponent(targetId)}`);
  if (targetType !== "listing" && targetType !== "member" && targetType !== "message") return { error: "Nothing to report." };
  let result: { caseId: string; triage: boolean };
  try {
    result = await fileReport(me.id, {
      targetType,
      targetId,
      reason: String(form.get("reason") ?? ""),
      note: String(form.get("note") ?? ""),
    });
  } catch (e) {
    if (e instanceof DealError) return { error: e.message, values: formValues(form) };
    throw e;
  }
  if (result.triage) {
    after(() => triageCase(result.caseId).then(flushEmailsSoon).catch((e) => console.error("Report triage failed", e)));
  }
  return { done: true };
}

async function caseStep(form: FormData, action: string, run: (staffId: string, caseId: string) => Promise<unknown>): Promise<FormState> {
  const caseId = String(form.get("caseId") ?? "");
  const note = String(form.get("note") ?? "").trim() || undefined;
  return staffStep(form, `/admin/reports/${caseId}`, { action, target: { type: "report_case", id: caseId }, details: note ? { note } : undefined }, (staffId) => run(staffId, caseId), [
    "/admin",
    "/admin/reports",
    `/admin/reports/${caseId}`,
    "/",
  ]);
}

function caseNote(form: FormData, min = 10): string | FormState {
  const note = String(form.get("note") ?? "").trim();
  if (note.length < min) return { error: "Add a sentence on why. It goes in the case history.", values: formValues(form) };
  if (note.length > 1000) return { error: "Keep it under 1,000 characters.", values: formValues(form) };
  return note;
}

export async function dismissCaseAction(_prev: FormState, form: FormData): Promise<FormState> {
  const note = caseNote(form, 3);
  if (typeof note !== "string") return note;
  return caseStep(form, "Dismissed a report", (staffId, caseId) => dismissCase(staffId, caseId, note));
}

export async function reopenCaseAction(_prev: FormState, form: FormData): Promise<FormState> {
  return caseStep(form, "Reopened a report", reopenCase);
}

export async function removeCaseListingAction(_prev: FormState, form: FormData): Promise<FormState> {
  const note = caseNote(form);
  if (typeof note !== "string") return note;
  return caseStep(form, "Removed a reported listing", (staffId, caseId) => removeCaseListing(staffId, caseId, note));
}

export async function warnCaseMemberAction(_prev: FormState, form: FormData): Promise<FormState> {
  const note = caseNote(form);
  if (typeof note !== "string") return note;
  return caseStep(form, "Warned a reported member", (staffId, caseId) => warnCaseMember(staffId, caseId, note));
}

export async function suspendCaseMemberAction(_prev: FormState, form: FormData): Promise<FormState> {
  const note = caseNote(form);
  if (typeof note !== "string") return note;
  return caseStep(form, "Suspended a reported member", (staffId, caseId) => suspendCaseMember(staffId, caseId, note));
}

export async function aiModeAction(_prev: FormState, form: FormData): Promise<FormState> {
  return staffStep(form, "/admin/reports", { action: "Changed the AI switch", target: { type: "setting", id: "ai_mode" }, details: { mode: String(form.get("mode") ?? "") } }, (staffId) => setAiMode(staffId, String(form.get("mode") ?? "")), ["/admin", "/admin/reports"], "owner");
}

export async function aiBudgetAction(_prev: FormState, form: FormData): Promise<FormState> {
  return staffStep(form, "/admin/reports", { action: "Changed the AI budget", target: { type: "setting", id: "ai_budget_usd" }, details: { budget: String(form.get("budget") ?? "") } }, (staffId) => setAiBudget(staffId, String(form.get("budget") ?? "")), ["/admin", "/admin/reports"], "owner");
}

export async function resetTestDataAction(_prev: FormState, form: FormData): Promise<FormState> {
  if (String(form.get("confirm") ?? "").trim() !== "RESET") {
    return { error: "Type RESET (in capitals) to confirm.", values: formValues(form) };
  }
  const done = await staffStep(form, "/admin", { action: "Reset all test data", target: { type: "site", id: "test-data" } }, () => resetTestData(), [
    "/admin",
    "/admin/money",
    "/",
    "/deals",
    "/my-listings",
  ], "owner");
  if (done.error) return done;
  redirect("/admin/money?reset=1");
}

// ---------------------------------------------------------------------------
// The staff team (owners only)
// ---------------------------------------------------------------------------

export async function inviteStaffAction(_prev: FormState, form: FormData): Promise<FormState & { done?: string }> {
  const me = await requireAdmin("/admin/team", "owner");
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const role = String(form.get("role") ?? "");
  try {
    await inviteStaff(me, email, role);
  } catch (e) {
    if (e instanceof DealError) return { error: e.message, values: formValues(form) };
    throw e;
  }
  await logStaffAction(me.id, "Invited someone to staff", { type: "staff", id: email }, { role });
  flushEmailsSoon();
  revalidatePath("/admin/team");
  return { done: email };
}

export async function removeStaffAction(_prev: FormState, form: FormData): Promise<FormState> {
  const me = await requireAdmin("/admin/team", "owner");
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  try {
    await removeStaff(me, email);
  } catch (e) {
    if (e instanceof DealError) return { error: e.message };
    throw e;
  }
  await logStaffAction(me.id, "Removed someone from staff", { type: "staff", id: email });
  flushEmailsSoon();
  revalidatePath("/admin/team");
  return {};
}
