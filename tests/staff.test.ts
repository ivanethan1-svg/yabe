import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { emailOutbox, session, staffMember, user } from "@/db/schema";
import { suspendMember } from "@/lib/admin";
import { emailAdmins } from "@/lib/email";
import { inviteStaff, listTeam, removeStaff, roleCan, staffRoleOf } from "@/lib/staff";

const owner = { id: "u-owner", name: "Ethan", email: "owner@yabe.test" };

async function addUser(id: string, email: string, opts: { verified?: boolean; codes?: boolean } = {}) {
  await db.insert(user).values({ id, name: id, email, emailVerified: opts.verified ?? true, twoFactorEnabled: opts.codes ?? true });
}
const outbox = async () => (await db.select({ to: emailOutbox.to, subject: emailOutbox.subject }).from(emailOutbox)).map((e) => `${e.to}: ${e.subject}`).sort();

beforeAll(() => {
  process.env.ADMIN_EMAILS = "owner@yabe.test";
});
afterAll(() => {
  delete process.env.ADMIN_EMAILS;
});
beforeEach(async () => {
  await db.execute(sql`truncate table "email_outbox", "staff_member", "session", "user" cascade`);
  await addUser(owner.id, owner.email);
});

describe("staff levels", () => {
  it("owners do everything, support handles members and deals, bookkeepers see only the money", () => {
    expect(["support", "money", "owner"].map((a) => roleCan("owner", a as never))).toEqual([true, true, true]);
    expect(["support", "money", "owner"].map((a) => roleCan("support", a as never))).toEqual([true, false, false]);
    expect(["support", "money", "owner"].map((a) => roleCan("books", a as never))).toEqual([false, true, false]);
    expect(roleCan(null, "support")).toBe(false);
  });
});

describe("inviting staff", () => {
  it("emails the invite, tells the owners, and gives the level once that email is confirmed", async () => {
    await inviteStaff(owner, " Sam@Example.com ", "support");
    expect(await outbox()).toEqual(["owner@yabe.test: Someone was added to Yabe staff", "sam@example.com: You're invited to Yabe staff"]);
    // No account yet, then an unconfirmed one: still not staff.
    expect(await staffRoleOf({ email: "sam@example.com", emailVerified: false })).toBe(null);
    expect(await staffRoleOf({ email: "Sam@Example.com", emailVerified: true })).toBe("support");
    const team = await listTeam();
    expect(team.map((t) => [t.email, t.role, t.fixed, t.status])).toEqual([
      ["owner@yabe.test", "owner", true, "active"],
      ["sam@example.com", "support", false, "not_joined"],
    ]);
    await addUser("u-sam", "sam@example.com", { codes: false });
    expect((await listTeam())[1].status).toBe("needs_codes");
  });

  it("refuses bad emails, unknown levels, repeats and the fixed owner", async () => {
    await expect(inviteStaff(owner, "not-an-email", "support")).rejects.toThrow(/valid email/);
    await expect(inviteStaff(owner, "sam@example.com", "admin")).rejects.toThrow(/access level/);
    await expect(inviteStaff(owner, "OWNER@yabe.test", "support")).rejects.toThrow(/already an owner/);
    await inviteStaff(owner, "sam@example.com", "support");
    await expect(inviteStaff(owner, "sam@example.com", "owner")).rejects.toThrow(/already on staff/);
    expect((await db.select().from(staffMember))[0].role).toBe("support");
  });
});

describe("removing staff", () => {
  it("ends access at once and signs them out, but keeps their account", async () => {
    await addUser("u-sam", "sam@example.com");
    await inviteStaff(owner, "sam@example.com", "books");
    await db.insert(session).values({ id: "s1", userId: "u-sam", token: "t1", expiresAt: new Date(Date.now() + 3600_000), createdAt: new Date(), updatedAt: new Date() });
    await removeStaff(owner, "sam@example.com");
    expect(await staffRoleOf({ email: "sam@example.com", emailVerified: true })).toBe(null);
    expect(await db.select().from(session).where(eq(session.userId, "u-sam"))).toHaveLength(0);
    expect(await db.select().from(user).where(eq(user.id, "u-sam"))).toHaveLength(1);
    expect(await outbox()).toContain("owner@yabe.test: Someone was removed from Yabe staff");
  });

  it("can't remove yourself or the owner set in Vercel", async () => {
    await expect(removeStaff(owner, "owner@yabe.test")).rejects.toThrow(/can't remove yourself/);
    await inviteStaff(owner, "co@example.com", "owner");
    await expect(removeStaff({ id: "u-co", name: "Co", email: "co@example.com" }, "owner@yabe.test")).rejects.toThrow(/can't be removed here/);
    expect(await staffRoleOf({ email: "owner@yabe.test", emailVerified: true })).toBe("owner");
    await expect(removeStaff(owner, "nobody@example.com")).rejects.toThrow(/isn't on staff/);
  });

  it("staff can't be suspended until they're removed from staff", async () => {
    await addUser("u-sam", "sam@example.com");
    await inviteStaff(owner, "sam@example.com", "support");
    await expect(suspendMember(owner.id, "u-sam")).rejects.toThrow(/Team page/);
    await removeStaff(owner, "sam@example.com");
    await suspendMember(owner.id, "u-sam");
  });
});

describe("staff alert emails", () => {
  it("go to owners and support who finished joining; money alerts go to owners and bookkeepers", async () => {
    await addUser("u-sup", "sup@example.com");
    await addUser("u-books", "books@example.com");
    await addUser("u-nocodes", "nocodes@example.com", { codes: false });
    await inviteStaff(owner, "sup@example.com", "support");
    await inviteStaff(owner, "books@example.com", "books");
    await inviteStaff(owner, "nocodes@example.com", "support");
    await inviteStaff(owner, "never-joined@example.com", "support");
    await db.delete(emailOutbox);
    await emailAdmins(db, "Alert", "x");
    expect(await outbox()).toEqual(["owner@yabe.test: Alert", "sup@example.com: Alert"]);
    await db.delete(emailOutbox);
    await emailAdmins(db, "Money", "x", undefined, ["owner", "books"]);
    expect(await outbox()).toEqual(["books@example.com: Money", "owner@yabe.test: Money"]);
  });
});
