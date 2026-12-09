import { loadAllCompanies } from "./db";
import { isRightsOrPartlyPaid } from "./listing-name-match";
import { currentLockout } from "./lockout";
import { loadMetricsMap } from "./metrics";
import { rotationBarsRefreshing, rotationCloses, type Close } from "./rotation-bars";
import { runConcurrent } from "./scrape-pool";
import { listRotationSectors, type SectorMember } from "./sector-rotation";
import { rotationFetchYears } from "./sector-rotation-series";
import { openSqliteNamed } from "./sqlite-utils";
import { masterLabels } from "./stock-master";

/** NSE listing dates saved in strategy.db (read only), for the IPO base screen. */
function listingDates(): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const db = openSqliteNamed("strategy.db", { readonly: true });
    try {
      for (const r of db.prepare("SELECT ticker, listing_date FROM ipo_listing_dates").all() as Array<{ ticker: string; listing_date: string }>)
        out.set(r.ticker.toUpperCase(), r.listing_date);
    } finally {
      db.close();
    }
  } catch {
    /* none saved: no IPO base tags */
  }
  return out;
}

/**
 * Breakouts: stocks closing today at (−1%) or just above (up to +5%) the
 * highest close of a base, from the cached daily closes (rotation_bars.db).
 *
 * Anatomy funnel (“How we narrow the market down”) then screen tags:
 *   Multi-year   52+ week base, above 200-day, RS 60+ (universe already RS 70+)
 *   IPO base     listed &lt; 50 weeks, any qualifying base, holding 50-day (RS/200-day waived)
 *   VCP          3+ weeks, shallower pullbacks, ATR% + volume ≤ 0.9× first half
 *   Blue sky     all-time high pivot, 2+ years of history
 *   Cup w/ handle  U-shaped base 12–35% deep, 7+ weeks, handle ≤ 12% in the cup's upper half; breaks the handle high
 *   Flat base    5+ weeks, ≤ 15% deep, after a 20%+ advance
 *   Double bottom  W: two lows 2+ weeks apart, the second within −5% … +2% of the first; breaks the middle peak
 *   High tight flag  +90% in ≤ 8 weeks, then a 3–5 week flag 10–25% deep; breaks the flag high
 *   Inverse H&S  three lows, the middle deepest, shoulders within 8%; breaks the neckline
 *   Ascending base  three 8–22% pullbacks in 8–18 weeks, each low and high above the last; breaks the third high
 *   Base on base  a 5+ week base sitting on an earlier base's pivot after a 3–25% advance within 8 weeks; breaks the upper base
 *   No named     any other qualifying base breakout
 * Plus Lockout rallies (liquidity only — see lockout.ts).
 */
export const BO_RULES = {
  /** Today within this much below the pivot still counts as "at its pivot". */
  belowPct: 1,
  /** Further above than this is extended, not a breakout. */
  abovePct: 5,
  /** Real base: 3+ weeks. */
  minBaseDays: 15,
  /** The base must have pulled back at least this far from the pivot. */
  minDepthPct: 5,
  /** Never deeper than this (anatomy). */
  maxDepthPct: 35,
  /** Coiling within this % of the pivot before/at breakout. */
  nearPivotPct: 20,
  multiYearDays: 252,
  multiYearRs: 60,
  /** VCP: base of 3+ weeks with 2+ pullbacks, each shallower than the one before, the last ≤ 10%. */
  vcpMinDays: 15,
  vcpLastDepthPct: 10,
  /** A pullback counts once price turns back up this much from its low (smaller wiggles are noise). */
  vcpSwingPct: 3,
  /** 2nd-half ATR% (close-to-close) and volume ≤ this × 1st half. */
  coilRatio: 0.9,
  /** IPO base: under 50 weeks on the market (calendar days). */
  ipoMaxDays: 50 * 7,
  /** Blue sky needs this much history to mean "all-time". */
  blueSkyMinBars: 500,
  blueSkyRs: 70,
  relVolDays: 50,
  /** Universe liquidity / leadership. Mcap floor is UI-only (no hard gate). */
  minMcapCr: 0,
  minDailyValueCr: 1,
  universeRs: 70,
  /** Within this % of the 52-week high. */
  withinHighPct: 30,
  sma50: 50,
  sma200: 200,
  /** Cup with handle (closes only). */
  cupMinDays: 35,
  /** Cups and double bottoms longer than 65 weeks are long bases, not these patterns. */
  patternMaxDays: 325,
  cupMinDepthPct: 12,
  cupMaxDepthPct: 35,
  /** Right side back within this % of the left lip before the handle. */
  cupRecoverPct: 10,
  handleMinDays: 5,
  handleMaxDays: 25,
  handleMaxDepthPct: 12,
  /** Flat base. */
  flatMinDays: 25,
  flatMaxDepthPct: 15,
  /** Prior advance into a flat base: pivot ≥ this % above the low of the 3 months before it. */
  flatPriorGainPct: 20,
  /** Double bottom. */
  dblMinDays: 35,
  dblLowsApartDays: 10,
  /** Second low vs first: from −5% (undercut) to +2%. */
  dblUndercutPct: 5,
  dblAbovePct: 2,
  /** Middle peak at least this % above the lows. */
  dblPeakPct: 8,
  /** High tight flag. */
  htfPoleGainPct: 90,
  htfPoleMaxDays: 40,
  htfFlagMinDays: 15,
  htfFlagMaxDays: 25,
  htfFlagMinDepthPct: 10,
  htfFlagMaxDepthPct: 25,
  /** Swing size for pattern turning points (closes). */
  swingPct: 4,
  /** Inverse head and shoulders. */
  ihsMinDays: 30,
  ihsShoulderPct: 8,
  /** Head at least this % under both shoulders. */
  ihsHeadPct: 3,
  /** Neckline peaks at least this % above the shoulders. */
  ihsPeakPct: 5,
  ihsLegDays: 5,
  /** Ascending base. */
  ascMinDays: 40,
  ascMaxDays: 90,
  ascMinPullbackPct: 8,
  ascMaxPullbackPct: 22,
  /** Base on base. */
  bobMinDays: 25,
  bobMaxDepthPct: 25,
  bobLowerMinDays: 25,
  bobLowerMinDepthPct: 8,
  bobLowerMaxDepthPct: 35,
  /** Upper pivot 3–25% above the lower one; upper base low at most 7% under it. */
  bobMinAdvancePct: 3,
  bobMaxAdvancePct: 25,
  bobSitPct: 7,
  bobLookback: 200,
  /** The upper base starts within this many sessions of the lower breakout. */
  bobMaxRunDays: 40,
  /** Keep a breakout on the board this many sessions (today inclusive), like StockScans “All 3 days”. */
  freshSessions: 3,
} as const;

