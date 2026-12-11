/**
 * Fundamental / Management / Valuation section inventory — ids, labels, and
 * point bands match Screener-backed portfolio-review scoring.
 *
 *   npx tsx test/portfolio-eval-sections.test.ts
 */
import assert from "node:assert/strict";
import { FUND, MGMT, RATING, VALN } from "../src/lib/portfolio-review";

/** Fundamental checklist (max 6) — Screener annual / P&L / BS. */
const FUNDAMENTAL = [
  { id: "bv", label: "Book Value Growth" },
  { id: "sales", label: "Sales Growth" },
  { id: "roce", label: "ROCE" },
  { id: "icr", label: "Interest Coverage Ratio" },
  { id: "capex", label: "Capex (Net Block)" },
  { id: "turnover", label: "Quality Turnover" },
] as const;

/** Management checklist (max 5) — Screener shareholding. */
const MANAGEMENT = [
  { id: "holders", label: "Shareholder Variation" },
  { id: "pledge", label: "Pledged Percentage" },
  { id: "investor", label: "Holding Investor" },
  { id: "prom3y", label: "Change in Promoter Holding (3 Years)" },
  { id: "promq", label: "Change in Promoter Holding (Quarterly)" },
] as const;

/**
 * Valuation checklist (−4…+6) — Screener peer-industry leaf + price maths.
 * Drawer labels only (reference “Valuation Parameters” checklist).
 */
const VALUATION = [
  { id: "pb", label: "P/B peer valuation" },
  { id: "ps", label: "P/S peer valuation" },
  { id: "pcf", label: "P/CF valuation" },
  { id: "graham", label: "Graham analysis" },
  { id: "iv", label: "Intrinsic value analysis" },
  { id: "cash", label: "Cash Rich Rating" },
] as const;

/** Reference drawers use signed points (HDFC 2026-11-28): ICR/turnover −1, prom3y −2, cash −1. */
const SIGNED_POINT_EXAMPLES = [
  { id: "icr", points: -1 },
  { id: "turnover", points: -1 },
  { id: "prom3y", points: -2 },
  { id: "cash", points: -1 },
] as const;

assert.equal(FUNDAMENTAL.length, 6);
assert.equal(MANAGEMENT.length, 5);
assert.equal(VALUATION.length, 6);

assert.equal(FUND.cagr, 10);
assert.equal(FUND.roce, 10);
assert.equal(FUND.icr, 5);
assert.equal(FUND.capexX, 2);
assert.equal(FUND.otherIncomeMax, 10);

assert.equal(MGMT.pledgeMax, 0);
assert.equal(MGMT.institutionalMin, 1);

assert.equal(VALN.peerMin, 3);
assert.equal(VALN.expensive, 2);
assert.equal(VALN.growthCap, 20);

assert.equal(RATING.excellent, 13);
assert.equal(RATING.good, 9);
assert.equal(RATING.average, 5);

const fundIds = new Set(FUNDAMENTAL.map((c) => c.id));
const mgmtIds = new Set(MANAGEMENT.map((c) => c.id));
const valIds = new Set(VALUATION.map((c) => c.id));
assert.equal(fundIds.size, 6);
assert.equal(mgmtIds.size, 5);
assert.equal(valIds.size, 6);

// Quality max = F(6) + M(5); total max 18 (quality 11 + valuation up to +7).
assert.equal(FUNDAMENTAL.length + MANAGEMENT.length, 11);

for (const ex of SIGNED_POINT_EXAMPLES) {
  assert.ok(ex.points < 0, `${ex.id} reference point is negative`);
  assert.ok(
    fundIds.has(ex.id) || mgmtIds.has(ex.id) || valIds.has(ex.id),
    `${ex.id} must be a known checklist id`,
  );
}

console.log(
  `ok · fundamental ${FUNDAMENTAL.length} · management ${MANAGEMENT.length} · valuation ${VALUATION.length} · rating Excellent≥${RATING.excellent} Good≥${RATING.good}`,
);
