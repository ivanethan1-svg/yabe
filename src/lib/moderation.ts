import "server-only";
import { and, asc, count, countDistinct, desc, eq, gte, inArray, isNotNull, ne, or, sql, sum } from "drizzle-orm";
import { db } from "@/db";
import { aiCheck, appSetting, deal, listing, message, report, reportCase, staffLog, user, type ReportTarget } from "@/db/schema";
import { emailAdmins, queueEmail } from "./email";
import { DealError, type Tx } from "./deals";
import { removeListing, suspendMember } from "./admin";
import { aiConfigured, reviewWithClaude, type ImageInput } from "./moderation-ai";
import {
  AI_MODE_LABEL,
  AI_MODEL,
  AI_MODES,
  effectiveMode,
  reportOutcome,
  screeningOutcome,
  type AiMode,
  type AiReview,
} from "./moderation-rules";
import { allowAttempt } from "./rate-limit";
import { NEW_ACCOUNT_DAYS, REPORT_REASONS, REPORTS_PER_DAY, type ReportReason } from "./rules";
import { loadPhoto } from "./storage";
import { formatMoney } from "./money";

// Reports and AI screening.
//
// Members report wanted posts, members, and messages or photos in a deal chat.
// Reports about the same thing are grouped into one case. Claude sorts each
// case: likely problems go to the top of the staff queue, mistaken or spiteful
// reports are closed (staff can reopen them). New wanted posts and chat photos
// are checked too. The AI never removes, warns or suspends: staff do.
//
// Staff choose the AI model (or Off) and a monthly budget at /admin/reports.

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Time: the dashboard counts days and months in Central time, where Yabe is.
// ---------------------------------------------------------------------------

const TZ = "America/Chicago";

function wallClock(d: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TZ,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(d)
      .map((p) => [p.type, Number(p.value)]),
  );
  return parts as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Midnight in Central time on the given Central date, as a real instant. */
function centralMidnight(year: number, month: number, day: number) {
  const guess = Date.UTC(year, month - 1, day);
  const w = wallClock(new Date(guess));
  const offset = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - guess;
  return new Date(guess - offset);
}

export function periodStarts(now = new Date()) {
  const w = wallClock(now);
  const today = centralMidnight(w.year, w.month, w.day);
  return {
    today,
    week: new Date(today.getTime() - 6 * DAY_MS),
    month: centralMidnight(w.year, w.month, 1),
    monthKey: `${w.year}-${String(w.month).padStart(2, "0")}`,
  };
}

// ---------------------------------------------------------------------------
// The AI switch and the monthly budget
// ---------------------------------------------------------------------------

export type AiSettings = { mode: AiMode; budgetUsd: number | null };

async function readSetting<T>(key: string): Promise<T | null> {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.key, key));
  return (row?.value as T) ?? null;
}

async function writeSetting(q: Pick<Tx, "insert">, key: string, value: unknown, staffId: string | null) {
  await q
    .insert(appSetting)
    .values({ key, value, updatedById: staffId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: appSetting.key, set: { value, updatedById: staffId, updatedAt: new Date() } });
}

export async function getAiSettings(): Promise<AiSettings> {
  const [mode, budget] = await Promise.all([readSetting<AiMode>("ai_mode"), readSetting<number>("ai_budget_usd")]);
  return {
    // Off until staff turn it on (Ethan, Dec 10: launch with the AI off). Adding the API key alone doesn't start it.
    mode: mode && AI_MODES.includes(mode) ? mode : "off",
    budgetUsd: typeof budget === "number" && budget > 0 ? budget : null,
  };
}

export async function setAiMode(staffId: string, mode: string) {
  if (!AI_MODES.includes(mode as AiMode)) throw new DealError("Pick Opus, Haiku or Off.");
  const before = await getAiSettings();
  if (before.mode === mode) return;
  await db.transaction(async (tx) => {
    await writeSetting(tx, "ai_mode", mode, staffId);
    await tx.insert(staffLog).values({
      staffId,
      action: "ai_mode",
      detail: `AI switch: ${AI_MODE_LABEL[before.mode]} → ${AI_MODE_LABEL[mode as AiMode]}`,
    });
  });
}

export async function setAiBudget(staffId: string, raw: string) {
  const clean = raw.replace(/[$,\s]/g, "");
  const usd = clean === "" || clean === "0" ? null : Number(clean);
  if (usd !== null && (!Number.isFinite(usd) || usd < 1 || usd > 100_000)) {
    throw new DealError("Enter a monthly budget in dollars (at least $1), or leave it blank for no cap.");
  }
  await db.transaction(async (tx) => {
    await writeSetting(tx, "ai_budget_usd", usd ?? 0, staffId); // 0 = no cap
    await tx.insert(staffLog).values({
      staffId,
      action: "ai_budget",
      detail: usd === null ? "AI monthly budget cap removed" : `AI monthly budget cap set to $${usd.toFixed(2)}`,
    });
  });
}

