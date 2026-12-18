import { cachedAnnualCf, cachedAnnualPlBs, fetchScreenerAnnualCf, fetchScreenerPlAndBs } from "@/lib/screener-annual";
import { loadCachedQuartersSeries } from "@/lib/screener-quarters";
import { fetchScreenerTopRatios } from "@/lib/screener-ratios";
import { openSqliteNamed } from "@/lib/sqlite-utils";
import { toYfinanceSymbol, yfSymbolCandidates } from "@/lib/yfinance";
import { earlierExchangeSymbols } from "@/lib/exchange-bars";
import { fetchGrowwDailyBarsOne } from "@/lib/ohlc";
import { industryPbBand, type IndustryPbBand } from "@/lib/napkin/industry-pb-band";

/**
 * Min / max intrinsic value (notes/README-filters.md › "A model for min and max intrinsic value").
 *
 *   B   = book value per share from the last results published (March figures count from June)
 *   P/B = month-end close ÷ the B known that month
 *   min = lowest  P/B of the previous 60 months × current B
 *   max = highest P/B of the previous 60 months × current B
 *   position = (P/B now − lowest) ÷ (highest − lowest)
 *
 * The same lines on P/S (sales per share in place of B) come in `ps`: the method that
 * reproduces the Fiem slide's min ₹130 / max ₹900 (notes/README-filters.md › "Fiem").
 *
 * Prices are Yahoo monthly closes (split-adjusted); book value per share is Screener's
 * book value ÷ (PAT ÷ EPS), whose EPS Screener restates for splits and bonuses.
 */

export const WINDOW_MONTHS = 60;
/** Fewer months than this and no line is drawn. */
const MIN_MONTHS = 24;
/**
 * A stock that listed inside the history gets its median line from listing once it has
 * this many months (min and max still need MIN_MONTHS): Mazagon Dock, listed Oct 2020,
 * was a median-slide buy in Dec 2021 – Mar 2022 with 6–9 months of P/B.
 */
const MED_MIN_MONTHS_LISTED = 6;
/**
 * Months after listing left out of the window (the post-IPO run-up: Route Mobile, listed
 * Sep 2020, traded at P/B 15–18 through 2021 and set a max of ₹6,487 against a ₹429 price
 * in Dec 2026). Only once MIN_MONTHS of later history exist; until then, since listing.
 */
const IPO_SKIP_MONTHS = 24;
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
  /** The first 2 years after listing were left out of this window. */
  ipoSkip?: boolean;
  /** The months that set the lowest and highest P/B in that window. */
  lo: { pb: number; ym: string } | null;
  hi: { pb: number; ym: string } | null;
  /** Median P/B of that window, and × B: below it the stock can be bought comfortably. */
  mid: number | null;
  med: number | null;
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
  /**
   * Screener's own top-ratio Book Value per share (latest balance sheet, possibly a half-year),
   * shown next to ours as a check.
   */
  screener: { bv: number; at: string | null; faceValue: number | null } | null;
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
    /** Median multiple of the window, and × B (the comfortable-buy line). */
    mid: number;
    med: number;
    /** 0 = on the min line, 1 = on the max line. */
    pos: number;
    n: number;
    from: string;
    to: string;
    /** Results the current B comes from (YYYY-MM-DD). */
    bFrom: string;
    /** The first 2 years after listing were left out of the window. */
    ipoSkip: boolean;
    /** year: March results · half: Screener's half-year balance sheet · derived: next March book − Oct–Mar profit. */
    bKind: BookKind;
  } | null;
  /**
   * The same lines on price ÷ sales per share (P/S) in place of P/B: in these, `b` is sales
   * per share and `pb` the P/S. Null without two years of Screener sales.
   */
  ps?: { months: IntrinsicMonth[]; now: IntrinsicRange["now"] } | null;
  /**
   * Too little history for the stock's own P/B lines: the industry's band (median of the
   * peers' 5-year lowest / median / highest P/B) × the stock's book value per share now.
   */
  industry?: (IndustryPbBand & { b: number; price: number; ym: string; min: number; med: number; max: number; pos: number }) | null;
  /** The same on operating cash flow per share (P/CF). Years with negative cash flow have no P/CF. */
  pcf?: { months: IntrinsicMonth[]; now: IntrinsicRange["now"] } | null;
};

type Bar = { ym: string; close: number };
export type BookKind = "year" | "half" | "derived";
type BookPoint = { date: string; b: number; kind: BookKind };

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

