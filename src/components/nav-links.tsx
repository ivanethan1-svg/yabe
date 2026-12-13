"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// `member` links only make sense once signed in, so visitors don't see them.
const LINKS: { href: string; label: string; short?: string; member?: boolean }[] = [
  { href: "/", label: "Wanted board" },
  { href: "/post", label: "Post what you want", short: "Post" },
  { href: "/my-listings", label: "My listings", member: true },
  { href: "/deals", label: "Deals", member: true },
  { href: "/payouts", label: "Payouts", member: true },
];

export function NavLinks({ signedIn }: { signedIn: boolean }) {
  const path = usePathname();
  return (
    <nav className={signedIn ? "nav" : "nav few"} aria-label="Main">
      {LINKS.filter((l) => signedIn || !l.member).map((l) => (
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
