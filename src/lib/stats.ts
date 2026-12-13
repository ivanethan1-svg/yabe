// How staff pages show counts and rates. No database, so it's tested on its own.

/** Under this many deals (or posts) a percentage swings wildly, so pages show "2 of 8" instead. */
export const MIN_FOR_RATE = 20;

/**
 * A share staff can trust: a dash with nothing to divide by, the plain count ("2 of 8") while
 * the group is too small for a percentage to mean much, then a percentage. Whole percents
 * until there are 200 or more, where a decimal starts to carry real information.
 */
export function share(part: number, whole: number) {
  if (whole <= 0) return "–";
  if (whole < MIN_FOR_RATE) return `${part} of ${whole}`;
  const pct = (part / whole) * 100;
  return `${whole >= 200 ? pct.toFixed(1) : Math.round(pct)}%`;
}

/** True once `share` shows a percentage for a group this size. */
export const isRate = (whole: number) => whole >= MIN_FOR_RATE;

/**
 * How a count moved against the period before: "+3", "−2", "same", or "–" when both are zero.
 * A percentage is added only when the earlier number is 10 or more; from a smaller base it misleads.
 */
export function change(now: number, before: number, fmt: (n: number) => string = String) {
  if (now === 0 && before === 0) return "–";
  const diff = now - before;
  if (diff === 0) return "same";
  const sign = diff > 0 ? "+" : "−";
  const pct = before >= 10 ? ` (${sign}${Math.round((Math.abs(diff) / before) * 100)}%)` : "";
  return `${sign}${fmt(Math.abs(diff))}${pct}`;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}
