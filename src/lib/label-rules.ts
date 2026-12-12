import { autoRefundDeadline, shipDeadline } from "./deal-rules";

// Pure rules for the seller's prepaid label: the box it's bought for, how it's
// printed, and what happens when USPS never scans the package.

/** The box and weight a label is bought for. */
export type Parcel = { lb: number; inches: [number, number, number] };

/**
 * How the seller gets the label onto the box:
 * - paper: a regular 8.5x11 sheet from a home printer (cut out and tape on)
 * - label_printer: a 4x6 sticker for a thermal label printer
 * - qr: no printer; USPS scans a QR code at the Post Office counter and prints it there
 */
export const LABEL_PRINTS = ["paper", "label_printer", "qr"] as const;
export type LabelPrint = (typeof LABEL_PRINTS)[number];

export const LABEL_PRINT_NAMES: Record<LabelPrint, string> = {
  paper: "Regular printer (8.5×11 paper)",
  label_printer: "Label printer (4×6)",
  qr: "No printer: QR code for the Post Office",
};

export function isLabelPrint(v: unknown): v is LabelPrint {
  return typeof v === "string" && (LABEL_PRINTS as readonly string[]).includes(v);
}

/** Shippo's label file type for each choice. QR codes come with a PNG label. */
export function shippoFileType(print: LabelPrint) {
  return print === "label_printer" ? "PDF_4x6" : print === "qr" ? "PNG" : "PDF";
}

/**
 * Yabe pays up to this much more than the buyer paid for shipping when the
 * seller's real box is bigger or heavier than Yabe's guess (Ethan, Dec 11).
 */
export const BOX_EXTRA_COVERED_CENTS = 10_00;

/** USPS limits: 70 lb, no side over 108 inches, and the longest side plus the girth around the other two at most 130 inches. */
export const MAX_PARCEL_LB = 70;
export const MAX_PARCEL_INCHES = 108;
export const MAX_LENGTH_PLUS_GIRTH = 130;

export function lengthPlusGirth(inches: [number, number, number]) {
  const [a, b, c] = [...inches].sort((x, y) => y - x);
  return a + 2 * (b + c);
}

export function sameParcel(a: Parcel, b: Parcel) {
  return a.lb === b.lb && a.inches.every((n, i) => n === b.inches[i]);
}

/**
 * The most Yabe will spend on the label. The box Yabe guessed is always bought,
 * since a wrong guess is Yabe's mistake. A box the seller changed may cost up
 * to $10 more than the buyer paid for shipping.
 */
export function labelBudgetCents(shippingPaidCents: number, sellerChangedBox: boolean) {
  return sellerChangedBox ? shippingPaidCents + BOX_EXTRA_COVERED_CENTS : Infinity;
}

/** Carrier statuses that mean USPS has the package. */
export const SCANNED_STATUSES = ["TRANSIT", "DELIVERED", "RETURNED", "FAILURE"];
const SCANNED = new Set(SCANNED_STATUSES);

export function isScanned(trackingStatus: string | null | undefined) {
  return Boolean(trackingStatus && SCANNED.has(trackingStatus));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Days a label must be old before an unscanned package can cancel the deal: blue-box drop-offs scan late. */
export const NO_SCAN_GRACE_DAYS = 2;

type LabelFacts = { paidAt: Date; labelAt: Date; trackingStatus: string | null };

/** Remind the seller once: the ship-by date passed and USPS still hasn't scanned the package. */
export function noScanReminderDue(s: LabelFacts & { remindedAt: Date | null }, now = new Date()) {
  return !isScanned(s.trackingStatus) && s.remindedAt === null && now > shipDeadline(s.paidAt) && now.getTime() > s.labelAt.getTime() + DAY_MS;
}

/** When an unscanned package cancels the deal: the same day a seller who never shipped would be refunded, with a grace period for late labels. */
export function noScanCancelAt(s: { paidAt: Date; labelAt: Date }) {
  const refundDay = autoRefundDeadline(s.paidAt);
  const grace = new Date(s.labelAt.getTime() + NO_SCAN_GRACE_DAYS * DAY_MS);
  return refundDay > grace ? refundDay : grace;
}

/** The seller always gets the reminder at least a day before the deal is cancelled. */
export function noScanCancelDue(s: LabelFacts & { remindedAt: Date | null }, now = new Date()) {
  if (isScanned(s.trackingStatus) || s.remindedAt === null) return false;
  return now > noScanCancelAt(s) && now.getTime() > s.remindedAt.getTime() + DAY_MS;
}
