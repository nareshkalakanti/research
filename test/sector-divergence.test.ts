/**
 * Micro Monopolies 12M return and sector divergence.
 *
 *   npx tsx test/sector-divergence.test.ts
 */
import assert from "node:assert/strict";
import { correctJumps } from "../src/lib/adjusted-bars";
import { parseBhavcopy } from "../src/lib/exchange-bars";
import {
  byReturn,
  checkedReturn12m,
  groupStats,
  poles,
  return12m,
  twelveMonthsBefore,
} from "../src/lib/sector-divergence";

const bar = (date: string, close: number) => ({ date, close });
const reason = (r: ReturnType<typeof return12m>) => (r.ok ? "ok" : r.reason);

// Calendar months, not a day count; leap day clamps.
assert.equal(twelveMonthsBefore("2026-11-27"), "2025-11-27");
assert.equal(twelveMonthsBefore("2028-02-29"), "2027-02-28");
assert.equal(twelveMonthsBefore("2025-02-28"), "2024-02-28");

// ₹100 → ₹150 = +50%, using the close ON the anniversary (not an earlier or later one).
const r = return12m(
  [bar("2025-11-24", 80), bar("2025-11-27", 100), bar("2025-11-28", 200), bar("2026-11-27", 150)],
  "2026-11-27",
);
assert.ok(r.ok);
assert.ok(Math.abs(r.ret - 50) < 1e-9);
assert.deepEqual([r.start_date, r.end_date], ["2025-11-27", "2026-11-27"]);

// Anniversary on a non-trading day → nearest preceding close, never the following one.
const w = return12m([bar("2025-11-21", 100), bar("2025-11-24", 10), bar("2026-11-23", 120)], "2026-11-23");
assert.ok(w.ok);
assert.equal(w.start_date, "2025-11-21");

// Ten-day tolerance at both ends.
assert.equal(reason(return12m([bar("2025-11-17", 1), bar("2026-11-27", 2)], "2026-11-27")), "ok");
assert.equal(reason(return12m([bar("2025-11-16", 1), bar("2026-11-27", 2)], "2026-11-27")), "start_gap");
assert.equal(reason(return12m([bar("2025-11-27", 1), bar("2026-11-17", 2)], "2026-11-27")), "ok");
assert.equal(reason(return12m([bar("2025-11-27", 1), bar("2026-11-16", 2)], "2026-11-27")), "end_stale");
// Newly listed, long suspension and missing data are excluded, never zero.
assert.equal(reason(return12m([bar("2025-12-01", 1), bar("2026-11-27", 2)], "2026-11-27")), "no_start");
assert.equal(reason(return12m([bar("2022-01-03", 1), bar("2026-08-10", 2), bar("2026-11-27", 3)], "2026-11-27")), "start_gap");
assert.equal(reason(return12m([], "2026-11-27")), "no_prices");

// Average vs median, best and worst company.
const co = (ticker: string, ret: number) => ({ ticker, name: ticker, ret });
const g = groupStats(5, [co("A", -40), co("B", -30), co("C", -20), co("D", 450)], "equal");
assert.deepEqual([g.companies, g.n, g.avg_ret_1y, g.median_ret_1y, g.ret_1y], [5, 4, 90, -25, 90]);
assert.deepEqual([g.best_company?.ticker, g.worst_company?.ticker], ["D", "A"]);
assert.equal(groupStats(5, [co("A", -40), co("B", -30), co("C", 100)], "median").ret_1y, -30);
assert.equal(groupStats(2, [], "equal").ret_1y, null);

// Divergence = best − worst among groups with enough valid names.
const groups = [
  { industry: "Up", n: 3, ret_1y: 40 },
  { industry: "Down", n: 2, ret_1y: -15 },
  { industry: "Thin", n: 1, ret_1y: 900 },
  { industry: "None", n: 0, ret_1y: null },
];
const p = poles(groups, 2);
assert.deepEqual([p.high?.industry, p.low?.industry, p.divergence], ["Up", "Down", 55]);
assert.equal(poles(groups.slice(0, 1), 2).divergence, null);
assert.deepEqual(
  [...groups].sort(byReturn("asc", (x) => x.industry)).map((x) => x.industry),
  ["Down", "Up", "Thin", "None"],
);

