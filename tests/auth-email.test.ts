import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { user } from "@/db/schema";

// Email switched on, as on the live site once Resend is set up. Must be set
// before the auth module loads, since it decides then whether to require confirmation.
process.env.RESEND_API_KEY = "re_test";
process.env.EMAIL_FROM = "Yabe <hi@yabe.test>";
process.env.BETTER_AUTH_URL = "https://yabe.test";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";

const sent: { to: string; subject: string; text: string }[] = [];
const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
  if (String(url) !== "https://api.resend.com/emails") throw new Error(`unexpected fetch ${url}`);
  const b = JSON.parse(String(init!.body));
  sent.push({ to: b.to[0], subject: b.subject, text: b.text });
  return new Response("{}", { status: 200 });
});

const { auth } = await import("@/lib/auth");
const { isAdmin } = await import("@/lib/admin");

const linkIn = (text: string) => text.match(/https:\/\/\S+/)![0];
const h = () => new Headers({ origin: "https://yabe.test" });

beforeEach(async () => {
  sent.length = 0;
  await db.execute(sql`truncate table "verification", "session", "account", "user" cascade`);
});
afterAll(() => {
  fetchMock.mockRestore();
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
});

const signUp = () =>
  auth.api.signUpEmail({
    body: { name: "Maya", email: "maya@example.com", password: "correct horse", callbackURL: "/verified" },
    headers: h(),
  });

describe("email confirmation at sign-up", () => {
  it("sends a confirmation link and blocks sign-in until it is clicked", async () => {
    const res = await signUp();
    expect(res.token).toBeNull(); // not signed in yet
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "maya@example.com", subject: "Confirm your email for Yabe" });

    const signIn = () =>
      auth.api.signInEmail({ body: { email: "maya@example.com", password: "correct horse" }, headers: h() });
    await expect(signIn()).rejects.toMatchObject({ body: { code: "EMAIL_NOT_VERIFIED" } });
    expect(sent).toHaveLength(2); // a fresh link on each blocked sign-in

    const url = new URL(linkIn(sent[0].text));
    expect(url.pathname).toBe("/api/auth/verify-email");
    await auth.api.verifyEmail({ query: { token: url.searchParams.get("token")! }, headers: h() });
    const [u] = await db.select().from(user).where(eq(user.email, "maya@example.com"));
    expect(u.emailVerified).toBe(true);
    await expect(signIn()).resolves.toMatchObject({ token: expect.any(String) });
  });

  it("signing up with a taken email tells the owner instead of the visitor", async () => {
    await signUp();
    sent.length = 0;
    await expect(signUp()).resolves.toBeTruthy(); // looks the same as a new sign-up
    expect(sent.map((s) => s.subject)).toEqual(["You already have a Yabe account"]);
  });
});

describe("password reset", () => {
  it("emails a one-hour link that sets a new password", async () => {
    await signUp();
    await db.update(user).set({ emailVerified: true });
    sent.length = 0;
    await auth.api.requestPasswordReset({ body: { email: "maya@example.com", redirectTo: "/reset-password" }, headers: h() });
    expect(sent[0].subject).toBe("Reset your Yabe password");
    const token = new URL(linkIn(sent[0].text)).pathname.split("/").pop()!;
    await auth.api.resetPassword({ body: { token, newPassword: "new password 2" }, headers: h() });
    await expect(
      auth.api.signInEmail({ body: { email: "maya@example.com", password: "new password 2" }, headers: h() }),
    ).resolves.toMatchObject({ token: expect.any(String) });
    // Used once only.
    await expect(auth.api.resetPassword({ body: { token, newPassword: "again again" }, headers: h() })).rejects.toThrow();
  });

  it("says nothing about whether an account exists", async () => {
    await expect(
      auth.api.requestPasswordReset({ body: { email: "nobody@example.com", redirectTo: "/reset-password" }, headers: h() }),
    ).resolves.toBeTruthy();
    expect(sent).toHaveLength(0);
  });
});

describe("staff", () => {
  it("are listed in ADMIN_EMAILS and have confirmed their email", () => {
    process.env.ADMIN_EMAILS = "Ethan@Example.com, other@example.com";
    try {
      expect(isAdmin({ email: "ethan@example.com", emailVerified: true })).toBe(true);
      expect(isAdmin({ email: "ethan@example.com", emailVerified: false })).toBe(false);
      expect(isAdmin({ email: "maya@example.com", emailVerified: true })).toBe(false);
      expect(isAdmin(null)).toBe(false);
    } finally {
      delete process.env.ADMIN_EMAILS;
    }
  });
});
