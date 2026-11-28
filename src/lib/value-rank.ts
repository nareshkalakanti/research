/**
 * Intrinsic Value ranking math only — safe for client bundles.
 * (value-tools.ts pulls SQLite / child_process; do not import that from "use client".)
 */

export type ValueRankNa = "no_revenue" | "short_history" | "erratic" | "negative_equity";

/** Minimum fields needed to rank Sales 3Y / ROCE 3Y / P/B. */
export type ValueRankLegs = {
  t: string;
  sales3y: number | null;
  roce3y: number | null;
  pb: number | null;
  na?: ValueRankNa | null;
  sales_recovery?: boolean;
};

export type ValueRanked<T extends ValueRankLegs = ValueRankLegs> = T & {
  gR: number;
  rR: number;
  pR: number;
  total: number;
  rank: number;
};

/**
 * Rank Sales growth 3Y (desc), ROCE 3Y (desc), P/B (asc) inside `rows`, sum into
 * total score. Ties share the lower rank. Recovery sales ranked last on growth;
 * negative equity ranked last on P/B.
 */
export function rankValueSet<T extends ValueRankLegs>(rows: T[]): ValueRanked<T>[] {
  const work = rows.filter(
    (r) => r.sales3y != null && r.roce3y != null && ((r.pb != null && r.pb > 0) || r.na === "negative_equity"),
  );
  const rankBy = (vals: Array<[string, number]>, desc: boolean) => {
    const s = [...vals].sort((a, b) => (desc ? b[1] - a[1] : a[1] - b[1]));
    const out = new Map<string, number>();
    s.forEach(([t, v], i) => out.set(t, i > 0 && v === s[i - 1]![1] ? out.get(s[i - 1]![0])! : i + 1));
    return out;
  };
  const g = rankBy(
    work.map((r) => [r.t, r.sales_recovery ? Number.NEGATIVE_INFINITY : r.sales3y!] as [string, number]),
    true,
  );
  const o = rankBy(
    work.map((r) => [r.t, r.roce3y!] as [string, number]),
    true,
  );
  const p = rankBy(
    work.map((r) => [r.t, r.pb != null && r.pb > 0 ? r.pb : Number.POSITIVE_INFINITY] as [string, number]),
    false,
  );
  return work
    .map((r) => {
      const gR = g.get(r.t)!;
      const rR = o.get(r.t)!;
      const pR = p.get(r.t)!;
      return { ...r, gR, rR, pR, total: gR + rR + pR, rank: 0 };
    })
    .sort((a, b) => a.total - b.total || a.gR - b.gR || a.rR - b.rR || a.pR - b.pR)
    .map((r, i) => ({ ...r, rank: i + 1 }));
}
