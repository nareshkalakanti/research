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
  trendIndustryBaskets,
  type DivergenceBoard,
  type DivergenceSource,
  type McapBand,
  type RotationWeight,
} from "./sector-rotation-board";
import { rankValueSet, valueLegsForTickers } from "./value-tools";

export const LEADER_PERIODS = ["1Y", "6M", "3M", "1M"] as const;
type ScoredPeriod = (typeof LEADER_PERIODS)[number];
/** Every period carried per sub-sector. */
export const ALL_PERIODS = LEADER_PERIODS;
type Period = (typeof ALL_PERIODS)[number];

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
export const LEADER_WEIGHTS: Record<ScoredPeriod, number> = {
  "1Y": 20,
  "6M": 50,
  "3M": 30,
  "1M": 0,
};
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
  /** Trends: where the move is (same rules as the Trends Picking up / Fading filters). */
  stage?: LeaderStage | null;
};

export type LeaderStage = "emerging" | "established" | "fading";

/** Trends › Leaders rules. */
/** Share of a basket's priced stocks that must be up in a period (one stock can't carry it). */
const TREND_BREADTH = 0.6;
/** Priced stocks a combined leader needs on each scored period. */
const TREND_LEADER_MIN_STOCKS = 3;
/** Same as the Trends Top 20 / Picking up filters. */
const STAGE_TOP = 20;
const PICK_JUMP = 20;
const PICK_WITHIN = 50;

export type LeaderRow = LeaderSub & {
  stocks: LeaderStock[];
  ranked: number;
  members: number;
};
/** Periods with their own leader list (1M is noise alone). */
export const SOLO_PERIODS = ["1Y", "6M", "3M", "1M"] as const;
type SoloPeriod = (typeof SOLO_PERIODS)[number];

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
  periods: Record<ScoredPeriod, LeaderSub[]>;
  leaders: LeaderRow[];
  /** Each scored period on its own: the top sub-sectors by that period's median return, with their stocks. */
  byPeriod: Record<SoloPeriod, LeaderRow[]>;
  /** Trends: Nifty 500 return by period (leaders must beat it on 6M and 3M). */
  bench?: Record<Period, number | null>;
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
    const priced =
      mcap.get(t) != null || ALL_PERIODS.some((p) => r?.[p] != null);
    if (!priced) continue;
    const k = nameKey(m.name || t) || t;
    const had = best.get(k);
    if (!had || (mcap.get(had) ?? 0) < (mcap.get(t) ?? 0)) best.set(k, t);
  }
  return [...best.values()];
}

type Member = { ticker: string; name?: string | null; market?: string | null };
type Returns = Map<string, Partial<Record<Period, number | null>>>;
type Metrics = ReturnType<typeof loadMetricsMap>;

/** What the scoring needs, from either the Mono divergence or the Trends baskets. */
type Pool = {
  as_of: string;
  minN: number;
  subs: Omit<LeaderSub, "rank" | "score">[];
  membersOf: (id: string) => Member[];
  ret: Returns;
  metrics: Metrics;
  /** Stocks shown under a leader (the Value rank stays over all its members). */
  shownCap: (t: string) => boolean;
  /** A leader is listed only when it has a stock to show. */
  hasShown: (x: LeaderSub) => boolean;
  /** Trends rules: breadth, beating the Nifty 500, and a stage per basket. */
  trend?: { bench: Record<Period, number | null> };
};

const pickPeriods = <T>(src: Partial<Record<string, T>> | undefined, dflt: T) =>
  Object.fromEntries(ALL_PERIODS.map((r) => [r, src?.[r] ?? dflt])) as Record<Period, T>;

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
      subs.push({
        id: `${s.key}|${b.label}`,
        label: b.label,
        sector: s.label,
        med: pickPeriods<number | null>(b.med, null),
        pct: pickPeriods<number | null>(b.pct, null),
        n: pickPeriods(b.n, 0),
        up: pickPeriods(b.up, 0),
      });
    }
  }
  const membersOf = (id: string) => d.subMembers.get(id) ?? [];
  return leadersFrom({
    as_of: d.as_of,
    minN,
    subs,
    membersOf,
    ret: d.ret,
    metrics,
    shownCap,
    hasShown: (x) => !groups || membersOf(x.id).some((m) => shownCap(m.ticker)),
  });
}

