import "server-only";
import { sql } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db";
import { rateLimit } from "@/db/schema";

/**
 * Counts one attempt against `key` and says whether it is allowed: at most
 * `max` attempts per `windowSeconds`. Kept in the database so the limit holds
 * across all of Vercel's server instances. One atomic statement, so two
 * requests at once can't both slip under the limit.
 */
export async function allowAttempt(key: string, max: number, windowSeconds: number) {
  const [row] = await db
    .insert(rateLimit)
    .values({ key, count: 1, windowStart: sql`now()` })
    .onConflictDoUpdate({
      target: rateLimit.key,
      set: {
        count: sql`case when ${rateLimit.windowStart} < now() - make_interval(secs => ${windowSeconds}) then 1 else ${rateLimit.count} + 1 end`,
        windowStart: sql`case when ${rateLimit.windowStart} < now() - make_interval(secs => ${windowSeconds}) then now() else ${rateLimit.windowStart} end`,
      },
    })
    .returning({ count: rateLimit.count });
  return row.count <= max;
}

/** The visitor's IP address as Vercel reports it. */
export async function clientIp() {
  const h = await headers();
  return h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
}

export const TOO_MANY = "Too many tries. Please wait a few minutes and try again.";

/** Daily tidy-up: forgets attempt counters older than two days (the longest window is one day), so the table can't grow forever. */
export async function forgetOldAttempts() {
  await db.delete(rateLimit).where(sql`${rateLimit.windowStart} < now() - interval '2 days'`);
}