export async function aiSpendSince(since: Date) {
  const [row] = await db.select({ total: sum(aiCheck.costUsd) }).from(aiCheck).where(gte(aiCheck.createdAt, since));
  return Number(row?.total ?? 0);
}

export type AiStatus = {
  chosen: AiMode;
  running: AiMode;
  budgetUsd: number | null;
  spentThisMonthUsd: number;
  /** Why running differs from chosen, if it does. */
  why: string | null;
  keySet: boolean;
};

export async function aiStatus(): Promise<AiStatus> {
  const [settings, spent] = await Promise.all([getAiSettings(), aiSpendSince(periodStarts().month)]);
  const keySet = aiConfigured();
  const byBudget = effectiveMode(settings.mode, settings.budgetUsd, spent);
  const running = keySet ? byBudget : "off";
  let why: string | null = null;
  if (!keySet && settings.mode !== "off") why = "No Anthropic API key is set yet (ANTHROPIC_API_KEY in Vercel), so it's off.";
  else if (byBudget !== settings.mode) {
    why = byBudget === "off"
      ? "This month's AI budget is used up. It comes back on the 1st."
      : "Over 80% of this month's AI budget is used, so it switched to the cheaper Haiku.";
  }
  return { chosen: settings.mode, running, budgetUsd: settings.budgetUsd, spentThisMonthUsd: spent, why, keySet };
}

/** Tells staff once per month per step when the budget cap turns the AI down. */
async function alertBudgetStep(status: AiStatus) {
  if (!status.keySet || status.running === status.chosen || status.budgetUsd === null) return;
  const { monthKey } = periodStarts();
  const marker = `${monthKey}:${status.running}`;
  if ((await readSetting<string>("ai_budget_alert")) === marker) return;
  await db.transaction(async (tx) => {
    await writeSetting(tx, "ai_budget_alert", marker, null);
    const detail =
      status.running === "off"
        ? `AI screening turned off: this month's $${status.budgetUsd!.toFixed(2)} budget is used up. Reports now go to staff unsorted until the 1st.`
        : `AI screening switched to Haiku: over 80% of this month's $${status.budgetUsd!.toFixed(2)} budget is used.`;
    await tx.insert(staffLog).values({ staffId: null, action: "ai_budget_step", detail });
    await emailAdmins(tx, "Yabe AI budget", `${detail}\n\nYou can raise the budget or change the AI switch on the staff Reports page.`, {
      href: "/admin/reports",
      label: "Open Reports",
    });
  });
}

/** Runs one AI check and records what it cost. Null when the AI is off, failed or declined: staff then decide. */
async function runAi(kind: "listing" | "report" | "photo", targetId: string, caseId: string | null, text: string, image?: ImageInput) {
  const status = await aiStatus();
  await alertBudgetStep(status);
  if (status.running === "off") return { review: null, model: null, error: null };
  const model = AI_MODEL[status.running];
  const r = await reviewWithClaude(model, text, image);
  await db.insert(aiCheck).values({
    kind,
    caseId,
    targetId,
    model,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    costUsd: r.costUsd.toFixed(6),
    verdict: r.ok ? r.review.verdict : null,
    error: r.ok ? null : r.error,
  });
  return r.ok ? { review: r.review, model, error: null } : { review: null, model, error: r.error };
}

/** Whether new posts should wait for an AI check before showing on the board. */
export async function aiScreeningOn() {
  return (await aiStatus()).running !== "off";
}

// ---------------------------------------------------------------------------
// What the AI reads. Member-written text is fenced off so it can't pose as instructions.
// ---------------------------------------------------------------------------

const fence = (s: string | null | undefined) => (s ?? "").replace(/</g, "‹").replace(/>/g, "›");
const daysSince = (d: Date) => Math.max(0, Math.floor((Date.now() - d.getTime()) / DAY_MS));

