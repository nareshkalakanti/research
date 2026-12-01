import { adjustSplitJumps, fetchGrowwDailyBarsOne } from "./ohlc";
import { lastCloseMs } from "./rotation-bars";
import { runConcurrent } from "./scrape-pool";
import { openSqliteNamed } from "./sqlite-utils";
import { toYfinanceSymbol } from "./yfinance";

/**
 * Adjusted daily closes for Micro Monopolies (data/adjusted_bars.db, git-ignored).
 * Kept apart from rotation_bars.db so other screens' prices don't change.
 *
 * Each name is priced on its own exchange only — no cross-exchange fallback:
 *   NSE → Yahoo `.NS` adjclose · BSE / BSE SME → Yahoo `.BO` adjclose
 *   NSE SME → Groww NSE candles (adjustment unverified; no dividend-adjusted field)
 */

export type AdjustedSource = "yahoo-adjclose" | "groww-unverified";

export type AdjustedSeries = {
  source: AdjustedSource;
  fetched_at: number;
  bars: Array<{ date: string; close: number }>;
  /** First session after each large-jump back-adjustment this app applied. */
  corrected: string[];
  /** Split / bonus ex-dates the source reports. */
  splits: string[];
};

const DB = "adjusted_bars.db";
/** 12M plus room for the start tolerance and a stale calculation date. */
const HISTORY_DAYS = 800;
const FAILED_RETRY_MS = 10 * 60_000;
const IST_SEC = 5.5 * 3600;

type Raw = { date: string; open: number; close: number };

function withDb<T>(fn: (db: ReturnType<typeof openSqliteNamed>) => T): T {
  const db = openSqliteNamed(DB, { readonly: false, wal: true });
  try {
    db.pragma("busy_timeout = 5000");
    db.exec(`CREATE TABLE IF NOT EXISTS series (
      key TEXT PRIMARY KEY,
      fetched_at INTEGER NOT NULL,
      error TEXT,
      payload TEXT
    )`);
    return fn(db);
  } finally {
    db.close();
  }
}

export const adjustedKey = (ticker: string, market: string) =>
  `${ticker.trim().toUpperCase()}|${market.trim().toUpperCase()}`;

type Payload = Omit<AdjustedSeries, "fetched_at">;
type Row = { key: string; fetched_at: number; error: string | null; payload: string | null };

/** Every stored series. Throws if the database can't be read. */
export function loadAdjustedSeries(): Map<string, AdjustedSeries> {
  const out = new Map<string, AdjustedSeries>();
  withDb((db) => {
    for (const r of db.prepare(`SELECT key, fetched_at, error, payload FROM series`).all() as Row[]) {
      if (!r.payload) continue;
      out.set(r.key, { ...(JSON.parse(r.payload) as Payload), fetched_at: r.fetched_at });
    }
  });
  return out;
}

/** Names with no series, one older than the last market close, or a failed attempt due for retry. */
export function staleAdjusted<T extends { ticker: string; market: string }>(items: T[], now = Date.now()): T[] {
  const seen = new Map<string, { at: number; failed: boolean }>();
  withDb((db) => {
    for (const r of db.prepare(`SELECT key, fetched_at, error FROM series`).all() as Row[])
      seen.set(r.key, { at: r.fetched_at, failed: !!r.error });
  });
  const close = lastCloseMs(now);
  return items.filter((it) => {
    const s = seen.get(adjustedKey(it.ticker, it.market));
    if (!s) return true;
    return s.failed ? now - s.at >= FAILED_RETRY_MS : s.at < close;
  });
}

const istDay = (sec: number) => new Date((sec + IST_SEC) * 1000).toISOString().slice(0, 10);

/** Today's bar is not a close until the session has ended. */
function dropOpenSession(bars: Raw[], now = Date.now()): Raw[] {
  const lastClosed = istDay(lastCloseMs(now) / 1000);
  return bars.filter((b) => b.date <= lastClosed);
}

