/**
 *   npx tsx test/book-value-ipo.test.ts
 */
import assert from "node:assert/strict";
import { bookValuePerShare } from "../src/lib/napkin/quality-flags";
import { ipoFreshBook } from "../src/lib/portfolio-review";

const near = (a: number | null | undefined, b: number, tol = 0.05) =>
  assert.ok(a != null && Math.abs(a - b) <= tol * Math.abs(b), `${a} ≈ ${b}`);

// Gujarat Victory Forgings (Screener, Dec 2026): EPS only for FY2026; equity capital
// ₹0.17 Cr → ₹67 Cr through a pre-IPO bonus.
const dates = ["2022-03-31", "2023-03-31", "2024-03-31", "2025-03-31", "2026-03-31"];
const gvPl = { dates, pat: [9, 10, 9, 20, 50], eps: [null, null, null, null, 7.39] };
const gvBs = { dates, book_value: [43.17, 54.17, 64.17, 87.17, 136], equity_capital: [0.17, 0.17, 0.17, 0.17, 67] };

{
  const v = bookValuePerShare(gvPl, gvBs)!;
  // No share count across the bonus: earlier years have no figure (was ~₹3,150 a share).
  assert.deepEqual(v.slice(0, 4), [null, null, null, null]);
  near(v[4], 136 / (50 / 7.39)); // ≈ ₹20.1
}

// Equity capital nearly unchanged: the borrowed share count is still carried.
{
  const v = bookValuePerShare(
    { dates: dates.slice(3), pat: [0.2, 40], eps: [null, 4] },
    { dates: dates.slice(3), book_value: [200, 240], equity_capital: [9.5, 10] },
  )!;
  near(v[0], 200 / (10 * (9.5 / 10))); // 10 Cr shares now × 0.95 → ₹21.1
  near(v[1], 24);
}

// EPS every year (TCS-style 1:1 bonus): untouched, each year's own profit ÷ EPS.
{
  const v = bookValuePerShare(
    { dates: dates.slice(3), pat: [100, 120], eps: [10, 6] },
    { dates: dates.slice(3), book_value: [500, 700], equity_capital: [10, 20] },
  )!;
  near(v[0], 50);
  near(v[1], 35);
}

// IPO new money: 7.39 Cr shares now (market cap ÷ price) − 6.77 Cr at March 2026 × ₹152.
{
  const ipo = ipoFreshBook({ bookDate: "2026-03-31", listing: "2026-12-14", issuePrice: 152, pat: 50, eps: 7.39, sharesNow: 1094 / 148 })!;
  near(ipo.newShares, 1094 / 148 - 50 / 7.39);
  near(ipo.added, 94, 0.1);
  near(1094 / (136 + ipo.added), 4.8, 0.05); // P/B 8.0 → ~4.8
}

// Not applied: listed before the year-end, no new shares (offer for sale only),
// another share event (count more than 3×), missing figures.
assert.equal(ipoFreshBook({ bookDate: "2026-03-31", listing: "2025-12-14", issuePrice: 152, pat: 50, eps: 7.39, sharesNow: 7.39 }), null);
assert.equal(ipoFreshBook({ bookDate: "2026-03-31", listing: "2026-12-14", issuePrice: 152, pat: 50, eps: 7.39, sharesNow: 50 / 7.39 }), null);
assert.equal(ipoFreshBook({ bookDate: "2026-03-31", listing: "2026-12-14", issuePrice: 152, pat: 50, eps: 7.39, sharesNow: 30 }), null);
assert.equal(ipoFreshBook({ bookDate: "2026-03-31", listing: "2026-12-14", issuePrice: 152, pat: 50, eps: null, sharesNow: 7.39 }), null);

console.log("book-value-ipo: ok");
