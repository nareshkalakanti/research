import { getTheme, isThemeId, listThemes } from "@/lib/rotation-themes";
import fs from "fs";
import path from "path";
import { loadAllCompanies } from "./db";
import { fetchNifty500DailyBars } from "./ohlc";
import { loadStockMaster, masterLabels } from "./stock-master";
import { cachedRotationCloses, onRotationBarsRefreshed, rotationCloses } from "./rotation-bars";
import { isRightsOrPartlyPaid } from "./listing-name-match";
import { loadMetricsMap, refreshPagePrices, upsertMetrics } from "./metrics";
import { tradingviewUrl } from "./links";
import { runConcurrent } from "./scrape-pool";
import {
  getRotationSector,
  listRotationSectors,
  type RotationSector,
  type SectorMember,
} from "./sector-rotation";
import { NIFTY_INDEX_META, ensureIndexConstituents, indexTickerSet, loadIndexConstituents } from "./nse-index-constituents";
import {
  barsCoverWindow,
  capWeightIndex,
  downsampleSeries,
  equalWeightIndex,
  rangeSeriesReturnPct,
  rebaseCloses,
  rotationFetchYears,
  rotationMaxLookbackStart,
  ROTATION_RANGES,
  rotationWindowStart,
  stitchWarmup,
  windowRebaseSeries,
  windowReturnPct,
  type SeriesPoint,
  windowOrListingReturn,
} from "./sector-rotation-series";
import {
  fetchScreenerAnnual,
  fetchScreenerAnnualBs,
} from "./screener-annual";
import { screenerPausedUntil } from "./screener-fetch";
import { fetchScreenerTopRatios } from "./screener-ratios";
import { DATA_DIR, openSqliteNamed } from "./sqlite-utils";
import { loadScreenerIndustryMap } from "./screener-industries";
import { loadStockscansIndustry } from "./stockscans";
import { fetchHtIvForTicker } from "./strategy/ht-fetch";
import { rankIntrinsicValue } from "./strategy/ht-math";
import { loadHtIvMap, upsertHtIvRows } from "./strategy/ht-store";
import type { HtCachedRow, HtStockRow } from "./strategy/ht-types";

/** Complete HT legs usable for intra-sector ranking (freshness optional). */
function htRankable(ht: HtCachedRow | undefined): boolean {
  return (
    !!ht &&
    ht.status === "ok" &&
    ht.sales_growth_3y != null &&
    ht.roce_3y != null &&
    ht.pb != null &&
    ht.pb > 0
  );
}

function isHtRateLimited(row: HtCachedRow): boolean {
  return /too many requests|rate.?limit|429|Edge:\s*Too Many/i.test(
    row.detail || "",
  );
}

function salesCagr3yPct(sales: Array<number | null>): number | null {
  const vals = sales.filter(
    (v): v is number => v != null && Number.isFinite(v) && v > 0,
  );
  if (vals.length < 2) return null;
  const latest = vals[vals.length - 1]!;
  // Prefer true 3Y (4 points); else longest available span for young listings.
  const span = Math.min(3, vals.length - 1);
  const prior = vals[vals.length - 1 - span]!;
  if (prior <= 0) return null;
  return Math.round(((latest / prior) ** (1 / span) - 1) * 10000) / 100;
}

function roceAvg3yPct(roce: Array<number | null>): number | null {
  const vals: number[] = [];
  for (let i = roce.length - 1; i >= 0 && vals.length < 3; i--) {
    const v = roce[i];
    if (v == null || !Number.isFinite(v)) continue;
    // Screener annual series is usually percent; tolerate ratios.
    vals.push(Math.abs(v) <= 1.5 ? v * 100 : v);
  }
  if (!vals.length) return null;
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100;
}

/** Screener fallback when Yahoo HT is rate-limited / incomplete. */
async function fetchHtIvFromScreener(opts: {
  ticker: string;
  market?: string | null;
  name?: string | null;
  /** Bypass Screener TTL so a prior empty scrape does not stick. */
  force?: boolean;
}): Promise<HtCachedRow> {
  const ticker = opts.ticker.toUpperCase();
  const now = new Date().toISOString();
  const force = opts.force === true;
  try {
    const [annual, bs, ratios] = await Promise.all([
      fetchScreenerAnnual(ticker, { force }),
      fetchScreenerAnnualBs(ticker, { force }),
      fetchScreenerTopRatios(ticker, { force }),
    ]);
    const growth = salesCagr3yPct(annual.sales);
    const roce = roceAvg3yPct(annual.roce);
    const bookCr = [...(bs.book_value || [])]
      .reverse()
      .find((v) => v != null && v > 0);
    const mcap = ratios.market_cap_cr;
    const price = ratios.current_price;
    let pb: number | null = null;
    if (mcap != null && mcap > 0 && bookCr != null && bookCr > 0) {
      pb = Math.round((mcap / bookCr) * 100) / 100;
    }
    if (
      growth != null &&
      roce != null &&
      pb != null &&
      pb > 0
    ) {
      return {
        ticker,
        market: opts.market ?? null,
        name: opts.name ?? null,
        price: price ?? null,
        market_cap_cr: mcap ?? null,
        sales_growth_3y: growth,
        earnings_growth_3y: null,
        roce_3y: roce,
        pb,
        pe_ratio: ratios.stock_pe ?? null,
        status: "ok",
        detail: "screener",
        fetched_at: now,
      };
    }
    return {
      ticker,
      market: opts.market ?? null,
      name: opts.name ?? null,
      price: price ?? null,
      market_cap_cr: mcap ?? null,
      sales_growth_3y: growth,
      earnings_growth_3y: null,
      roce_3y: roce,
      pb,
      pe_ratio: ratios.stock_pe ?? null,
      status: "failed",
      detail: `screener incomplete (g=${growth} roce=${roce} pb=${pb})`,
      fetched_at: now,
    };
  } catch (e) {
    return {
      ticker,
      market: opts.market ?? null,
      name: opts.name ?? null,
      price: null,
      market_cap_cr: null,
      sales_growth_3y: null,
      earnings_growth_3y: null,
      roce_3y: null,
      pb: null,
      pe_ratio: null,
      status: "failed",
      detail: e instanceof Error ? e.message.slice(0, 120) : "screener failed",
      fetched_at: now,
    };
  }
}

/**
 * Ensure HT IV legs for sector members.
 * - Keep existing ok rows when Yahoo rate-limits
 * - Fall back to Screener for Sales/ROCE/P/B
 * - Serial-ish Yahoo to reduce 429s
 */
async function ensureHtIvForMembers(
  members: SectorMember[],
): Promise<Map<string, HtCachedRow>> {
  const cache = loadHtIvMap();
  const need = members.filter((m) => !htRankable(cache.get(m.ticker.toUpperCase())));
  if (!need.length || screenerPausedUntil()) return cache;

  const batch = need.slice(0, 24);
  const results: HtCachedRow[] = await runConcurrent(batch, 2, async (m) => {
    const prev = cache.get(m.ticker.toUpperCase());
    let row = await fetchHtIvForTicker({
      ticker: m.ticker,
      market: m.market,
      name: m.name,
    });
    if (!htRankable(row)) {
      // Don't let 429 wipe a previously good row.
      if (isHtRateLimited(row) && htRankable(prev)) return prev!;
      const viaScreener = await fetchHtIvFromScreener({
        ticker: m.ticker,
        market: m.market,
        name: m.name,
      });
      if (htRankable(viaScreener)) row = viaScreener;
      else if (htRankable(prev)) return prev!;
    }
    return row;
  });

  const toSave = results.filter((r) => {
    if (htRankable(r)) return true;
    // Persist hard fails, but never replace ok data with rate-limit noise.
    if (isHtRateLimited(r)) return false;
    const prev = cache.get(r.ticker.toUpperCase());
    return !htRankable(prev);
  });
  if (toSave.length) upsertHtIvRows(toSave);
  return loadHtIvMap();
}

export function countMissingHtIv(members: SectorMember[]): number {
  const cache = loadHtIvMap();
  return members.filter((m) => !htRankable(cache.get(m.ticker.toUpperCase())))
    .length;
}

/**
 * User-triggered fill for Sales Growth / ROCE / P/B gaps.
 * Prefer Screener (Yahoo often 429s); process every incomplete member.
 */
const HT_PER_CLICK = 40;
/** Screener fallbacks per click (3 pages each); the 30-min job does the rest slowly. */
const SCREENER_PER_CLICK = 6;

export async function refreshMissingHtIvForMembers(
  members: SectorMember[],
): Promise<{ tried: number; filled: number; still_missing: number }> {
  const cache = loadHtIvMap();
  const missing = members.filter(
    (m) => !htRankable(cache.get(m.ticker.toUpperCase())),
  );
  if (!missing.length) {
    return { tried: 0, filled: 0, still_missing: 0 };
  }
  // At most HT_PER_CLICK stocks per click. Yahoo first (fast, separate
  // limits); Screener (throttled, 3 pages each) only for what Yahoo lacks and
  // only while Screener isn't paused. Click again for the next lot.
  const need = missing.slice(0, HT_PER_CLICK);
  let screenerLeft = SCREENER_PER_CLICK;

  const got = await runConcurrent(need, 2, async (m): Promise<HtCachedRow | null> => {
    const prev = cache.get(m.ticker.toUpperCase());
    const viaYahoo = await fetchHtIvForTicker({
      ticker: m.ticker,
      market: m.market,
      name: m.name,
    });
    if (htRankable(viaYahoo)) return viaYahoo;
    // Screener blocks bursts — only a few fallbacks per click.
    if (screenerLeft <= 0 || screenerPausedUntil()) return htRankable(prev) ? prev! : null;
    screenerLeft -= 1;
    const viaScreener = await fetchHtIvFromScreener({
      ticker: m.ticker,
      market: m.market,
      name: m.name,
      force: true,
    });
    if (htRankable(viaScreener)) return viaScreener;
    if (htRankable(prev)) return prev!;
    return isHtRateLimited(viaYahoo) ? viaScreener : viaYahoo;
  });

  const results = got.filter((r): r is HtCachedRow => !!r);
  const toSave = results.filter((r) => {
    if (htRankable(r)) return true;
    if (isHtRateLimited(r)) return false;
    const prev = cache.get(r.ticker.toUpperCase());
    return !htRankable(prev);
  });
  if (toSave.length) upsertHtIvRows(toSave);

  const next = loadHtIvMap();
  const filled = need.filter((m) =>
    htRankable(next.get(m.ticker.toUpperCase())),
  ).length;
  const still_missing = missing.length - filled;
  return { tried: need.length, filled, still_missing };
}

/**
 * Rotation members without Sales growth / ROCE / P/B, biggest first (₹200 Cr+
 * names are what Top stocks ranks by default). Skips `skip` (tried recently).
 */
