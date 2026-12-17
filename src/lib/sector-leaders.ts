/**
 * Sector leaders (Micro Monopolies › Leaders): the sub-sectors at the top over
 * 1Y, 6M, 3M and 1M, the ones that rank high on all four, and inside each of
 * those the stocks ranked by Value › Ranking (Sales 3Y, ROCE 3Y, P/B).
 *
 * Sub-sectors are ranked on their median stock's return, not the basket
 * average: in a basket of five microcaps one stock up 700% would otherwise
 * carry the whole sub-sector to the top.
 */
import { loadMetricsMap } from "./metrics";
import {
  buildDivergence,
  type DivergenceBoard,
  type DivergenceSource,
  type McapBand,
  type RotationWeight,
} from "./sector-rotation-board";
import { rankValueSet, valueLegsForTickers } from "./value-tools";

export const LEADER_PERIODS = ["1Y", "6M", "3M", "1M"] as const;
type Period = (typeof LEADER_PERIODS)[number];

/** Sub-sectors listed under each period, and leaders shown. */
const TOP_PER_PERIOD = 10;
const LEADERS = 10;
/**
 * Weight of each period in the leader score: the longer trend counts most,
 * 1M only confirms (a month's move alone is mostly noise).
 */
export const LEADER_WEIGHTS: Record<Period, number> = { "1Y": 4, "6M": 3, "3M": 2, "1M": 1 };
const WEIGHT_SUM = LEADER_PERIODS.reduce((a, r) => a + LEADER_WEIGHTS[r], 0);
/** Value-ranked stocks shown under each leader. */
const STOCKS_PER_LEADER = 5;

export type LeaderSub = {
  id: string;
  label: string;
  sector: string;
  /** Median stock return, by period. */
  med: Record<Period, number | null>;
  /** Basket return (equal or cap weight, as the cards), by period. */
  pct: Record<Period, number | null>;
  n: Record<Period, number>;
  up: Record<Period, number>;
  /** Rank among eligible sub-sectors, by period (1 = best). */
  rank: Record<Period, number>;
  /** Weighted percentile over the four periods (LEADER_WEIGHTS; 100 = first on all four). */
  score: number;
};

export type LeaderStock = {
  t: string;
  name: string;
  market: string;
  mcap: number | null;
  sales3y: number;
  roce3y: number;
  pb: number | null;
  rank: number;
  total: number;
  ret: Record<Period, number | null>;
};

export type SectorLeaders = {
  as_of: string;
  /** Sub-sectors with a median on all four periods and at least minN stocks on each. */
  eligible: number;
  minN: number;
  periods: Record<Period, LeaderSub[]>;
  leaders: Array<LeaderSub & { stocks: LeaderStock[]; ranked: number; members: number }>;
};

export async function buildSectorLeaders(
  weight: RotationWeight,
  band: McapBand,
  board: DivergenceBoard,
  minN: number,
  source: DivergenceSource = "screener",
): Promise<SectorLeaders> {
  const d = await buildDivergence(weight, band, board, source);
  const subs: Omit<LeaderSub, "rank" | "score">[] = [];
  for (const s of d.sectors) {
    for (const b of s.subs) {
      if (!b.med) continue;
      if (!LEADER_PERIODS.every((r) => b.med![r] != null && (b.n[r] ?? 0) >= minN)) continue;
      const pick = <T,>(src: Record<string, T> | undefined, dflt: T) =>
        Object.fromEntries(LEADER_PERIODS.map((r) => [r, src?.[r] ?? dflt])) as Record<Period, T>;
      subs.push({
        id: `${s.key}|${b.label}`,
        label: b.label,
        sector: s.label,
        med: pick<number | null>(b.med, null),
        pct: pick<number | null>(b.pct, null),
        n: pick(b.n, 0),
        up: pick(b.up, 0),
      });
    }
  }
  const rank = new Map<string, Record<Period, number>>(subs.map((x) => [x.id, {} as Record<Period, number>]));
  for (const r of LEADER_PERIODS) {
    [...subs].sort((a, b) => b.med[r]! - a.med[r]!).forEach((x, i) => (rank.get(x.id)![r] = i + 1));
  }
  const of = subs.length;
  const scored: LeaderSub[] = subs.map((x) => {
    const rk = rank.get(x.id)!;
    const pctile = (k: number) => (of > 1 ? (1 - (k - 1) / (of - 1)) * 100 : 100);
    const score = LEADER_PERIODS.reduce((a, r) => a + LEADER_WEIGHTS[r] * pctile(rk[r]), 0) / WEIGHT_SUM;
    return { ...x, rank: rk, score: Math.round(score * 10) / 10 };
  });
  const periods = Object.fromEntries(
    LEADER_PERIODS.map((r) => [r, [...scored].sort((a, b) => a.rank[r] - b.rank[r]).slice(0, TOP_PER_PERIOD)]),
  ) as Record<Period, LeaderSub[]>;

  const metrics = loadMetricsMap();
  const leaders = [...scored]
    .sort((a, b) => b.score - a.score || a.rank["1Y"] - b.rank["1Y"])
    .slice(0, LEADERS)
    .map((x) => {
      const ms = d.subMembers.get(x.id) ?? [];
      const tickers = ms.map((m) => m.ticker.toUpperCase());
      const mcap = new Map(tickers.map((t) => [t, metrics.get(t)?.market_cap_cr ?? null]));
      const legs = valueLegsForTickers(tickers, mcap);
      const ranked = rankValueSet(tickers.map((t) => ({ t, ...legs.get(t)! })));
      const byT = new Map(ms.map((m) => [m.ticker.toUpperCase(), m]));
      const stocks: LeaderStock[] = ranked.slice(0, STOCKS_PER_LEADER).map((v) => {
        const m = byT.get(v.t);
        const own = d.ret.get(v.t);
        return {
          t: v.t,
          name: m?.name ?? v.t,
          market: m?.market ?? "NSE",
          mcap: mcap.get(v.t) ?? null,
          sales3y: v.sales3y!,
          roce3y: v.roce3y!,
          pb: v.pb,
          rank: v.rank,
          total: v.total,
          ret: Object.fromEntries(LEADER_PERIODS.map((r) => [r, own?.[r] ?? null])) as Record<Period, number | null>,
        };
      });
      return { ...x, stocks, ranked: ranked.length, members: ms.length };
    });
  return { as_of: d.as_of, eligible: of, minN, periods, leaders };
}
