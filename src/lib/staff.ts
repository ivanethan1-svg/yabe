import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { session, staffMember, user, type StaffRole } from "@/db/schema";
import { adminEmails, emailOwners, queueEmail } from "./email";
import { DealError } from "./deals";

// Who is Yabe staff, and what each level may do.
//
// - The emails in ADMIN_EMAILS (set in Vercel) are owners. They can't be removed in
//   the app, so a mistake on the Team page can never lock the owner out.
// - Everyone else on staff was invited by an owner on the Team page (table staff_member).
// - Either way the account's email must be confirmed, and staff powers need sign-in codes on.
//
// There are three levels and three areas. Keep it that small:
//   owner   -> everything
//   support -> members, deals, reports, returns ("support" area)
//   books   -> the Money page and its exports ("money" area)

export type StaffArea = "support" | "money" | "owner";

export const ROLE_LABEL: Record<StaffRole, string> = { owner: "Owner", support: "Support", books: "Bookkeeper" };

export const ROLE_CAN: Record<StaffRole, string> = {
  owner: "Everything, including the Money page, settings, and inviting or removing staff.",
  support: "Members, deals, reports, returns and refunds. Not the Money page, settings or the staff list.",
  books: "The Money page and its exports only.",
};

const AREAS: Record<StaffRole, StaffArea[]> = {
  owner: ["support", "money", "owner"],
  support: ["support"],
  books: ["money"],
};

export function roleCan(role: StaffRole | null, area: StaffArea) {
  return Boolean(role && AREAS[role].includes(area));
}

/** Where each level lands when it opens Staff. */
export function staffHome(role: StaffRole) {
  return role === "books" ? "/admin/money" : "/admin";
}

const isRole = (v: unknown): v is StaffRole => v === "owner" || v === "support" || v === "books";

/**
 * The staff level of an account, given the level it was invited at (its staff_member row), if any.
 * Unconfirmed emails are never staff, and the owners set in Vercel are always owners.
 */
export function staffRoleFrom(u: { email: string; emailVerified: boolean }, invitedRole: string | null | undefined): StaffRole | null {
  if (!u.emailVerified) return null;
  if (adminEmails().includes(u.email.toLowerCase())) return "owner";
  return isRole(invitedRole) ? invitedRole : null;
}

/** The staff level of an account with this email, or null. Unconfirmed emails are never staff. */
export async function staffRoleOf(u: { email: string; emailVerified: boolean }): Promise<StaffRole | null> {
  if (!u.emailVerified) return null;
  const email = u.email.toLowerCase();
  if (adminEmails().includes(email)) return "owner";
  const [row] = await db.select({ role: staffMember.role }).from(staffMember).where(eq(staffMember.email, email));
  return staffRoleFrom(u, row?.role);
}

export type TeamRow = {
  email: string;
  role: StaffRole;
  /** Set in Vercel (ADMIN_EMAILS): can't be removed here. */
  fixed: boolean;
  name: string | null;
  status: "active" | "needs_codes" | "not_joined";
  invitedAt: Date | null;
};

/** Everyone on staff: the fixed owners first, then the invited, oldest first. */
export async function listTeam(): Promise<TeamRow[]> {
  const fixed = adminEmails();
  const invited = await db.select().from(staffMember).orderBy(staffMember.createdAt);
  const emails = [...fixed, ...invited.map((i) => i.email)];
  const accounts = emails.length
    ? await db
        .select({ email: sql<string>`lower(${user.email})`, name: user.name, emailVerified: user.emailVerified, twoFactorEnabled: user.twoFactorEnabled })
        .from(user)
        .where(inArray(sql`lower(${user.email})`, emails))
    : [];
  const row = (email: string, role: StaffRole, isFixed: boolean, invitedAt: Date | null): TeamRow => {
    const a = accounts.find((x) => x.email === email);
    const status = !a || !a.emailVerified ? "not_joined" : a.twoFactorEnabled ? "active" : "needs_codes";
    return { email, role, fixed: isFixed, name: a?.name ?? null, status, invitedAt };
  };
  return [
    ...fixed.map((e) => row(e, "owner", true, null)),
    ...invited.filter((i) => !fixed.includes(i.email) && isRole(i.role)).map((i) => row(i.email, i.role, false, i.createdAt)),
  ];
}

/** An owner adds someone to staff and Yabe emails them how to get in. */
export async function inviteStaff(owner: { id: string; name: string }, rawEmail: string, rawRole: string) {
  const email = rawEmail.trim().toLowerCase();
  if (!z.email().safeParse(email).success) throw new DealError("Enter a valid email address.");
  if (!isRole(rawRole)) throw new DealError("Choose an access level.");
  if (adminEmails().includes(email)) throw new DealError("That email is already an owner.");
  await db.transaction(async (tx) => {
    const added = await tx.insert(staffMember).values({ email, role: rawRole, invitedById: owner.id }).onConflictDoNothing().returning();
    if (added.length === 0) throw new DealError("That email is already on staff. Remove it first to change its level.");
    await queueEmail(tx, {
      to: email,
      subject: "You're invited to Yabe staff",
      body:
        `${owner.name} added you to Yabe staff as ${ROLE_LABEL[rawRole]}.\n\n` +
        "To get in:\n" +
        "1. Sign in to Yabe with this email address. If you don't have an account yet, create one with this exact email and confirm it.\n" +
        "2. Open the link below and set up sign-in codes with an authenticator app on your phone (about two minutes).\n" +
        "3. The Staff tab then appears at the top of the site.\n\n" +
        "If you weren't expecting this, ignore this email.",
      link: { href: "/staff-codes", label: "Set up staff sign-in" },
    });
    await emailOwners(
      tx,
      "Someone was added to Yabe staff",
      `${owner.name} invited ${email} to Yabe staff as ${ROLE_LABEL[rawRole]}. If this wasn't expected, remove them on the Team page right away.`,
      { href: "/admin/team", label: "Open the Team page" },
    );
  });
  return { email, role: rawRole };
}

/** An owner takes someone off staff. Their access ends at once and they're signed out; their member account stays. */
export async function removeStaff(owner: { id: string; name: string; email: string }, rawEmail: string) {
  const email = rawEmail.trim().toLowerCase();
  if (email === owner.email.toLowerCase()) throw new DealError("You can't remove yourself. Ask another owner.");
  if (adminEmails().includes(email)) throw new DealError("This owner is set in Yabe's Vercel settings and can't be removed here.");
  await db.transaction(async (tx) => {
    const gone = await tx.delete(staffMember).where(eq(staffMember.email, email)).returning();
    if (gone.length === 0) throw new DealError("That email isn't on staff.");
    await tx.execute(sql`delete from ${session} where ${session.userId} in (select ${user.id} from ${user} where lower(${user.email}) = ${email})`);
    await emailOwners(tx, "Someone was removed from Yabe staff", `${owner.name} removed ${email} from Yabe staff. Their staff access has ended.`, {
      href: "/admin/team",
      label: "Open the Team page",
    });
  });
}