export function missingHtIvQueue(skip: Set<string>): SectorMember[] {
  const cache = loadHtIvMap();
  const metrics = loadMetricsMap();
  const seen = new Map<string, SectorMember>();
  for (const s of listRotationSectors()) {
    for (const m of s.members) {
      const k = m.ticker.toUpperCase();
      if (seen.has(k) || skip.has(k) || htRankable(cache.get(k))) continue;
      seen.set(k, m);
    }
  }
  const cap = (m: SectorMember) => metrics.get(m.ticker.toUpperCase())?.market_cap_cr ?? 0;
  return [...seen.values()].sort((a, b) => cap(b) - cap(a));
}

/**
 * Fill one stock's quality legs (Screener only, so the background job stays on
 * the throttled path). Returns true when it is now rankable. Throws
 * ScreenerPausedError-style errors when Screener is paused.
 */
export async function fillHtIvForMember(m: SectorMember): Promise<boolean> {
  if (screenerPausedUntil()) throw new Error("Screener paused");
  const cache = loadHtIvMap();
  const prev = cache.get(m.ticker.toUpperCase());
  const row = await fetchHtIvFromScreener({ ticker: m.ticker, market: m.market, name: m.name, force: true });
  if (htRankable(row)) {
    upsertHtIvRows([row]);
    return true;
  }
  if (!isHtRateLimited(row) && !htRankable(prev)) upsertHtIvRows([row]);
  if (screenerPausedUntil()) throw new Error("Screener paused");
  return false;
}

/**
 * Fill one stock's quality legs from Yahoo (annual results + balance sheet,
 * P/B from the quote). Fast and outside Screener's budget; misses most SME /
 * small BSE names. Throws when Yahoo rate-limits so the caller can stop.
 */
export async function fillHtIvFromYahoo(m: SectorMember): Promise<boolean> {
  const row = await fetchHtIvForTicker({ ticker: m.ticker, market: m.market, name: m.name });
  if (htRankable(row)) {
    upsertHtIvRows([row]);
    return true;
  }
  if (isHtRateLimited(row)) throw new Error("Yahoo rate-limited");
  return false;
}

export async function refreshAllMissingHtIv(): Promise<{
  tried: number;
  filled: number;
  still_missing: number;
}> {
  const seen = new Map<string, SectorMember>();
  for (const s of listRotationSectors()) {
    for (const m of s.members) {
      const k = m.ticker.toUpperCase();
      if (!seen.has(k)) seen.set(k, m);
    }
  }
  return refreshMissingHtIvForMembers([...seen.values()]);
}

export type RotationMemberHtPatch = {
  ticker: string;
  sales_growth_3y: number | null;
  roce_3y: number | null;
  pb: number | null;
  growth_rank: number | null;
  roce_rank: number | null;
  pb_rank: number | null;
  total_score: number | null;
  rank: number | null;
};

/**
 * Rank HT legs from cache only — no OHLC / chart rebuild.
 * Used after "Refresh missing" so the UI can patch the table in place.
 */
export function loadRotationMemberHtPatches(
  members: SectorMember[],
  sectorLabel: string,
  pre?: { cache: Map<string, HtCachedRow>; metrics: ReturnType<typeof loadMetricsMap> },
): RotationMemberHtPatch[] {
  const cache = pre?.cache ?? loadHtIvMap();
  const metrics = pre?.metrics ?? loadMetricsMap();
  const base = members.map((m) => {
    const key = m.ticker.toUpperCase();
    const ht = cache.get(key);
    const ok = htRankable(ht);
    const met = metrics.get(key);
    return {
      ticker: key,
      market: m.market,
      name: m.name,
      price: met?.price ?? ht?.price ?? null,
      market_cap_cr: met?.market_cap_cr ?? ht?.market_cap_cr ?? null,
      sales_growth_3y: ok ? ht!.sales_growth_3y : null,
      roce_3y: ok ? ht!.roce_3y : null,
      pb: ok ? ht!.pb : null,
    };
  });
  const htRows: HtStockRow[] = base
    .filter(
      (m) =>
        m.sales_growth_3y != null &&
        m.roce_3y != null &&
        m.pb != null &&
        m.pb > 0,
    )
    .map((m) => ({
      ticker: m.ticker,
      market: m.market,
      name: m.name,
      sector: sectorLabel,
      sub_sector: null,
      price: m.price,
      market_cap_cr: m.market_cap_cr,
      sales_growth_3y: m.sales_growth_3y!,
      roce_3y: m.roce_3y!,
      pb: m.pb!,
      pe_ratio: null,
    }));
  const ranked = rankIntrinsicValue(htRows);
  const byTicker = new Map(ranked.map((r) => [r.ticker.toUpperCase(), r]));
  return base.map((m) => {
    const r = byTicker.get(m.ticker);
    return {
      ticker: m.ticker,
      sales_growth_3y: m.sales_growth_3y,
      roce_3y: m.roce_3y,
      pb: m.pb,
      growth_rank: r?.growth_rank ?? null,
      roce_rank: r?.roce_rank ?? null,
      pb_rank: r?.pb_rank ?? null,
      total_score: r?.total_score ?? null,
      rank: r?.rank ?? null,
    };
  });
}

/** Refresh Yahoo quotes for members missing price / mcap / today %. */
export async function refreshRotationMemberMetrics(
  members: SectorMember[],
  opts?: { force?: boolean },
): Promise<number> {
  if (!members.length) return 0;
  return refreshPagePrices(
    members.map((m) => ({ ticker: m.ticker, market: m.market })),
    { force: opts?.force, concurrency: 8 },
  );
}

export async function refreshAllRotationMetricsGaps(): Promise<number> {
  const seen = new Map<string, SectorMember>();
  for (const s of listRotationSectors()) {
    for (const m of s.members) {
      const k = m.ticker.toUpperCase();
      if (!seen.has(k)) seen.set(k, m);
    }
  }
  const metrics = loadMetricsMap();
  const gaps = [...seen.values()].filter((m) => {
    const row = metrics.get(m.ticker.toUpperCase());
    return (
      !row ||
      row.price == null ||
      row.market_cap_cr == null ||
      row.change_pct == null
    );
  });
  return refreshRotationMemberMetrics(gaps, { force: true });
}

export type RotationMemberRow = {
  ticker: string;
  name: string;
  market: string;
  mcap_cr: number | null;
  price: number | null;
  change_pct: number | null;
  window_pct: number | null;
  /** Set when the stock listed inside the window: window_pct is the return since this date. */
  listed_since?: string | null;
  spark: SeriesPoint[];
  /** Long unrebased-to-window path for client range switches. */
  spark_full?: SeriesPoint[];
  tv_url: string;
  /** Hard-Truth / Ranked Companies legs (within this sector). */
  sales_growth_3y?: number | null;
  roce_3y?: number | null;
  pb?: number | null;
  growth_rank?: number | null;
  roce_rank?: number | null;
  pb_rank?: number | null;
  total_score?: number | null;
  rank?: number | null;
};

export type RotationSectorCard = {
  id: string;
  label: string;
  n: number;
  up: number;
  down: number;
  starred: boolean;
  sector_pct: number | null;
  bench_pct: number | null;
  today_pct: number | null;
  search: string;
  /** Member market caps (₹ Cr) — client min/max mcap filter. */
  mcaps: Array<number | null>;
  /** Member tickers (upper) — parallel to mcaps; client Nifty 500 filter. */
  tickers: string[];
  sector: SeriesPoint[];
  bench: SeriesPoint[];
  /** Sector line with moving-average warm-up, valid for `window_range` only. */
  sector_full?: SeriesPoint[];
  bench_full?: SeriesPoint[];
  /** Period the sector series was built for; its stock set differs by period. */
  window_range?: string;
  /** StockScans large sector (parent of this industry basket). */
  ss_sector?: string | null;
  /** Per-ticker StockScans sector (parallel to `tickers`) for true sector rollups. */
  ticker_sectors?: Array<string | null>;
};

/** Prefix for virtual StockScans-sector baskets (not stored in sector_rotation.db). */
export const ROLLUP_ID_PREFIX = "rollup:";

export function isRollupSectorId(id: string): boolean {
  return id.startsWith(ROLLUP_ID_PREFIX);
}

export function rollupSectorLabel(id: string): string {
  return isRollupSectorId(id) ? id.slice(ROLLUP_ID_PREFIX.length).trim() : "";
}

/**
 * Members whose StockScans sector matches `sectorLabel` (case-insensitive).
 * Dedupes across industry baskets — one ticker appears once.
 */
export function membersForStockscansSector(sectorLabel: string): SectorMember[] {
  const want = sectorLabel.trim().toLowerCase();
  if (!want) return [];
  const labels = masterLabels();
  const seen = new Set<string>();
  const out: SectorMember[] = [];
  for (const s of listRotationSectors()) {
    for (const m of s.members) {
      const t = m.ticker.toUpperCase();
      if (seen.has(t)) continue;
      const sec = labels.get(t)?.sector?.trim();
      if (!sec || sec.toLowerCase() !== want) continue;
      seen.add(t);
      out.push({
        ticker: t,
        name: m.name,
        market: m.market,
      });
    }
  }
  return out;
}

/** Industry basket id, or `rollup:Sector Name` built from true StockScans sectors. */
export function resolveRotationSector(id: string): RotationSector | null {
  const want = (id || "").trim();
  if (!want) return null;
  if (isRollupSectorId(want)) {
    const label = rollupSectorLabel(want);
    if (!label) return null;
    const members = membersForStockscansSector(label);
    if (!members.length) return null;
    return {
      id: `${ROLLUP_ID_PREFIX}${label}`,
      label,
      starred: false,
      created_at: "",
      members,
    };
  }
  if (isDivergenceId(want)) return divergenceBasket(want);
  if (isThemeId(want)) return getTheme(want);
  return getRotationSector(want);
}