/**
 * Trends › Leaders: the Trends industry baskets, ranked on the same basket returns
 * the cards and their Top 20 show (equal or cap weight, the page's cap range and Min).
 */
export async function buildTrendLeaders(
  weight: RotationWeight,
  band: McapBand,
  minN: number,
): Promise<SectorLeaders> {
  const [{ as_of, baskets, bench }, d] = await Promise.all([
    trendIndustryBaskets(weight, band),
    // Each stock's own returns, for the rows under a leader.
    buildDivergence(weight, band, "all", "stockscans"),
  ]);
  const metrics = loadMetricsMap();
  const byId = new Map(baskets.map((b) => [b.id, b]));
  const subs: Omit<LeaderSub, "rank" | "score">[] = [];
  for (const b of baskets) {
    const n = b.members.length;
    if (n < minN) continue;
    if (!LEADER_PERIODS.every((r) => b.pct[r] != null)) continue;
    const pct = pickPeriods<number | null>(b.pct, null);
    subs.push({
      id: b.id,
      label: b.label,
      sector: b.sector,
      // Ranked on the basket return here, as the cards are.
      med: pct,
      pct,
      // Stocks with a return over the period, and how many of them are up.
      n: Object.fromEntries(
        ALL_PERIODS.map((r) => [r, b.members.filter((m) => d.ret.get(m.ticker.toUpperCase())?.[r] != null).length]),
      ) as Record<Period, number>,
      up: Object.fromEntries(
        ALL_PERIODS.map((r) => [r, b.members.filter((m) => (d.ret.get(m.ticker.toUpperCase())?.[r] ?? 0) > 0).length]),
      ) as Record<Period, number>,
    });
  }
  return leadersFrom({
    as_of: as_of || d.as_of,
    minN,
    subs,
    membersOf: (id) => byId.get(id)?.members ?? [],
    ret: d.ret,
    metrics,
    shownCap: () => true,
    hasShown: () => true,
    trend: { bench: pickPeriods<number | null>(bench, null) },
  });
}

