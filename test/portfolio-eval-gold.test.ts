/**
 * Portfolio evaluation gold — structural rules always; Screener live score vs
 * screenshot snapshots when LIVE_SCORE=1.
 *
 * Covers Fundamental / Management / Valuation section scores and (when present)
 * per-check points from the detail drawers.
 *
 *   npx tsx test/portfolio-eval-gold.test.ts
 *   LIVE_SCORE=1 npx tsx test/portfolio-eval-gold.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RATING, scoreReviewTicker, type FundCheck } from "../src/lib/portfolio-review";

type CheckGold = { id: string; label: string; points: number };
type RowGold = {
  t: string;
  name?: string;
  fundamental: number;
  management: number;
  quality: number;
  valuation: number;
  total: number;
  rating: string;
  fundamental_checks?: CheckGold[];
  management_checks?: CheckGold[];
  valuation_checks?: CheckGold[];
};

const gold = JSON.parse(
  readFileSync(join(__dirname, "portfolio-review/eval-table.gold.json"), "utf8"),
) as {
  snapshots: Array<{
    id: string;
    rows: RowGold[];
  }>;
};

function ratingFor(total: number, hasData: boolean): string {
  if (!hasData) return "No data";
  if (total >= RATING.excellent) return "Excellent";
  if (total >= RATING.good) return "Good";
  if (total >= RATING.average) return "Average";
  return "Poor";
}

function sumPoints(checks: CheckGold[]): number {
  return checks.reduce((a, c) => a + c.points, 0);
}

function assertChecksMatch(
  section: string,
  snapId: string,
  t: string,
  expectedScore: number,
  checks: CheckGold[] | undefined,
): void {
  if (!checks?.length) return;
  assert.equal(
    sumPoints(checks),
    expectedScore,
    `${snapId} ${t}: ${section} score must equal sum of checklist points`,
  );
  const ids = new Set(checks.map((c) => c.id));
  assert.equal(ids.size, checks.length, `${snapId} ${t}: ${section} check ids must be unique`);
}

/** Map live FundCheck[] → points by id (null treated as unscored, not 0). */
function livePointsById(checks: FundCheck[]): Map<string, number | null> {
  const m = new Map<string, number | null>();
  for (const c of checks) m.set(c.id, c.points);
  return m;
}

// --- Fixture sanity (no network) ---
for (const snap of gold.snapshots) {
  for (const r of snap.rows) {
    assert.equal(
      r.quality,
      r.fundamental + r.management,
      `${snap.id} ${r.t}: quality must be F+M`,
    );
    assert.equal(
      r.total,
      r.quality + r.valuation,
      `${snap.id} ${r.t}: total must be quality+valuation`,
    );
    assert.equal(
      r.rating,
      ratingFor(r.total, true),
      `${snap.id} ${r.t}: rating vs total ${r.total}`,
    );
    assertChecksMatch("fundamental", snap.id, r.t, r.fundamental, r.fundamental_checks);
    assertChecksMatch("management", snap.id, r.t, r.management, r.management_checks);
    assertChecksMatch("valuation", snap.id, r.t, r.valuation, r.valuation_checks);
  }
}

/** Every gold row for a ticker (screenshots can differ across the day). */
const byTicker = new Map<string, Array<RowGold & { snap: string }>>();
for (const snap of gold.snapshots) {
  for (const r of snap.rows) {
    const list = byTicker.get(r.t) ?? [];
    list.push({ ...r, snap: snap.id });
    byTicker.set(r.t, list);
  }
}

/** Prefer the newest snapshot that carries F/M/V checklists (Valiant detail drawers). */
function checklistGold(t: string): (RowGold & { snap: string }) | null {
  const list = byTicker.get(t) ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const g = list[i]!;
    if (g.fundamental_checks || g.management_checks || g.valuation_checks) return g;
  }
  return null;
}

async function liveCheck(): Promise<void> {
  for (const [t, golds] of byTicker) {
    // Synthetic ceiling fixture — no Screener page.
    if (t === "MAXSCORE") continue;
    const row = await scoreReviewTicker(t, { fresh: true });
    assert.equal(row.quality, row.fundamental + row.management, `${t} live Q=F+M`);
    assert.equal(row.total, row.quality + row.valuation, `${t} live T=Q+V`);

    const detail = checklistGold(t);
    if (detail) {
      // Screener live can diverge from a reference-tool screenshot (dilution NA,
      // ICR year, peer medians). Always require check ids; warn on point drift.
      if (row.fundamental !== detail.fundamental) {
        console.warn(
          `[warn] ${t} fundamental ${row.fundamental} vs gold ${detail.fundamental} (${detail.snap})`,
        );
      }
      if (row.management !== detail.management) {
        console.warn(
          `[warn] ${t} management ${row.management} vs gold ${detail.management} (${detail.snap})`,
        );
      }
      if (row.valuation !== detail.valuation) {
        console.warn(
          `[warn] ${t} valuation ${row.valuation} vs gold ${detail.valuation} (${detail.snap}) — peers/price drift`,
        );
      }

      const fundLive = livePointsById(row.checks);
      for (const c of detail.fundamental_checks ?? []) {
        assert.ok(fundLive.has(c.id), `${t} missing fundamental check ${c.id}`);
        if (fundLive.get(c.id) !== c.points) {
          console.warn(`[warn] ${t} fund.${c.id} live=${fundLive.get(c.id)} gold=${c.points}`);
        }
      }
      const mgmtLive = livePointsById(row.m_checks);
      for (const c of detail.management_checks ?? []) {
        assert.ok(mgmtLive.has(c.id), `${t} missing management check ${c.id}`);
        if (mgmtLive.get(c.id) !== c.points) {
          console.warn(`[warn] ${t} mgmt.${c.id} live=${mgmtLive.get(c.id)} gold=${c.points}`);
        }
      }
      const valLive = livePointsById(row.v_checks);
      for (const c of detail.valuation_checks ?? []) {
        assert.ok(valLive.has(c.id), `${t} missing valuation check ${c.id}`);
        if (valLive.get(c.id) !== c.points) {
          console.warn(`[warn] ${t} val.${c.id} live=${valLive.get(c.id)} gold=${c.points}`);
        }
      }
      continue;
    }

    // Prefer a gold row within ±1 on F and M; otherwise warn (mid-score UI
    // captures and peer/price moves are expected).
    const hit = golds.find(
      (g) =>
        Math.abs(row.fundamental - g.fundamental) <= 1 &&
        Math.abs(row.management - g.management) <= 1,
    );
    const nearest = hit ?? golds[golds.length - 1]!;
    if (!hit) {
      console.warn(
        `[warn] ${t} F${row.fundamental}/M${row.management} not near gold ` +
          golds.map((g) => `${g.snap}:F${g.fundamental}/M${g.management}`).join(", "),
      );
    }
    if (row.valuation !== nearest.valuation) {
      console.warn(
        `[warn] ${t} valuation ${row.valuation} vs gold ${nearest.valuation} (${nearest.snap}) — peers/price drift`,
      );
    }
  }
}

void (async () => {
  if (process.env.LIVE_SCORE === "1") await liveCheck();
  const withChecks = [...byTicker.values()].flat().filter(
    (r) => r.fundamental_checks || r.management_checks || r.valuation_checks,
  ).length;
  console.log(
    `ok · ${gold.snapshots.length} snapshots · ${byTicker.size} tickers · ${withChecks} rows with F/M/V checklists` +
      (process.env.LIVE_SCORE === "1" ? " · live Screener checked" : " · set LIVE_SCORE=1 for Screener live"),
  );
})();
