import fs from "fs";
import path from "path";
import YahooFinance from "yahoo-finance2";
import type { Bar } from "./indicators";
import { DATA_DIR } from "./sqlite-utils";
import { toYfinanceSymbol, yfSymbolCandidates } from "./yfinance";

const yf = new YahooFinance({
  suppressNotices: ["yahooSurvey"],
  validation: { logErrors: false, logOptionsErrors: false },
});

const YF_CHART_MS = 16_000;
const YF_INDEX_MS = 22_000;

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function yfChart(
  symbol: string,
  opts: { period1: Date | string | number; interval: "1d" | "1wk" | "1mo" },
  ms = YF_CHART_MS,
) {
  return withTimeout(
    yf.chart(symbol, opts),
    ms,
    `yf timeout ${symbol} ${opts.interval}`,
  );
}

/** Index + ETF proxies — same idea as stocks-ai (^NSEI with retries / fallbacks). */
const NIFTY_WEEKLY_SYMBOLS = [
  "^NSEI",
  "NIFTYBEES.NS",
  "^BSESN",
  "^NSEBANK",
];
const NIFTY_DAILY_SYMBOLS = ["^NSEI", "NIFTYBEES.NS", "^BSESN"];
/** Nifty 500 preferred; ETF / Nifty 50 proxies when ^CRSLDX flakes. */
const NIFTY_500_DAILY_SYMBOLS = ["^CRSLDX", "NIFTYBEES.NS", "^NSEI"];

function toDateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * NSE week = Mon–Fri. Stamp weekly signals with that week's Friday.
 * Yahoo weekly bars are usually Sunday week-starts → Friday = Sun+5
 * (e.g. 2026-08-02 → 2026-08-07). Sat labels → that week's Friday.
 */
export function toTradingWeekFriday(isoDate: string): string {
  const raw = (isoDate || "").slice(0, 10);
  const d = new Date(`${raw}T12:00:00Z`);
  if (!Number.isFinite(d.getTime())) return raw;
  const day = d.getUTCDay(); // 0=Sun … 5=Fri 6=Sat
  const fri = new Date(d);
  if (day === 0) fri.setUTCDate(fri.getUTCDate() + 5);
  else if (day === 6) fri.setUTCDate(fri.getUTCDate() - 1);
  else fri.setUTCDate(fri.getUTCDate() + (5 - day));
  return toDateStr(fri);
}

function periodStart(yearsBack: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - yearsBack);
  return toDateStr(d);
}

function periodStartDays(daysBack: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysBack);
  return toDateStr(d);
}