/** Today's share count (crore) from the saved market cap ÷ price (fallback when Screener has no face value). */
function sharesFromMcap(ticker: string): number | null {
  try {
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      const r = db
        .prepare(`SELECT price, market_cap_cr FROM stock_metrics WHERE UPPER(ticker) = ? LIMIT 1`)
        .get(ticker) as { price: number | null; market_cap_cr: number | null } | undefined;
      const n = r?.price && r.market_cap_cr ? r.market_cap_cr / r.price : null;
      return n != null && Number.isFinite(n) && n > 0 ? n : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/**
 * March year-end → book value per share, from Screener's saved P&L and balance sheet.
 *
 * Shares each year = PAT ÷ EPS (Screener restates EPS for splits and bonuses, which matches
 * Yahoo's split-adjusted prices). That breaks when PAT includes minority interest but EPS
 * doesn't (Greaves Cotton: FY26 PAT 35 Cr ÷ EPS 4.6 = 7.6 Cr shares, against 23.3 Cr real),
 * or when PAT is near zero and rounded. So PAT ÷ EPS is kept only when it lies between
 * what the year's equity capital implies at today's face value and today's share count
 * (with 15% slack); otherwise the equity-capital figure is used.
 */
function bookPerShare(ticker: string, faceValue: number | null, sme = false): BookPoint[] {
  const { bs } = cachedAnnualPlBs(ticker);
  const { out, now, capNow } = perShare(ticker, faceValue, (date) => {
    const bi = bs ? bs.dates.indexOf(date) : -1;
    return bi >= 0 ? bs!.book_value[bi] : null;
  });
  if (!bs) return [];
  if (sme) out.push(...halfYearBook(ticker, bs, out, now, capNow));
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/**
 * March year-end → a ₹ Cr figure per share (book value or sales), on the share count each
 * year described above bookPerShare.
 */
function perShare(
  ticker: string,
  faceValue: number | null,
  figure: (date: string, i: number) => number | null,
  keepNonPositive = false,
): { out: BookPoint[]; now: number | null; capNow: number | null } {
  const { pl, bs } = cachedAnnualPlBs(ticker);
  if (!pl || !bs) return { out: [], now: null, capNow: null };
  const capNow = [...bs.equity_capital].reverse().find((x): x is number => x != null && x > 0) ?? null;
  // Today's shares: equity capital ÷ Screener's face value, else market cap ÷ price.
  const now = capNow && faceValue && faceValue > 0 ? capNow / faceValue : sharesFromMcap(ticker);
  const out: BookPoint[] = [];
  pl.dates.forEach((d, i) => {
    const bi = bs.dates.indexOf(d);
    const value = figure(d, i);
    if (bi < 0 || value == null || (!keepNonPositive && !(value > 0))) return;
    const pat = pl.pat[i];
    const eps = pl.eps?.[i];
    const fromEps = pat != null && eps != null && eps !== 0 && pat !== 0 ? pat / eps : null;
    const cap = bs.equity_capital[bi];
    // Equity capital ÷ today's face value: right when the face value hasn't changed since.
    const fromCap = now != null && capNow && cap != null && cap > 0 ? now * (cap / capNow) : null;
    let shares: number | null;
    if (fromCap == null) shares = fromEps;
    else if (fromEps == null || !(fromEps > 0)) shares = fromCap;
    else {
      const lo = Math.min(fromCap, now!) * 0.85;
      const hi = Math.max(fromCap, now!) * 1.15;
      shares = fromEps >= lo && fromEps <= hi ? fromEps : fromCap;
    }
    if (shares == null || !(shares > 0)) return;
    out.push({ date: d, b: value / shares, kind: "year" });
  });
  return { out, now, capNow };
}

/**
 * March year-end → sales per share (Screener's yearly sales ÷ the same share count), for the
 * P/S lines (notes/README-filters.md › "Fiem: reverse-engineering the slide"). Yearly
 * figures only, SME included: a half-year's sales is not a year's.
 */
function salesPerShare(ticker: string, faceValue: number | null): BookPoint[] {
  const { pl } = cachedAnnualPlBs(ticker);
  return perShare(ticker, faceValue, (_d, i) => pl?.revenue[i] ?? null).out;
}

/**
 * March year-end → operating cash flow per share (Screener's cash-flow statement), for
 * the P/CF lines. Negative years are kept, so that a year of negative cash flow has no
 * P/CF rather than carrying the year before.
 */
function cashFlowPerShare(ticker: string, faceValue: number | null): BookPoint[] {
  const cf = cachedAnnualCf(ticker);
  if (!cf) return [];
  return perShare(
    ticker,
    faceValue,
    (d) => {
      const k = cf.dates.indexOf(d);
      return k >= 0 ? cf.cfo[k] : null;
    },
    true,
  ).out;
}

const medianOf = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
};

/**
 * SME companies report half-yearly. September book value per share:
 * - Screener's balance sheet keeps only the latest half-year column: used as it is.
 * - Earlier Septembers: the next March book − the October–March half's net profit
 *   (from Screener's half-yearly results), on the March share count. Assumes no
 *   dividend or share issue in that half.
 */
function halfYearBook(
  ticker: string,
  bs: NonNullable<ReturnType<typeof cachedAnnualPlBs>["bs"]>,
  years: BookPoint[],
  now: number | null,
  capNow: number | null,
): BookPoint[] {
  const out: BookPoint[] = [];
  bs.dates.forEach((d, i) => {
    if (!/-09-30$/.test(d) || years.some((y) => y.date === d)) return;
    const book = bs.book_value[i];
    const cap = bs.equity_capital[i];
    const shares = now != null && capNow && cap != null && cap > 0 ? now * (cap / capNow) : null;
    if (book != null && book > 0 && shares) out.push({ date: d, b: book / shares, kind: "half" });
  });
  const qs = loadCachedQuartersSeries(ticker) ?? [];
  const has = (d: string) => qs.some((q) => q.date === d);
  for (const y of years) {
    if (!/-03-31$/.test(y.date)) continue;
    const yr = +y.date.slice(0, 4);
    const sep = `${yr - 1}-09-30`;
    if (out.some((x) => x.date === sep) || years.some((x) => x.date === sep)) continue;
    // Half-yearly reporting: a September and a March result, no December one between.
    const h2 = qs.find((q) => q.date === y.date);
    if (!h2 || !has(sep) || has(`${yr - 1}-12-31`) || h2.netIncome == null) continue;
    const bi = bs.dates.indexOf(y.date);
    const bookMar = bi >= 0 ? bs.book_value[bi] : null;
    // Both in ₹ Cr: a profit as large as the book means another unit; skip.
    if (bookMar == null || !(bookMar > 0) || Math.abs(h2.netIncome) >= bookMar) continue;
    const bookSep = bookMar - h2.netIncome;
    if (bookSep > 0) out.push({ date: sep, b: y.b * (bookSep / bookMar), kind: "derived" });
  }
  return out;
}

function addMonths(ym: string, n: number): string {
  const t = +ym.slice(0, 4) * 12 + (+ym.slice(5, 7) - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

/** Results for a period end count from the third month after it (March from June, September from December). */
function knownFrom(date: string): string {
  const y = +date.slice(0, 4);
  const m = +date.slice(5, 7) + 3;
  return m > 12 ? `${y + 1}-${String(m - 12).padStart(2, "0")}` : `${y}-${String(m).padStart(2, "0")}`;
}

export function buildIntrinsicRange(
  ticker: string,
  symbol: string,
  bars: Bar[],
  book: BookPoint[],
  listed: string | null,
  screener: IntrinsicRange["screener"] = null,
): IntrinsicRange {
  const steps = book.map((x) => ({ from: knownFrom(x.date), b: x.b, date: x.date, kind: x.kind }));
  const bAt = (ym: string) => {
    let hit: (typeof steps)[number] | null = null;
    for (const s of steps) if (s.from <= ym) hit = s;
    return hit;
  };
  const rows = bars.map((bar) => {
    const s = bAt(bar.ym);
    // Pre-listing book value (year-end before the listing month) gives no usable P/B.
    const usable = s != null && (!listed || s.date.slice(0, 7) >= listed);
    // A negative per-share figure (cash flow) gives no multiple that month.
    return { ...bar, b: usable ? s.b : null, pb: usable && s.b > 0 ? bar.close / s.b : null };
  });
  // Listed inside the history: leave the first 2 years after listing out of a window that
  // has MIN_MONTHS without them.
  const skipBefore = listed ? addMonths(listed, IPO_SKIP_MONTHS) : null;
  const windowAt = (i: number) => {
    const all = rows.slice(Math.max(0, i - WINDOW_MONTHS), i).filter((x) => x.pb != null);
    if (!skipBefore) return { prior: all, ipoSkip: false };
    const later = all.filter((x) => x.ym >= skipBefore);
    return later.length >= MIN_MONTHS && later.length < all.length ? { prior: later, ipoSkip: true } : { prior: all, ipoSkip: false };
  };
  const months: IntrinsicMonth[] = rows.map((r, i) => {
    const { prior, ipoSkip } = windowAt(i);
    const base = { ym: r.ym, close: r.close, b: r.b, pb: r.pb, n: prior.length, from: prior[0]?.ym ?? null, to: prior.at(-1)?.ym ?? null, ipoSkip };
    if (r.b == null || !(r.b > 0)) return { ...base, min: null, max: null, lo: null, hi: null, mid: null, med: null };
    if (prior.length < MIN_MONTHS) {
      // Recent listing: the median from listing, without min and max.
      const mid = listed && prior.length >= MED_MIN_MONTHS_LISTED ? medianOf(prior.map((x) => x.pb!)) : null;
      return { ...base, min: null, max: null, lo: null, hi: null, mid, med: mid != null ? mid * r.b : null };
    }
    const lo = prior.reduce((a, x) => (x.pb! < a.pb! ? x : a));
    const hi = prior.reduce((a, x) => (x.pb! > a.pb! ? x : a));
    const mid = medianOf(prior.map((x) => x.pb!));
    return {
      ...base,
      min: lo.pb! * r.b,
      max: hi.pb! * r.b,
      mid,
      med: mid * r.b,
      lo: { pb: lo.pb!, ym: lo.ym },
      hi: { pb: hi.pb!, ym: hi.ym },
    };
  });
  const last = rows.at(-1);
  let now: IntrinsicRange["now"] = null;
  if (last && last.b != null && last.pb != null) {
    const { prior, ipoSkip } = windowAt(rows.length - 1);
    if (prior.length >= MIN_MONTHS) {
      const lo = prior.reduce((a, x) => (x.pb! < a.pb! ? x : a));
      const hi = prior.reduce((a, x) => (x.pb! > a.pb! ? x : a));
      const mid = medianOf(prior.map((x) => x.pb!));
      now = {
        price: last.close,
        ym: last.ym,
        b: last.b,
        pb: last.pb,
        lo: { pb: lo.pb!, ym: lo.ym },
        hi: { pb: hi.pb!, ym: hi.ym },
        min: lo.pb! * last.b,
        max: hi.pb! * last.b,
        mid,
        med: mid * last.b,
        pos: hi.pb! > lo.pb! ? (last.pb - lo.pb!) / (hi.pb! - lo.pb!) : 0,
        n: prior.length,
        from: prior[0]!.ym,
        to: prior.at(-1)!.ym,
        bFrom: bAt(last.ym)!.date,
        bKind: bAt(last.ym)!.kind,
        ipoSkip,
      };
    }
  }
  return { ok: true, ticker, symbol, listed, screener, months, now };
}

const cache = new Map<string, { at: number; v: IntrinsicRange }>();
const TTL_MS = 30 * 60_000;

export async function intrinsicRange(ticker: string, exchange: string | null): Promise<IntrinsicRange | { ok: false; error: string }> {
  const key = `${ticker}|${exchange ?? ""}`;
  const hit = cache.get(key);
  // Entries from before the median line was added are rebuilt.
  if (hit && Date.now() - hit.at < TTL_MS && (!hit.v.now || hit.v.now.mid != null)) return hit.v;

  // Screener's top ratios (page shared with Napkin's own load): face value for the share
  // count, and its Book Value per share as a check on ours.
  const tr = await fetchScreenerTopRatios(ticker, { needBook: true }).catch(() => null);
  const faceValue = tr?.face_value && tr.face_value > 0 ? tr.face_value : null;
  const sme = /SME/i.test(exchange ?? "");
  let book = bookPerShare(ticker, faceValue, sme);
  if (book.length < 2) {
    try {
      await fetchScreenerPlAndBs(ticker);
    } catch {
      /* Screener paused or blocked: report below */
    }
    book = bookPerShare(ticker, faceValue, sme);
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
  // A short history may be the wrong Yahoo symbol, not a recent listing:
  //  - NSE SME: Yahoo now keeps the history on bare .NS (AIMTRON.NS from Jun 2024),
  //    -SM.NS has a single bar;
  //  - a BSE veteran new to NSE (Rubfila): its .BO history reaches further back;
  //  - a renamed stock (Singer India: SINGER.BO back to 2016, SINGERIND only from Mar 2026),
  //    found by ISIN in the exchange daily files.
  // The longest history whose latest close agrees with today's (within 15%: not a ghost
  // listing) is kept, with the newer months of the short series added on.
  if (bars[0]!.ym > startYm) {
    const bare = ticker.trim().toUpperCase().replace(/-SM$/, "");
    const candidates = [
      ...yfSymbolCandidates(ticker, exchange),
      `${bare}.NS`,
      `${bare}.BO`,
      ...earlierExchangeSymbols(bare).map((o) => `${o.symbol}.${o.ex === "BSE" ? "BO" : "NS"}`),
    ];
    const tried = new Set([symbol]);
    const ref = bars.at(-1)!;
    for (const alt of candidates) {
      if (!alt || tried.has(alt)) continue;
      tried.add(alt);
      const older = await yahooMonthly(alt);
      if (!older.length || older[0]!.ym >= bars[0]!.ym) continue;
      const near = older.find((b) => b.ym === ref.ym) ?? older.at(-1)!;
      if (Math.abs(near.close / ref.close - 1) >= 0.15) continue;
      const lastYm = older.at(-1)!.ym;
      symbol = alt;
      bars = [...older, ...bars.filter((b) => b.ym > lastYm)];
      if (bars[0]!.ym <= startYm) break;
    }
    // NSE SME names Yahoo has no history for at all (Ambani Orgo: a single -SM.NS bar):
    // Groww's NSE daily closes, as the Trend and price charts use, made monthly.
    if (bars[0]!.ym > startYm && /SME/i.test(exchange ?? "") && !/BSE/i.test(exchange ?? "")) {
      const daily = await fetchGrowwDailyBarsOne(bare, "NSE", HISTORY_YEARS * 366).catch(() => []);
      const byYm = new Map<string, number>();
      for (const d of daily) if (d.close > 0) byYm.set(d.date.slice(0, 7), d.close);
      const monthly = [...byYm.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([ym, close]) => ({ ym, close }));
      if (monthly.length && monthly[0]!.ym < bars[0]!.ym) {
        const lastYm = monthly.at(-1)!.ym;
        symbol = `${bare} (NSE, Groww)`;
        bars = [...monthly, ...bars.filter((b) => b.ym > lastYm)];
      }
    }
  }
  const listed = bars[0]!.ym > startYm ? bars[0]!.ym : null;
  const bsDates = cachedAnnualPlBs(ticker).bs?.dates ?? [];
  const screener =
    tr?.book_value && tr.book_value > 0 ? { bv: tr.book_value, at: bsDates.at(-1) ?? null, faceValue } : null;
  const v = buildIntrinsicRange(ticker, symbol, bars, book, listed, screener);
  if (!v.now) {
    // Book value per share now: the month's usable figure (after listing), else the latest.
    const last = v.months.at(-1);
    const bNow = last?.b ?? book.at(-1)?.b ?? null;
    const band = bNow && last ? industryPbBand(ticker) : null;
    v.industry =
      band && bNow && last
        ? {
            ...band,
            b: bNow,
            price: last.close,
            ym: last.ym,
            min: band.lo * bNow,
            med: band.mid * bNow,
            max: band.hi * bNow,
            pos: band.hi > band.lo ? (last.close / bNow - band.lo) / (band.hi - band.lo) : 0.5,
          }
        : null;
  }
  const sales = salesPerShare(ticker, faceValue);
  if (sales.length >= 2) {
    const p = buildIntrinsicRange(ticker, symbol, bars, sales, listed);
    v.ps = { months: p.months, now: p.now };
  } else v.ps = null;
  let cfs = cashFlowPerShare(ticker, faceValue);
  if (cfs.length < 2) {
    // Not saved yet: one Screener fetch (it also saves the cash-flow statement).
    await fetchScreenerAnnualCf(ticker).catch(() => null);
    cfs = cashFlowPerShare(ticker, faceValue);
  }
  if (cfs.length >= 2) {
    const p = buildIntrinsicRange(ticker, symbol, bars, cfs, listed);
    v.pcf = { months: p.months, now: p.now };
  } else v.pcf = null;
  cache.set(key, { at: Date.now(), v });
  if (cache.size > 60) cache.delete(cache.keys().next().value!);
  return v;
}