export type BoScreen = "multi" | "ipo" | "vcp" | "blue" | "cup" | "flat" | "dbl" | "htf" | "ihs" | "asc" | "bob" | "none";

export type BoRow = {
  ticker: string;
  name: string;
  market: string;
  industry: string | null;
  sector: string | null;
  website: string | null;
  mcap_cr: number | null;
  price: number;
  day_pct: number | null;
  rel_vol: number | null;
  /** Breakout pivot; null when the stock is only in the list for a lockout rally. */
  pivot: number | null;
  /** Today's close vs the pivot, % (the breakout session's when that is today). */
  above_pct: number | null;
  base_weeks: number | null;
  rs: number | null;
  /** Breakout screen; null = not breaking out (lockout rally only). */
  screen: BoScreen | null;
  also: BoScreen[];
  /** Session the breakout printed (may be 1–2 days before as-of when still “fresh”). */
  breakout_date: string | null;
  /** Lockout rally running now. */
  lockout: { green: number; gain_pct: number; start: string; from_price: number; weeks: number; base_weeks: number } | null;
  /** Closes for the sparkline (≤ 120 points) and where the base starts in it. */
  chart: number[];
  base_from: number;
  /** Chart patterns' turning points, as [chart index, price], to draw as a dotted outline. */
  shapes: Array<{ kind: BoScreen; pts: Array<[number, number]> }>;
};

/** A pattern's turning points by date (survives re-slicing the series). */
type ShapeAt = { kind: BoScreen; pts: Array<{ d: string; v: number }> };

export type BoResult = {
  date: string | null;
  rows: BoRow[];
  universe: number;
  refreshing: number;
  rules: typeof BO_RULES;
};

function uniqueMembers(): SectorMember[] {
  const seen = new Map<string, SectorMember>();
  for (const sec of listRotationSectors())
    for (const m of sec.members) {
      const t = m.ticker.toUpperCase();
      if (seen.has(t) || isRightsOrPartlyPaid(m.ticker, m.name)) continue;
      seen.set(t, m);
    }
  return [...seen.values()];
}

/** IBD-style weighted return: 40% last 3 months, 20% each of the three before. */
function rsRaw(s: Close[]): number | null {
  const t = s.length - 1;
  if (t < 252) return null;
  const r = (back: number) => s[t]!.close / s[t - back]!.close - 1;
  return 0.4 * r(63) + 0.2 * r(126) + 0.2 * r(189) + 0.2 * r(252);
}

function avgVol(s: Close[], from: number, to: number): number | null {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, from); i < to; i++) {
    const v = s[i]!.volume;
    if (v != null && v > 0) {
      sum += v;
      n++;
    }
  }
  return n ? sum / n : null;
}

/** Mean |day % move| over [from, to) — close-only ATR% proxy. */
function avgAbsRetPct(s: Close[], from: number, to: number): number | null {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(from + 1, 1); i < to; i++) {
    const a = s[i - 1]!.close;
    const b = s[i]!.close;
    if (a > 0) {
      sum += Math.abs(b / a - 1) * 100;
      n++;
    }
  }
  return n ? sum / n : null;
}

/** SMA of closes ending at index `at` (inclusive), or null. */
function smaAt(s: Close[], at: number, period: number): number | null {
  if (at + 1 < period) return null;
  let sum = 0;
  for (let i = at - period + 1; i <= at; i++) sum += s[i]!.close;
  return sum / period;
}

/** Average ₹ Cr traded per day over the last `days` sessions (close × volume / 1e7). */
function avgDailyValueCr(s: Close[], days = 20): number | null {
  const t = s.length;
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, t - days); i < t; i++) {
    const v = s[i]!.volume;
    if (v != null && v > 0 && s[i]!.close > 0) {
      sum += (s[i]!.close * v) / 1e7;
      n++;
    }
  }
  return n ? sum / n : null;
}