/** Sunday week-start for an NSE trading-week Friday (Yahoo 1wk label style). */
function weekStartSundayFromFriday(fridayIso: string): string {
  const d = new Date(`${fridayIso.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 5);
  return toDateStr(d);
}

/**
 * Yahoo weekly quirks for TQ / BB:
 * - Sometimes emits both a Sunday week-start stub and a Friday tip for the
 *   same trading week (e.g. 2026-08-30 @ mid-week + 2026-09-04 @ final close).
 * - Mid-week tip with Friday still in the future must be dropped.
 *
 * Collapse to one bar per NSE trading-week Friday: earliest open, max high,
 * min low, latest close, max volume — then relabel as Sunday week-start so
 * stock/Nifty alignBars stays stable.
 */
function normalizeWeeklyBars(bars: Bar[]): Bar[] {
  if (!bars.length) return bars;
  const byFri = new Map<string, { bar: Bar; rawDate: string }>();
  for (const b of bars) {
    const fri = toTradingWeekFriday(b.date);
    const rawDate = b.date.slice(0, 10);
    const prev = byFri.get(fri);
    if (!prev) {
      byFri.set(fri, { bar: b, rawDate });
      continue;
    }
    const early = rawDate <= prev.rawDate ? b : prev.bar;
    const late = rawDate <= prev.rawDate ? prev.bar : b;
    const lateRaw = rawDate <= prev.rawDate ? prev.rawDate : rawDate;
    byFri.set(fri, {
      rawDate: lateRaw,
      bar: {
        date: early.date,
        open: early.open,
        high: Math.max(prev.bar.high, b.high),
        low: Math.min(prev.bar.low, b.low),
        close: late.close,
        volume: Math.max(prev.bar.volume || 0, b.volume || 0),
      },
    });
  }
  const today = toDateStr(new Date());
  return [...byFri.entries()]
    .filter(([fri]) => fri <= today)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([fri, { bar }]) => ({
      ...bar,
      date: weekStartSundayFromFriday(fri),
    }));
}

/**
 * Build weekly OHLC from daily (stocks-ai prepare_weekly_ohlcv idea).
 * Labels use Yahoo-style Sunday week-starts so alignBars with Nifty still matches.
 * Drops weeks whose Friday is still in the future.
 */
export function weeklyBarsFromDaily(daily: Bar[]): Bar[] {
  if (daily.length < 5) return [];
  const byFri = new Map<string, Bar[]>();
  for (const b of daily) {
    const fri = toTradingWeekFriday(b.date);
    const arr = byFri.get(fri);
    if (arr) arr.push(b);
    else byFri.set(fri, [b]);
  }
  const today = toDateStr(new Date());
  const out: Bar[] = [];
  for (const fri of [...byFri.keys()].sort()) {
    if (fri > today) continue;
    const bars = byFri.get(fri)!;
    if (!bars.length) continue;
    const first = bars[0]!;
    const last = bars[bars.length - 1]!;
    let high = first.high;
    let low = first.low;
    let volume = 0;
    for (const b of bars) {
      if (b.high > high) high = b.high;
      if (b.low < low) low = b.low;
      volume += b.volume || 0;
    }
    out.push({
      date: weekStartSundayFromFriday(fri),
      open: first.open,
      high,
      low,
      close: last.close,
      volume,
    });
  }
  return out;
}

/**
 * yahoo-finance2 sometimes freezes a Sunday tip mid-week. Prefer daily rebuild
 * for recent weeks when the daily series includes that week's Friday session;
 * otherwise keep the (possibly Friday-labeled) weekly tip from normalizeWeeklyBars.
 */
function mergeWeeklyTipFromDaily(weekly: Bar[], daily: Bar[], weeks = 3): Bar[] {
  const fromDaily = weeklyBarsFromDaily(daily);
  if (!fromDaily.length) return weekly;
  if (!weekly.length) return normalizeWeeklyBars(fromDaily);

  const replaceFrom = fromDaily.slice(-Math.max(1, weeks));
  const dailyFriDates = new Set(daily.map((b) => b.date.slice(0, 10)));

  const byDate = new Map<string, Bar>();
  for (const b of weekly) byDate.set(b.date.slice(0, 10), b);

  const latestKey = replaceFrom.at(-1)?.date.slice(0, 10);
  for (const dBar of replaceFrom) {
    const key = dBar.date.slice(0, 10);
    const fri = toTradingWeekFriday(key);
    const hasFridaySession = dailyFriDates.has(fri);
    const prev = byDate.get(key);
    if (!prev) {
      byDate.set(key, dBar);
      continue;
    }
    // Completed weeks: overwrite only with the Friday print. The in-progress
    // week always comes from daily — Yahoo freezes that tip mid-week (HLEGLAS
    // weekly 438.60 vs Thursday close 454.05), which flipped 200W / TQ.
    if (hasFridaySession || key === latestKey) byDate.set(key, dBar);
  }
  return normalizeWeeklyBars(
    [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
  );
}

/** Drop in-progress monthly stub (gap < 25 days from prior bar, or current month). */
function normalizeMonthlyBars(bars: Bar[]): Bar[] {
  if (bars.length < 2) return bars;
  let out = bars;
  const last = out[out.length - 1];
  const prev = out[out.length - 2];
  const lastTs = Date.parse(`${last.date.slice(0, 10)}T00:00:00Z`);
  const prevTs = Date.parse(`${prev.date.slice(0, 10)}T00:00:00Z`);
  if (Number.isFinite(lastTs) && Number.isFinite(prevTs)) {
    const gapDays = (lastTs - prevTs) / 86_400_000;
    if (gapDays < 25) out = out.slice(0, -1);
  }
  if (out.length < 2) return out;
  // Yahoo labels the open month with "today" (e.g. 2026-08-25). Drop until month closes.
  const tipMonth = out[out.length - 1].date.slice(0, 7);
  const todayMonth = toDateStr(new Date()).slice(0, 7);
  if (tipMonth >= todayMonth) return out.slice(0, -1);
  return out;
}

function mapChartBars(
  quotes: Array<{
    date?: Date;
    open?: number | null;
    high?: number | null;
    low?: number | null;
    close?: number | null;
    volume?: number | null;
  }>,
): Bar[] {
  return quotes
    .filter(
      (q) =>
        q.date &&
        q.close != null &&
        q.high != null &&
        q.low != null &&
        q.open != null,
    )
    .map((q) => ({
      date: toDateStr(new Date(q.date!)),
      open: Number(q.open),
      high: Number(q.high),
      low: Number(q.low),
      close: Number(q.close),
      volume: Number(q.volume ?? 0),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function parseGrowwCandles(body: {
  candles?: Array<Array<number | null>>;
}): Bar[] {
  const bars: Bar[] = [];
  for (const row of body.candles ?? []) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const epoch = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5] ?? 0);
    if (
      !Number.isFinite(epoch) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close)
    ) {
      continue;
    }
    // Groww may send seconds or millis. Candles are stamped at midnight IST,
    // which is the previous evening in UTC: shift to IST before taking the date.
    const ms = epoch > 1e12 ? epoch : epoch * 1000;
    bars.push({
      date: toDateStr(new Date(ms + 5.5 * 3_600_000)),
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  return bars.sort((a, b) => a.date.localeCompare(b.date));
}

export async function fetchGrowwDailyBarsOne(
  ticker: string,
  exchange: "NSE" | "BSE",
  daysBack: number,
): Promise<Bar[]> {
  const sym = ticker.trim().toUpperCase();
  if (!sym) return [];
  const end = Date.now();
  const start = end - Math.max(30, daysBack) * 86_400_000;
  const url =
    `https://groww.in/v1/api/charting_service/v2/chart/exchange/${exchange}` +
    `/segment/CASH/${encodeURIComponent(sym)}` +
    `?startTimeInMillis=${start}&endTimeInMillis=${end}&intervalInMinutes=1440`;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        Accept: "application/json",
        Referer: "https://groww.in/",
        Origin: "https://groww.in",
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return [];
    return parseGrowwCandles(
      (await res.json()) as { candles?: Array<Array<number | null>> },
    );
  } catch {
    return [];
  }
}

