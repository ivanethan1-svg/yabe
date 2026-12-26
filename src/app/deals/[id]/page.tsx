import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  acceptCounterAction,
  acceptReturnAction,
  backOutAction,
  cancelLabelAction,
  declineCounterAction,
  cancelUnshippedAction,
  confirmAction,
  confirmPickupAction,
  confirmReceiptAction,
  payAction,
  testDeliverAction,
  testReturnDeliveredAction,
  testScanAction,
  testSkipReturnCheckAction,
  testSkipWindowAction,
  undoConfirmAction,
} from "@/app/actions";
import { ActionButton } from "@/components/action-button";
import { CategoryArt } from "@/components/category-art";
import {
  canCancelUnshipped,
  canChat,
  canConfirm,
  canReportProblem,
  currentStep,
  stepsReached,
  autoRefundDeadline,
  disputeDeadline,
  isNewSeller,
  payoutDueAt,
  payDeadline,
  pickupAutoConfirmAt,
  returnRefundDueAt,
  shipDeadline,
  stepsFor,
  type DealFacts,
} from "@/lib/deal-rules";
import { dealPulse, getDealForUser, getMessages, type DealView } from "@/lib/deals";
import { BUYER_PROTECTION_LABEL, buyerProtectionFee, buyerTotal, formatMoney, SELLER_FEE_LABEL, sellerFee, sellerPayout } from "@/lib/money";
import { isHighValue, isPickupOnly, NEW_SELLER_PAYOUT_DAYS, NEW_SELLER_SALES, RETURN_INSPECTION_DAYS, SIGNATURE_FEE_CENTS } from "@/lib/rules";
import { requireUser } from "@/lib/session";
import { BUYER_BACK_OUT_REASONS, SELLER_BACK_OUT_REASONS } from "@/lib/price-data-rules";
import { Chat, type ChatLine } from "./chat";
import { CounterForm, LabelForm, PickupCodeForm, ProblemForm, ShipForm } from "./deal-forms";
import { db } from "@/db";
import { payment, shipment, user, type Address } from "@/db/schema";
import { reconcileCheckouts } from "@/lib/payments";
import { flushEmailsSoon } from "@/lib/email";
import { pickupCode } from "@/lib/pickup-code";
import { shippoConfigured } from "@/lib/shippo";
import { testToolsOn as testTools } from "@/lib/test-tools";
import { isScanned, type LabelPrint, type Parcel } from "@/lib/label-rules";
import { defaultParcel } from "@/lib/shipping-quote";
import { and, eq, isNotNull } from "drizzle-orm";

const shortDate = (d: Date) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

function facts(d: DealView): DealFacts {
  return { ...d };
}

export const metadata: Metadata = { title: "Deal" };

