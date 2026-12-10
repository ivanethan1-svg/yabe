import { NextResponse, type NextRequest } from "next/server";

/**
 * Keeps the test site private: when SITE_PASSWORD is set, every page asks for it
 * (the browser's own sign-in box; any user name). Webhooks and the daily payout
 * job stay reachable because Stripe, Shippo and Vercel call them, and they check
 * their own secrets. Leave SITE_PASSWORD empty to open the site to everyone.
 */
export function proxy(req: NextRequest) {
  const password = process.env.SITE_PASSWORD;
  if (!password) return NextResponse.next();
  const header = req.headers.get("authorization") ?? "";
  if (header.startsWith("Basic ")) {
    const decoded = atob(header.slice(6));
    const given = decoded.slice(decoded.indexOf(":") + 1);
    if (safeEqual(given, password)) return NextResponse.next();
  }
  return new NextResponse("This Yabe test site is private.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Yabe test site", charset="UTF-8"' },
  });
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const config = {
  matcher: [
    "/((?!api/stripe/webhook|api/shippo/webhook|api/cron/|_next/static|_next/image|favicon.ico).*)",
  ],
};
