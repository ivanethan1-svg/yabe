import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { removeListingAction, takeDownListing } from "@/app/actions";
import { ChoiceSelect } from "@/components/action-button";
import { CLOSE_REASONS } from "@/lib/price-data-rules";
import { recordListingView } from "@/lib/price-data";
import { StaffForm } from "@/app/admin/staff-form";
import { isAdmin } from "@/lib/admin";
import { AcceptForm } from "@/components/accept-form";
import { BidForm } from "@/components/bid-form";
import { ActionButton } from "@/components/action-button";
import { pickBidAction } from "@/app/actions";
import { bidStatus, bidsForListing } from "@/lib/bids";
import { maxNextBidCents, timeLeft } from "@/lib/bid-rules";
import { MIN_PRICE_CENTS } from "@/lib/rules";
import { db } from "@/db";
import { user } from "@/db/schema";
import { eq } from "drizzle-orm";
import { CategoryArt } from "@/components/category-art";
import { ListingMeta, PriceTag, StatusTag } from "@/components/listing-card";
import { activeDealForListing } from "@/lib/deals";
import { getListing } from "@/lib/listings";
import { buyerTotal, formatMoney, SELLER_FEE_LABEL, sellerFee, sellerPayout } from "@/lib/money";
import { isHighValue, isPickupOnly } from "@/lib/rules";
import { listingVisible } from "@/lib/moderation-rules";
import { getCurrentUser } from "@/lib/session";

// The tab title and the page both need the post: read it from the database once.
const loadListing = cache(getListing);

export async function generateMetadata({ params }: PageProps<"/listings/[id]">): Promise<Metadata> {
  const l = await loadListing((await params).id);
  return { title: l ? `Wanted: ${l.title}` : "Listing not found" };
}

