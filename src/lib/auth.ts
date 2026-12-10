import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { db } from "@/db";
import * as schema from "@/db/schema";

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
    // Email verification and password reset emails come with the email stage.
  },
  // Yabe signs people in and up through its own forms (src/app/actions.ts), which
  // limit password guessing across all servers. Close Better Auth's public
  // sign-in and sign-up addresses so nobody can go around those limits.
  disabledPaths: ["/sign-in/email", "/sign-up/email"],
  // nextCookies lets server actions set the sign-in cookie. Keep it last.
  plugins: [nextCookies()],
});