/** Distinct StockScans sector labels present on rotation members. */
function stockscansSectorLabels(): string[] {
  const labels = masterLabels();
  const seen = new Map<string, string>(); // lower → canonical
  for (const s of listRotationSectors()) {
    for (const m of s.members) {
      const sec = labels.get(m.ticker.toUpperCase())?.sector?.trim();
      if (!sec) continue;
      const key = sec.toLowerCase();
      if (!seen.has(key)) seen.set(key, sec);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

function tickerSectorsFor(tickers: string[]): Array<string | null> {
  const labels = masterLabels();
  return tickers.map((t) => labels.get(t.toUpperCase())?.sector?.trim() || null);
}

/** Majority StockScans sector among basket members (fallback: industry→sector map). */
// One stock-master read per board build, not one per basket (460 baskets × ~6k rows was ~3s).
let masterMemo: { at: number; map: ReturnType<typeof loadStockMaster> } | null = null;
function stockMasterShort(): ReturnType<typeof loadStockMaster> {
  if (masterMemo && Date.now() - masterMemo.at < 10_000) return masterMemo.map;
  masterMemo = { at: Date.now(), map: loadStockMaster() };
  return masterMemo.map;
}

function stockscansSectorForMembers(tickers: string[], industryLabel: string): string | null {
  const master = stockMasterShort();
  const votes = new Map<string, number>();
  for (const t of tickers) {
    const sec = master.get(t.toUpperCase())?.sector?.trim();
    if (!sec) continue;
    votes.set(sec, (votes.get(sec) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [sec, n] of votes) {
    if (n > bestN) {
      best = sec;
      bestN = n;
    }
  }
  if (best) return best;
  // No members mapped: look up any stock with this industry label.
  for (const m of master.values()) {
    if (m.source !== "stockscans") continue;
    if (m.industry === industryLabel && m.sector) return m.sector;
  }
  return null;
}

/** Metrics older than this are ignored when no bars are at hand (lite board). */
const STALE_METRICS_MS = 3 * 86_400_000;

function dayStats(
  members: SectorMember[],
  metrics: ReturnType<typeof loadMetricsMap>,
  packed?: Array<{ member: SectorMember; bars: Array<{ date: string; close: number }> }>,
): { today_pct: number | null; up: number; down: number } {
  let up = 0;
  let down = 0;
  let sum = 0;
  let n = 0;
  const now = Date.now();
  const changes = packed
    ? packed.map(({ member, bars }) => priceAndChange(metrics.get(member.ticker.toUpperCase()), bars).change_pct)
    : members.map((m) => {
        const row = metrics.get(m.ticker.toUpperCase());
        const at = row?.fetched_at ? Date.parse(row.fetched_at) : NaN;
        // Without bars, a weeks-old change_pct is worse than none.
        return Number.isFinite(at) && now - at < STALE_METRICS_MS ? row!.change_pct : null;
      });
  for (const ch of changes) {
    if (ch == null || !Number.isFinite(ch)) continue;
    n += 1;
    sum += ch;
    if (ch > 0) up += 1;
    else if (ch < 0) down += 1;
  }
  return {
    today_pct: n ? sum / n : null,
    up,
    down,
  };
}

const IST_OFFSET_MS = 5.5 * 3_600_000;

/**
 * Price and day change for a row. metrics.db can lag by weeks for thinly
 * refreshed tickers (e.g. VIPULORG showed +3.53% from Oct 23), while the
 * rotation bars refresh after every close — so the bars win unless the
 * metrics row was fetched on a later IST day than the last bar.
 */
function priceAndChange(
  m: { price: number | null; change_pct: number | null; fetched_at: string } | undefined,
  bars: Array<{ date: string; close: number }>,
): { price: number | null; change_pct: number | null } {
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  const barPrice = last && Number.isFinite(last.close) ? last.close : null;
  const barChange =
    barPrice != null && prev && prev.close > 0 ? ((barPrice - prev.close) / prev.close) * 100 : null;
  const fetchedMs = m?.fetched_at ? Date.parse(m.fetched_at) : NaN;
  const metricsDay = Number.isFinite(fetchedMs)
    ? new Date(fetchedMs + IST_OFFSET_MS).toISOString().slice(0, 10)
    : "";
  const metricsNewer = !!m && (!last || metricsDay > last.date);
  return {
    price: metricsNewer ? m!.price ?? barPrice : barPrice ?? m?.price ?? null,
    change_pct: metricsNewer ? m!.change_pct ?? barChange : barChange ?? m?.change_pct ?? null,
  };
}

async function memberBars(members: SectorMember[], years: number) {
  const bars = await runConcurrent(members, 4, async (m) => {
    try {
      return await rotationCloses(m.ticker, m.market, years);
    } catch {
      return [];
    }
  });
  return members.map((m, i) => ({ member: m, bars: bars[i] ?? [] }));
}

/**
 * Nifty 500 bars or a clear error. An empty benchmark (Yahoo rate limit)
 * used to give `as_of` "" → every window started in 1970, so cards showed
 * whole-history returns (+30,000%) for every range.
 */
async function niftyBarsOrThrow(years: number) {
  const bars = await fetchNifty500DailyBars(years);
  if (!bars.length || !bars[bars.length - 1]?.date) {
    throw new Error(
      "Nifty 500 prices unavailable right now (Yahoo) — returns not computed. Try again in a minute.",
    );
  }
  return bars;
}

export type RotationWeight = "equal" | "cap";

type PackedMember = { member: SectorMember; bars: Array<{ date: string; close: number }> };

/** Days a stock's last close may trail the period end before it leaves the basket. */
const STALE_MEMBER_DAYS = 10;

/**
 * Basket members as of the period end (the Nifty 500's last close):
 * - closes after it are cut, so a basket and the Nifty end on the same day
 *   (Yahoo's index can trail the stocks by a session: lines ran to 12-09
 *   against a 12-08 benchmark);
 * - a stock whose closes stop more than STALE_MEMBER_DAYS before it (delisted,
 *   merged, suspended, or no longer updating: JBCHEPHARM stopped 2026-07-16)
 *   is left out instead of counting at a frozen price.
 */
function fitToEnd(packed: PackedMember[], end: string): PackedMember[] {
  if (!end) return packed;
  const endMs = Date.parse(`${end}T00:00:00Z`);
  return packed.map((p) => {
    const bars = (p.bars[p.bars.length - 1]?.date ?? "") > end ? p.bars.filter((b) => b.date <= end) : p.bars;
    const lastDate = bars[bars.length - 1]?.date;
    const stale = !lastDate || endMs - Date.parse(`${lastDate}T00:00:00Z`) > STALE_MEMBER_DAYS * 86_400_000;
    if (stale) return { member: p.member, bars: [] };
    return bars === p.bars ? p : { member: p.member, bars };
  });
}

/** Drop rights / partly-paid stubs so they don't dilute the sector line. */
function coreMembers(packed: PackedMember[]): PackedMember[] {
  const core = packed.filter(
    (p) => !isRightsOrPartlyPaid(p.member.ticker, p.member.name),
  );
  return core.length ? core : packed;
}

/**
 * Sector line for one period: only stocks with prices across the whole period,
 * each starting at the same base on the first day. A recent listing can't
 * inflate the return. `long` adds earlier history for moving-average warm-up.
 */
function sectorWindow(
  packed: PackedMember[],
  start: string,
  lookback: string,
  weight: RotationWeight,
  metrics: ReturnType<typeof loadMetricsMap>,
  range?: string,
): { windowed: SeriesPoint[]; long: SeriesPoint[] } {
  const use = coreMembers(packed).filter((p) => barsCoverWindow(p.bars, start, range));
  if (!use.length) return { windowed: [], long: [] };
  const windowed = sectorIndex(use, start, weight, metrics);
  return {
    windowed,
    long: stitchWarmup(sectorIndex(use, lookback, weight, metrics), windowed),
  };
}

function sectorIndex(
  packed: PackedMember[],
  start: string,
  weight: RotationWeight,
  metrics: ReturnType<typeof loadMetricsMap>,
) {
  const use = coreMembers(packed);
  if (weight === "cap") {
    return capWeightIndex(
      use.map((p) => ({
        bars: p.bars,
        mcap: metrics.get(p.member.ticker.toUpperCase())?.market_cap_cr ?? null,
      })),
      start,
    );
  }
  return equalWeightIndex(
    use.map((p) => p.bars),
    start,
  );
}

function memberMcaps(
  members: SectorMember[],
  metrics: ReturnType<typeof loadMetricsMap>,
): Array<number | null> {
  return members.map((m) => metrics.get(m.ticker.toUpperCase())?.market_cap_cr ?? null);
}

/** Market-cap range (₹ Cr, 0 = no bound), as the Trend page filters stocks. */
export type McapBand = { min: number; max: number } | null;

/** Same rule as the page: missing market cap counts as 0. */
function inMcapBand(mcap: number | null | undefined, band: McapBand): boolean {
  if (!band) return true;
  const v = mcap ?? 0;
  return !(band.min && v < band.min) && !(band.max && v > band.max);
}

/** Is this stock's market cap inside the band (all when no band)? */
export function tickerInMcapBand(
  ticker: string,
  band: McapBand,
  metrics: ReturnType<typeof loadMetricsMap> = loadMetricsMap(),
): boolean {
  return inMcapBand(metrics.get(ticker.toUpperCase())?.market_cap_cr, band);
}

/** Every market cap (the divergence pages' "both boxes blank"). */
export const ALL_CAPS: NonNullable<McapBand> = { min: 0, max: 0 };

/** Members inside the band (all when no band): the stocks a card's return is built from. */
function bandMembers(
  members: SectorMember[],
  metrics: ReturnType<typeof loadMetricsMap>,
  band: McapBand,
): SectorMember[] {
  return band ? members.filter((m) => inMcapBand(metrics.get(m.ticker.toUpperCase())?.market_cap_cr, band)) : members;
}

export function parseMcapBand(min: string | null, max: string | null): McapBand {
  const n = (v: string | null) => {
    const x = Number(v);
    return v && Number.isFinite(x) && x > 0 ? x : 0;
  };
  const b = { min: n(min), max: n(max) };
  return b.min || b.max ? b : null;
}

function liteCard(
  s: RotationSector,
  metrics: ReturnType<typeof loadMetricsMap>,
): RotationSectorCard {
  const members = s.members;
  const day = dayStats(members, metrics);
  const tickers = members.map((m) => m.ticker.toUpperCase());
  return {
    id: s.id,
    label: s.label,
    n: members.length,
    up: day.up,
    down: day.down,
    starred: s.starred,
    sector_pct: null,
    bench_pct: null,
    today_pct: day.today_pct,
    search: [s.label, ...members.map((m) => `${m.ticker} ${m.name}`)]
      .join(" ")
      .toLowerCase(),
    mcaps: memberMcaps(members, metrics),
    tickers,
    ticker_sectors: tickerSectorsFor(tickers),
    sector: [],
    bench: [],
    ss_sector: stockscansSectorForMembers(tickers, s.label),
  };
}

async function cardWithSeries(
  s: RotationSector,
  years: number,
  start: string,
  lookback: string,
  weight: RotationWeight,
  metrics: ReturnType<typeof loadMetricsMap>,
  benchLong: SeriesPoint[],
  windowRange: string,
  spark = true,
  band: McapBand = null,
): Promise<RotationSectorCard> {
  const members = s.members;
  // The line and return use only the stocks inside the page's market-cap range
  // (the card's count already does); membership fields stay whole.
  const packed = await memberBars(bandMembers(members, metrics, band), years);
  const { windowed, long: seriesLong } = sectorWindow(
    fitToEnd(packed, benchLong[benchLong.length - 1]?.date ?? ""),
    start,
    lookback,
    weight,
    metrics,
    windowRange,
  );
  const benchWin = windowRebaseSeries(benchLong, start);
  const day = band ? dayStats(members, metrics) : dayStats(members, metrics, packed);
  const tickers = members.map((m) => m.ticker.toUpperCase());
  return {
    id: s.id,
    label: s.label,
    n: members.length,
    up: day.up,
    down: day.down,
    starred: s.starred,
    sector_pct: rangeSeriesReturnPct(windowed, windowRange),
    bench_pct: rangeSeriesReturnPct(benchWin, windowRange),
    today_pct: day.today_pct,
    search: [s.label, ...members.map((m) => `${m.ticker} ${m.name}`)]
      .join(" ")
      .toLowerCase(),
    mcaps: memberMcaps(members, metrics),
    tickers,
    ticker_sectors: tickerSectorsFor(tickers),
    sector: spark ? downsampleSeries(windowed) : seriesLong,
    bench: spark ? downsampleSeries(benchWin) : benchWin,
    sector_full: seriesLong,
    bench_full: benchLong,
    window_range: windowRange,
    ss_sector: isRollupSectorId(s.id)
      ? s.label
      : stockscansSectorForMembers(tickers, s.label),
  };
}

/** Metrics-only board — no OHLC. Fast first paint. */
export function buildRotationLiteBoard(): {
  sectors: RotationSectorCard[];
  themes: RotationSectorCard[];
} {
  const metrics = loadMetricsMap();
  return {
    sectors: listRotationSectors().map((s) => liteCard(s, metrics)),
    // Themes (hand-built baskets) ride along; the page tells them apart by their `theme:` id.
    themes: listThemes().map((s) => liteCard(s, metrics)),
  };
}

export async function hydrateRotationCards(
  ids: string[],
  range: string,
  weight: RotationWeight = "equal",
  band: McapBand = null,
): Promise<{
  range: string;
  as_of: string | null;
  bench_label: string;
  sectors: RotationSectorCard[];
}> {
  const want = [
    ...new Set(ids.map((id) => id.trim()).filter(Boolean)),
  ];
  const sectors = want
    .map((id) => resolveRotationSector(id))
    .filter((s): s is RotationSector => Boolean(s));
  const years = rotationFetchYears();
  const metrics = loadMetricsMap();
  const nifty = await niftyBarsOrThrow(years);
  const last = nifty[nifty.length - 1]?.date || "";
  const start = rotationWindowStart(last, range);
  const lookback = rotationMaxLookbackStart(last);
  const benchLong = rebaseCloses(nifty, lookback);
  const cards = await runConcurrent(sectors, 3, (s) =>
    cardWithSeries(s, years, start, lookback, weight, metrics, benchLong, (range || "6M").toUpperCase(), true, band),
  );
  return {
    range: (range || "6M").toUpperCase(),
    as_of: nifty[nifty.length - 1]?.date ?? null,
    bench_label: NIFTY_INDEX_META.NIFTY_500.label,
    sectors: cards.filter(Boolean),
  };
}

/** Window returns for one sector across every range chip. */
type RankEntry = {
  /** Members signature — recompute just this sector when it changes. */
  sig: string;
  pct: Record<string, number | null>;
};

type RankSnapshot = {
  at: number;
  last: string;
  bench: Record<string, number | null>;
  bySector: Map<string, RankEntry>;
};

/** Ranking is ~1 min cold — keep memory + disk so Top/Bottom is instant after. */
const RANK_TTL_MS = 15 * 60 * 1000;
const RANK_DISK = path.join(DATA_DIR, "rotation_rank_cache.json");
const rankCache = new Map<RotationWeight, RankSnapshot>();
const rankInflight = new Map<RotationWeight, Promise<RankSnapshot>>();
let rankDiskLoaded = false;

function sectorSig(s: RotationSector): string {
  return s.members
    .map((m) => `${m.ticker.toUpperCase()}:${m.market || ""}`)
    .sort()
    .join(",");
}

function pctByRange(
  series: SeriesPoint[],
  last: string,
): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const r of ROTATION_RANGES) {
    out[r] = rangeSeriesReturnPct(
      windowRebaseSeries(series, rotationWindowStart(last, r)),
      r,
    );
  }
  return out;
}

/** v4: includes `rollup:` StockScans-sector baskets (true ticker partition). */
const RANK_DISK_VERSION = 5; // 5: baskets end on the Nifty's last close; stale members left out

type RankDiskFile = {
  v?: number;
  weight: RotationWeight;
  at: number;
  last: string;
  bench: Record<string, number | null>;
  sectors: Array<{ id: string; sig: string; pct: Record<string, number | null> }>;
};

function loadRankDisk(): void {
  if (rankDiskLoaded) return;
  rankDiskLoaded = true;
  try {
    if (!fs.existsSync(RANK_DISK)) return;
    const raw = JSON.parse(fs.readFileSync(RANK_DISK, "utf8")) as RankDiskFile;
    if (!raw?.weight || !raw.last || !Array.isArray(raw.sectors)) return;
    // Drop pre-v2 caches (1D was multi-day from calendar start).
    if (raw.v !== RANK_DISK_VERSION) return;
    const bySector = new Map<string, RankEntry>();
    for (const s of raw.sectors) {
      if (!s?.id || !s.pct) continue;
      bySector.set(s.id, { sig: s.sig || "", pct: s.pct });
    }
    rankCache.set(raw.weight, {
      at: raw.at || 0,
      last: raw.last,
      bench: raw.bench || {},
      bySector,
    });
  } catch {
    /* corrupt / empty */
  }
}

function saveRankDisk(weight: RotationWeight, snap: RankSnapshot): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const payload: RankDiskFile = {
      v: RANK_DISK_VERSION,
      weight,
      at: snap.at,
      last: snap.last,
      bench: snap.bench,
      sectors: [...snap.bySector.entries()].map(([id, e]) => ({
        id,
        sig: e.sig,
        pct: e.pct,
      })),
    };
    fs.writeFileSync(RANK_DISK, JSON.stringify(payload));
  } catch {
    /* disk full / perms — memory cache still works */
  }
}

async function buildRankSnapshot(
  weight: RotationWeight,
  prev: RankSnapshot | null,
): Promise<RankSnapshot> {
  // Industries and themes rank the same way (sectors are rolled up below).
  const sectors = [...listRotationSectors(), ...listThemes()];
  const years = rotationFetchYears();
  const metrics = loadMetricsMap();
  const nifty = await niftyBarsOrThrow(years);
  const last = nifty[nifty.length - 1]?.date || "";
  const lookback = rotationMaxLookbackStart(last);
  const benchLong = rebaseCloses(nifty, lookback);
  // Same trading day: reuse unchanged baskets (even past TTL) so a soft refresh
  // is seconds, not another full minute.
  const reuse = prev && prev.last === last ? prev : null;
  const bySector = new Map<string, RankEntry>();
  const todo: RotationSector[] = [];
  for (const sec of sectors) {
    const sig = sectorSig(sec);
    const hit = reuse?.bySector.get(sec.id);
    if (hit && hit.sig === sig) bySector.set(sec.id, hit);
    else todo.push(sec);
  }
  const fresh = await runConcurrent(todo, 8, async (sec) => {
    const packed = fitToEnd(await memberBars(sec.members, years), last);
    const pct: Record<string, number | null> = {};
    for (const r of ROTATION_RANGES) {
      const start = rotationWindowStart(last, r);
      const use = coreMembers(packed).filter((p) => barsCoverWindow(p.bars, start, r));
      pct[r] = use.length
        ? rangeSeriesReturnPct(sectorIndex(use, start, weight, metrics), r)
        : null;
    }
    return { id: sec.id, sig: sectorSig(sec), pct };
  });
  for (const f of fresh) {
    if (f) bySector.set(f.id, { sig: f.sig, pct: f.pct });
  }

  // StockScans sector rollups: partition by each ticker's true sector (not
  // majority-industry wholesale), so Top/Bottom on Sectors is overlap-free.
  const rollupTodo: RotationSector[] = [];
  for (const label of stockscansSectorLabels()) {
    const sec = resolveRotationSector(`${ROLLUP_ID_PREFIX}${label}`);
    if (!sec || sec.members.length < 1) continue;
    const sig = sectorSig(sec);
    const hit = reuse?.bySector.get(sec.id);
    if (hit && hit.sig === sig) bySector.set(sec.id, hit);
    else rollupTodo.push(sec);
  }
  const rollupFresh = await runConcurrent(rollupTodo, 8, async (sec) => {
    const packed = fitToEnd(await memberBars(sec.members, years), last);
    const pct: Record<string, number | null> = {};
    for (const r of ROTATION_RANGES) {
      const start = rotationWindowStart(last, r);
      const use = coreMembers(packed).filter((p) => barsCoverWindow(p.bars, start, r));
      pct[r] = use.length
        ? rangeSeriesReturnPct(sectorIndex(use, start, weight, metrics), r)
        : null;
    }
    return { id: sec.id, sig: sectorSig(sec), pct };
  });
  for (const f of rollupFresh) {
    if (f) bySector.set(f.id, { sig: f.sig, pct: f.pct });
  }

  return {
    at: Date.now(),
    last,
    bench: pctByRange(benchLong, last),
    bySector,
  };
}

async function rankSnapshot(weight: RotationWeight): Promise<RankSnapshot> {
  loadRankDisk();
  const cached = rankCache.get(weight) ?? null;
  if (cached && Date.now() - cached.at < RANK_TTL_MS) {
    // Cheap when membership is unchanged: only edited sectors recompute.
    const sectors = [
      ...listRotationSectors(),
      ...listThemes(),
      ...stockscansSectorLabels()
        .map((label) => resolveRotationSector(`${ROLLUP_ID_PREFIX}${label}`))
        .filter((s): s is RotationSector => Boolean(s)),
    ];
    const stale = sectors.some(
      (sec) => cached.bySector.get(sec.id)?.sig !== sectorSig(sec),
    );
    if (!stale) return cached;
  }
  const running = rankInflight.get(weight);
  if (running) return running;
  const job = buildRankSnapshot(weight, cached)
    .then((snap) => {
      rankCache.set(weight, snap);
      saveRankDisk(weight, snap);
      return snap;
    })
    .finally(() => rankInflight.delete(weight));
  rankInflight.set(weight, job);
  return job;
}

/** Drop cached ranks (e.g. after a full price refresh / StockScans sync). */
export function invalidateRotationRank(): void {
  rankCache.clear();
  rankInflight.clear();
  bandRankCache.clear();
  bandRankInflight.clear();
  divergenceCache.clear();
  divergenceInflight.clear();
  try {
    if (fs.existsSync(RANK_DISK)) fs.unlinkSync(RANK_DISK);
  } catch {
    /* ignore */
  }
}
// Background bar refresh must NOT wipe ranks — that forced a ~1 min rebuild on
// every filter/range change after hydrate. Explicit Refresh / sync still calls
// invalidateRotationRank. Carry new closes into price / market cap only.
onRotationBarsRefreshed(() => {
  try {
    syncMetricsFromBars();
  } catch {
    /* next refresh retries */
  }
});

const IST_MS = 5.5 * 3_600_000;
/** Biggest move accepted between the stored price and the latest close; beyond it is a split or bad data. */
const MAX_CLOSE_RATIO = 2;

/**
 * Price and market cap from the cached daily close, without calling Yahoo:
 * market cap × (latest close ÷ stored price), i.e. the stored share count at
 * today's price. Only rows older than the newest bar; blanks need a real quote
 * (no share count to scale), and moves beyond 2× are skipped (split / bad data).
 */
export function syncMetricsFromBars(): { checked: number; updated: number; skipped_ratio: number } {
  const metrics = loadMetricsMap();
  const years = rotationFetchYears();
  const seen = new Set<string>();
  const quotes: Parameters<typeof upsertMetrics>[0] = [];
  const marketBy: Record<string, string> = {};
  let checked = 0;
  let skippedRatio = 0;
  for (const sec of listRotationSectors()) {
    for (const m of sec.members) {
      const t = m.ticker.toUpperCase();
      if (seen.has(t)) continue;
      seen.add(t);
      const row = metrics.get(t);
      if (!row || !(row.price != null && row.price > 0) || !(row.market_cap_cr != null && row.market_cap_cr > 0)) continue;
      const bars = cachedRotationCloses(m.ticker, m.market, years);
      const last = bars[bars.length - 1];
      if (!last || !(last.close > 0)) continue;
      checked++;
      const fetchedMs = Date.parse(row.fetched_at);
      const fetchedDay = Number.isFinite(fetchedMs) ? new Date(fetchedMs + IST_MS).toISOString().slice(0, 10) : "";
      if (fetchedDay >= last.date) continue;
      const ratio = last.close / row.price;
      if (ratio > MAX_CLOSE_RATIO || ratio < 1 / MAX_CLOSE_RATIO) {
        skippedRatio++;
        continue;
      }
      const prev = bars[bars.length - 2];
      quotes.push({
        ticker: t,
        yf_symbol: "",
        price: last.close,
        mcap_cr: Math.round(row.market_cap_cr * ratio * 100) / 100,
        sector: null,
        change_pct: prev && prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : null,
      });
      marketBy[t] = m.market;
    }
  }
  const updated = quotes.length ? upsertMetrics(quotes, marketBy) : 0;
  return { checked, updated, skipped_ratio: skippedRatio };
}

const BAND_RANK_MAX = 6;
const bandRankCache = new Map<string, RankSnapshot>();
const bandRankInflight = new Map<string, Promise<RankSnapshot>>();

/**
 * Ranks built from only the stocks inside a market-cap range (the page's
 * ≥ ₹200 Cr): an industry's count left out small stocks while its return still
 * had them (Auto Wheels +29% on all 4 stocks; its 2 in range −14%).
 * Same method as rankSnapshot; kept per weight + range for RANK_TTL_MS.
 */
/** One basket's return by range chip, built from its members inside the cap range. */
async function bandBasketPct(
  sec: RotationSector,
  weight: RotationWeight,
  band: NonNullable<McapBand>,
  metrics: ReturnType<typeof loadMetricsMap>,
  last: string,
  closes: (m: SectorMember) => Promise<Array<{ date: string; close: number }>>,
): Promise<RankEntry> {
  const members = bandMembers(sec.members, metrics, band);
  const packed = fitToEnd(
    await Promise.all(members.map(async (m): Promise<PackedMember> => ({ member: m, bars: await closes(m) }))),
    last,
  );
  const pct: Record<string, number | null> = {};
  for (const r of ROTATION_RANGES) {
    const start = rotationWindowStart(last, r);
    const use = packed.length ? coreMembers(packed).filter((p) => barsCoverWindow(p.bars, start, r)) : [];
    pct[r] = use.length ? rangeSeriesReturnPct(sectorIndex(use, start, weight, metrics), r) : null;
  }
  return { sig: sectorSig(sec), pct };
}

async function bandRankSnapshot(weight: RotationWeight, band: NonNullable<McapBand>): Promise<RankSnapshot> {
  const years = rotationFetchYears();
  const nifty = await niftyBarsOrThrow(years);
  const last = nifty[nifty.length - 1]?.date || "";
  // A new session is a new snapshot, whatever the TTL.
  const key = `${weight}|${band.min}|${band.max}|${last}`;
  const hit = bandRankCache.get(key);
  if (hit && Date.now() - hit.at < RANK_TTL_MS) {
    // Themes are edited by hand: recompute only a theme whose stocks changed (or drop a deleted one).
    const themes = listThemes();
    const live = new Set(themes.map((t) => t.id));
    for (const id of [...hit.bySector.keys()]) if (isThemeId(id) && !live.has(id)) hit.bySector.delete(id);
    const changed = themes.filter((t) => hit.bySector.get(t.id)?.sig !== sectorSig(t));
    if (changed.length) {
      const metrics = loadMetricsMap();
      const closes = (m: SectorMember) => rotationCloses(m.ticker, m.market, years).catch(() => []);
      await runConcurrent(changed, 4, async (t) => {
        hit.bySector.set(t.id, await bandBasketPct(t, weight, band, metrics, last, closes));
      });
    }
    return hit;
  }
  const running = bandRankInflight.get(key);
  if (running) return running;
  const job = (async (): Promise<RankSnapshot> => {
    const metrics = loadMetricsMap();
    const benchLong = rebaseCloses(nifty, rotationMaxLookbackStart(last));
    const sectors = [
      ...listRotationSectors(),
      ...listThemes(),
      ...stockscansSectorLabels()
        .map((label) => resolveRotationSector(`${ROLLUP_ID_PREFIX}${label}`))
        .filter((s): s is RotationSector => Boolean(s)),
    ];
    // A stock sits in an industry and its sector rollup: read its bars once.
    const barsBy = new Map<string, Promise<Array<{ date: string; close: number }>>>();
    const closes = (m: SectorMember) => {
      const k = `${m.ticker.toUpperCase()}|${m.market}`;
      let p = barsBy.get(k);
      if (!p) {
        p = rotationCloses(m.ticker, m.market, years).catch(() => []);
        barsBy.set(k, p);
      }
      return p;
    };
    const bySector = new Map<string, RankEntry>();
    await runConcurrent(sectors, 8, async (sec) => {
      bySector.set(sec.id, await bandBasketPct(sec, weight, band, metrics, last, closes));
    });
    return { at: Date.now(), last, bench: pctByRange(benchLong, last), bySector };
  })()
    .then((snap) => {
      bandRankCache.set(key, snap);
      while (bandRankCache.size > BAND_RANK_MAX) bandRankCache.delete(bandRankCache.keys().next().value!);
      return snap;
    })
    .finally(() => bandRankInflight.delete(key));
  bandRankInflight.set(key, job);
  return job;
}

/** A Trends industry basket for Leaders: its card returns, and its members inside the cap range. */
export type TrendBasket = {
  id: string;
  label: string;
  sector: string;
  members: SectorMember[];
  /** Basket return by range chip: the same figures the Trends cards and Top 20 use. */
  pct: Record<string, number | null>;
};

/** Every Trends industry basket with its card returns (same weight and cap range as the cards). */
export async function trendIndustryBaskets(
  weight: RotationWeight,
  band: McapBand,
): Promise<{ as_of: string; baskets: TrendBasket[]; bench: Record<string, number | null> }> {
  const snap = band ? await bandRankSnapshot(weight, band) : await rankSnapshot(weight);
  const metrics = loadMetricsMap();
  const baskets = listRotationSectors().map((sec) => {
    const tickers = sec.members.map((m) => m.ticker.toUpperCase());
    return {
      id: sec.id,
      label: sec.label,
      sector: stockscansSectorForMembers(tickers, sec.label) ?? "",
      members: bandMembers(sec.members, metrics, band),
      pct: snap.bySector.get(sec.id)?.pct ?? {},
    };
  });
  return { as_of: snap.last || "", baskets, bench: snap.bench };
}

/**
 * All range returns for every basket in one pull (no sparklines / no liteCard).
 * Client stores this once per weight and switches 1D…5Y locally.
 */
export async function rankRotationBoard(
  range: string,
  weight: RotationWeight = "equal",
  band: McapBand = null,
): Promise<{
  range: string;
  as_of: string | null;
  bench_label: string;
  /** Bench return by range chip. */
  bench: Record<string, number | null>;
  /** Basket id → return by range chip. */
  returns: Record<string, Record<string, number | null>>;
  /** Backward-compatible slim rows for the requested range. */
  sectors: Array<{
    id: string;
    sector_pct: number | null;
    bench_pct: number | null;
  }>;
}> {
  const key = (range || "6M").toUpperCase();
  const snap = band ? await bandRankSnapshot(weight, band) : await rankSnapshot(weight);
  const returns: Record<string, Record<string, number | null>> = {};
  for (const [id, e] of snap.bySector) returns[id] = e.pct;
  const sectors = Object.entries(returns).map(([id, pct]) => ({
    id,
    sector_pct: pct[key] ?? null,
    bench_pct: snap.bench[key] ?? null,
  }));
  return {
    range: key,
    as_of: snap.last || null,
    bench_label: NIFTY_INDEX_META.NIFTY_500.label,
    bench: snap.bench,
    returns,
    sectors,
  };
}

export async function buildRotationBoard(
  range: string,
  weight: RotationWeight = "equal",
): Promise<{
  range: string;
  as_of: string | null;
  bench_label: string;
  sectors: RotationSectorCard[];
}> {
  const all = listRotationSectors();
  return hydrateRotationCards(
    all.map((s) => s.id),
    range,
    weight,
  );
}

export async function buildRotationDetail(
  sector: RotationSector,
  range: string,
  weight: RotationWeight = "equal",
  band: McapBand = null,
): Promise<{
  range: string;
  as_of: string | null;
  bench_label: string;
  card: RotationSectorCard;
  members: RotationMemberRow[];
}> {
  // Divergence groups run to ~1,000 stocks: refreshing every one's price page
  // and valuation legs queued their price history behind it (15 min on a first
  // open). Those legs only feed the Board's value ranks, so skip them there.
  const refresh = !isDivergenceId(sector.id);
  // Prices and HT legs refresh in the background: wait at most 3 s, then paint
  // with what is stored (the rest lands for the next open). Waiting on them
  // made big sectors take minutes.
  const capped = <T,>(p: Promise<T>) =>
    Promise.race([p.catch(() => undefined), new Promise<undefined>((r) => setTimeout(r, 3000))]);
  const years = rotationFetchYears();
  const [, nifty, packed] = await Promise.all([
    refresh ? capped(refreshRotationMemberMetrics(sector.members)) : undefined,
    niftyBarsOrThrow(years),
    memberBars(sector.members, years),
    refresh ? capped(ensureHtIvForMembers(sector.members)) : undefined,
  ]);
  const metrics = loadMetricsMap();
  const htCache = loadHtIvMap();
  // When Nifty Yahoo flakes, still window Change % / Trend off member tips.
  const last =
    nifty[nifty.length - 1]?.date ||
    packed
      .map((p) => p.bars[p.bars.length - 1]?.date || "")
      .filter(Boolean)
      .sort()
      .at(-1) ||
    "";
  const start = rotationWindowStart(last, range);
  const lookback = rotationMaxLookbackStart(last);
  const benchLong = rebaseCloses(nifty, lookback);
  const bench = windowRebaseSeries(benchLong, start);
  const rangeKey = (range || "6M").toUpperCase();
  // Header return and line: stocks inside the page's market-cap range, as on the card.
  const inBandSet = new Set(bandMembers(sector.members, metrics, band).map((m) => m.ticker.toUpperCase()));
  const packedBand = band ? packed.filter((p) => inBandSet.has(p.member.ticker.toUpperCase())) : packed;
  const { windowed, long: seriesLong } = sectorWindow(
    fitToEnd(packedBand, nifty[nifty.length - 1]?.date ?? ""),
    start,
    lookback,
    weight,
    metrics,
    rangeKey,
  );
  const sector_pct = rangeSeriesReturnPct(windowed, rangeKey);
  const members: RotationMemberRow[] = packed.map(({ member, bars }) => {
    const key = member.ticker.toUpperCase();
    const m = metrics.get(key);
    const sparkFull = rebaseCloses(bars, lookback);
    const spark = windowRebaseSeries(sparkFull, start);
    const live = priceAndChange(m, bars);
    const ht = htCache.get(key);
    const htOk = htRankable(ht);
    return {
      ticker: member.ticker,
      name: member.name,
      market: member.market,
      mcap_cr: m?.market_cap_cr ?? ht?.market_cap_cr ?? null,
      price: live.price ?? ht?.price ?? null,
      change_pct: live.change_pct,
      ...(() => {
        const r = windowOrListingReturn(sparkFull, start, rangeKey);
        return { window_pct: r.pct, listed_since: r.since };
      })(),
      spark,
      spark_full: sparkFull,
      tv_url: tradingviewUrl(member.ticker, member.market),
      sales_growth_3y: htOk ? ht?.sales_growth_3y ?? null : null,
      roce_3y: htOk ? ht?.roce_3y ?? null : null,
      pb: htOk ? ht?.pb ?? null : null,
    };
  });

  const htRows: HtStockRow[] = members
    .filter(
      (m) =>
        m.sales_growth_3y != null &&
        m.roce_3y != null &&
        m.pb != null &&
        m.pb > 0,
    )
    .map((m) => ({
      ticker: m.ticker.toUpperCase(),
      market: m.market,
      name: m.name,
      sector: sector.label,
      sub_sector: null,
      price: m.price,
      market_cap_cr: m.mcap_cr,
      sales_growth_3y: m.sales_growth_3y!,
      roce_3y: m.roce_3y!,
      pb: m.pb!,
      pe_ratio: null,
    }));
  const ranked = rankIntrinsicValue(htRows);
  const byTicker = new Map(ranked.map((r) => [r.ticker.toUpperCase(), r]));
  for (const m of members) {
    const r = byTicker.get(m.ticker.toUpperCase());
    if (!r) continue;
    m.growth_rank = r.growth_rank ?? null;
    m.roce_rank = r.roce_rank ?? null;
    m.pb_rank = r.pb_rank ?? null;
    m.total_score = r.total_score ?? null;
    m.rank = r.rank ?? null;
  }

  members.sort((a, b) => {
    const ar = a.rank ?? 1e9;
    const br = b.rank ?? 1e9;
    if (ar !== br) return ar - br;
    return (b.mcap_cr ?? -1) - (a.mcap_cr ?? -1);
  });
  const day = dayStats(sector.members, metrics, packed);
  return {
    range: (range || "6M").toUpperCase(),
    as_of: nifty[nifty.length - 1]?.date ?? null,
    bench_label: NIFTY_INDEX_META.NIFTY_500.label,
    card: {
      id: sector.id,
      label: sector.label,
      n: sector.members.length,
      up: day.up,
      down: day.down,
      starred: sector.starred,
      sector_pct,
      bench_pct: rangeSeriesReturnPct(bench, rangeKey),
      today_pct: day.today_pct,
      search: "",
      mcaps: memberMcaps(sector.members, metrics),
      tickers: sector.members.map((m) => m.ticker.toUpperCase()),
      ticker_sectors: tickerSectorsFor(
        sector.members.map((m) => m.ticker.toUpperCase()),
      ),
      // Long sector path for MA warm-up; bench is windowed for DualSpark plotFrom.
      sector: seriesLong,
      bench,
      sector_full: seriesLong,
      bench_full: benchLong,
      window_range: rangeKey,
      ss_sector: isRollupSectorId(sector.id) ? sector.label : null,
    },
    members,
  };
}

// ---- Table view: one sector's stocks, inline ------------------------------------------

export type RotationListRow = {
  ticker: string;
  name: string;
  market: string;
  sector: string | null;
  industry: string | null;
  website: string | null;
  mcap_cr: number | null;
  price: number | null;
  change_pct: number | null;
  window_pct: number | null;
};

/**
 * Stocks of one sector for the expandable table row: cached closes only (no
 * live fetches), so it answers in well under a second.
 */
export async function buildRotationList(
  sector: RotationSector,
  range: string,
): Promise<{ range: string; rows: RotationListRow[] }> {
  const years = rotationFetchYears();
  const metrics = loadMetricsMap();
  const labels = masterLabels();
  const sites = new Map<string, string | null>();
  try {
    for (const c of loadAllCompanies()) sites.set(c.ticker.toUpperCase(), c.website ?? null);
  } catch {
    /* websites optional */
  }
  const packed = await memberBars(sector.members, years);
  const last = packed
    .map((p) => p.bars[p.bars.length - 1]?.date || "")
    .filter(Boolean)
    .sort()
    .at(-1) || "";
  const rangeKey = (range || "6M").toUpperCase();
  const start = rotationWindowStart(last, rangeKey);
  const rows = packed.map(({ member, bars }) => {
    const key = member.ticker.toUpperCase();
    const m = metrics.get(key);
    const lab = labels.get(key);
    return {
      ticker: key,
      name: member.name,
      market: member.market,
      sector: lab?.sector ?? null,
      industry: lab?.industry ?? null,
      website: sites.get(key) ?? null,
      mcap_cr: m?.market_cap_cr ?? null,
      ...priceAndChange(m, bars),
      window_pct: windowReturnPct(
        bars.map((b) => ({ date: b.date, value: b.close })),
        start,
        rangeKey,
      ),
    };
  });
  rows.sort((a, b) => (b.window_pct ?? -Infinity) - (a.window_pct ?? -Infinity));
  return { range: rangeKey, rows };
}

// ---- Top stocks across every sector ----------------------------------------------------

export type RotationTopRow = RotationListRow & {
  bench_pct: number | null;
  sector_id: string;
  sector_label: string;
  sector_pct: number | null;
  sector_n: number;
  /** Total Score rank inside its rotation sector (1 = best), cache only. */
  q_rank: number | null;
  q_of: number;
  total_score: number | null;
  /** The sector's "Best ranked" stock (top Total Score over ₹200 Cr). */
  is_best: boolean;
};

/**
 * Every stock on the board with its period return, its sector's return and its
 * quality rank inside the sector. Cached closes and cached HT legs only — no
 * live fetches — so it answers in about a second.
 */
export async function buildRotationTopStocks(
  range: string,
  weight: RotationWeight = "equal",
): Promise<{ range: string; as_of: string | null; rows: RotationTopRow[] }> {
  const key = (range || "6M").toUpperCase();
  const sectors = listRotationSectors();
  const snap = await rankSnapshot(weight);
  const years = rotationFetchYears();
  const metrics = loadMetricsMap();
  const cache = loadHtIvMap();
  const labels = masterLabels();
  const sites = new Map<string, string | null>();
  try {
    for (const c of loadAllCompanies()) sites.set(c.ticker.toUpperCase(), c.website ?? null);
  } catch {
    /* optional */
  }
  const last = snap.last;
  const start = rotationWindowStart(last, key);
  const rows: RotationTopRow[] = [];
  for (const sec of sectors) {
    const patches = new Map(
      loadRotationMemberHtPatches(sec.members, sec.label, { cache, metrics }).map((p) => [p.ticker, p]),
    );
    const ranked = [...patches.values()].filter((p) => p.rank != null);
    const best = ranked
      .filter((p) => (metrics.get(p.ticker)?.market_cap_cr ?? 0) > 200)
      .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9))[0]?.ticker;
    const packed = await memberBars(sec.members, years);
    for (const { member, bars } of packed) {
      const t = member.ticker.toUpperCase();
      const m = metrics.get(t);
      const lab = labels.get(t);
      const pt = patches.get(t);
      rows.push({
        ticker: t,
        name: member.name,
        market: member.market,
        sector: lab?.sector ?? null,
        industry: lab?.industry ?? null,
        website: sites.get(t) ?? null,
        mcap_cr: m?.market_cap_cr ?? null,
        ...priceAndChange(m, bars),
        window_pct: windowReturnPct(
          bars.map((b) => ({ date: b.date, value: b.close })),
          start,
          key,
        ),
        sector_id: sec.id,
        sector_label: sec.label,
        sector_pct: snap.bySector.get(sec.id)?.pct[key] ?? null,
        bench_pct: snap.bench[key] ?? null,
        sector_n: sec.members.length,
        q_rank: pt?.rank ?? null,
        q_of: ranked.length,
        total_score: pt?.total_score ?? null,
        is_best: best === t,
      });
    }
  }
  return { range: key, as_of: last || null, rows };
}