function listingText(l: { title: string; category: string; priceCents: number; condition: string; brand?: string | null; size: string | null; details: string | null }) {
  return [
    `Title: ${fence(l.title)}`,
    `Category: ${l.category}`,
    `Price the buyer offers: ${formatMoney(l.priceCents)}`,
    `Condition wanted: ${l.condition}`,
    l.brand ? `Brand: ${fence(l.brand)}` : null,
    l.size ? `Size: ${fence(l.size)}` : null,
    `Details: ${fence(l.details) || "(none)"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const PHOTO_EXT: Record<string, ImageInput["mediaType"]> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

async function photoInput(key: string): Promise<ImageInput | undefined> {
  const mediaType = PHOTO_EXT[key.split(".").pop() ?? ""];
  const data = mediaType ? await loadPhoto(key) : null;
  if (!data || !mediaType) return undefined;
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(await new Response(data).arrayBuffer());
  return { mediaType, base64: Buffer.from(bytes).toString("base64") };
}

/** The reported thing, as text (and a photo, for photo messages). */
async function describeTarget(c: { targetType: ReportTarget; targetId: string }) {
  if (c.targetType === "listing") {
    const [l] = await db
      .select({ l: listing, name: user.name, joined: user.createdAt })
      .from(listing)
      .innerJoin(user, eq(user.id, listing.buyerId))
      .where(eq(listing.id, c.targetId));
    if (!l) return null;
    return {
      text: `A wanted post (the buyer says what they want to buy):\n<content>\n${listingText(l.l)}\nPosted by: ${fence(l.name)}, member for ${daysSince(l.joined)} days\n</content>`,
    };
  }
  if (c.targetType === "member") {
    const [u] = await db.select().from(user).where(eq(user.id, c.targetId));
    if (!u) return null;
    const posts = await db
      .select({ title: listing.title, status: listing.status })
      .from(listing)
      .where(eq(listing.buyerId, u.id))
      .orderBy(desc(listing.createdAt))
      .limit(10);
    return {
      text:
        `A member:\n<content>\nName: ${fence(u.name)}\nMember for ${daysSince(u.createdAt)} days\n` +
        `Recent wanted posts: ${posts.length ? posts.map((p) => `"${fence(p.title)}" (${p.status})`).join("; ") : "none"}\n</content>`,
    };
  }
  const [m] = await db
    .select({ m: message, title: listing.title, buyerId: deal.buyerId })
    .from(message)
    .innerJoin(deal, eq(deal.id, message.dealId))
    .innerJoin(listing, eq(listing.id, deal.listingId))
    .where(eq(message.id, c.targetId));
  if (!m) return null;
  const role = (id: string | null) => (id === null ? "Yabe" : id === m.buyerId ? "Buyer" : "Seller");
  const before = await db
    .select({ senderId: message.senderId, body: message.body, photo: isNotNull(message.photoKey) })
    .from(message)
    .where(and(eq(message.dealId, m.m.dealId), sql`${message.createdAt} <= ${m.m.createdAt}`, ne(message.id, m.m.id)))
    .orderBy(desc(message.createdAt))
    .limit(8);
  const context = before
    .reverse()
    .map((x) => `${role(x.senderId)}: ${x.photo ? "[photo]" : fence(x.body)}`)
    .join("\n");
  const image = m.m.photoKey ? await photoInput(m.m.photoKey) : undefined;
  return {
    text:
      `A message in a private deal chat about the wanted post "${fence(m.title)}".\n` +
      `Earlier messages, for context:\n<content>\n${context || "(none)"}\n</content>\n` +
      `The message in question, from the ${role(m.m.senderId).toLowerCase()}:\n<content>\n${m.m.photoKey ? "[the attached photo]" : fence(m.m.body)}\n</content>`,
    image,
  };
}

// ---------------------------------------------------------------------------
// Members report something
// ---------------------------------------------------------------------------

export type ReportInput = { targetType: ReportTarget; targetId: string; reason: string; note?: string };

/** What's being reported and who it's about. Throws if the member can't report it. */
async function resolveTarget(reporterId: string, targetType: ReportTarget, targetId: string) {
  if (targetType === "listing") {
    if (!isUuid(targetId)) throw new DealError("Listing not found.");
    const [l] = await db.select({ buyerId: listing.buyerId }).from(listing).where(eq(listing.id, targetId));
    if (!l) throw new DealError("Listing not found.");
    if (l.buyerId === reporterId) throw new DealError("That's your own listing. You can take it down from My listings.");
    return { subjectUserId: l.buyerId, listingId: targetId, dealId: null };
  }
  if (targetType === "member") {
    const [u] = await db.select({ id: user.id }).from(user).where(eq(user.id, targetId));
    if (!u) throw new DealError("Member not found.");
    if (u.id === reporterId) throw new DealError("You can't report yourself.");
    return { subjectUserId: u.id, listingId: null, dealId: null };
  }
  if (!isUuid(targetId)) throw new DealError("Message not found.");
  const [m] = await db
    .select({ senderId: message.senderId, dealId: message.dealId, buyerId: deal.buyerId, sellerId: deal.sellerId, listingId: deal.listingId })
    .from(message)
    .innerJoin(deal, eq(deal.id, message.dealId))
    .where(eq(message.id, targetId));
  // Only the two people in the chat can report its messages, and not their own or Yabe's notes.
  if (!m || (m.buyerId !== reporterId && m.sellerId !== reporterId)) throw new DealError("Message not found.");
  if (m.senderId === null || m.senderId === reporterId) throw new DealError("You can only report the other person's messages.");
  return { subjectUserId: m.senderId, listingId: m.listingId, dealId: m.dealId };
}

/** Files a report. Returns the case and whether it needs sorting (run triageCase afterwards). */
export async function fileReport(reporterId: string, input: ReportInput): Promise<{ caseId: string; triage: boolean }> {
  if (!Object.hasOwn(REPORT_REASONS, input.reason)) throw new DealError("Pick a reason.");
  const note = input.note?.trim() || null;
  if (note && note.length > 1000) throw new DealError("Keep the note under 1,000 characters.");
  const target = await resolveTarget(reporterId, input.targetType, input.targetId);
  const [already] = await db
    .select({ id: report.id })
    .from(report)
    .where(and(eq(report.reporterId, reporterId), eq(report.targetType, input.targetType), eq(report.targetId, input.targetId)));
  if (already) throw new DealError("You already reported this. Thanks, Yabe staff will take it from here.");
  if (!(await allowAttempt(`report:user:${reporterId}`, REPORTS_PER_DAY, 24 * 60 * 60))) {
    throw new DealError(`You can file up to ${REPORTS_PER_DAY} reports a day. Try again tomorrow.`);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const [open] = await tx
          .select({ id: reportCase.id })
          .from(reportCase)
          .where(
            and(
              eq(reportCase.targetType, input.targetType),
              eq(reportCase.targetId, input.targetId),
              inArray(reportCase.status, ["new", "escalated"]),
            ),
          )
          .for("update");
        let caseId = open?.id;
        if (!caseId) {
          const [c] = await tx
            .insert(reportCase)
            .values({ targetType: input.targetType, targetId: input.targetId, ...target, source: "report" })
            .returning({ id: reportCase.id });
          caseId = c.id;
        } else {
          await tx.update(reportCase).set({ updatedAt: new Date() }).where(eq(reportCase.id, caseId));
        }
        await tx.insert(report).values({
          caseId,
          reporterId,
          targetType: input.targetType,
          targetId: input.targetId,
          reason: input.reason as ReportReason,
          note,
        });
        // A new case gets sorted. More reports on a case staff already have just add to it.
        return { caseId, triage: !open };
      });
    } catch (e) {
      // Two reports at the same moment both opened a case; the second retries and joins the first.
      const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code;
      if (code === "23505" && attempt < 2) {
        const [dupe] = await db
          .select({ id: report.id })
          .from(report)
          .where(and(eq(report.reporterId, reporterId), eq(report.targetType, input.targetType), eq(report.targetId, input.targetId)));
        if (dupe) throw new DealError("You already reported this. Thanks, Yabe staff will take it from here.");
        continue;
      }
      throw e;
    }
  }
}

/** How much to trust a reporter: account age and how their past reports went. */
async function reporterRecord(reporterId: string) {
  const [u] = await db.select({ createdAt: user.createdAt }).from(user).where(eq(user.id, reporterId));
  const rows = await db
    .select({ status: reportCase.status, n: count() })
    .from(report)
    .innerJoin(reportCase, eq(reportCase.id, report.caseId))
    .where(eq(report.reporterId, reporterId))
    .groupBy(reportCase.status);
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>;
  return {
    ageDays: u ? daysSince(u.createdAt) : 0,
    upheld: by.actioned ?? 0,
    dismissed: by.dismissed ?? 0,
  };
}

/** The AI sorts a reported case. Safe to call more than once: it only touches cases nobody has decided yet. */
export async function triageCase(caseId: string) {
  const [c] = await db.select().from(reportCase).where(eq(reportCase.id, caseId));
  if (!c || c.status !== "new" || c.aiVerdict) return;
  const reports = await db.select().from(report).where(eq(report.caseId, caseId)).orderBy(asc(report.createdAt));
  const target = await describeTarget(c);
  if (!target) return;
  const reporters = new Set(reports.map((r) => r.reporterId));
  const [{ past }] = await db
    .select({ past: count() })
    .from(reportCase)
    .where(and(eq(reportCase.targetType, c.targetType), eq(reportCase.targetId, c.targetId), eq(reportCase.status, "dismissed")));
  const reportLines = await Promise.all(
    reports.map(async (r) => {
      const rec = await reporterRecord(r.reporterId);
      const newAccount = rec.ageDays < NEW_ACCOUNT_DAYS ? " (brand-new account)" : "";
      return (
        `<report reason="${REPORT_REASONS[r.reason as ReportReason] ?? r.reason}" reporter_account_age_days="${rec.ageDays}"${newAccount} ` +
        `reporter_past_reports_upheld="${rec.upheld}" reporter_past_reports_dismissed="${rec.dismissed}">\n${fence(r.note) || "(no note)"}\n</report>`
      );
    }),
  );
  const text =
    `Members reported this. Decide whether it breaks Yabe's rules.\n\n${target.text}\n\n` +
    `${reports.length} report(s) from ${reporters.size} different member(s):\n${reportLines.join("\n")}\n\n` +
    (past ? `This was reported and closed without action ${past} time(s) before.\n` : "");
  const ai = await runAi("report", c.targetId, c.id, text, target.image);
  await applyTriage(c.id, ai.review, ai.model, ai.error, reporters.size);
}

async function applyTriage(caseId: string, review: AiReview | null, model: string | null, error: string | null, distinctReporters: number) {
  const outcome = reportOutcome(review, distinctReporters);
  await db.transaction(async (tx) => {
    const [c] = await tx.select().from(reportCase).where(eq(reportCase.id, caseId)).for("update");
    if (!c || c.status !== "new") return; // staff got there first
    const now = new Date();
    await tx
      .update(reportCase)
      .set({
        status: outcome.status,
        urgent: outcome.urgent,
        dismissedByAi: outcome.dismissedByAi,
        aiVerdict: review?.verdict ?? null,
        aiCategory: review?.category ?? null,
        aiReason: review?.reason ?? (error ? `The AI couldn't sort this: ${error}` : null),
        aiModel: model,
        decision: outcome.dismissedByAi ? "dismissed" : null,
        decidedAt: outcome.dismissedByAi ? now : null,
        updatedAt: now,
      })
      .where(eq(reportCase.id, caseId));
    if (outcome.urgent) await alertStaff(tx, caseId, review?.reason ?? "Members reported something urgent.");
  });
}

async function alertStaff(tx: Tx, caseId: string, reason: string) {
  await emailAdmins(tx, "Urgent report on Yabe", `The AI checker flagged something staff should look at soon:\n\n${reason}`, {
    href: `/admin/reports/${caseId}`,
    label: "Open the case",
  });
}

// ---------------------------------------------------------------------------
// The AI checks new wanted posts and chat photos on its own
// ---------------------------------------------------------------------------

/** Opens (or adds to) a case for something the AI flagged without a report. */
async function openScreeningCase(
  tx: Tx,
  target: { targetType: ReportTarget; targetId: string; subjectUserId: string; listingId: string | null; dealId: string | null },
  review: AiReview,
  model: string,
  urgent: boolean,
) {
  const ai = { aiVerdict: review.verdict, aiCategory: review.category, aiReason: review.reason, aiModel: model };
  const [open] = await tx
    .select()
    .from(reportCase)
    .where(and(eq(reportCase.targetType, target.targetType), eq(reportCase.targetId, target.targetId), inArray(reportCase.status, ["new", "escalated"])))
    .for("update");
  let caseId: string;
  if (open) {
    caseId = open.id;
    await tx
      .update(reportCase)
      .set({ ...ai, status: "escalated", urgent: open.urgent || urgent, updatedAt: new Date() })
      .where(eq(reportCase.id, open.id));
  } else {
    const [c] = await tx
      .insert(reportCase)
      .values({ ...target, ...ai, source: "screening", status: "escalated", urgent })
      .returning({ id: reportCase.id });
    caseId = c.id;
  }
  if (urgent) await alertStaff(tx, caseId, review.reason);
  return caseId;
}

/** Checks a new wanted post. Clean posts go on the board; flagged ones wait for staff. */
export async function screenListing(listingId: string) {
  const [l] = await db.select().from(listing).where(eq(listing.id, listingId));
  if (!l || l.screening !== "pending") return;
  const [owner] = await db.select({ name: user.name, joined: user.createdAt }).from(user).where(eq(user.id, l.buyerId));
  const text =
    `A member just posted this wanted listing. Decide whether it breaks Yabe's rules.\n<content>\n${listingText(l)}\n` +
    `Posted by: ${fence(owner?.name)}, member for ${owner ? daysSince(owner.joined) : 0} days\n</content>`;
  const ai = await runAi("listing", l.id, null, text);
  const { flagged, urgent } = screeningOutcome(ai.review);
  await db.transaction(async (tx) => {
    const [now] = await tx.select().from(listing).where(eq(listing.id, listingId)).for("update");
    if (!now || now.screening !== "pending") return;
    if (!flagged || !ai.review || !ai.model) {
      await tx.update(listing).set({ screening: "clear" }).where(eq(listing.id, l.id));
      return;
    }
    // Hold it off the board, unless a seller already took it up in the 2-minute grace period.
    await tx.update(listing).set({ screening: now.status === "open" ? "held" : "clear" }).where(eq(listing.id, l.id));
    await openScreeningCase(
      tx,
      { targetType: "listing", targetId: l.id, subjectUserId: l.buyerId, listingId: l.id, dealId: null },
      ai.review,
      ai.model,
      urgent,
    );
  });
}

/** Checks a photo sent in a deal chat. A flagged photo opens a case; the chat carries on. */
export async function screenPhoto(messageId: string) {
  const [m] = await db
    .select({ m: message, title: listing.title, listingId: deal.listingId })
    .from(message)
    .innerJoin(deal, eq(deal.id, message.dealId))
    .innerJoin(listing, eq(listing.id, deal.listingId))
    .where(eq(message.id, messageId));
  if (!m?.m.photoKey || !m.m.senderId) return;
  const image = await photoInput(m.m.photoKey);
  if (!image) return;
  const text =
    `A member sent this photo in a private deal chat about the wanted post "${fence(m.title)}". ` +
    `Decide whether the photo shows a banned item or anything else against Yabe's rules. Ordinary product photos are fine.`;
  const ai = await runAi("photo", messageId, null, text, image);
  const { flagged, urgent } = screeningOutcome(ai.review);
  if (!flagged || !ai.review || !ai.model) return;
  const review = ai.review;
  const model = ai.model;
  await db.transaction((tx) =>
    openScreeningCase(
      tx,
      { targetType: "message", targetId: messageId, subjectUserId: m.m.senderId!, listingId: m.listingId, dealId: m.m.dealId },
      review,
      model,
      urgent,
    ),
  );
}

/** Posts the AI never got to (it crashed or timed out) are cleared so they don't stay pending. */
export async function clearStalePending() {
  await db
    .update(listing)
    .set({ screening: "clear" })
    .where(and(eq(listing.screening, "pending"), sql`${listing.createdAt} < now() - interval '10 minutes'`));
}

// ---------------------------------------------------------------------------
// Staff
// ---------------------------------------------------------------------------

export type CaseRow = {
  id: string;
  targetType: ReportTarget;
  source: string;
  status: string;
  urgent: boolean;
  aiVerdict: string | null;
  aiReason: string | null;
  decision: string | null;
  dismissedByAi: boolean;
  createdAt: Date;
  decidedAt: Date | null;
  subjectName: string | null;
  label: string;
  reports: number;
};

async function caseRows(where: ReturnType<typeof and>, order: "oldest" | "newest", limit = 100): Promise<CaseRow[]> {
  const rows = await db
    .select({
      c: reportCase,
      subjectName: user.name,
      listingTitle: listing.title,
      reports: sql<number>`(select count(*)::int from ${report} where ${report.caseId} = ${reportCase.id})`,
    })
    .from(reportCase)
    .leftJoin(user, eq(user.id, reportCase.subjectUserId))
    .leftJoin(listing, eq(listing.id, reportCase.listingId))
    .where(where)
    .orderBy(order === "oldest" ? asc(reportCase.createdAt) : desc(sql`coalesce(${reportCase.decidedAt}, ${reportCase.updatedAt})`))
    .limit(limit);
  return rows.map(({ c, subjectName, listingTitle, reports }) => ({
    id: c.id,
    targetType: c.targetType,
    source: c.source,
    status: c.status,
    urgent: c.urgent,
    aiVerdict: c.aiVerdict,
    aiReason: c.aiReason,
    decision: c.decision,
    dismissedByAi: c.dismissedByAi,
    createdAt: c.createdAt,
    decidedAt: c.decidedAt,
    subjectName,
    label:
      c.targetType === "listing"
        ? `Wanted post: ${listingTitle ?? "(deleted)"}`
        : c.targetType === "member"
          ? `Member: ${subjectName ?? "(deleted)"}`
          : `Chat message from ${subjectName ?? "a member"}${listingTitle ? ` (${listingTitle})` : ""}`,
    reports,
  }));
}

/** The staff queue: urgent first, then the rest by age; then what the AI closed and what staff decided lately. */
export async function listCases() {
  const [waiting, aiClosed, decided] = await Promise.all([
    caseRows(inArray(reportCase.status, ["new", "escalated"]), "oldest", 500),
    caseRows(and(eq(reportCase.dismissedByAi, true), eq(reportCase.status, "dismissed")), "newest", 50),
    caseRows(and(isNotNull(reportCase.decidedById)), "newest", 50),
  ]);
  const rank = (r: CaseRow) => (r.urgent ? 0 : r.status === "escalated" ? 1 : 2);
  waiting.sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime());
  return { waiting, aiClosed, decided };
}

