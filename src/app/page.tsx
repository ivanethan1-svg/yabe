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
          <p className="kicker">The wanted board</p>
          <h1>Wanted right now</h1>
          <p className="sub">
            Buyers post what they want and the price they will pay. Got it? Accept the offer (or bid lower on posts
            taking bids), chat with the buyer, and get paid when it arrives.
          </p>
        </div>
        <Link href="/post" className="btn accent">Post what you want</Link>
      </div>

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
          No one is hunting for {category ? category.toLowerCase() : "anything"} yet.{" "}
          <Link href="/post">Post the first wanted listing.</Link>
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
                  {l.mode === "bids" ? "Have it? Place a bid" : `Have it? ${formatMoney(l.priceCents)}`}
                </Link>
              )}
            </ListingCard>
          ))}
        </div>
      )}
    </>
  );
}
