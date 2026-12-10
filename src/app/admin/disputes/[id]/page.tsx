import Link from "next/link";
import { notFound } from "next/navigation";
import { getDisputeCase, requireAdmin } from "@/lib/admin";
import { STAGE_LABEL } from "@/lib/deal-rules";
import { getMessages } from "@/lib/deals";
import { formatMoney, sellerPayout } from "@/lib/money";
import { isHighValue, isPickupOnly } from "@/lib/rules";
import { ResolveForm } from "./resolve-form";

export const metadata = { title: "Staff: review a problem" };

const when = (d: Date | null) =>
  d ? d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "–";

export default async function DisputePage({ params }: PageProps<"/admin/disputes/[id]">) {
  const { id } = await params;
  await requireAdmin(`/admin/disputes/${id}`);
  const c = await getDisputeCase(id);
  if (!c || c.disputes.length === 0) notFound();
  const d = c.deal;
  const messages = await getMessages(d.id);
  const open = c.disputes.find((x) => x.status === "open");
  const paid = c.payments.find((p) => p.status === "succeeded") ?? c.payments[0];
  const name = (senderId: string | null) =>
    senderId === null ? "Yabe" : senderId === d.buyerId ? `${c.buyerName} (buyer)` : `${c.sellerName} (seller)`;

  return (
    <>
      <Link href="/admin" className="who">← All reported problems</Link>
      <div className="head" style={{ marginTop: 8 }}>
        <div>
          <h1>{c.title}</h1>
          <p className="sub">
            {c.category} · {c.condition} · {formatMoney(d.priceCents)} · now: <b>{STAGE_LABEL[d.stage]}</b>
          </p>
        </div>
      </div>
      <div className="case">
        <section>
          <h2 style={{ marginBottom: 10 }}>Chat and photos</h2>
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
        </section>
        <aside style={{ display: "grid", gap: 16 }}>
          {c.disputes.map((x) => (
            <div key={x.id} className="panel">
              <b>{x.status === "open" ? "Problem reported" : `Settled: ${x.decision === "buyer" ? "buyer refunded" : "seller paid"}`}</b>
              <p className="note">&ldquo;{x.reason}&rdquo;</p>
              <small className="who">Reported {when(x.createdAt)}{x.resolvedAt && ` · settled ${when(x.resolvedAt)}`}</small>
              {x.outcome && <p className="note"><b>Staff note:</b> {x.outcome}</p>}
            </div>
          ))}

          <div className="panel">
            <b>People</b>
            <div className="sum">
              <span>Buyer</span><span>{c.buyerName} · {c.buyerEmail}</span>
              <span>Seller</span><span>{c.sellerName} · {c.sellerEmail}</span>
            </div>
          </div>

          <div className="panel">
            <b>Money</b>
            {paid ? (
              <div className="sum">
                <span>Item</span><span>{formatMoney(paid.itemCents)}</span>
                <span>Shipping</span><span>{formatMoney(paid.shippingCents)}</span>
                <span>Buyer protection</span><span>{formatMoney(paid.protectionCents)}</span>
                <span className="t">Buyer paid</span><span className="t">{formatMoney(paid.totalCents)}</span>
                <span>Seller would get</span><span>{formatMoney(sellerPayout(d.priceCents))}</span>
                <span>Status</span>
                <span>{paid.status === "refunded" ? "Refunded" : paid.transferId ? "Paid to seller" : "Held by Yabe"}</span>
              </div>
            ) : (
              <p className="note">No payment found.</p>
            )}
          </div>

          <div className="panel">
            <b>{isPickupOnly(c.category) ? "Local pickup" : "Shipping"}</b>
            <div className="sum">
              <span>Paid</span><span>{when(d.paidAt)}</span>
              <span>{isPickupOnly(c.category) ? "Handed over" : "Shipped"}</span><span>{when(d.shippedAt ?? d.deliveredAt)}</span>
              <span>Delivered</span><span>{when(d.deliveredAt)}</span>
            </div>
            {c.shipments.map((s) => (
              <p key={s.id} className="note">
                {s.carrier} {s.service ?? ""} · {s.trackingUrl ? <a href={s.trackingUrl} target="_blank" rel="noreferrer">{s.trackingNumber}</a> : s.trackingNumber}
                {" · "}{s.trackingStatus ?? "no status yet"}
                {s.shippoTransactionId ? " · Yabe label" : " · seller's own label"}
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

          {open && d.stage === "disputed" && paid && (
            <div className="panel">
              <ResolveForm
                dealId={d.id}
                payout={formatMoney(sellerPayout(d.priceCents))}
                refund={formatMoney(paid.totalCents)}
                sellerName={c.sellerName}
                buyerName={c.buyerName}
              />
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
