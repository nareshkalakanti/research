/**
 * Price tape for watchlist expand: SMA 20/50/100/200, 52-week range, PE, CAGR.
 * All figures from Yahoo daily bars / quote — no issuer hardcoding.
 */
import { fetchDailyBars, fetchNifty500DailyBars, fetchNiftyDailyBars, fetchWeeklyBars } from "./ohlc";
import { rollingMean, type Bar } from "./indicators";
import { cwaSigmaTrades, type CwaOpen, type CwaSell } from "./cwa-sigma";
import { tqChart } from "./signals";
import { yfSymbolCandidates } from "./yfinance";
import YahooFinance from "yahoo-finance2";
import { computeReturnsPct, usableAnnounceResultDate } from "./result-dates";
import { loadQuarterMetricsMap } from "./quarter-metrics-cache";
import { crossedAbove200DmaFromCloses } from "./dma200-cross";

const yf = new YahooFinance({
  suppressNotices: ["yahooSurvey"],
  validation: { logErrors: false, logOptionsErrors: false },
});

export type QuoteTapeMa = {
  period: 20 | 50 | 100 | 200;
  value: number | null;
  above: boolean | null;
};

export type QuoteTape = {
  price: number | null;
  prev_close: number | null;
  pe: number | null;
  cagr_pct: number | null;
  cagr_years: number | null;
  week52_low: number | null;
  week52_high: number | null;
  dma200: number | null;
  breakout20: number | null;
  dma200_alert: "below_200_breakout" | null;
  /** Fresh daily close ≥1% above 200 DMA after 5 closes below (dma200-cross). */
  crossed_above_200dma: boolean;
  /** 200-week SMA — only when loaded with `{ weekly: true }`. */
  wma200?: number | null;
  /** Weekly close ≥1% above 200-week SMA after 2 weekly closes below. */
  crossed_above_200wma?: boolean;
  mas: QuoteTapeMa[];
  returns_pct: number | null;
  result_date: string | null;
  /**
   * Last ~1Y daily closes + SMA 50/200 for Napkin mini-chart.
   * Only when loadQuoteTape(..., { chart: true }).
   */
  chart?: {
    close: number[];
    ma50: Array<number | null>;
    ma200: Array<number | null>;
  };
  /**
   * Dated daily closes (up to ~5Y+) for Napkin period chart.
   * Only when loadQuoteTape(..., { series: true }).
   */
  series?: Array<{ date: string; close: number; open?: number; high?: number; low?: number }>;
  /** Nifty 500 daily closes for the Napkin RS panel. Only with { series: true }. */
  bench?: Array<{ date: string; close: number }>;
  /**
   * CWA 2 Sigma weekly trades (Monday week keys). Only with { series: true }.
   */
  cwa?: { buys: string[]; sells: CwaSell[]; open: CwaOpen | null };
  /**
   * Weeks TradingView's TQ : W52 line turns green (Monday week keys, vs NSE:NIFTY).
   * Only with { series: true }.
   */
  tq?: string[];
  /** TQ : W52 pane: weekly 52-week RS vs NIFTY and its colour. Only with { series: true }. */
  tqLine?: Array<{ date: string; v: number; z: "green" | "yellow" | "red" }>;
};

/** Monday (UTC) of the week a YYYY-MM-DD date falls in. */
function mondayKey(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** Daily bars → weekly OHLC, labelled by the week's Monday. */
function dailyToWeekly(bars: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    if (!b.date || !Number.isFinite(b.close) || b.close <= 0) continue;
    const key = mondayKey(b.date);
    const hi = b.high > 0 ? b.high : b.close;
    const lo = b.low > 0 ? b.low : b.close;
    const cur = out[out.length - 1];
    if (cur && cur.date === key) {
      cur.high = Math.max(cur.high, hi);
      cur.low = Math.min(cur.low, lo);
      cur.close = b.close;
      cur.volume += Number.isFinite(b.volume) ? b.volume : 0;
    } else {
      out.push({
        date: key,
        open: b.open > 0 ? b.open : b.close,
        high: hi,
        low: lo,
        close: b.close,
        volume: Number.isFinite(b.volume) ? b.volume : 0,
      });
    }
  }
  return out;
}

