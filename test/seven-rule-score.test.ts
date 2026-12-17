/**
 *   npx tsx test/seven-rule-score.test.ts
 */
import assert from "node:assert/strict";
import {
  normalizeRoceRoePct,
  sevenRuleFromPanel,
  sevenRuleRatingFromPassed,
  sevenRuleScore,
} from "../src/lib/seven-rule-score";
import { buildQuarterPanel, type QuarterPoint } from "../src/lib/quarter-panel";

assert.equal(normalizeRoceRoePct(0.215), 21.5);
assert.equal(normalizeRoceRoePct(21.5), 21.5);
assert.equal(normalizeRoceRoePct(0.14), 14);
assert.equal(normalizeRoceRoePct(14), 14);

assert.equal(sevenRuleRatingFromPassed(7).ratingLabel, "Strong Buy");
assert.equal(sevenRuleRatingFromPassed(6).ratingLabel, "Buy");
assert.equal(sevenRuleRatingFromPassed(5).ratingLabel, "Deep Dive");
assert.equal(sevenRuleRatingFromPassed(4).ratingLabel, "NO");
assert.equal(sevenRuleRatingFromPassed(0).ratingLabel, "NO");
assert.equal(sevenRuleRatingFromPassed(4).rating, "no");
assert.equal(roundCheck(4), 5.71);
assert.equal(roundCheck(5), 7.14);
assert.equal(roundCheck(6), 8.57);
assert.equal(roundCheck(7), 10);

function roundCheck(passed: number): number {
  return Math.round((passed / 7) * 1000) / 100;
}

const allPass = sevenRuleScore({
  roce: 0.2,
  roe: 0.2,
  sales: [100, 120, 140],
  profit: [10, 12, 15],
  opm: [10, 11, 12],
  labels: ["Mar 2023", "Jun 2023", "Mar 2024"],
  order: "newest-last",
});
assert.equal(allPass.passed, 7);
assert.equal(allPass.score, 10);
assert.equal(allPass.rating, "strong_buy");
assert.equal(allPass.ratingLabel, "Strong Buy");
assert.equal(allPass.provisional, false);

const sixOfSeven = sevenRuleScore({
  roce: 0.14,
  roe: 0.18,
  sales: [100, 110, 125],
  profit: [10, 11, 13],
  opm: [12, 13, 15],
  labels: ["Mar 2023", "Jun 2023", "Mar 2024"],
  order: "newest-last",
});
assert.equal(sixOfSeven.passed, 6);
assert.equal(sixOfSeven.score, 8.57);
assert.equal(sixOfSeven.rating, "buy");
assert.equal(sixOfSeven.provisional, false);

const fivePass = sevenRuleScore({
  roce: 0.1, // fail
  roe: 0.2,
  sales: [100, 110, 111], // QoQ fail (~0.9%), YoY pass
  profit: [10, 11, 13],
  opm: [12, 13, 15],
  labels: ["Mar 2023", "Jun 2023", "Mar 2024"],
  order: "newest-last",
});
assert.equal(fivePass.passed, 5);
assert.equal(fivePass.score, 7.14);
assert.equal(fivePass.rating, "deep_dive");
assert.equal(fivePass.ratingLabel, "Deep Dive");

const fourPass = sevenRuleScore({
  roce: 0.1, // fail
  roe: 0.1, // fail
  sales: [100, 110, 111], // QoQ fail, YoY pass
  profit: [10, 11, 13],
  opm: [12, 13, 15],
  labels: ["Mar 2023", "Jun 2023", "Mar 2024"],
  order: "newest-last",
});
assert.equal(fourPass.passed, 4);
assert.equal(fourPass.score, 5.71);
assert.equal(fourPass.rating, "no");
assert.equal(fourPass.ratingLabel, "NO");

const unknownGrowth = sevenRuleScore({
  roce: 0.2,
  roe: 0.2,
  sales: [100, 0, 120],
  profit: [10, -5, 12],
  opm: [10, 11],
  order: "newest-last",
});
assert.ok(unknownGrowth.rules.some((r) => r.verdict === "unknown"));
assert.equal(unknownGrowth.provisional, true);
assert.ok(unknownGrowth.rating);
assert.ok(unknownGrowth.ratingLabel);

const lossPrior = sevenRuleScore({
  roce: 0.2,
  roe: 0.2,
  sales: [100, 120],
  profit: [-5, 10],
  opm: [10, 12],
  order: "newest-last",
});
const pq = lossPrior.rules.find((r) => r.id === "profit_qoq");
assert.equal(pq?.verdict, "unknown");
assert.equal(lossPrior.provisional, true);
assert.ok(lossPrior.ratingLabel);