// ---- Entering an upcycle ----------------------------------------------------------------

export type UpcycleRow = {
  id: string;
  label: string;
  n: number;
  r1m: number | null;
  r3m: number | null;
  r1y: number | null;
  /** 3M return minus Nifty 500 3M return (points). */
  rel3m: number | null;
  /** 1Y return minus Nifty 500 1Y return (points). */
  rel1y: number | null;
};

/**
 * Sectors turning up after a weak stretch: 1Y return below the Nifty 500
 * (was out of favour), 3M return above it (turning), 1M return positive
 * (momentum now), 3+ stocks. Sorted by how far 3M beats the Nifty.
 */
export async function buildUpcycle(weight: RotationWeight = "equal"): Promise<{
  as_of: string | null;
  bench: { r1m: number | null; r3m: number | null; r1y: number | null };
  sectors: UpcycleRow[];
}> {
  const snap = await rankSnapshot(weight);
  const b1m = snap.bench["1M"] ?? null;
  const b3m = snap.bench["3M"] ?? null;
  const b1y = snap.bench["1Y"] ?? null;
  const out: UpcycleRow[] = [];
  for (const sec of listRotationSectors()) {
    if (sec.members.length < 3) continue;
    const pct = snap.bySector.get(sec.id)?.pct;
    if (!pct) continue;
    const r1m = pct["1M"] ?? null;
    const r3m = pct["3M"] ?? null;
    const r1y = pct["1Y"] ?? null;
    if (r1m == null || r3m == null || r1y == null || b3m == null || b1y == null) continue;
    const wasWeak = r1y < b1y;
    const turning = r3m > b3m;
    const nowUp = r1m > 0;
    if (!(wasWeak && turning && nowUp)) continue;
    out.push({ id: sec.id, label: sec.label, n: sec.members.length, r1m, r3m, r1y, rel3m: r3m - b3m, rel1y: r1y - b1y });
  }
  out.sort((a, b) => (b.rel3m ?? 0) - (a.rel3m ?? 0));
  return { as_of: snap.last || null, bench: { r1m: b1m, r3m: b3m, r1y: b1y }, sectors: out };
}

