import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { removeListingAction, takeDownListing } from "@/app/actions";
import { ChoiceSelect } from "@/components/action-button";
import { CLOSE_REASONS } from "@/lib/price-data-rules";
import { recordListingView } from "@/lib/price-data";
import { StaffForm } from "@/app/admin/staff-form";
import { isAdmin } from "@/lib/admin";
import { AcceptForm } from "@/components/accept-form";
import { db } from "@/db";
import { user } from "@/db/schema";
import { eq } from "drizzle-orm";
import { CategoryArt } from "@/components/category-art";
import { ListingMeta, StatusTag } from "@/components/listing-card";
import { activeDealForListing } from "@/lib/deals";
import { getListing } from "@/lib/listings";
import { formatMoney, SELLER_FEE_LABEL, sellerFee, sellerPayout } from "@/lib/money";
import { isHighValue, isPickupOnly } from "@/lib/rules";
import { listingVisible } from "@/lib/moderation-rules";
import { getCurrentUser } from "@/lib/session";

export async function generateMetadata({ params }: PageProps<"/listings/[id]">): Promise<Metadata> {
  const l = await getListing((await params).id);
  return { title: l ? `Wanted: ${l.title}` : "Listing not found" };
}

export default async function ListingPage({ params, searchParams }: PageProps<"/listings/[id]">) {
  const [{ id }, { posted }] = await Promise.all([params, searchParams]);
  const [l, me] = await Promise.all([getListing(id), getCurrentUser()]);
  if (!l) notFound();
  const mine = me?.id === l.buyerId;
  const visible = listingVisible(l);
  // A post the AI checker is looking at, or held for staff, is only shown to its buyer and to staff.
  if (!visible && !mine && !isAdmin(me)) notFound();
  // Price data: which members (not the buyer, not staff) open a post, and how often.
  if (me && !mine && !isAdmin(me)) await recordListingView(l.id, me.id);
  const savedZip = me
    ? ((await db.select({ a: user.shipFrom }).from(user).where(eq(user.id, me.id)))[0]?.a?.zip ?? "")
    : "";
  const active = me && l.status !== "open" ? await activeDealForListing(l.id) : null;
  const myDeal = active && (active.buyerId === me?.id || active.sellerId === me?.id) ? active : null;

  return (
    <>
      {mine && l.status === "open" && l.screening === "held" ? (
        <p className="banner" role="status">Your listing is waiting for a quick review by Yabe staff before it goes on the board.</p>
      ) : mine && l.status === "open" && !visible ? (
        <p className="banner" role="status">We&apos;re giving your listing a quick check. It&apos;ll be on the wanted board in a moment.</p>
      ) : (
        posted && mine && <p className="banner" role="status">Your listing is live on the wanted board.</p>
      )}
      {!visible && !mine && <p className="alert" role="status">Staff view: this post is {l.screening === "held" ? "held for review" : "being checked"} and hidden from the board.</p>}
      <Link href="/" className="who">← Wanted board</Link>
      <div className="detail" style={{ marginTop: 14 }}>
        <div className="art">
          <CategoryArt category={l.category} />
          <div className="price">{formatMoney(l.priceCents)}</div>
        </div>
        <section className="panel">
          <StatusTag status={l.status} />
          <h1 style={{ fontSize: 32 }}>{l.title}</h1>
          <ListingMeta l={l} />
          <p className="note">{l.details ?? "No extra details."}</p>
          <div className="who">
            Wanted by <b>{l.buyerName}</b> · ships to ZIP {l.shipToZip} · posted{" "}
            {l.createdAt.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
          </div>

          {myDeal ? (
            <Link className="btn wide" href={`/deals/${myDeal.id}`}>Open the chat</Link>
          ) : mine ? (
            l.status === "open" ? (
              <form action={takeDownListing} style={{ display: "grid", gap: 6 }}>
                <input type="hidden" name="id" value={l.id} />
                <ChoiceSelect name="reason" prompt="Why are you taking it down?" options={CLOSE_REASONS} />
                <button className="btn ghost wide">Take down this listing</button>
              </form>
            ) : null
          ) : l.status === "open" && visible ? (
            <>
              <AcceptForm
                listingId={l.id}
                priceLabel={formatMoney(l.priceCents)}
                defaultZip={savedZip}
                pickup={isPickupOnly(l.category)}
              />
              <p className="who" style={{ margin: 0 }}>
                Accepting opens a chat with {l.buyerName} to swap photos and agree on details. Nothing is final until
                you both confirm. If you sell at this price you get {formatMoney(sellerPayout(l.priceCents))} after
                the {formatMoney(sellerFee(l.priceCents))} Yabe fee ({SELLER_FEE_LABEL}).
              </p>
            </>
          ) : (
            <button className="btn wide" disabled>
              {l.status === "talking" ? "Another seller is talking" : "No longer available"}
            </button>
          )}

          {isPickupOnly(l.category) && (
            <p className="who" style={{ margin: 0 }}>Furniture is local pickup only. Meet the buyer near {l.shipToZip}.</p>
          )}
          {isHighValue(l.priceCents) && (
            <p className="who" style={{ margin: 0 }}>Over $500: the seller sends photos first, and delivery needs a signature.</p>
          )}

          {me && !mine && (
            <Link href={`/report?listing=${l.id}`} className="who" style={{ justifySelf: "start" }}>Report this listing</Link>
          )}

          {isAdmin(me) && !mine && (
            <div className="panel" style={{ display: "grid", gap: 8 }}>
              <b>Staff</b>
              <Link href={`/admin/members/${l.buyerId}`} className="who">See {l.buyerName}&apos;s account</Link>
              {l.status === "open" && (
                <StaffForm
                  action={removeListingAction}
                  fields={{ listingId: l.id }}
                  text={{ name: "reason", label: "Why it's coming down (emailed to the buyer)" }}
                  label="Remove this listing"
                  danger
                  confirmText="Take this listing off the board?"
                />
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
