import { loadMetricsMap } from "./metrics";

/** Chart thresholds (₹ Cr) matching the classic microcap distribution board. */
export const MICROCAP_THRESHOLDS_CR = [10, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000] as const;

export type MicrocapBoard = "main" | "sme";

export type MicrocapPoint = { mcap_cr: number; companies: number };

export type MicrocapSeries = {
  board: MicrocapBoard;
  label: string;
  points: MicrocapPoint[];
  universe: number;
  at_or_below_max: number;
};

/** One exclusive mcap band for the Market Cap–wise breakdown table. */
export type McapBreakdownBand = {
  /** Display label (Indian-style thresholds). */
  label: string;
  /** Exclusive lower bound in ₹ Cr (null = no floor). */
  min_ex: number | null;
  /** Inclusive upper bound in ₹ Cr (null = no ceiling). */
  max_inc: number | null;
  companies: number;
  category: string;
  /** Rows spanned by this category; set on the first band of the group only. */
  category_rows: number;
  /** Category total; set on the first band of the group only. */
  category_total: number | null;
};

export type MicrocapDistribution = {
  main: MicrocapSeries;
  sme: MicrocapSeries;
  /** Combined (main + SME) for reference. */
  all: MicrocapSeries;
  /** Exclusive band counts for the Market Cap–wise Company Breakdown table. */
  breakdown: McapBreakdownBand[];
  as_of: string | null;
};

/**
 * Band schema for the Market Cap–wise breakdown (labels match the classic board).
 * Bounds are exclusive-min / inclusive-max in ₹ Cr so bands do not overlap.
 */
const MCAP_BREAKDOWN_SCHEMA: ReadonlyArray<{
  label: string;
  min_ex: number | null;
  max_inc: number | null;
  category: string;
}> = [
  { label: "> 10,00,000", min_ex: 1_000_000, max_inc: null, category: "Large Cap" },
  { label: "> 1,75,000", min_ex: 175_000, max_inc: 1_000_000, category: "Large Cap" },
  { label: "> 1,00,000", min_ex: 100_000, max_inc: 175_000, category: "Mid Cap" },
  { label: "> 25,000", min_ex: 25_000, max_inc: 100_000, category: "Mid Cap" },
  { label: "> 20,000 & < 25,000", min_ex: 20_000, max_inc: 25_000, category: "Small Cap" },
  { label: "> 10,000 & < 20,000", min_ex: 10_000, max_inc: 20_000, category: "Small Cap" },
  { label: "> 5,000 & < 10,000", min_ex: 5_000, max_inc: 10_000, category: "Small Cap" },
  { label: "> 2,500 & < 5,000", min_ex: 2_500, max_inc: 5_000, category: "Micro Cap" },
  { label: "> 1,000 & < 2,500", min_ex: 1_000, max_inc: 2_500, category: "Micro Cap" },
  { label: "> 500 & < 1,000", min_ex: 500, max_inc: 1_000, category: "Micro Cap and SME" },
  { label: "< 500", min_ex: null, max_inc: 500, category: "Micro Cap and SME" },
];

function isSmeMarket(market: string | null | undefined): boolean {
  const m = (market || "").toUpperCase();
  return m.includes("SME") || m.includes("EMERGE");
}

function cumulative(caps: number[], thresholds: readonly number[]): MicrocapPoint[] {
  const sorted = [...caps].sort((a, b) => a - b);
  return thresholds.map((mcap_cr) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]! <= mcap_cr) lo = mid + 1;
      else hi = mid;
    }
    return { mcap_cr, companies: lo };
  });
}

function series(board: MicrocapBoard, label: string, caps: number[], thresholds: readonly number[]): MicrocapSeries {
  const points = cumulative(caps, thresholds);
  return {
    board,
    label,
    points,
    universe: caps.length,
    at_or_below_max: points[points.length - 1]?.companies ?? 0,
  };
}

function inBand(mcap: number, min_ex: number | null, max_inc: number | null): boolean {
  if (min_ex != null && !(mcap > min_ex)) return false;
  if (max_inc != null && !(mcap <= max_inc)) return false;
  return true;
}

/** Exclusive band counts + category rowspans for the breakdown table. */
export function buildMcapBreakdown(caps: number[]): McapBreakdownBand[] {
  const counts = MCAP_BREAKDOWN_SCHEMA.map((b) => ({
    ...b,
    companies: caps.reduce((n, c) => n + (inBand(c, b.min_ex, b.max_inc) ? 1 : 0), 0),
  }));

  const out: McapBreakdownBand[] = [];
  let i = 0;
  while (i < counts.length) {
    const cat = counts[i]!.category;
    let j = i + 1;
    while (j < counts.length && counts[j]!.category === cat) j += 1;
    const rows = j - i;
    let total = 0;
    for (let k = i; k < j; k++) total += counts[k]!.companies;
    for (let k = i; k < j; k++) {
      const b = counts[k]!;
      out.push({
        label: b.label,
        min_ex: b.min_ex,
        max_inc: b.max_inc,
        companies: b.companies,
        category: cat,
        category_rows: k === i ? rows : 0,
        category_total: k === i ? total : null,
      });
    }
    i = j;
  }
  return out;
}

/**
 * Cumulative company counts by market-cap threshold, split into Main board (NSE/BSE)
 * and SME (NSE SME / BSE SME / Emerge).
 */
export function buildMicrocapDistribution(
  thresholds: readonly number[] = MICROCAP_THRESHOLDS_CR,
): MicrocapDistribution {
  const map = loadMetricsMap();
  const main: number[] = [];
  const sme: number[] = [];
  let asOf: string | null = null;
  for (const row of map.values()) {
    const c = row.market_cap_cr;
    if (c == null || !(c > 0) || !Number.isFinite(c)) continue;
    if (isSmeMarket(row.market)) sme.push(c);
    else main.push(c);
    if (!asOf || row.fetched_at > asOf) asOf = row.fetched_at;
  }
  const allCaps = main.concat(sme);
  return {
    main: series("main", "Main board", main, thresholds),
    sme: series("sme", "SME", sme, thresholds),
    all: series("main", "All", allCaps, thresholds),
    breakdown: buildMcapBreakdown(allCaps),
    as_of: asOf,
  };
}