export default async function DealPage({ params, searchParams }: PageProps<"/deals/[id]">) {
  const [{ id }, { paid }] = await Promise.all([params, searchParams]);
  const me = await requireUser(`/deals/${id}`);
  // The deal's fingerprint is read before anything else, so a change that lands while the
  // page loads makes the next check say "changed" (never the other way round).
  const pulse = await dealPulse(id, me.id);
  let d = pulse ? await getDealForUser(id, me.id) : null;
  if (!d) notFound();
  if (paid && d.role === "buyer" && d.stage === "confirmed") {
    await reconcileCheckouts(d.id);
    flushEmailsSoon();
    d = (await getDealForUser(id, me.id))!;
  }
  const [messages, ships, [seller], [paidRow]] = await Promise.all([
    getMessages(d.id),
    db.select().from(shipment).where(eq(shipment.dealId, d.id)),
    // The seller's saved address and printer choice, which only the seller sees.
    d.role === "seller"
      ? db.select({ shipFrom: user.shipFrom, labelPrint: user.labelPrint }).from(user).where(eq(user.id, d.sellerId))
      : [],
    db
      .select({ payoutCents: payment.payoutCents })
      .from(payment)
      .where(and(eq(payment.dealId, d.id), isNotNull(payment.transferId))),
  ]);
  const ship = ships.find((s) => !s.isReturn);
  const back = ships.find((s) => s.isReturn);
  const extras: Extras = {
    hasYabeLabel: Boolean(ship?.shippoTransactionId),
    trackingUrl: ship?.trackingUrl ?? null,
    savedFrom: seller?.shipFrom ?? null,
    savedPrint: seller?.labelPrint ?? null,
    label: ship?.shippoTransactionId
      ? { print: ship.labelPrint ?? "label_printer", parcel: ship.parcel, scanned: isScanned(ship.trackingStatus) }
      : null,
    returnLabel: back ? { carrier: back.carrier, trackingNumber: back.trackingNumber, trackingUrl: back.trackingUrl } : null,
    payoutCents: paidRow?.payoutCents ?? null,
    confirmedAt: d.confirmedAt,
  };

  const otherName = d.role === "buyer" ? d.sellerName : d.buyerName;
  const lines: ChatLine[] = messages.map((m) => ({
    id: m.id,
    kind: m.senderId === null ? "sys" : m.senderId === me.id ? "me" : "them",
    body: m.body,
    photoUrl: m.hasPhoto ? `/api/photos/${m.id}` : null,
    at: m.createdAt.toISOString(),
  }));
  const chat = canChat(d.stage);

  return (
    <>
      {paid && d.role === "buyer" && (
        <p className="banner" role="status">
          {d.stage === "confirmed" ? "Payment received. Updating the deal…" : "Payment received. Yabe holds the money until you have the item."}
        </p>
      )}
      <Link href="/deals" className="who">← All deals</Link>
      <div className="deal">
        <Chat
          dealId={d.id}
          otherName={otherName}
          lines={lines}
          pulse={pulse}
          canSend={chat.ok}
          closedReason={chat.ok ? undefined : chat.reason}
        />
        <aside className="dpanel">
          <div className="art">
            <CategoryArt category={d.category} />
            <div className="price">{formatMoney(d.priceCents)}</div>
          </div>
          <div className="pbody">
            <div>
              <h2>
                <Link href={`/listings/${d.listingId}`} style={{ textDecoration: "none" }}>{d.title}</Link>
              </h2>
              <div className="who2">
                <span>Buyer <b>{d.buyerName}</b></span>
                <span>Seller <b>{d.sellerName}</b></span>
              </div>
            </div>
            <Steps d={d} />
            <DealActions d={d} otherName={otherName} x={extras} />
            <Summary d={d} />
            <Link href={`/report?member=${d.role === "buyer" ? d.sellerId : d.buyerId}`} className="who">
              Report {otherName}
            </Link>
          </div>
        </aside>
      </div>
    </>
  );
}

