import Link from "next/link";
import { CategoryArt } from "@/components/category-art";
import { stageLabel } from "@/lib/deal-rules";
import { listDealsForUser } from "@/lib/deals";
import { bidsBySeller } from "@/lib/bids";
import { formatMoney } from "@/lib/money";
import { requireUser } from "@/lib/session";

export const metadata = { title: "Deals" };

export default async function DealsPage() {
  const me = await requireUser("/deals");
  const [deals, bids] = await Promise.all([listDealsForUser(me.id), bidsBySeller(me.id)]);
  const now = new Date();
  const bidState = (b: (typeof bids)[number]) =>
    b.dealId
      ? "Picked: open the deal"
      : b.status === "open" && b.biddingEndsAt && b.biddingEndsAt > now
        ? b.cents === b.lowestCents
          ? "You have the lowest bid"
          : `Outbid: lowest is ${formatMoney(b.lowestCents)}`
        : b.status === "open"
          ? "Bidding ended: the buyer is picking"
          : b.status === "talking"
            ? "The buyer is talking with another seller"
            : "Not picked";
  return (
    <>
      <div className="head">
        <div>
          <h1>Your deals</h1>
          <p className="sub">Offers you accepted or bids that won as a seller, and sellers you&apos;re buying from.</p>
        </div>
      </div>
      {deals.length === 0 ? (
        <div className="empty">
          <h2>No deals yet</h2>
          <p>
            Sell something a buyer is asking for, or <Link href="/post">post what you want</Link>.
          </p>
          <Link href="/" className="btn">Browse the wanted board</Link>
        </div>
      ) : (
        <div className="list">
          {deals.map((d) => (
            <Link key={d.id} href={`/deals/${d.id}`} className="row">
              <div className="art"><CategoryArt category={d.category} /></div>
              <div>
                <h3>{d.title}</h3>
                <div className="who">
                  {d.role === "seller" ? `Selling to ${d.buyerName}` : `Buying from ${d.sellerName}`} · {stageLabel(d.stage, d.category)}
                </div>
              </div>
              <strong>{formatMoney(d.priceCents)}</strong>
            </Link>
          ))}
        </div>
      )}
      {bids.length > 0 && (
        <>
          <h2 style={{ marginTop: 28 }}>Your bids</h2>
          <div className="list">
            {bids.map((b) => (
              <Link key={b.listingId} href={b.dealId ? `/deals/${b.dealId}` : `/listings/${b.listingId}`} className="row">
                <div className="art"><CategoryArt category={b.category} /></div>
                <div>
                  <h3>{b.title}</h3>
                  <div className="who">{bidState(b)}</div>
                </div>
                <strong>{formatMoney(b.cents)}</strong>
              </Link>
            ))}
          </div>
        </>
      )}
    </>
  );
}
