"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS: { href: string; label: string; short?: string }[] = [
  { href: "/", label: "Wanted board" },
  { href: "/post", label: "Post what you want", short: "Post" },
  { href: "/my-listings", label: "My listings" },
  { href: "/deals", label: "Deals" },
  { href: "/payouts", label: "Payouts" },
];

export function NavLinks() {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Main">
      {LINKS.map((l) => (
        <Link key={l.href} href={l.href} aria-current={(l.href === "/" ? path === "/" : path.startsWith(l.href)) ? "page" : undefined}>
          {l.short ? (
            <>
              <span className="long">{l.label}</span>
              <span className="short">{l.short}</span>
            </>
          ) : (
            l.label
          )}
        </Link>
      ))}
    </nav>
  );
}