// ---------------------------------------------------------------------------
// Sector divergence: each broad sector's return next to its worst and best
// sub-sector (after the "Sector Divergence – 12 month performance" slide).
// Broad sectors and sub-sectors are Screener's (sector › sub_sector); the
// baskets use Trend's own rules (same stocks, range, weighting, period end).

/**
 * The slide's universe: every company under ₹1,000 Cr market cap (no lower
 * bound), each company counted equally. Divergence and its drawer use only this.
 */
export const DIVERGENCE_MAX_CAP_CR = 1000;

/** The page's market-cap range; without one, the slide's (under ₹1,000 Cr). */
export function divergenceBand(band: McapBand): NonNullable<McapBand> {
  return band ?? { min: 0, max: DIVERGENCE_MAX_CAP_CR };
}

/** Screener's twelve sectors as they are, biggest first; each holds its own Screener sub-sectors. */
export const DIVERGENCE_SECTORS = [
  { key: "discretionary", label: "Consumer Discretionary", screener: "Consumer Discretionary" },
  { key: "industrials", label: "Industrials", screener: "Industrials" },
  { key: "financials", label: "Financial Services", screener: "Financial Services" },
  { key: "materials", label: "Commodities", screener: "Commodities" },
  { key: "services", label: "Services", screener: "Services" },
  { key: "staples", label: "Fast Moving Consumer Goods", screener: "Fast Moving Consumer Goods" },
  { key: "healthcare", label: "Healthcare", screener: "Healthcare" },
  { key: "it", label: "Information Technology", screener: "Information Technology" },
  { key: "utilities", label: "Utilities", screener: "Utilities" },
  { key: "energy", label: "Energy", screener: "Energy" },
  { key: "telecom", label: "Telecommunication", screener: "Telecommunication" },
  { key: "diversified", label: "Diversified", screener: "Diversified" },
] as const;

