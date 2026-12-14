import { eq, sql } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { account, emailOutbox, session, staffAction, staffMember, twoFactor, user, verification } from "@/db/schema";
import { unsentLog } from "@/lib/email";
import { codesResetLinkWorks, finishCodesReset, requestCodesReset } from "@/lib/staff-codes-reset";

const PASSWORD = "correct horse battery";

async function addUser(id: string, email: string, opts: { codes?: boolean; suspended?: boolean } = {}) {
  const codes = opts.codes ?? true;
  await db.insert(user).values({ id, name: id, email, emailVerified: true, twoFactorEnabled: codes, suspendedAt: opts.suspended ? new Date() : null });
  await db.insert(account).values({ id: `a-${id}`, accountId: id, providerId: "credential", userId: id, password: await hashPassword(PASSWORD) });
  if (codes) await db.insert(twoFactor).values({ id: `t-${id}`, secret: "s", backupCodes: "b", userId: id });
  await db.insert(session).values({ id: `s-${id}`, token: `tok-${id}`, userId: id, expiresAt: new Date(Date.now() + 86_400_000) });
}

/** The token inside the newest reset email. */
const emailedToken = () => new URL(`https://x${unsentLog.at(-1)!.link!.href}`).searchParams.get("token")!;
const outbox = async () => (await db.select({ to: emailOutbox.to, subject: emailOutbox.subject }).from(emailOutbox)).map((e) => `${e.to}: ${e.subject}`).sort();

beforeAll(() => {
  process.env.ADMIN_EMAILS = "owner@yabe.test";
});
afterAll(() => {
  delete process.env.ADMIN_EMAILS;
});
beforeEach(async () => {
  unsentLog.length = 0;
  await db.execute(sql`truncate table "email_outbox", "staff_action", "staff_member", "verification", "session", "user" cascade`);
  await addUser("u-owner", "owner@yabe.test");
});

describe("asking for a sign-in code reset", () => {
  it("needs the right password, and says nothing useful without it", async () => {
    expect(await requestCodesReset("owner@yabe.test", "wrong password")).toBe("bad_login");
    expect(await requestCodesReset("nobody@yabe.test", PASSWORD)).toBe("bad_login");
    expect(unsentLog).toEqual([]);
    expect(await db.select().from(verification)).toEqual([]);
  });

  it("refuses suspended accounts and accounts without codes", async () => {
    await addUser("u-susp", "susp@yabe.test", { suspended: true });
    await addUser("u-plain", "plain@yabe.test", { codes: false });
    expect(await requestCodesReset("susp@yabe.test", PASSWORD)).toBe("bad_login");
    expect(await requestCodesReset("plain@yabe.test", PASSWORD)).toBe("no_codes");
    expect(unsentLog).toEqual([]);
  });

  it("emails the account a link, stores only its fingerprint, and changes nothing yet", async () => {
    expect(await requestCodesReset(" Owner@Yabe.test ", PASSWORD)).toBe("sent");
    expect(unsentLog.map((e) => `${e.to}: ${e.subject}`)).toEqual(["owner@yabe.test: Reset your Yabe sign-in codes"]);
    const token = emailedToken();
    const [row] = await db.select().from(verification);
    expect(row.value).not.toContain(token);
    expect(await codesResetLinkWorks(token)).toBe(true);
    expect(await codesResetLinkWorks("")).toBe(false);
    expect(await codesResetLinkWorks("guess")).toBe(false);
    const [u] = await db.select().from(user).where(eq(user.id, "u-owner"));
    expect(u.twoFactorEnabled).toBe(true);
    expect(await db.select().from(session)).toHaveLength(1);
  });

  it("only the newest link works", async () => {
    await requestCodesReset("owner@yabe.test", PASSWORD);
    const first = emailedToken();
    await requestCodesReset("owner@yabe.test", PASSWORD);
    expect(await codesResetLinkWorks(first)).toBe(false);
    expect(await finishCodesReset(first)).toBe(null);
    expect(await codesResetLinkWorks(emailedToken())).toBe(true);
  });
});

describe("using the reset link", () => {
  it("turns codes off, signs out every device, logs it, tells the owners, and works once", async () => {
    await requestCodesReset("owner@yabe.test", PASSWORD);
    const token = emailedToken();
    expect(await finishCodesReset(token)).toEqual({ next: "/staff-codes" });
    const [u] = await db.select().from(user).where(eq(user.id, "u-owner"));
    expect(u.twoFactorEnabled).toBe(false);
    expect(await db.select().from(twoFactor)).toEqual([]);
    expect(await db.select().from(session)).toEqual([]);
    expect((await db.select().from(staffAction)).map((a) => [a.staffId, a.action])).toEqual([["u-owner", "Reset their sign-in codes by email"]]);
    expect(await outbox()).toEqual(["owner@yabe.test: A Yabe staff account reset its sign-in codes"]);
    expect(await finishCodesReset(token)).toBe(null);
    expect(await codesResetLinkWorks(token)).toBe(false);
  });

  it("refuses an expired link and leaves the account alone", async () => {
    await requestCodesReset("owner@yabe.test", PASSWORD);
    await db.update(verification).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await codesResetLinkWorks(emailedToken())).toBe(false);
    expect(await finishCodesReset(emailedToken())).toBe(null);
    expect(await finishCodesReset("")).toBe(null);
    expect(await db.select().from(twoFactor)).toHaveLength(1);
    expect(await db.select().from(session)).toHaveLength(1);
  });

  it("resets only the account the link was made for, and tells both that person and the owners", async () => {
    await db.insert(staffMember).values({ email: "sam@yabe.test", role: "support", invitedById: "u-owner" });
    await addUser("u-sam", "sam@yabe.test");
    await requestCodesReset("sam@yabe.test", PASSWORD);
    expect(await finishCodesReset(emailedToken())).toEqual({ next: "/staff-codes" });
    expect((await db.select().from(twoFactor)).map((t) => t.userId)).toEqual(["u-owner"]);
    expect((await db.select().from(session)).map((s) => s.userId)).toEqual(["u-owner"]);
    expect(await outbox()).toEqual(["owner@yabe.test: A Yabe staff account reset its sign-in codes", "sam@yabe.test: Your Yabe sign-in codes were reset"]);
  });

  it("a suspended account can't finish a reset, and someone no longer on staff goes home after", async () => {
    await addUser("u-old", "old@yabe.test");
    await requestCodesReset("old@yabe.test", PASSWORD);
    const token = emailedToken();
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, "u-old"));
    expect(await finishCodesReset(token)).toBe(null);
    await db.update(user).set({ suspendedAt: null }).where(eq(user.id, "u-old"));
    await requestCodesReset("old@yabe.test", PASSWORD);
    expect(await finishCodesReset(emailedToken())).toEqual({ next: "/" });
  });
});
