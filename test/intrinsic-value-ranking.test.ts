/**
 * Intrinsic Value ranking tool — Sales 3Y / ROCE 3Y / P/B ranks summed
 * (lower total = better). Gold from reference Apply Ranking screenshots.
 *
 *   npx tsx test/intrinsic-value-ranking.test.ts
 *   LIVE_RANK=1 npx tsx test/intrinsic-value-ranking.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rankValueSet } from "../src/lib/value-rank";
import { buildValueUniverse, type ValueStock } from "../src/lib/value-tools";

type TopGold = {
  rank: number;
  t: string;
  name: string;
  industry: string;
  mcap_cr: number;
  sales3y: number;
  gR: number;
  roce3y: number;
  rR: number;
  pb: number;
  pR: number;
  total: number;
};

type Snap = {
  id: string;
  filter: { industry: string };
  summary: { companies_shown: number; industries: number; best_ranked: string };
  top: TopGold[];
};

const gold = JSON.parse(
  readFileSync(join(__dirname, "portfolio-review/intrinsic-value-ranking.gold.json"), "utf8"),
) as { snapshots: Snap[] };

function base(partial: Partial<ValueStock> & Pick<ValueStock, "t" | "sales3y" | "roce3y" | "pb">): ValueStock {
  return {
    name: partial.t,
    market: "NSE",
    sector: "Financial Services",
    industry: "Private Sector Bank",
    group_key: null,
    group_name: null,
    mcap: 1000,
    web: null,
    src: "screener",
    na: null,
    sales_recovery: false,
    ...partial,
  };
}

// --- Gold fixture sanity ---
for (const snap of gold.snapshots) {
  for (const row of snap.top) {
    assert.equal(
      row.total,
      row.gR + row.rR + row.pR,
      `${snap.id} ${row.t}: total must equal gR+rR+pR`,
    );
  }
  assert.equal(snap.summary.best_ranked, snap.top[0]!.name, `${snap.id}: best_ranked matches #1`);
  for (let i = 1; i < snap.top.length; i++) {
    assert.ok(
      snap.top[i]!.total >= snap.top[i - 1]!.total,
      `${snap.id}: totals must be non-decreasing by rank`,
    );
  }
}

// --- Ranking math (synthetic set; same rules as ValuePanel) ---
{
  const rows = [
    base({ t: "A", sales3y: 30, roce3y: 12, pb: 1.0 }), // g1 r1 p1 → 3
    base({ t: "B", sales3y: 20, roce3y: 10, pb: 1.5 }), // g2 r2 p2 → 6
    base({ t: "C", sales3y: 10, roce3y: 8, pb: 2.0 }), // g3 r3 p3 → 9
  ];
  const ranked = rankValueSet(rows);
  assert.deepEqual(
    ranked.map((r) => ({ t: r.t, gR: r.gR, rR: r.rR, pR: r.pR, total: r.total, rank: r.rank })),
    [
      { t: "A", gR: 1, rR: 1, pR: 1, total: 3, rank: 1 },
      { t: "B", gR: 2, rR: 2, pR: 2, total: 6, rank: 2 },
      { t: "C", gR: 3, rR: 3, pR: 3, total: 9, rank: 3 },
    ],
  );
}

{
  // Recovery sales ranked last on growth; negative equity last on P/B.
  const rows = [
    base({ t: "GROW", sales3y: 5, roce3y: 10, pb: 2 }),
    base({ t: "RECOV", sales3y: 50, roce3y: 10, pb: 2, sales_recovery: true }),
    base({ t: "NEGEQ", sales3y: 20, roce3y: 10, pb: null, na: "negative_equity" }),
  ];
  const ranked = rankValueSet(rows);
  const by = Object.fromEntries(ranked.map((r) => [r.t, r]));
  // Growth desc: NEGEQ 20 → 1, GROW 5 → 2, RECOV (trough) last → 3
  assert.equal(by.NEGEQ!.gR, 1);
  assert.equal(by.GROW!.gR, 2);
  assert.equal(by.RECOV!.gR, 3);
  // P/B asc: GROW & RECOV share 2.0 → tied at 1; NEGEQ infinite → last
  assert.equal(by.GROW!.pR, 1);
  assert.equal(by.RECOV!.pR, 1);
  assert.equal(by.NEGEQ!.pR, 3);
}

async function liveCheck(): Promise<void> {
  const universe = buildValueUniverse();
  for (const snap of gold.snapshots) {
    const leaf = universe.rows.filter((r) => r.industry === snap.filter.industry);
    const ranked = rankValueSet(leaf);
    console.log(
      `${snap.id}: live leaf ${leaf.length} · ranked ${ranked.length} · best ${ranked[0]?.t ?? "—"}`,
    );
    if (ranked.length !== snap.summary.companies_shown) {
      console.warn(
        `[warn] ${snap.id}: ranked ${ranked.length} vs gold companies_shown ${snap.summary.companies_shown}`,
      );
    }
    for (const g of snap.top) {
      const hit = ranked.find((r) => r.t === g.t);
      if (!hit) {
        console.warn(`[warn] ${snap.id}: ${g.t} missing from live leaf`);
        continue;
      }
      if (hit.rank !== g.rank || hit.total !== g.total) {
        console.warn(
          `[warn] ${snap.id} ${g.t}: live #${hit.rank} total ${hit.total} ` +
            `(g${hit.gR}/r${hit.rR}/p${hit.pR}) vs gold #${g.rank} total ${g.total} ` +
            `(g${g.gR}/r${g.rR}/p${g.pR}) · legs sales ${hit.sales3y?.toFixed(2)}/${g.sales3y} ` +
            `roce ${hit.roce3y?.toFixed(2)}/${g.roce3y} pb ${hit.pb?.toFixed(2)}/${g.pb}`,
        );
      }
    }
    const best = ranked[0];
    if (best && best.t !== snap.top[0]!.t) {
      console.warn(
        `[warn] ${snap.id}: best ranked live ${best.name} (${best.t}) vs gold ${snap.summary.best_ranked} (${snap.top[0]!.t})`,
      );
    }
  }
}

void (async () => {
  if (process.env.LIVE_RANK === "1") await liveCheck();
  console.log(
    `ok · ${gold.snapshots.length} snapshots · ${gold.snapshots.reduce((a, s) => a + s.top.length, 0)} gold top rows` +
      (process.env.LIVE_RANK === "1" ? " · live leaf compared" : " · set LIVE_RANK=1 for live universe"),
  );
})();
