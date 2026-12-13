"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

type Role = "owner" | "support" | "books";

// Which levels see each tab. The pages check access themselves; this only hides tabs that would bounce.
const ALL_TABS: { href: string; label: string; for: Role[] }[] = [
  { href: "/admin", label: "Overview", for: ["owner", "support"] },
  { href: "/admin/reports", label: "Reports", for: ["owner", "support"] },
  { href: "/admin/members", label: "Members", for: ["owner", "support"] },
  { href: "/admin/returns", label: "Returns & chargebacks", for: ["owner", "support"] },
  { href: "/admin/money", label: "Money", for: ["owner", "books"] },
  { href: "/admin/prices", label: "Price data", for: ["owner"] },
  { href: "/admin/team", label: "Team", for: ["owner"] },
];

/** The tab bar on every staff page. Deal pages light up Overview, where they're listed. */
export function StaffNav({ role }: { role: Role }) {
  const path = usePathname();
  const TABS = ALL_TABS.filter((t) => t.for.includes(role));
  const current = TABS.find((t) => t.href !== "/admin" && path.startsWith(t.href))?.href ?? TABS[0].href;
  return (
    <div className="staffbar">
      <span className="tag">Staff</span>
      <nav aria-label="Staff">
        {TABS.map((t) => (
          <Link key={t.href} href={t.href} aria-current={t.href === current ? "page" : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
      {role !== "books" && (
        <form action="/admin/search" role="search">
          <input name="q" placeholder="Find a member, deal or listing" aria-label="Search staff records" />
          <button className="btn ghost">Find</button>
        </form>
      )}
    </div>
  );
}
