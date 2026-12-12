/**
 * Cycle Map: the stocks behind its counts. Same universe and rules as the breadth
 * reading (value-tools buildHeadwinds): Stocks Scan rows, Screener sector › leaf as
 * the industry, close vs its 50-day average from the Rotation price cache. Reads
 * cached closes only (no fetch), so a stock without cached prices shows "—".
 */
import { cachedRotationCloses } from "./rotation-bars";
import { buildScannerData, type ScanRow } from "./scanner";
import { loadScreenerIndustryMap } from "./screener-industries";
import { listRotationSectors } from "./sector-rotation";
import { rotationFetchYears } from "./sector-rotation-series";
import { isRightsOrPartlyPaid } from "./listing-name-match";
import { WIND } from "./value-tools";

export type CycleStock = {
  ticker: string;
  name: string;
  market: string;
  industry: string | null;
  sector: string | null;
  mcap: number | null;
  price: number | null;
  /** Close above its 50-day average (the breadth rule); null without enough cached closes. */
  above50: boolean | null;
  /** % from the close 3 calendar months back. */
  ret3m: number | null;
  web: string | null;
};

type Bar = { date: string; close: number };
const DAY = 86_400_000;

/** Same as value-tools smaCalendar: closes in the last 72 calendar days, at least 35 of them. */
function sma(bars: Bar[]): number | null {
  const end = Date.parse(`${bars[bars.length - 1]!.date}T00:00:00Z`);
  const from = end - WIND.smaCalendarDays * DAY;
  let sum = 0;
  let n = 0;
  for (let k = bars.length - 1; k >= 0; k--) {
    if (Date.parse(`${bars[k]!.date}T00:00:00Z`) <= from) break;
    sum += bars[k]!.close;
    n++;
  }
  return n >= WIND.smaMinCloses ? sum / n : null;
}

function ret3m(bars: Bar[]): number | null {
  const last = bars[bars.length - 1]!;
  const d = new Date(`${last.date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 3);
  const want = d.getTime();
  for (let k = bars.length - 1; k >= 0; k--) {
    const t = Date.parse(`${bars[k]!.date}T00:00:00Z`);
    if (t > want) continue;
    return (want - t) / DAY <= WIND.ret3mSlackDays && bars[k]!.close > 0 ? (last.close / bars[k]!.close - 1) * 100 : null;
  }
  return null;
}

/** Screener sector › leaf for every ticker (value-tools valueTaxonomy). */
function taxonomy(): Map<string, { sector: string; industry: string }> {
  const out = new Map<string, { sector: string; industry: string }>();
  for (const [t, row] of loadScreenerIndustryMap()) {
    const sector = (row.sector || "").trim();
    const leaf = (row.sub_sector || "").trim() || (row.industry || "").trim();
    if (sector && leaf) out.set(t.toUpperCase(), { sector, industry: leaf });
  }
  return out;
}

function toStock(r: ScanRow, tax: { sector: string; industry: string } | undefined, years: number): CycleStock {
  const bars = cachedRotationCloses(r.t, r.market || "NSE", years);
  const avg = bars.length ? sma(bars) : null;
  return {
    ticker: r.t,
    name: r.name,
    market: r.market,
    industry: tax?.industry ?? r.industry,
    sector: tax?.sector ?? r.sector,
    mcap: r.mcap,
    price: bars.length ? bars[bars.length - 1]!.close : r.price,
    above50: avg == null ? null : bars[bars.length - 1]!.close > avg,
    ret3m: bars.length ? ret3m(bars) : null,
    web: r.web,
  };
}

const byMcap = (a: CycleStock, b: CycleStock) => (b.mcap ?? -1) - (a.mcap ?? -1);

/** Stocks in any of these Screener industries and / or these Sector Trend baskets, biggest first. */
export function cycleStocks(opts: { industries?: string[]; baskets?: string[] }): CycleStock[] {
  const tax = taxonomy();
  const years = rotationFetchYears();
  const inds = new Set(opts.industries ?? []);
  const fromBaskets = new Set<string>();
  if (opts.baskets?.length) {
    const want = new Set(opts.baskets);
    for (const s of listRotationSectors()) if (want.has(s.id)) for (const m of s.members) fromBaskets.add(m.ticker.toUpperCase());
  }
  const out: CycleStock[] = [];
  for (const r of buildScannerData().rows) {
    if (isRightsOrPartlyPaid(r.t, r.name)) continue;
    const t = tax.get(r.t.toUpperCase());
    if ((t && inds.has(t.industry)) || fromBaskets.has(r.t.toUpperCase())) out.push(toStock(r, t, years));
  }
  return out.sort(byMcap);
}

/**
 * Where the two readings agree: stocks whose Screener industry is out of favour (3Y / 5Y)
 * but in an upcycle now, and whose Sector Trend basket is Improving (1Y below the Nifty,
 * 3M above it). Each stock carries the basket that put it there.
 */
export function commonStocks(
  industries: string[],
  baskets: Array<{ id: string; label: string; entering: boolean }>,
): Array<CycleStock & { basket: string; entering: boolean }> {
  if (!industries.length || !baskets.length) return [];
  const tax = taxonomy();
  const years = rotationFetchYears();
  const inds = new Set(industries);
  const basketOf = new Map<string, { label: string; entering: boolean }>();
  const want = new Map(baskets.map((b) => [b.id, b]));
  for (const s of listRotationSectors()) {
    const b = want.get(s.id);
    if (!b) continue;
    for (const m of s.members) {
      const k = m.ticker.toUpperCase();
      const had = basketOf.get(k);
      if (!had || (b.entering && !had.entering)) basketOf.set(k, { label: b.label, entering: b.entering });
    }
  }
  const out: Array<CycleStock & { basket: string; entering: boolean }> = [];
  for (const r of buildScannerData().rows) {
    const k = r.t.toUpperCase();
    const t = tax.get(k);
    const b = basketOf.get(k);
    if (!t || !b || !inds.has(t.industry) || isRightsOrPartlyPaid(r.t, r.name)) continue;
    out.push({ ...toStock(r, t, years), basket: b.label, entering: b.entering });
  }
  return out.sort(byMcap);
}