/** Highest close in the last `lookback` bars (default ~52 weeks). */
function recentHigh(s: Close[], lookback = 252): number {
  const t = s.length - 1;
  let hi = -Infinity;
  for (let i = Math.max(0, t - lookback + 1); i <= t; i++) hi = Math.max(hi, s[i]!.close);
  return hi;
}

/**
 * Coiling quietly: 2nd half of the base has ATR% and volume ≤ coilRatio × 1st half.
 * Missing volume → ATR-only; missing both halves → false.
 */
export function isCoiling(s: Close[], from: number, to: number): boolean {
  const len = to - from;
  if (len < 6) return false;
  const mid = from + Math.floor(len / 2);
  const a1 = avgAbsRetPct(s, from, mid);
  const a2 = avgAbsRetPct(s, mid, to);
  if (a1 == null || a2 == null || a1 <= 0) return false;
  if (a2 > a1 * BO_RULES.coilRatio) return false;
  const v1 = avgVol(s, from, mid);
  const v2 = avgVol(s, mid, to);
  if (v1 != null && v1 > 0 && v2 != null && v2 > v1 * BO_RULES.coilRatio) return false;
  return true;
}

/**
 * Pullbacks inside the base, oldest first, as % depth: from each swing high to the lowest close
 * before price turns back up by vcpSwingPct (closes only).
 */
export function basePullbacks(s: Close[], from: number, to: number): number[] {
  const rev = BO_RULES.vcpSwingPct / 100;
  const out: number[] = [];
  let peak = s[from]!.close;
  let trough = peak;
  let down = true;
  for (let i = from + 1; i < to; i++) {
    const c = s[i]!.close;
    if (down) {
      if (c < trough) trough = c;
      else if (c >= trough * (1 + rev)) {
        out.push((1 - trough / peak) * 100);
        down = false;
        peak = c;
      }
    } else if (c > peak) peak = c;
    else if (c <= peak * (1 - rev)) {
      down = true;
      trough = c;
    }
  }
  if (down && trough < peak) out.push((1 - trough / peak) * 100);
  return out;
}

/** VCP: shallower pullbacks + last ≤ 10% + ATR/volume coil. */
function isVcp(s: Close[], pivotIdx: number, t: number): boolean {
  const len = t - pivotIdx;
  if (len < BO_RULES.vcpMinDays) return false;
  if (!isCoiling(s, pivotIdx, t)) return false;
  const all = basePullbacks(s, pivotIdx, t).filter((d) => d >= 1);
  if (!all.length) return false;
  const deepest = all.indexOf(Math.max(...all));
  const dips = all.slice(deepest);
  if (dips.length < 2) return false;
  for (let i = 1; i < dips.length; i++) if (dips[i]! > dips[i - 1]! * 1.1) return false;
  const last = dips[dips.length - 1]!;
  if (last > Math.min(...dips.slice(0, -1)) || last > BO_RULES.vcpLastDepthPct) return false;
  return true;
}

/** Index of the lowest close in [from, to). */
function lowIdx(s: Close[], from: number, to: number): number {
  let k = from;
  for (let i = from + 1; i < to; i++) if (s[i]!.close < s[k]!.close) k = i;
  return k;
}

/** Index of the highest close in [from, to). */
function highIdx(s: Close[], from: number, to: number): number {
  let k = from;
  for (let i = from + 1; i < to; i++) if (s[i]!.close > s[k]!.close) k = i;
  return k;
}

/**
 * Cup with handle: base from the left lip (p) to today (t). The cup's low sits
 * in its middle with time spent near it (a U, not a V); the right side climbs
 * back within cupRecoverPct of the lip; then a handle of 1–5 weeks pulls back
 * ≤ handleMaxDepthPct, staying in the cup's upper half; today closes above the
 * handle high.
 */
function isCupHandle(s: Close[], p: number, t: number): number[] | null {
  const R = BO_RULES;
  if (t - p < R.cupMinDays || t - p > R.patternMaxDays) return null;
  const lip = s[p]!.close;
  const c = s[t]!.close;
  // Handle: the right-side high before the last handleMinDays sessions, then the pullback after it.
  for (let h = t - R.handleMinDays; h >= Math.max(p + 10, t - R.handleMaxDays); h--) {
    const lo = lowIdx(s, p + 1, h);
    const low = s[lo]!.close;
    const depth = (1 - low / lip) * 100;
    if (depth < R.cupMinDepthPct || depth > R.cupMaxDepthPct) continue;
    const span = h - p;
    // Low in the middle 70% of the cup, and 3+ sessions in its bottom third (U, not V).
    if (lo < p + span * 0.15 || lo > p + span * 0.85) continue;
    const third = low + (lip - low) / 3;
    let bottom = 0;
    for (let i = p; i <= h; i++) if (s[i]!.close <= third) bottom++;
    if (bottom < 3) continue;
    const hi = highIdx(s, lo, h + 1);
    const right = s[hi]!.close;
    if (hi < h - 2 || right < lip * (1 - R.cupRecoverPct / 100)) continue;
    const hl = lowIdx(s, hi + 1, t);
    const handleLow = s[hl]!.close;
    const handleDepth = (1 - handleLow / right) * 100;
    if (handleDepth < 1 || handleDepth > R.handleMaxDepthPct) continue;
    if (handleLow < low + (lip - low) / 2) continue;
    if (t - hi - 1 < R.handleMinDays) continue;
    if (c > right) return [p, lo, hi, hl, t];
  }
  return null;
}