async function yahooAdjusted(symbol: string): Promise<{ bars: Raw[]; splits: string[] }> {
  const p2 = Math.floor(Date.now() / 1000);
  const p1 = p2 - HISTORY_DAYS * 86_400;
  const host = Math.random() < 0.5 ? "query1" : "query2";
  const res = await fetch(
    `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${p1}&period2=${p2}&events=split`,
    { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(15_000), cache: "no-store" },
  );
  if (!res.ok) throw new Error(`chart ${res.status}`);
  const j = (await res.json()) as {
    chart?: {
      result?: Array<{
        meta?: { regularMarketPrice?: number; regularMarketTime?: number };
        timestamp?: number[];
        events?: { splits?: Record<string, { date: number }> };
        indicators?: {
          quote?: Array<{ open?: Array<number | null>; close?: Array<number | null> }>;
          adjclose?: Array<{ adjclose?: Array<number | null> }>;
        };
      }>;
    };
  };
  const r = j.chart?.result?.[0];
  const ts = r?.timestamp ?? [];
  const quote = r?.indicators?.quote?.[0];
  const adj = r?.indicators?.adjclose?.[0]?.adjclose;
  if (!adj) throw new Error("no adjusted close");
  const metaPx = r?.meta?.regularMarketPrice;
  const metaDay = r?.meta?.regularMarketTime ? istDay(r.meta.regularMarketTime) : "";
  const byDate = new Map<string, Raw>();
  for (let i = 0; i < ts.length; i++) {
    const date = istDay(ts[i]!);
    let raw = quote?.close?.[i];
    let close = adj[i];
    // Yahoo can leave the latest day blank; its meta price is that day's close (nothing to adjust yet).
    if (close == null && i === ts.length - 1 && date === metaDay && metaPx != null) raw = close = metaPx;
    if (close == null || !(close > 0)) continue;
    const open = quote?.open?.[i];
    byDate.set(date, { date, close, open: open != null && raw != null && raw > 0 ? (open * close) / raw : close });
  }
  return {
    bars: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    splits: Object.values(r?.events?.splits ?? {}).map((s) => istDay(s.date)).sort(),
  };
}

/** Back-adjust one-day moves no circuit allows, and record where it happened. */
export function correctJumps(raw: Raw[]): Pick<AdjustedSeries, "bars" | "corrected"> {
  const fixed = adjustSplitJumps(raw.map((b) => ({ ...b, high: b.close, low: b.close, volume: 0 })));
  const corrected: string[] = [];
  for (let i = 1; i < raw.length; i++) {
    const before = raw[i]!.close / raw[i - 1]!.close;
    const after = fixed[i]!.close / fixed[i - 1]!.close;
    if (Math.abs(after / before - 1) > 1e-6) corrected.push(raw[i]!.date);
  }
  return { bars: fixed.map((b) => ({ date: b.date, close: b.close })), corrected };
}

async function fetchSeries(ticker: string, market: string): Promise<Payload> {
  const nseSme = market.toUpperCase() === "NSE SME";
  let raw: Raw[];
  let splits: string[] = [];
  if (nseSme) {
    const bars = await fetchGrowwDailyBarsOne(ticker.replace(/-SM$/i, ""), "NSE", HISTORY_DAYS);
    raw = bars.map((b) => ({ date: b.date, open: b.open, close: b.close })).filter((b) => b.close > 0);
  } else {
    ({ bars: raw, splits } = await yahooAdjusted(toYfinanceSymbol(ticker, market)));
  }
  raw = dropOpenSession(raw);
  if (raw.length < 2) throw new Error("no price history");
  return { source: nseSme ? "groww-unverified" : "yahoo-adjclose", splits, ...correctJumps(raw) };
}

/** Download and store. A failure keeps any series already stored. */
export async function refreshAdjusted(
  items: Array<{ ticker: string; market: string }>,
): Promise<{ tried: number; updated: number; failed: number }> {
  let updated = 0;
  let failed = 0;
  await runConcurrent(items, 4, async ({ ticker, market }) => {
    const key = adjustedKey(ticker, market);
    try {
      const payload = JSON.stringify(await fetchSeries(ticker, market));
      withDb((db) =>
        db
          .prepare(
            `INSERT INTO series (key, fetched_at, error, payload) VALUES (?, ?, NULL, ?)
             ON CONFLICT(key) DO UPDATE SET fetched_at = excluded.fetched_at, error = NULL, payload = excluded.payload`,
          )
          .run(key, Date.now(), payload),
      );
      updated += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      withDb((db) =>
        db
          .prepare(
            `INSERT INTO series (key, fetched_at, error, payload) VALUES (?, ?, ?, NULL)
             ON CONFLICT(key) DO UPDATE SET fetched_at = excluded.fetched_at, error = excluded.error`,
          )
          .run(key, Date.now(), msg),
      );
      failed += 1;
    }
  });
  return { tried: items.length, updated, failed };
}