type DivergenceKey = (typeof DIVERGENCE_SECTORS)[number]["key"];

/** The column a Screener sector belongs to (its own), or null for an unknown sector. */
function divergenceSectorOf(screenerSector: string, _sub: string): DivergenceKey | null {
  return DIVERGENCE_SECTORS.find((d) => d.screener === screenerSector)?.key ?? null;
}

export type DivergenceBasket = {
  label: string;
  /** Screener sector, when ICB puts this sub-sector in a different slide sector. */
  from?: string;
  /** Return by range chip. */
  pct: Record<string, number | null>;
  /** Stocks the return is built from, by range chip (those priced across the period). */
  n: Record<string, number>;
  /** Median stock's return, by range chip (one runaway stock can't move it). */
  med?: Record<string, number | null>;
  /** Stocks up over the period, by range chip (of `n`). */
  up?: Record<string, number>;
};

export type DivergenceSector = DivergenceBasket & {
  key: string;
  screener: string;
  subs: DivergenceBasket[];
};

type DivergenceSnap = {
  at: number;
  as_of: string;
  sectors: DivergenceSector[];
  /** Screener view: stocks with no Screener label, placed through their Stocks Scan industry. */
  filled: number;
  /** Each stock's own return by range chip (server only: Sector leaders' stock lists). */
  ret: Map<string, Record<string, number | null>>;
  /** `<sector key>|<sub-sector>` → its stocks inside the band and board (server only). */
  subMembers: Map<string, SectorMember[]>;
};
const divergenceCache = new Map<string, DivergenceSnap>();
/** µMono, V-Mono and Trends Leaders each keep their own source / cap / weight snapshots: room for all of them. */
const DIVERGENCE_CACHE_MAX = 16;
const divergenceInflight = new Map<string, Promise<DivergenceSnap>>();

