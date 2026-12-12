import "server-only";
import { and, asc, eq, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import { after } from "next/server";
import { db } from "@/db";
import { deal, emailOutbox, listing, staffMember, user, type StaffRole } from "@/db/schema";
import type { Tx } from "./deals";

// Yabe's emails go out through Resend (resend.com). Set RESEND_API_KEY and
// EMAIL_FROM (an address on a domain verified in Resend) to turn them on.
// Without a key nothing is sent: emails are only written to the server log,
// and email verification at sign-up stays off so people can still join.

export type Email = {
  to: string;
  subject: string;
  /** Plain text. Blank lines separate paragraphs. */
  body: string;
  /** A button: a path on this site (or a full https URL) and its label. */
  link?: { href: string; label: string };
};

export function emailConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

export function siteUrl() {
  return (process.env.BETTER_AUTH_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

/** The owners set in Vercel (ADMIN_EMAILS). They always have full staff access and can't be removed in the app. */
export function adminEmails() {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/** Emails "sent" while no provider is set up. Tests read this. */
export const unsentLog: Email[] = [];

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function absolute(href: string) {
  return href.startsWith("https://") || href.startsWith("http://") ? href : `${siteUrl()}${href}`;
}

export function renderEmail(e: Email) {
  const paragraphs = e.body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const url = e.link ? absolute(e.link.href) : null;
  const text = [...paragraphs, ...(url ? [`${e.link!.label}: ${url}`] : []), "— Yabe"].join("\n\n");
  const html = `<!doctype html><html><body style="margin:0;background:#f5f1e8;font-family:Arial,Helvetica,sans-serif;color:#1b1a17">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fffdf8;border:1px solid #d9d0bd;border-radius:6px;overflow:hidden">
<tr><td style="color:#1b1a17;font-family:Georgia,'Times New Roman',serif;font-size:26px;font-weight:600;padding:16px 24px;border-bottom:3px double #1b1a17">yabe</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.5">
${paragraphs.map((p) => `<p style="margin:0 0 14px">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("\n")}
${url ? `<p style="margin:20px 0 6px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#1b1a17;color:#f5f1e8;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:4px">${escapeHtml(e.link!.label)}</a></p>` : ""}
</td></tr>
<tr><td style="padding:14px 24px;font-size:12px;color:#5f5a4d;border-top:1px solid #e7dfcd">Yabe · name your price. You get this email because you have an account on Yabe.</td></tr>
</table></td></tr></table></body></html>`;
  return { text, html };
}

/** Sends one email now. Throws if the provider refuses it. */
export async function sendEmail(e: Email) {
  const { text, html } = renderEmail(e);
  if (!emailConfigured()) {
    unsentLog.push(e);
    if (unsentLog.length > 100) unsentLog.shift();
    // Locally, print the whole email so links (like sign-up confirmations) can be clicked.
    if (process.env.NODE_ENV === "development") console.info(`[email to ${e.to}] ${e.subject}\n${text}`);
    else if (process.env.NODE_ENV !== "test") console.info(`[email not sent: no RESEND_API_KEY] ${e.subject}`);
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [e.to], subject: e.subject, text, html }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend refused the email (${res.status}): ${(await res.text()).slice(0, 300)}`);
}

// ---------------------------------------------------------------------------
// The outbox: emails about deals are saved with the change, then sent.
// ---------------------------------------------------------------------------

type Q = Pick<Tx, "insert" | "select">;

export async function queueEmail(q: Q, e: Email) {
  await q.insert(emailOutbox).values({
    to: e.to,
    subject: e.subject,
    body: e.body,
    linkPath: e.link?.href ?? null,
    linkLabel: e.link?.label ?? null,
  });
}

/**
 * Queues an email to the buyer or seller of a deal, with a button to the deal.
 * The item's title is added to the subject.
 */
export async function emailDealParty(
  q: Q,
  dealId: string,
  to: "buyer" | "seller",
  subject: string,
  body: string,
  linkLabel = "Open the deal",
) {
  const [row] = await q
    .select({ title: listing.title, email: user.email, name: user.name })
    .from(deal)
    .innerJoin(listing, eq(listing.id, deal.listingId))
    .innerJoin(user, eq(user.id, to === "buyer" ? deal.buyerId : deal.sellerId))
    .where(eq(deal.id, dealId));
  if (!row) return;
  await queueEmail(q, {
    to: row.email,
    subject: `${subject} · ${row.title}`,
    body: `Hi ${row.name},\n\n${body}`,
    link: { href: `/deals/${dealId}`, label: linkLabel },
  });
}

/**
 * Queues an email to Yabe staff. Owners and support get alerts by default; pass `to` to narrow it.
 * The owners in ADMIN_EMAILS always count. Invited staff count once their account is confirmed
 * and has sign-in codes on, so nothing internal goes to an address that never joined.
 */
export async function emailAdmins(q: Q, subject: string, body: string, link?: Email["link"], to: StaffRole[] = ["owner", "support"]) {
  const invited = await q
    .select({ email: staffMember.email })
    .from(staffMember)
    .innerJoin(user, eq(sql`lower(${user.email})`, staffMember.email))
    .where(and(inArray(staffMember.role, to), eq(user.emailVerified, true), eq(user.twoFactorEnabled, true)));
  const all = new Set([...(to.includes("owner") ? adminEmails() : []), ...invited.map((i) => i.email)]);
  for (const address of all) await queueEmail(q, { to: address, subject, body, link });
}

/** Queues an email to owners only: staff changes, settings, anything support doesn't need. */
export async function emailOwners(q: Q, subject: string, body: string, link?: Email["link"]) {
  await emailAdmins(q, subject, body, link, ["owner"]);
}

const MAX_ATTEMPTS = 5;

/**
 * Sends queued emails. Called after each change (in the background), by the
 * webhooks and by the daily job, which also retries earlier failures.
 */
export async function flushEmails(limit = 25) {
  let sent = 0;
  const tried: string[] = [];
  for (let i = 0; i < limit; i++) {
    const done = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(emailOutbox)
        .where(
          and(
            isNull(emailOutbox.sentAt),
            lt(emailOutbox.attempts, MAX_ATTEMPTS),
            tried.length ? notInArray(emailOutbox.id, tried) : undefined,
          ),
        )
        .orderBy(asc(emailOutbox.createdAt))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!row) return false;
      tried.push(row.id);
      try {
        await sendEmail({
          to: row.to,
          subject: row.subject,
          body: row.body,
          link: row.linkPath ? { href: row.linkPath, label: row.linkLabel ?? "Open Yabe" } : undefined,
        });
        await tx.update(emailOutbox).set({ sentAt: new Date(), attempts: row.attempts + 1 }).where(eq(emailOutbox.id, row.id));
        sent++;
      } catch (e) {
        console.error(`Email ${row.id} failed`, e);
        await tx
          .update(emailOutbox)
          .set({ attempts: row.attempts + 1, lastError: String(e).slice(0, 500) })
          .where(eq(emailOutbox.id, row.id));
      }
      return true;
    });
    if (!done) break;
  }
  return { sent };
}

/** Sends queued emails right after the response goes out, so pages don't wait on the email provider. */
export function flushEmailsSoon() {
  after(() => flushEmails().catch((e) => console.error("Sending emails failed", e)));
}

/** Test helper: the queued emails for these addresses. */
export async function outboxFor(addresses: string[]) {
  return db.select().from(emailOutbox).where(inArray(emailOutbox.to, addresses)).orderBy(asc(emailOutbox.createdAt));
}