/** Flat base: 5+ weeks, ≤ 15% deep, after a 20%+ advance into the pivot. */
function isFlatBase(s: Close[], p: number, t: number, depth: number): boolean {
  const R = BO_RULES;
  if (t - p < R.flatMinDays || depth > R.flatMaxDepthPct) return false;
  const from = Math.max(0, p - 63);
  if (p - from < 20) return false;
  const priorLow = s[lowIdx(s, from, p)]!.close;
  return s[p]!.close >= priorLow * (1 + R.flatPriorGainPct / 100);
}

/**
 * Double bottom: two lows 2+ weeks apart inside the base, the second from 5%
 * under to 2% over the first; the middle peak between them is 8%+ above the
 * lows; today closes above that middle peak, first time since the second low.
 */
function isDoubleBottom(s: Close[], p: number, t: number): number[] | null {
  const R = BO_RULES;
  if (t - p < R.dblMinDays || t - p > R.patternMaxDays) return null;
  const c = s[t]!.close;
  for (let m = p + 5; m <= t - 5; m++) {
    const a = lowIdx(s, p + 1, m);
    const b = lowIdx(s, m, t);
    if (b - a < R.dblLowsApartDays) continue;
    const l1 = s[a]!.close;
    const l2 = s[b]!.close;
    if (l2 < l1 * (1 - R.dblUndercutPct / 100) || l2 > l1 * (1 + R.dblAbovePct / 100)) continue;
    const mid = highIdx(s, a, b + 1);
    const peak = s[mid]!.close;
    if (peak < Math.max(l1, l2) * (1 + R.dblPeakPct / 100)) continue;
    if (c <= peak) continue;
    // First close through the middle peak since the second low.
    let earlier = false;
    for (let i = b + 1; i < t; i++) if (s[i]!.close > peak) earlier = true;
    if (!earlier) return [p, a, mid, b, t];
  }
  return null;
}

type Swing = { i: number; v: number; hi: boolean };

/**
 * Turning points of the closes in [from, to]: a high (low) is confirmed once
 * price falls (rises) pct% from it. The last point is the unconfirmed extreme.
 */
function swings(s: Close[], from: number, to: number, pct: number): Swing[] {
  const r = pct / 100;
  const out: Swing[] = [];
  let dir = 0;
  let ext = from;
  for (let i = from + 1; i <= to; i++) {
    const c = s[i]!.close;
    if (dir === 0) {
      if (c >= s[from]!.close * (1 + r)) {
        out.push({ i: from, v: s[from]!.close, hi: false });
        dir = 1;
        ext = i;
      } else if (c <= s[from]!.close * (1 - r)) {
        out.push({ i: from, v: s[from]!.close, hi: true });
        dir = -1;
        ext = i;
      }
    } else if (dir === 1) {
      if (c > s[ext]!.close) ext = i;
      else if (c <= s[ext]!.close * (1 - r)) {
        out.push({ i: ext, v: s[ext]!.close, hi: true });
        dir = -1;
        ext = i;
      }
    } else if (c < s[ext]!.close) ext = i;
    else if (c >= s[ext]!.close * (1 + r)) {
      out.push({ i: ext, v: s[ext]!.close, hi: false });
      dir = 1;
      ext = i;
    }
  }
  if (dir !== 0) out.push({ i: ext, v: s[ext]!.close, hi: dir === 1 });
  return out;
}

/**
 * Inverse head and shoulders: the last five turning points before today's
 * up-leg are low (left shoulder), high, low (head), high, low (right shoulder).
 * Head 3%+ under both shoulders, shoulders within 8% of each other, the two
 * highs 5%+ above them; today is the first close above the neckline through
 * those highs.
 */
function isInverseHs(s: Close[], p: number, t: number): number[] | null {
  const R = BO_RULES;
  if (t - p < R.ihsMinDays || t - p > R.patternMaxDays) return null;
  const sw = swings(s, p, t, R.swingPct);
  const n = sw.length;
  if (n < 6 || !sw[n - 1]!.hi || sw[n - 1]!.i !== t) return null;
  const [ls, p1, hd, p2, rs] = sw.slice(n - 6, n - 1) as [Swing, Swing, Swing, Swing, Swing];
  if (ls.hi || !p1.hi || hd.hi || !p2.hi || rs.hi) return null;
  if (hd.v > ls.v * (1 - R.ihsHeadPct / 100) || hd.v > rs.v * (1 - R.ihsHeadPct / 100)) return null;
  if (Math.abs(ls.v / rs.v - 1) * 100 > R.ihsShoulderPct) return null;
  const sh = Math.max(ls.v, rs.v);
  if (p1.v < sh * (1 + R.ihsPeakPct / 100) || p2.v < sh * (1 + R.ihsPeakPct / 100)) return null;
  if (hd.i - ls.i < R.ihsLegDays || rs.i - hd.i < R.ihsLegDays) return null;
  const neck = (i: number) => p1.v + ((p2.v - p1.v) * (i - p1.i)) / (p2.i - p1.i);
  if (s[t]!.close <= neck(t)) return null;
  for (let i = rs.i + 1; i < t; i++) if (s[i]!.close > neck(i)) return null;
  return [ls.i, p1.i, hd.i, p2.i, rs.i, t];
}

