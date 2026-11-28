/**
 * Score pill / drawer bubble tones must match screenshot gold for every
 * Evaluation column: Fundamental · Management · Quality · Valuation · Total ·
 * Final rating. No invented % thresholds — cutoffs come from gold `table_pills`.
 *
 *   npx tsx test/review-score-tone.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  TABLE_PILL_HIGH_AT_LEAST,
  checkBubbleTone,
  finalRatingTone,
  goldBubbleToTone,
  goldPillToTone,
  goldRatingToTone,
  tablePillTone,
} from "../src/lib/review-score-tone";

type Pill = "green" | "gold" | "red";
type Bubble = "green" | "red" | "plain";

const gold = JSON.parse(
  readFileSync(join(__dirname, "portfolio-review/eval-table.gold.json"), "utf8"),
) as {
  snapshots: Array<{
    id: string;
    ui?: {
      table_pill?: {
        high_at_least?: number;
        columns?: string[];
        plain_fraction_columns?: string[];
      };
      drawer_bubble?: { positive: string; zero: string; negative: string };
      quality?: { pill: boolean };
      total?: { pill: boolean };
      rating?: Record<string, "green" | "gold" | "red">;
    };
    rows: Array<{
      t: string;
      fundamental: number;
      management: number;
      valuation: number;
      rating: string;
      table_pills?: { fundamental: Pill; management: Pill; valuation: Pill };
      fundamental_checks?: Array<{ id: string; points: number; bubble?: Bubble }>;
      management_checks?: Array<{ id: string; points: number; bubble?: Bubble }>;
      valuation_checks?: Array<{ id: string; points: number; bubble?: Bubble }>;
    }>;
  }>;
};

let pillCases = 0;
let bubbleCases = 0;
let ratingCases = 0;
const greenScores: number[] = [];
const midScores: number[] = [];

for (const snap of gold.snapshots) {
  if (snap.ui?.quality) assert.equal(snap.ui.quality.pill, false, `${snap.id}: Quality has no pill`);
  if (snap.ui?.total) assert.equal(snap.ui.total.pill, false, `${snap.id}: Total has no pill`);
  if (snap.ui?.table_pill?.plain_fraction_columns) {
    assert.deepEqual(
      snap.ui.table_pill.plain_fraction_columns,
      ["quality", "total"],
      `${snap.id}: plain columns must be quality + total`,
    );
  }
  assert.ok(snap.ui?.table_pill?.high_at_least != null, `${snap.id}: ui.table_pill.high_at_least required`);
  assert.equal(
    snap.ui!.table_pill!.high_at_least,
    TABLE_PILL_HIGH_AT_LEAST,
    `${snap.id}: code HIGH_AT_LEAST must match gold ui.table_pill.high_at_least`,
  );
  assert.ok(snap.ui?.rating?.Excellent === "green", `${snap.id}: Excellent must be green (not amber)`);
  assert.ok(snap.rows.length > 0, `${snap.id}: expected rows`);

  for (const row of snap.rows) {
    assert.ok(row.table_pills, `${snap.id} ${row.t}: table_pills required (incl. Nov 21 gold)`);
    for (const key of ["fundamental", "management", "valuation"] as const) {
      const colour = row.table_pills![key];
      const score = row[key];
      const want = goldPillToTone(colour);
      const got = tablePillTone(score, true);
      assert.equal(
        got,
        want,
        `${snap.id} ${row.t} ${key}=${score}: tone ${got} vs gold ${colour} (${want})`,
      );
      if (colour === "green") greenScores.push(score);
      if (colour === "gold") midScores.push(score);
      pillCases++;
    }
    if (snap.ui?.rating && row.rating in snap.ui.rating) {
      const colour = snap.ui.rating[row.rating]!;
      const family = goldRatingToTone(colour);
      const got = finalRatingTone(row.rating);
      // Excellent uses `top` (teal) — still green family, not mid/amber.
      const gotFamily = got === "top" ? "good" : got;
      assert.equal(
        gotFamily,
        family,
        `${snap.id} ${row.t} rating=${row.rating}: tone family ${got} vs gold ${colour}`,
      );
      if (row.rating === "Excellent") assert.equal(got, "top");
      ratingCases++;
    }
    for (const section of ["fundamental_checks", "management_checks", "valuation_checks"] as const) {
      for (const c of row[section] ?? []) {
        assert.ok(c.bubble, `${snap.id} ${row.t} ${c.id}: bubble required when checklist present`);
        const want = goldBubbleToTone(c.bubble!);
        const got = checkBubbleTone(c.points);
        assert.equal(
          got,
          want,
          `${snap.id} ${row.t} ${c.id} points=${c.points}: bubble ${got} vs gold ${c.bubble}`,
        );
        bubbleCases++;
      }
    }
  }
}

assert.equal(gold.snapshots.length, 7, "expected all eval-table gold snapshots (Nov 21 a/b/c + valiant + zydus + hdfc + …)");
assert.ok(pillCases >= 60, `expected pills across old+new gold (got ${pillCases})`);
assert.ok(bubbleCases > 0, "expected drawer bubble cases from gold");
assert.ok(ratingCases > 0, "expected Final rating colour cases (incl. Excellent)");
assert.ok(
  gold.snapshots.some((s) => s.rows.some((r) => r.rating === "Excellent")),
  "old gold includes Excellent rows",
);
assert.ok(greenScores.length > 0 && midScores.length > 0, "need both green and gold pill samples");

const minGreen = Math.min(...greenScores);
const maxMid = Math.max(...midScores);
assert.equal(
  minGreen,
  TABLE_PILL_HIGH_AT_LEAST,
  `HIGH_AT_LEAST must equal min green score in gold (got minGreen=${minGreen})`,
);
assert.ok(
  maxMid < TABLE_PILL_HIGH_AT_LEAST,
  `gold mid scores must stay below HIGH_AT_LEAST (maxMid=${maxMid})`,
);

console.log(
  `ok · ${pillCases} F/M/V pills · ${bubbleCases} bubbles · ${ratingCases} ratings · high_at_least=${TABLE_PILL_HIGH_AT_LEAST}`,
);
