/**
 * Screener.in quarterly results — throttled + cached.
 * Prefer consolidated; fall back to standalone (SME / young listings).
 * Never bulk-search; 7d cache, 6h block backoff on hard misses.
 */
import * as cheerio from "cheerio";
import { openSqliteNamed } from "./sqlite-utils";
import { fetchScreenerCompanyHtml, fetchScreenerXhrHtml, stockBlockedUntil } from "./screener-fetch";
import type { QuarterPoint } from "./quarter-panel";
import {
  dropZeroSalesPlaceholders,
  mergeQuarterFill,
  trimReportedQuarters,
} from "./quarter-panel";

const CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const BLOCK_MS = 6 * 60 * 60 * 1000;

const MONTH_NUM: Record<string, string> = {
  JAN: "01",
  FEB: "02",
  MAR: "03",
  APR: "04",
  MAY: "05",
  JUN: "06",
  JUL: "07",
  AUG: "08",
  SEP: "09",
  OCT: "10",
  NOV: "11",
  DEC: "12",
};

const MONTH_END: Record<string, number> = {
  JAN: 31,
  FEB: 28,
  MAR: 31,
  APR: 30,
  MAY: 31,
  JUN: 30,
  JUL: 31,
  AUG: 31,
  SEP: 30,
  OCT: 31,
  NOV: 30,
  DEC: 31,
};

/** Contended with metrics.ts / quarter-metrics-cache — skip quick_check (WAL I/O). */
const METRICS_OPEN = {
  wal: true as const,
  busyTimeoutMs: 8000,
  quickCheck: false,
};