async function fetchGrowwDailyBars(
  ticker: string,
  market?: string | null,
  daysBack = 400,
): Promise<Bar[]> {
  const m = (market || "NSE").toUpperCase();
  const primary: "NSE" | "BSE" = m.includes("BSE") ? "BSE" : "NSE";
  const secondary: "NSE" | "BSE" = primary === "BSE" ? "NSE" : "BSE";
  const first = await fetchGrowwDailyBarsOne(ticker, primary, daysBack);
  if (first.length >= 40) return first;
  const second = await fetchGrowwDailyBarsOne(ticker, secondary, daysBack);
  return second.length > first.length ? second : first;
}

/** Prefer a board only when history is long enough and the tip is recent. */
function barsAreFresh(bars: Bar[], maxAgeDays = 12): boolean {
  const last = bars[bars.length - 1]?.date;
  if (!last) return false;
  const t = Date.parse(`${last}T12:00:00Z`);
  if (!Number.isFinite(t)) return false;
  return Date.now() - t <= maxAgeDays * 86_400_000;
}

/**
 * Prepend `older` bars dated before `newer` starts — only when both boards
 * trade at the same price where they meet (same share, not a ghost symbol).
 */
function stitchOlderBars(older: Bar[], newer: Bar[]): Bar[] {
  const start = newer[0]!.date;
  const head = older.filter((b) => b.date < start);
  if (!head.length) return newer;
  const atJoin = older.find((b) => b.date >= start);
  const ref = atJoin ?? head[head.length - 1]!;
  const tip = newer[0]!;
  if (!(ref.close > 0) || !(tip.close > 0)) return newer;
  if (Math.abs(ref.close / tip.close - 1) > 0.08) return newer;
  return [...head, ...newer];
}

