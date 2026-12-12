import Link from "next/link";
import { notFound } from "next/navigation";
import { settleChargebackAction, staffCancelDealAction } from "@/app/actions";
import { chatOpenToStaff, getDealCase, requireAdmin } from "@/lib/admin";
import { STAGE_LABEL } from "@/lib/deal-rules";
import { getMessages } from "@/lib/deals";
import { formatMoney, sellerFaultFee, sellerPayout, withTax } from "@/lib/money";
import { stripeIsLive } from "@/lib/mode";
import { isHighValue, isPickupOnly } from "@/lib/rules";
import { StaffForm } from "../../staff-form";
import { ResolveForm } from "./resolve-form";

export const metadata = { title: "Staff: deal" };

const when = (d: Date | null) =>
  d ? d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" }) : "–";

const DECISION: Record<string, string> = {
  seller: "seller paid",
  buyer: "buyer refunded in full",
  partial: "partial refund",
  return: "return, then refund",
};

export default async function StaffDealPage({ params }: PageProps<"/admin/deals/[id]">) {
  const { id } = await params;
  const me = await requireAdmin(`/admin/deals/${id}`);
  const c = await getDealCase(id);
  if (!c) notFound();
  const d = c.deal;
  const showChat = await chatOpenToStaff(d.id);
  const messages = showChat ? await getMessages(d.id) : [];
  const open = c.disputes.find((x) => x.status === "open");
  const paid = c.payments.find((p) => p.status === "succeeded") ?? c.payments[0];
  const pickup = isPickupOnly(c.category);
  const finished = d.stage === "completed" || d.stage === "cancelled" || d.stage === "refunded";
  const party = me.id === d.buyerId || me.id === d.sellerId;
  const name = (senderId: string | null) =>
    senderId === null ? "Yabe" : senderId === d.buyerId ? `${c.buyerName} (buyer)` : `${c.sellerName} (seller)`;

  return (
    <>
      <Link href="/admin" className="who">← Overview</Link>
      <div className="head" style={{ marginTop: 8 }}>
        <div>
          <h1>{c.title}</h1>
          <p className="sub">
            {c.category} · {c.condition} · {formatMoney(d.priceCents)} · now: <b>{STAGE_LABEL[d.stage]}</b>
            {d.chargeback && <> · chargeback: <b>{d.chargeback}</b></>}
            {d.lostFlaggedAt && d.stage === "shipped" && <> · <b>possibly lost</b> (flagged {when(d.lostFlaggedAt)})</>}
            {d.payoutFailures > 0 && <> · payout failed {d.payoutFailures}×</>}
            {d.returnDeliveredAt && <> · return delivered to the seller {when(d.returnDeliveredAt)}</>}
          </p>
        </div>
      </div>
      <div className="case">
        <section>
          <h2 style={{ marginBottom: 10 }}>Chat and photos</h2>
          {showChat ? (
            <div className="log">
              {messages.map((m) => (
                <div key={m.id} className={`m${m.senderId === null ? " sys" : ""}`}>
                  <small>{name(m.senderId)} · {when(m.createdAt)}</small>
                  {m.body && <div style={{ whiteSpace: "pre-wrap" }}>{m.body}</div>}
                  {m.hasPhoto && (
                    <a href={`/api/photos/${m.id}`} target="_blank" rel="noreferrer">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/photos/${m.id}`} alt={`Photo from ${name(m.senderId)}`} />
                    </a>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="note">
              The chat stays private unless the buyer reports a problem or their bank disputes the charge. The facts on
              the right are enough to end a stuck deal.
            </p>
          )}
        </section>
        <aside style={{ display: "grid", gap: 16 }}>
          {c.disputes.map((x) => (
            <div key={x.id} className="panel">
              <b>
                {x.status === "open"
                  ? x.openedById === d.sellerId
                    ? "Seller reported a problem with the return"
                    : "Problem reported"
                  : `Settled: ${DECISION[x.decision ?? ""] ?? x.decision}`}
              </b>
              <p className="note">&ldquo;{x.reason}&rdquo;</p>
              <small className="who">Reported {when(x.createdAt)}{x.resolvedAt && ` · settled ${when(x.resolvedAt)}`}</small>
              {x.refundCents !== null && <small className="who">Refunded {formatMoney(x.refundCents)}</small>}
              {x.returnPaidBy && <small className="who">Return label paid by {x.returnPaidBy === "buyer" ? "the buyer" : "Yabe (seller at fault)"}</small>}
              {x.outcome && <p className="note"><b>Staff note:</b> {x.outcome}</p>}
            </div>
          ))}

          <div className="panel">
            <b>People</b>
            <div className="people">
              <small>Buyer</small>
              <span><Link href={`/admin/members/${d.buyerId}`}>{c.buyerName}</Link> · {c.buyerEmail}</span>
              <small>Seller</small>
              <span><Link href={`/admin/members/${d.sellerId}`}>{c.sellerName}</Link> · {c.sellerEmail}</span>
            </div>
          </div>

          <div className="panel">
            <b>Money</b>
            {paid ? (
              <div className="sum">
                <span>Item</span><span>{formatMoney(paid.itemCents)}</span>
                <span>Shipping</span><span>{formatMoney(paid.shippingCents)}</span>
                <span>Buyer protection</span><span>{formatMoney(paid.protectionCents)}</span>
                {paid.taxCents > 0 && <><span>Sales tax{paid.taxState ? ` (${paid.taxState} ${paid.taxPostalCode ?? ""})` : ""}</span><span>{formatMoney(paid.taxCents)}</span></>}
                <span className="t">Buyer paid</span><span className="t">{formatMoney(paid.totalCents)}</span>
                {paid.refundedCents > 0 && <><span>Refunded</span><span>{formatMoney(paid.refundedCents)}</span></>}
                {paid.taxRefundedCents > 0 && <><span>Sales tax refunded</span><span>{formatMoney(paid.taxRefundedCents)}</span></>}
                <span>Seller {paid.transferId ? "got" : "would get"}</span>
                <span>{formatMoney(paid.payoutCents ?? sellerPayout(d.priceCents))}</span>
                {paid.sellerFeeCents != null && <><span>Yabe seller fee</span><span>{formatMoney(paid.sellerFeeCents)}</span></>}
                {paid.stripeFeeCents != null && <><span>Stripe card fee</span><span>{formatMoney(paid.stripeFeeCents)}</span></>}
                <span>Status</span>
                <span>
                  {paid.status === "refunded"
                    ? "Refunded"
                    : paid.transferId
                      ? "Paid to seller"
                      : d.chargeback === "lost"
                        ? "Bank refunded buyer"
                        : paid.refundedCents > 0
                          ? "Partly refunded"
                          : "Held by Yabe"}
                </span>
              </div>
            ) : (
              <p className="note">Not paid yet.</p>
            )}
          </div>

          <div className="panel">
            <b>{pickup ? "Local pickup" : "Shipping"}</b>
            <div className="sum">
              <span>Confirmed</span><span>{when(d.confirmedAt)}</span>
              <span>Paid</span><span>{when(d.paidAt)}</span>
              <span>{pickup ? "Handed over" : "Shipped"}</span><span>{when(d.shippedAt)}</span>
              <span>Delivered</span><span>{when(d.deliveredAt)}</span>
            </div>
            {c.shipments.map((s) => (
              <p key={s.id} className="note">
                {s.isReturn ? "Return: " : ""}
                {s.carrier} {s.service ?? ""} · {s.trackingUrl ? <a href={s.trackingUrl} target="_blank" rel="noreferrer">{s.trackingNumber}</a> : s.trackingNumber}
                {" · "}{s.trackingStatus ?? "no status yet"}
                {s.shippoTransactionId ? " · Yabe label" : " · seller's own label"}
                {s.labelCostCents !== null && ` · ${formatMoney(s.labelCostCents)}`}
                {s.signatureRequired && " · signature required"}
              </p>
            ))}
            {d.shipTo && (
              <small className="who">
                To: {d.shipTo.name}, {d.shipTo.street1}{d.shipTo.street2 ? `, ${d.shipTo.street2}` : ""}, {d.shipTo.city}, {d.shipTo.state} {d.shipTo.zip}
              </small>
            )}
            {isHighValue(d.priceCents) && <small className="who">Over $500: seller had to send a photo before confirming.</small>}
          </div>

          {d.chargeback && (
            <div className="panel">
              <b>Card chargeback: {d.chargeback === "open" ? "the bank is deciding" : d.chargeback === "won" ? "Yabe won" : "the buyer won"}</b>
              {d.chargebackDisputeId && (
                <p className="note">
                  <a href={`https://dashboard.stripe.com/${stripeIsLive() ? "" : "test/"}disputes/${d.chargebackDisputeId}`} target="_blank" rel="noreferrer">
                    Open it in Stripe
                  </a>
                  {d.chargeback === "open" &&
                    ". Yabe filled in the evidence there from this deal (item, address, tracking, history and chat). Check it and add photos if they help. Stripe sends it to the bank by itself on the due date, or press Submit sooner."}
                </p>
              )}
              {d.chargebackOutcome === "recovered" && (
                <small className="who">
                  Seller at fault:{" "}
                  {d.chargebackRecoveredCents
                    ? `${formatMoney(d.chargebackRecoveredCents)} taken back from their payout account.`
                    : "what they were paid is owed from their next payouts."}
                </small>
              )}
              {d.chargebackOutcome === "absorbed" && <small className="who">Seller did everything right: Yabe took the loss.</small>}
              {!party && d.chargeback === "lost" && d.stage === "completed" && !d.chargebackOutcome && paid?.transferId && (
                <StaffForm
                  action={settleChargebackAction}
                  fields={{ dealId: d.id }}
                  choices={{
                    name: "outcome",
                    legend: `The seller was already paid ${formatMoney(paid.payoutCents ?? 0)}. Who was at fault?`,
                    options: [
                      {
                        value: "recovered",
                        label: `The seller's (didn't ship, not as described, fake): take the ${formatMoney(paid.payoutCents ?? 0)} back from ${c.sellerName}.`,
                      },
                      {
                        value: "absorbed",
                        label: `Nobody on Yabe (stolen card, buyer lied to their bank): ${c.sellerName} keeps it and Yabe takes the loss.`,
                      },
                    ],
                  }}
                  text={{ name: "explanation", label: "Explanation (the seller sees this)" }}
                  label="Settle the chargeback"
                  danger
                  confirmText="Settle this chargeback? Taking a payout back can't be undone."
                />
              )}
            </div>
          )}

          {party && !finished && (
            <p className="note">You&apos;re the buyer or seller on this deal, so another staff member has to act on it.</p>
          )}

          {!party && open && d.stage === "disputed" && paid && (
            <div className="panel">
              <ResolveForm
                dealId={d.id}
                payout={formatMoney(sellerPayout(d.priceCents))}
                refund={formatMoney(paid.totalCents)}
                buyerAtFaultRefund={formatMoney(d.priceCents)}
                faultFee={formatMoney(sellerFaultFee(d.priceCents))}
                price={formatMoney(d.priceCents)}
                sellerName={c.sellerName}
                buyerName={c.buyerName}
                canReturn={!pickup && !d.returnDeliveredAt}
              />
            </div>
          )}

          {!party && !finished && (
            <div className="panel">
              <b>End this deal</b>
              <p className="note">
                {d.stage === "talking" || d.stage === "confirmed"
                  ? "Cancels it. Nothing has been charged."
                  : d.chargeback === "lost"
                    ? "The seller isn't paid. The buyer's bank already gave them their money back in the chargeback, so Yabe refunds nothing."
                    : "Refunds the buyer and the seller isn't paid."}{" "}
                The listing comes down. Use this for lost packages, scams, or anything else that can&apos;t finish.
              </p>
              <StaffForm
                action={staffCancelDealAction}
                fields={{ dealId: d.id }}
                choices={
                  paid && d.chargeback === "lost"
                    ? {
                        name: "fault",
                        legend: "Whose side did it fall through on?",
                        options: [
                          { value: "none", label: "Nobody's (carrier, scam): no refund, the bank already returned the buyer's money." },
                          { value: "buyer", label: "The buyer's: no refund, the bank already returned the buyer's money." },
                          {
                            value: "seller",
                            label: `The seller's: no refund, and ${c.sellerName} owes a cancellation fee of at least ${formatMoney(sellerFaultFee(d.priceCents))} (more if Yabe's labels and card fee cost more).`,
                          },
                        ],
                      }
                    : paid
                    ? {
                        name: "fault",
                        legend: "Whose side did it fall through on?",
                        options: [
                          { value: "none", label: `Nobody's (carrier, scam): ${c.buyerName} gets all ${formatMoney(paid.totalCents - paid.refundedCents)} back.` },
                          {
                            value: "buyer",
                            label: `The buyer's: ${c.buyerName} gets ${formatMoney(Math.max(0, paid.totalCents - paid.refundedCents - withTax(paid, paid.shippingCents + paid.protectionCents)))} back. Yabe keeps shipping and the protection fee${paid.taxCents ? " (and their sales tax)" : ""}.`,
                          },
                          {
                            value: "seller",
                            label: `The seller's: ${c.buyerName} gets everything back and ${c.sellerName} owes a cancellation fee of at least ${formatMoney(sellerFaultFee(d.priceCents))} (more if Yabe's labels and card fee cost more).`,
                          },
                        ],
                      }
                    : undefined
                }
                text={{ name: "explanation", label: "Explanation (both sides see this)" }}
                label="End the deal"
                danger
                confirmText="End this deal and refund the buyer if they paid? This can't be undone."
              />
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
