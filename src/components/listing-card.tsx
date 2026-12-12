import Link from "next/link";
import type { ListingView } from "@/lib/listings";
import { formatMoney } from "@/lib/money";
import { isHighValue, isPickupOnly } from "@/lib/rules";
import { CategoryArt } from "./category-art";

const STATUS_LABEL = { open: "Open", talking: "In talks", sold: "Deal done", closed: "Taken down" } as const;

export function StatusTag({ status }: { status: ListingView["status"] }) {
  return <span className={`status s-${status}`}>{STATUS_LABEL[status]}</span>;
}

/** The price on a card: the flat price, or for bids the lowest bid so far (or the starting price). */
export function PriceTag({ l }: { l: ListingView }) {
  if (l.mode !== "bids") return <div className="price">{formatMoney(l.priceCents)}</div>;
  return (
    <div className="price">
      <small style={{ display: "block", fontSize: "0.45em", fontWeight: 600 }}>
        {l.lowestBidCents === null ? "Bids start at" : `Lowest of ${l.bidCount} bid${l.bidCount === 1 ? "" : "s"}`}
      </small>
      {formatMoney(l.lowestBidCents ?? l.priceCents)}
    </div>
  );
}

export function ListingMeta({ l }: { l: ListingView }) {
  return (
    <div className="meta">
      <span>{l.category}</span>
      {l.brand && <span>{l.brand}</span>}
      <span>{l.condition}</span>
      {l.size && <span>{l.size}</span>}
      {l.mode === "bids" && <span>Taking bids</span>}
      {isPickupOnly(l.category) && <span>Local pickup</span>}
      {isHighValue(l.priceCents) && <span>Signature on delivery</span>}
    </div>
  );
}

export function ListingCard({ l, children }: { l: ListingView; children?: React.ReactNode }) {
  return (
    <article className="card">
      <div className="art">
        <CategoryArt category={l.category} />
        <PriceTag l={l} />
      </div>
      <div className="body">
        <StatusTag status={l.status} />
        <h3>
          <Link href={`/listings/${l.id}`}>{l.title}</Link>
        </h3>
        <ListingMeta l={l} />
        {l.details && <p className="note">{l.details}</p>}
        <div className="who">Wanted by {l.buyerName}</div>
        {children && <div className="acts">{children}</div>}
      </div>
    </article>
  );
}