// An unadjusted 1:10 split is back-adjusted and recorded; ordinary moves are not.
const raw = (date: string, close: number) => ({ date, open: close, close });
const fixed = correctJumps([raw("2026-01-01", 1000), raw("2026-01-02", 1100), raw("2026-01-05", 110), raw("2026-01-06", 121)]);
assert.deepEqual(fixed.corrected, ["2026-01-05"]);
assert.ok(Math.abs(fixed.bars[1]!.close - 110) < 1e-9);
assert.deepEqual(correctJumps([raw("2026-01-01", 100), raw("2026-01-02", 120)]).corrected, []);

// A return spanning rewritten prices is excluded; a rewrite before the window is irrelevant.
const span = [bar("2025-11-27", 100), bar("2026-11-27", 150)];
assert.equal(reason(return12m(span, "2026-11-27", ["2026-01-05"])), "unverified_jump");
assert.equal(reason(return12m(span, "2026-11-27", ["2025-11-27"])), "ok");

// Exchange check. Raw trades vs the adjusted series, same dates.
const D = ["2025-11-27", "2026-03-02", "2026-03-03", "2026-03-04", "2026-11-27"];
const at = (closes: number[]) => closes.map((c, i) => bar(D[i]!, c));
const check = (app: number[], raw: number[]) => reason(checkedReturn12m(at(app), at(raw), "2026-11-27"));
// No action: identical, or lightly scaled for dividends.
assert.equal(check([100, 105, 104, 106, 125], [100, 105, 104, 106, 125]), "ok");
assert.equal(check([96, 105, 104, 106, 125], [100, 105, 104, 106, 125]), "ok");
// 1:1 bonus on 4 Mar, history properly halved.
assert.equal(check([50, 52, 53, 54, 63], [100, 104, 106, 54, 63]), "ok");
// Bonus left unadjusted.
assert.equal(check([100, 104, 106, 54, 63], [100, 104, 106, 54, 63]), "adjustment_failed");
// Adjusted from the wrong day, earlier history untouched.
assert.equal(check([100, 52, 53, 54, 63], [100, 104, 106, 54, 63]), "adjustment_failed");
// Small bonus (1:5) correctly adjusted.
assert.equal(check([83.3, 86.7, 88.3, 89, 100], [100, 104, 106, 89, 100]), "ok");
// A start price the exchange doesn't support.
assert.equal(check([85, 105, 104, 106, 125], [100, 105, 104, 106, 125]), "adjustment_failed");
// One bad bar in the middle doesn't change the measured return.
assert.equal(check([100, 90, 104, 106, 125], [100, 105, 104, 106, 125]), "ok");
assert.equal(check([100, 100, 100, 112, 125], [100, 100, 112, 112, 125]), "ok");
// Carried-forward price with no exchange trade near the start.
assert.equal(
  reason(checkedReturn12m(at([100, 105, 104, 106, 125]), at([100, 105, 104, 106, 125]).slice(1), "2026-11-27")),
  "no_exchange_trade",
);

// Exchange file parsing: traded equities only, quoted names allowed.
const csv = [
  "TradDt,FinInstrmId,ISIN,TckrSymb,SctySrs,FinInstrmNm,ClsPric,TtlTradgVol",
  '2026-01-01,500001,INE000A01001,AAA,X,"A, B Ltd",12.5,10',
  "2026-01-01,500002,INE000B01001,BBB,X,Idle Ltd,9,0",
  "2026-01-01,500003,IN0020000000,GSEC,G,Bond,99,5",
  "2026-01-01,570001,IN9000A01001,AAADVR,X,A DVR,7,3",
].join("\n");
assert.deepEqual(parseBhavcopy("BSE", csv), [
  { symbol: "AAA", code: "500001", isin: "INE000A01001", close: 12.5 },
  { symbol: "AAADVR", code: "570001", isin: "IN9000A01001", close: 7 },
]);
assert.equal(parseBhavcopy("BSE", "<html>"), null);

console.log("sector-divergence.test.ts: ok");
