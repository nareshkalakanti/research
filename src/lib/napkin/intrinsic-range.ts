import { cachedAnnualPlBs, fetchScreenerPlAndBs } from "@/lib/screener-annual";
import { toYfinanceSymbol } from "@/lib/yfinance";

/**
 * Min / max intrinsic value (README-filters.md › "A model for min and max intrinsic value").
 *
 *   B   = book value per share from the last results published (March figures count from June)
 *   P/B = month-end close ÷ the B known that month
 *   min = lowest  P/B of the previous 60 months × current B
 *   max = highest P/B of the previous 60 months × current B
 *   position = (P/B now − lowest) ÷ (highest − lowest)
 *
 * Prices are Yahoo monthly closes (split-adjusted); book value per share is Screener's
 * book value ÷ (PAT ÷ EPS), whose EPS Screener restates for splits and bonuses.
 */

export const WINDOW_MONTHS = 60;
/** Fewer months than this and no line is drawn. */
const MIN_MONTHS = 24;
/** Price history asked of Yahoo. A first bar well after its start means the stock listed since. */
const HISTORY_YEARS = 11;

export type IntrinsicMonth = {
  ym: string;
  close: number;
  /** Book value per share known that month. */
  b: number | null;
  pb: number | null;
  /** The lines in force that month (from the 60 months before it). */
  min: number | null;
  max: number | null;
  /** Months of history behind the lines. */
  n: number;
  /** The 5-year window behind the lines (first and last month, YYYY-MM). */
  from: string | null;
  to: string | null;
  /** The months that set the lowest and highest P/B in that window. */
  lo: { pb: number; ym: string } | null;
  hi: { pb: number; ym: string } | null;
};

export type IntrinsicRange = {
  ok: true;
  ticker: string;
  symbol: string;
  /**
   * Listing month (YYYY-MM) when the stock listed inside the price history. P/B is then only
   * counted from the first results for a year ending after listing: before that, book value
   * is the pre-IPO figure and P/B is far too high.
   */
  listed: string | null;
  months: IntrinsicMonth[];
  now: {
    price: number;
    ym: string;
    b: number;
    pb: number;
    lo: { pb: number; ym: string };
    hi: { pb: number; ym: string };
    min: number;
    max: number;
    /** 0 = on the min line, 1 = on the max line. */
    pos: number;
    n: number;
    from: string;
    to: string;
    /** Results the current B comes from (YYYY-MM-DD). */
    bFrom: string;
  } | null;
};

type Bar = { ym: string; close: number };

async function yahooMonthly(symbol: string): Promise<Bar[]> {
  const p2 = Math.floor(Date.now() / 1000);
  const p1 = p2 - HISTORY_YEARS * 366 * 86_400;
  for (const host of ["query1", "query2"]) {
    try {
      const res = await fetch(
        `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1mo&period1=${p1}&period2=${p2}`,
        { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(12_000), cache: "no-store" },
      );
      if (!res.ok) continue;
      const j = (await res.json()) as {
        chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ close?: Array<number | null> }> } }> };
      };
      const r = j.chart?.result?.[0];
      const ts = r?.timestamp ?? [];
      const cl = r?.indicators?.quote?.[0]?.close ?? [];
      const byMonth = new Map<string, number>();
      ts.forEach((s, i) => {
        const c = cl[i];
        // IST month of the bar's start.
        if (c != null && Number.isFinite(c) && c > 0) byMonth.set(new Date((s + 19_800) * 1000).toISOString().slice(0, 7), c);
      });
      const bars = [...byMonth].map(([ym, close]) => ({ ym, close })).sort((a, b) => (a.ym < b.ym ? -1 : 1));
      if (bars.length) return bars;
    } catch {
      /* next host */
    }
  }
  return [];
}

