import { trailingYear } from "./ttm";
import { rotationCloses } from "./rotation-bars";
import { fetchScreenerAllAnnual, screenerPagesTriedSince } from "./screener-annual";
import { screenerBulkDeferred, screenerPausedUntil, ScreenerPausedError } from "./screener-fetch";
import { openSqliteNamed } from "./sqlite-utils";
import { fillHtIvFromYahoo } from "./sector-rotation-board";
import { buildScannerData } from "./scanner";
import { loadCachedQuartersSeries } from "./screener-quarters";
import { rotationFetchYears } from "./sector-rotation-series";
import { govGroupForTicker, govGroupsForUniverse } from "./gov-company-groups";
import { loadScreenerIndustryMap } from "./screener-industries";
import { loadStockscansIndustry } from "./stockscans";
import { loadHtIvMap } from "./strategy/ht-store";
import { isRightsOrPartlyPaid } from "./listing-name-match";
import { runConcurrent } from "./scrape-pool";
import { indexTickerSet } from "./nse-index-constituents";
import {
  fillHtIvFromUpstox,
  isinForTicker,
  upstoxConfigured,
  UPSTOX_STOCKS_PER_RUN,
  UpstoxRateLimitError,
} from "./upstox-fundamentals";
import {
  fillHtIvFromIndianApi,
  indianApiConfigured,
  INDIANAPI_FILL_CONCURRENCY,
  INDIANAPI_STOCKS_PER_RUN,
  IndianApiRateLimitError,
} from "./indianapi-fundamentals";
import { recoveryPeak, roce3yFromAnnual, sales3yFromAnnual } from "./value-legs-math";

/**
 * Value page: the ranking universe (Sales growth 3Y, ROCE 3Y, P/B per stock,
 * Screener.in sector › leaf) and Favour / Out of favour breadth (incl. Full Market).
 * Everything comes from stored data — no live fetches.
 */

/** Intrinsic Value taxonomy = Screener.in sector › leaf (same as Micro Monopolies). */
function valueTaxonomy(
  ticker: string,
  map?: ReturnType<typeof loadScreenerIndustryMap>,
): { sector: string; industry: string } | null {
  const row = (map ?? loadScreenerIndustryMap()).get(ticker.toUpperCase());
  if (!row) return null;
  const sector = (row.sector || "").trim();
  if (!sector) return null;
  const leaf = (row.sub_sector || "").trim() || (row.industry || "").trim();
  if (!leaf) return null;
  return { sector, industry: leaf };
}

/**
 * Screener annual series for every cached stock: 3-year sales CAGR (last FY vs
 * three years earlier) and 3-year average ROCE — the same definitions as the
 * Intrinsic Value ranking. Read in one pass from metrics.db.
 */
/**
 * Why a stock's legs can never be completed from its own results — shown as a
 * label instead of a blank, and kept out of the fill queue (no source can fix it).
 */
export type ValueNa = "no_revenue" | "short_history" | "erratic" | "negative_equity";

/** Sales 3Y is null on full annual data: say why (same rules as sales3yFromAnnual). */
function salesNaReason(sales: Array<number | null>): ValueNa | null {
  const known = sales.filter((v) => v != null).length;
  if (known < 4) return "short_history";
  const end = sales[sales.length - 1];
  const start = sales[sales.length - 4];
  if (end == null || end <= 0 || start == null || start < 1) return "no_revenue";
  if (end / start > 20 || start / end > 20) return "erratic";
  return null;
}

type ScreenerLegs = {
  sales3y: number | null;
  roce3y: number | null;
  fy: string | null;
  bv?: number | null;
  /** Latest full-year book value even when zero / negative (bv keeps only > 0). */
  bvLatest?: number | null;
  salesNa?: ValueNa | null;
  /** 3-yr window starts in a trough (below 60% of an earlier year): a recovery, not growth. */
  salesRecovery?: boolean;
};

/**
 * Full-year columns, oldest → newest: a column counts when it comes 9+ months after the
 * last one kept. Drops half-year columns (Sep after March) and a short transition period
 * when the year-end moves (Nestle India: Dec 2023, then Mar 2024 three months later,
 * then Mar 2025) — the most common month would keep only the old December years.
 */
function fullYearIdx(dates: string[]): number[] {
  const mi = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  const out: number[] = [];
  dates.forEach((d, i) => {
    if (!/^\d{4}-\d{2}/.test(d)) return;
    const prev = out.length ? dates[out[out.length - 1]!]! : null;
    if (prev == null || mi(d) - mi(prev) >= 9) out.push(i);
  });
  return out;
}

/** Parsed legs, kept until either Screener cache table changes (a row added, removed or re-fetched). */
let screenerLegsCache: { stamp: string; map: Map<string, ScreenerLegs> } | null = null;

function loadScreenerLegs(): Map<string, ScreenerLegs> {
  const out = new Map<string, ScreenerLegs>();
  try {
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      const stamp = JSON.stringify(
        db
          .prepare(
            `SELECT (SELECT COUNT(*) FROM screener_annual_cache) AS a, (SELECT MAX(fetched_at) FROM screener_annual_cache) AS b,
                    (SELECT COUNT(*) FROM screener_annual_bs_cache) AS c, (SELECT MAX(fetched_at) FROM screener_annual_bs_cache) AS d`,
          )
          .get(),
      );
      if (screenerLegsCache?.stamp === stamp) return screenerLegsCache.map;
      for (const r of db.prepare(`SELECT UPPER(ticker) AS t, annual_json FROM screener_annual_cache`).all() as Array<{
        t: string;
        annual_json: string;
      }>) {
        try {
          const a = JSON.parse(r.annual_json) as { dates: string[]; sales: Array<number | null>; roce: Array<number | null> };
          // Full-year columns only (no half-years; follows a change of year-end).
          const idx = fullYearIdx(a.dates);
          const sales = idx.map((i) => a.sales[i] ?? null);
          const roce = idx.map((i) => a.roce[i] ?? null);
          const sales3y = sales3yFromAnnual(sales);
          const roce3y = roce3yFromAnnual(roce);
          out.set(r.t, {
            sales3y,
            roce3y,
            fy: idx.length ? a.dates[idx[idx.length - 1]!]!.slice(0, 4) : null,
            salesNa: sales3y == null ? salesNaReason(sales) : null,
            salesRecovery: sales3y != null && sales.length >= 4 && recoveryPeak(sales, sales.length - 4) != null,
          });
        } catch {
          /* bad row */
        }
      }
      // Latest book value (equity + reserves) → P/B when Yahoo has none.
      for (const r of db.prepare(`SELECT UPPER(ticker) AS t, bs_json FROM screener_annual_bs_cache`).all() as Array<{ t: string; bs_json: string }>) {
        try {
          const b = JSON.parse(r.bs_json) as { dates: string[]; book_value: Array<number | null> };
          // Last full-year book value — not the half-year column (follows a change of year-end).
          const full = fullYearIdx(b.dates);
          let bv: number | null = null;
          let bvLatest: number | null = null;
          for (let k = full.length - 1; k >= 0; k--) {
            const v = b.book_value[full[k]!];
            if (v == null) continue;
            if (bvLatest == null) bvLatest = v;
            if (v > 0) {
              bv = v;
              break;
            }
          }
          const e = out.get(r.t);
          if (e) {
            e.bv = bv;
            e.bvLatest = bvLatest;
          } else out.set(r.t, { sales3y: null, roce3y: null, fy: null, bv, bvLatest });
        } catch {
          /* skip */
        }
      }
      screenerLegsCache = { stamp, map: out };
    } finally {
      db.close();
    }
  } catch {
    /* no cache */
  }
  return out;
}

/** Don't re-pull a Screener page within this window; at most this many pages per click. */
const SCREENER_RETRY_MS = 30 * 86_400_000;
/** Empty annual (no cache) may retry sooner than a full page success. */
const SCREENER_EMPTY_RETRY_MS = 2 * 60 * 60 * 1000;
/** Was 150 — that + cons/stand dual pulls tripped Screener's global pause. */
const SCREENER_PAGES_PER_RUN = 12;
/** Dedicated Sales/ROCE gap fill: more pages; Screener gap already paced in fetch. */
const SALES_ROCE_PAGES_PER_RUN = 50;
/** Yahoo soft-fail retries per dedicated run (after Upstox). */
const SALES_ROCE_YAHOO_PER_RUN = 120;
/** Parallel Upstox workers (API allows 50/s; each stock ~3 calls with internal throttle). */
const UPSTOX_FILL_CONCURRENCY = 4;
/** Parallel Yahoo workers — keep low to avoid 429. */
const YAHOO_FILL_CONCURRENCY = 3;

export type ValueStock = {
  t: string;
  name: string;
  market: string;
  sector: string | null;
  industry: string | null;
  /** Governance business group (`company_groups`). */
  group_key: string | null;
  group_name: string | null;
  mcap: number | null;
  web: string | null;
  /** Quality legs (null = not fetched yet). */
  sales3y: number | null;
  roce3y: number | null;
  pb: number | null;
  /** Where Sales growth / ROCE came from: Screener annual (preferred), then APIs. */
  src: "screener" | "upstox" | "indianapi" | "yahoo" | null;
  /** Legs can't be completed (shell / young / erratic / negative equity): not a data gap. */
  na: ValueNa | null;
  /** Sales growth measured from a trough: shown, but ranked last on growth. */
  sales_recovery: boolean;
};

