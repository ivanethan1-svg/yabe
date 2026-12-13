import Link from "next/link";
import { ListingCard } from "@/components/listing-card";
import { listBoard } from "@/lib/listings";
import { formatMoney } from "@/lib/money";
import { CATEGORIES } from "@/lib/rules";
import { getCurrentUser } from "@/lib/session";

export default async function BoardPage({ searchParams }: PageProps<"/">) {
  const { category: raw } = await searchParams;
  const category = (CATEGORIES as readonly string[]).includes(String(raw)) ? String(raw) : undefined;
  const [me, listings] = await Promise.all([getCurrentUser(), listBoard({ category })]);

  return (
    <>
      <div className="head">
        <div>
          <h1>Wanted right now</h1>
          <p className="sub">
            Buyers name the item and the price they&apos;ll pay. If you have it, say yes and get paid when it arrives.
          </p>
        </div>
        <Link href="/post" className="btn accent">Post what you want</Link>
      </div>

      {!me && (
        <ol className="how" aria-label="How Yabe works">
          <li>
            <b>A buyer names a price</b>
            <span>They post what they want and what they&apos;ll pay for it.</span>
          </li>
          <li>
            <b>A seller who has it says yes</b>
            <span>The two chat, swap photos, and both confirm the deal.</span>
          </li>
          <li>
            <b>Yabe holds the money</b>
            <span>The buyer pays, the seller ships, and the seller is paid once it arrives.</span>
          </li>
        </ol>
      )}

      <nav className="filters" aria-label="Categories">
        <Link className="chip" href="/" aria-current={!category}>All</Link>
        {CATEGORIES.map((c) => (
          <Link key={c} className="chip" href={`/?category=${encodeURIComponent(c)}`} aria-current={category === c}>
            {c}
          </Link>
        ))}
      </nav>

      {listings.length === 0 ? (
        <div className="empty">
          <h2>No one is hunting for {category ? category.toLowerCase() : "anything"} yet</h2>
          <p>Be the first. Say what you want and what you&apos;ll pay.</p>
          <Link href="/post" className="btn">Post what you want</Link>
        </div>
      ) : (
        <div className="grid">
          {listings.map((l) => (
            <ListingCard key={l.id} l={l}>
              {me?.id === l.buyerId ? (
                <Link className="btn ghost wide" href={`/listings/${l.id}`}>Your listing</Link>
              ) : l.status === "talking" ? (
                <Link className="btn ghost wide" href={`/listings/${l.id}`}>In talks with a seller</Link>
              ) : (
                <Link className="btn wide" href={`/listings/${l.id}`}>
                  {l.mode === "bids" ? "Place a bid" : `Sell yours for ${formatMoney(l.priceCents)}`}
                </Link>
              )}
            </ListingCard>
          ))}
        </div>
      )}
    </>
  );
}