/** March year-end → book value per share, from Screener's saved P&L and balance sheet. */
function bookPerShare(ticker: string): Array<{ date: string; b: number }> {
  const { pl, bs } = cachedAnnualPlBs(ticker);
  if (!pl || !bs) return [];
  const out: Array<{ date: string; b: number }> = [];
  pl.dates.forEach((d, i) => {
    const pat = pl.pat[i];
    const eps = pl.eps?.[i];
    const bi = bs.dates.indexOf(d);
    const book = bi >= 0 ? bs.book_value[bi] : null;
    if (pat == null || eps == null || book == null || !eps || !pat) return;
    const shares = pat / eps;
    if (!(shares > 0) || !(book > 0)) return;
    out.push({ date: d, b: book / shares });
  });
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** Results for a year-end count from the third month after it (March figures from June). */
function knownFrom(date: string): string {
  const y = +date.slice(0, 4);
  const m = +date.slice(5, 7) + 3;
  return m > 12 ? `${y + 1}-${String(m - 12).padStart(2, "0")}` : `${y}-${String(m).padStart(2, "0")}`;
}

export function buildIntrinsicRange(
  ticker: string,
  symbol: string,
  bars: Bar[],
  book: Array<{ date: string; b: number }>,
  listed: string | null,
): IntrinsicRange {
  const steps = book.map((x) => ({ from: knownFrom(x.date), b: x.b, date: x.date }));
  const bAt = (ym: string) => {
    let hit: (typeof steps)[number] | null = null;
    for (const s of steps) if (s.from <= ym) hit = s;
    return hit;
  };
  const rows = bars.map((bar) => {
    const s = bAt(bar.ym);
    // Pre-listing book value (year-end before the listing month) gives no usable P/B.
    const usable = s != null && (!listed || s.date.slice(0, 7) >= listed);
    return { ...bar, b: usable ? s.b : null, pb: usable ? bar.close / s.b : null };
  });
  const months: IntrinsicMonth[] = rows.map((r, i) => {
    const prior = rows.slice(Math.max(0, i - WINDOW_MONTHS), i).filter((x) => x.pb != null);
    const base = { ym: r.ym, close: r.close, b: r.b, pb: r.pb, n: prior.length, from: prior[0]?.ym ?? null, to: prior.at(-1)?.ym ?? null };
    if (prior.length < MIN_MONTHS || r.b == null) return { ...base, min: null, max: null, lo: null, hi: null };
    const lo = prior.reduce((a, x) => (x.pb! < a.pb! ? x : a));
    const hi = prior.reduce((a, x) => (x.pb! > a.pb! ? x : a));
    return {
      ...base,
      min: lo.pb! * r.b,
      max: hi.pb! * r.b,
      lo: { pb: lo.pb!, ym: lo.ym },
      hi: { pb: hi.pb!, ym: hi.ym },
    };
  });
  const last = rows.at(-1);
  let now: IntrinsicRange["now"] = null;
  if (last && last.b != null && last.pb != null) {
    const prior = rows.slice(Math.max(0, rows.length - 1 - WINDOW_MONTHS), rows.length - 1).filter((x) => x.pb != null);
    if (prior.length >= MIN_MONTHS) {
      const lo = prior.reduce((a, x) => (x.pb! < a.pb! ? x : a));
      const hi = prior.reduce((a, x) => (x.pb! > a.pb! ? x : a));
      now = {
        price: last.close,
        ym: last.ym,
        b: last.b,
        pb: last.pb,
        lo: { pb: lo.pb!, ym: lo.ym },
        hi: { pb: hi.pb!, ym: hi.ym },
        min: lo.pb! * last.b,
        max: hi.pb! * last.b,
        pos: hi.pb! > lo.pb! ? (last.pb - lo.pb!) / (hi.pb! - lo.pb!) : 0,
        n: prior.length,
        from: prior[0]!.ym,
        to: prior.at(-1)!.ym,
        bFrom: bAt(last.ym)!.date,
      };
    }
  }
  return { ok: true, ticker, symbol, listed, months, now };
}

const cache = new Map<string, { at: number; v: IntrinsicRange }>();
const TTL_MS = 30 * 60_000;

export async function intrinsicRange(ticker: string, exchange: string | null): Promise<IntrinsicRange | { ok: false; error: string }> {
  const key = `${ticker}|${exchange ?? ""}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v;

  let book = bookPerShare(ticker);
  if (book.length < 2) {
    try {
      await fetchScreenerPlAndBs(ticker);
    } catch {
      /* Screener paused or blocked: report below */
    }
    book = bookPerShare(ticker);
  }
  if (book.length < 2) return { ok: false, error: "No yearly book value from Screener" };

  let symbol = toYfinanceSymbol(ticker, exchange);
  let bars = symbol ? await yahooMonthly(symbol) : [];
  // NSE SME symbols are often missing on Yahoo; the BSE listing is a fallback only for those.
  if (!bars.length && /SME/i.test(exchange ?? "")) {
    symbol = toYfinanceSymbol(ticker, "BSE");
    bars = await yahooMonthly(symbol);
  }
  if (!bars.length) return { ok: false, error: "No monthly price history on Yahoo" };

  // Listed inside the history: the first bar comes more than 3 months after the start asked for.
  const start = new Date(Date.now() - HISTORY_YEARS * 366 * 86_400_000);
  start.setUTCMonth(start.getUTCMonth() + 3);
  const startYm = start.toISOString().slice(0, 7);
  // A short NSE history may only mean the stock moved to NSE late (e.g. Rubfila: BSE for
  // decades, NSE from Aug 2024). Its BSE prices then reach further back: use those.
  if (bars[0]!.ym > startYm && symbol.endsWith(".NS")) {
    const bse = toYfinanceSymbol(ticker, "BSE");
    const older = bse && bse !== symbol ? await yahooMonthly(bse) : [];
    if (older.length && older[0]!.ym < bars[0]!.ym) {
      symbol = bse;
      bars = older;
    }
  }
  const listed = bars[0]!.ym > startYm ? bars[0]!.ym : null;
  const v = buildIntrinsicRange(ticker, symbol, bars, book, listed);
  cache.set(key, { at: Date.now(), v });
  if (cache.size > 60) cache.delete(cache.keys().next().value!);
  return v;
}
