// The rules for reports and AI screening, kept free of the database so they're easy to test.
// The AI only ever sorts. Removing, warning and suspending are always done by a person.

import { ALWAYS_ESCALATE_REPORTERS, SCREENING_GRACE_MS } from "./rules";

/** What staff pick in the AI switch. */
export type AiMode = "opus" | "haiku" | "off";
export const AI_MODES: AiMode[] = ["opus", "haiku", "off"];

export const AI_MODEL: Record<Exclude<AiMode, "off">, string> = {
  opus: "claude-opus-5-5",
  haiku: "claude-haiku-5-5",
};

export const AI_MODE_LABEL: Record<AiMode, string> = {
  opus: "Opus 5.5 (best judgment)",
  haiku: "Haiku 5.5 (cheaper)",
  off: "Off (everything goes to staff)",
};

/** Anthropic's list prices, US dollars per million tokens (Dec 2026). Thinking counts as output. */
const PRICE_PER_MTOK: Record<string, { input: number; output: number }> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

export type Usage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};

/** What one AI call cost, in dollars. Cache writes bill at 1.25x input, cache reads at 0.1x. */
export function costOf(model: string, u: Usage): number {
  const p = PRICE_PER_MTOK[model] ?? PRICE_PER_MTOK["claude-opus-5-5"];
  const dollars =
    (u.input_tokens * p.input +
      (u.cache_creation_input_tokens ?? 0) * p.input * 1.25 +
      (u.cache_read_input_tokens ?? 0) * p.input * 0.1 +
      u.output_tokens * p.output) /
    1_000_000;
  return Math.round(dollars * 1_000_000) / 1_000_000;
}

/**
 * The mode actually used, after the monthly budget cap: at 80% of the cap the AI
 * drops to Haiku, and at 100% it turns off until next month.
 */
export function effectiveMode(chosen: AiMode, budgetUsd: number | null, spentThisMonthUsd: number): AiMode {
  if (chosen === "off") return "off";
  if (budgetUsd !== null && budgetUsd > 0) {
    if (spentThisMonthUsd >= budgetUsd) return "off";
    if (spentThisMonthUsd >= budgetUsd * 0.8) return "haiku";
  }
  return chosen;
}

/** The AI's answer. */
export type AiVerdict = "violation" | "possible" | "fine" | "abusive_report";
export type AiReview = {
  verdict: AiVerdict;
  /** Which rule, e.g. weapons, drugs, scam, child_safety, or none. */
  category: string;
  urgent: boolean;
  /** One plain sentence for staff. */
  reason: string;
};

/** Things staff must see first, whatever the AI's confidence. */
const ALWAYS_URGENT = new Set(["child_safety", "weapons", "threats"]);

export type CaseOutcome = { status: "new" | "escalated" | "dismissed"; urgent: boolean; dismissedByAi: boolean };

/**
 * What happens to a reported case once the AI has looked (or couldn't).
 * - No AI answer (switched off, failed, refused): staff sort it.
 * - violation or possible: staff queue, violations urgent.
 * - fine or abusive report: closed by the AI, unless several different people reported it.
 */
export function reportOutcome(review: AiReview | null, distinctReporters: number): CaseOutcome {
  if (!review) return { status: "new", urgent: false, dismissedByAi: false };
  const urgent = review.verdict === "violation" || review.urgent || ALWAYS_URGENT.has(review.category);
  if (review.verdict === "violation" || review.verdict === "possible") {
    return { status: "escalated", urgent, dismissedByAi: false };
  }
  if (distinctReporters >= ALWAYS_ESCALATE_REPORTERS || ALWAYS_URGENT.has(review.category)) {
    return { status: "escalated", urgent: ALWAYS_URGENT.has(review.category), dismissedByAi: false };
  }
  return { status: "dismissed", urgent: false, dismissedByAi: true };
}

/**
 * What happens to a new wanted post or chat photo the AI checked on its own.
 * Anything flagged opens a case for staff. A flagged post is also held off the board.
 */
export function screeningOutcome(review: AiReview | null): { flagged: boolean; urgent: boolean } {
  if (!review || review.verdict === "fine" || review.verdict === "abusive_report") {
    return { flagged: false, urgent: false };
  }
  return {
    flagged: true,
    urgent: review.verdict === "violation" || review.urgent || ALWAYS_URGENT.has(review.category),
  };
}

/** Whether a wanted post shows on the board and can be accepted. */
export function listingVisible(l: { screening: string; createdAt: Date }, now = new Date()) {
  if (l.screening === "held") return false;
  if (l.screening === "pending") return now.getTime() - l.createdAt.getTime() >= SCREENING_GRACE_MS;
  return true;
}
