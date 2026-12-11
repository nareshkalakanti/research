/**
 * Verify ceiling scores: Fundamental 6 · Management 5 · Valuation 7 · Total 18
 * (the reference snapshot's 5 valuation checks, plus P/CF +1 added 11 Dec 2026).
 * Uses the same aggregation path as the Stock Evaluation table / drawers.
 *
 *   npx tsx test/portfolio-eval-max-score.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  RATING,
  rowFromScores,
  type FundCheck,
} from "../src/lib/portfolio-review";

const gold = JSON.parse(
  readFileSync(join(__dirname, "portfolio-review/eval-table.gold.json"), "utf8"),
) as {
  snapshots: Array<{
    id: string;
    rows: Array<{
      t: string;
      fundamental: number;
      management: number;
      quality: number;
      valuation: number;
      total: number;
      rating: string;
      fundamental_checks?: Array<{ id: string; label: string; points: number }>;
      management_checks?: Array<{ id: string; label: string; points: number }>;
      valuation_checks?: Array<{ id: string; label: string; points: number }>;
    }>;
  }>;
};

const maxSnap = gold.snapshots.find((s) => s.id === "max-score-17");
assert.ok(maxSnap, "max-score-17 snapshot missing from eval-table.gold.json");
const maxRow = maxSnap!.rows[0]!;
assert.equal(maxRow.fundamental, 6);
assert.equal(maxRow.management, 5);
assert.equal(maxRow.valuation, 6);
assert.equal(maxRow.quality, 11);
assert.equal(maxRow.total, 17);
assert.equal(maxRow.rating, "Excellent");

function toChecks(
  items: Array<{ id: string; label: string; points: number }>,
): FundCheck[] {
  return items.map((c) => ({
    id: c.id,
    label: c.label,
    rule: "gold",
    value: String(c.points),
    points: c.points,
  }));
}

const fund = toChecks(maxRow.fundamental_checks!);
const mgmt = toChecks(maxRow.management_checks!);
const valn = toChecks(maxRow.valuation_checks!);

assert.equal(fund.length, 6);
assert.equal(mgmt.length, 5);
assert.equal(valn.length, 5);
assert.ok(fund.every((c) => c.points === 1), "every fundamental check +1");
assert.ok(mgmt.every((c) => c.points === 1), "every management check +1");
assert.equal(
  valn.reduce((a, c) => a + (c.points ?? 0), 0),
  6,
  "valuation checks sum to 6 (peers/graham/iv +1 each, cash +2)",
);
assert.equal(valn.find((c) => c.id === "cash")?.points, 2);
// P/CF below its own 5-year median (added after the snapshot): +1, after P/S.
valn.splice(2, 0, { id: "pcf", label: "P/CF valuation", rule: "gold", value: "1", points: 1 });

const row = rowFromScores(
  maxRow.t,
  new Date().toISOString(),
  { t: maxRow.t, name: "Max Score Fixture", market: "NSE", industry: null, mcap: null },
  fund,
  mgmt,
  valn,
);

assert.equal(row.fundamental, 6);
assert.equal(row.management, 5);
assert.equal(row.quality, 11);
assert.equal(row.valuation, 7);
assert.equal(row.total, 18);
assert.equal(row.total_max, 18);
assert.equal(row.rating, "Excellent");
assert.ok(row.total >= RATING.excellent);

// Drawer inventory matches the Stock Evaluation design (same check ids).
assert.deepEqual(
  row.checks.map((c) => c.id),
  ["bv", "sales", "roce", "icr", "capex", "turnover"],
);
assert.deepEqual(
  row.m_checks.map((c) => c.id),
  ["holders", "pledge", "investor", "prom3y", "promq"],
);
assert.deepEqual(
  row.v_checks.map((c) => c.id),
  ["pb", "ps", "pcf", "graham", "iv", "cash"],
);

console.log(
  `ok · F${row.fundamental}/6 · M${row.management}/5 · Q${row.quality}/11 · V${row.valuation} · T${row.total}/18 · ${row.rating}`,
);