/** Everything staff need for one case. */
export async function getCase(caseId: string) {
  if (!isUuid(caseId)) return null;
  const [c] = await db.select().from(reportCase).where(eq(reportCase.id, caseId));
  if (!c) return null;
  const [reports, subject, l, m, log] = await Promise.all([
    db
      .select({ r: report, reporterName: user.name, reporterJoined: user.createdAt })
      .from(report)
      .innerJoin(user, eq(user.id, report.reporterId))
      .where(eq(report.caseId, caseId))
      .orderBy(asc(report.createdAt)),
    c.subjectUserId
      ? db.select({ id: user.id, name: user.name, email: user.email, suspendedAt: user.suspendedAt, createdAt: user.createdAt }).from(user).where(eq(user.id, c.subjectUserId))
      : Promise.resolve([]),
    c.listingId ? db.select().from(listing).where(eq(listing.id, c.listingId)) : Promise.resolve([]),
    c.targetType === "message"
      ? db.select({ id: message.id, body: message.body, hasPhoto: isNotNull(message.photoKey), createdAt: message.createdAt }).from(message).where(eq(message.id, c.targetId))
      : Promise.resolve([]),
    db.select({ l: staffLog, staffName: user.name }).from(staffLog).leftJoin(user, eq(user.id, staffLog.staffId)).where(eq(staffLog.caseId, caseId)).orderBy(asc(staffLog.createdAt)),
  ]);
  const reporterRecords = await Promise.all(reports.map((r) => reporterRecord(r.r.reporterId)));
  return {
    case: c,
    reports: reports.map((r, i) => ({ ...r.r, reporterName: r.reporterName, record: reporterRecords[i] })),
    subject: subject[0] ?? null,
    listing: l[0] ?? null,
    message: m[0] ?? null,
    log,
  };
}

