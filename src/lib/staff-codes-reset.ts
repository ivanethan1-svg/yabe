import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, like, sql } from "drizzle-orm";
import { verifyPassword } from "better-auth/crypto";
import { db } from "@/db";
import { account, session, staffAction, twoFactor, user, verification } from "@/db/schema";
import { adminEmails, emailOwners, queueEmail, sendEmail } from "./email";
import { staffRoleOf } from "./staff";

// A staff member lost their phone AND their backup codes. This is the one way back in:
//
//   1. They give their email and password, and Yabe emails that address a link (30 minutes, one use).
//   2. They open the link and press the button. Sign-in codes go off, every device is signed out,
//      and every owner is emailed.
//   3. They sign in with their password and set up codes again before any staff page opens.
//
// So a reset takes the password AND the inbox, the same two things that could already take over
// the account through "forgot password". Nothing here gives staff powers by itself: those still
// need codes on (see admin.ts).

export const RESET_LINK_MINUTES = 30;

const identifier = (userId: string) => `staff-codes-reset:${userId}`;
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Step 1. Checks the email and password, then emails a one-time link. Returns:
 * "bad_login" (wrong email or password, or a suspended account), "no_codes" (codes aren't on,
 * so there is nothing to reset) or "sent".
 */
export async function requestCodesReset(rawEmail: string, password: string): Promise<"bad_login" | "no_codes" | "sent"> {
  const email = rawEmail.trim().toLowerCase();
  const [row] = await db
    .select({ id: user.id, name: user.name, email: user.email, suspendedAt: user.suspendedAt, twoFactorEnabled: user.twoFactorEnabled, hash: account.password })
    .from(user)
    .innerJoin(account, and(eq(account.userId, user.id), eq(account.providerId, "credential")))
    .where(eq(sql`lower(${user.email})`, email));
  if (!row?.hash || row.suspendedAt || !(await verifyPassword({ hash: row.hash, password }))) return "bad_login";
  if (!row.twoFactorEnabled) return "no_codes";

  const token = randomBytes(32).toString("base64url");
  // Only the newest link works, and only its fingerprint is stored: reading the database gives no usable link.
  await db.transaction(async (tx) => {
    await tx.delete(verification).where(eq(verification.identifier, identifier(row.id)));
    await tx.insert(verification).values({
      id: randomBytes(16).toString("hex"),
      identifier: identifier(row.id),
      value: hashOf(token),
      expiresAt: new Date(Date.now() + RESET_LINK_MINUTES * 60_000),
    });
  });
  await sendEmail({
    to: row.email,
    subject: "Reset your Yabe sign-in codes",
    body:
      `Hi ${row.name},\n\nSomeone entered your Yabe password and asked to reset your sign-in codes, because they can't get a code from the authenticator app or a backup code. ` +
      `If that was you, open the link below within ${RESET_LINK_MINUTES} minutes. It turns your codes off and signs you out everywhere; you then sign in with your password and set up codes again.\n\n` +
      "If it wasn't you, don't open the link. Someone knows your password: change it right away.",
    link: { href: `/staff-codes/reset/confirm?token=${token}`, label: "Reset my sign-in codes" },
  });
  return "sent";
}

/** True while this emailed link can still be used. Looking doesn't use it up. */
export async function codesResetLinkWorks(token: string) {
  if (!token) return false;
  const [row] = await db
    .select({ id: verification.id })
    .from(verification)
    .where(and(like(verification.identifier, "staff-codes-reset:%"), eq(verification.value, hashOf(token)), gt(verification.expiresAt, new Date())));
  return Boolean(row);
}

/**
 * Step 2. Uses the link up: codes off, backup codes gone, signed out everywhere, written in the
 * staff trail, owners told. Returns where to send the person after they sign in, or null for a
 * link that is wrong, expired or already used.
 */
export async function finishCodesReset(token: string): Promise<{ next: string } | null> {
  if (!token) return null;
  return db.transaction(async (tx) => {
    const [used] = await tx
      .delete(verification)
      .where(and(like(verification.identifier, "staff-codes-reset:%"), eq(verification.value, hashOf(token))))
      .returning({ identifier: verification.identifier, expiresAt: verification.expiresAt });
    if (!used || used.expiresAt < new Date()) return null;
    const userId = used.identifier.slice("staff-codes-reset:".length);
    const [u] = await tx.select().from(user).where(eq(user.id, userId));
    if (!u || u.suspendedAt) return null;

    await tx.delete(twoFactor).where(eq(twoFactor.userId, u.id));
    await tx.update(user).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(user.id, u.id));
    await tx.delete(session).where(eq(session.userId, u.id));
    await tx.insert(staffAction).values({ staffId: u.id, action: "Reset their sign-in codes by email", targetType: "member", targetId: u.id });

    const role = await staffRoleOf(u);
    await emailOwners(
      tx,
      "A Yabe staff account reset its sign-in codes",
      `${u.name} (${u.email}) reset their sign-in codes with their password and a link emailed to that address. ` +
        "The account has no staff access until it sets up new codes. If this wasn't expected, remove them on the Team page right away and have them change their password.",
      { href: "/admin/team", label: "Open the Team page" },
    );
    if (!adminEmails().includes(u.email.toLowerCase())) {
      await queueEmail(tx, {
        to: u.email,
        subject: "Your Yabe sign-in codes were reset",
        body:
          `Hi ${u.name},\n\nYour Yabe sign-in codes were just turned off with your password and a link emailed to this address, and every device was signed out.\n\n` +
          "If that was you, sign in and set up codes again. If it wasn't, change your password right away and tell a Yabe owner.",
        link: { href: "/forgot-password", label: "Change my password" },
      });
    }
    return { next: role ? "/staff-codes" : "/" };
  });
}
