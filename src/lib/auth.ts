import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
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
  ],
  // nextCookies lets server actions set the sign-in cookie. Keep it last.
  plugins: [nextCookies()],
});