/** Locks an undecided case for a staff decision. Staff can't decide cases about themselves. */
async function lockOpenCase(tx: Tx, staffId: string, caseId: string) {
  if (!isUuid(caseId)) throw new DealError("Case not found.");
  const [c] = await tx.select().from(reportCase).where(eq(reportCase.id, caseId)).for("update");
  if (!c) throw new DealError("Case not found.");
  if (c.subjectUserId === staffId) throw new DealError("This case is about you. Another staff member has to decide it.");
  if (c.status !== "new" && c.status !== "escalated") throw new DealError("This case is already closed. Reopen it first.");
  return c;
}

async function closeCase(tx: Tx, staffId: string, caseId: string, status: "dismissed" | "actioned", decision: string, note: string | null, memberId: string | null) {
  const now = new Date();
  await tx
    .update(reportCase)
    .set({ status, decision, decisionNote: note, decidedById: staffId, decidedAt: now, updatedAt: now })
    .where(eq(reportCase.id, caseId));
  await tx.insert(staffLog).values({ staffId, action: `case_${decision}`, detail: note ?? decision, memberId, caseId });
}

/** No action needed. A held post goes on the board. */
export async function dismissCase(staffId: string, caseId: string, note: string) {
  await db.transaction(async (tx) => {
    const c = await lockOpenCase(tx, staffId, caseId);
    if (c.listingId && c.targetType === "listing") {
      await tx.update(listing).set({ screening: "clear" }).where(and(eq(listing.id, c.listingId), eq(listing.screening, "held")));
    }
    await closeCase(tx, staffId, caseId, "dismissed", "dismissed", note, c.subjectUserId);
  });
}