function ensureCacheSchema(): void {
  const db = openSqliteNamed("metrics.db", {
    readonly: false,
    ...METRICS_OPEN,
  });
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS screener_quarters_cache (
        ticker TEXT PRIMARY KEY,
        quarters_json TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        blocked_until TEXT
      );
    `);
  } finally {
    db.close();
  }
}

type CacheRow = {
  quarters_json: string;
  fetched_at: string;
  blocked_until: string | null;
};

function cacheUsable(qs: unknown): qs is QuarterPoint[] {
  if (!Array.isArray(qs) || qs.length < 2) return false;
  // Incomplete P&L (OP/EPS only) — refetch instead of pinning blanks.
  if (
    !qs.some((q) => q.revenue != null) &&
    !qs.some((q) => q.netIncome != null)
  ) {
    return false;
  }
  return true;
}

function readCacheRow(ticker: string): CacheRow | null {
  ensureCacheSchema();
  const db = openSqliteNamed("metrics.db", {
    readonly: true,
    ...METRICS_OPEN,
  });
  try {
    return (
      (db
        .prepare(
          `SELECT quarters_json, fetched_at, blocked_until FROM screener_quarters_cache WHERE ticker = ?`,
        )
        .get(ticker.toUpperCase()) as CacheRow | undefined) ?? null
    );
  } finally {
    db.close();
  }
}

/** Usable series regardless of TTL — keep Scan/Napkin aligned when live Screener fails. */
function peekUsableCache(ticker: string): QuarterPoint[] | null {
  const row = readCacheRow(ticker);
  if (!row) return null;
  const qs = JSON.parse(row.quarters_json) as unknown;
  return cacheUsable(qs) ? qs : null;
}

/** Public read of any usable cached quarterly series (ignores TTL). */
/** Short series fetched recently: the company really has few quarters, so
 *  re-asking Screener on every page view only adds load (and blocks). */
export const SCREENER_SHORT_QUARTERS_OK_MS = 7 * 24 * 60 * 60 * 1000;
export function screenerQuartersFetchedWithin(ticker: string, ms: number): boolean {
  const row = readCacheRow(ticker.trim().toUpperCase());
  return !!row && Date.now() - Date.parse(row.fetched_at) < ms;
}

export function loadCachedQuartersSeries(ticker: string): QuarterPoint[] | null {
  return peekUsableCache(ticker);
}

function readCache(ticker: string): QuarterPoint[] | "blocked" | null {
  const row = readCacheRow(ticker);
  if (!row) return null;
  const qs = JSON.parse(row.quarters_json) as unknown;
  // Empty miss-blocks must not pin forever — allow retry (standalone fallback).
  if (!cacheUsable(qs)) {
    if (row.blocked_until && Date.parse(row.blocked_until) > Date.now()) {
      return "blocked";
    }
    return null;
  }
  if (row.blocked_until && Date.parse(row.blocked_until) > Date.now()) {
    return "blocked";
  }
  if (Date.now() - Date.parse(row.fetched_at) < CACHE_MS) {
    return qs;
  }
  return null;
}

/** Short miss-block without wiping a usable series (Scan 7-rule source of truth). */
function writeMissBlock(ticker: string, blockedUntil: string): void {
  if (peekUsableCache(ticker)) return;
  writeCache(ticker, [], blockedUntil);
}

/**
 * Save-time check: last 4 quarters' sales below 20% of the annual report means
 * another currency or unit, not a real quarter. Infosys in US$ million reads
 * ~0.12× its ₹ Cr annual sales ($1M ≈ ₹8.5 Cr).
 * Values of ₹1 Cr+ are a rupee series and are converted first (chart rule).
 */
export function quartersLookForeign(quarters: QuarterPoint[], annualSales: number | null): boolean {
  if (annualSales == null || annualSales < 5) return false;
  const last = [...quarters]
    .filter((q) => q.revenue != null && q.revenue > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-4);
  if (last.length < 4) return false;
  const rupees = last.some((q) => q.revenue! >= 1e7);
  const ttm = last.reduce((t, q) => t + (rupees && q.revenue! >= 1e5 ? q.revenue! / 1e7 : q.revenue!), 0);
  return ttm < annualSales * 0.2;
}

function latestAnnualSales(db: ReturnType<typeof openSqliteNamed>, ticker: string): number | null {
  try {
    const r = db.prepare(`SELECT annual_json AS j FROM screener_annual_cache WHERE UPPER(ticker) = ?`).get(ticker) as
      | { j: string }
      | undefined;
    if (!r) return null;
    const sales = (JSON.parse(r.j) as { sales: Array<number | null> }).sales;
    return [...sales].reverse().find((v) => v != null && v > 0) ?? null;
  } catch {
    return null;
  }
}

function writeCache(
  ticker: string,
  quarters: QuarterPoint[],
  blockedUntil?: string | null,
): void {
  ensureCacheSchema();
  const db = openSqliteNamed("metrics.db", {
    readonly: false,
    ...METRICS_OPEN,
  });
  try {
    if (quarters.length) {
      // ₹0 between real quarters is a placeholder, not a result.
      quarters = dropZeroSalesPlaceholders(quarters);
      // Foreign currency / units: keep what is saved rather than overwrite with it.
      if (quartersLookForeign(quarters, latestAnnualSales(db, ticker.toUpperCase()))) return;
    }
    db.prepare(
      `INSERT INTO screener_quarters_cache (ticker, quarters_json, fetched_at, blocked_until)
       VALUES (@ticker, @quarters_json, @fetched_at, @blocked_until)
       ON CONFLICT(ticker) DO UPDATE SET
         quarters_json = excluded.quarters_json,
         fetched_at = excluded.fetched_at,
         blocked_until = excluded.blocked_until`,
    ).run({
      ticker: ticker.toUpperCase(),
      quarters_json: JSON.stringify(quarters),
      fetched_at: new Date().toISOString(),
      blocked_until: blockedUntil ?? null,
    });
  } finally {
    db.close();
  }
}

/** Persist any quarterly series into the Stable-OPM / Quarters cache. */
export function upsertQuartersCache(
  ticker: string,
  quarters: QuarterPoint[],
): void {
  if (!quarters.length) return;
  writeCache(ticker, quarters);
}

/** Mark a ticker as recently attempted with no usable series (skip for 24h). */
export function markQuartersFillMiss(ticker: string): void {
  const until = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  writeMissBlock(ticker, until);
}

/** Active miss-block — Scan should skip these until the block expires. */
export function isQuartersFillBlocked(ticker: string): boolean {
  const row = readCacheRow(ticker);
  if (!row?.blocked_until) return false;
  if (Date.parse(row.blocked_until) <= Date.now()) return false;
  return true;
}

/** Tickers with an active quarters miss-block (one DB read). */
export function loadQuartersFillBlockedSet(): Set<string> {
  ensureCacheSchema();
  const db = openSqliteNamed("metrics.db", {
    readonly: true,
    ...METRICS_OPEN,
  });
  try {
    const now = new Date().toISOString();
    const rows = db
      .prepare(
        `SELECT ticker FROM screener_quarters_cache
         WHERE blocked_until IS NOT NULL AND blocked_until > ?`,
      )
      .all(now) as Array<{ ticker: string }>;
    return new Set(rows.map((r) => r.ticker.toUpperCase()));
  } finally {
    db.close();
  }
}

export function quartersCacheTickerSet(): Set<string> {
  ensureCacheSchema();
  const db = openSqliteNamed("metrics.db", {
    readonly: true,
    ...METRICS_OPEN,
  });
  try {
    const rows = db
      .prepare(`SELECT ticker FROM screener_quarters_cache`)
      .all() as Array<{ ticker: string }>;
    return new Set(rows.map((r) => r.ticker.toUpperCase()));
  } finally {
    db.close();
  }
}

/**
 * "Sep 2026", or "Sep 2026 (S)": Screener's consolidated page marks standalone
 * figures it shows where a company has no consolidated results (SHANTIGEAR).
 * Reading them saves downloading the standalone page as well.
 */
function parsePeriodLabel(label: string): string | null {
  const m = label.trim().match(/^([A-Za-z]{3})\s+(\d{4})(?:\s*\([A-Za-z]\))?$/);
  if (!m) return null;
  const mon = m[1]!.toUpperCase();
  const month = MONTH_NUM[mon];
  const day = MONTH_END[mon];
  if (!month || !day) return null;
  return `${m[2]}-${month}-${String(day).padStart(2, "0")}`;
}

function parseNum(raw: string): number | null {
  const t = raw.replace(/\u00a0/g, " ").replace(/,/g, "").replace(/%$/, "").trim();
  if (!t || t === "-") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function pickResultsTable($: cheerio.CheerioAPI): cheerio.Cheerio | null {
  let picked: cheerio.Cheerio | null = null;

  $("h2").each((_, h2) => {
    const title = $(h2).text().trim();
    if (!/^(Quarterly|Half Yearly) Results$/i.test(title)) return;
    const table = $(h2).closest("section").find("table").first();
    if (table.length) {
      picked = table;
      return false;
    }
  });

  if (picked?.length) return picked;

  $("table").each((_, el) => {
    const headers = $(el)
      .find("thead th")
      .map((__, th) => $(th).text().trim())
      .get()
      .filter(Boolean);
    const periodCols = headers.filter((h) => parsePeriodLabel(h));
    if (periodCols.length >= 2) {
      picked = $(el);
      return false;
    }
  });

  return picked?.length ? picked : null;
}

/** Parse Screener quarterly table (values already in ₹ Cr). */
export function parseScreenerQuarterlyHtml(html: string): QuarterPoint[] {
  if (/captcha|access denied|rate limit/i.test(html)) return [];

  const $ = cheerio.load(html);
  const table = pickResultsTable($);
  if (!table) return [];

  const headers = table
    .find("thead th")
    .map((_, th) => $(th).text().trim())
    .get();

  const periods: Array<{ idx: number; date: string }> = [];
  headers.forEach((h, idx) => {
    if (idx === 0) return;
    const date = parsePeriodLabel(h);
    if (date) periods.push({ idx, date });
  });
  if (periods.length < 2) return [];

  const byDate = new Map<string, QuarterPoint>();
  for (const p of periods) {
    byDate.set(p.date, {
      date: p.date,
      revenue: null,
      netIncome: null,
      eps: null,
      ebit: null,
      otherIncome: null,
    });
  }

  table.find("tbody tr").each((_, tr) => {
    const $tr = $(tr);
    const cells = $tr.find("td, th");
    if (cells.length < 2) return;

    const label =
      $(cells[0])
        .text()
        .replace(/\u00a0/g, " ")
        .replace(/\+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase() || "";
    let field: keyof Pick<
      QuarterPoint,
      "revenue" | "netIncome" | "eps" | "ebit" | "otherIncome"
    > | null = null;
    if (
      label.startsWith("sales") ||
      label.startsWith("revenue") ||
      /^income from operations/.test(label)
    ) {
      field = "revenue";
    } else if (
      label.startsWith("net profit") ||
      label.startsWith("profit after tax")
    ) {
      field = "netIncome";
    } else if (label.startsWith("eps")) field = "eps";
    // Banks / NBFCs: Screener shows "Financing Profit" where others show Operating Profit,
    // so OPM % for them is Screener's "Financing Margin %".
    else if (label.startsWith("operating profit") || label.startsWith("financing profit")) field = "ebit";
    else if (label.startsWith("other income")) field = "otherIncome";
    if (!field) return;

    const nums: number[] = [];
    cells.each((ci, el) => {
      if (ci === 0) return;
      const cell = $(el).clone();
      cell.find("button, .button, svg").remove();
      const val = parseNum(cell.text() || "");
      if (val != null) nums.push(val);
    });
    if (nums.length === periods.length) {
      periods.forEach((p, i) => {
        const point = byDate.get(p.date);
        if (point) point[field] = nums[i]!;
      });
      return;
    }
    for (const p of periods) {
      const val = parseNum($(cells[p.idx]).text() || "");
      if (val == null) continue;
      const point = byDate.get(p.date);
      if (point) point[field] = val;
    }
  });

  return trimReportedQuarters(
    [...byDate.values()].filter(
      (q) =>
        q.revenue != null ||
        q.netIncome != null ||
        q.eps != null ||
        q.ebit != null,
    ),
  );
}


/**
 * Some Screener tables show whole crores only (WANBURY standalone: Jun 2026 profit
 * "3", Sep 2026 "12" → +300%, while Screener's own QoQ Profits is +267% from
 * ₹3.24 → ₹11.88 Cr). The page's Net Profit breakdown has the exact figures:
 * use them when they round to the table's numbers.
 */
async function exactNetProfit(
  html: string,
  quarters: QuarterPoint[],
  consolidated: boolean,
): Promise<QuarterPoint[]> {
  const np = quarters.map((q) => q.netIncome).filter((v): v is number => v != null);
  if (!np.length || np.some((v) => !Number.isInteger(v))) return quarters;
  const id = html.match(/data-company-id="(\d+)"/)?.[1];
  if (!id) return quarters;
  try {
    const url = `https://www.screener.in/api/company/${id}/schedules/?parent=Net%20Profit&section=quarters${consolidated ? "&consolidated=" : ""}`;
    const body = await fetchScreenerXhrHtml(url, "https://www.screener.in/");
    if (!body) return quarters;
    const rows = JSON.parse(body) as Record<string, Record<string, string>>;
    const exact = rows["Profit for EPS"] ?? rows["Profit for PE"];
    if (!exact) return quarters;
    const byDate = new Map<string, number>();
    for (const [label, raw] of Object.entries(exact)) {
      const d = parsePeriodLabel(label);
      const v = parseNum(String(raw));
      if (d && v != null) byDate.set(d, v);
    }
    return quarters.map((q) => {
      const v = byDate.get(q.date);
      return v != null && q.netIncome != null && Math.abs(v - q.netIncome) <= 1 ? { ...q, netIncome: v } : q;
    });
  } catch {
    return quarters;
  }
}