export default async function ListingPage({ params, searchParams }: PageProps<"/listings/[id]">) {
  const [{ id }, { posted }] = await Promise.all([params, searchParams]);
  const [l, me] = await Promise.all([loadListing(id), getCurrentUser()]);
  if (!l) notFound();
  const mine = me?.id === l.buyerId;
  const visible = listingVisible(l);
  // A post the AI checker is looking at, or held for staff, is only shown to its buyer and to staff.
  if (!visible && !mine && !isAdmin(me)) notFound();
  const bidding = l.mode === "bids";
  // Everything else the page needs, asked for together rather than one after another.
  const [, [meRow], active, bids, bs] = await Promise.all([
    // Price data: which members (not the buyer, not staff) open a post, and how often.
    me && !mine && !isAdmin(me) ? recordListingView(l.id, me.id) : null,
    me ? db.select({ a: user.shipFrom, payouts: user.payoutsEnabled }).from(user).where(eq(user.id, me.id)) : [],
    me && l.status !== "open" ? activeDealForListing(l.id) : null,
    bidding ? bidsForListing(l.id) : [],
    bidding ? bidStatus(l) : null,
  ]);
  const savedZip = meRow?.a?.zip ?? "";
  // Sellers set up payouts (Stripe checks their ID and bank) before they can bid.
  const needsPayouts = Boolean(me) && !meRow?.payouts;
  const myDeal = active && (active.buyerId === me?.id || active.sellerId === me?.id) ? active : null;
  const myBid = bids.find((b) => b.sellerId === me?.id) ?? null;
  const lowest = bids[0]?.cents ?? null;
  const maxNext = maxNextBidCents(l.priceCents, lowest);
  const canStillPick = bs?.phase === "bidding" || bs?.phase === "picking";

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
          <PriceTag l={l} />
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

          {bidding && bs && (
            <div className="inset">
              <b>
                {bs.phase === "bidding" && l.biddingEndsAt
                  ? `Taking bids · ends in ${timeLeft(l.biddingEndsAt)}`
                  : bs.phase === "picking"
                    ? mine
                      ? `Bidding ended · pick a bid within ${timeLeft(bs.pickBy!)}`
                      : "Bidding ended · the buyer is picking"
                    : l.status === "talking"
                      ? "The buyer picked a bid"
                      : "Bidding is over"}
              </b>
              <span className="who">
                Started at {formatMoney(l.priceCents)} ·{" "}
                {bids.length === 0 ? "no bids yet" : `${bids.length} bid${bids.length === 1 ? "" : "s"}, lowest ${formatMoney(lowest!)}`}
              </span>
              {mine && bids.length > 0 && (
                <div style={{ display: "grid", gap: 10 }}>
                  {bids.map((b) => (
                    <div key={b.id} className="bidrow">
                      <span>
                        <b>{formatMoney(b.cents)}</b> from <Link href={`/sellers/${b.sellerId}`}>{b.sellerName}</Link> ·{" "}
                        {b.sellerSales === 0 ? "new seller" : `${b.sellerSales} sale${b.sellerSales === 1 ? "" : "s"} on Yabe`}
                      </span>
                      <span className="who">
                        {isPickupOnly(l.category)
                          ? `Local pickup near ZIP ${b.shipFromZip}. `
                          : `Ships from ZIP ${b.shipFromZip} for ${formatMoney(b.shippingCents)}. `}
                        You&apos;d pay {formatMoney(buyerTotal(b.cents, b.shippingCents))} in all, with shipping and buyer
                        protection, plus sales tax if it applies.
                      </span>
                      {b.picked ? (
                        <span className="who">You picked this one before, and that deal fell through.</span>
                      ) : (
                        l.status === "open" &&
                        canStillPick && (
                          <ActionButton
                            action={pickBidAction}
                            fields={{ listingId: l.id, bidId: b.id }}
                            label={`Pick ${b.sellerName} at ${formatMoney(b.cents)}`}
                            pendingLabel="Opening the chat…"
                            confirmText={`Pick ${b.sellerName}'s bid of ${formatMoney(b.cents)}? Bidding stops and a chat opens with them.`}
                          />
                        )
                      )}
                    </div>
                  ))}
                  {l.status === "open" && canStillPick && (
                    <small className="who">
                      Picking opens a chat with that seller to swap photos. Nothing is final until you both confirm. If it
                      falls through, you can pick another bid.
                    </small>
                  )}
                </div>
              )}
              {!mine && myBid && (
                <span>
                  Your bid: <b>{formatMoney(myBid.cents)}</b>
                  {myBid.cents === lowest ? " (the lowest)" : ` (someone bid ${formatMoney(lowest!)})`}
                </span>
              )}
            </div>
          )}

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
          ) : bidding ? (
            l.status === "open" && visible && bs?.phase === "bidding" ? (
              me && myBid && myBid.cents === lowest ? (
                <p className="who" style={{ margin: 0 }}>
                  You have the lowest bid. We&apos;ll email you if another seller bids lower.
                </p>
              ) : maxNext < MIN_PRICE_CENTS ? (
                <p className="who" style={{ margin: 0 }}>Bidding has reached the lowest price allowed.</p>
              ) : needsPayouts ? (
                <>
                  <Link className="btn wide" href="/payouts">Set up payouts to bid</Link>
                  <p className="who" style={{ margin: 0 }}>
                    Sellers set up payouts before bidding, so buyers know every bid comes from a real seller. Stripe
                    checks your ID and bank once, which takes a few minutes. Then come back to this post.
                  </p>
                </>
              ) : (
                <>
                  <BidForm
                    listingId={l.id}
                    maxDollars={maxNext / 100}
                    defaultZip={myBid?.shipFromZip ?? savedZip}
                    pickup={isPickupOnly(l.category)}
                    lowering={!!myBid}
                  />
                  <p className="who" style={{ margin: 0 }}>
                    Bid {formatMoney(maxNext)} or less. Bids can be lowered but not taken back. If {l.buyerName} picks
                    yours, a chat opens to swap photos, and nothing is final until you both confirm. At{" "}
                    {formatMoney(maxNext)} you&apos;d get {formatMoney(sellerPayout(maxNext))} after the{" "}
                    {formatMoney(sellerFee(maxNext))} Yabe fee ({SELLER_FEE_LABEL}). Other sellers see the lowest bid,
                    not who placed it.
                  </p>
                </>
              )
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
            <div className="inset">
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
