import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { removeListingAction, takeDownListing } from "@/app/actions";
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
  const savedZip = me
    ? ((await db.select({ a: user.shipFrom }).from(user).where(eq(user.id, me.id)))[0]?.a?.zip ?? "")
    : "";
  const active = me && l.status !== "open" ? await activeDealForListing(l.id) : null;
  const myDeal = active && (active.buyerId === me?.id || active.sellerId === me?.id) ? active : null;

  return (
    <>
      {posted && mine && <p className="banner" role="status">Your listing is live on the wanted board.</p>}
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
              <form action={takeDownListing}>
                <input type="hidden" name="id" value={l.id} />
                <button className="btn ghost wide">Take down this listing</button>
              </form>
            ) : null
          ) : l.status === "open" ? (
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
