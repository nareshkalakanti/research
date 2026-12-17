import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { fetchLivePrices, type YfQuote } from "./yfinance";
import {
  isSqliteCorrupt,
  removeWalSidecars,
  stripOrphanWalAfterDbReplace,
} from "./sqlite-utils";
import {
  BSE_SME_MARKET,
  fetchBseSmeMetrics,
  loadBseSmeCacheMap,
} from "./bse-sme";
import { invalidateListedPriceMap } from "./listed-price";

const DATA_DIR = path.join(process.cwd(), "data");
const METRICS_PATH = path.join(DATA_DIR, "metrics.db");

export type MetricsRow = {
  ticker: string;
  market: string | null;
  yf_symbol: string | null;
  price: number | null;
  market_cap_cr: number | null;
  sector: string | null;
  change_pct: number | null;
  fetched_at: string;
};

let metricsDb: Database.Database | null = null;
/** Tracks the open handle inode so an on-disk replace (git checkout / fill) reopens. */
let metricsDbIno: number | null = null;
let metricsMapCache: { at: number; map: Map<string, MetricsRow> } | null =
  null;
const MAP_CACHE_MS = 5_000;

const METRICS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS stock_metrics (
    ticker TEXT PRIMARY KEY,
    market TEXT,
    yf_symbol TEXT,
    price REAL,
    market_cap_cr REAL,
    sector TEXT,
    change_pct REAL,
    fetched_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_metrics_fetched ON stock_metrics(fetched_at);
`;

function closeMetricsDb(): void {
  if (!metricsDb) return;
  try {
    metricsDb.close();
  } catch {
    /* already closed */
  }
  metricsDb = null;
  metricsDbIno = null;
}

function metricsPathIno(): number | null {
  try {
    return fs.statSync(METRICS_PATH).ino;
  } catch {
    return null;
  }
}

/** True when metrics.db was replaced under a still-open better-sqlite3 handle. */
function metricsFileReplaced(): boolean {
  if (!metricsDb || metricsDbIno == null) return false;
  const ino = metricsPathIno();
  return ino == null || ino !== metricsDbIno;
}

/** Drop open handle + in-memory map (after Yahoo fill or corruption recovery). */
export function invalidateMetricsDb(): void {
  closeMetricsDb();
  metricsMapCache = null;
  invalidateListedPriceMap();
}

export function invalidateMetricsCache(): void {
  metricsMapCache = null;
  invalidateListedPriceMap();
}

/**
 * Last-resort empty recreate. Prefer {@link recoverMetricsDb} which strips WAL /
 * restores from git before destroying a populated file.
 */
function recreateEmptyMetricsDb(): void {
  invalidateMetricsDb();
  for (const suffix of ["", "-wal", "-shm"]) {
    const p = METRICS_PATH + suffix;
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      /* another process may still hold the inode */
    }
  }
}

/**
 * Recover a corrupt/orphan-WAL metrics.db without wiping good data.
 * 1) strip WAL sidecars  2) else recreate empty (there are no backups)
 */
function recoverMetricsDb(reason: string): "wal" | "empty" {
  invalidateMetricsDb();
  const size = fs.existsSync(METRICS_PATH)
    ? fs.statSync(METRICS_PATH).size
    : 0;
  console.warn(`[metrics] recover (${reason}) size=${size}`);

  // Orphan WAL after git pull is the usual false SQLITE_CORRUPT — strip first.
  if (fs.existsSync(METRICS_PATH + "-wal") || fs.existsSync(METRICS_PATH + "-shm")) {
    removeWalSidecars(METRICS_PATH);
    try {
      const db = new Database(METRICS_PATH, { readonly: true, fileMustExist: true });
      const n = (
        db.prepare(`SELECT COUNT(*) AS n FROM stock_metrics`).get() as { n: number }
      ).n;
      db.close();
      if (n > 0) {
        console.warn(`[metrics] recovered via WAL strip (${n} rows)`);
        return "wal";
      }
    } catch {
      /* still bad — fall through */
    }
  }

  console.warn("[metrics] recreating empty metrics.db (last resort)");
  recreateEmptyMetricsDb();
  return "empty";
}

function ensureMetricsDb(): Database.Database {
  if (metricsDb && metricsFileReplaced()) {
    closeMetricsDb();
    metricsMapCache = null;
  }
  if (metricsDb) return metricsDb;

  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  // git pull replaces metrics.db but leaves gitignored *-wal; drop those orphans.
  if (stripOrphanWalAfterDbReplace(METRICS_PATH)) {
    metricsMapCache = null;
  }

  const db = new Database(METRICS_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 8000");
  db.exec(METRICS_SCHEMA);
  const cols = db
    .prepare(`PRAGMA table_info(stock_metrics)`)
    .all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "change_pct")) {
    db.exec(`ALTER TABLE stock_metrics ADD COLUMN change_pct REAL`);
  }
  metricsDb = db;
  metricsDbIno = metricsPathIno();
  return db;
}

// ---------------------------------------------------------------------------
// Market cap check against Screener. Yahoo's share count is often wrong for
// small and SME stocks (RAJPUTANA: ₹8 Cr stored, ₹147 Cr on Screener), which
// moves a stock in or out of a market-cap band. Screener's share count
// (its market cap ÷ its price) times today's price replaces Yahoo's figure
// when the two are more than MCAP_OFF_FACTOR apart.

const MCAP_OFF_FACTOR = 3;
/** Price moved this much since Screener's read: a split or bonus may have changed the share count. */
const MCAP_SPLIT_GUARD = 2.5;
const SCREENER_SHARES_MAX_AGE_MS = 120 * 86_400_000;
const MCAP_REPAIR_EVERY_MS = 60 * 60 * 1000;

/**
 * Screener's share count (market cap ÷ price at its read), plus the latest balance-sheet
 * equity capital (₹ Cr) and face value (₹) when known: the tie-breaker when Yahoo and
 * Screener disagree (MPFSL: Screener's ₹0.23 Cr used the share count from before a
 * 16× issue; Yahoo's ₹9.4 Cr matched the new capital at ₹10 face value).
 */
type ScreenerShares = { shares: number; price: number; mcap: number; eqCap: number | null; fv: number | null };

/** Face values companies use; an implied one far from all of these means the share count is wrong. */
const STANDARD_FV = [1, 2, 5, 10, 100];
const fvLooksReal = (fv: number) => STANDARD_FV.some((s) => Math.abs(fv / s - 1) <= 0.15);
let screenerSharesCache: { at: number; map: Map<string, ScreenerShares> } | null = null;
// Versioned: a change to the check runs the repair again at once instead of an hour later.
const mcapRepair = globalThis as unknown as { __mcapRepairAtV2?: number };

function screenerSharesMap(db: Database.Database): Map<string, ScreenerShares> {
  const now = Date.now();
  if (screenerSharesCache && now - screenerSharesCache.at < 60_000) return screenerSharesCache.map;
  const map = new Map<string, ScreenerShares>();
  try {
    const rows = db
      .prepare(
        `SELECT UPPER(r.ticker) AS t, json_extract(r.ratios_json, '$.market_cap_cr') AS mcap,
                json_extract(r.ratios_json, '$.current_price') AS price,
                json_extract(r.ratios_json, '$.face_value') AS fv, r.fetched_at,
                json_extract(b.bs_json, '$.equity_capital') AS eq
         FROM screener_ratios_cache r
         LEFT JOIN screener_annual_bs_cache b ON UPPER(b.ticker) = UPPER(r.ticker)`,
      )
      .all() as Array<{ t: string; mcap: number | null; price: number | null; fv: number | null; fetched_at: string; eq: string | null }>;
    for (const r of rows) {
      if (!(r.mcap != null && r.mcap > 0 && r.price != null && r.price > 0)) continue;
      const at = Date.parse(r.fetched_at);
      if (!Number.isFinite(at) || now - at > SCREENER_SHARES_MAX_AGE_MS) continue;
      let eqCap: number | null = null;
      try {
        const arr = r.eq ? (JSON.parse(r.eq) as Array<number | null>) : [];
        for (let i = arr.length - 1; i >= 0; i--) {
          const v = arr[i];
          if (v != null && Number.isFinite(v) && v > 0) {
            eqCap = v;
            break;
          }
        }
      } catch {
        /* no balance sheet */
      }
      const fv = r.fv != null && Number.isFinite(r.fv) && r.fv > 0 ? r.fv : null;
      map.set(r.t, { shares: r.mcap / r.price, price: r.price, mcap: r.mcap, eqCap, fv });
    }
  } catch {
    /* no Screener ratios table yet */
  }
  screenerSharesCache = { at: now, map };
  return map;
}

/** Market cap to store: Yahoo's, unless Screener's share count says it is more than 3× off. */
function checkedMcap(
  sh: ScreenerShares | undefined,
  price: number | null | undefined,
  mcap: number | null | undefined,
): number | null {
  const own = mcap != null && Number.isFinite(mcap) && mcap > 0 ? mcap : null;
  if (!sh) return mcap ?? null;
  let implied: number;
  if (price != null && Number.isFinite(price) && price > 0) {
    const move = price / sh.price;
    if (move > MCAP_SPLIT_GUARD || move < 1 / MCAP_SPLIT_GUARD) return mcap ?? null;
    implied = price * sh.shares;
  } else {
    implied = sh.mcap;
  }
  implied = Math.round(implied * 100) / 100;
  if (own == null) return implied;
  const off = own / implied;
  if (off <= MCAP_OFF_FACTOR && off >= 1 / MCAP_OFF_FACTOR) return own;
  // More than 3× apart: the balance sheet decides which share count is real.
  if (sh.eqCap != null && price != null && price > 0) {
    if (sh.fv != null) {
      const bs = (price * sh.eqCap) / sh.fv;
      return Math.abs(Math.log(own / bs)) <= Math.abs(Math.log(implied / bs)) ? own : implied;
    }
    const ownOk = fvLooksReal(sh.eqCap / (own / price));
    const scrOk = fvLooksReal(sh.eqCap / (implied / price));
    if (ownOk && !scrOk) return own;
  }
  return implied;
}

/** Stored market cap that no real face value explains: its Yahoo figure is worth re-reading. */
function mcapNeedsRequote(sh: ScreenerShares | undefined, price: number | null, mcap: number | null): boolean {
  if (!sh || sh.eqCap == null || price == null || !(price > 0) || mcap == null || !(mcap > 0)) return false;
  if (sh.fv != null) return Math.abs(Math.log(((price * sh.eqCap) / sh.fv) / mcap)) > Math.log(MCAP_OFF_FACTOR);
  return !fvLooksReal(sh.eqCap / (mcap / price));
}

/** Correct stored market caps against Screener (at most hourly; runs in the dev server). */
function repairStoredMarketCaps(db: Database.Database): void {
  const now = Date.now();
  if (mcapRepair.__mcapRepairAtV2 && now - mcapRepair.__mcapRepairAtV2 < MCAP_REPAIR_EVERY_MS) return;
  mcapRepair.__mcapRepairAtV2 = now;
  try {
    const shares = screenerSharesMap(db);
    const rows = db.prepare(`SELECT ticker, market, price, market_cap_cr FROM stock_metrics`).all() as Array<{
      ticker: string;
      market: string | null;
      price: number | null;
      market_cap_cr: number | null;
    }>;
    const requote: Array<{ ticker: string; market: string | null }> = [];
    const upd = db.prepare(`UPDATE stock_metrics SET market_cap_cr = ? WHERE ticker = ?`);
    let n = 0;
    db.transaction(() => {
      for (const r of rows) {
        // Leave untraded / delisted rows (no price, no market cap) alone.
        if (r.price == null && r.market_cap_cr == null) continue;
        const sh = shares.get(r.ticker.toUpperCase());
        const next = checkedMcap(sh, r.price, r.market_cap_cr);
        if (next != null && next !== r.market_cap_cr) {
          upd.run(next, r.ticker);
          n++;
        }
        // A figure no real face value explains (an earlier override from a stale Screener
        // share count): Yahoo's own figure is read again and checked on save.
        if (mcapNeedsRequote(sh, r.price, next ?? r.market_cap_cr)) requote.push({ ticker: r.ticker, market: r.market });
      }
    })();
    if (n) console.info(`[metrics] market cap corrected from Screener for ${n} stocks`);
    if (requote.length) {
      console.info(`[metrics] re-reading ${requote.length} market caps no face value explains`);
      setTimeout(() => void refreshPagePrices(requote.slice(0, 200), { force: true, concurrency: 4 }), 0);
    }
  } catch (err) {
    console.warn("[metrics] market cap repair failed:", err);
  }
}

export function loadMetricsMap(): Map<string, MetricsRow> {
  const now = Date.now();
  if (metricsFileReplaced()) {
    closeMetricsDb();
    metricsMapCache = null;
  }
  if (metricsMapCache && now - metricsMapCache.at < MAP_CACHE_MS) {
    return metricsMapCache.map;
  }

  const map = new Map<string, MetricsRow>();
  try {
    if (!fs.existsSync(METRICS_PATH)) {
      metricsMapCache = { at: now, map };
      return map;
    }
    const readRows = () => {
      const db = ensureMetricsDb();
      repairStoredMarketCaps(db);
      return db
        .prepare(
          `SELECT ticker, market, yf_symbol, price, market_cap_cr, sector, change_pct, fetched_at
           FROM stock_metrics`,
        )
        .all() as MetricsRow[];
    };
    let rows = readRows();
    // Large main file + 0 rows usually means an orphan empty WAL after git pull.
    if (
      !rows.length &&
      fs.statSync(METRICS_PATH).size > 64_000 &&
      fs.existsSync(METRICS_PATH + "-wal")
    ) {
      closeMetricsDb();
      removeWalSidecars(METRICS_PATH);
      rows = readRows();
    }
    for (const r of rows) map.set(r.ticker.toUpperCase(), r);
  } catch {
    /* missing / unreadable cache */
  }
  metricsMapCache = { at: now, map };
  return map;
}

export function getMetrics(ticker: string): MetricsRow | undefined {
  return loadMetricsMap().get(ticker.toUpperCase());
}

/** Refresh cached page prices when older than this (ms). */
export const PAGE_PRICE_MAX_AGE_MS = 5 * 60 * 1000;

function metricsNeedsPriceRefresh(
  row: MetricsRow | undefined,
  maxAgeMs: number,
): boolean {
  if (!row || row.price == null) return true;
  if (row.change_pct == null) return true;
  if (row.market_cap_cr == null || row.market_cap_cr <= 0) return true;
  const t = Date.parse(row.fetched_at);
  if (!Number.isFinite(t)) return true;
  return Date.now() - t > maxAgeMs;
}

/** Pull live Yahoo quotes for visible rows and upsert into metrics.db. */
export async function refreshPagePrices(
  items: Array<{ ticker: string; market?: string | null }>,
  opts?: { force?: boolean; maxAgeMs?: number; concurrency?: number },
): Promise<number> {
  if (!items.length) return 0;

  const maxAgeMs = opts?.maxAgeMs ?? PAGE_PRICE_MAX_AGE_MS;
  const map = loadMetricsMap();
  const pending = items.filter((c) => {
    if (opts?.force) return true;
    return metricsNeedsPriceRefresh(map.get(c.ticker.toUpperCase()), maxAgeMs);
  });
  if (!pending.length) return 0;

  try {
    const quotes = await fetchLivePrices(pending, {
      concurrency: opts?.concurrency ?? 8,
    });
    const marketBy: Record<string, string> = {};
    for (const c of pending) {
      marketBy[c.ticker.toUpperCase()] = c.market ?? "";
    }
    return upsertMetrics(quotes, marketBy);
  } catch (err) {
    console.warn("[metrics] refreshPagePrices failed:", err);
    return 0;
  }
}

export function upsertMetrics(
  quotes: YfQuote[],
  marketByTicker?: Record<string, string | null | undefined>,
  retry = true,
): number {
  if (!quotes.length) return 0;
  const now = new Date().toISOString();

  try {
    const db = ensureMetricsDb();
    const stmt = db.prepare(`
      INSERT INTO stock_metrics (ticker, market, yf_symbol, price, market_cap_cr, sector, change_pct, fetched_at)
      VALUES (@ticker, @market, @yf_symbol, @price, @market_cap_cr, @sector, @change_pct, @fetched_at)
      ON CONFLICT(ticker) DO UPDATE SET
        market = COALESCE(excluded.market, stock_metrics.market),
        yf_symbol = COALESCE(excluded.yf_symbol, stock_metrics.yf_symbol),
        price = CASE WHEN @untraded = 1 THEN NULL
                     ELSE COALESCE(excluded.price, stock_metrics.price) END,
        market_cap_cr = CASE WHEN @untraded = 1 THEN NULL
                     ELSE COALESCE(excluded.market_cap_cr, stock_metrics.market_cap_cr) END,
        sector = COALESCE(excluded.sector, stock_metrics.sector),
        change_pct = COALESCE(excluded.change_pct, stock_metrics.change_pct),
        fetched_at = excluded.fetched_at
    `);

    const shares = screenerSharesMap(db);
    const tx = db.transaction((rows: YfQuote[]) => {
      let n = 0;
      for (const q of rows) {
        if (q.price == null && q.mcap_cr == null && !q.untraded) continue;
        stmt.run({
          untraded: q.untraded ? 1 : 0,
          ticker: q.ticker.toUpperCase(),
          market:
            marketByTicker?.[q.ticker] ??
            marketByTicker?.[q.ticker.toUpperCase()] ??
            null,
          yf_symbol: q.yf_symbol || null,
          price: q.price,
          market_cap_cr: checkedMcap(shares.get(q.ticker.toUpperCase()), q.price, q.mcap_cr),
          sector: q.sector,
          change_pct: q.change_pct ?? null,
          fetched_at: now,
        });
        n += 1;
      }
      return n;
    });

    const saved = tx(quotes);
    invalidateMetricsCache();
    return saved;
  } catch (err) {
    if (retry && isSqliteCorrupt(err)) {
      recoverMetricsDb("upsert SQLITE_CORRUPT");
      return upsertMetrics(quotes, marketByTicker, false);
    }
    throw err;
  }
}

export function metricsGapCount(
  tickers: string[],
): { missingPrice: number; missingMcap: number; any: number } {
  const map = loadMetricsMap();
  let missingPrice = 0;
  let missingMcap = 0;
  let any = 0;
  for (const t of tickers) {
    const m = map.get(t.toUpperCase());
    const needP = m?.price == null;
    const needM = m?.market_cap_cr == null || m.market_cap_cr <= 0;
    if (needP) missingPrice += 1;
    if (needM) missingMcap += 1;
    if (needP || needM) any += 1;
  }
  return { missingPrice, missingMcap, any };
}

/** Seed mcap from cached BSE list API (fast, no live calls). */
export function seedBseSmeMcapFromCache(
  tickers?: Iterable<string>,
): number {
  const cache = loadBseSmeCacheMap();
  if (!cache.size) return 0;

  const want =
    tickers == null
      ? null
      : new Set([...tickers].map((t) => t.toUpperCase()));

  const quotes: YfQuote[] = [];
  for (const [ticker, row] of cache) {
    if (want && !want.has(ticker)) continue;
    if (row.mcap_cr == null || row.mcap_cr <= 0) continue;
    quotes.push({
      ticker,
      yf_symbol: row.scrip_code ? `BSE:${row.scrip_code}` : `${ticker}.BO`,
      price: null,
      mcap_cr: row.mcap_cr,
      sector: null,
    });
  }
  if (!quotes.length) return 0;

  const marketBy: Record<string, string> = {};
  for (const q of quotes) marketBy[q.ticker] = BSE_SME_MARKET;
  return upsertMetrics(quotes, marketBy);
}

/** Fill remaining BSE SME price/mcap gaps from BSE live APIs. */
export async function fillBseSmeMetricsGaps(
  items: Array<{ ticker: string; market?: string | null }>,
  opts?: { concurrency?: number; delayMs?: number },
): Promise<{ saved: number; filledPrice: number; filledMcap: number }> {
  const map = loadMetricsMap();
  const cache = loadBseSmeCacheMap();
  const pending = items.filter((c) => {
    if ((c.market || "").toUpperCase() !== BSE_SME_MARKET) return false;
    if (!cache.has(c.ticker.toUpperCase())) return false;
    const m = map.get(c.ticker.toUpperCase());
    return !m || m.price == null || m.market_cap_cr == null;
  });

  const concurrency = Math.max(1, opts?.concurrency ?? 8);
  const delayMs = opts?.delayMs ?? 120;
  const quotes: YfQuote[] = [];
  let next = 0;

  async function worker() {
    while (next < pending.length) {
      const item = pending[next++]!;
      const have = map.get(item.ticker.toUpperCase());
      const q = await fetchBseSmeMetrics(item.ticker, {
        needPrice: have?.price == null,
        needMcap: have?.market_cap_cr == null,
      });
      if (q && (q.price != null || q.mcap_cr != null)) {
        quotes.push({
          ticker: q.ticker,
          yf_symbol: q.yf_symbol,
          price: q.price,
          mcap_cr: q.mcap_cr,
          sector: null,
        });
      }
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const marketBy: Record<string, string> = {};
  for (const c of pending) marketBy[c.ticker.toUpperCase()] = BSE_SME_MARKET;

  let filledPrice = 0;
  let filledMcap = 0;
  for (const q of quotes) {
    if (q.price != null) filledPrice += 1;
    if (q.mcap_cr != null) filledMcap += 1;
  }

  return {
    saved: upsertMetrics(quotes, marketBy),
    filledPrice,
    filledMcap,
  };
}