/**
 * Ascending base: in the last 8–18 weeks, three pullbacks of 8–22% (high,
 * low × 3), each high and each low above the one before; today closes above
 * the third high, the highest close since.
 */
function isAscendingBase(s: Close[], t: number): number[] | null {
  const R = BO_RULES;
  const from = Math.max(0, t - R.ascMaxDays - 10);
  const sw = swings(s, from, t, R.swingPct);
  const n = sw.length;
  if (n < 8 || !sw[n - 1]!.hi || sw[n - 1]!.i !== t) return null;
  const legs = sw.slice(n - 7, n - 1);
  if (legs.some((x, k) => x.hi !== (k % 2 === 0))) return null;
  const [h1, l1, h2, l2, h3, l3] = legs as [Swing, Swing, Swing, Swing, Swing, Swing];
  if (!(h2.v > h1.v && h3.v > h2.v && l2.v > l1.v && l3.v > l2.v)) return null;
  for (const [h, l] of [[h1, l1], [h2, l2], [h3, l3]] as const) {
    const d = (1 - l.v / h.v) * 100;
    if (d < R.ascMinPullbackPct || d > R.ascMaxPullbackPct) return null;
  }
  const span = t - h1.i;
  if (span < R.ascMinDays || span > R.ascMaxDays) return null;
  if (s[t]!.close <= h3.v) return null;
  for (let i = h3.i + 1; i < t; i++) if (s[i]!.close > h3.v) return null;
  return [h1.i, l1.i, h2.i, l2.i, h3.i, l3.i, t];
}

/**
 * Base on base: the current base (5+ weeks, ≤ 25% deep) sits on an earlier
 * base. The earlier base: a high (lower pivot) with 5+ weeks below it, 8–35%
 * deep, then a close through it; the advance from there to the current pivot
 * is only 3–25%, and the current base's low holds within 7% of the lower pivot.
 */
function isBaseOnBase(s: Close[], p: number, t: number, low: number): number[] | null {
  const R = BO_RULES;
  if (t - p < R.bobMinDays) return null;
  const pivot = s[p]!.close;
  if ((1 - low / pivot) * 100 > R.bobMaxDepthPct) return null;
  for (let j = p - R.bobLowerMinDays; j >= Math.max(5, p - R.bobLookback); j--) {
    const p0 = s[j]!.close;
    if (pivot < p0 * (1 + R.bobMinAdvancePct / 100) || pivot > p0 * (1 + R.bobMaxAdvancePct / 100)) continue;
    if (low < p0 * (1 - R.bobSitPct / 100)) continue;
    // j is the high of its neighbourhood.
    let peak = true;
    for (let i = j - 5; i <= j + 5; i++) if (s[i]!.close > p0) peak = false;
    if (!peak) continue;
    let k = j + 1;
    while (k < p && s[k]!.close <= p0) k++;
    if (k >= p || k - j < R.bobLowerMinDays || p - k > R.bobMaxRunDays) continue;
    // Only a small advance after the lower breakout: nothing above the upper pivot in between.
    if (s[highIdx(s, k, p)]!.close > pivot) continue;
    const lo = lowIdx(s, j + 1, k);
    const d = (1 - s[lo]!.close / p0) * 100;
    if (d < R.bobLowerMinDepthPct || d > R.bobLowerMaxDepthPct) continue;
    return [j, lo, k, p, lowIdx(s, p + 1, t), t];
  }
  return null;
}

/** High tight flag: +90% in ≤ 8 weeks into the pivot, then a 3–5 week flag 10–25% deep. */
function isHighTightFlag(s: Close[], p: number, t: number, depth: number): number[] | null {
  const R = BO_RULES;
  const flag = t - p;
  if (flag < R.htfFlagMinDays || flag > R.htfFlagMaxDays) return null;
  if (depth < R.htfFlagMinDepthPct || depth > R.htfFlagMaxDepthPct) return null;
  const from = Math.max(0, p - R.htfPoleMaxDays);
  if (p - from < 10) return null;
  const pl = lowIdx(s, from, p);
  if (s[p]!.close < s[pl]!.close * (1 + R.htfPoleGainPct / 100)) return null;
  return [pl, p, lowIdx(s, p + 1, t), t];
}