function leadersFrom(p: Pool): SectorLeaders {
  const { subs, membersOf, ret, metrics, shownCap, hasShown } = p;
  const trend = p.trend;
  // Trends: Min counts the stocks priced over the period (the card's return comes from those), 60% of them up.
  const broad = (x: Omit<LeaderSub, "rank" | "score">, r: Period) =>
    !trend || (x.n[r] >= Math.max(1, p.minN) && x.up[r] >= TREND_BREADTH * x.n[r]);
  // Trends: a combined leader also has 3+ stocks priced, and beats the Nifty 500 on 6M and 3M.
  const leaderOk = (x: LeaderSub) =>
    !trend ||
    (LEADER_PERIODS.every((r) => !LEADER_WEIGHTS[r] || x.n[r] >= TREND_LEADER_MIN_STOCKS) &&
      (["6M", "3M"] as const).every((r) => trend.bench[r] == null || (x.med[r] ?? -Infinity) > trend.bench[r]!));
  const rank = new Map<string, Record<Period, number>>(subs.map((x) => [x.id, {} as Record<Period, number>]));
  for (const r of ALL_PERIODS) {
    [...subs]
      .sort((a, b) => (b.med[r] ?? -Infinity) - (a.med[r] ?? -Infinity))
      .forEach((x, i) => (rank.get(x.id)![r] = i + 1));
  }
  const of = subs.length;
  const scored: LeaderSub[] = subs.map((x) => {
    const rk = rank.get(x.id)!;
    const pctile = (k: number) => (of > 1 ? (1 - (k - 1) / (of - 1)) * 100 : 100);
    const score = LEADER_PERIODS.reduce((a, r) => a + LEADER_WEIGHTS[r] * pctile(rk[r]), 0) / WEIGHT_SUM;
    const stage: LeaderStage | null = !trend
      ? null
      : rk["6M"] <= STAGE_TOP && rk["3M"] <= STAGE_TOP
        ? "established"
        : rk["6M"] <= STAGE_TOP
          ? "fading"
          : rk["3M"] <= PICK_WITHIN && rk["6M"] - rk["3M"] >= PICK_JUMP
            ? "emerging"
            : null;
    return { ...x, rank: rk, score: Math.round(score * 10) / 10, ...(trend ? { stage } : {}) };
  });
  const periods = Object.fromEntries(
    LEADER_PERIODS.map((r) => [
      r,
      [...scored].filter((x) => broad(x, r)).sort((a, b) => a.rank[r] - b.rank[r]).slice(0, TOP_PER_PERIOD),
    ]),
  ) as Record<ScoredPeriod, LeaderSub[]>;

  // A sub-sector can lead several lists: its stocks are built once.
  const built = new Map<string, LeaderRow>();
  const withStocks = (x: LeaderSub): LeaderRow => {
    const hit = built.get(x.id);
    if (hit) return hit;
    const row = stocksFor(x);
    built.set(x.id, row);
    return row;
  };
  const stocksFor = (x: LeaderSub): LeaderRow => {
    const ms = membersOf(x.id);
    const mcap = new Map(
      ms.map((m) => [m.ticker.toUpperCase(), metrics.get(m.ticker.toUpperCase())?.market_cap_cr ?? null]),
    );
    const tickers = tradedOnce(ms, mcap, ret);
    const legs = valueLegsForTickers(tickers, mcap);
    const ranked = rankValueSet(tickers.map((t) => ({ t, ...legs.get(t)! })));
    const byT = new Map(ms.map((m) => [m.ticker.toUpperCase(), m]));
    // Ranks stay the rank inside the whole set; only the shown stocks follow the market cap range.
    const stocks: LeaderStock[] = ranked
      .filter((v) => shownCap(v.t))
      .slice(0, STOCKS_PER_LEADER)
      .map((v) => {
        const m = byT.get(v.t);
        const own = ret.get(v.t);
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
          ret: Object.fromEntries(ALL_PERIODS.map((r) => [r, own?.[r] ?? null])) as Record<Period, number | null>,
        };
      });
    return { ...x, stocks, ranked: ranked.length, members: ms.length };
  };
  // A leader must be up over 12M: a strong 6M/3M inside a falling year is a bounce.
  const leaders = scored
    .filter((x) => (x.med["1Y"] ?? 0) > 0)
    .filter((x) => LEADER_PERIODS.every((r) => !LEADER_WEIGHTS[r] || broad(x, r)) && leaderOk(x))
    .filter(hasShown)
    .sort((a, b) => b.score - a.score || a.rank["1Y"] - b.rank["1Y"])
    .slice(0, LEADERS)
    .map(withStocks);
  // One period alone: its own best (no 1Y rule: that is the combined list's job).
  const byPeriod = Object.fromEntries(
    SOLO_PERIODS.map((r) => [
      r,
      [...scored]
        .filter((x) => hasShown(x) && x.med[r] != null && broad(x, r))
        .sort((a, b) => a.rank[r] - b.rank[r])
        .slice(0, LEADERS)
        .map(withStocks),
    ]),
  ) as Record<SoloPeriod, LeaderRow[]>;
  return { as_of: p.as_of, eligible: of, minN: p.minN, periods, leaders, byPeriod, ...(trend ? { bench: trend.bench } : {}) };
}
