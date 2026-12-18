/**
 * Napkin › Reverse DCF: the revenue growth the price implies.
 *
 * Revenue grows at g a year for 8 years from the latest full year; each year's
 * cash flow is the stock's own margin on revenue (median operating margin of its
 * last 5 full years; 9% when it has fewer than 3); year 8 is capitalised with a
 * 5% terminal growth (Gordon); everything is discounted at 13% and divided by
 * the share count (no cash / debt adjustment). The implied CAGR is the g where
 * that value equals today's price.
 *
 * Tradl's "What the price implies" card, whose flat 9% margin this reproduces
 * (Graphite India at ₹868.40, FY26 revenue ₹2,851.72 Cr: 32.98% here, 32.93% there),
 * but with each stock's own margin: a flat 9% made a 26%-margin TCS "need" 23% growth.
 */

export const RDCF_YEARS = 8;
export const RDCF_DISCOUNT = 0.13;
/** Fallback margin (Tradl's), for a stock with under 3 full years of results. */
export const RDCF_MARGIN = 0.09;
export const RDCF_TERMINAL_GROWTH = 0.05;
/** Slider range. */
export const RDCF_MIN_G = 0;
export const RDCF_MAX_G = 0.5;

/** Value per share (₹) at revenue CAGR g; revenue in ₹ Cr, shares in Cr. */
export function rdcfFairValue(revenueCr: number, sharesCr: number, g: number, margin = RDCF_MARGIN): number {
  let rev = revenueCr;
  let pv = 0;
  for (let t = 1; t <= RDCF_YEARS; t++) {
    rev *= 1 + g;
    pv += (margin * rev) / (1 + RDCF_DISCOUNT) ** t;
  }
  const terminal = (margin * rev * (1 + RDCF_TERMINAL_GROWTH)) / (RDCF_DISCOUNT - RDCF_TERMINAL_GROWTH);
  pv += terminal / (1 + RDCF_DISCOUNT) ** RDCF_YEARS;
  return pv / sharesCr;
}

/**
 * The CAGR at which the value equals the price. null below −50% or above 200%
 * (a price the model can't explain with any sensible growth).
 */
export function rdcfImpliedCagr(revenueCr: number, sharesCr: number, price: number, margin = RDCF_MARGIN): number | null {
  if (!(margin > 0)) return null;
  let lo = -0.5;
  let hi = 2;
  const v = (g: number) => rdcfFairValue(revenueCr, sharesCr, g, margin);
  if (v(lo) > price || v(hi) < price) return null;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (v(mid) < price) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Full years the own margin is the median of. */
export const RDCF_MARGIN_YEARS = 5;
/** Fewest full years for an own margin; below this the card falls back to RDCF_MARGIN. */
export const RDCF_MARGIN_MIN_YEARS = 3;

export type RdcfOwnMargin = {
  /** Median operating margin (operating profit ÷ sales) over the last full years, ratio. */
  margin: number;
  years: Array<{ fy: string; opm: number }>;
};

/**
 * The stock's own margin: median operating profit ÷ sales over its last 5 full years
 * (Screener annual P&L). The median keeps one bad or one boom year from setting it.
 * Half-year columns (a change of year-end) are skipped. null under 3 years.
 */
export function rdcfOwnMargin(pl: {
  dates: string[];
  revenue: Array<number | null>;
  operating_profit: Array<number | null>;
}): RdcfOwnMargin | null {
  const mi = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  const full: number[] = [];
  pl.dates.forEach((d, i) => {
    if (!/^\d{4}-\d{2}/.test(d)) return;
    const prev = full.length ? pl.dates[full[full.length - 1]!]! : null;
    if (prev == null || mi(d) - mi(prev) >= 9) full.push(i);
  });
  const years = full
    .filter((i) => (pl.revenue[i] ?? 0) > 0 && pl.operating_profit[i] != null)
    .slice(-RDCF_MARGIN_YEARS)
    .map((i) => ({ fy: `FY${pl.dates[i]!.slice(2, 4)}`, opm: pl.operating_profit[i]! / pl.revenue[i]! }));
  if (years.length < RDCF_MARGIN_MIN_YEARS) return null;
  const s = years.map((y) => y.opm).sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const margin = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  return { margin, years };
}
