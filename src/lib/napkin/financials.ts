/**
 * Yahoo market + annual statements via yahoo-finance2 (JS). No Python. No Qwen.
 */
import YahooFinance from "yahoo-finance2";
import { loadAllCompanies } from "@/lib/db";
import { resolveListingMarket } from "@/lib/listing-market";
import {
  listingQueryMatches,
  pickUniqueListing,
} from "@/lib/listing-name-match";
import { growwCompanyData } from "@/lib/web-mcap";
import { parseGrowwYearlyFinancialStatement } from "@/lib/groww-quarters";
import {
  fetchScreenerAnnualBs,
  fetchScreenerAnnualPl,
} from "@/lib/screener-annual";
import { fetchScreenerTopRatios } from "@/lib/screener-ratios";
import { fetchCashDebt, inrPerUnit, toYfinanceSymbol, yfSymbolCandidates } from "@/lib/yfinance";
import { fetchScreenerQuarterlyFundamentals } from "@/lib/screener-quarters";
import { masterLabels } from "@/lib/stock-master";
import { EPS_PICK_LABEL, latestAnnualEpsPat, pickCurrentEps } from "./current-eps";
import { isLender } from "./performance";
import { fiscalYearLabel, growwAnnualPairs, screenerPlPairs } from "./cagr-history";
import type { NapkinCagr, NapkinStockJson } from "./types";

/** Screener P&L amounts are ₹ Cr; Yahoo current levels are absolute ₹. */
const INR_PER_CR = 10_000_000;

const yf = new YahooFinance({
  suppressNotices: ["yahooSurvey"],
  validation: { logErrors: false, logOptionsErrors: false },
});

const TICKER_RE = /^[A-Z0-9][A-Z0-9.&-]{0,20}$/;

const REV = ["totalRevenue", "operatingRevenue", "revenue"] as const;
const NI = [
  "netIncome",
  "netIncomeCommonStockholders",
  "netIncomeFromContinuingOperationNetMinorityInterest",
] as const;
const EPS = ["dilutedEPS", "basicEPS"] as const;
const EBIT = ["EBIT", "operatingIncome"] as const;
const EBITDA = ["EBITDA", "ebitda"] as const;
const FCF = ["freeCashFlow"] as const;
const EQUITY = [
  "stockholdersEquity",
  "commonStockEquity",
  "totalEquityGrossMinorityInterest",
] as const;
const ASSETS = ["totalAssets"] as const;
const CL = ["currentLiabilities"] as const;
const DEBT = ["totalDebt"] as const;
const SHARES = [
  "dilutedAverageShares",
  "basicAverageShares",
  "ordinarySharesNumber",
  "shareIssued",
] as const;

export const REQUIRED_ANNUAL_POINTS_3Y = 4;
export const REQUIRED_ANNUAL_POINTS_5Y = 6;

export const REASON_NO_ANNUAL =
  "Yahoo Finance returned no annual income-statement data.";
export const REASON_SHORT_5Y =
  "Yahoo Finance provides insufficient annual history for a true 5Y CAGR.";
export const REASON_SHORT_3Y =
  "Yahoo Finance provides insufficient annual history for a true 3Y CAGR.";
export const REASON_SHORT_1Y =
  "Insufficient annual history for a true 1Y EPS CAGR.";
export const REASON_NONPOSITIVE =
  "Start or end annual value is zero or negative; CAGR is not defined.";
export const REASON_NO_EPS =
  "Yahoo did not supply usable annual EPS (or net income and diluted shares).";
const CASH = [
  "cashAndCashEquivalents",
  "cashCashEquivalentsAndShortTermInvestments",
  "cashFinancial",
] as const;

export class StockDataError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function nseYahooSymbol(
  ticker: string,
  market?: string | null,
): string {
  const t = (ticker || "")
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, "")
    .replace(/\s+/g, "");
  if (!TICKER_RE.test(t)) {
    throw new StockDataError("invalid_ticker", "Enter a valid NSE ticker");
  }
  return toYfinanceSymbol(t, market ?? "NSE");
}

const QUOTE_MODULES = [
  "price",
  "summaryDetail",
  "defaultKeyStatistics",
  "financialData",
  "assetProfile",
] as const;

/** Map typos / short queries onto a unique company_about listing when possible. */
function resolveBareTicker(ticker: string): string {
  const bare = ticker
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, "")
    .replace(/-SM$/i, "")
    .replace(/\s+/g, "");
  if (!TICKER_RE.test(bare)) {
    throw new StockDataError("invalid_ticker", "Enter a valid NSE ticker");
  }
  if (resolveListingMarket(bare)) return bare;
  const hits = loadAllCompanies()
    .filter((c) => listingQueryMatches(bare, c.ticker, c.name))
    .map((c) => ({
      ticker: c.ticker,
      name: c.name,
      market: c.market,
    }));
  const unique = pickUniqueListing(bare, hits);
  const resolved = (unique?.ticker || "").trim().toUpperCase();
  return resolved && TICKER_RE.test(resolved) ? resolved : bare;
}