/** Below this market cap (₹ Cr) the gap fill skips a stock unless asked to include micro-caps. */
export const VALUE_FILL_MIN_MCAP_CR = 50;

export type ValueUniverse = {
  rows: ValueStock[];
  /** Unranked stocks whose Screener page has not been tried in the last 30 days. */
  unranked_fetchable: number;
  industries: Array<{ name: string; n: number; ranked: number }>;
  sectors: Array<{ name: string; n: number; ranked: number }>;
  /** Governance business groups intersecting this universe. */
  groups: Array<{ key: string; name: string; n: number; ranked: number }>;
  as_of: string | null;
};

const ok = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

/** One Value tab visit asks for the universe twice (table + auto-fill status): share it briefly. */
const UNIVERSE_TTL_MS = 20_000;
let universeMemo: { at: number; value: ValueUniverse } | null = null;
let ssUniverseMemo: { at: number; value: ValueUniverse } | null = null;

/**
 * Whose industry list labels the stocks: Screener.in (NSE's list, the default) or
 * StockScans (the V-Stock pages). The stocks, prices and rules are the same; only the
 * grouping differs. Stocks StockScans has not mapped are left out of its pages.
 */
export type IndustrySource = "screener" | "stockscans";
export const industrySourceOf = (v: string | null | undefined): IndustrySource => (v === "stockscans" ? "stockscans" : "screener");

let ssTaxMemo: { at: number; map: Map<string, { industry: string; sector: string | null }> } | null = null;
/** StockScans industry › sector per ticker (saved crawl), cached 10 minutes. */
function stockscansTaxonomy(): Map<string, { industry: string; sector: string | null }> {
  if (ssTaxMemo && Date.now() - ssTaxMemo.at < 10 * 60_000) return ssTaxMemo.map;
  const map = new Map<string, { industry: string; sector: string | null }>();
  for (const [t, v] of loadStockscansIndustry()) if (v.industry) map.set(t.toUpperCase(), { industry: v.industry, sector: v.sector });
  ssTaxMemo = { at: Date.now(), map };
  return map;
}

/** Same stocks as the Scanner page, labelled with Screener.in sector › leaf (or StockScans'). */
export function buildValueUniverse(opts?: {
  /** Kept for callers; Portfolio names stay in Value (not filtered). */
  includePortfolio?: boolean;
  source?: IndustrySource;
}): ValueUniverse {
  if (opts?.source === "stockscans") {
    if (ssUniverseMemo && Date.now() - ssUniverseMemo.at < UNIVERSE_TTL_MS) return ssUniverseMemo.value;
    const value = regroupUniverse(buildValueUniverse(), stockscansTaxonomy());
    ssUniverseMemo = { at: Date.now(), value };
    return value;
  }
  if (universeMemo && Date.now() - universeMemo.at < UNIVERSE_TTL_MS) return universeMemo.value;
  const value = computeValueUniverse();
  universeMemo = { at: Date.now(), value };
  return value;
}

/** The Screener universe relabelled with another industry list (stocks it lacks are left out). */
function regroupUniverse(base: ValueUniverse, tax: Map<string, { industry: string; sector: string | null }>): ValueUniverse {
  const rows: ValueStock[] = [];
  for (const r of base.rows) {
    const x = tax.get(r.t.toUpperCase());
    if (x) rows.push({ ...r, industry: x.industry, sector: x.sector ?? x.industry });
  }
  const tally = (key: (r: ValueStock) => string | null) => {
    const m = new Map<string, { n: number; ranked: number }>();
    for (const r of rows) {
      const k = key(r);
      if (!k) continue;
      const e = m.get(k) ?? { n: 0, ranked: 0 };
      e.n++;
      if (r.sales3y != null) e.ranked++;
      m.set(k, e);
    }
    return [...m.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => a.name.localeCompare(b.name));
  };
  const ranked = new Set(rows.filter((r) => r.sales3y != null).map((r) => r.t));
  return {
    ...base,
    rows,
    industries: tally((r) => r.industry),
    sectors: tally((r) => r.sector),
    groups: govGroupsForUniverse(
      rows.map((r) => r.t),
      (t) => ranked.has(t),
    ),
  };
}

function computeValueUniverse(): ValueUniverse {
  const scan = buildScannerData();
  const screener = loadScreenerIndustryMap();
  const ht = loadHtIvMap();
  const rows: ValueStock[] = [];
  let asOf: string | null = null;
  const legs = loadScreenerLegs();
  for (const r of scan.rows) {
    // Rights entitlements / partly-paid lines are not separate companies.
    if (isRightsOrPartlyPaid(r.t, r.name)) continue;
    const tax = valueTaxonomy(r.t, screener);
    // Intrinsic Value industries must match Screener leaves (Cycle / Favour validation).
    if (!tax) continue;
    const h = ht.get(r.t);
    const sc = legs.get(r.t);
    const mcapNow = r.mcap ?? h?.market_cap_cr ?? null;
    // Prefer Screener per leg; fill gaps from Yahoo. Do not discard Sales/ROCE
    // when book value / P/B is missing (negative equity, BS not fetched yet).
    const scPb = sc?.bv != null && sc.bv > 0 && mcapNow != null && mcapNow > 0 ? mcapNow / sc.bv : null;
    const yahooPb = h && ok(h.pb) && h.pb > 0 ? h.pb : null;
    const sales3y = sc?.sales3y ?? (h && ok(h.sales_growth_3y) ? h.sales_growth_3y : null);
    const roce3y = sc?.roce3y ?? (h && ok(h.roce_3y) ? h.roce_3y : null);
    // Latest full-year book value ≤ 0 (Screener balance sheet) is negative equity:
    // no P/B even if Yahoo reports one, ranked last on P/B instead.
    const negEquity = sc?.bvLatest != null && sc.bvLatest <= 0;
    const pb = negEquity ? null : scPb ?? yahooPb;
    const na: ValueNa | null =
      sales3y == null && sc?.salesNa ? sc.salesNa : negEquity ? "negative_equity" : null;
    if (h?.fetched_at && (ok(h.sales_growth_3y) || ok(h.roce_3y) || yahooPb) && (!asOf || h.fetched_at > asOf)) {
      asOf = h.fetched_at;
    }
    const fromSc = sc?.sales3y != null || sc?.roce3y != null || scPb != null;
    const fromUpstox = !fromSc && /^upstox:/i.test(h?.detail || "");
    const fromIndian = !fromSc && !fromUpstox && /^indianapi:/i.test(h?.detail || "");
    const fromYahoo =
      !fromSc &&
      !fromUpstox &&
      !fromIndian &&
      (ok(h?.sales_growth_3y) || ok(h?.roce_3y) || yahooPb != null);
    const g = govGroupForTicker(r.t);
    rows.push({
      t: r.t,
      name: r.name,
      market: r.market || "NSE",
      sector: tax.sector,
      industry: tax.industry,
      group_key: g?.key ?? null,
      group_name: g?.name ?? null,
      mcap: r.mcap ?? (h?.market_cap_cr ?? null),
      web: r.web,
      sales3y,
      roce3y,
      pb,
      na,
      sales_recovery: sc?.sales3y != null && !!sc.salesRecovery,
      src:
        sales3y == null && roce3y == null && pb == null
          ? null
          : fromSc
            ? "screener"
            : fromUpstox
              ? "upstox"
              : fromIndian
                ? "indianapi"
                : fromYahoo
                  ? "yahoo"
                  : "screener",
    });
  }
  const ind = new Map<string, { n: number; ranked: number }>();
  const sec = new Map<string, { n: number; ranked: number }>();
  for (const r of rows) {
    if (r.industry) {
      const e = ind.get(r.industry) ?? { n: 0, ranked: 0 };
      e.n++;
      if (r.sales3y != null) e.ranked++;
      ind.set(r.industry, e);
    }
    if (r.sector) {
      const e = sec.get(r.sector) ?? { n: 0, ranked: 0 };
      e.n++;
      if (r.sales3y != null) e.ranked++;
      sec.set(r.sector, e);
    }
  }
  const rankedTickers = new Set(rows.filter((r) => r.sales3y != null).map((r) => r.t));
  return {
    rows,
    industries: [...ind.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => a.name.localeCompare(b.name)),
    sectors: [...sec.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => a.name.localeCompare(b.name)),
    groups: govGroupsForUniverse(
      rows.map((r) => r.t),
      (t) => rankedTickers.has(t),
    ),
    as_of: asOf,
    unranked_fetchable: (() => {
      const tried = screenerPagesTriedSince(SCREENER_RETRY_MS);
      return rows.filter((r) => valueGapFixable(r) && !tried.has(r.t)).length;
    })(),
  };
}

/** Sales / ROCE / P/B for a ticker — same merge as Value (Screener preferred, Yahoo fill). */
export type ValueLegSnap = {
  sales3y: number | null;
  roce3y: number | null;
  pb: number | null;
  na: ValueNa | null;
  sales_recovery: boolean;
};