/**
 * Try NSE / SME / BSE Yahoo aliases; keep the series with the most bars.
 * Prefer the primary board when it has enough history; otherwise fall through
 * to aliases (SME often needs `.BO` when `-SM.NS` is a stub / missing).
 * Daily path: when Yahoo is thin, fall back to Groww candles (app-wide).
 */
async function fetchBarsWithCandidates(
  ticker: string,
  market: string | null | undefined,
  interval: "1d" | "1wk" | "1mo",
  yearsBack: number,
): Promise<Bar[]> {
  const symbols = yfSymbolCandidates(ticker, market);
  const primary = toYfinanceSymbol(ticker, market);
  const period1 = periodStart(yearsBack);
  const enough =
    interval === "1d" ? 60 : interval === "1wk" ? 50 : 16;

  let best: Bar[] = [];
  let primaryBars: Bar[] = [];
  // Older history from another board (e.g. a BSE veteran that only listed on
  // NSE recently): Yahoo's .NS series starts at the NSE listing date.
  let olderAlias: Bar[] = [];
  const startsLate = (bars: Bar[]) => {
    const first = bars[0]?.date;
    if (!first) return false;
    const gapDays =
      (Date.parse(`${first.slice(0, 10)}T12:00:00Z`) -
        Date.parse(`${period1}T12:00:00Z`)) /
      86_400_000;
    return gapDays > 120;
  };

  // Try primary board first, then NSE/SME/BSE aliases. Cap keeps latency
  // bounded but must include `.BO` — many BSE-only names are tagged NSE in
  // baskets and previously never reached the Bombay Yahoo symbol.
  const ordered = [
    primary,
    ...symbols.filter((s) => s !== primary),
  ]
    .filter(Boolean)
    .slice(0, 4) as string[];

  for (const symbol of ordered) {
    try {
      const chart = await yfChart(symbol, { period1, interval });
      const bars = mapChartBars(chart.quotes ?? []);
      const cleaned =
        interval === "1wk"
          ? normalizeWeeklyBars(bars)
          : interval === "1mo"
            ? normalizeMonthlyBars(bars)
            : bars;
      if (symbol === primary) {
        primaryBars = cleaned;
        // Enough + fresh tip on primary board — stop (avoid ghost alias thrash),
        // unless it starts long after the requested window (recent listing on
        // this board; another board may hold the earlier years).
        if (
          cleaned.length >= enough &&
          barsAreFresh(cleaned) &&
          !startsLate(cleaned)
        ) {
          return primaryBars;
        }
      } else if (
        primaryBars.length &&
        cleaned.length &&
        cleaned[0]!.date < primaryBars[0]!.date &&
        (!olderAlias.length || cleaned[0]!.date < olderAlias[0]!.date)
      ) {
        olderAlias = cleaned;
      }
      if (cleaned.length > best.length) best = cleaned;
    } catch {
      /* try next alias */
    }
  }

  let out: Bar[] =
    primaryBars.length >= enough && barsAreFresh(primaryBars)
      ? primaryBars
      : best.length > primaryBars.length
        ? best
        : primaryBars.length >= 5 && barsAreFresh(primaryBars)
          ? primaryBars
          : best.length >= primaryBars.length
            ? best
            : primaryBars;

  if (
    out === primaryBars &&
    olderAlias.length &&
    primaryBars.length &&
    startsLate(primaryBars)
  ) {
    out = stitchOlderBars(olderAlias, primaryBars);
  }

  // App-wide: Yahoo stub / missing SME history → Groww daily candles.
  if (interval === "1d" && (out.length < enough || !barsAreFresh(out))) {
    const groww = await fetchGrowwDailyBars(
      ticker,
      market,
      Math.max(120, Math.round(yearsBack * 365)),
    );
    if (groww.length > out.length) out = groww;
  }

  return out;
}