function isYahooRateLimited(err: Error): boolean {
  return /too many requests|rate.?limit|429|Edge:\s*Too Many/i.test(
    err.message || String(err),
  );
}

type QuoteSummaryResult = {
  symbol: string;
  qs: Awaited<ReturnType<typeof yf.quoteSummary>> | null;
  bare: string;
  /** Yahoo 429 — skip further Yahoo calls; Screener fills current levels. */
  yahooLimited: boolean;
  /** Set when Yahoo has no quote at all for any candidate symbol. */
  yahooMissing?: string;
};

/** Equity napkin only — skip Yahoo fund / ETF stubs that share a ticker stem. */
function isYahooEquityQuote(qs: Awaited<ReturnType<typeof yf.quoteSummary>> | null): boolean {
  const qt = String((qs?.price as { quoteType?: string } | undefined)?.quoteType ?? "")
    .trim()
    .toUpperCase();
  if (!qt) return true; // older payloads omit type
  return qt === "EQUITY";
}

export const OFFLINE_MESSAGE =
  "No internet connection. Reconnect and retry.";

const PROBE_URLS = ["https://query1.finance.yahoo.com", "https://www.screener.in"];

/** True when any source answers at all (any HTTP status counts). */
async function sourcesReachable(): Promise<boolean> {
  try {
    await Promise.any(
      PROBE_URLS.map((url) =>
        fetch(url, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(4_000) }),
      ),
    );
    return true;
  } catch {
    return false;
  }
}

/** Try NSE / NSE SME / BSE Yahoo symbols until quoteSummary succeeds. */
async function quoteSummaryForTicker(ticker: string): Promise<QuoteSummaryResult> {
  const bare = resolveBareTicker(ticker);
  const market = resolveListingMarket(bare);
  const candidates = yfSymbolCandidates(bare, market);
  if (!candidates.length) {
    throw new StockDataError("invalid_ticker", "Enter a valid NSE ticker");
  }
  let lastErr: Error | null = null;
  for (const symbol of candidates) {
    try {
      const qs = await yf.quoteSummary(symbol, {
        modules: [...QUOTE_MODULES],
      });
      // Bare `.NS` can resolve to a mutual-fund ghost with the same name (wrong LTP / mcap).
      if (!isYahooEquityQuote(qs)) {
        lastErr = new Error(`${symbol}: Yahoo quoteType is not EQUITY`);
        continue;
      }
      return { symbol, qs, bare, yahooLimited: false };
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      // Offline: stop here rather than wait on every fallback source.
      if (/fetch failed|ENOTFOUND|EAI_AGAIN|ENETUNREACH|timed? ?out|aborted/i.test(lastErr.message) && !(await sourcesReachable())) {
        throw new StockDataError("offline", OFFLINE_MESSAGE);
      }
      // Rate limits multiply if we keep hammering .NS / .BO / SME variants.
      if (isYahooRateLimited(lastErr)) {
        return {
          symbol: candidates[0]!,
          qs: null,
          bare,
          yahooLimited: true,
        };
      }
    }
  }
  // No Yahoo listing (InvITs, thin BSE scrips, fresh listings) — continue on
  // Screener / Tickertape like the rate-limited path; getStockData throws
  // only if those find no price either.
  return {
    symbol: candidates[0]!,
    qs: null,
    bare,
    yahooLimited: true,
    yahooMissing: lastErr?.message || "no quote",
  };
}

function bag(o: object | null | undefined): Record<string, unknown> {
  return (o ?? {}) as Record<string, unknown>;
}