/**
 * Listing board: every stock, main board only (NSE, BSE), SME only (NSE SME, BSE SME),
 * or the Nifty Microcap 250 index members (NSE's list).
 */
export type DivergenceBoard = "all" | "main" | "sme" | "mc250";
const MC250 = "NIFTY_MICROCAP_250";
/** NSE rebalances the index twice a year: re-read its list when a month old. */
const MC250_REFRESH_MS = 30 * 86_400_000;
async function ensureMicrocap250(): Promise<void> {
  const rows = loadIndexConstituents(MC250);
  const at = Date.parse(rows[0]?.fetched_at ?? "");
  const stale = !rows.length || !Number.isFinite(at) || Date.now() - at > MC250_REFRESH_MS;
  if (stale) await ensureIndexConstituents(MC250, { force: true }).catch(() => null);
}

/**
 * Whose labels group the stocks: Screener's sector › sub-sector (Micro Monopolies),
 * or Stocks Scan's sector › industry (VMono). Stocks Scan sector keys start "ss-",
 * so a basket id (`div:ss-textiles|Textiles Socks`) names its own source.
 */
export type DivergenceSource = "screener" | "stockscans" | "groups";
export const SS_KEY_PREFIX = "ss-";
/** Business-group view: `grp-<Screener sector key>`, each group under the sector most of its companies are in. */
export const GRP_KEY_PREFIX = "grp-";

export function parseDivergenceSource(v: string | null): DivergenceSource {
  if (v === "grp" || v === "groups") return "groups";
  return v === "ss" || v === "stockscans" ? "stockscans" : "screener";
}

function sourceOfKey(sectorKey: string): DivergenceSource {
  if (sectorKey.startsWith(GRP_KEY_PREFIX)) return "groups";
  return sectorKey.startsWith(SS_KEY_PREFIX) ? "stockscans" : "screener";
}

const ssKey = (sector: string) =>
  `${SS_KEY_PREFIX}${sector.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;

export function parseDivergenceBoard(v: string | null): DivergenceBoard {
  return v === "main" || v === "sme" || v === "mc250" ? v : "all";
}

function onBoard(ticker: string, market: string | null | undefined, board: DivergenceBoard): boolean {
  if (board === "all") return true;
  if (board === "mc250") return indexTickerSet(MC250).has(ticker.toUpperCase());
  const sme = /\bSME\b/i.test(market ?? "");
  return board === "sme" ? sme : !sme;
}

export async function buildDivergence(
  weight: RotationWeight = "equal",
  bandIn: McapBand = null,
  board: DivergenceBoard = "all",
  source: DivergenceSource = "screener",
): Promise<DivergenceSnap> {
  const band = divergenceBand(bandIn);
  if (board === "mc250") await ensureMicrocap250();
  const years = rotationFetchYears();
  const nifty = await niftyBarsOrThrow(years);
  const last = nifty[nifty.length - 1]?.date || "";
  const key = `${source}|${board}|${weight}|${band.min}|${band.max}|${last}`;
  const hit = divergenceCache.get(key);
  if (hit && Date.now() - hit.at < RANK_TTL_MS) return hit;
  const running = divergenceInflight.get(key);
  if (running) return running;
  const job = (async (): Promise<DivergenceSnap> => {
    const metrics = loadMetricsMap();
    const { bySector, bySub, fromOf, filled, heads } = labelGroups(
      source,
      (t, mk) => onBoard(t, mk, board) && inMcapBand(metrics.get(t)?.market_cap_cr, band),
    );
    const barsBy = new Map<string, Promise<Array<{ date: string; close: number }>>>();
    const closes = (m: SectorMember) => {
      const k = `${m.ticker}|${m.market}`;
      let p = barsBy.get(k);
      if (!p) {
        p = rotationCloses(m.ticker, m.market, years).catch(() => []);
        barsBy.set(k, p);
      }
      return p;
    };
    const ret = new Map<string, Record<string, number | null>>();
    const basket = async (label: string, members: SectorMember[]): Promise<DivergenceBasket> => {
      const packed = fitToEnd(
        await Promise.all(members.map(async (m): Promise<PackedMember> => ({ member: m, bars: await closes(m) }))),
        last,
      );
      const pct: Record<string, number | null> = {};
      const n: Record<string, number> = {};
      const med: Record<string, number | null> = {};
      const up: Record<string, number> = {};
      for (const r of ROTATION_RANGES) {
        const start = rotationWindowStart(last, r);
        const use = packed.length ? coreMembers(packed).filter((p) => barsCoverWindow(p.bars, start, r)) : [];
        n[r] = use.length;
        pct[r] = use.length ? rangeSeriesReturnPct(sectorIndex(use, start, weight, metrics), r) : null;
        const own = use
          .map((p) => {
            const t = p.member.ticker.toUpperCase();
            let row = ret.get(t);
            if (!row) ret.set(t, (row = {}));
            if (!(r in row)) row[r] = windowReturnPct(p.bars.map((b) => ({ date: b.date, value: b.close })), start, r);
            return row[r];
          })
          .filter((v): v is number => v != null && Number.isFinite(v))
          .sort((a, b) => a - b);
        const mid = own.length >> 1;
        med[r] = own.length ? (own.length % 2 ? own[mid]! : (own[mid - 1]! + own[mid]!) / 2) : null;
        up[r] = own.filter((v) => v > 0).length;
      }
      return { label, pct, n, med, up };
    };
    const sectors = await runConcurrent(heads, 2, async (d) => {
      const all = bySector.get(d.key) ?? [];
      const subs = [...(bySub.get(d.key) ?? new Map<string, SectorMember[]>()).entries()];
      const [head, ...subBaskets] = await Promise.all([
        basket(d.label, all),
        ...subs.map(([label, ms]) => basket(label, ms)),
      ]);
      return {
        ...head,
        key: d.key,
        screener: d.screener,
        subs: subBaskets.map((b) => {
          const from = fromOf.get(b.label);
          return from && from !== d.screener ? { ...b, from } : b;
        }),
      };
    });
    const subMembers = new Map<string, SectorMember[]>();
    for (const [key, subs] of bySub) for (const [sub, ms] of subs) subMembers.set(`${key}|${sub}`, ms);
    return { at: Date.now(), as_of: last, sectors, filled, ret, subMembers };
  })()
    .then((snap) => {
      divergenceCache.set(key, snap);
      while (divergenceCache.size > DIVERGENCE_CACHE_MAX) divergenceCache.delete(divergenceCache.keys().next().value!);
      return snap;
    })
    .finally(() => divergenceInflight.delete(key));
  divergenceInflight.set(key, job);
  return job;
}

/**
 * Stocks Scan industry → the Screener sub-sector most of its Screener-labelled stocks carry, when
 * that is clear (at least SS_FILL_MIN_STOCKS shared stocks, SS_FILL_MIN_SHARE of them on one sub-sector).
 * Used only for stocks Screener has no label for.
 */
const SS_FILL_MIN_STOCKS = 3;
const SS_FILL_MIN_SHARE = 0.6;

function ssToScreenerFill(
  screener: ReturnType<typeof loadScreenerIndustryMap>,
  ss: ReturnType<typeof loadStockscansIndustry>,
): Map<string, { sector: string; sub: string }> {
  const tally = new Map<string, Map<string, number>>();
  for (const [t, s] of ss) {
    const lab = screener.get(t.toUpperCase());
    const sec = lab?.sector?.trim();
    const sub = lab?.sub_sector?.trim();
    if (!sec || !sub || !s.industry) continue;
    const m = tally.get(s.industry) ?? tally.set(s.industry, new Map()).get(s.industry)!;
    const k = `${sec}\u0000${sub}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  const out = new Map<string, { sector: string; sub: string }>();
  for (const [ind, m] of tally) {
    const total = [...m.values()].reduce((a, b) => a + b, 0);
    const [k, n] = [...m].sort((a, b) => b[1] - a[1])[0]!;
    if (total < SS_FILL_MIN_STOCKS || n / total < SS_FILL_MIN_SHARE) continue;
    const [sector, sub] = k.split("\u0000") as [string, string];
    out.set(ind, { sector, sub });
  }
  return out;
}