/**
 * Weekly OHLC. Prefer Yahoo 1wk; when thin/missing, rebuild from daily
 * (Yahoo + Groww fallback) so Scan / TQ / BB W work for SME stubs.
 */
export async function fetchWeeklyBars(
  ticker: string,
  market?: string | null,
  yearsBack = 2,
): Promise<Bar[]> {
  const weeklyEnough = 50;
  let weekly = await fetchBarsWithCandidates(ticker, market, "1wk", yearsBack);

  let daily: Bar[] = [];
  try {
    if (weekly.length < weeklyEnough) {
      daily = await fetchDailyBars(ticker, market, yearsBack);
    } else {
      daily = await fetchRecentDailyBars(ticker, market, 40);
    }
  } catch {
    daily = [];
  }

  if (weekly.length < weeklyEnough) {
    const fromDaily = weeklyBarsFromDaily(daily);
    if (fromDaily.length > weekly.length) weekly = fromDaily;
  } else if (daily.length >= 10) {
    weekly = mergeWeeklyTipFromDaily(weekly, daily, 3);
  }

  return weekly;
}

/** Recent daily bars (tip-week refresh / short lookbacks). */
async function fetchRecentDailyBars(
  ticker: string,
  market: string | null | undefined,
  daysBack: number,
): Promise<Bar[]> {
  // Reuse the app-wide daily path (Yahoo aliases + Groww when thin).
  const years = Math.max(1, Math.ceil(daysBack / 365));
  const bars = await fetchDailyBars(ticker, market, years);
  if (bars.length <= daysBack + 5) return bars;
  const cut = periodStartDays(daysBack);
  return bars.filter((b) => b.date.slice(0, 10) >= cut);
}

/**
 * Monthly OHLC. Prefer Yahoo 1mo; when thin/missing, rebuild from daily
 * (Yahoo + Groww) so BB M / RSI paths work for SME stubs.
 */
export async function fetchMonthlyBars(
  ticker: string,
  market?: string | null,
  yearsBack = 5,
): Promise<Bar[]> {
  const monthlyEnough = 16;
  let monthly = await fetchBarsWithCandidates(ticker, market, "1mo", yearsBack);
  if (monthly.length >= monthlyEnough) return monthly;

  const daily = await fetchDailyBars(ticker, market, yearsBack);
  const built = monthlyBarsFromDaily(daily);
  if (built.length > monthly.length) return built;
  return monthly.length ? monthly : built;
}

/**
 * Build month-end OHLC from daily bars when Yahoo `1mo` is a stub (common on SME).
 */
export function monthlyBarsFromDaily(daily: Bar[]): Bar[] {
  if (daily.length < 20) return [];
  const byMonth = new Map<string, Bar[]>();
  for (const b of daily) {
    const key = b.date.slice(0, 7);
    const arr = byMonth.get(key);
    if (arr) arr.push(b);
    else byMonth.set(key, [b]);
  }
  const months = [...byMonth.keys()].sort();
  const out: Bar[] = [];
  for (const key of months) {
    const bars = byMonth.get(key)!;
    if (!bars.length) continue;
    const first = bars[0]!;
    const last = bars[bars.length - 1]!;
    let high = first.high;
    let low = first.low;
    let volume = 0;
    for (const b of bars) {
      if (b.high > high) high = b.high;
      if (b.low < low) low = b.low;
      volume += b.volume || 0;
    }
    out.push({
      date: last.date.slice(0, 10),
      open: first.open,
      high,
      low,
      close: last.close,
      volume,
    });
  }
  return normalizeMonthlyBars(out);
}

