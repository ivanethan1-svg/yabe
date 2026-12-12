import type { Metadata } from "next";
import { Fraunces, Inter } from "next/font/google";
import Link from "next/link";
import { signOut } from "./actions";
import { NavLinks } from "@/components/nav-links";
import { isStaffAccount } from "@/lib/admin";
import { getCurrentUser } from "@/lib/session";
import "./globals.css";

const fraunces = Fraunces({ variable: "--font-display", subsets: ["latin"], axes: ["opsz"] });
const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Yabe — name your price", template: "%s · Yabe" },
  description: "Post what you want and the price you'll pay. Sellers come to you.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const me = await getCurrentUser();
  return (
    <html lang="en" className={`${fraunces.variable} ${inter.variable}`}>
      <body>
        <header className="top">
          <div className="bar">
            <Link href="/" className="logo">
              <svg viewBox="0 0 32 32" aria-hidden="true">
                <path d="M4 6h15l9 10-9 10H4z" fill="#c2410c" />
                <circle cx="10" cy="16" r="2.6" fill="#f5f1e8" />
              </svg>
              yabe
            </Link>
            <NavLinks />
            <div className="account">
              {me ? (
                <>
                  {isStaffAccount(me) && <Link href="/admin" className="staff">Staff</Link>}
                  <span>{me.name}</span>
                  <form action={signOut}>
                    <button className="btn ghost">Sign out</button>
                  </form>
                </>
              ) : (
                <>
                  <Link href="/sign-in" className="btn ghost">Sign in</Link>
                  <Link href="/sign-up" className="btn">Sign up</Link>
                </>
              )}
            </div>
          </div>
        </header>
        <main>{children}</main>
        <footer className="sitefoot">
          <span>© {new Date().getFullYear()} Yabe</span>
          <Link href="/terms">Terms of Service</Link>
          <Link href="/privacy">Privacy Policy</Link>
        </footer>
      </body>
    </html>
  );
}