function sparkline(
  s: Close[],
  from: number,
  baseIdx: number,
  shapes: ShapeAt[] = [],
): { chart: number[]; base_from: number; shapes: BoRow["shapes"] } {
  const slice = s.slice(from).map((b) => b.close);
  const step = Math.max(1, Math.ceil(slice.length / 120));
  const chart: number[] = [];
  for (let i = 0; i < slice.length; i += step) chart.push(slice[i]!);
  if ((slice.length - 1) % step) chart.push(slice[slice.length - 1]!);
  // Chart x of a series index: the last point is the last close even when the step skips it.
  const last = slice.length - 1;
  const xOf = (i: number) => (i - from >= last ? chart.length - 1 : (i - from) / step);
  const at = new Map(s.map((b, i) => [b.date, i] as const));
  const mapped = shapes
    .map((sh) => ({
      kind: sh.kind,
      pts: sh.pts
        .map((p) => at.get(p.d))
        .map((i, k) => (i == null || i < from ? null : ([xOf(i), sh.pts[k]!.v] as [number, number])))
        .filter((x): x is [number, number] => x != null),
    }))
    .filter((sh) => sh.pts.length >= 2);
  return { chart, base_from: Math.min(chart.length - 1, Math.round((baseIdx - from) / step)), shapes: mapped };
}

/** Earliest series index any shape needs (so the chart starts before it). */
function shapesStart(s: Close[], shapes: ShapeAt[]): number {
  let first = Infinity;
  const at = new Map(s.map((b, i) => [b.date, i] as const));
  for (const sh of shapes) for (const p of sh.pts) first = Math.min(first, at.get(p.d) ?? Infinity);
  return first;
}

type Hit = Omit<BoRow, "ticker" | "name" | "market" | "industry" | "sector" | "website" | "mcap_cr" | "rs" | "lockout"> & {
  /** Pattern turning points by date, to redraw them on a rebuilt chart (not sent). */
  shapes_at?: ShapeAt[];
};

function dayStats(s: Close[]): { price: number; day_pct: number | null; rel_vol: number | null } {
  const t = s.length - 1;
  const c = s[t]!.close;
  const prev = s[t - 1]?.close ?? 0;
  const v50 = avgVol(s, t - BO_RULES.relVolDays, t);
  const vt = s[t]!.volume;
  return { price: c, day_pct: prev > 0 ? (c / prev - 1) * 100 : null, rel_vol: v50 && vt != null ? vt / v50 : null };
}

export type DetectOpts = {
  listing?: string | null;
  /** IBD-style RS 1–99 when known (universe / screen gates). */
  rs?: number | null;
};

/**
 * Breakout today from a base, or null. Applies anatomy base rules (3+ weeks, ≤35% deep,
 * within 20% of pivot) then tags screens. IPO (<50 weeks) waives RS / 200-day and
 * prefers the IPO tag over VCP/none for any qualifying base.
 */