/** Monthly bars with daily fallback only when Yahoo monthly is a short stub. */
export async function fetchMonthlyBarsForRsi(
  ticker: string,
  market?: string | null,
  yearsBack = 5,
  minBars = 16,
): Promise<Bar[]> {
  // fetchMonthlyBars already rebuilds from Groww-backed daily when thin.
  const monthly = await fetchMonthlyBars(ticker, market, yearsBack);
  if (monthly.length >= minBars) return monthly;
  if (monthly.length === 0) {
    const daily = await fetchDailyBars(ticker, market, Math.min(yearsBack, 3));
    return monthlyBarsFromDaily(daily);
  }
  const daily = await fetchDailyBars(ticker, market, Math.min(yearsBack, 3));
  const built = monthlyBarsFromDaily(daily);
  return built.length >= monthly.length ? built : monthly;
}

/** Daily OHLC — Yahoo board aliases, then Groww when history is thin (app-wide). */
/** One-session close ratios no Indian exchange circuit allows (max ±20%). */
const SPLIT_DROP = 0.45;
const SPLIT_JUMP = 2.2;

/**
 * Yahoo sometimes leaves Indian splits / bonuses unadjusted (BHAGYANGR fell
 * to 9% of the prior close on 2026-10-08), which corrupts momentum, MAs and
 * the 52-week range. A one-day move beyond any circuit is a corporate action:
 * back-adjust every earlier bar (prices × factor, volume ÷ factor).
 */
export function adjustSplitJumps(bars: Bar[]): Bar[] {
  if (bars.length < 2) return bars;
  let out: Bar[] | null = null;
  for (let i = bars.length - 1; i >= 1; i -= 1) {
    const src = out ?? bars;
    const prev = src[i - 1]!.close;
    const cur = src[i]!.close;
    if (!(prev > 0) || !(cur > 0)) continue;
    const ratio = cur / prev;
    if (ratio >= SPLIT_DROP && ratio <= SPLIT_JUMP) continue;
    // Prefer the session open (first post-action print) for the factor.
    const open = src[i]!.open;
    const factor = open > 0 && open / prev < SPLIT_DROP === ratio < SPLIT_DROP ? open / prev : ratio;
    out = out ?? bars.map((b) => ({ ...b }));
    for (let j = 0; j < i; j += 1) {
      const b = out[j]!;
      b.open *= factor;
      b.high *= factor;
      b.low *= factor;
      b.close *= factor;
      b.volume = factor > 0 ? b.volume / factor : b.volume;
    }
  }
  return out ?? bars;
}

export async function fetchDailyBars(
  ticker: string,
  market?: string | null,
  yearsBack = 1,
): Promise<Bar[]> {
  return adjustSplitJumps(
    await fetchBarsWithCandidates(ticker, market, "1d", yearsBack),
  );
}

let niftyCache: { at: number; bars: Bar[] } | null = null;
let niftyDailyCache: { at: number; years: number; bars: Bar[] } | null = null;
let nifty500DailyCache: { at: number; years: number; bars: Bar[] } | null = null;
const NIFTY_CACHE_MS = 60 * 60 * 1000;
const NIFTY_MIN_WEEKLY = 52;
/** Disk calendar for Price Action (and other Nifty 500 day lists) when Yahoo is down/offline. */
const NIFTY_500_DAILY_DISK = path.join(DATA_DIR, "nifty500-daily-cache.json");
let nifty500DiskRefresh: Promise<void> | null = null;

type Nifty500DiskCache = { at: number; years: number; bars: Bar[] };

function readNifty500DailyDisk(): Nifty500DiskCache | null {
  try {
    if (!fs.existsSync(NIFTY_500_DAILY_DISK)) return null;
    const raw = JSON.parse(fs.readFileSync(NIFTY_500_DAILY_DISK, "utf8")) as {
      at?: number;
      years?: number;
      bars?: Bar[];
    };
    const bars = Array.isArray(raw.bars) ? raw.bars : [];
    if (bars.length < 40) return null;
    const years = Number(raw.years) || 2;
    const at = Number(raw.at) || 0;
    return { at, years, bars };
  } catch {
    return null;
  }
}

