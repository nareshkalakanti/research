/**
 *   npx tsx test/sme-discovery.test.ts
 */
import assert from "node:assert/strict";
import { price3yCagr, smeFinancials, yearlyRoce } from "../src/lib/sme-discovery";

const near = (a: number | null, b: number, msg: string) => assert.ok(a != null && Math.abs(a - b) < 0.6, `${msg}: ${a} vs ${b}`);

// Price doubled over exactly 3 years: ~26% a year.
{
  const r = price3yCagr([
    { date: "2023-12-16", close: 100 },
    { date: "2025-01-01", close: 150 },
    { date: "2026-12-16", close: 200 },
  ]);
  near(r.pct, 26, "3Y CAGR");
}
// Thin trading: last trade 20 days before the date 3 years back still counts.
{
  const r = price3yCagr([
    { date: "2023-11-26", close: 100 },
    { date: "2024-02-01", close: 120 },
    { date: "2026-12-16", close: 200 },
  ]);
  assert.ok(r.pct != null, "thin trading counts");
}
// No trade for over a month before that date: not counted.
{
  const r = price3yCagr([
    { date: "2023-09-01", close: 100 },
    { date: "2024-02-01", close: 120 },
    { date: "2026-12-16", close: 200 },
  ]);
  assert.equal(r.pct, null);
  assert.match(r.note ?? "", /No trade/);
}
// Listed under 3 years ago.
{
  const r = price3yCagr([
    { date: "2024-06-01", close: 100 },
    { date: "2026-12-16", close: 200 },
  ]);
  assert.equal(r.pct, null);
  assert.match(r.note ?? "", /under 3 years/);
}

// Revenue 100 → 200 over 3 years (26%), margin 20%, debt 10 on equity 50.
{
  const f = smeFinancials(
    { dates: ["2023", "2024", "2025", "2026"], revenue: [100, 120, 160, 200], operating_profit: [10, 15, 30, 40] },
    { dates: ["2023", "2024", "2025", "2026"], borrowings: [5, 5, 8, 10], equity_capital: [10, 10, 10, 10], reserves: [20, 25, 32, 40] },
  );
  near(f.rev3y, 26, "revenue CAGR");
  near(f.ebitda, 20, "EBITDA margin");
  near(f.de, 0.2, "debt / equity");
  assert.equal(f.fy, "2026");
}
// Under 4 years of results: no revenue CAGR. Negative equity: no D/E.
{
  const f = smeFinancials(
    { dates: ["2025", "2026"], revenue: [100, 150], operating_profit: [10, 20] },
    { dates: ["2026"], borrowings: [50], equity_capital: [10], reserves: [-30] },
  );
  assert.equal(f.rev3y, null);
  assert.equal(f.de, null);
}

// Yearly ROCE only for the same year as the P&L.
assert.equal(yearlyRoce({ dates: ["2025", "2026"], roce: [19, 27] }, "2026"), 27);
assert.equal(yearlyRoce({ dates: ["2025", "2026"], roce: [19, null] }, "2026"), null);
assert.equal(yearlyRoce({ dates: ["2025"], roce: [19] }, "2026"), null);

console.log("sme-discovery: ok");