/** Puts a closed case back in the queue (for example the AI dismissed it wrongly). */
export async function reopenCase(staffId: string, caseId: string) {
  await db.transaction(async (tx) => {
    if (!isUuid(caseId)) throw new DealError("Case not found.");
    const [c] = await tx.select().from(reportCase).where(eq(reportCase.id, caseId)).for("update");
    if (!c) throw new DealError("Case not found.");
    if (c.status === "new" || c.status === "escalated") return;
    const [other] = await tx
      .select({ id: reportCase.id })
      .from(reportCase)
      .where(and(eq(reportCase.targetType, c.targetType), eq(reportCase.targetId, c.targetId), inArray(reportCase.status, ["new", "escalated"])));
    if (other) throw new DealError("There's already an open case about this. Work on that one.");
    const now = new Date();
    await tx
      .update(reportCase)
      .set({ status: "escalated", reopenedAt: now, decision: null, decisionNote: null, decidedById: null, decidedAt: null, updatedAt: now })
      .where(eq(reportCase.id, caseId));
    await tx.insert(staffLog).values({ staffId, action: "case_reopened", detail: "Reopened", memberId: c.subjectUserId, caseId });
  });
}

/** Takes the reported (or related) wanted post off the board and emails its buyer why. */
export async function removeCaseListing(staffId: string, caseId: string, reason: string) {
  const [c] = await db.select().from(reportCase).where(eq(reportCase.id, caseId));
  if (!c?.listingId) throw new DealError("This case has no wanted post to remove.");
  await db.transaction((tx) => lockOpenCase(tx, staffId, caseId));
  await removeListing(c.listingId, reason);
  await db.transaction(async (tx) => {
    await lockOpenCase(tx, staffId, caseId);
    await closeCase(tx, staffId, caseId, "actioned", "removed", reason, c.subjectUserId);
  });
}