function writeNifty500DailyDisk(entry: Nifty500DiskCache): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      NIFTY_500_DAILY_DISK,
      JSON.stringify({
        at: entry.at,
        years: entry.years,
        bars: entry.bars,
      }),
    );
  } catch {
    /* disk full / read-only */
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function chartQuotesToBars(
  quotes: Array<{
    date?: Date;
    open?: number | null;
    high?: number | null;
    low?: number | null;
    close?: number | null;
    volume?: number | null;
  }>,
): Bar[] {
  return (quotes ?? [])
    .filter(
      (q) =>
        q.date &&
        q.close != null &&
        q.high != null &&
        q.low != null &&
        q.open != null,
    )
    .map((q) => ({
      date: toDateStr(new Date(q.date!)),
      open: Number(q.open),
      high: Number(q.high),
      low: Number(q.low),
      close: Number(q.close),
      volume: Number(q.volume ?? 0),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchIndexWeeklyOnce(
  symbol: string,
  yearsBack: number,
): Promise<Bar[]> {
  const chart = await yfChart(
    symbol,
    {
      period1: periodStart(yearsBack),
      interval: "1wk",
    },
    YF_INDEX_MS,
  );
  let weekly = normalizeWeeklyBars(chartQuotesToBars(chart.quotes ?? []));
  try {
    const dailyChart = await yfChart(
      symbol,
      {
        period1: periodStartDays(120),
        interval: "1d",
      },
      YF_INDEX_MS,
    );
    const daily = chartQuotesToBars(dailyChart.quotes ?? []);
    if (daily.length >= 10) {
      weekly = mergeWeeklyTipFromDaily(weekly, daily, 3);
    }
  } catch {
    /* keep weekly */
  }
  return weekly;
}

/**
 * Nifty weekly for TQ RS — retries, shorter periods, ETF proxy.
 * Scan fetches live; in-process memory cache only (no disk JSON).
 */
export async function fetchNiftyWeeklyBars(): Promise<Bar[]> {
  const now = Date.now();
  if (
    niftyCache &&
    niftyCache.bars.length >= NIFTY_MIN_WEEKLY &&
    now - niftyCache.at < NIFTY_CACHE_MS
  ) {
    return niftyCache.bars;
  }

  for (const yearsBack of [3, 2]) {
    for (const symbol of NIFTY_WEEKLY_SYMBOLS) {
      try {
        const cleaned = await fetchIndexWeeklyOnce(symbol, yearsBack);
        if (cleaned.length >= NIFTY_MIN_WEEKLY) {
          niftyCache = { at: now, bars: cleaned };
          return cleaned;
        }
      } catch {
        /* try next symbol / period */
      }
    }
  }

  try {
    const groww = await fetchGrowwDailyBars("NIFTYBEES", "NSE", 900);
    const weekly = weeklyBarsFromDaily(groww);
    if (weekly.length >= NIFTY_MIN_WEEKLY) {
      niftyCache = { at: now, bars: weekly };
      return weekly;
    }
  } catch {
    /* stale cache next */
  }

  if (niftyCache && niftyCache.bars.length >= NIFTY_MIN_WEEKLY) {
    return niftyCache.bars;
  }

  return [];
}

export async function fetchNiftyDailyBars(yearsBack = 2): Promise<Bar[]> {
  const years = Math.max(1, Math.min(8, yearsBack));
  const now = Date.now();
  if (
    niftyDailyCache &&
    niftyDailyCache.years >= years &&
    niftyDailyCache.bars.length >= 40 &&
    now - niftyDailyCache.at < NIFTY_CACHE_MS
  ) {
    return niftyDailyCache.bars;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    for (const y of [years, Math.max(1, years - 1)]) {
      for (const symbol of NIFTY_DAILY_SYMBOLS) {
        try {
          const chart = await yfChart(symbol, {
            period1: periodStart(y),
            interval: "1d",
          });
          const bars = chartQuotesToBars(chart.quotes ?? []);
          if (bars.length >= 40) {
            niftyDailyCache = { at: now, years: y, bars };
            return bars;
          }
        } catch {
          /* try next */
        }
      }
    }
    await sleep(300 + attempt * 400);
  }
  return [];
}

/**
 * Yahoo leaves the latest session's close blank (open/high/low present) until
 * its next update, for indices as for stocks; the chart's meta price for that
 * same day is the close. Without it the Nifty 500 stopped a day behind the
 * stocks (2026-12-09 blank), and Sector Trend's period end with it.
 */
function withLatestClose(
  chart: { meta?: { regularMarketPrice?: number; regularMarketTime?: Date | number | string }; quotes?: Array<{ date?: Date; open?: number | null; high?: number | null; low?: number | null; close?: number | null; volume?: number | null }> },
  bars: Bar[],
): Bar[] {
  const q = chart.quotes?.[chart.quotes.length - 1];
  const px = chart.meta?.regularMarketPrice;
  const t = chart.meta?.regularMarketTime;
  if (!q?.date || q.close != null || px == null || !(px > 0) || t == null) return bars;
  const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const metaDate = t instanceof Date ? t : new Date(typeof t === "number" ? t * 1000 : t);
  const day = istDay(new Date(q.date));
  if (!Number.isFinite(metaDate.getTime()) || istDay(metaDate) !== day) return bars;
  if (bars.length && bars[bars.length - 1]!.date >= day) return bars;
  return [
    ...bars,
    {
      date: day,
      open: q.open ?? px,
      high: Math.max(q.high ?? px, px),
      low: Math.min(q.low ?? px, px),
      close: px,
      volume: q.volume ?? 0,
    },
  ];
}

async function refreshNifty500DailyBars(years: number): Promise<Bar[]> {
  const now = Date.now();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    for (const y of [years, Math.max(1, years - 1)]) {
      for (const symbol of NIFTY_500_DAILY_SYMBOLS) {
        try {
          const chart = await yfChart(symbol, {
            period1: periodStart(y),
            interval: "1d",
          });
          const bars = withLatestClose(chart as Parameters<typeof withLatestClose>[0], chartQuotesToBars(chart.quotes ?? []));
          if (bars.length >= 40) {
            const entry = { at: now, years: y, bars };
            nifty500DailyCache = entry;
            writeNifty500DailyDisk(entry);
            return bars;
          }
        } catch {
          /* try next */
        }
      }
    }
    await sleep(300 + attempt * 400);
  }
  return [];
}

export async function fetchNifty500DailyBars(yearsBack = 2): Promise<Bar[]> {
  const years = Math.max(1, Math.min(8, yearsBack));
  const now = Date.now();
  if (
    nifty500DailyCache &&
    nifty500DailyCache.years >= years &&
    nifty500DailyCache.bars.length >= 40 &&
    now - nifty500DailyCache.at < NIFTY_CACHE_MS
  ) {
    return nifty500DailyCache.bars;
  }

  const disk = readNifty500DailyDisk();
  if (disk && disk.years >= years && disk.bars.length >= 40) {
    nifty500DailyCache = disk;
    // Serve disk immediately (offline / fast path); refresh Yahoo in the background.
    if (!nifty500DiskRefresh) {
      nifty500DiskRefresh = refreshNifty500DailyBars(years)
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => {
          nifty500DiskRefresh = null;
        });
    }
    return disk.bars;
  }

  const fresh = await refreshNifty500DailyBars(years);
  if (fresh.length >= 40) return fresh;

  // Yahoo down / rate-limited: last good copy beats no benchmark at all
  // (callers would otherwise compute returns from an empty date window).
  if (nifty500DailyCache && nifty500DailyCache.bars.length >= 40) {
    return nifty500DailyCache.bars;
  }
  if (disk && disk.bars.length >= 40) return disk.bars;
  return [];
}

export function isSkippableSymbol(ticker: string): boolean {
  const sym = (ticker || "").trim().toUpperCase();
  if (!sym || sym.length < 2) return true;
  if (sym.includes("-RE") || sym.endsWith("-W")) return true;
  if (sym.startsWith("0P")) return true;
  // Partly-paid / rights stubs (e.g. APLABPP) — not full equity.
  if (/(?:-PP|PP)$/.test(sym)) return true;
  return false;
}