/**
 * Look up Value legs for a ticker set (Micro Monopolies pocket lists, etc.).
 * `mcapByTicker` in ₹ Cr — used for Screener book-value → P/B.
 */
export function valueLegsForTickers(
  tickers: string[],
  mcapByTicker?: Map<string, number | null | undefined>,
): Map<string, ValueLegSnap> {
  const out = new Map<string, ValueLegSnap>();
  if (!tickers.length) return out;
  const want = new Set(tickers.map((t) => t.toUpperCase()));
  const ht = loadHtIvMap();
  const legs = loadScreenerLegs();
  for (const t of want) {
    const h = ht.get(t);
    const sc = legs.get(t);
    const mcapNow = mcapByTicker?.get(t) ?? h?.market_cap_cr ?? null;
    const scPb = sc?.bv != null && sc.bv > 0 && mcapNow != null && mcapNow > 0 ? mcapNow / sc.bv : null;
    const yahooPb = h && ok(h.pb) && h.pb > 0 ? h.pb : null;
    const sales3y = sc?.sales3y ?? (h && ok(h.sales_growth_3y) ? h.sales_growth_3y : null);
    const roce3y = sc?.roce3y ?? (h && ok(h.roce_3y) ? h.roce_3y : null);
    const negEquity = sc?.bvLatest != null && sc.bvLatest <= 0;
    const pb = negEquity ? null : scPb ?? yahooPb;
    const na: ValueNa | null =
      sales3y == null && sc?.salesNa ? sc.salesNa : negEquity ? "negative_equity" : null;
    out.set(t, {
      sales3y,
      roce3y,
      pb,
      na,
      sales_recovery: sc?.sales3y != null && !!sc.salesRecovery,
    });
  }
  return out;
}

/** True when Sales / ROCE / P/B are not all ready for Intrinsic Value ranking. */
export function valueLegsIncomplete(r: Pick<ValueStock, "sales3y" | "roce3y" | "pb">): boolean {
  return r.sales3y == null || r.roce3y == null || r.pb == null || r.pb <= 0;
}

/** Ranking math (client-safe module) — re-export for server callers / tests. */
export { rankValueSet, type ValueRanked } from "./value-rank";

/**
 * A gap worth fetching: legs incomplete, not explained by the company's own
 * results (`na`), and at least ₹50 Cr unless micro-caps are included.
 */
export function valueGapFixable(
  r: Pick<ValueStock, "sales3y" | "roce3y" | "pb" | "na" | "mcap">,
  opts?: { includeMicro?: boolean },
): boolean {
  if (!valueLegsIncomplete(r) || r.na) return false;
  return !!opts?.includeMicro || (r.mcap ?? 0) >= VALUE_FILL_MIN_MCAP_CR;
}

// ---- Headwind / Tailwind ------------------------------------------------------------

export type WindIndicator = "FAVOUR" | "OUT" | "NEUTRAL" | "FEW";

export type WindRow = {
  industry: string;
  sector: string | null;
  n: number;
  above: number;
  below: number;
  /** (above − below) / n, from −1 to +1. */
  score: number;
  /** Median 3-month return of the industry's stocks (%). */
  ret3m: number | null;
  indicator: WindIndicator;
  /** Universe-wide breadth row (always first when present). */
  is_market?: boolean;
  /** Breadth of one index's stocks (Nifty 500), shown next to the Full Market row. */
  is_index?: boolean;
};

export const WIND = {
  /** Price vs its own N-day average decides "rising" / "falling". */
  smaDays: 50,
  /** Breadth score ≥ this → In favour. */
  favour: 0.2,
  /** Breadth score ≤ this → Out of favour. */
  out: -0.2,
  /** Fewer stocks than this: "Too few stocks", not labelled (one stock is not a trend). */
  minStocks: 3,
  /** The 50-day average uses closes from this many calendar days (≈ 50 sessions)… */
  smaCalendarDays: 72,
  /** …and needs at least this many of them (thinly traded stocks skip sessions). */
  smaMinCloses: 35,
  /** 3-month return: the close 3 calendar months back, within this many days. */
  ret3mSlackDays: 10,
  marketLabel: "Full Market",
} as const;

/** 50-day average over real calendar time ending at `endIdx`, or null when too few closes. */
function smaCalendar(bars: Array<{ date: string; close: number }>, endIdx: number): number | null {
  const end = Date.parse(`${bars[endIdx]!.date}T00:00:00Z`);
  const from = end - WIND.smaCalendarDays * 86_400_000;
  let sum = 0;
  let n = 0;
  for (let k = endIdx; k >= 0; k--) {
    if (Date.parse(`${bars[k]!.date}T00:00:00Z`) <= from) break;
    sum += bars[k]!.close;
    n++;
  }
  return n >= WIND.smaMinCloses ? sum / n : null;
}