/**
 * Merge Screener quarterly onto Yahoo/BSE/NSE — union by date (units aligned).
 * Prefer Screener values when both exist; keep extra Screener history for YoY.
 */
export function mergeScreenerQuarterOverlay(
  base: QuarterPoint[],
  screener: QuarterPoint[],
): QuarterPoint[] {
  if (!screener.length) return base;
  if (!base.length) return screener;
  // Screener first so its ₹ Cr figures win on overlapping dates after align.
  return mergeQuarterFill(screener, base);
}

export type ScreenerQuarterOpts = {
  force?: boolean;
  /** Skip network — return cache only (for throttling). */
  cacheOnly?: boolean;
  consolidated?: boolean;
};

/**
 * Fetch quarterly table from Screener company page.
 * Tries consolidated first, then standalone when thin (SME / young listings).
 * Cached 7d; backs off 6h on block. Never uses global search.
 */
/** When the parser started reading banks' "Financing Profit" row (as operating profit). */
const FINANCING_PROFIT_READ_AT = Date.parse("2026-12-17T12:00:00Z");
const opRefetchTried = new Set<string>();
const gapRefetchTried = new Set<string>();

/**
 * True when the newest 5 quarters are not back-to-back (a skipped filing).
 * WANBURY: consolidated runs Jun 2025 → Sep 2026 with four quarters missing, so
 * QoQ and YoY would compare the wrong quarters. Standalone is complete there.
 */