type SectorHead = { key: string; label: string; screener: string };

/**
 * Every Trend stock once, by sector and sector › sub-sector, in the source's labels.
 * `heads`: the sectors in display order (Screener's twelve; Stocks Scan's by stock count).
 */
function labelGroups(
  source: DivergenceSource,
  keep: (ticker: string, market: string, sub: string) => boolean = () => true,
): ReturnType<typeof screenerGroups> & { heads: SectorHead[] } {
  if (source === "screener") {
    return { ...screenerGroups(keep), heads: DIVERGENCE_SECTORS.map((d) => ({ key: d.key, label: d.label, screener: d.screener })) };
  }
  if (source === "groups") return businessGroups(keep);
  const labels = masterLabels();
  const bySector = new Map<string, SectorMember[]>();
  const bySub = new Map<string, Map<string, SectorMember[]>>();
  const labelOf = new Map<string, string>();
  const seen = new Set<string>();
  for (const s of listRotationSectors()) {
    for (const m of s.members) {
      const t = m.ticker.toUpperCase();
      if (seen.has(t)) continue;
      seen.add(t);
      const lab = labels.get(t);
      // Hand-added stocks have no Stocks Scan label: their Trend basket is a Stocks Scan industry.
      const ind = lab?.industry?.trim() || s.label;
      const sec = lab?.sector?.trim() || ssSectorOfIndustry(ind, labels);
      if (!sec || !ind || !keep(t, m.market, ind)) continue;
      const key = ssKey(sec);
      labelOf.set(key, sec);
      const member = { ticker: t, name: m.name, market: m.market };
      bySector.set(key, [...(bySector.get(key) ?? []), member]);
      const subs = bySub.get(key) ?? new Map<string, SectorMember[]>();
      subs.set(ind, [...(subs.get(ind) ?? []), member]);
      bySub.set(key, subs);
    }
  }
  const heads = [...bySector.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([key]) => ({ key, label: labelOf.get(key)!, screener: labelOf.get(key)! }));
  return { bySector, bySub, fromOf: new Map<string, string>(), filled: 0, heads };
}

let groupLinks: { at: number; rows: Array<{ t: string; key: string; name: string }> } | null = null;

/** Every company → business group row (`company_groups` on governance.db, read-only). */
function companyGroupRows(): Array<{ t: string; key: string; name: string }> {
  if (groupLinks && Date.now() - groupLinks.at < 60_000) return groupLinks.rows;
  let rows: Array<{ t: string; key: string; name: string }> = [];
  try {
    const db = openSqliteNamed("governance.db", { readonly: true, wal: true });
    try {
      rows = db
        .prepare(
          `SELECT UPPER(TRIM(ticker)) AS t, TRIM(group_key) AS key,
                  TRIM(COALESCE(NULLIF(group_name, ''), group_key)) AS name
           FROM company_groups
           WHERE TRIM(COALESCE(ticker, '')) <> '' AND TRIM(COALESCE(group_key, '')) <> ''`,
        )
        .all() as typeof rows;
    } finally {
      db.close();
    }
  } catch {
    /* no governance.db: no groups */
  }
  groupLinks = { at: Date.now(), rows };
  return rows;
}

/** Ticker → its business group names (Governance map), for the Mono pages' group tags. */
export function businessGroupNamesByTicker(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of companyGroupRows()) {
    const list = (out[r.t] ??= []);
    if (!list.includes(r.name)) list.push(r.name);
  }
  return out;
}

/**
 * Trend stocks by business group (each group a basket), each group under the Screener sector most of
 * its companies carry (all its companies, so the heading doesn't move with the filters); Diversified
 * when none has a Screener sector. A company in two groups counts in both.
 */
function businessGroups(
  keep: (ticker: string, market: string, sub: string) => boolean,
): ReturnType<typeof screenerGroups> & { heads: SectorHead[] } {
  const rows = companyGroupRows();
  const screener = loadScreenerIndustryMap();
  const groupsOf = new Map<string, Array<{ key: string; name: string }>>();
  const tally = new Map<string, Map<DivergenceKey, number>>();
  for (const r of rows) {
    groupsOf.set(r.t, [...(groupsOf.get(r.t) ?? []), { key: r.key, name: r.name }]);
    const sec = screener.get(r.t)?.sector?.trim();
    const k = sec ? divergenceSectorOf(sec, "") : null;
    if (!k) continue;
    const m = tally.get(r.key) ?? tally.set(r.key, new Map()).get(r.key)!;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  const sectorOfGroup = (g: string): DivergenceKey =>
    [...(tally.get(g) ?? new Map<DivergenceKey, number>())].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "diversified";
  // One label per group: two groups can share a name, so the second gets its key.
  const labelOf = new Map<string, string>();
  const used = new Set<string>();
  for (const r of rows) {
    if (labelOf.has(r.key)) continue;
    const label = used.has(r.name) ? `${r.name} (${r.key})` : r.name;
    used.add(label);
    labelOf.set(r.key, label);
  }
  const bySector = new Map<string, SectorMember[]>();
  const bySub = new Map<string, Map<string, SectorMember[]>>();
  const fromOf = new Map<string, string>();
  const seen = new Set<string>();
  for (const s of listRotationSectors()) {
    for (const m of s.members) {
      const t = m.ticker.toUpperCase();
      if (seen.has(t)) continue;
      seen.add(t);
      for (const g of groupsOf.get(t) ?? []) {
        const label = labelOf.get(g.key)!;
        if (!keep(t, m.market, label)) continue;
        const key = `${GRP_KEY_PREFIX}${sectorOfGroup(g.key)}`;
        const member = { ticker: t, name: m.name, market: m.market };
        const head = bySector.get(key) ?? [];
        if (!head.some((x) => x.ticker === t)) bySector.set(key, [...head, member]);
        const subs = bySub.get(key) ?? new Map<string, SectorMember[]>();
        subs.set(label, [...(subs.get(label) ?? []), member]);
        bySub.set(key, subs);
      }
    }
  }
  const heads = DIVERGENCE_SECTORS.filter((d) => bySector.has(`${GRP_KEY_PREFIX}${d.key}`)).map((d) => ({
    key: `${GRP_KEY_PREFIX}${d.key}`,
    label: d.label,
    screener: d.screener,
  }));
  return { bySector, bySub, fromOf, filled: 0, heads };
}

let ssIndustrySector: { at: number; map: Map<string, string> } | null = null;

/** The Stocks Scan sector most stocks of an industry carry. */
function ssSectorOfIndustry(industry: string, labels: ReturnType<typeof masterLabels>): string | null {
  if (!ssIndustrySector || Date.now() - ssIndustrySector.at > 30_000) {
    const tally = new Map<string, Map<string, number>>();
    for (const l of labels.values()) {
      if (!l.industry || !l.sector) continue;
      const m = tally.get(l.industry) ?? tally.set(l.industry, new Map()).get(l.industry)!;
      m.set(l.sector, (m.get(l.sector) ?? 0) + 1);
    }
    const map = new Map<string, string>();
    for (const [ind, m] of tally) map.set(ind, [...m].sort((a, b) => b[1] - a[1])[0]![0]);
    ssIndustrySector = { at: Date.now(), map };
  }
  return ssIndustrySector.map.get(industry) ?? null;
}

/** Every Trend stock once, grouped by slide sector and slide sector › Screener sub-sector. */
function screenerGroups(keep: (ticker: string, market: string, sub: string) => boolean = () => true) {
  const screener = loadScreenerIndustryMap();
  const ss = loadStockscansIndustry();
  const fill = ssToScreenerFill(screener, ss);
  const bySector = new Map<string, SectorMember[]>();
  const bySub = new Map<string, Map<string, SectorMember[]>>();
  /** Sub-sector → its Screener sector. */
  const fromOf = new Map<string, string>();
  const seen = new Set<string>();
  /** Stocks placed through their Stocks Scan industry (no Screener label). */
  let filled = 0;
  for (const s of listRotationSectors()) {
    for (const m of s.members) {
      const t = m.ticker.toUpperCase();
      if (seen.has(t)) continue;
      seen.add(t);
      const lab = screener.get(t);
      let sec = lab?.sector?.trim();
      let sub = lab?.sub_sector?.trim();
      let viaSs = false;
      if (!sec || !sub) {
        const f = fill.get(ss.get(t)?.industry ?? "");
        sec = f?.sector;
        sub = f?.sub;
        viaSs = !!f;
      }
      if (!sec || !sub || !keep(t, m.market, sub)) continue;
      const key = divergenceSectorOf(sec, sub);
      if (!key) continue;
      if (viaSs) filled++;
      fromOf.set(sub, sec);
      const member = { ticker: t, name: m.name, market: m.market };
      bySector.set(key, [...(bySector.get(key) ?? []), member]);
      const subs = bySub.get(key) ?? new Map<string, SectorMember[]>();
      subs.set(sub, [...(subs.get(sub) ?? []), member]);
      bySub.set(key, subs);
    }
  }
  return { bySector, bySub, fromOf, filled };
}

/**
 * Every Trend stock (all market caps, both boards) by its Divergence sub-sector:
 * ticker → `<sector key>|<sub-sector>`, and that key → its stocks. For the Portfolio spread line.
 */
export function divergenceSubSectorIndex(source: DivergenceSource = "screener"): {
  subOf: Map<string, string>;
  members: Map<string, SectorMember[]>;
} {
  const { bySub } = labelGroups(source, () => true);
  const subOf = new Map<string, string>();
  const members = new Map<string, SectorMember[]>();
  for (const [key, subs] of bySub) {
    for (const [sub, ms] of subs) {
      const k = `${key}|${sub}`;
      members.set(k, ms);
      for (const m of ms) subOf.set(m.ticker, k);
    }
  }
  return { subOf, members };
}

/** Divergence baskets open in the drawer: `div:<slide sector key>` or `div:<key>|<sub-sector>`. */
export const DIVERGENCE_ID_PREFIX = "div:";

export function isDivergenceId(id: string): boolean {
  return id.startsWith(DIVERGENCE_ID_PREFIX);
}

export function divergenceBasket(
  id: string,
  bandIn: McapBand = null,
  board: DivergenceBoard = "all",
): RotationSector | null {
  const band = divergenceBand(bandIn);
  const [sec, sub] = id.slice(DIVERGENCE_ID_PREFIX.length).split("|");
  if (!sec) return null;
  const metrics = loadMetricsMap();
  const { bySector, bySub, heads } = labelGroups(
    sourceOfKey(sec),
    (t, mk) => onBoard(t, mk, board) && inMcapBand(metrics.get(t)?.market_cap_cr, band),
  );
  const members = sub ? bySub.get(sec)?.get(sub) : bySector.get(sec);
  if (!members?.length) return null;
  const head = heads.find((d) => d.key === sec);
  return {
    id,
    label: sub || head?.label || sec,
    starred: false,
    created_at: "",
    members,
  };
}
