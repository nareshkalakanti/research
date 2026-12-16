/**
 *   npx tsx test/debt-reduction.test.ts
 */
import assert from "node:assert/strict";
import { debtReductionCheck } from "../src/lib/napkin/quality-flags";

const dates = ["2023-03-31", "2024-03-31", "2025-03-31", "2026-03-31"];
const bs = (borrowings: Array<number | null>) => ({ dates, borrowings });
const pl = (operating_profit: Array<number | null>) => ({ dates, operating_profit });

// Down 60% over 2 years, operating profit up, promoter 55%: qualifies.
{
  const c = debtReductionCheck(bs([900, 500, 300, 200]), pl([80, 90, 100, 140]), 55);
  assert.equal(c.verdict, "pass");
  assert.equal(c.value, "₹500 Cr → ₹200 Cr (−60%)");
}

// Down to zero counts, even from a small figure.
assert.equal(debtReductionCheck(bs([40, 30, 20, 0]), pl([5, 6, 7, 9]), 60).verdict, "pass");

// Down only 40%: not enough.
assert.equal(debtReductionCheck(bs([0, 500, 400, 300]), pl([1, 90, 100, 140]), 55).verdict, "fail");

// Debt halved but operating profit fell (paying down from shrinking business): no.
assert.equal(debtReductionCheck(bs([0, 500, 300, 200]), pl([1, 120, 100, 90]), 55).verdict, "fail");

// Promoter 35%: no.
assert.equal(debtReductionCheck(bs([0, 500, 300, 200]), pl([1, 90, 100, 140]), 35).verdict, "fail");

// No debt 2 years back: nothing to reduce.
{
  const c = debtReductionCheck(bs([0, 0, 0, 0]), pl([1, 2, 3, 4]), 60);
  assert.equal(c.verdict, "fail");
  assert.match(c.note ?? "", /No debt to reduce in FY2024/);
}

// Missing pieces: under 2 years of borrowings, or no promoter / operating profit figure.
assert.equal(debtReductionCheck({ dates: dates.slice(2), borrowings: [300, 100] }, pl([1, 2, 3, 4]), 60).verdict, "na");
assert.equal(debtReductionCheck(bs([0, 500, 300, 200]), pl([1, 90, 100, 140]), null).verdict, "na");
assert.equal(debtReductionCheck(bs([0, 500, 300, 200]), pl([1, null, 100, 140]), 60).verdict, "na");

console.log("debt-reduction: ok");