/** Emails the member a warning from staff. */
export async function warnCaseMember(staffId: string, caseId: string, text: string) {
  await db.transaction(async (tx) => {
    const c = await lockOpenCase(tx, staffId, caseId);
    if (!c.subjectUserId) throw new DealError("This case isn't about a member.");
    const [u] = await tx.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, c.subjectUserId));
    await queueEmail(tx, {
      to: u.email,
      subject: "A warning from Yabe staff",
      body: `Hi ${u.name},\n\n${text}\n\nPlease keep to Yabe's rules. If it happens again we may suspend your account.`,
      link: { href: "/terms", label: "Read Yabe's rules" },
    });
    await closeCase(tx, staffId, caseId, "actioned", "warned", text, c.subjectUserId);
  });
}

/** Suspends the member the case is about (signs them out, takes their open posts down). */
export async function suspendCaseMember(staffId: string, caseId: string, note: string) {
  const [c] = await db.select().from(reportCase).where(eq(reportCase.id, caseId));
  if (!c?.subjectUserId) throw new DealError("This case isn't about a member.");
  await db.transaction((tx) => lockOpenCase(tx, staffId, caseId));
  await suspendMember(staffId, c.subjectUserId);
  await db.transaction(async (tx) => {
    await lockOpenCase(tx, staffId, caseId);
    await closeCase(tx, staffId, caseId, "actioned", "suspended", note, c.subjectUserId);
  });
}

