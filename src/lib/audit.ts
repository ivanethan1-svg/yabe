import "server-only";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { staffAction, user } from "@/db/schema";

/** Writes down what a staff member did. The trail is never edited. */
export async function logStaffAction(
  staffId: string,
  action: string,
  target?: { type: string; id: string },
  details?: Record<string, unknown>,
) {
  await db.insert(staffAction).values({ staffId, action, targetType: target?.type ?? null, targetId: target?.id ?? null, details: details ?? null });
}

export async function recentStaffActions(limit = 50) {
  return db
    .select({
      at: staffAction.createdAt,
      staffName: user.name,
      action: staffAction.action,
      targetType: staffAction.targetType,
      targetId: staffAction.targetId,
      details: staffAction.details,
    })
    .from(staffAction)
    .innerJoin(user, eq(user.id, staffAction.staffId))
    .orderBy(desc(staffAction.createdAt))
    .limit(limit);
}
