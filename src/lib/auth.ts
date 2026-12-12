import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { emailConfigured, sendEmail } from "./email";

// New accounts must confirm their email before they can sign in, once Yabe can
// send email (RESEND_API_KEY and EMAIL_FROM are set). Until then sign-up works
// without it, so the test site keeps working.
const verify = emailConfigured();

export const auth = betterAuth({
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
      twoFactor: schema.twoFactor,
    },
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    requireEmailVerification: verify,
    resetPasswordTokenExpiresIn: 60 * 60,
    // A reset signs the account out everywhere, in case someone else was in it.
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      await sendEmail({
        to: user.email,
        subject: "Reset your Yabe password",
        body:
          `Hi ${user.name},\n\nSomeone (hopefully you) asked to reset the password for your Yabe account. ` +
          "The link works for one hour.\n\nIf it wasn't you, ignore this email and your password stays the same.",
        link: { href: url, label: "Choose a new password" },
      });
    },
    // Tell the owner whenever the password changes, so a stolen account is noticed.
    onPasswordReset: async ({ user }) => {
      // The password is already changed here: a failed email must not turn that into an error page.
      try {
        await sendEmail({
          to: user.email,
          subject: "Your Yabe password was changed",
          body:
            `Hi ${user.name},\n\nThe password for your Yabe account was just changed, and every device was signed out.\n\n` +
            "If that was you, there's nothing to do. If it wasn't, reset your password right away, then reply to this email so Yabe staff can check your account.",
          link: { href: "/forgot-password", label: "Reset my password" },
        });
      } catch (e) {
        console.error("Couldn't send the password-changed email", e);
      }
    },
    // With verification on, signing up with a taken email looks like it worked
    // (so nobody can find out who has an account). Tell the real owner instead.
    onExistingUserSignUp: async ({ user }) => {
      await sendEmail({
        to: user.email,
        subject: "You already have a Yabe account",
        body:
          `Hi ${user.name},\n\nSomeone tried to create a Yabe account with this email, but you already have one. ` +
          "If it was you, sign in, or reset your password if you forgot it. If it wasn't, you can ignore this email.",
        link: { href: "/sign-in", label: "Sign in" },
      });
    },
  },
  emailVerification: {
    sendOnSignUp: verify,
    // An unconfirmed account that tries to sign in gets a fresh link.
    sendOnSignIn: verify,
    autoSignInAfterVerification: true,
    expiresIn: 24 * 60 * 60,
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmail({
        to: user.email,
        subject: "Confirm your email for Yabe",
        body:
          `Hi ${user.name},\n\nWelcome to Yabe. Confirm this is your email address to finish creating your account. ` +
          "The link works for 24 hours.\n\nIf you didn't sign up for Yabe, ignore this email.",
        link: { href: url, label: "Confirm my email" },
      });
    },
  },
  // Yabe signs people in and up, and handles password resets, through its own
  // forms (src/app/actions.ts), which limit how often each can be tried across
  // all servers. Close Better Auth's public addresses for those so nobody can go
  // around the limits. The links inside emails (/verify-email and
  // /reset-password/<token>) stay open.
  disabledPaths: [
    "/sign-in/email",
    "/sign-up/email",
    "/request-password-reset",
    "/reset-password",
    "/send-verification-email",
    // Display names are set at sign-up and only Yabe staff change them, so
    // nobody can rename themselves "Yabe Support" mid-chat. Email changes and
    // self-deletion go through staff too (money and deals hang on accounts).
    "/update-user",
    "/change-email",
    "/delete-user",
    // Sign-in codes for staff go through Yabe's own forms too (setting up the app, and the
    // code step at sign-in), which limit tries. Staff can't switch codes off.
    "/two-factor/enable",
    "/two-factor/disable",
    "/two-factor/get-totp-uri",
    "/two-factor/verify-totp",
    "/two-factor/verify-backup-code",
    "/two-factor/generate-backup-codes",
    "/two-factor/send-otp",
    "/two-factor/verify-otp",
  ],
  // nextCookies lets server actions set the sign-in cookie. Keep it last.
  // twoFactor: after the password, an account with codes on gets a short-lived "code needed"
  // cookie instead of a session, and is signed in only once the code checks out.
  plugins: [twoFactor({ issuer: "Yabe", twoFactorTable: "twoFactor" }), nextCookies()],
});
