import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { staffMember, user, type StaffRole } from "@/db/schema";
import { auth } from "./auth";
import { staffRoleFrom } from "./staff";

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  /** This account's staff level, or null for ordinary members. Looked up on every request, so removing someone works at once. */
  staffRole: StaffRole | null;
};

/**
 * The signed-in user, or null for visitors. Looked up once per page: the layout and the
 * page both ask, and `cache` gives the second one the first one's answer. It is never
 * kept between requests, so a suspension or a staff removal still works at once.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const result = await auth.api.getSession({ headers: await headers() });
  if (!result) return null;
  const { id, name, email, emailVerified } = result.user;
  const twoFactorEnabled = Boolean((result.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled);
  // One question to the database for both: is the account suspended, and was it invited to staff?
  const [row] = await db
    .select({ suspendedAt: user.suspendedAt, invitedRole: staffMember.role })
    .from(user)
    .leftJoin(staffMember, eq(staffMember.email, sql`lower(${user.email})`))
    .where(eq(user.id, id));
  // Staff suspended this account: treat it as signed out everywhere, even on an old session.
  if (!row || row.suspendedAt) return null;
  return { id, name, email, emailVerified, twoFactorEnabled, staffRole: staffRoleFrom({ email, emailVerified }, row.invitedRole) };
});

/** The signed-in user. Visitors are sent to sign in, then back to `returnTo`. */
export async function requireUser(returnTo: string): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect(`/sign-in?next=${encodeURIComponent(returnTo)}`);
  return user;
}

/**
 * Only allow redirects to paths on this site. Browsers treat "/\evil.com" like
 * "//evil.com" (another site), so backslashes and control characters are refused too.
 */
export function safeNext(value: unknown, fallback = "/") {
  return typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !/[\\\x00-\x1f]/.test(value)
    ? value
    : fallback;
}