export function detectBreakout(sIn: Close[], opts?: DetectOpts): Hit | null {
  const listing = opts?.listing ?? null;
  const lastIn = sIn[sIn.length - 1];
  const ageMs = listing && lastIn ? Date.parse(lastIn.date) - Date.parse(listing) : null;
  // Under 50 weeks listed. Yahoo often keeps earlier ticker history — trim to listing
  // so pre-IPO bars don't invent multi-year bases or block the IPO tag.
  const youngIpo =
    listing != null && ageMs != null && ageMs >= 0 && ageMs <= BO_RULES.ipoMaxDays * 86_400_000;
  let s = sIn;
  if (youngIpo && listing) {
    const listingMs = Date.parse(listing);
    const start = sIn.findIndex((b) => Date.parse(b.date) >= listingMs);
    if (start > 0) s = sIn.slice(start);
  }

  const t = s.length - 1;
  // Need a prior bar + room for a 3-week base (IPOs can be shorter than 60 sessions).
  if (t < BO_RULES.minBaseDays + 1) return null;
  const c = s[t]!.close;
  const prev = s[t - 1]!.close;
  if (!(c > prev)) return null;
  // Walk back while every close stays within reach of today: the furthest high reached is the pivot.
  const reach = c * (1 + BO_RULES.belowPct / 100);
  let pivot = -Infinity;
  let pivotIdx = -1;
  let k = t - 1;
  for (; k >= 0; k--) {
    const v = s[k]!.close;
    if (v > reach) break;
    if (v > pivot) {
      pivot = v;
      pivotIdx = k;
    }
  }
  const allTime = k < 0;
  const baseDays = t - pivotIdx;
  if (pivotIdx < 0 || baseDays < BO_RULES.minBaseDays) return null;
  const above = (c / pivot - 1) * 100;
  // The first close through the pivot counts however strong the day (closes-only pivots sit below
  // the intraday high); after that, more than abovePct above it is extended, not a breakout.
  if (above < -BO_RULES.belowPct || (above > BO_RULES.abovePct && prev > pivot)) return null;
  // Currently coiling near the pivot (anatomy: within 20%).
  if (c < pivot * (1 - BO_RULES.nearPivotPct / 100)) return null;
  let low = Infinity;
  for (let i = pivotIdx; i < t; i++) low = Math.min(low, s[i]!.close);
  const depth = (1 - low / pivot) * 100;
  if (depth < BO_RULES.minDepthPct) return null;
  const longBase = baseDays >= BO_RULES.multiYearDays;
  // ≤35% depth for normal bases; multi-year coils are often deeper — don't kill them here.
  if (!longBase && depth > BO_RULES.maxDepthPct) return null;

  // Universe “coiling quietly” — waived for IPO and multi-year (anatomy doesn’t require it there).
  if (!youngIpo && !longBase && !isCoiling(s, pivotIdx, t)) return null;

  const sma50 = smaAt(s, t, BO_RULES.sma50);
  const sma200 = smaAt(s, t, BO_RULES.sma200);
  const rs = opts?.rs ?? null;

  // IPO: any qualifying base while listed <50 weeks. Hold 50-day once it exists; before that, waive.
  // (Second bases after the IPO high still count — requiring ATH left the tab empty most days.)
  const ipoSmaOk = sma50 == null ? t + 1 < BO_RULES.sma50 : c >= sma50;
  const ipoOk = youngIpo && ipoSmaOk;

  const tags: BoScreen[] = [];
  // Multi-year: 52+ week base, above 200-day, RS 60+.
  if (longBase && sma200 != null && c >= sma200 && (rs == null || rs >= BO_RULES.multiYearRs)) tags.push("multi");
  if (ipoOk) tags.push("ipo");
  // VCP: prior leadership RS 70+ when known (isVcp includes ATR/volume coil).
  if (isVcp(s, pivotIdx, t) && (rs == null || rs >= BO_RULES.universeRs)) tags.push("vcp");
  // Blue sky: all-time high with enough history, RS 70+.
  if (allTime && s.length >= BO_RULES.blueSkyMinBars && (rs == null || rs >= BO_RULES.blueSkyRs)) tags.push("blue");
  // Named chart patterns (closes only), with their turning points for the chart.
  const shapes: ShapeAt[] = [];
  const shape = (kind: BoScreen, idx: number[]) =>
    shapes.push({ kind, pts: idx.map((i) => ({ d: s[i]!.date, v: s[i]!.close })) });
  const cup = isCupHandle(s, pivotIdx, t);
  if (cup) {
    tags.push("cup");
    shape("cup", cup);
  }
  if (isFlatBase(s, pivotIdx, t, depth)) {
    tags.push("flat");
    // The base as a band: its high (the pivot) and its low.
    const d0 = s[pivotIdx]!.date;
    const d1 = s[t]!.date;
    shapes.push({ kind: "flat", pts: [{ d: d0, v: pivot }, { d: d1, v: pivot }, { d: d1, v: low }, { d: d0, v: low }, { d: d0, v: pivot }] });
  }
  const dbl = isDoubleBottom(s, pivotIdx, t);
  if (dbl) {
    tags.push("dbl");
    shape("dbl", dbl);
  }
  const htf = isHighTightFlag(s, pivotIdx, t, depth);
  if (htf) {
    tags.push("htf");
    shape("htf", htf);
  }
  const ihs = isInverseHs(s, pivotIdx, t);
  if (ihs) {
    tags.push("ihs");
    shape("ihs", ihs);
  }
  const asc = isAscendingBase(s, t);
  if (asc) {
    tags.push("asc");
    shape("asc", asc);
  }
  const bob = isBaseOnBase(s, pivotIdx, t, low);
  if (bob) {
    tags.push("bob");
    shape("bob", bob);
  }

  // Prefer IPO over generic tags for young listings.
  if (ipoOk) {
    const rest = tags.filter((x) => x !== "ipo");
    tags.length = 0;
    tags.push("ipo", ...rest);
  }
  const screen: BoScreen = tags[0] ?? "none";

  const from = Math.max(0, Math.min(pivotIdx - Math.max(15, Math.round(baseDays * 0.3)), shapesStart(s, shapes) - 5));
  return {
    ...dayStats(s),
    pivot,
    above_pct: above,
    base_weeks: Math.round(baseDays / 5),
    screen,
    also: tags.slice(1),
    breakout_date: s[t]!.date,
    ...sparkline(s, from, pivotIdx, shapes),
    shapes_at: shapes,
  };
}

/**
 * Most recent qualifying breakout in the last `freshSessions` bars (today first).
 * Price / day % / rel vol are always from the latest bar so the card stays current.
 */
export function detectFreshBreakout(s: Close[], opts?: DetectOpts): Hit | null {
  const n = s.length;
  if (n < 2) return null;
  const look = Math.min(BO_RULES.freshSessions, n);
  for (let back = 0; back < look; back++) {
    const end = n - 1 - back;
    const hit = detectBreakout(s.slice(0, end + 1), opts);
    if (!hit || hit.pivot == null) continue;
    if (back === 0) return hit;
    // An earlier breakout stays only while today's close holds the pivot (the
    // breakout day's own −1% tolerance); back under it, it failed and drops off.
    const today = s[n - 1]!.close;
    if (today < hit.pivot * (1 - BO_RULES.belowPct / 100)) return null;
    // Rebuild sparkline through today so the card shows the move after the breakout day.
    let pivotIdx = -1;
    for (let i = 0; i <= end; i++) {
      if (Math.abs(s[i]!.close - hit.pivot) < 1e-6) pivotIdx = i;
    }
    if (pivotIdx < 0) pivotIdx = Math.max(0, end - (hit.base_weeks ?? 3) * 5);
    const at = hit.shapes_at ?? [];
    const from = Math.max(0, Math.min(pivotIdx - Math.max(15, Math.round((end - pivotIdx) * 0.3)), shapesStart(s, at) - 5));
    return {
      ...hit,
      ...dayStats(s),
      above_pct: (today / hit.pivot - 1) * 100,
      breakout_date: s[end]!.date,
      ...sparkline(s, from, pivotIdx, at),
    };
  }
  return null;
}

