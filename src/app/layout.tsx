import type { Metadata } from "next";
import { Archivo, Inter } from "next/font/google";
import Link from "next/link";
import { signOut } from "./actions";
import { NavLinks } from "@/components/nav-links";
import { isAdmin } from "@/lib/admin";
import { getCurrentUser } from "@/lib/session";
import "./globals.css";

const archivo = Archivo({ variable: "--font-archivo", subsets: ["latin"], weight: ["500", "700", "800"] });
const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Yabe — name your price", template: "%s · Yabe" },
  description: "Post what you want and the price you'll pay. Sellers come to you.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const me = await getCurrentUser();
  return (
    <html lang="en" className={`${archivo.variable} ${inter.variable}`}>
      <body>
        <header className="top">
          <div className="bar">
            <Link href="/" className="logo">
              <svg viewBox="0 0 32 32" aria-hidden="true">
                <path d="M4 6h15l9 10-9 10H4z" fill="#ffd20a" />
                <circle cx="10" cy="16" r="2.6" fill="#1d3fe0" />
              </svg>
              yabe
            </Link>
            <NavLinks />
            <div className="account">
              {me ? (
                <>
                  {isAdmin(me) && <Link href="/admin" style={{ color: "#fff", fontWeight: 700 }}>Staff</Link>}
                  <span>{me.name}</span>
                  <form action={signOut}>
                    <button className="btn ghost" style={{ color: "#fff" }}>Sign out</button>
                  </form>
                </>
              ) : (
                <>
                  <Link href="/sign-in" className="btn ghost" style={{ color: "#fff" }}>Sign in</Link>
                  <Link href="/sign-up" className="btn light">Sign up</Link>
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