const oldestLastBaseline = sevenRuleScore({
  roce: 0.16,
  roe: 0.16,
  sales: [100, 110, 125],
  profit: [10, 11, 13],
  opm: [13, 14, 15],
  labels: ["Mar 2023", "Jun 2023", "Mar 2024"],
  order: "newest-last",
});
const newestFirst = sevenRuleScore({
  roce: 0.16,
  roe: 0.16,
  sales: [125, 110, 100],
  profit: [13, 11, 10],
  opm: [15, 14, 13],
  labels: ["Mar 2024", "Jun 2023", "Mar 2023"],
  dates: ["2024-03-31", "2023-06-30", "2023-03-31"],
});
assert.equal(newestFirst.passed, oldestLastBaseline.passed);
assert.equal(newestFirst.score, oldestLastBaseline.score);

const quarters: QuarterPoint[] = [
  { date: "2023-03-31", revenue: 100, netIncome: 10, eps: 1, ebit: 20 },
  { date: "2023-06-30", revenue: 110, netIncome: 11, eps: 1.1, ebit: 22 },
  { date: "2023-09-30", revenue: 120, netIncome: 12, eps: 1.2, ebit: 24 },
  { date: "2024-03-31", revenue: 115, netIncome: 11, eps: 1.1, ebit: 23 },
  { date: "2024-06-30", revenue: 130, netIncome: 14, eps: 1.4, ebit: 28 },
];
const panel = buildQuarterPanel(quarters);
assert.ok(panel);
const fromPanel = sevenRuleFromPanel(panel, { roce: 0.2, roe: 0.2 });
assert.ok(fromPanel);
assert.ok(fromPanel!.passed >= 1);

// Percent-point inputs (Napkin simple) must match ratio inputs — no 2150% display.
const asRatio = sevenRuleScore({
  roce: 0.215,
  roe: 0.191,
  sales: [100, 110, 125],
  profit: [10, 11, 13],
  opm: [13, 14, 15],
  labels: ["Mar 2023", "Jun 2023", "Mar 2024"],
  order: "newest-last",
});
const asPct = sevenRuleScore({
  roce: 21.5,
  roe: 19.1,
  sales: [100, 110, 125],
  profit: [10, 11, 13],
  opm: [13, 14, 15],
  labels: ["Mar 2023", "Jun 2023", "Mar 2024"],
  order: "newest-last",
});
assert.equal(asPct.passed, asRatio.passed);
assert.equal(asPct.rules.find((r) => r.id === "roce")?.value, "21.5%");
assert.equal(asRatio.rules.find((r) => r.id === "roce")?.value, "21.5%");
assert.equal(asPct.rules.find((r) => r.id === "roe")?.value, "19.1%");
// 14% fails whether passed as ratio or percent.
const failPct = sevenRuleScore({
  roce: 14,
  roe: 14,
  sales: [100, 120, 140],
  profit: [10, 12, 15],
  opm: [10, 11, 12],
  labels: ["Mar 2023", "Jun 2023", "Mar 2024"],
  order: "newest-last",
});
assert.equal(failPct.rules.find((r) => r.id === "roce")?.verdict, "fail");
assert.equal(failPct.rules.find((r) => r.id === "roe")?.verdict, "fail");
assert.equal(failPct.passed, 5);

// The user's sheet example: ROCE 9.90, ROE 7.00, QoQ sales 1.56, QoQ profit −18.9,
// Qtr sales var 24.0, Qtr profit var 163, OPM 9.47 vs 9.93 → 3 of 7 → NO.
const sheet = sevenRuleScore({
  roce: 9.9,
  roe: 7,
  sales: [100, 122.1, 124],
  profit: [10, 32.43, 26.3],
  opm: [9, 9.93, 9.47],
  labels: ["Mar 2023", "Dec 2023", "Mar 2024"],
  order: "newest-last",
});
const v = (id: string) => sheet.rules.find((r) => r.id === id)?.verdict;
assert.equal(v("roce"), "fail");
assert.equal(v("roe"), "fail");
assert.equal(v("sales_qoq"), "fail");
assert.equal(v("profit_qoq"), "fail");
assert.equal(v("sales_yoy"), "pass");
assert.equal(v("profit_yoy"), "pass");
assert.equal(v("opm_trend"), "pass"); // −0.46 pts dip is inside −1.5
assert.equal(sheet.passed, 3);
assert.equal(sheet.ratingLabel, "NO");

// Sheet edges: exactly 15 ROCE/ROE passes; QoQ 5% passes; OPM −1.5 pts fails.
const edges = sevenRuleScore({
  roce: 15,
  roe: 15,
  sales: [100, 100, 105],
  profit: [10, 10, 10.5],
  opm: [10, 11.5, 10],
  labels: ["Mar 2023", "Dec 2023", "Mar 2024"],
  order: "newest-last",
});
const e = (id: string) => edges.rules.find((r) => r.id === id)?.verdict;
assert.equal(e("roce"), "pass");
assert.equal(e("roe"), "pass");
assert.equal(e("sales_qoq"), "pass");
assert.equal(e("profit_qoq"), "pass");
assert.equal(e("opm_trend"), "fail");

console.log("seven-rule-score.test.ts: ok");