/**
 * Anatomy universe gate. IPO breakouts skip RS 70+ and 200-day (too young);
 * lockout-only rows only need liquidity.
 */
export function passesUniverse(
  s: Close[],
  opts: {
    mcapCr: number | null;
    rs: number | null;
    screen: BoScreen | null;
    /** true = lockout-only (no breakout today). */
    lockoutOnly?: boolean;
  },
): boolean {
  const t = s.length - 1;
  const c = s[t]!.close;
  if ((opts.mcapCr ?? 0) < BO_RULES.minMcapCr) return false;
  const turn = avgDailyValueCr(s);
  if (turn == null || turn < BO_RULES.minDailyValueCr) return false;
  if (opts.lockoutOnly) return true;

  const ipo = opts.screen === "ipo";
  const multi = opts.screen === "multi";
  const sma50 = smaAt(s, t, BO_RULES.sma50);
  if (ipo) {
    // 50-day only once the average exists; RS / 200-day waived for young listings.
    if (sma50 != null && c < sma50) return false;
  } else {
    if (sma50 == null || c < sma50) return false;
    const sma200 = smaAt(s, t, BO_RULES.sma200);
    if (sma200 == null || c < sma200) return false;
    // Multi-year anatomy is RS 60+; other screens use the 70+ leadership floor.
    const needRs = multi ? BO_RULES.multiYearRs : BO_RULES.universeRs;
    if (opts.rs != null && opts.rs < needRs) return false;
  }
  const hi = recentHigh(s);
  if (hi > 0 && c < hi * (1 - BO_RULES.withinHighPct / 100)) return false;
  return true;
}

let cache: { at: number; result: BoResult } | null = null;
const CACHE_MS = 60_000;
export function clearBreakoutCache(): void {
  cache = null;
}

export async function buildBreakouts(): Promise<BoResult> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.result;
  const members = uniqueMembers();
  const years = rotationFetchYears();
  const bars = await runConcurrent(members, 8, async (m) => {
    try {
      return await rotationCloses(m.ticker, m.market, years);
    } catch {
      return [] as Close[];
    }
  });
  // Latest session across the universe: a stock without today's bar is not scanned.
  let date: string | null = null;
  for (const s of bars) {
    const d = s[s.length - 1]?.date;
    if (d && (!date || d > date)) date = d;
  }
  // RS 1–99: percentile of the weighted 12-month return across the universe.
  const raws = bars.map(rsRaw);
  const sorted = raws.filter((x): x is number => x != null).sort((a, b) => a - b);
  const rsOf = (x: number | null): number | null => {
    if (x == null || !sorted.length) return null;
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(1, Math.min(99, Math.round((lo / sorted.length) * 98) + 1));
  };

  const metrics = loadMetricsMap();
  const listed = listingDates();
  const labels = masterLabels();
  const sites = new Map<string, string | null>();
  try {
    for (const c of loadAllCompanies()) sites.set(c.ticker.toUpperCase(), c.website ?? null);
  } catch {
    /* websites optional */
  }

  const rows: BoRow[] = [];
  members.forEach((m, i) => {
    const s = bars[i] ?? [];
    if (!s.length || s[s.length - 1]!.date !== date) return;
    const t = m.ticker.toUpperCase();
    const rs = rsOf(raws[i] ?? null);
    const mcap = metrics.get(t)?.market_cap_cr ?? null;
    const hit = detectFreshBreakout(s, { listing: listed.get(t) ?? null, rs });
    const lo = currentLockout(s);
    if (!hit && !lo) return;
    const lockoutOnly = !hit && !!lo;
    if (
      !passesUniverse(s, {
        mcapCr: mcap,
        rs,
        screen: hit?.screen ?? null,
        lockoutOnly,
      })
    )
      return;
    const lockout = lo ? { green: lo.green, gain_pct: lo.gain_pct, start: lo.start, from_price: lo.from_price, weeks: lo.weeks, base_weeks: lo.base_weeks } : null;
    const body: Hit = hit ?? {
      ...dayStats(s),
      pivot: null,
      above_pct: null,
      base_weeks: null,
      screen: null,
      also: [],
      breakout_date: null,
      ...sparkline(s, Math.max(0, lo!.start_idx - 40), lo!.start_idx),
    };
    const lab = labels.get(t);
    rows.push({
      ticker: t,
      name: m.name,
      market: m.market || "NSE",
      industry: lab?.industry ?? lab?.sector ?? null,
      sector: lab?.sector ?? null,
      website: sites.get(t) ?? null,
      mcap_cr: mcap,
      rs,
      lockout,
      ...(({ shapes_at: _drop, ...rest }) => rest)(body),
    });
  });
  rows.sort((a, b) => (b.rs ?? -1) - (a.rs ?? -1) || (b.base_weeks ?? 0) - (a.base_weeks ?? 0));
  const result: BoResult = { date, rows, universe: members.length, refreshing: rotationBarsRefreshing(), rules: BO_RULES };
  cache = { at: Date.now(), result };
  return result;
}