/** Reports against a member and reports they filed, for their staff page. */
export async function memberReportHistory(memberId: string) {
  const [against, filed] = await Promise.all([
    caseRows(eq(reportCase.subjectUserId, memberId), "newest", 50),
    reporterRecord(memberId),
  ]);
  const [{ total }] = await db.select({ total: count() }).from(report).where(eq(report.reporterId, memberId));
  return { against, filed: { total, upheld: filed.upheld, dismissed: filed.dismissed } };
}

// ---------------------------------------------------------------------------
// Dashboard numbers
// ---------------------------------------------------------------------------

export type PeriodNumbers = {
  reports: number;
  aiDismissed: number;
  aiEscalated: number;
  actioned: number;
  postsHeld: number;
  aiChecks: number;
  aiCostUsd: number;
  overrides: number;
};

async function numbersSince(since: Date): Promise<PeriodNumbers> {
  const [[r], [cases], [held], [checks], [actioned], [overrides]] = await Promise.all([
    db.select({ n: count() }).from(report).where(gte(report.createdAt, since)),
    db
      .select({
        aiDismissed: sql<number>`count(*) filter (where ${reportCase.dismissedByAi})::int`,
        aiEscalated: sql<number>`count(*) filter (where ${reportCase.aiVerdict} in ('violation', 'possible'))::int`,
      })
      .from(reportCase)
      .where(gte(reportCase.createdAt, since)),
    db
      .select({ n: count() })
      .from(reportCase)
      .where(and(gte(reportCase.createdAt, since), eq(reportCase.source, "screening"), eq(reportCase.targetType, "listing"))),
    db.select({ n: count(), cost: sum(aiCheck.costUsd) }).from(aiCheck).where(gte(aiCheck.createdAt, since)),
    db.select({ n: count() }).from(reportCase).where(and(eq(reportCase.status, "actioned"), gte(reportCase.decidedAt, since))),
    // Staff disagreed with the AI: reopened something it closed, or dismissed something it flagged.
    db
      .select({ n: count() })
      .from(reportCase)
      .where(
        and(
          gte(reportCase.updatedAt, since),
          or(
            and(eq(reportCase.dismissedByAi, true), isNotNull(reportCase.reopenedAt)),
            and(inArray(reportCase.aiVerdict, ["violation", "possible"]), eq(reportCase.decision, "dismissed"), isNotNull(reportCase.decidedById)),
          ),
        ),
      ),
  ]);
  return {
    reports: r.n,
    aiDismissed: cases.aiDismissed,
    aiEscalated: cases.aiEscalated,
    actioned: actioned.n,
    postsHeld: held.n,
    aiChecks: checks.n,
    aiCostUsd: Number(checks.cost ?? 0),
    overrides: overrides.n,
  };
}

export async function moderationNumbers() {
  const p = periodStarts();
  const [today, week, month, [waiting], reasons, ai] = await Promise.all([
    numbersSince(p.today),
    numbersSince(p.week),
    numbersSince(p.month),
    db
      .select({ n: count(), oldest: sql<Date | null>`min(${reportCase.createdAt})` })
      .from(reportCase)
      .where(inArray(reportCase.status, ["new", "escalated"])),
    db
      .select({ reason: report.reason, n: count(), people: countDistinct(report.reporterId) })
      .from(report)
      .where(gte(report.createdAt, p.month))
      .groupBy(report.reason)
      .orderBy(desc(count())),
    aiStatus(),
  ]);
  return {
    today,
    week,
    month,
    waiting: waiting.n,
    oldestWaitingHours: waiting.oldest ? (Date.now() - new Date(waiting.oldest).getTime()) / 3_600_000 : null,
    reasons: reasons.map((r) => ({ label: REPORT_REASONS[r.reason as ReportReason] ?? r.reason, n: r.n })),
    ai,
  };
}