export function quarterSeriesHasRecentGap(qs: QuarterPoint[]): boolean {
  const all = [...new Set(qs.map((q) => q.date))].sort();
  const mon = (d: string) => {
    const t = new Date(`${d}T00:00:00Z`);
    return t.getUTCFullYear() * 12 + t.getUTCMonth();
  };
  const steps = all.slice(1).map((d, i) => mon(d) - mon(all[i]!));
  if (!steps.length) return false;
  // Half-yearly reporters (many SMEs) step 6 months by design — only a step
  // past that is a gap. Quarterly reporters: any step over 3 months.
  const quarterly = steps.filter((s) => s === 3).length >= steps.length * 0.7;
  return steps.slice(-4).some((s) => s > (quarterly ? 4 : 7));
}

export async function fetchScreenerQuarterlyFundamentals(
  ticker: string,
  opts?: ScreenerQuarterOpts,
): Promise<QuarterPoint[]> {
  const key = ticker.trim().toUpperCase();
  if (!key) return [];

  const prior = peekUsableCache(key);
  // A series whose newest quarter is 9+ months old is re-checked (at most weekly):
  // the company may have stopped consolidated filing (KAMDHENU: ends Mar 2022).
  const staleSeries = (qs: QuarterPoint[]) => {
    const n = qs.map((q) => q.date).sort().at(-1);
    return !!n && Date.now() - Date.parse(`${n}T00:00:00Z`) > 270 * 86_400_000 && !screenerQuartersFetchedWithin(key, 7 * 86_400_000);
  };

  // Saved before banks' "Financing Profit" row was read: sales but no operating profit in
  // any quarter. Fetch once more (once per server run) so their OPM / financing margin shows.
  const needsOpRefetch = (() => {
    if (!prior || opRefetchTried.has(key)) return false;
    const row = readCacheRow(key);
    return (
      !!row &&
      Date.parse(row.fetched_at) < FINANCING_PROFIT_READ_AT &&
      prior.some((q) => q.revenue != null) &&
      prior.every((q) => q.ebit == null)
    );
  })();
  if (needsOpRefetch) opRefetchTried.add(key);
  // Saved series with a skipped quarter, or whole-crore profits only: re-read once
  // per server run so the complete standalone table / exact profits replace it.
  const wholeCroreProfit = (qs: QuarterPoint[]) => {
    const np = qs.map((q) => q.netIncome).filter((v): v is number => v != null);
    return np.length > 0 && np.every((v) => Number.isInteger(v));
  };
  // Whole-crore only on an explicit refresh (bulk scans would re-read ~1,300
  // series); weekly cache expiry fills the rest.
  const needsGapRefetch =
    !needsOpRefetch &&
    !opts?.cacheOnly &&
    !!prior &&
    !gapRefetchTried.has(key) &&
    (quarterSeriesHasRecentGap(prior) || (!!opts?.force && wholeCroreProfit(prior)));
  if (needsGapRefetch) gapRefetchTried.add(key);

  if (needsOpRefetch || needsGapRefetch) {
    /* fall through to the network fetch below; failures return `prior` */
  } else if (!opts?.force) {
    const cached = readCache(key);
    if (cached === "blocked") return [];
    // Short cache (<5) cannot support same-quarter YoY — refetch when allowed.
    if (cached && cached.length >= 5 && (opts?.cacheOnly || !staleSeries(cached))) return cached;
    if (cached && opts?.cacheOnly) return cached;
    if (opts?.cacheOnly) return cached ?? [];
  } else if (prior && prior.length >= 5 && !staleSeries(prior)) {
    // YoY-depth already cached — keep Scan/Napkin on the same series; skip
    // network that can 404/empty and drop overlay (e.g. NSE-thin SME names).
    return prior;
  }

  try {
    const preferCons = opts?.consolidated !== false;
    let quarters: QuarterPoint[] = [];
    let pageHtml = await fetchScreenerCompanyHtml(key, { consolidated: preferCons });
    let pageCons = preferCons;
    quarters = parseScreenerQuarterlyHtml(pageHtml);
    // Some SME / young listings only populate standalone quarterly results, and
    // some companies stopped consolidated filing years ago (e.g. KAMDHENU after
    // its demerger: consolidated ends Mar 2022) — use standalone when newer.
    const newest = quarters.map((q) => q.date).sort().at(-1) ?? "";
    const staleCons = !!newest && Date.now() - Date.parse(`${newest}T00:00:00Z`) > 270 * 86_400_000;
    const gapCons = quarterSeriesHasRecentGap(quarters);
    if ((quarters.length < 2 || staleCons || gapCons) && preferCons) {
      try {
        const standHtml = await fetchScreenerCompanyHtml(key, {
          consolidated: false,
        });
        const stand = parseScreenerQuarterlyHtml(standHtml);
        const standNewest = stand.map((q) => q.date).sort().at(-1) ?? "";
        if (
          stand.length >= 2 &&
          (quarters.length < 2 ||
            standNewest > newest ||
            (gapCons && standNewest >= newest && !quarterSeriesHasRecentGap(stand)))
        ) {
          quarters = stand;
          pageHtml = standHtml;
          pageCons = false;
        }
      } catch {
        /* keep consolidated parse */
      }
    }
    if (quarters.length >= 2) {
      quarters = await exactNetProfit(pageHtml, quarters, pageCons);
      writeCache(key, quarters);
      return quarters;
    }
    // Thin/empty parse — keep prior usable series; only miss-block when none.
    if (prior?.length) return prior;
    const until = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    writeMissBlock(key, until);
    return [];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/blocked|429|403|captcha/i.test(msg)) {
      const until = stockBlockedUntil();
      writeMissBlock(key, until);
    }
    return prior ?? [];
  }
}
