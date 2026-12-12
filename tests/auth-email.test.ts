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
const { isAdmin, isStaffAccount } = await import("@/lib/admin");
const { staffRoleOf } = await import("@/lib/staff");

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

describe("staff sign-in codes", () => {
  // Turns Set-Cookie headers into a Cookie header, keeping cookies from earlier steps.
  const jar = new Map<string, string>();
  const keep = (res: Headers) => {
    for (const c of res.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      const value = pair.slice(i + 1);
      if (value) jar.set(pair.slice(0, i), value);
      else jar.delete(pair.slice(0, i));
    }
  };
  const withJar = () => {
    const hh = h();
    hh.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    return hh;
  };
  // The app's setup key is the secret in Base32, as an authenticator app reads it.
  const codeFor = async (setupKey: string) => {
    const { base32 } = await import("@better-auth/utils/base32");
    const secret = new TextDecoder().decode(base32.decode(setupKey));
    return (await import("@better-auth/utils/otp")).createOTP(secret).totp();
  };

  it("after the password, the account needs a code from the app (or a backup code) to get a session", async () => {
    jar.clear();
    await signUp();
    await db.update(user).set({ emailVerified: true }).where(eq(user.email, "maya@example.com"));
    const signIn = () =>
      auth.api.signInEmail({ body: { email: "maya@example.com", password: "correct horse" }, headers: withJar(), returnHeaders: true });
    keep((await signIn()).headers);

    // Set up: the password again, then the first code from the app.
    await expect(auth.api.enableTwoFactor({ body: { password: "wrong password" }, headers: withJar() })).rejects.toThrow();
    const setup = await auth.api.enableTwoFactor({ body: { password: "correct horse", issuer: "Yabe" }, headers: withJar() });
    if (setup.method !== "totp") throw new Error("expected an authenticator setup");
    const secret = new URL(setup.totpURI).searchParams.get("secret")!;
    expect(setup.backupCodes.length).toBeGreaterThanOrEqual(8);
    expect((await db.select().from(user).where(eq(user.email, "maya@example.com")))[0].twoFactorEnabled).toBe(false);
    const on = await auth.api.verifyTOTP({ body: { code: await codeFor(secret) }, headers: withJar(), returnHeaders: true });
    keep(on.headers);
    expect((await db.select().from(user).where(eq(user.email, "maya@example.com")))[0].twoFactorEnabled).toBe(true);

    // A fresh sign-in: the password alone gives no session.
    jar.clear();
    const first = await signIn();
    expect(first.response).toMatchObject({ twoFactorRedirect: true });
    keep(first.headers);
    expect(await auth.api.getSession({ headers: withJar() })).toBeNull();
    await expect(auth.api.verifyTOTP({ body: { code: "000000" }, headers: withJar() })).rejects.toThrow();
    const done = await auth.api.verifyTOTP({ body: { code: await codeFor(secret) }, headers: withJar(), returnHeaders: true });
    keep(done.headers);
    expect((await auth.api.getSession({ headers: withJar() }))?.user.email).toBe("maya@example.com");

    // A backup code works once instead of the app.
    jar.clear();
    keep((await signIn()).headers);
    const backup = await auth.api.verifyBackupCode({ body: { code: setup.backupCodes[0] }, headers: withJar(), returnHeaders: true });
    keep(backup.headers);
    expect((await auth.api.getSession({ headers: withJar() }))?.user.email).toBe("maya@example.com");
    jar.clear();
    keep((await signIn()).headers);
    await expect(auth.api.verifyBackupCode({ body: { code: setup.backupCodes[0] }, headers: withJar() })).rejects.toThrow();
  });

  it("the public addresses for codes are closed: only Yabe's own forms (with their limits) reach them", async () => {
    for (const path of ["/two-factor/enable", "/two-factor/disable", "/two-factor/verify-totp", "/two-factor/verify-backup-code"]) {
      const res = await auth.handler(new Request(`https://yabe.test/api/auth${path}`, { method: "POST", headers: h(), body: "{}" }));
      expect(res.status).toBe(404);
    }
  });
});

describe("staff", () => {
  it("are the owners in ADMIN_EMAILS with a confirmed email, and need sign-in codes for staff powers", async () => {
    process.env.ADMIN_EMAILS = "Ethan@Example.com, other@example.com";
    try {
      expect(await staffRoleOf({ email: "ethan@example.com", emailVerified: true })).toBe("owner");
      expect(await staffRoleOf({ email: "ethan@example.com", emailVerified: false })).toBe(null);
      expect(await staffRoleOf({ email: "maya@example.com", emailVerified: true })).toBe(null);
      expect(isAdmin({ staffRole: "owner", twoFactorEnabled: true })).toBe(true);
      // Staff powers need sign-in codes on, not just a listed email.
      expect(isAdmin({ staffRole: "owner", twoFactorEnabled: false })).toBe(false);
      expect(isAdmin({ staffRole: null, twoFactorEnabled: true })).toBe(false);
      expect(isStaffAccount({ staffRole: "owner" })).toBe(true);
      expect(isAdmin(null)).toBe(false);
    } finally {
      delete process.env.ADMIN_EMAILS;
    }
  });
});
