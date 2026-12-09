import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { backOutAction, confirmAction, undoConfirmAction } from "@/app/actions";
import { ActionButton } from "@/components/action-button";
import { CategoryArt } from "@/components/category-art";
import { canChat, canConfirm, currentStep, stepsFor } from "@/lib/deal-rules";
import { getDealForUser, getMessages, type DealView } from "@/lib/deals";
import { buyerProtectionFee, formatMoney, sellerFee, sellerPayout } from "@/lib/money";
import { isHighValue, isPickupOnly } from "@/lib/rules";
import { requireUser } from "@/lib/session";
import { Chat, type ChatLine } from "./chat";

export const metadata: Metadata = { title: "Deal" };

export default async function DealPage({ params }: PageProps<"/deals/[id]">) {
  const { id } = await params;
  const me = await requireUser(`/deals/${id}`);
  const d = await getDealForUser(id, me.id);
  if (!d) notFound();
  const messages = await getMessages(d.id);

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
      <Link href="/deals" className="who">← All deals</Link>
      <div className="deal">
        <Chat
          dealId={d.id}
          otherName={otherName}
          lines={lines}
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
            <DealActions d={d} otherName={otherName} />
            <Summary d={d} />
          </div>
        </aside>
      </div>
    </>
  );
}

function Steps({ d }: { d: DealView }) {
  const now = currentStep(d);
  return (
    <ol className="steps">
      {stepsFor(d.priceCents, d.category).map((s, i) => {
        const done = i < now;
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

function DealActions({ d, otherName }: { d: DealView; otherName: string }) {
  const fields = { dealId: d.id };
  if (d.stage === "cancelled") {
    return <p className="note">This deal was cancelled. The listing went back on the wanted board.</p>;
  }
  if (d.stage !== "talking") {
    return (
      <p className="note">
        <b>Both sides confirmed.</b> Next, {d.role === "buyer" ? "you pay" : `${d.buyerName} pays`} and Yabe holds the money
        until delivery. Payments arrive in the next update.
      </p>
    );
  }
  const iConfirmed = d.role === "buyer" ? d.buyerConfirmed : d.sellerConfirmed;
  const theyConfirmed = d.role === "buyer" ? d.sellerConfirmed : d.buyerConfirmed;
  if (iConfirmed) {
    return (
      <div style={{ display: "grid", gap: 8 }}>
        <button className="btn wide" disabled>You confirmed. Waiting for {otherName}</button>
        <ActionButton action={undoConfirmAction} fields={fields} label="Undo my confirm" className="btn ghost wide" />
      </div>
    );
  }
  const verdict = canConfirm(d, d.role);
  const needsPhoto = d.role === "seller" && isHighValue(d.priceCents) && !d.sellerSentPhoto;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <ActionButton
        action={confirmAction}
        fields={fields}
        disabled={!verdict.ok}
        label={`Confirm deal at ${formatMoney(d.priceCents)}`}
      />
      {needsPhoto && <small className="who">Over $500: send at least one photo of the item before you confirm.</small>}
      {theyConfirmed && <small className="who">{otherName} already confirmed.</small>}
      <ActionButton
        action={backOutAction}
        fields={fields}
        label="Back out"
        className="btn ghost wide"
        confirmText="Back out of this deal? The listing goes back on the wanted board."
      />
    </div>
  );
}

function Summary({ d }: { d: DealView }) {
  const pickup = isPickupOnly(d.category);
  if (d.role === "buyer") {
    return (
      <>
        <div className="sum">
          <span>Item price</span><span>{formatMoney(d.priceCents)}</span>
          <span>{pickup ? "Local pickup" : "Shipping"}</span><span>{pickup ? "$0" : "Quoted at checkout"}</span>
          <span>Buyer protection (3%)</span><span>{formatMoney(buyerProtectionFee(d.priceCents))}</span>
        </div>
        {isHighValue(d.priceCents) && !pickup && (
          <p className="who" style={{ margin: 0 }}>Over $500: delivery needs your signature.</p>
        )}
      </>
    );
  }
  return (
    <>
      <div className="sum">
        <span>Agreed price</span><span>{formatMoney(d.priceCents)}</span>
        <span>Yabe fee (8%)</span><span>−{formatMoney(sellerFee(d.priceCents))}</span>
        <span className="t">You get</span><span className="t">{formatMoney(sellerPayout(d.priceCents))}</span>
      </div>
      <p className="who" style={{ margin: 0 }}>
        {pickup
          ? `Local pickup only. Meet ${d.buyerName} near ZIP ${d.shipToZip}.`
          : `${d.buyerName} pays shipping to ZIP ${d.shipToZip}. Yabe gives you a prepaid label${isHighValue(d.priceCents) ? ", with signature required on delivery" : ""}.`}
      </p>
    </>
  );
}
