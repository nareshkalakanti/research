/**
 * Sector divergence maths — pure, no I/O.
 *
 * LotusDew's webinar (as summarised for this app) describes broad sectors,
 * sub-sectors, comparing sub-sector performance and picking the best and worst.
 * It does not disclose the aggregation formula: equal weight below is this
 * app's reconstruction assumption, and the median is diagnostic only.
 */

/** Days a start or end close may sit before its target date. */
export const PRICE_TOLERANCE_DAYS = 10;

export type PriceBar = { date: string; close: number };

export type ExclusionReason =
  | "no_sector"
  | "no_prices"
  | "no_start"
  | "start_gap"
  | "end_stale"
  | "unverified_jump"
  | "unchecked"
  | "no_exchange_trade"
  | "adjustment_failed"
  | "thin_trading";

export type Return12m =
  | {
      ok: true;
      ret: number;
      start_date: string;
      start_close: number;
      end_date: string;
      end_close: number;
    }
  | { ok: false; reason: Exclude<ExclusionReason, "no_sector"> };

const dayNo = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

/** Same calendar date 12 months earlier (29 Feb → 28 Feb). */
export function twelveMonthsBefore(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return new Date(Date.UTC(y - 1, m - 1, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

function lastOnOrBefore(bars: PriceBar[], date: string): PriceBar | null {
  for (let i = bars.length - 1; i >= 0; i--) {
    const b = bars[i]!;
    if (b.date <= date && b.close > 0) return b;
  }
  return null;
}

/**
 * End = last close on or before `calcDate`; start = last close on or before the
 * date 12 calendar months before `calcDate`. `bars` are oldest → newest.
 */
export function return12m(
  bars: PriceBar[],
  calcDate: string,
  /** Dates where prices had to be rewritten to remove an impossible jump. */
  rewritten: string[] = [],
): Return12m {
  const end = lastOnOrBefore(bars, calcDate);
  if (!end) return { ok: false, reason: "no_prices" };
  if (dayNo(calcDate) - dayNo(end.date) > PRICE_TOLERANCE_DAYS) return { ok: false, reason: "end_stale" };
  const target = twelveMonthsBefore(calcDate);
  const start = lastOnOrBefore(bars, target);
  if (!start) return { ok: false, reason: "no_start" };
  if (dayNo(target) - dayNo(start.date) > PRICE_TOLERANCE_DAYS) return { ok: false, reason: "start_gap" };
  // A return that depends on rewritten prices is not a measured one.
  if (rewritten.some((d) => d > start.date && d <= end.date)) return { ok: false, reason: "unverified_jump" };
  return {
    ok: true,
    ret: (end.close / start.close - 1) * 100,
    start_date: start.date,
    start_close: start.close,
    end_date: end.date,
    end_close: end.close,
  };
}

/** A one-day raw move no ±20% circuit allows: read as a corporate action. */
const beyondCircuit = (q: number) => q < 0.79 || q > 1.22;
/** The app moved this far from the exchange on one day: it applied an adjustment there. */
const ADJUSTMENT_STEP = 0.1;
/** Ex-day factor vs raw price drop can differ by that day's own market move. */
const ACTION_TOLERANCE = 0.22;
/** Without a corporate action, history may only be scaled down a little (dividends). */
const NO_ACTION_RANGE = [0.88, 1.03] as const;

/**
 * Does the adjustment between two closes agree with exchange (raw) prices?
 * F = how much the app scaled the start price relative to the end price. With no
 * corporate action in the window F must be about 1; with one, about the price
 * step the exchange shows.
 */
export function adjustmentAgrees(bars: PriceBar[], trades: PriceBar[], start: string, end: string): boolean {
  return adjustmentCheck(bars, trades, start, end) !== false;
}

/**
 * As `adjustmentAgrees`, telling which case held: "action" = a split / bonus in the
 * window that the app's adjustment matches; "none" = no corporate action at all.
 */
function adjustmentCheck(bars: PriceBar[], trades: PriceBar[], start: string, end: string): "action" | "none" | false {
  const app = new Map(bars.map((b) => [b.date, b.close]));
  const raw = new Map(trades.map((t) => [t.date, t.close]));
  const [a0, a1, r0, r1] = [app.get(start), app.get(end), raw.get(start), raw.get(end)];
  if (!a0 || !a1 || !r0 || !r1) return false;
  const scale = a0 / r0 / (a1 / r1);

  // Moves no circuit allows, and smaller ones the app visibly adjusted for.
  let beyond = 1;
  let applied = 1;
  let anyBeyond = false;
  for (let i = 1; i < trades.length; i++) {
    const prev = trades[i - 1]!;
    const cur = trades[i]!;
    if (cur.date <= start || cur.date > end) continue;
    const q = cur.close / prev.close;
    const [p, c] = [app.get(prev.date), app.get(cur.date)];
    const step = p && c ? c / p / q : 1;
    if (beyondCircuit(q)) {
      beyond *= q;
      anyBeyond = true;
    } else if (Math.abs(q - 1) > ADJUSTMENT_STEP && Math.abs(step - 1) > ADJUSTMENT_STEP && (q - 1) * (step - 1) < 0) {
      applied *= q;
    }
  }
  const actions = beyond * applied;
  if (actions !== 1 && Math.abs(scale / actions - 1) <= ACTION_TOLERANCE) return "action";
  // A single bad bar mid-window also looks like a step, but leaves the two ends in line.
  return !anyBeyond && scale >= NO_ACTION_RANGE[0] && scale <= NO_ACTION_RANGE[1] ? "none" : false;
}

/** Traded on fewer than this share of the window's exchange days: a thin, circuit-driven price. */
export const MIN_TRADED_SHARE = 0.75;

/**
 * `return12m` that also needs a real exchange trade at both ends and an
 * adjustment the exchange's raw prices support. Nothing is substituted.
 * With no split / bonus in the window the exchange's own closes are used
 * (an adjusted feed can lag a day). `exchangeDays(from, to)` counts days the
 * exchange traded in (from, to]; a name trading on too few of them is left out.
 */
export function checkedReturn12m(
  bars: PriceBar[],
  trades: PriceBar[],
  calcDate: string,
  rewritten: string[] = [],
  exchangeDays?: (from: string, to: string) => number,
): Return12m {
  const own = return12m(bars, calcDate, rewritten);
  if (!own.ok) return own;
  if (!return12m(trades, calcDate).ok) return { ok: false, reason: "no_exchange_trade" };
  // Prices carried over days without a trade are not prices.
  const days = new Set(trades.map((t) => t.date));
  const traded = return12m(
    bars.filter((b) => days.has(b.date)),
    calcDate,
    rewritten,
  );
  if (!traded.ok) return traded;
  const check = adjustmentCheck(bars, trades, traded.start_date, traded.end_date);
  if (!check) return { ok: false, reason: "adjustment_failed" };
  if (exchangeDays) {
    const open = exchangeDays(traded.start_date, traded.end_date);
    const n = trades.filter((t) => t.date > traded.start_date && t.date <= traded.end_date).length;
    if (open > 0 && n / open < MIN_TRADED_SHARE) return { ok: false, reason: "thin_trading" };
  }
  if (check === "none") {
    const raw = new Map(trades.map((t) => [t.date, t.close]));
    const [r0, r1] = [raw.get(traded.start_date)!, raw.get(traded.end_date)!];
    return { ...traded, ret: (r1 / r0 - 1) * 100, start_close: r0, end_close: r1 };
  }
  return traded;
}

export function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Add a method here (market-cap weighting needs start-date market caps, not held yet). */
export const AGGREGATIONS = { equal: mean, median } as const;
export type Aggregation = keyof typeof AGGREGATIONS;
export const DEFAULT_AGGREGATION: Aggregation = "equal";

export type CompanyReturn = { ticker: string; name: string; ret: number };

export type GroupStats = {
  /** Companies classified here. */
  companies: number;
  /** Companies with a valid 12M return. */
  n: number;
  /** Selected aggregation — what ranking and divergence use. */
  ret_1y: number | null;
  /** Companies with a 12M gain (return above 0). */
  up_n: number;
  avg_ret_1y: number | null;
  median_ret_1y: number | null;
  best_company: CompanyReturn | null;
  worst_company: CompanyReturn | null;
};

export function groupStats(companies: number, valid: CompanyReturn[], agg: Aggregation): GroupStats {
  const rets = valid.map((c) => c.ret);
  const sorted = [...valid].sort((a, b) => b.ret - a.ret || a.name.localeCompare(b.name));
  return {
    companies,
    n: valid.length,
    ret_1y: AGGREGATIONS[agg](rets),
    up_n: rets.filter((r) => r > 0).length,
    avg_ret_1y: mean(rets),
    median_ret_1y: median(rets),
    best_company: sorted[0] ?? null,
    worst_company: sorted.at(-1) ?? null,
  };
}

export type Poles<T> = {
  high: T | null;
  low: T | null;
  /** Best minus worst, in percentage points; null with fewer than two rankable groups. */
  divergence: number | null;
};

/** Best and worst among groups with at least `minN` valid companies. */
export function poles<T extends { industry: string; n: number; ret_1y: number | null }>(
  groups: T[],
  minN: number,
): Poles<T> {
  const ranked = groups
    .filter((g) => g.n >= minN && g.ret_1y != null)
    .sort((a, b) => b.ret_1y! - a.ret_1y! || a.industry.localeCompare(b.industry));
  const high = ranked[0] ?? null;
  const low = ranked.length >= 2 ? ranked.at(-1)! : null;
  return { high, low, divergence: high && low ? high.ret_1y! - low.ret_1y! : null };
}

/** Sort by return; groups without one always go last. */
export function byReturn<T extends { ret_1y: number | null }>(
  dir: "desc" | "asc",
  name: (x: T) => string,
): (a: T, b: T) => number {
  return (a, b) => {
    if (a.ret_1y == null || b.ret_1y == null)
      return (a.ret_1y == null ? 1 : 0) - (b.ret_1y == null ? 1 : 0) || name(a).localeCompare(name(b));
    return (dir === "desc" ? b.ret_1y - a.ret_1y : a.ret_1y - b.ret_1y) || name(a).localeCompare(name(b));
  };
}
