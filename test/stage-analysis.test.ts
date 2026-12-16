/**
 *   npx tsx test/stage-analysis.test.ts
 */
import assert from "node:assert/strict";
import { stageAnalysis, weeklyCloses } from "../src/lib/stage-analysis";

// One close per week (Fridays), starting 2021-01-01.
const start = Date.parse("2021-01-01T00:00:00Z");
const series = (closes: number[]) => closes.map((close, i) => ({ date: new Date(start + i * 7 * 86_400_000).toISOString().slice(0, 10), close }));
const wiggle = (i: number) => (i % 2 ? 1.5 : -1.5);

const closes: number[] = [];
for (let i = 0; i < 50; i++) closes.push(100 + wiggle(i)); // base
for (let i = 1; i <= 40; i++) closes.push(100 * Math.pow(1.03, i)); // advance
const top = closes[closes.length - 1]!;
for (let i = 0; i < 40; i++) closes.push(top + wiggle(i)); // top
for (let i = 1; i <= 40; i++) closes.push(top * Math.pow(0.97, i)); // decline
const bottom = closes[closes.length - 1]!;
for (let i = 0; i < 45; i++) closes.push(bottom + wiggle(i) * 0.3); // new base

const r = stageAnalysis(series(closes));
// The order of stages, each run once.
const runs: number[] = [];
for (const w of r.weeks) if (w.stage != null && w.stage !== runs[runs.length - 1]) runs.push(w.stage);
assert.deepEqual(runs, [1, 2, 3, 4, 1], `stage order ${runs.join(",")}`);
assert.equal(r.current?.stage, 1);
assert.ok(r.weeks.slice(0, 29).every((w) => w.ma == null && w.stage == null), "no average or stage before 30 weeks");

// One week below a rising average in an advance does not end stage 2.
{
  const c: number[] = [];
  for (let i = 0; i < 40; i++) c.push(100 + wiggle(i));
  for (let i = 1; i <= 30; i++) c.push(100 * Math.pow(1.03, i));
  c.push(c[c.length - 1]! * 0.75); // one sharp dip under the average
  for (let i = 1; i <= 4; i++) c.push(c[c.length - 2]! * Math.pow(1.03, i));
  const x = stageAnalysis(series(c));
  assert.equal(x.current?.stage, 2);
  assert.equal(x.current?.extended, false, "just back from a dip is not extended");
  assert.ok(!x.weeks.slice(-6).some((w) => w.stage === 3), "a single dip is not stage 3");
}

// Far above a rising average in Stage 2: extended.
{
  const c: number[] = [];
  for (let i = 0; i < 40; i++) c.push(100 + wiggle(i));
  for (let i = 1; i <= 30; i++) c.push(100 * Math.pow(1.03, i));
  const x = stageAnalysis(series(c));
  assert.equal(x.current?.stage, 2);
  assert.ok((x.current?.vs_ma_pct ?? 0) > 25);
  assert.equal(x.current?.extended, true);
}

// Under 30 weeks: no stage.
assert.equal(stageAnalysis(series(closes.slice(0, 20))).current, null);

// Weekly closes: the last close of each week.
assert.deepEqual(
  weeklyCloses([
    { date: "2026-12-07", close: 1 },
    { date: "2026-12-11", close: 2 },
    { date: "2026-12-14", close: 3 },
  ]),
  [
    { date: "2026-12-11", close: 2 },
    { date: "2026-12-14", close: 3 },
  ],
);

console.log("stage-analysis: ok");
