/**
 *   npx tsx test/buyback-calc.test.ts
 * Rows from the user's buyback sheet (where every input is shown unrounded).
 */
import assert from "node:assert/strict";
import { buybackCalc } from "../src/lib/buyback-calc";

const r2 = (v: number | null) => (v == null ? null : Math.round(v * 100) / 100);

const cases: Array<[string, [number, number, number, number, number, number], [number, number, number, number]]> = [
  // name, [buyback%, small%, participation%, pre, buyback, post], [gen acc, small acc, gen ret, small ret]
  ["TCS", [1.08, 1.11, 60, 3548, 4500, 3548], [1.78, 24.32, 0.48, 6.53]],
  ["BAJAJ-AUTO", [1.41, 1, 50, 6984, 10000, 6984], [2.79, 42.3, 1.21, 18.27]],
  ["Wipro (general)", [4.91, 1, 70, 368, 445, 390], [6.94, 105.21, 7.02, 21.7]],
  ["Freshtrop", [19.45, 2, 50, 150, 175, 163], [38.12, 291.75, 11.72, 32.01]],
  ["CHAMBLFERT", [3.74, 5.3, 50, 378, 450, 378], [7.08, 21.17, 1.35, 4.03]],
];
for (const [name, [b, s, p, pre, bp, post], [ga, sa, gr, sr]] of cases) {
  const c = buybackCalc({ buyback_pct: b, small_pct: s, participation_pct: p, pre_price: pre, buyback_price: bp, post_price: post });
  assert.equal(r2(c.general_accept_pct), ga, `${name} general acceptance`);
  assert.equal(r2(c.small_accept_pct), sa, `${name} small acceptance`);
  assert.equal(r2(c.general_return_pct), gr, `${name} general return`);
  assert.equal(r2(c.small_return_pct), sr, `${name} small return`);
}

// Missing inputs → no numbers, no crash.
const empty = buybackCalc({ buyback_pct: null, small_pct: 5, participation_pct: 50, pre_price: 100, buyback_price: 120, post_price: null });
assert.equal(empty.general_accept_pct, null);
assert.equal(empty.small_return_pct, null);

console.log("buyback-calc.test.ts: ok");
