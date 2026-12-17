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
  ALL_CAPS,
  buildDivergence,
  tickerInMcapBand,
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
/** Fewest priced stocks a sub-sector needs for Leaders: below this one stock carries the median. */
export const LEADER_MIN_STOCKS = 5;
/**
 * Weight of each period in the leader score (%): 6M is the leadership itself,
 * 3M says it is still going on now, 12M says it is a lasting trend rather than
 * a bounce. 1M is listed but not scored (a month's move alone is mostly noise).
 */
export const LEADER_WEIGHTS: Record<Period, number> = { "1Y": 20, "6M": 50, "3M": 30, "1M": 0 };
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
  /** Weighted percentile over the scored periods (LEADER_WEIGHTS; 100 = first on all of them). */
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

/** Company name without punctuation and "Ltd"/"Limited", to catch one company listed under two codes. */
function nameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(limited|ltd|the|co|company|india)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Members worth ranking: priced (a market cap or a return), one row per company.
 * Old exchange codes (e.g. GORANI beside GORANIN) carry no price and would list the company twice.
 */
function tradedOnce(
  ms: Array<{ ticker: string; name?: string | null }>,
  mcap: Map<string, number | null>,
  ret: Map<string, Partial<Record<Period, number | null>>>,
): string[] {
  const best = new Map<string, string>();
  for (const m of ms) {
    const t = m.ticker.toUpperCase();
    const r = ret.get(t);
    const priced = mcap.get(t) != null || LEADER_PERIODS.some((p) => r?.[p] != null);
    if (!priced) continue;
    const k = nameKey(m.name || t) || t;
    const had = best.get(k);
    if (!had || (mcap.get(had) ?? 0) < (mcap.get(t) ?? 0)) best.set(k, t);
  }
  return [...best.values()];
}

export async function buildSectorLeaders(
  weight: RotationWeight,
  band: McapBand,
  board: DivergenceBoard,
  minN: number,
  source: DivergenceSource = "screener",
): Promise<SectorLeaders> {
  // Business groups are ranked on all their companies; the market cap range picks the stocks shown inside.
  const groups = source === "groups";
  const d = await buildDivergence(weight, groups ? ALL_CAPS : band, board, source);
  const metrics = loadMetricsMap();
  const shownCap = (t: string) => !groups || tickerInMcapBand(t, band, metrics);
  minN = Math.max(minN, LEADER_MIN_STOCKS);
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

  // A leader must be up over 12M (median stock): a strong 6M/3M inside a falling year is a bounce.
  const leaders = scored
    .filter((x) => (x.med["1Y"] ?? 0) > 0)
    .filter((x) => !groups || (d.subMembers.get(x.id) ?? []).some((m) => shownCap(m.ticker)))
    .sort((a, b) => b.score - a.score || a.rank["1Y"] - b.rank["1Y"])
    .slice(0, LEADERS)
    .map((x) => {
      const ms = d.subMembers.get(x.id) ?? [];
      const mcap = new Map(ms.map((m) => [m.ticker.toUpperCase(), metrics.get(m.ticker.toUpperCase())?.market_cap_cr ?? null]));
      const tickers = tradedOnce(ms, mcap, d.ret);
      const legs = valueLegsForTickers(tickers, mcap);
      const ranked = rankValueSet(tickers.map((t) => ({ t, ...legs.get(t)! })));
      const byT = new Map(ms.map((m) => [m.ticker.toUpperCase(), m]));
      // Ranks stay the rank inside the whole group; only the shown stocks follow the market cap range.
      const stocks: LeaderStock[] = ranked.filter((v) => shownCap(v.t)).slice(0, STOCKS_PER_LEADER).map((v) => {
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