function lastMean(closes: number[], period: number): number | null {
  if (closes.length < period) return null;
  const series = rollingMean(closes, period);
  const v = series[series.length - 1];
  return v != null && Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

function round2(n: number | null | undefined): number | null {
  if (n == null || !Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

async function quoteLiveBits(
  ticker: string,
  market: string | null | undefined,
): Promise<{
  price: number | null;
  pe: number | null;
  low: number | null;
  high: number | null;
}> {
  const out = {
    price: null as number | null,
    pe: null as number | null,
    low: null as number | null,
    high: null as number | null,
  };
  for (const sym of yfSymbolCandidates(ticker, market).slice(0, 2)) {
    try {
      const q = await yf.quote(sym);
      const price = num((q as { regularMarketPrice?: unknown }).regularMarketPrice);
      const pe =
        num((q as { trailingPE?: unknown }).trailingPE) ??
        num((q as { trailingPe?: unknown }).trailingPe);
      const low = num((q as { fiftyTwoWeekLow?: unknown }).fiftyTwoWeekLow);
      const high = num((q as { fiftyTwoWeekHigh?: unknown }).fiftyTwoWeekHigh);
      // Prefer the first symbol that has a live last price.
      if (out.price == null && price != null && price > 0) out.price = round2(price);
      if (pe != null && pe > 0) out.pe = round2(pe);
      if (low != null) out.low = round2(low);
      if (high != null) out.high = round2(high);
      if (out.price != null) return out;
    } catch {
      /* next symbol */
    }
  }
  return out;
}

export async function loadQuoteTape(
  ticker: string,
  market?: string | null,
  opts?: { weekly?: boolean; chart?: boolean; series?: boolean },
): Promise<QuoteTape> {
  const empty: QuoteTape = {
    price: null,
    prev_close: null,
    pe: null,
    cagr_pct: null,
    cagr_years: null,
    week52_low: null,
    week52_high: null,
    dma200: null,
    breakout20: null,
    dma200_alert: null,
    crossed_above_200dma: false,
    mas: [
      { period: 20, value: null, above: null },
      { period: 50, value: null, above: null },
      { period: 100, value: null, above: null },
      { period: 200, value: null, above: null },
    ],
    returns_pct: null,
    result_date: null,
  };
  const t = ticker.trim().toUpperCase();
  if (!t) return empty;

  // Period / 5Y chart needs a longer daily window than the SMA strip.
  const yearsBack = opts?.series ? 6 : opts?.chart ? 4 : 4;
  const [bars, quote, weeklyBars, benchBars, nifty50] = await Promise.all([
    fetchDailyBars(t, market, yearsBack),
    quoteLiveBits(t, market),
    // 200 weeks ≈ 3.9 years — fetch 5 for the prior-week checks.
    opts?.weekly
      ? fetchWeeklyBars(t, market, 5).catch(() => [])
      : Promise.resolve([]),
    opts?.series ? fetchNifty500DailyBars(6).catch(() => []) : Promise.resolve([]),
    // TQ : W52 compares against NSE:NIFTY (Nifty 50).
    opts?.series ? fetchNiftyDailyBars(6).catch(() => []) : Promise.resolve([]),
  ]);
  const closes = bars.map((b) => b.close).filter((c) => Number.isFinite(c));
  const lastClose = closes.length ? round2(closes[closes.length - 1]!) : null;
  // Live last trade — not last daily bar (bars lag the session).
  const price = quote.price ?? lastClose;
  const prev_close =
    closes.length > 1
      ? round2(closes[closes.length - 2]!)
      : lastClose != null && price != null && lastClose !== price
        ? lastClose
        : null;

  const mas: QuoteTapeMa[] = ([20, 50, 100, 200] as const).map((period) => {
    const value = lastMean(closes, period);
    return {
      period,
      value,
      above: price != null && value != null ? price >= value : null,
    };
  });
  const dma200 = mas.find((m) => m.period === 200)?.value ?? null;
  const breakout20 =
    bars.length > 1
      ? round2(Math.max(...bars.slice(-21, -1).map((b) => b.high)))
      : null;
  const dma200_alert =
    price != null &&
    dma200 != null &&
    breakout20 != null &&
    price < dma200 &&
    price > breakout20 &&
    prev_close != null &&
    prev_close <= breakout20
      ? "below_200_breakout"
      : null;
  const crossed_above_200dma = crossedAbove200DmaFromCloses(closes);
  const wCloses = weeklyBars
    .map((b) => b.close)
    .filter((c) => Number.isFinite(c));
  const wma200 = opts?.weekly ? lastMean(wCloses, 200) : null;
  // Weekly bars move slowly — 2 prior weeks below is a real base, not noise.
  const crossed_above_200wma = opts?.weekly
    ? crossedAbove200DmaFromCloses(wCloses, { minDaysBelow: 2 })
    : undefined;

  let week52_low = quote.low;
  let week52_high = quote.high;
  const yearBars = bars.slice(-252);
  if (yearBars.length >= 40) {
    const lows = yearBars.map((b) => b.low);
    const highs = yearBars.map((b) => b.high);
    const lo = Math.min(...lows);
    const hi = Math.max(...highs);
    if (week52_low == null) week52_low = round2(lo);
    if (week52_high == null) week52_high = round2(hi);
  }

  let cagr_pct: number | null = null;
  let cagr_years: number | null = null;
  if (bars.length >= 400) {
    const first = bars[0]!.close;
    const last = price ?? bars[bars.length - 1]!.close;
    const years =
      (Date.parse(bars[bars.length - 1]!.date) - Date.parse(bars[0]!.date)) /
      (365.25 * 24 * 3600 * 1000);
    if (first > 0 && last > 0 && years >= 2) {
      cagr_years = Math.round(years * 10) / 10;
      cagr_pct =
        Math.round((Math.pow(last / first, 1 / years) - 1) * 1000) / 10;
    }
  }

  let result_date: string | null = null;
  try {
    result_date = usableAnnounceResultDate(
      loadQuarterMetricsMap().get(t)?.result_date,
    );
  } catch {
    result_date = null;
  }
  const returns_pct = computeReturnsPct(
    bars.map((b) => ({ date: b.date, close: b.close })),
    result_date,
    price,
  );

  // ~252 trading days for the Napkin About chart. New listings may have <40
  // sessions — still draw the close line; SMA 50/200 stay null until enough bars.
  let chart: QuoteTape["chart"];
  if (opts?.chart && closes.length >= 2) {
    const window = Math.min(closes.length, 252 + 200);
    const slice = closes.slice(-window);
    const ma50Full = rollingMean(slice, 50);
    const ma200Full = rollingMean(slice, 200);
    const show = Math.min(slice.length, 252);
    const start = slice.length - show;
    const close = slice.slice(start).map((c) => round2(c)!);
    const ma50 = ma50Full.slice(start).map((v) => (v != null ? round2(v) : null));
    const ma200 = ma200Full.slice(start).map((v) => (v != null ? round2(v) : null));
    chart = { close, ma50, ma200 };
  }

  let series: QuoteTape["series"];
  if (opts?.series && bars.length >= 2) {
    series = bars
      .map((b) => {
        const close = round2(b.close);
        const date = (b.date || "").slice(0, 10);
        if (close == null || !date) return null;
        // Open/high/low for the Napkin candle chart (left out when the source has none).
        const open = round2(b.open);
        const high = round2(b.high);
        const low = round2(b.low);
        return {
          date,
          close,
          ...(open != null && open > 0 ? { open } : {}),
          ...(high != null && high > 0 ? { high } : {}),
          ...(low != null && low > 0 ? { low } : {}),
        };
      })
      .filter((p): p is NonNullable<QuoteTape["series"]>[number] => !!p);
    // Tip the last bar with live last trade so Napkin charts move with the session.
    if (series.length && price != null && Number.isFinite(price) && price > 0) {
      const tip = series[series.length - 1]!;
      if (tip.close !== price) {
        series = [
          ...series.slice(0, -1),
          {
            ...tip,
            close: price,
            ...(tip.high != null ? { high: Math.max(tip.high, price) } : {}),
            ...(tip.low != null ? { low: Math.min(tip.low, price) } : {}),
          },
        ];
      }
    }
  }

  if (chart && price != null && Number.isFinite(price) && price > 0 && chart.close.length) {
    const tip = chart.close[chart.close.length - 1]!;
    if (tip !== price) {
      chart = {
        ...chart,
        close: [...chart.close.slice(0, -1), price],
      };
    }
  }

  return {
    price,
    prev_close,
    pe: quote.pe,
    cagr_pct,
    cagr_years,
    week52_low,
    week52_high,
    dma200,
    breakout20,
    dma200_alert,
    crossed_above_200dma,
    ...(opts?.weekly
      ? {
          wma200: wma200 != null ? round2(wma200) : null,
          crossed_above_200wma,
        }
      : {}),
    mas,
    returns_pct,
    result_date,
    ...(chart ? { chart } : {}),
    ...(series ? { series } : {}),
    // Weekly from the daily series (live tip included) so arrows match the candles.
    ...(series ? { cwa: cwaSigmaTrades(dailyToWeekly(series.map((p) => ({
      date: p.date,
      open: p.open ?? p.close,
      high: p.high ?? p.close,
      low: p.low ?? p.close,
      close: p.close,
      volume: 0,
    })))) } : {}),
    ...(series && nifty50.length >= 60
      ? (() => {
          const volBy = new Map(bars.map((b) => [(b.date || "").slice(0, 10), b.volume]));
          const wk = dailyToWeekly(
            series.map((p) => ({
              date: p.date,
              open: p.open ?? p.close,
              high: p.high ?? p.close,
              low: p.low ?? p.close,
              close: p.close,
              volume: volBy.get(p.date) ?? 0,
            })),
          );
          const t = tqChart(wk, dailyToWeekly(nifty50));
          return { tq: t.starts, tqLine: t.line };
        })()
      : {}),
    ...(series && benchBars.length >= 60
      ? {
          bench: benchBars
            .map((b) => ({ date: (b.date || "").slice(0, 10), close: round2(b.close) }))
            .filter((b): b is { date: string; close: number } => !!b.date && b.close != null && b.close > 0),
        }
      : {}),
  };
}
