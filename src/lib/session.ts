import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { user, type StaffRole } from "@/db/schema";
import { auth } from "./auth";
import { staffRoleOf } from "./staff";

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  /** This account's staff level, or null for ordinary members. Looked up on every request, so removing someone works at once. */
  staffRole: StaffRole | null;
};

/** The signed-in user, or null for visitors. */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const result = await auth.api.getSession({ headers: await headers() });
  if (!result) return null;
  const { id, name, email, emailVerified } = result.user;
  const twoFactorEnabled = Boolean((result.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled);
  // Staff suspended this account: treat it as signed out everywhere, even on an old session.
  if (await isSuspended(id)) return null;
  return { id, name, email, emailVerified, twoFactorEnabled, staffRole: await staffRoleOf({ email, emailVerified }) };
}

export async function isSuspended(userId: string) {
  const [row] = await db.select({ at: user.suspendedAt }).from(user).where(eq(user.id, userId));
  return Boolean(row?.at);
}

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