function Steps({ d }: { d: DealView }) {
  const now = currentStep(d);
  // A deal that ended early keeps the ticks for the steps it finished.
  const reached = now === -1 ? stepsReached(d) : now;
  return (
    <ol className="steps">
      {stepsFor(d.priceCents, d.category, d.sellerPaidSales).map((s, i) => {
        const done = i < reached;
        const extra =
          i === 1 && d.stage === "talking"
            ? ` · buyer ${d.buyerConfirmed ? "✓" : "waiting"}, seller ${d.sellerConfirmed ? "✓" : "waiting"}`
            : "";
        return (
          <li key={s.title} className={done ? "done" : i === now ? "now" : ""} aria-current={i === now ? "step" : undefined}>
            <span className="dot">{done ? "✓" : i + 1}</span>
            <div>
              <b>{s.title}</b>
              <small>{s.detail}{extra}</small>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

type Extras = {
  hasYabeLabel: boolean;
  trackingUrl: string | null;
  savedFrom: Address | null;
  savedPrint: LabelPrint | null;
  /** The seller's Yabe label to the buyer. Labels from before Dec 12 were all 4x6. */
  label: { print: LabelPrint; parcel: Parcel | null; scanned: boolean } | null;
  returnLabel: { carrier: string; trackingNumber: string; trackingUrl: string | null } | null;
  /** What the seller was actually sent (lower after a partial refund). */
  payoutCents: number | null;
  confirmedAt: Date | null;
};

function DealActions({ d, otherName, x }: { d: DealView; otherName: string; x: Extras }) {
  const fields = { dealId: d.id };
  const backOutChoice = {
    name: "reason",
    prompt: "Why are you backing out?",
    options: d.role === "buyer" ? BUYER_BACK_OUT_REASONS : SELLER_BACK_OUT_REASONS,
  };
  const f = facts(d);
  const pickup = isPickupOnly(d.category);
  const total = buyerTotal(d.priceCents, d.shippingCents);
  const stack = (children: React.ReactNode) => <div style={{ display: "grid", gap: 8 }}>{children}</div>;
  const wait = (text: string) => <button className="btn wide" disabled>{text}</button>;

  switch (d.stage) {
    case "cancelled":
      return <p className="note">This deal was cancelled. The reason is in the chat.</p>;

    case "talking": {
      if (d.counterCents !== null) {
        const was = formatMoney(d.priceCents);
        const now = formatMoney(d.counterCents);
        return d.role === "buyer"
          ? stack(
              <>
                <p className="note"><b>{otherName} countered at {now}</b> (your price was {was}).</p>
                <ActionButton action={acceptCounterAction} fields={fields} label={`Accept ${now}`} />
                <small className="who">
                  You&apos;d pay {formatMoney(buyerTotal(d.counterCents, d.shippingCents))} in total, with shipping and the buyer protection fee, plus sales tax if it applies to your address.
                </small>
                <ActionButton action={declineCounterAction} fields={fields} label={`Decline, keep ${was}`} className="btn ghost wide" />
              </>,
            )
          : stack(
              <>
                {wait(`Your counter of ${now} is waiting for ${otherName}`)}
                <CounterForm dealId={d.id} label="Change my counter" />
              </>,
            );
      }
      const iConfirmed = d.role === "buyer" ? d.buyerConfirmed : d.sellerConfirmed;
      const theyConfirmed = d.role === "buyer" ? d.sellerConfirmed : d.buyerConfirmed;
      if (iConfirmed) {
        return stack(
          <>
            {wait(`You confirmed. Waiting for ${otherName}`)}
            <ActionButton action={undoConfirmAction} fields={fields} label="Undo my confirm" className="btn ghost wide" />
          </>,
        );
      }
      const verdict = canConfirm(f, d.role);
      const needsPhoto = d.role === "seller" && isHighValue(d.priceCents) && !d.sellerSentPhoto;
      const needsPayouts = d.role === "seller" && !d.sellerPayoutsReady;
      return stack(
        <>
          <ActionButton
            action={confirmAction}
            fields={fields}
            disabled={!verdict.ok}
            className="btn accent wide"
            label={`Confirm deal at ${formatMoney(d.priceCents)}`}
          />
          {needsPhoto && <small className="who">Over $500: send at least one photo of the item before you confirm.</small>}
          {needsPayouts && (
            <small className="who">
              <Link href="/payouts">Set up payouts</Link> before you confirm, so Yabe can pay you.
            </small>
          )}
          {d.role === "buyer" && <small className="who">After you both confirm, you pay and Yabe holds the money.</small>}
          {theyConfirmed && <small className="who">{otherName} already confirmed.</small>}
          {d.role === "seller" && d.bidId === null && <CounterForm dealId={d.id} label="Counter with another price" />}
          <ActionButton
            action={backOutAction}
            fields={fields}
            choice={backOutChoice}
            label="Back out"
            className="btn quiet wide"
            confirmText="Back out of this deal? The listing goes back on the wanted board."
          />
        </>,
      );
    }

    case "confirmed": {
      const by = x.confirmedAt ? shortDate(payDeadline(x.confirmedAt)) : null;
      const backOut = (
        <ActionButton
          action={backOutAction}
          fields={fields}
          choice={backOutChoice}
          label="Back out"
          className="btn quiet wide"
          confirmText="Back out of this deal? Nothing has been charged, and the listing goes back on the wanted board."
        />
      );
      return d.role === "buyer"
        ? stack(
            <>
              <ActionButton action={payAction} fields={fields} className="btn accent wide" label={`Pay ${formatMoney(total)}`} pendingLabel="Opening secure checkout…" />
              <small className="who">
                Secure checkout by Stripe. Yabe holds the money until you have the item.
                {by && ` Pay by ${by}, or the deal is cancelled.`}
              </small>
              {backOut}
            </>,
          )
        : stack(
            <>
              {wait(`Waiting for ${otherName} to pay${by ? ` (by ${by})` : ""}`)}
              {backOut}
            </>,
          );
    }

    case "paid": {
      const by = d.paidAt ? shortDate(shipDeadline(d.paidAt)) : "";
      if (d.role === "seller") {
        return stack(
          <>
            <p className="note"><b>{d.buyerName} paid.</b> {pickup ? "Meet up and hand it over" : "Ship it"} by {by}.</p>
            {pickup ? (
              <PickupCodeForm dealId={d.id} buyerName={d.buyerName} />
            ) : shippoConfigured() ? (
              <LabelForm
                dealId={d.id}
                saved={x.savedFrom}
                savedPrint={x.savedPrint}
                box={defaultParcel(d.category)}
                signature={isHighValue(d.priceCents)}
              />
            ) : (
              <ShipForm dealId={d.id} />
            )}
          </>,
        );
      }
      return stack(
        <>
          {wait(`Waiting for ${otherName} to ${pickup ? "meet up" : "ship"} (by ${by})`)}
          {pickup && (
            <p className="note">
              <b>Your pickup code: {pickupCode(d.id)}</b>
              <br />
              Give it to {otherName} only once the item is in your hands. It tells Yabe you picked it up, and starts your 3 days to report a problem.
            </p>
          )}
          {d.paidAt && (
            <small className="who">If nothing happens by {shortDate(autoRefundDeadline(d.paidAt))}, Yabe refunds you automatically.</small>
          )}
          {canCancelUnshipped(f, "buyer").ok && (
            <ActionButton
              action={cancelUnshippedAction}
              fields={fields}
              label="Cancel and get a full refund"
              className="btn ghost wide"
              confirmText="The seller missed the shipping deadline. Cancel and refund everything you paid?"
            />
          )}
        </>,
      );
    }

    case "shipped":
    case "delivered": {
      const inTransit = d.stage === "shipped";
      const until = d.deliveredAt ? shortDate(disputeDeadline(d.deliveredAt)) : null;
      const newSeller = isNewSeller(d.sellerPaidSales);
      const payDay = d.deliveredAt ? shortDate(payoutDueAt(d.deliveredAt, d.sellerPaidSales)) : null;
      const status = inTransit
        ? pickup
          ? `Handed over · waiting for ${d.buyerName} to confirm the pickup`
          : `In transit · ${d.carrier} ${d.trackingNumber}`
        : `${pickup ? "Picked up" : "Delivered"}${until ? ` · problem window ends ${until}` : ""}`;
      if (d.role === "seller") {
        return stack(
          <>
            {inTransit && x.label && !x.label.scanned ? (
              <LabelReady d={d} label={x.label} />
            ) : (
              <>
                {wait(status)}
                {inTransit && pickup && <PickupCodeForm dealId={d.id} buyerName={d.buyerName} late />}
                {inTransit && x.hasYabeLabel && (
                  <a className="btn ghost wide" href={`/api/deals/${d.id}/label`} target="_blank" rel="noreferrer">
                    Print the label again
                  </a>
                )}
              </>
            )}
            {newSeller ? (
              <small className="who">
                Your first {NEW_SELLER_SALES} sales on Yabe are paid {NEW_SELLER_PAYOUT_DAYS} days after {pickup ? "the pickup" : "delivery"}
                {payDay ? `, so this one goes out on ${payDay}` : ""}, as long as no problem is reported.
                {d.receiptConfirmed && ` ${d.buyerName} already confirmed it's as described.`}
              </small>
            ) : (
              <small className="who">
                You&apos;re paid when {d.buyerName} confirms it&apos;s as described, or automatically {until ? `after ${until}` : pickup ? "3 days after they confirm the pickup" : "3 days after delivery"} if no problem is reported.
              </small>
            )}
            <TestTools d={d} scanned={x.label?.scanned} />
          </>,
        );
      }
      return stack(
        <>
          {inTransit && pickup && (
            <>
              <p className="note">
                <b>{otherName} says they handed it over, without your pickup code ({pickupCode(d.id)}).</b> Confirm once you have it. You
                then have 3 days to report a problem. If you didn&apos;t get it, report a problem.
                {d.shippedAt && ` If you do neither by ${shortDate(pickupAutoConfirmAt(d.shippedAt))}, Yabe staff review the deal and decide.`}
              </p>
              <ActionButton
                action={confirmPickupAction}
                fields={fields}
                className="btn wide"
                label="I picked it up"
                confirmText="Confirm you have the item? This starts the 3-day window to report a problem."
              />
            </>
          )}
          {inTransit && !pickup && (
            <p className="note">
              {x.label && !x.label.scanned ? `${otherName} made the label. Waiting for USPS to scan it:` : "On its way:"} {d.carrier} tracking{" "}
              {x.trackingUrl ? <a href={x.trackingUrl} target="_blank" rel="noreferrer">{d.trackingNumber}</a> : d.trackingNumber}.
            </p>
          )}
          {d.receiptConfirmed ? (
            <p className="note"><b>You confirmed it&apos;s as described.</b> Thanks! The deal is done on your side.</p>
          ) : (
            <ActionButton
              action={confirmReceiptAction}
              fields={fields}
              className={inTransit && pickup ? "btn ghost wide" : "btn wide"}
              label={`It's as described, pay ${otherName}`}
              confirmText={`Release ${formatMoney(d.priceCents)} to ${otherName}? Only do this once you have the item and it's as described. You can't report a problem after this.`}
            />
          )}
          {canReportProblem(f, "buyer").ok && <ProblemForm dealId={d.id} />}
          <TestTools d={d} scanned={x.label?.scanned} />
        </>,
      );
    }

    case "disputed":
      return (
        <p className="note">
          <b>Problem reported.</b> Yabe is reviewing the chat, photos and tracking, and the money stays on hold. Add
          anything that helps in the chat. If a return is needed, whoever is at fault pays for it.
        </p>
      );

    case "returning": {
      const back = d.returnDeliveredAt;
      const by = back ? shortDate(returnRefundDueAt(back)) : "";
      if (d.role === "buyer") {
        return back ? (
          <p className="note">
            <b>Delivered back to {otherName}.</b> They have until {by} to check it&apos;s what you sent, then you&apos;re
            refunded.
          </p>
        ) : (
          stack(
            <>
              <p className="note">
                <b>Send it back for your refund.</b> Print the prepaid label, pack the item and drop it off. Once tracking
                shows {otherName} has it, they get {RETURN_INSPECTION_DAYS} days to check it, then you&apos;re refunded.
              </p>
              <a className="btn wide" href={`/api/deals/${d.id}/label`} target="_blank" rel="noreferrer">
                Print the return label
              </a>
              {x.returnLabel && (
                <small className="who">
                  {x.returnLabel.carrier} tracking{" "}
                  {x.returnLabel.trackingUrl ? (
                    <a href={x.returnLabel.trackingUrl} target="_blank" rel="noreferrer">{x.returnLabel.trackingNumber}</a>
                  ) : (
                    x.returnLabel.trackingNumber
                  )}
                </small>
              )}
              <ReturnTestTools d={d} />
            </>,
          )
        );
      }
      return back
        ? stack(
            <>
              <p className="note">
                <b>The return was delivered to you. Check it by {by}.</b> Is it the item you sent, in the same condition? If
                you do nothing, {otherName} is refunded on {by}.
              </p>
              <ActionButton
                action={acceptReturnAction}
                fields={fields}
                className="btn wide"
                label={`It came back fine, refund ${otherName}`}
                confirmText={`Refund ${otherName} now? Only do this once you've checked the item is what you sent.`}
              />
              <ProblemForm dealId={d.id} isReturn />
              <ReturnTestTools d={d} />
            </>,
          )
        : stack(
            <>
              {wait(`Coming back to you${x.returnLabel ? ` · ${x.returnLabel.carrier} ${x.returnLabel.trackingNumber}` : ""}`)}
              <small className="who">
                Yabe decided on a return. Once it&apos;s delivered back to your saved address you get {RETURN_INSPECTION_DAYS} days to
                check it before the buyer is refunded.
              </small>
              <ReturnTestTools d={d} />
            </>,
          );
    }

    case "refunded":
      return (
        <p className="note">
          <b>Refunded.</b> Yabe refunded the buyer. The reason is in the chat.
        </p>
      );

    case "completed":
      return (
        <p className="note">
          <b>Deal complete.</b>{" "}
          {d.role === "seller" ? `${formatMoney(x.payoutCents ?? sellerPayout(d.priceCents))} was sent to your payout account.` : "Enjoy it!"}
        </p>
      );
  }
}

/** The seller made the label and USPS hasn't scanned the package yet: what to do now. */
function LabelReady({ d, label }: { d: DealView; label: NonNullable<Extras["label"]> }) {
  const qr = label.print === "qr";
  const by = d.paidAt ? shortDate(shipDeadline(d.paidAt)) : null;
  const href = `/api/deals/${d.id}/label`;
  return (
    <>
      <p className="note">
        <b>Your label is ready.</b> {qr ? "Show the QR code at a Post Office" : "Print it and drop the box off"}
        {by ? ` by ${by}` : ""}. You&apos;re done once USPS scans it.
      </p>
      <a className="btn wide" href={qr ? `${href}?qr=1` : href} target="_blank" rel="noreferrer">
        {qr ? "Show the QR code" : "Print your label"}
      </a>
      <ol className="steps-howto">
        {qr ? (
          <>
            <li>Pack the item in the box and tape it shut.</li>
            <li>Take it to any Post Office counter. Show the QR code on your phone (or a screenshot of it).</li>
            <li>They print the label and put it on for you.</li>
          </>
        ) : (
          <>
            <li>Pack the item in the box and tape it shut.</li>
            <li>
              {label.print === "paper" ? "Print on regular paper, cut out the label, and tape" : "Stick"} it flat on the biggest side.
              Cover or remove any old labels or barcodes.
            </li>
            <li>
              Drop it at a Post Office or a blue USPS box (if it fits), or{" "}
              <a href="https://tools.usps.com/schedule-pickup-steps.htm" target="_blank" rel="noreferrer">book a free USPS pickup</a> from your door.
            </li>
          </>
        )}
      </ol>
      {label.parcel && (
        <small className="who">
          This label is for a {label.parcel.inches.join(" × ")} in box up to {label.parcel.lb} lb. A bigger or heavier box can be charged extra by USPS.
        </small>
      )}
      {qr && (
        <a className="btn ghost wide" href={href} target="_blank" rel="noreferrer">I found a printer: print the label instead</a>
      )}
      <ActionButton
        action={cancelLabelAction}
        fields={{ dealId: d.id }}
        className="btn ghost wide"
        label="Wrong address or box? Cancel this label"
        pendingLabel="Cancelling the label…"
        confirmText="Cancel this label? Don't use it after this. You can make a new one right away, and the ship-by date stays the same."
      />
    </>
  );
}

/** Shortcuts for trying the flow in test mode. Hidden unless YABE_TEST_TOOLS=true. */
function TestTools({ d, scanned }: { d: DealView; scanned?: boolean }) {
  if (!testTools()) return null;
  const fields = { dealId: d.id };
  return d.stage === "shipped" && !isPickupOnly(d.category) ? (
    <>
      {scanned === false && (
        <ActionButton action={testScanAction} fields={fields} className="btn ghost wide" label="Test mode: USPS scans the package" />
      )}
      <ActionButton action={testDeliverAction} fields={fields} className="btn ghost wide" label="Test mode: carrier marks delivered" />
    </>
  ) : d.stage === "delivered" ? (
    <ActionButton action={testSkipWindowAction} fields={fields} className="btn ghost wide" label={`Test mode: skip ahead ${isNewSeller(d.sellerPaidSales) ? NEW_SELLER_PAYOUT_DAYS : 3} days`} />
  ) : null;
}

/** Test-mode shortcuts for a return: the carrier delivers it, then the seller's check time passes. */
function ReturnTestTools({ d }: { d: DealView }) {
  if (!testTools()) return null;
  const fields = { dealId: d.id };
  return d.returnDeliveredAt ? (
    <ActionButton action={testSkipReturnCheckAction} fields={fields} className="btn ghost wide" label={`Test mode: skip ahead ${RETURN_INSPECTION_DAYS} days`} />
  ) : (
    <ActionButton action={testReturnDeliveredAction} fields={fields} className="btn ghost wide" label="Test mode: carrier delivers the return" />
  );
}

function Summary({ d }: { d: DealView }) {
  const pickup = isPickupOnly(d.category);
  if (d.role === "buyer") {
    return (
      <>
        <div className="sum">
          <span>Item price</span><span>{formatMoney(d.priceCents)}</span>
          <span>{pickup ? "Local pickup" : "Shipping"}</span>
          <span>{pickup || d.shippingCents > 0 ? formatMoney(d.shippingCents) : "Not charged yet"}</span>
          <span>Buyer protection ({BUYER_PROTECTION_LABEL})</span><span>{formatMoney(buyerProtectionFee(d.priceCents))}</span>
          {d.paidTotalCents !== null ? (
            <>
              {d.paidTaxCents ? <><span>Sales tax</span><span>{formatMoney(d.paidTaxCents)}</span></> : null}
              <span className="t">You paid</span><span className="t">{formatMoney(d.paidTotalCents)}</span>
            </>
          ) : (
            <><span className="t">Total</span><span className="t">{formatMoney(buyerTotal(d.priceCents, d.shippingCents))}</span></>
          )}
        </div>
        {d.paidTotalCents === null && (
          <p className="who" style={{ margin: 0 }}>
            Plus sales tax where it applies (Texas addresses for now). Checkout shows the exact amount for your address.
          </p>
        )}
        {isHighValue(d.priceCents) && !pickup && (
          <p className="who" style={{ margin: 0 }}>
            Over $500: delivery needs your signature. Shipping includes the carrier&apos;s {formatMoney(SIGNATURE_FEE_CENTS)} signature fee.
          </p>
        )}
      </>
    );
  }
  return (
    <>
      <div className="sum">
        <span>Agreed price</span><span>{formatMoney(d.priceCents)}</span>
        <span>Yabe fee ({SELLER_FEE_LABEL})</span><span>−{formatMoney(sellerFee(d.priceCents))}</span>
        {d.stage === "refunded" || d.stage === "cancelled" ? (
          <>
            <span className="t">You get</span>
            <span className="t">{formatMoney(0)} ({d.stage === "refunded" ? "refunded to the buyer" : "deal cancelled"})</span>
          </>
        ) : (
          <>
            <span className="t">{d.stage === "returning" ? "On hold during the return" : "You get"}</span>
            <span className="t">{formatMoney(sellerPayout(d.priceCents))}</span>
          </>
        )}
      </div>
      <p className="who" style={{ margin: 0 }}>
        {pickup
          ? `Local pickup only. Meet ${d.buyerName} near ZIP ${d.shipToZip}.`
          : `${d.buyerName} pays shipping to ZIP ${d.shipToZip}. Yabe gives you a prepaid label${isHighValue(d.priceCents) ? ", with signature required on delivery" : ""}.`}
      </p>
    </>
  );
}
