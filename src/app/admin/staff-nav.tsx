"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/reports", label: "Reports" },
  { href: "/admin/members", label: "Members" },
  { href: "/admin/returns", label: "Returns & chargebacks" },
  { href: "/admin/money", label: "Money" },
  { href: "/admin/prices", label: "Price data" },
];

/** The tab bar on every staff page. Deal pages light up Overview, where they're listed. */
export function StaffNav() {
  const path = usePathname();
  const current = TABS.slice(1).find((t) => path.startsWith(t.href))?.href ?? "/admin";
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
      <form action="/admin/search" role="search">
        <input name="q" placeholder="Find a member, deal or listing" aria-label="Search staff records" />
        <button className="btn ghost">Find</button>
      </form>
    </div>
  );
}
