/**
 * Cycle Map: each stock's Value Ranking rank inside its own industry (Sales 3Y, ROCE 3Y,
 * P/B legs, as on Value › Ranking with that industry opened, all sizes and boards).
 */
import { rankValueSet } from "./value-rank";
import { buildValueUniverse } from "./value-tools";

export type ValueRank = { rank: number; of: number; total: number; gR: number; rR: number; pR: number; sales3y: number | null; roce3y: number | null; pb: number | null };

let memo: { at: number; map: Map<string, ValueRank> } | null = null;
const TTL = 10 * 60_000;

export function valueRanksByIndustry(): Map<string, ValueRank> {
  if (memo && Date.now() - memo.at < TTL) return memo.map;
  const groups = new Map<string, ReturnType<typeof buildValueUniverse>["rows"]>();
  for (const r of buildValueUniverse().rows) {
    const k = r.industry ?? "";
    if (!k) continue;
    const g = groups.get(k) ?? [];
    g.push(r);
    groups.set(k, g);
  }
  const map = new Map<string, ValueRank>();
  for (const rows of groups.values()) {
    const ranked = rankValueSet(rows);
    for (const r of ranked)
      map.set(r.t.toUpperCase(), { rank: r.rank, of: ranked.length, total: r.total, gR: r.gR, rR: r.rR, pR: r.pR, sales3y: r.sales3y, roce3y: r.roce3y, pb: r.pb });
  }
  memo = { at: Date.now(), map };
  return map;
}

/** Adds `vrank` (null when the stock is not ranked) to each stock row. */
export function withValueRank<T extends { ticker: string }>(rows: T[]): Array<T & { vrank: ValueRank | null }> {
  const m = valueRanksByIndustry();
  return rows.map((r) => ({ ...r, vrank: m.get(r.ticker.toUpperCase()) ?? null }));
}