/** % change from the close 3 calendar months back (within 10 days), or null. */
function ret3mCalendar(bars: Array<{ date: string; close: number }>): number | null {
  const last = bars[bars.length - 1]!;
  const d = new Date(`${last.date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 3);
  const want = d.getTime();
  for (let k = bars.length - 1; k >= 0; k--) {
    const t = Date.parse(`${bars[k]!.date}T00:00:00Z`);
    if (t > want) continue;
    const lag = (want - t) / 86_400_000;
    return lag <= WIND.ret3mSlackDays && bars[k]!.close > 0 ? (last.close / bars[k]!.close - 1) * 100 : null;
  }
  return null;
}

export function windIndicator(score: number): WindIndicator {
  if (score >= WIND.favour) return "FAVOUR";
  if (score <= WIND.out) return "OUT";
  return "NEUTRAL";
}

/** Drop cached Headwind / Cycle / Valuation results (app Refresh button). */
export function clearValueCaches(): void {
  windCache.clear();
  marketScoreCache.clear();
  cycleCache.clear();
  pricedCache = null;
  ssTaxMemo = null;
  ssUniverseMemo = null;
  valCache = null;
}

/** Per industry source. */
const windCache = new Map<IndustrySource, { at: number; data: { rows: WindRow[]; as_of: string | null; nifty500: WindRow | null } }>();

/** Market Score chart: display score is 1 + wind score so Neutral sits at 1.0. */
export type MarketScoreSignal = "UPCYCLE" | "DOWNCYCLE" | "REVERSAL" | "NEUTRAL";
export type MarketScorePoint = { date: string; score: number; above: number; below: number; n: number };
export type MarketScoreSeries = {
  industry: string;
  is_market: boolean;
  as_of: string | null;
  current: number;
  signal: MarketScoreSignal;
  points: MarketScorePoint[];
};

const marketScoreCache = new Map<string, { at: number; data: MarketScoreSeries }>();

/** 1 + (above − below) / n — Neutral at 1.0 (chart scale). */
export function marketDisplayScore(above: number, below: number): number {
  const n = above + below;
  if (n <= 0) return 1;
  return Math.round((1 + (above - below) / n) * 10000) / 10000;
}

/**
 * The level decides, with the same cut-offs as the Upcycle / Downcycle page rows
 * (1.20 / 0.80 on the 0–2 scale). Above 1.20, a score that has turned down from its
 * 12-week peak (6+ below it and lower than 6 weeks ago) is a REVERSAL.
 */
export function marketScoreSignal(points: Array<{ score: number }>): MarketScoreSignal {
  if (!points.length) return "NEUTRAL";
  const cur = points[points.length - 1]!.score;
  if (cur <= 1 + WIND.out) return "DOWNCYCLE";
  if (cur < 1 + WIND.favour) return "NEUTRAL";
  const look = Math.min(6, points.length - 1);
  const delta = cur - points[points.length - 1 - look]!.score;
  const peak = Math.max(...points.slice(-Math.min(12, points.length)).map((p) => p.score));
  return cur < peak - 0.06 && delta < 0 ? "REVERSAL" : "UPCYCLE";
}

/**
 * Historical Market Score for Full Market (or one industry): breadth vs 50-day
 * average sampled along a shared calendar. Display score Neutral = 1.0.
 */
export async function buildMarketScoreHistory(opts?: {
  fresh?: boolean;
  industry?: string | null;
  source?: IndustrySource;
}): Promise<MarketScoreSeries> {
  const industry = (opts?.industry ?? "").trim() || WIND.marketLabel;
  const isMarket = industry === WIND.marketLabel;
  const source = opts?.source ?? "screener";
  const cacheKey = `${source}:${isMarket ? "__market__" : industry.toLowerCase()}`;
  // The same companies as the page rows (pricedValueStocks), so the latest point matches the row.
  // Cached per price list: when the rows' list is rebuilt, the chart is too.
  const priced = await pricedValueStocks(opts?.fresh, source);
  if (!opts?.fresh) {
    const hit = marketScoreCache.get(cacheKey);
    if (hit && hit.at === priced.at) return hit.data;
  }
  const alive = priced.rows.filter((r) => isMarket || r.industry === industry).map((r) => r.bars);
  if (!alive.length) {
    const empty: MarketScoreSeries = {
      industry,
      is_market: isMarket,
      as_of: null,
      current: 1,
      signal: "NEUTRAL",
      points: [],
    };
    marketScoreCache.set(cacheKey, { at: priced.at, data: empty });
    return empty;
  }

  // Shared trading calendar = longest series that reaches the latest date (date alignment only).
  const lastDate = alive.reduce((m, b) => (b[b.length - 1]!.date > m ? b[b.length - 1]!.date : m), "");
  let calendar: Array<{ date: string; close: number }> | null = null;
  for (const bars of alive) {
    if (bars[bars.length - 1]!.date === lastDate && (!calendar || bars.length > calendar.length)) calendar = bars;
  }
  const cal = calendar ?? alive[0]!;
  const SAMPLE_STEP = 5;
  const MAX_POINTS = 72;
  const firstIdx = WIND.smaDays - 1;
  const sampleIdx: number[] = [];
  for (let i = cal.length - 1; i >= firstIdx; i -= SAMPLE_STEP) sampleIdx.push(i);
  sampleIdx.reverse();
  const trimmed =
    sampleIdx.length > MAX_POINTS
      ? sampleIdx.slice(sampleIdx.length - MAX_POINTS)
      : sampleIdx;
  // Always include the latest bar.
  if (trimmed[trimmed.length - 1] !== cal.length - 1) {
    trimmed.push(cal.length - 1);
  }
  const sampleDates = trimmed.map((i) => cal[i]!.date);

  const byDate = new Map<string, { up: number; down: number }>();
  for (const d of sampleDates) byDate.set(d, { up: 0, down: 0 });

  for (const bars of alive) {
    let j = 0;
    for (const date of sampleDates) {
      while (j + 1 < bars.length && bars[j + 1]!.date <= date) j += 1;
      if (bars[j]!.date > date) continue;
      // Same rule as the rows: no trade for 3+ weeks before this date, not counted.
      const gap =
        (Date.parse(`${date}T12:00:00Z`) - Date.parse(`${bars[j]!.date}T12:00:00Z`)) / 86_400_000;
      if (gap > 21) continue;
      const sma = smaCalendar(bars, j);
      if (sma == null) continue;
      const e = byDate.get(date)!;
      if (bars[j]!.close > sma) e.up += 1;
      else e.down += 1;
    }
  }

  const points: MarketScorePoint[] = [];
  for (const date of sampleDates) {
    const e = byDate.get(date)!;
    const n = e.up + e.down;
    if (n < Math.max(WIND.minStocks, isMarket ? 50 : 1)) continue;
    points.push({
      date,
      score: marketDisplayScore(e.up, e.down),
      above: e.up,
      below: e.down,
      n,
    });
  }

  const current = points[points.length - 1]?.score ?? 1;
  const data: MarketScoreSeries = {
    industry,
    is_market: isMarket,
    as_of: points[points.length - 1]?.date ?? null,
    current,
    signal: marketScoreSignal(points),
    points,
  };
  marketScoreCache.set(cacheKey, { at: priced.at, data });
  return data;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

type PricedStock = { t: string; industry: string; sector: string | null; bars: Array<{ date: string; close: number }> };
type PricedList = { at: number; rows: PricedStock[]; as_of: string | null };
let pricedCache: PricedList | null = null;
/** A build in progress: calls that arrive meanwhile share it, so every page counts one list. */
let pricedBuilding: Promise<PricedList> | null = null;

/**
 * The companies both cycle pages count: the Value universe (Scanner rows with a
 * Screener industry, no rights / partly-paid lines) that have recent prices
 * (traded in the last 3 weeks) and enough of them for a 50-day average.
 * One list, so an industry has the same company count on both pages.
 */
async function pricedValueStocks(fresh?: boolean, source: IndustrySource = "screener"): Promise<PricedList> {
  if (source === "stockscans") {
    // The same priced stocks, relabelled; `at` stays the Screener list's, so caches follow it.
    const base = await pricedValueStocks(fresh);
    const tax = stockscansTaxonomy();
    const rows: PricedStock[] = [];
    for (const r of base.rows) {
      const x = tax.get(r.t.toUpperCase());
      if (x) rows.push({ ...r, industry: x.industry, sector: x.sector });
    }
    return { at: base.at, rows, as_of: base.as_of };
  }
  if (pricedBuilding) return pricedBuilding;
  if (!fresh && pricedCache && Date.now() - pricedCache.at < 10 * 60_000) return pricedCache;
  pricedBuilding = buildPricedList().finally(() => {
    pricedBuilding = null;
  });
  return pricedBuilding;
}

async function buildPricedList(): Promise<PricedList> {
  const scan = buildScannerData();
  const screener = loadScreenerIndustryMap();
  const years = rotationFetchYears();
  let asOf: string | null = null;
  const got = await runConcurrent(scan.rows, 8, async (r) => {
    if (isRightsOrPartlyPaid(r.t, r.name)) return null;
    const tax = valueTaxonomy(r.t, screener);
    if (!tax?.industry) return null;
    try {
      const bars = await rotationCloses(r.t, r.market || "NSE", years);
      if (bars.length < 60) return null;
      const last = bars[bars.length - 1]!;
      if (!asOf || last.date > asOf) asOf = last.date;
      // No trade for 3+ weeks (suspended / illiquid): not counted.
      if (Date.now() - Date.parse(`${last.date}T12:00:00Z`) > 21 * 86_400_000) return null;
      if (smaCalendar(bars, bars.length - 1) == null) return null;
      return { t: r.t, industry: tax.industry, sector: tax.sector, bars };
    } catch {
      return null;
    }
  });
  const rows: PricedStock[] = [];
  for (const x of got) if (x) rows.push(x);
  const out = { at: Date.now(), rows, as_of: asOf as string | null };
  pricedCache = out;
  return out;
}

/**
 * Breadth per Screener.in leaf: share of stocks trading above their 50-day
 * average minus the share below it. +1 = every stock rising, −1 = every stock
 * falling. Uses the Rotation price cache (refreshed after each close).
 */
export async function buildHeadwinds(opts?: {
  fresh?: boolean;
  source?: IndustrySource;
}): Promise<{ rows: WindRow[]; as_of: string | null; nifty500: WindRow | null }> {
  // Cached per price list, like the Market Score chart and the Industry cycle labels.
  const source = opts?.source ?? "screener";
  const priced = await pricedValueStocks(opts?.fresh, source);
  const hitW = windCache.get(source);
  if (!opts?.fresh && hitW && hitW.at === priced.at) return hitW.data;
  const asOf = priced.as_of;
  const stats = priced.rows.map(({ t, industry, sector, bars }) => ({
    t,
    industry,
    sector,
    up: bars[bars.length - 1]!.close > smaCalendar(bars, bars.length - 1)!,
    ret3m: ret3mCalendar(bars),
  }));
  const by = new Map<string, { sector: string | null; up: number; down: number; rets: number[] }>();
  for (const s of stats) {
    const e = by.get(s.industry) ?? { sector: s.sector, up: 0, down: 0, rets: [] };
    if (s.up) e.up++;
    else e.down++;
    if (s.ret3m != null) e.rets.push(s.ret3m);
    by.set(s.industry, e);
  }
  const rows: WindRow[] = [];
  let mUp = 0;
  let mDown = 0;
  const mRets: number[] = [];
  for (const [industry, e] of by) {
    const n = e.up + e.down;
    mUp += e.up;
    mDown += e.down;
    mRets.push(...e.rets);
    if (n < 1) continue;
    const score = Math.round(((e.up - e.down) / n) * 10000) / 10000;
    rows.push({
      industry,
      sector: e.sector,
      n,
      above: e.up,
      below: e.down,
      score,
      ret3m: median(e.rets),
      // One or two stocks are not a trend: shown, but not labelled.
      indicator: n < WIND.minStocks ? "FEW" : windIndicator(score),
    });
  }
  rows.sort((a, b) => b.score - a.score || b.n - a.n);
  const mN = mUp + mDown;
  if (mN >= WIND.minStocks) {
    const score = Math.round(((mUp - mDown) / mN) * 10000) / 10000;
    rows.unshift({
      industry: WIND.marketLabel,
      sector: null,
      n: mN,
      above: mUp,
      below: mDown,
      score,
      ret3m: median(mRets),
      indicator: windIndicator(score),
      is_market: true,
    });
  }
  // Nifty 500 only: the Full Market counts every listed stock alike, so small and micro caps
  // decide it; this row shows the bigger companies beside it.
  const n500 = indexTickerSet("NIFTY_500");
  const inIdx = stats.filter((s) => n500.has(s.t.toUpperCase()));
  let nifty500: WindRow | null = null;
  if (inIdx.length >= WIND.minStocks) {
    const up = inIdx.filter((s) => s.up).length;
    const score = Math.round(((2 * up - inIdx.length) / inIdx.length) * 10000) / 10000;
    nifty500 = {
      industry: "Nifty 500",
      sector: null,
      n: inIdx.length,
      above: up,
      below: inIdx.length - up,
      score,
      ret3m: median(inIdx.map((s) => s.ret3m).filter((x): x is number => x != null)),
      indicator: windIndicator(score),
      is_index: true,
    };
  }
  const data = { rows, as_of: asOf, nifty500 };
  windCache.set(source, { at: priced.at, data });
  return data;
}

// ---- Fill missing quality legs -------------------------------------------------------

const FILL_STOP = "__valueFillStop";
type StopHolder = { [FILL_STOP]?: boolean };
export function stopValueFill(): void {
  (globalThis as StopHolder)[FILL_STOP] = true;
}

export type SalesRoceGapKind = "never_fetched" | "ht_failed" | "short_history" | "gaps" | "other";

export type SalesRoceGap = ValueStock & { kind: SalesRoceGapKind };

function annualYearCount(annualJson: string): number {
  try {
    const a = JSON.parse(annualJson) as { dates: string[] };
    const months = new Map<string, number>();
    for (const d of a.dates) months.set(d.slice(5, 7), (months.get(d.slice(5, 7)) ?? 0) + 1);
    const main = [...months].sort((x, y) => y[1] - x[1])[0]?.[0];
    if (!main) return 0;
    return a.dates.filter((d) => d.slice(5, 7) === main).length;
  } catch {
    return 0;
  }
}

function loadAnnualMeta(): Map<string, { years: number }> {
  const out = new Map<string, { years: number }>();
  try {
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      for (const r of db.prepare(`SELECT UPPER(ticker) AS t, annual_json FROM screener_annual_cache`).all() as Array<{
        t: string;
        annual_json: string;
      }>) {
        out.set(r.t, { years: annualYearCount(r.annual_json) });
      }
    } finally {
      db.close();
    }
  } catch {
    /* no cache */
  }
  return out;
}

/** Screener pages tried recently (empty or not). */
function screenerTriedSince(sinceMs: number): Map<string, string> {
  const out = new Map<string, string>();
  const cutoff = new Date(Date.now() - sinceMs).toISOString();
  try {
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      for (const r of db
        .prepare(`SELECT UPPER(ticker) AS t, tried_at FROM screener_page_tried WHERE tried_at >= ?`)
        .all(cutoff) as Array<{ t: string; tried_at: string }>) {
        out.set(r.t, r.tried_at);
      }
    } finally {
      db.close();
    }
  } catch {
    /* no db */
  }
  return out;
}

/**
 * Why Sales 3Y / ROCE 3Y is missing on the Value universe.
 * Fixable: never_fetched → gaps → ht_failed. Skip short_history (not enough years).
 */
export function classifySalesRoceGaps(opts?: { includePortfolio?: boolean; includeMicro?: boolean }): {
  counts: Record<SalesRoceGapKind, number>;
  gaps: SalesRoceGap[];
  fixable: SalesRoceGap[];
} {
  const { rows } = buildValueUniverse({ includePortfolio: opts?.includePortfolio });
  // Shell / young / erratic / negative-equity stocks and micro-caps never enter the queue.
  const miss = rows.filter(
    (r) => (r.sales3y == null || r.roce3y == null) && valueGapFixable(r, { includeMicro: opts?.includeMicro }),
  );
  const annual = loadAnnualMeta();
  const ht = loadHtIvMap();
  const counts: Record<SalesRoceGapKind, number> = {
    never_fetched: 0,
    ht_failed: 0,
    short_history: 0,
    gaps: 0,
    other: 0,
  };
  const gaps: SalesRoceGap[] = [];
  for (const r of miss) {
    const sc = annual.get(r.t);
    const h = ht.get(r.t);
    let kind: SalesRoceGapKind;
    if (!sc) kind = h ? "ht_failed" : "never_fetched";
    else if (sc.years < 3) kind = "short_history";
    else kind = "gaps";
    counts[kind]++;
    gaps.push({ ...r, kind });
  }
  const order: Record<SalesRoceGapKind, number> = {
    never_fetched: 0,
    gaps: 1,
    ht_failed: 2,
    other: 3,
    short_history: 9,
  };
  const fixable = gaps
    .filter((g) => g.kind !== "short_history")
    .sort((a, b) => order[a.kind] - order[b.kind] || (b.mcap ?? 0) - (a.mcap ?? 0));
  return { counts, gaps, fixable };
}

export type FillSalesRoceResult = {
  tried: number;
  filled: number;
  left: number;
  not_found: number;
  counts: Record<SalesRoceGapKind, number>;
  screener: number;
  upstox: number;
  indianapi: number;
  yahoo: number;
};

/**
 * Fix missing Sales 3Y / ROCE 3Y: never_fetched → gaps → ht_failed.
 * Fast path: Upstox → IndianAPI → Yahoo (yfinance). Screener last for missing annual.
 * Skips short_history (&lt;3 FY columns).
 */
export async function fillMissingSalesRoce(
  onProgress: (done: number, total: number, filled: number) => void,
  opts?: { pageLimit?: number; upstoxLimit?: number; indianLimit?: number; yahooLimit?: number },
): Promise<FillSalesRoceResult> {
  const holder = globalThis as StopHolder;
  holder[FILL_STOP] = false;
  const { counts, fixable } = classifySalesRoceGaps();
  const pageLimit = Math.max(1, opts?.pageLimit ?? SALES_ROCE_PAGES_PER_RUN);
  const upstoxLimit = Math.max(0, opts?.upstoxLimit ?? Math.max(UPSTOX_STOCKS_PER_RUN, 120));
  const indianLimit = Math.max(0, opts?.indianLimit ?? INDIANAPI_STOCKS_PER_RUN);
  const yahooLimit = Math.max(0, opts?.yahooLimit ?? SALES_ROCE_YAHOO_PER_RUN);
  const ht = loadHtIvMap();
  const sinceYahoo = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const sinceUpstox = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const sinceIndian = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const detailOf = (t: string) => ht.get(t)?.detail || "";
  const upstoxTried = (t: string) => {
    const h = ht.get(t);
    return !!h && /^upstox:/i.test(detailOf(t)) && h.status !== "ok" && (h.fetched_at ?? "") >= sinceUpstox;
  };
  const indianTried = (t: string) => {
    const h = ht.get(t);
    return !!h && /^indianapi:/i.test(detailOf(t)) && h.status !== "ok" && (h.fetched_at ?? "") >= sinceIndian;
  };
  const yahooTried = (t: string) => {
    const h = ht.get(t);
    const d = detailOf(t);
    return (
      !!h &&
      h.status !== "ok" &&
      !/^upstox:/i.test(d) &&
      !/^indianapi:/i.test(d) &&
      (h.fetched_at ?? "") >= sinceYahoo
    );
  };

  const total = upstoxLimit + indianLimit + yahooLimit + pageLimit;
  let done = 0;
  let filled = 0;
  let screenerN = 0;
  let upstoxN = 0;
  let indianN = 0;
  let yahooN = 0;
  let yahooLimits = 0;
  /** Gap count before a phase — "filled" = how many left the fixable set. */
  const fixableLeft = () => classifySalesRoceGaps().fixable.length;
  let leftMark = fixableLeft();
  const creditCleared = () => {
    const now = fixableLeft();
    filled += Math.max(0, leftMark - now);
    leftMark = now;
  };
  onProgress(0, Math.max(total, 1), 0);

  const earlyReturn = (): FillSalesRoceResult => ({
    tried: done,
    filled,
    left: fixableLeft(),
    not_found: Math.max(0, done - filled),
    counts,
    screener: screenerN,
    upstox: upstoxN,
    indianapi: indianN,
    yahoo: yahooN,
  });

  // 1) Upstox first (fast, high coverage when ISIN exists).
  const useUpstox = upstoxConfigured();
  const upstoxBatch: SalesRoceGap[] = [];
  const leftover: SalesRoceGap[] = [];
  for (const r of fixable) {
    if (upstoxBatch.length >= upstoxLimit) {
      leftover.push(r);
      continue;
    }
    if (!useUpstox || upstoxTried(r.t) || !isinForTicker(r.t)) {
      leftover.push(r);
      continue;
    }
    upstoxBatch.push(r);
  }

  let upstoxRateLimited = false;
  const upstoxOutcomes = await runConcurrent(upstoxBatch, UPSTOX_FILL_CONCURRENCY, async (r) => {
    if (holder[FILL_STOP] || upstoxRateLimited) return { r, got: false as boolean, skip: true };
    try {
      const got = await fillHtIvFromUpstox({
        ticker: r.t,
        name: r.name,
        market: r.market,
        knownMcapCr: r.mcap,
      });
      return { r, got, skip: false };
    } catch (e) {
      if (e instanceof UpstoxRateLimitError) {
        upstoxRateLimited = true;
        return { r, got: false, skip: true };
      }
      return { r, got: false, skip: false };
    }
  });
  for (const o of upstoxOutcomes) {
    if (o.skip && !o.got) {
      leftover.push(o.r);
      continue;
    }
    upstoxN++;
    done++;
    if (!o.got) leftover.push(o.r);
  }
  creditCleared();
  onProgress(done, Math.max(total, done), filled);
  if (holder[FILL_STOP]) return earlyReturn();

  // 2) IndianAPI for unresolved (parallel).
  const afterUpstox = classifySalesRoceGaps().fixable;
  const useIndian = indianApiConfigured();
  const indianBatch: SalesRoceGap[] = [];
  const afterIndian: SalesRoceGap[] = [];
  for (const r of afterUpstox) {
    if (indianBatch.length >= indianLimit) {
      afterIndian.push(r);
      continue;
    }
    if (!useIndian || indianTried(r.t)) {
      afterIndian.push(r);
      continue;
    }
    indianBatch.push(r);
  }
  let indianRateLimited = false;
  const indianOutcomes = await runConcurrent(indianBatch, INDIANAPI_FILL_CONCURRENCY, async (r) => {
    if (holder[FILL_STOP] || indianRateLimited) return { r, got: false as boolean, skip: true };
    try {
      const got = await fillHtIvFromIndianApi({
        ticker: r.t,
        name: r.name,
        market: r.market,
        knownMcapCr: r.mcap,
      });
      return { r, got, skip: false };
    } catch (e) {
      if (e instanceof IndianApiRateLimitError) {
        indianRateLimited = true;
        return { r, got: false, skip: true };
      }
      return { r, got: false, skip: false };
    }
  });
  for (const o of indianOutcomes) {
    if (o.skip && !o.got) {
      afterIndian.push(o.r);
      continue;
    }
    indianN++;
    done++;
    if (!o.got) afterIndian.push(o.r);
  }
  creditCleared();
  onProgress(done, Math.max(total, done), filled);
  if (holder[FILL_STOP]) return earlyReturn();

  // 3) Yahoo / yfinance for unresolved (parallel).
  const stillNeed = classifySalesRoceGaps().fixable;
  const stillSet = new Set(stillNeed.map((r) => r.t));
  const yahooPool = afterIndian
    .filter((r) => stillSet.has(r.t) && !yahooTried(r.t))
    .concat(stillNeed.filter((r) => !afterIndian.some((x) => x.t === r.t) && !yahooTried(r.t)));
  const still = yahooPool.slice(0, yahooLimit);
  let yahooStop = false;
  const yahooOutcomes = await runConcurrent(still, YAHOO_FILL_CONCURRENCY, async (r) => {
    if (holder[FILL_STOP] || yahooStop) return { got: false as boolean, tried: false };
    try {
      const got = await fillHtIvFromYahoo({ ticker: r.t, name: r.name, market: r.market });
      return { got, tried: true };
    } catch {
      yahooLimits++;
      if (yahooLimits > 5) yahooStop = true;
      else await new Promise((s) => setTimeout(s, 30_000));
      return { got: false, tried: false };
    }
  });
  for (const o of yahooOutcomes) {
    if (!o.tried) continue;
    yahooN++;
    done++;
  }
  creditCleared();
  onProgress(done, Math.max(total, done), filled);
  if (holder[FILL_STOP]) return earlyReturn();

  // 4) Screener last — only never_fetched / ht_failed still open (gaps already have annual).
  const emptyTried = screenerTriedSince(SCREENER_EMPTY_RETRY_MS);
  const screenerBatch = classifySalesRoceGaps()
    .fixable.filter((r) => {
      if (r.kind !== "never_fetched" && r.kind !== "ht_failed") return false;
      return !emptyTried.has(r.t);
    })
    .slice(0, pageLimit);

  for (const r of screenerBatch) {
    if (holder[FILL_STOP] || screenerPausedUntil() || screenerBulkDeferred()) break;
    try {
      await fetchScreenerAllAnnual(r.t);
      screenerN++;
      done++;
    } catch (e) {
      // Pause / block → stop the batch. Soft misses (bad ticker, 404) → next.
      if (e instanceof ScreenerPausedError || /paused|blocked|429|403|captcha/i.test(String(e))) break;
      screenerN++;
      done++;
    }
    onProgress(done, Math.max(total, done), filled);
  }
  creditCleared();
  onProgress(done, Math.max(total, done), filled);

  return earlyReturn();
}

/**
 * Sales growth 3Y / ROCE 3Y / P/B for every Value stock that has none, biggest
 * first. Prefers the Sales/ROCE gap fix, then Screener BS for P/B-only rows.
 */
export async function fillValueQuality(onProgress: (done: number, total: number, filled: number) => void) {
  const holder = globalThis as StopHolder;
  holder[FILL_STOP] = false;

  // 1) Sales / ROCE gaps (never_fetched → gaps → ht_failed).
  const sales = await fillMissingSalesRoce(onProgress, {
    pageLimit: SCREENER_PAGES_PER_RUN,
    upstoxLimit: UPSTOX_STOCKS_PER_RUN,
  });
  if (holder[FILL_STOP]) {
    return { tried: sales.tried, filled: sales.filled, left: sales.left, not_found: sales.not_found };
  }

  // 2) P/B-only (Sales+ROCE already in).
  const { rows } = buildValueUniverse();
  const needBsOnly = rows
    .filter((r) => r.sales3y != null && r.roce3y != null && (r.pb == null || r.pb <= 0) && valueGapFixable(r))
    .sort((a, b) => (b.mcap ?? 0) - (a.mcap ?? 0));
  const tried = screenerPagesTriedSince(SCREENER_RETRY_MS);
  const todo = needBsOnly.filter((r) => !tried.has(r.t)).slice(0, SCREENER_PAGES_PER_RUN);
  let done = sales.tried;
  let filled = sales.filled;
  const total = done + todo.length;
  onProgress(done, Math.max(total, 1), filled);
  for (const r of todo) {
    if (holder[FILL_STOP] || screenerPausedUntil() || screenerBulkDeferred()) break;
    try {
      const res = await fetchScreenerAllAnnual(r.t);
      if (res.annual || res.bs) filled++;
    } catch {
      break;
    }
    done++;
    onProgress(done, Math.max(total, done), filled);
  }

  return {
    tried: done,
    filled,
    left: classifySalesRoceGaps().fixable.length + needBsOnly.length - todo.length,
    not_found: Math.max(0, done - filled),
  };
}

// ---- Industry cycle: out of favour → hot -------------------------------------------------

export const CYCLE = {
  /**
   * Classification on the average constituent-company return (per year), any industry size,
   * as on the reference slide (tested: 58 of 70 of its labels match at its date). Checked in this order.
   */
  deepOut5y: 2,
  out3y: 0,
  extremeHot5y: 35,
  hot3y: 25,
} as const;
export type CycleStatus = "deep_out" | "out" | "extreme_hot" | "hot" | "neutral" | "no_history";
export type CycleRow = {
  industry: string;
  status: CycleStatus;
  /** Median company return per year (shown for comparison); null when no company has that history. */
  ret3y: number | null;
  ret5y: number | null;
  /**
   * Average company return per year, as on the reference slide, without the top and bottom
   * 10% when there are 5+ companies: the status uses these.
   */
  avg3y: number | null;
  avg5y: number | null;
  /** The same classification on the medians (hover only). */
  status_median: CycleStatus;
  /** Under 3 companies: labelled, but a thin read. */
  thin: boolean;
  n: number;
  cov3y: number;
  cov5y: number;
};

/** A window's first close must be within this many days of its start date (else the series has a hole). */
const CYCLE_START_SLACK_DAYS = 10;

/** Per industry source. */
const cycleCache = new Map<IndustrySource, { at: number; data: { rows: CycleRow[]; as_of: string | null } }>();

/**
 * Each industry's average 3-year and 5-year return per year (CAGR) across its
 * companies, from the stored daily prices, every industry size (user's choice after
 * testing against the reference slide: average, any size, matched 58 of 70 labels at its
 * date, against 34 for median and 3+ companies). The median is kept for the hover. An
 * unadjusted capital reduction (SWANDEF ₹38 → ₹2,865) would now move its industry's
 * average. Rights / partly-paid lines are left out, as on the Value page.
 * Classified:
 * deep out of favour 5Y < 2% · out of favour 3Y < 0% · extremely hot 5Y > 35% ·
 * hot 3Y > 25% · neutral the rest.
 */
export async function buildIndustryCycle(opts?: { fresh?: boolean; source?: IndustrySource }): Promise<{ rows: CycleRow[]; as_of: string | null }> {
  const source = opts?.source ?? "screener";
  const priced = await pricedValueStocks(opts?.fresh, source);
  const hitC = cycleCache.get(source);
  if (!opts?.fresh && hitC && hitC.at === priced.at) return hitC.data;
  const asOf = priced.as_of;
  const by = new Map<string, { n: number; r3: number[]; r5: number[] }>();
  for (const { industry, bars } of priced.rows) {
    const last = bars[bars.length - 1]!;
    const at = (y: number) => {
      const d = new Date(`${last.date}T00:00:00Z`);
      d.setUTCFullYear(d.getUTCFullYear() - y);
      const want = d.toISOString().slice(0, 10);
      // First bar on/after the date, but only if the series really starts by then
      // and has no hole there (SICAGEN's "5-year" start was 7 months ago).
      if (bars[0]!.date > want) return null;
      const b = bars.find((x) => x.date >= want);
      if (!b || !(b.close > 0)) return null;
      const lateDays = (Date.parse(`${b.date}T00:00:00Z`) - Date.parse(`${want}T00:00:00Z`)) / 86_400_000;
      return lateDays <= CYCLE_START_SLACK_DAYS ? b.close : null;
    };
    const c3 = at(3);
    const c5 = at(5);
    const e = by.get(industry) ?? { n: 0, r3: [], r5: [] };
    e.n++;
    if (c3) e.r3.push((Math.pow(last.close / c3, 1 / 3) - 1) * 100);
    if (c5) e.r5.push((Math.pow(last.close / c5, 1 / 5) - 1) * 100);
    by.set(industry, e);
  }
  const median = (xs: number[]) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  };
  // Average without the top and bottom 10% (5+ companies), so one bad price cannot label an
  // industry; tested against the reference slide: 61 of 70 labels, against 58 for the plain average.
  const mean = (xs: number[]) => {
    if (!xs.length) return null;
    const s = xs.length >= 5 ? [...xs].sort((a, b) => a - b) : xs;
    const k = xs.length >= 5 ? Math.max(1, Math.floor(xs.length * 0.1)) : 0;
    const kept = s.slice(k, s.length - k);
    return kept.reduce((a, x) => a + x, 0) / kept.length;
  };
  const classify = (c3: number | null, c5: number | null): CycleStatus =>
    c3 == null && c5 == null
        ? "no_history"
        : c5 != null && c5 < CYCLE.deepOut5y
          ? "deep_out"
          : c3 != null && c3 < CYCLE.out3y
            ? "out"
            : c5 != null && c5 > CYCLE.extremeHot5y
              ? "extreme_hot"
              : c3 != null && c3 > CYCLE.hot3y
                ? "hot"
                : "neutral";
  const rows: CycleRow[] = [];
  for (const [industry, e] of by) {
    // Any company with the history counts, as on the reference slide (its coverage
    // column shows e.g. 2 / 1); the coverage is in the hover.
    const c3 = median(e.r3);
    const c5 = median(e.r5);
    const a3 = mean(e.r3);
    const a5 = mean(e.r5);
    const r2 = (v: number | null) => (v == null ? null : Math.round(v * 100) / 100);
    rows.push({
      industry,
      status: classify(a3, a5),
      ret3y: r2(c3),
      ret5y: r2(c5),
      avg3y: r2(a3),
      avg5y: r2(a5),
      status_median: classify(c3, c5),
      thin: e.n < WIND.minStocks,
      n: e.n,
      cov3y: e.r3.length,
      cov5y: e.r5.length,
    });
  }
  rows.sort((a, b) => (a.avg3y ?? 1e9) - (b.avg3y ?? 1e9));
  const data = { rows, as_of: asOf };
  cycleCache.set(source, { at: priced.at, data });
  return data;
}

// ---- Sector valuation: % of companies under / over their own history --------------------

export const VAL = {
  /** Under / over = current P/E this far below / above the company's 5-year median P/E. */
  band: 0.15,
  /** Extreme under / over = twice the soft band (30%). */
  extremeBand: 0.3,
  years: 5,
  minYears: 3,
  /** Last-12-months sales must be within this range of the latest annual sales, or the quarters are another currency / basis. */
  ttmSalesMin: 0.7,
  ttmSalesMax: 1.6,
  /** Latest annual EPS stands in for today only within this many days of its year end. */
  annualEpsMaxAgeDays: 460,
  /** Latest price no older than this. */
  priceMaxAgeDays: 21,
  /** A year-end P/E needs a close within this many days before the year end. */
  yearEndSlackDays: 10,
  /**
   * P/E outside this range is not meaningful: below 2 means old prices not
   * adjusted for a consolidation (ISERA's "median 0.4"), above 300 means
   * profit near zero. Such years are dropped; such a stock today is not scored.
   */
  peMin: 2,
  peMax: 300,
  /** Today's EPS outside this multiple of the company's usual EPS = one-off profit or collapse: not scored. */
  epsSwingMax: 3,
  /** Usual (median) EPS below ₹0.10: P/E is noise. */
  epsMin: 0.1,
  /** Quarterly EPS below ₹0.50 is too rounded to work out the share count: use the annual EPS. */
  quarterEpsMin: 0.5,
} as const;
export type ValVerdict = "under" | "fair" | "over";
export type ValDistKey = "extreme_under" | "under" | "fair" | "over" | "extreme_over";
export type ValStock = { t: string; name: string; pe: number; peMedian: number; ratio: number; verdict: ValVerdict };
export type ValSector = {
  industry: string;
  n: number;
  scored: number;
  under: number;
  over: number;
  under_pct: number;
  over_pct: number;
  stocks: ValStock[];
};
export type ValSkipReason = "no_results" | "no_prices" | "short_history" | "no_eps_now" | "pe_range" | "eps_swing" | "tiny_eps";
export type ValDistribution = {
  analyzed: number;
  /** Companies in the Value universe (scored + skipped). */
  universe: number;
  /** Why the others were not scored. */
  skipped: Record<ValSkipReason, number>;
  buckets: Array<{ key: ValDistKey; label: string; n: number }>;
};
export type ValMcapSegment = {
  key: string;
  label: string;
  n: number;
  under_pct: number;
  over_pct: number;
};
export type ValGraphs = {
  distribution: ValDistribution;
  mcap_segments: ValMcapSegment[];
};

const VAL_DIST_LABELS: Record<ValDistKey, string> = {
  extreme_under: "Extremely Undervalued",
  under: "Undervalued",
  fair: "Fairly Valued",
  over: "Overvalued",
  extreme_over: "Extremely Overvalued",
};

/** Market-cap buckets (₹ Cr) for Segment Under/Over % — same bands as the reference UI. */
const VAL_MCAP_BANDS: Array<{ key: string; label: string; min: number; max: number | null }> = [
  { key: "0-100", label: "0-100 Cr", min: 0, max: 100 },
  { key: "100-250", label: "100-250 Cr", min: 100, max: 250 },
  { key: "250-500", label: "250-500 Cr", min: 250, max: 500 },
  { key: "500-1000", label: "500-1000 Cr", min: 500, max: 1000 },
  { key: "1000-2500", label: "1000-2500 Cr", min: 1000, max: 2500 },
  { key: "2500-5000", label: "2500-5000 Cr", min: 2500, max: 5000 },
  { key: "5000-10000", label: "5000-10000 Cr", min: 5000, max: 10000 },
  { key: "10000-20000", label: "10000-20000 Cr", min: 10000, max: 20000 },
  { key: "20000-50000", label: "20000-50000 Cr", min: 20000, max: 50000 },
  { key: "50000+", label: "Above 50000 Cr", min: 50000, max: null },
];

export function valDistKey(ratio: number): ValDistKey {
  if (ratio < 1 - VAL.extremeBand) return "extreme_under";
  if (ratio < 1 - VAL.band) return "under";
  if (ratio > 1 + VAL.extremeBand) return "extreme_over";
  if (ratio > 1 + VAL.band) return "over";
  return "fair";
}

function valMcapBand(mcap: number | null | undefined) {
  if (mcap == null || !Number.isFinite(mcap) || mcap < 0) return null;
  for (const b of VAL_MCAP_BANDS) {
    if (mcap >= b.min && (b.max == null || mcap < b.max)) return b;
  }
  return VAL_MCAP_BANDS[VAL_MCAP_BANDS.length - 1]!;
}

let valCache: {
  at: number;
  data: { rows: ValSector[]; as_of: string | null; distribution: ValDistribution; mcap_segments: ValMcapSegment[] };
} | null = null;

/**
 * For every company with Screener annual EPS: P/E at each year end (price on
 * that date ÷ that year's EPS) over the last 5 years → median, vs today's P/E.
 * Loss years are skipped. Strict data checks (a stock is left out rather than
 * scored on bad numbers):
 *   - today's EPS = last-12-months profit ÷ today's share count (split-safe),
 *     only when last-12-months sales match the annual sales (0.7–1.6×) —
 *     Infosys's Yahoo quarters were in US dollars;
 *   - else the latest annual EPS, only if its year ended within ~15 months;
 *   - latest price within 21 days; each year-end price within 10 days;
 *   - rights / partly-paid lines left out.
 * A sector's undervalued % = share of its scored companies more than 15% below
 * their own median P/E (overvalued: more than 15% above).
 */
export async function buildSectorValuation(opts?: {
  fresh?: boolean;
}): Promise<{
  rows: ValSector[];
  as_of: string | null;
  distribution: ValDistribution;
  mcap_segments: ValMcapSegment[];
}> {
  if (!opts?.fresh && valCache && Date.now() - valCache.at < 30 * 60_000) return valCache.data;
  const scan = buildScannerData();
  const screener = loadScreenerIndustryMap();
  const annual = new Map<string, { dates: string[]; eps: Array<number | null> }>();
  try {
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      for (const r of db.prepare(`SELECT UPPER(ticker) AS t, annual_json FROM screener_annual_cache`).all() as Array<{
        t: string;
        annual_json: string;
      }>) {
        try {
          const a = JSON.parse(r.annual_json) as { dates: string[]; eps: Array<number | null> };
          if (a.dates?.length) annual.set(r.t, a);
        } catch {
          /* skip */
        }
      }
    } finally {
      db.close();
    }
  } catch {
    /* none */
  }
  const years = rotationFetchYears();
  let asOf: string | null = null;
  const dayMs = 86_400_000;
  const valRows = scan.rows
    .filter((r) => !isRightsOrPartlyPaid(r.t, r.name))
    .map((r) => {
      const tax = valueTaxonomy(r.t, screener);
      return tax ? { ...r, industry: tax.industry, sector: tax.sector } : null;
    })
    .filter((r): r is NonNullable<typeof r> => !!r && !!r.industry);
  const per = await runConcurrent(valRows, 8, async (r) => {
    const a = annual.get(r.t) as { dates: string[]; eps: Array<number | null>; sales?: Array<number | null> } | undefined;
    if (!a) return { skip: "no_results" as const };
    try {
      const bars = await rotationCloses(r.t, r.market || "NSE", years);
      if (bars.length < 200) return { skip: "no_prices" as const };
      const last = bars[bars.length - 1]!;
      if (Date.now() - Date.parse(`${last.date}T12:00:00Z`) > VAL.priceMaxAgeDays * dayMs) return { skip: "no_prices" as const };
      if (!asOf || last.date > asOf) asOf = last.date;
      // Last close on/before the date, and not from before a hole in the history.
      const priceOn = (date: string) => {
        if (bars[0]!.date > date) return null;
        let hit: { date: string; close: number } | null = null;
        for (const b of bars) {
          if (b.date > date) break;
          hit = b;
        }
        if (!hit) return null;
        const lag = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${hit.date}T00:00:00Z`)) / dayMs;
        return lag <= VAL.yearEndSlackDays ? hit.close : null;
      };
      // Year-end P/Es over the last 5 years (annual columns only, positive EPS).
      const months = new Map<string, number>();
      for (const d of a.dates) months.set(d.slice(5, 7), (months.get(d.slice(5, 7)) ?? 0) + 1);
      const main = [...months].sort((x, y) => y[1] - x[1])[0]?.[0];
      const pes: Array<{ pe: number; eps: number }> = [];
      a.dates.forEach((d, i) => {
        if (d.slice(5, 7) !== main) return;
        // A year that is not ~12 months long (financial year changed: Nestlé's 15-month 2024) skews EPS.
        if (i > 0) {
          const gap = (Date.parse(`${d.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.dates[i - 1]!.slice(0, 10)}T00:00:00Z`)) / dayMs;
          if (gap < 330 || gap > 400) return;
        }
        const e = a.eps[i];
        if (e == null || e <= 0) return;
        const p = priceOn(d);
        if (p == null) return;
        const pe = p / e;
        if (pe >= VAL.peMin && pe <= VAL.peMax) pes.push({ pe, eps: e });
      });
      const histRows = pes.slice(-VAL.years);
      if (histRows.length < VAL.minYears) return { skip: "short_history" as const };
      const hist = histRows.map((h) => h.pe);
      const epsSorted = histRows.map((h) => h.eps).sort((x, y) => x - y);
      const usualEps =
        epsSorted.length % 2
          ? epsSorted[epsSorted.length >> 1]!
          : (epsSorted[epsSorted.length / 2 - 1]! + epsSorted[epsSorted.length / 2]!) / 2;
      if (usualEps < VAL.epsMin) return { skip: "tiny_eps" as const };
      const sorted = [...hist].sort((x, y) => x - y);
      const med = sorted.length % 2 ? sorted[sorted.length >> 1]! : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
      // Today's EPS — split-safe and checked against the annual sales.
      const annualIdx = a.dates.map((d, i) => (d.slice(5, 7) === main ? i : -1)).filter((i) => i >= 0);
      const lastAnnSales = (() => {
        for (let k = annualIdx.length - 1; k >= 0; k--) {
          const v = a.sales?.[annualIdx[k]!];
          if (v != null && v > 0) return v;
        }
        return null;
      })();
      // Yahoo-sourced quarters can be in rupees, not crores (no Indian company has ₹10 lakh Cr a quarter).
      const quarters = (loadCachedQuartersSeries(r.t) ?? []).map((q) =>
        Math.abs(q.revenue ?? 0) > 1e6
          ? { ...q, revenue: q.revenue == null ? null : q.revenue / 1e7, netIncome: q.netIncome == null ? null : q.netIncome / 1e7 }
          : q,
      );
      const qs = trailingYear(quarters, Date.now(), (q) => q.revenue != null && q.netIncome != null);
      let epsNow: number | null = null;
      if (qs && lastAnnSales) {
        const ttmSales = qs.reduce((t, q) => t + (q.revenue as number), 0);
        const ttmProfit = qs.reduce((t, q) => t + (q.netIncome as number), 0);
        const latest = qs[qs.length - 1]!;
        // Today's share count from the latest result: EPS from before a split can't mix in.
        // Small quarterly EPS is too rounded (0.02 could be 0.024) to give the share count.
        const shares =
          latest.eps != null &&
          Math.abs(latest.eps) >= VAL.quarterEpsMin &&
          latest.netIncome != null &&
          latest.netIncome / latest.eps > 0
            ? latest.netIncome / latest.eps
            : null;
        const fit = ttmSales / lastAnnSales;
        if (shares && fit >= VAL.ttmSalesMin && fit <= VAL.ttmSalesMax) epsNow = ttmProfit / shares;
      }
      if (epsNow == null) {
        // Latest annual EPS, only when its year ended recently.
        for (let k = annualIdx.length - 1; k >= 0; k--) {
          const i = annualIdx[k]!;
          const e = a.eps[i];
          if (e == null) continue;
          if (Date.now() - Date.parse(`${a.dates[i]!.slice(0, 10)}T00:00:00Z`) <= VAL.annualEpsMaxAgeDays * dayMs) epsNow = e;
          break;
        }
      }
      if (epsNow == null || epsNow <= 0 || med <= 0) return { skip: "no_eps_now" as const };
      // One-off profit or a collapse in earnings: the P/E says nothing about price.
      if (epsNow > usualEps * VAL.epsSwingMax || epsNow < usualEps / VAL.epsSwingMax) return { skip: "eps_swing" as const };
      const pe = last.close / epsNow;
      if (pe < VAL.peMin || pe > VAL.peMax) return { skip: "pe_range" as const };
      const ratio = pe / med;
      const verdict: ValVerdict = ratio < 1 - VAL.band ? "under" : ratio > 1 + VAL.band ? "over" : "fair";
      return {
        skip: null,
        industry: r.industry,
        mcap: r.mcap,
        s: {
          t: r.t,
          name: r.name,
          pe: Math.round(pe * 10) / 10,
          peMedian: Math.round(med * 10) / 10,
          ratio: Math.round(ratio * 100) / 100,
          verdict,
        },
      };
    } catch {
      return { skip: "no_prices" as const };
    }
  });
  const skipped: Record<ValSkipReason, number> = {
    no_results: 0,
    no_prices: 0,
    short_history: 0,
    no_eps_now: 0,
    pe_range: 0,
    eps_swing: 0,
    tiny_eps: 0,
  };
  const by = new Map<string, ValSector>();
  for (const r of valRows) {
    if (!r.industry) continue;
    const e = by.get(r.industry) ?? { industry: r.industry, n: 0, scored: 0, under: 0, over: 0, under_pct: 0, over_pct: 0, stocks: [] };
    e.n++;
    by.set(r.industry, e);
  }
  const mcapAcc = new Map<string, { n: number; under: number; over: number }>();
  for (const b of VAL_MCAP_BANDS) mcapAcc.set(b.key, { n: 0, under: 0, over: 0 });
  for (const p of per) {
    if (!p) continue;
    if (p.skip) {
      skipped[p.skip]++;
      continue;
    }
    const e = by.get(p.industry)!;
    e.scored++;
    if (p.s.verdict === "under") e.under++;
    if (p.s.verdict === "over") e.over++;
    e.stocks.push(p.s);
    const band = valMcapBand(p.mcap);
    if (band) {
      const m = mcapAcc.get(band.key)!;
      m.n += 1;
      const dist = valDistKey(p.s.ratio);
      if (dist === "under" || dist === "extreme_under") m.under += 1;
      if (dist === "over" || dist === "extreme_over") m.over += 1;
    }
  }
  const rows = [...by.values()].filter((e) => e.scored > 0);
  for (const e of rows) {
    e.under_pct = Math.round((e.under / e.scored) * 1000) / 10;
    e.over_pct = Math.round((e.over / e.scored) * 1000) / 10;
    e.stocks.sort((x, y) => x.ratio - y.ratio);
  }
  const counts: Record<ValDistKey, number> = {
    extreme_under: 0,
    under: 0,
    fair: 0,
    over: 0,
    extreme_over: 0,
  };
  for (const e of rows) {
    for (const s of e.stocks) counts[valDistKey(s.ratio)] += 1;
  }
  const order: ValDistKey[] = ["extreme_under", "under", "fair", "over", "extreme_over"];
  const distribution: ValDistribution = {
    analyzed: order.reduce((a, k) => a + counts[k], 0),
    universe: valRows.length,
    skipped,
    buckets: order.map((key) => ({ key, label: VAL_DIST_LABELS[key], n: counts[key] })),
  };
  const mcap_segments: ValMcapSegment[] = VAL_MCAP_BANDS.map((b) => {
    const m = mcapAcc.get(b.key)!;
    return {
      key: b.key,
      label: b.label,
      n: m.n,
      under_pct: m.n ? Math.round((m.under / m.n) * 1000) / 10 : 0,
      over_pct: m.n ? Math.round((m.over / m.n) * 1000) / 10 : 0,
    };
  }).filter((s) => s.n > 0);
  const data = { rows, as_of: asOf, distribution, mcap_segments };
  valCache = { at: Date.now(), data };
  return data;
}