function num(v: unknown): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function lastFinite(values: Array<number | null | undefined>): number | null {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

export function cagr(
  start: number | null,
  end: number | null,
  years: number,
): number | null {
  if (years <= 0) return null;
  if (start == null || end == null || start <= 0 || end <= 0) return null;
  return (end / start) ** (1 / years) - 1;
}

/** True n-year CAGR needs n+1 annual points. Never stretch a shorter span. */
export function annualCagr(
  values: number[],
  years: number,
): { value: number | null; reason: string | null } {
  const need = years + 1;
  if (values.length < need) {
    return {
      value: null,
      reason:
        years >= 5 ? REASON_SHORT_5Y : years >= 3 ? REASON_SHORT_3Y : REASON_SHORT_1Y,
    };
  }
  const start = values[values.length - need]!;
  const end = values[values.length - 1]!;
  const value = cagr(start, end, years);
  if (value == null) return { value: null, reason: REASON_NONPOSITIVE };
  return { value, reason: null };
}

function yearOf(row: Record<string, unknown>): string {
  const d = row.date;
  const x = d instanceof Date ? d : new Date(String(d ?? ""));
  if (!Number.isFinite(x.getTime())) return "";
  return String(x.getFullYear());
}

function pick(row: Record<string, unknown>, fields: readonly string[]): number | null {
  for (const f of fields) {
    const v = num(row[f]);
    if (v != null) return v;
  }
  return null;
}

function series(
  rows: Array<Record<string, unknown>>,
  fields: readonly string[],
): Array<[string, number]> {
  const out: Array<[string, number]> = [];
  for (const row of rows) {
    const y = yearOf(row);
    const v = pick(row, fields);
    if (!y || v == null) continue;
    out.push([y, v]);
  }
  out.sort((a, b) => a[0].localeCompare(b[0]));
  return out;
}

function windowCagr(
  s: Array<[string, number]>,
  years: number,
): { value: number | null; reason: string | null } {
  return annualCagr(s.map(([, v]) => v), years);
}

function epsByYear(
  income: Array<Record<string, unknown>>,
): Array<[string, number]> {
  const niS = Object.fromEntries(series(income, NI));
  const shS = Object.fromEntries(series(income, SHARES));
  const out: Array<[string, number]> = [];
  const years = new Set<string>();
  for (const row of income) {
    const y = yearOf(row);
    if (y) years.add(y);
  }
  for (const y of [...years].sort()) {
    const reported = series(
      income.filter((r) => yearOf(r) === y),
      EPS,
    );
    let eps = reported[0]?.[1] ?? null;
    if (eps == null) {
      const ni = niS[y];
      const sh = shS[y];
      if (ni != null && sh != null && sh !== 0) eps = ni / sh;
    }
    if (eps != null) out.push([y, eps]);
  }
  return out;
}

function meanRatio(
  numS: Array<[string, number]>,
  denS: Array<[string, number]>,
  years: number,
): number | null {
  const dmap = new Map(denS);
  const ratios: number[] = [];
  for (const [y, n] of numS) {
    const d = dmap.get(y);
    if (d == null || d === 0) continue;
    ratios.push(n / d);
  }
  if (years <= 0) return ratios.at(-1) ?? null;
  if (ratios.length < years) return null;
  const take = ratios.slice(-years);
  return take.reduce((a, b) => a + b, 0) / take.length;
}

/** Annual statements change once a year: keep them 6 h (misses 1 h) so a
 *  Napkin reload does not repeat three Yahoo calls. */
const ANNUAL_HIT_MS = 6 * 60 * 60_000;
const ANNUAL_MISS_MS = 60 * 60_000;
const annualMemo = new Map<string, { at: number; rows: Array<Record<string, unknown>> }>();

async function annualModule(
  symbol: string,
  module: "financials" | "cash-flow" | "balance-sheet",
): Promise<Array<Record<string, unknown>>> {
  const key = `${symbol}|${module}`;
  const hit = annualMemo.get(key);
  if (hit && Date.now() - hit.at < (hit.rows.length ? ANNUAL_HIT_MS : ANNUAL_MISS_MS)) return hit.rows;
  const rows = await annualModuleRaw(symbol, module);
  annualMemo.set(key, { at: Date.now(), rows });
  if (annualMemo.size > 1500) annualMemo.delete(annualMemo.keys().next().value!);
  return rows;
}

async function annualModuleRaw(
  symbol: string,
  module: "financials" | "cash-flow" | "balance-sheet",
): Promise<Array<Record<string, unknown>>> {
  const period1 = new Date();
  period1.setFullYear(period1.getFullYear() - 8);
  try {
    const ft = await yf.fundamentalsTimeSeries(symbol, {
      period1: period1.toISOString().slice(0, 10),
      type: "annual",
      module,
    });
    return Array.isArray(ft) ? (ft as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  }
}

async function fillFiveYearFromAltSources(
  ticker: string,
  companyName: string | null,
): Promise<{
  source: "screener" | "groww" | null;
  note: string | null;
  revenue: { value: number | null };
  profit: { value: number | null };
  eps: { value: number | null };
}> {
  const empty = {
    source: null as "screener" | "groww" | null,
    note: null as string | null,
    revenue: { value: null as number | null },
    profit: { value: null as number | null },
    eps: { value: null as number | null },
  };
  try {
    const pl = await fetchScreenerAnnualPl(ticker);
    const pairs = screenerPlPairs(pl);
    const revenue = annualCagr(
      pairs.revenue.map(([, v]) => v),
      5,
    );
    const profit = annualCagr(
      pairs.profit.map(([, v]) => v),
      5,
    );
    const eps = annualCagr(
      pairs.eps.map(([, v]) => v),
      5,
    );
    if (revenue.value != null || profit.value != null || eps.value != null) {
      return {
        source: "screener",
        note: "5Y CAGR from Screener.in annual P&L (Yahoo annual history too short).",
        revenue: { value: revenue.value },
        profit: { value: profit.value },
        eps: { value: eps.value },
      };
    }
  } catch {
    /* try Groww yearly next */
  }
  try {
    const data = await growwCompanyData(ticker, companyName || ticker);
    if (!data) return empty;
    const pairs = growwAnnualPairs(parseGrowwYearlyFinancialStatement(data.company));
    const revenue = annualCagr(
      pairs.revenue.map(([, v]) => v),
      5,
    );
    const profit = annualCagr(
      pairs.profit.map(([, v]) => v),
      5,
    );
    const eps = annualCagr(
      pairs.eps.map(([, v]) => v),
      5,
    );
    if (revenue.value != null || profit.value != null || eps.value != null) {
      return {
        source: "groww",
        note: "5Y CAGR from Groww yearly statements (Yahoo annual history too short).",
        revenue: { value: revenue.value },
        profit: { value: profit.value },
        eps: { value: eps.value },
      };
    }
  } catch {
    /* leave 5Y N/A */
  }
  return empty;
}

/** Milliseconds per step of the last getStockData run, by its result (the route sends them as Server-Timing). */
const stepTimes = new WeakMap<object, Record<string, number>>();
export function stockDataTimings(row: object): Record<string, number> | undefined {
  return stepTimes.get(row);
}

export async function getStockData(ticker: string): Promise<NapkinStockJson> {
  const tm: Record<string, number> = {};
  const timed = <T,>(k: string, p: Promise<T>): Promise<T> => {
    const s0 = Date.now();
    return p.finally(() => {
      tm[k] = Date.now() - s0;
    });
  };
  const { symbol, qs, bare, yahooLimited, yahooMissing } =
    await timed("quote", quoteSummaryForTicker(ticker));
  const warnings: string[] = [];
  if (yahooMissing) {
    warnings.push(
      "Not on Yahoo Finance — current levels from Screener / Tickertape",
    );
  } else if (yahooLimited) {
    warnings.push(
      "Yahoo rate-limited — current levels from Screener / Tickertape / bars",
    );
  }

  const priceMod = bag(qs?.price);
  const stats = bag(qs?.defaultKeyStatistics);
  const fin = bag(qs?.financialData);
  const det = bag(qs?.summaryDetail);
  const profile = bag(
    qs
      ? ((qs as { assetProfile?: object }).assetProfile ??
          (qs as { summaryProfile?: object }).summaryProfile)
      : null,
  );

  const listed = loadAllCompanies().find(
    (c) => c.ticker.toUpperCase() === bare,
  );
  // Yahoo often blank for SME; company_about / StockScans industry is the fallback.
  const sector =
    String(profile.sector || profile.industry || "").trim() ||
    listed?.sector?.trim() ||
    listed?.sub_sector?.trim() ||
    null;
  const name =
    String(priceMod.longName || priceMod.shortName || "").trim() ||
    listed?.name?.trim() ||
    null;
  let price = num(priceMod.regularMarketPrice) ?? num(fin.currentPrice);

  // Yahoo reports some Indian companies in US dollars (Infosys): convert every
  // statement amount to rupees. A currency with no rate → Yahoo amounts unused.
  const fx = await inrPerUnit(typeof fin.financialCurrency === "string" ? fin.financialCurrency : null);
  if (fx != null && fx !== 1) warnings.push(`Yahoo statements in ${String(fin.financialCurrency)}: converted at ₹${fx.toFixed(2)}.`);
  if (fx == null) warnings.push(`Yahoo statements in ${String(fin.financialCurrency)} (no rate): Screener figures used.`);
  const toInr = (v: unknown): number | null => {
    const n = num(v);
    return n == null || fx == null ? null : n * fx;
  };
  const fxS = (xs: Array<[string, number]>): Array<[string, number]> =>
    fx == null ? [] : fx === 1 ? xs : xs.map(([y, v]) => [y, v * fx] as [string, number]);

  // When Yahoo is throttling, skip annual Yahoo modules — Screener owns CAGRs.
  const emptyAnnual: Array<Record<string, unknown>> = [];
  const marketForYahoo = resolveListingMarket(bare);
  const [income, cashflow, balance, screenerPl, screenerBs, quarters, cashDebt] = await Promise.all([
    timed("income", Promise.resolve(yahooLimited
      ? Promise.resolve(emptyAnnual)
      : annualModule(symbol, "financials"))),
    timed("cashflow", Promise.resolve(yahooLimited
      ? Promise.resolve(emptyAnnual)
      : annualModule(symbol, "cash-flow"))),
    timed("balance", Promise.resolve(yahooLimited
      ? Promise.resolve(emptyAnnual)
      : annualModule(symbol, "balance-sheet"))),
    timed("screenerPl", Promise.resolve(fetchScreenerAnnualPl(bare).catch(() => null))),
    timed("screenerBs", Promise.resolve(fetchScreenerAnnualBs(bare).catch(() => null))),
    timed("quarters", Promise.resolve(fetchScreenerQuarterlyFundamentals(bare).catch(() => []))),
    timed("cashDebt", Promise.resolve(yahooLimited || yahooMissing
      ? Promise.resolve({ cash_cr: null, debt_cr: null, symbol: null })
      : fetchCashDebt(bare, marketForYahoo).catch(() => ({ cash_cr: null, debt_cr: null, symbol: null })))),
  ]);

  const revenueS = fxS(series(income, REV));
  const niS = fxS(series(income, NI));
  const epsS = fxS(epsByYear(income));
  const ebitS = fxS(series(income, EBIT));
  const ebitdaS = fxS(series(income, EBITDA));
  const fcfS = fxS(series(cashflow, FCF));
  const equityS = fxS(series(balance, EQUITY));
  const assetsS = fxS(series(balance, ASSETS));
  const clS = fxS(series(balance, CL));
  const debtS = fxS(series(balance, DEBT));
  const cashS = fxS(series(balance, CASH));

  const trailingEps = num(stats.trailingEps);
  const rev2 = windowCagr(revenueS, 2);
  const rev3 = windowCagr(revenueS, 3);
  const rev5 = windowCagr(revenueS, 5);
  const profit3 = windowCagr(niS, 3);
  const profit5 = windowCagr(niS, 5);
  const eps2 = windowCagr(epsS, 2);
  const eps3 = windowCagr(epsS, 3);
  const eps5 = windowCagr(epsS, 5);

  const annualPeriods = new Set(income.map(yearOf).filter(Boolean)).size;
  const reasons: Record<string, string> = {};
  if (rev2.reason) reasons.revenue_2y = rev2.reason;
  if (rev3.reason) reasons.revenue_3y = rev3.reason;
  if (rev5.reason) reasons.revenue_5y = rev5.reason;
  if (profit3.reason) reasons.profit_3y = profit3.reason;
  if (profit5.reason) reasons.profit_5y = profit5.reason;
  if (eps3.reason) reasons.eps_3y = epsS.length ? eps3.reason : REASON_NO_EPS;
  if (eps5.reason) reasons.eps_5y = epsS.length ? eps5.reason : REASON_NO_EPS;

  let cagr5Source: "yahoo" | "screener" | "groww" | null =
    rev5.value != null || profit5.value != null || eps5.value != null
      ? "yahoo"
      : null;

  if (screenerPl) {
    const pairs = screenerPlPairs(screenerPl);
    const sRev2 = annualCagr(pairs.revenue.map(([, v]) => v), 2);
    const sRev3 = annualCagr(pairs.revenue.map(([, v]) => v), 3);
    const sRev5 = annualCagr(pairs.revenue.map(([, v]) => v), 5);
    const sP3 = annualCagr(pairs.profit.map(([, v]) => v), 3);
    const sP5 = annualCagr(pairs.profit.map(([, v]) => v), 5);
    const sE2 = annualCagr(pairs.eps.map(([, v]) => v), 2);
    const sE3 = annualCagr(pairs.eps.map(([, v]) => v), 3);
    const sE5 = annualCagr(pairs.eps.map(([, v]) => v), 5);
    if (sRev2.value != null) {
      rev2.value = sRev2.value;
      delete reasons.revenue_2y;
    }
    if (sE2.value != null) eps2.value = sE2.value;
    if (sRev3.value != null) {
      rev3.value = sRev3.value;
      delete reasons.revenue_3y;
    }
    if (sP3.value != null) {
      profit3.value = sP3.value;
      delete reasons.profit_3y;
    }
    if (sE3.value != null) {
      eps3.value = sE3.value;
      delete reasons.eps_3y;
    }
    if (sRev5.value != null) {
      rev5.value = sRev5.value;
      delete reasons.revenue_5y;
      cagr5Source = "screener";
    }
    if (sP5.value != null) {
      profit5.value = sP5.value;
      delete reasons.profit_5y;
      cagr5Source = "screener";
    }
    if (sE5.value != null) {
      eps5.value = sE5.value;
      delete reasons.eps_5y;
      cagr5Source = "screener";
    }
  }

  const needFive =
    rev5.value == null || profit5.value == null || eps5.value == null;
  if (needFive) {
    const filled = await fillFiveYearFromAltSources(bare, name);
    if (rev5.value == null && filled.revenue.value != null) {
      rev5.value = filled.revenue.value;
      delete reasons.revenue_5y;
      cagr5Source = filled.source;
    }
    if (profit5.value == null && filled.profit.value != null) {
      profit5.value = filled.profit.value;
      delete reasons.profit_5y;
      cagr5Source = filled.source;
    }
    if (eps5.value == null && filled.eps.value != null) {
      eps5.value = filled.eps.value;
      delete reasons.eps_5y;
      cagr5Source = filled.source;
    }
    if (filled.note) warnings.push(filled.note);
  }

  if (trailingEps != null && trailingEps < 0) warnings.push("negative_eps");
  if (
    epsS.length &&
    epsS[epsS.length - 1]![1] < 0 &&
    !warnings.includes("negative_eps")
  ) {
    warnings.push("negative_eps");
  }
  if (!income.length) warnings.push(REASON_NO_ANNUAL);
  else if (annualPeriods < REQUIRED_ANNUAL_POINTS_5Y && cagr5Source === "yahoo") {
    warnings.push(REASON_SHORT_5Y);
  } else if (annualPeriods < REQUIRED_ANNUAL_POINTS_5Y && !cagr5Source) {
    warnings.push(REASON_SHORT_5Y);
  }

  let latestNi = niS.at(-1)?.[1] ?? toInr(fin.netIncomeToCommon);
  let latestRev = revenueS.at(-1)?.[1] ?? toInr(fin.totalRevenue);
  let latestRevYear: string | null = revenueS.at(-1)?.[0]
    ? fiscalYearLabel(revenueS.at(-1)![0])
    : null;
  const latestEbit = ebitS.at(-1)?.[1] ?? null;
  const latestEq = equityS.at(-1)?.[1] ?? null;
  const latestAssets = assetsS.at(-1)?.[1] ?? null;
  const latestCl = clS.at(-1)?.[1] ?? null;

  // Current EPS: one rule across the app (see pickCurrentEps) — Yahoo's
  // trailing EPS only when it agrees with the annual report (VBL: Yahoo ₹2.89
  // against ₹8.98 for the year).
  const { eps: annualEpsNow, pat: annualPatNow } = latestAnnualEpsPat(screenerPl);
  const sharesNow = num(stats.sharesOutstanding) ?? num(priceMod.sharesOutstanding);
  const epsPick = pickCurrentEps({
    quarters,
    annualEps: annualEpsNow,
    annualPat: annualPatNow,
    yahooTtm: trailingEps,
    marketShares: sharesNow != null ? sharesNow / 1e7 : null,
  });
  let trailingEpsFill = epsPick.eps ?? trailingEps;
  const epsBasis = epsPick.source ? EPS_PICK_LABEL[epsPick.source] : trailingEps != null ? EPS_PICK_LABEL.yahoo_ttm : null;
  if (epsPick.rejected_yahoo != null) {
    warnings.push(
      `Yahoo trailing EPS ₹${epsPick.rejected_yahoo.toFixed(2)} disagrees with the annual report (₹${annualEpsNow?.toFixed(2)}): annual EPS used.`,
    );
  }
  // Yahoo often blanks current levels on NSE SME — fill from Screener annual + ratios.
  // Latest revenue for Evaluation: prefer Screener annual sales (same as Screener
  // company card). Yahoo fundamentalsTimeSeries can lag a year or disagree slightly.
  if (screenerPl) {
    if (trailingEpsFill == null) {
      trailingEpsFill = lastFinite(screenerPl.eps);
    }
    for (let i = screenerPl.revenue.length - 1; i >= 0; i--) {
      const cr = screenerPl.revenue[i];
      if (cr == null || !Number.isFinite(cr)) continue;
      const y = fiscalYearLabel(screenerPl.dates[i] || "");
      const yahooY = latestRevYear ? Number(latestRevYear) : null;
      const scrY = y ? Number(y) : null;
      const screenerNewer =
        scrY != null && (yahooY == null || !Number.isFinite(yahooY) || scrY >= yahooY);
      if (latestRev == null || screenerNewer) {
        latestRev = cr * INR_PER_CR;
        if (y) latestRevYear = y;
      } else if (!latestRevYear && y) {
        latestRevYear = y;
      }
      break;
    }
    if (latestNi == null) {
      const cr = lastFinite(screenerPl.pat);
      if (cr != null) latestNi = cr * INR_PER_CR;
    }
  }

  let marketCap =
    num(priceMod.marketCap) ?? num(det.marketCap);
  // P/E is always price ÷ the EPS shown; a loss means no P/E. Only with no
  // EPS at all does a quoted P/E fill in.
  let pe: number | null =
    trailingEpsFill != null ? null : num(det.trailingPE) ?? num(fin.trailingPE) ?? null;

  // Current ROE/ROCE: Screener top ratios (same as Screener company card) →
  // annual last resort → Tickertape → Yahoo. Do not prefer annual over top —
  // FY series can lag the live ratio (e.g. annual 11% vs top 19%).
  let roce: number | null = null;
  let roe: number | null = null;
  let screenerAnnualRoce: number | null = null;
  let screenerTopRoce: number | null = null;

  {
    const ratios = await fetchScreenerTopRatios(bare).catch(() => null);
    if (ratios) {
      if (pe == null && trailingEpsFill == null && ratios.stock_pe != null) pe = ratios.stock_pe;
      if (roe == null && ratios.roe != null) roe = ratios.roe;
      screenerTopRoce = ratios.roce;
      // Price/mcap: prefer exchange/Yahoo; Screener only fills blanks.
      if (marketCap == null && ratios.market_cap_cr != null) {
        marketCap = ratios.market_cap_cr * INR_PER_CR;
      }
      if (price == null && ratios.current_price != null) {
        price = ratios.current_price;
      }
    }
  }

  try {
    const { fetchScreenerAnnual } = await import("@/lib/screener-annual");
    const annual = await fetchScreenerAnnual(bare);
    for (let i = annual.roce.length - 1; i >= 0; i--) {
      const v = annual.roce[i];
      if (v == null || !Number.isFinite(v)) continue;
      screenerAnnualRoce = Math.abs(v) > 1.5 ? v / 100 : v;
      break;
    }
  } catch {
    /* leave annual null */
  }
  roce = screenerTopRoce ?? screenerAnnualRoce;

  if (roe == null || roce == null) {
    try {
      const { tickertapeStockRatios } = await import("@/lib/web-mcap");
      const { writeTickertapeRatiosCache } = await import(
        "@/lib/tickertape-ratios-cache"
      );
      const tape = await tickertapeStockRatios(bare, name || bare);
      if (tape) {
        writeTickertapeRatiosCache(bare, tape);
        if (roe == null && tape.roe != null) roe = tape.roe;
        if (roce == null && tape.roce != null) roce = tape.roce;
        if (pe == null && trailingEpsFill == null && tape.pe != null) pe = tape.pe;
        if (price == null && tape.price != null) price = tape.price;
        if (marketCap == null && tape.mcap_cr != null) {
          marketCap = tape.mcap_cr * INR_PER_CR;
        }
      }
    } catch {
      /* Tickertape optional */
    }
  }

  if (roe == null) {
    if (latestNi != null && latestEq != null && latestEq > 0) {
      roe = latestNi / latestEq;
    } else {
      roe = num(fin.returnOnEquity);
    }
  }
  if (roce == null) {
    if (latestEbit != null && latestAssets != null && latestCl != null) {
      const employed = latestAssets - latestCl;
      if (employed > 0) roce = latestEbit / employed;
    }
  }

  if (price == null) {
    try {
      const { fetchDailyBars } = await import("@/lib/ohlc");
      const bars = await fetchDailyBars(bare, null, 1);
      const close = bars.at(-1)?.close;
      if (close != null && Number.isFinite(close) && close > 0) price = close;
    } catch {
      /* leave price null */
    }
  }
  if (yahooMissing && price == null) {
    throw new StockDataError(
      "yahoo_unavailable",
      `${bare}: not on Yahoo Finance and no price from Screener / Tickertape (${yahooMissing})`,
    );
  }

  if (price != null && trailingEpsFill != null) pe = trailingEpsFill > 0 ? price / trailingEpsFill : null;

  let marginNow: number | null = null;
  if (latestNi != null && latestRev != null && latestRev !== 0) {
    marginNow = latestNi / latestRev;
  }

  const latestEbitda =
    ebitdaS.at(-1)?.[1] ?? toInr(fin.ebitda) ?? null;
  let ebitda_margin: number | null = null;
  if (latestEbitda != null && latestRev != null && latestRev > 0) {
    ebitda_margin = latestEbitda / latestRev;
  } else if (screenerPl) {
    const op = lastFinite(screenerPl.operating_profit);
    const revCr = lastFinite(screenerPl.revenue);
    if (op != null && revCr != null && revCr > 0) ebitda_margin = op / revCr;
  }

  // Debt and cash: the same figures the Cash rich checks use — Yahoo's latest
  // (financialData), else Screener borrowings — not Yahoo's annual balance
  // sheet (Polycab ₹4,501 Cr there against ₹272 Cr borrowings).
  const scrBorrow = screenerBs ? lastFinite(screenerBs.borrowings) : null;
  const scrBook = screenerBs ? lastFinite(screenerBs.book_value) : null;
  const totalDebt =
    cashDebt.debt_cr != null
      ? cashDebt.debt_cr * INR_PER_CR
      : scrBorrow != null
        ? scrBorrow * INR_PER_CR
        : debtS.at(-1)?.[1] ?? toInr(fin.totalDebt) ?? null;
  const cashNow = cashDebt.cash_cr != null ? cashDebt.cash_cr * INR_PER_CR : cashS.at(-1)?.[1] ?? toInr(fin.totalCash) ?? null;
  // Equity: Screener book value (₹ Cr, consolidated) first, else Yahoo's.
  const equityNow = scrBook != null && scrBook > 0 ? scrBook * INR_PER_CR : latestEq;
  let debt_equity: number | null = null;
  if (totalDebt != null && equityNow != null && equityNow > 0) debt_equity = totalDebt / equityNow;

  let years = [
    ...new Set(
      [...revenueS, ...niS, ...epsS, ...ebitdaS, ...fcfS].map(([y]) => y),
    ),
  ].sort();
  let revM = Object.fromEntries(revenueS);
  let niM = Object.fromEntries(niS);
  let epsM = Object.fromEntries(epsS);
  const ebitdaM = Object.fromEntries(ebitdaS);
  const fcfM = Object.fromEntries(fcfS);

  // Yahoo annuals often empty under rate limits — Screener P&L still has YoY legs.
  // Also overlay Screener revenue years so latest sales match the Screener card.
  const needAnnualYoY =
    Object.keys(revM).length < 2 ||
    Object.keys(epsM).length < 2 ||
    Object.keys(niM).length < 2;
  if (screenerPl) {
    const pairs = screenerPlPairs(screenerPl);
    if (pairs.revenue.length) {
      // Prefer Screener sales for every year it has (keeps FY label + ₹ aligned).
      revM = { ...revM, ...Object.fromEntries(pairs.revenue.map(([y, v]) => [y, v * INR_PER_CR])) };
    }
    if (needAnnualYoY) {
      if (Object.keys(niM).length < 2 && pairs.profit.length >= 2) {
        niM = Object.fromEntries(pairs.profit.map(([y, v]) => [y, v * INR_PER_CR]));
      }
      if (Object.keys(epsM).length < 2 && pairs.eps.length >= 2) {
        epsM = Object.fromEntries(pairs.eps);
      }
    }
    years = [
      ...new Set([
        ...years,
        ...Object.keys(revM),
        ...Object.keys(niM),
        ...Object.keys(epsM),
      ]),
    ].sort();
  }

  const annuals = years.map((y) => ({
    year: y,
    revenue: revM[y] ?? null,
    net_income: niM[y] ?? null,
    eps: epsM[y] ?? null,
    ebitda: ebitdaM[y] ?? null,
    free_cash_flow: fcfM[y] ?? null,
  }));

  if (!latestRevYear) {
    for (let i = annuals.length - 1; i >= 0; i--) {
      if (annuals[i]!.revenue == null) continue;
      latestRevYear = fiscalYearLabel(annuals[i]!.year);
      break;
    }
  }

  if (
    price == null &&
    latestRev == null &&
    latestNi == null &&
    !annuals.length &&
    !screenerPl
  ) {
    throw new StockDataError(
      "missing_financial_data",
      yahooLimited
        ? `Yahoo rate-limited and Screener returned no usable financials for ${bare}`
        : `Yahoo returned no usable financials for ${symbol}`,
    );
  }

  const cagrOut: NapkinCagr = {
    revenue_2y: rev2.value,
    revenue_3y: rev3.value,
    revenue_5y: rev5.value,
    eps_2y: eps2.value,
    eps_3y: eps3.value,
    eps_5y: eps5.value,
    profit_3y: profit3.value,
    profit_5y: profit5.value,
  };

  const fiveYearCagrAvailable = Boolean(
    rev5.value != null || profit5.value != null || eps5.value != null,
  );
  const threeYearCagrAvailable = Boolean(
    rev3.value != null || profit3.value != null || eps3.value != null,
  );
  const data_quality = {
    annualPeriodsAvailable: annualPeriods,
    requiredFor3Y: REQUIRED_ANNUAL_POINTS_3Y,
    requiredFor5Y: REQUIRED_ANNUAL_POINTS_5Y,
    threeYearCagrAvailable,
    fiveYearCagrAvailable,
    cagr_5y_source: cagr5Source,
    reason: !income.length && !screenerPl
      ? REASON_NO_ANNUAL
      : fiveYearCagrAvailable
        ? yahooLimited
          ? `Data: Screener${cagr5Source === "groww" ? " + Groww" : ""} (Yahoo rate-limited)`
          : `Data: Yahoo Finance + ${cagr5Source === "groww" ? "Groww" : "Screener"}`
        : REASON_SHORT_5Y,
    reasons,
  };

  const listingMarket = resolveListingMarket(bare);

  const out: NapkinStockJson = {
    ok: true,
    error: null,
    error_code: null,
    company_name: name,
    ticker: bare,
    yf_symbol: symbol,
    listing_market: listingMarket,
    sector,
    fetched_at: new Date().toISOString(),
    price,
    market_cap: marketCap,
    pe,
    eps: trailingEpsFill,
    revenue: latestRev,
    revenue_year: latestRevYear,
    net_income: latestNi ?? null,
    ebitda: latestEbitda,
    ebitda_margin,
    free_cash_flow: fcfS.at(-1)?.[1] ?? toInr(fin.freeCashflow) ?? null,
    total_debt: totalDebt,
    debt_equity,
    cash: cashNow,
    eps_basis: epsBasis,
    is_lender: isLender(masterLabels().get(bare)?.industry ?? null, String(profile.industry || "") || null),
    shares_outstanding: num(stats.sharesOutstanding) ?? num(priceMod.sharesOutstanding),
    roe,
    roce,
    cagr: cagrOut,
    margin: {
      current: marginNow,
      "3y": meanRatio(niS, revenueS, 3),
      "5y": meanRatio(niS, revenueS, 5),
    },
    annuals,
    data_quality,
    warnings: [...new Set(warnings)],
  };
  stepTimes.set(out, tm);
  return out;
}
