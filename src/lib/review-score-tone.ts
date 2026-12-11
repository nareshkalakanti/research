/**
 * Stock Evaluation table colours — only from screenshot gold
 * (`test/portfolio-review/eval-table.gold.json` → `ui.table_pill` /
 * `ui.drawer_bubble` / per-row `table_pills` / check `bubble`).
 *
 * Columns: Fundamental · Management · Quality · Valuation · Total · Final rating
 *   F / M / V → coloured number pills (no /max)
 *   Quality → plain `n / 11` · Total → plain `n / 18` · rating → coloured text
 *
 * Pill cut (`TABLE_PILL_HIGH_AT_LEAST`) is the smallest score that is green in
 * every gold `table_pills` row (validated by test/review-score-tone.test.ts).
 */

export type TablePillTone = "good" | "mid" | "bad" | "na";
export type CheckBubbleTone = "yes" | "neg" | "no" | "na";

/** Gold `ui.table_pill.high_at_least` — green from this score up; 0…high-1 gold; <0 red. */
export const TABLE_PILL_HIGH_AT_LEAST = 3;

/** Tone for Fundamental / Management / Valuation table pills. */
export function tablePillTone(score: number | null | undefined, hasData: boolean): TablePillTone {
  if (!hasData || score == null || !Number.isFinite(score)) return "na";
  if (score < 0) return "bad";
  if (score >= TABLE_PILL_HIGH_AT_LEAST) return "good";
  return "mid";
}

/** Tone for one checklist point in the drawer. */
export function checkBubbleTone(points: number | null | undefined): CheckBubbleTone {
  if (points == null || !Number.isFinite(points)) return "na";
  if (points > 0) return "yes";
  if (points < 0) return "neg";
  return "no";
}

/** Map gold `table_pills` colour names → CSS tone classes. */
export function goldPillToTone(colour: "green" | "gold" | "red"): Exclude<TablePillTone, "na"> {
  return colour === "green" ? "good" : colour === "red" ? "bad" : "mid";
}

/** Map gold drawer `bubble` → CSS point classes. */
export function goldBubbleToTone(bubble: "green" | "red" | "plain"): CheckBubbleTone {
  return bubble === "green" ? "yes" : bubble === "red" ? "neg" : "no";
}

export type FinalRatingTone = "top" | "good" | "mid" | "bad" | "na";

/**
 * Final rating text colour — from gold `ui.rating`
 * (Excellent/Good → green · Average → gold · Poor → red).
 * Excellent uses `top` (teal) so it stays in the green family, not amber.
 */
export function finalRatingTone(
  rating: "Excellent" | "Good" | "Average" | "Poor" | "Incomplete" | "No data" | string,
): FinalRatingTone {
  if (rating === "Excellent") return "top";
  if (rating === "Good") return "good";
  if (rating === "Average") return "mid";
  if (rating === "Poor") return "bad";
  return "na";
}

/** Map gold `ui.rating` colour name → CSS tone (Excellent shares green with Good). */
export function goldRatingToTone(colour: "green" | "gold" | "red"): Exclude<FinalRatingTone, "na" | "top"> {
  return colour === "green" ? "good" : colour === "red" ? "bad" : "mid";
}
