import Link from "next/link";
import { takeDownListing } from "@/app/actions";
import { ChoiceSelect } from "@/components/action-button";
import { CLOSE_REASONS } from "@/lib/price-data-rules";
import { ListingCard } from "@/components/listing-card";
import { listByBuyer } from "@/lib/listings";
import { requireUser } from "@/lib/session";

export const metadata = { title: "My listings" };

export default async function MyListingsPage() {
  const me = await requireUser("/my-listings");
  const listings = await listByBuyer(me.id);
  return (
    <>
      <div className="head">
        <div>
          <h1>Your wanted listings</h1>
          <p className="sub">What you are hunting for, and whether a seller has bitten.</p>
        </div>
        <Link href="/post" className="btn accent">Post what you want</Link>
      </div>
      {listings.length === 0 ? (
        <div className="empty">
          <h2>You haven&apos;t posted anything yet</h2>
          <p>Tell sellers what you want and what you&apos;ll pay.</p>
          <Link href="/post" className="btn">Post what you want</Link>
        </div>
      ) : (
        <div className="grid">
          {listings.map((l) => (
            <ListingCard key={l.id} l={l}>
              {l.status === "open" && l.screening === "held" && (
                <p className="who" style={{ margin: 0 }}>Waiting for a quick staff review before it goes on the board.</p>
              )}
              {l.status === "open" && l.mode === "bids" && l.bidCount > 0 && (
                <Link className="btn wide" href={`/listings/${l.id}`}>See {l.bidCount} bid{l.bidCount === 1 ? "" : "s"} and pick one</Link>
              )}
              {l.status === "talking" && (
                <Link className="btn wide" href={`/listings/${l.id}`}>Open the chat</Link>
              )}
              {l.status === "open" && (
                <details className="more">
                  <summary>Take down this listing</summary>
                  <form action={takeDownListing}>
                    <input type="hidden" name="id" value={l.id} />
                    <ChoiceSelect name="reason" prompt="Why take it down?" options={CLOSE_REASONS} />
                    <button className="btn ghost wide">Take down</button>
                  </form>
                </details>
              )}
            </ListingCard>
          ))}
        </div>
      )}
    </>
  );
}
