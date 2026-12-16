/** Screener / TradingView / Web link helpers for NSE & BSE. */

import { canonicalTicker } from "@/lib/ticker-aliases";

const TV_CHART_BASE = "https://www.tradingview.com/chart/";
const NSE_MARKETS = new Set(["NSE", "NSE SME", "NATIONAL STOCK EXCHANGE"]);
const BSE_MARKETS = new Set([
  "BSE",
  "BSE SME",
  "BOMBAY STOCK EXCHANGE",
]);

function clean(value: string | null | undefined): string {
  return (value ?? "").trim();
}

function marketLooksBse(mk: string): boolean {
  const u = mk.toUpperCase();
  return BSE_MARKETS.has(u) || u.startsWith("BSE");
}

function marketLooksNse(mk: string): boolean {
  const u = mk.toUpperCase();
  return NSE_MARKETS.has(u) || u.startsWith("NSE");
}

/** Chart exchange from the listing market string passed by the caller. */
export function tradingviewExchange(
  _ticker: string,
  market?: string | null,
): "NSE" | "BSE" {
  const hint = clean(market);
  if (marketLooksBse(hint)) return "BSE";
  // Yahoo-style market tags or suffixes sometimes leak into the hint.
  if (/\.BO\b/i.test(hint) || /\bBOMBAY\b/i.test(hint)) return "BSE";
  if (marketLooksNse(hint)) return "NSE";
  return "NSE";
}

/** Unresolved BSE feed placeholder: BSE539760, BSE:539760, or bare 539760. */
export function isBsePlaceholderTicker(
  ticker: string | null | undefined,
): boolean {
  return /^(?:BSE[:\s-]*)?\d{5,7}$/i.test(clean(ticker));
}

/** Numeric scrip from a BSE placeholder ticker, else null. */
export function bseScripCodeFromTicker(
  ticker: string | null | undefined,
): string | null {
  const m = clean(ticker).match(/^(?:BSE[:\s-]*)?(\d{5,7})$/i);
  return m?.[1] ?? null;
}

/** BSE India quote page when we only know the numeric scrip. */
export function bseIndiaQuoteUrl(scripCode: string): string {
  return `https://www.bseindia.com/stock-share-price/stockreach_stock_price.aspx?scripcode=${encodeURIComponent(scripCode.trim())}`;
}

/** Deep-link into Governance map for an 8-digit DIN (person_id). */
export function governanceDinUrl(din: string): string | null {
  const digits = (din || "").replace(/\D/g, "");
  if (digits.length !== 8) return null;
  return governancePersonUrl(digits);
}

/** Deep-link into Governance map for a person (DIN or person_id). */
export function governancePersonUrl(personId: string): string {
  const id = (personId || "").trim();
  if (!id) return "/?tab=governance";
  return `/?tab=governance&personId=${encodeURIComponent(id)}`;
}

/** Deep-link into Governance map for a listed ticker. */
export function governanceCompanyUrl(ticker: string): string {
  const t = (ticker || "").trim().toUpperCase();
  if (!t) return "/?tab=governance";
  return `/?tab=governance&ticker=${encodeURIComponent(t)}`;
}

export function napkinUrl(ticker: string): string {
  const t = (ticker || "").trim().toUpperCase();
  // Napkin is the default home tab — no `?tab=napkin` (avoids title/URL flicker).
  if (!t) return "/";
  return `/?ticker=${encodeURIComponent(t)}`;
}

/** `NSE:CERA` / `BSE:500325` style symbol, or null for placeholders. */
export function tradingviewSymbol(
  ticker: string,
  market?: string | null,
): string | null {
  const sym = canonicalTicker(ticker);
  if (!sym) return null;
  if (bseScripCodeFromTicker(sym)) return null;
  const exchange = tradingviewExchange(sym, market);
  return `${exchange}:${sym}`;
}

/**
 * UI label for the listing venue (keeps NSE SME / BSE SME).
 * TradingView charts still use {@link tradingviewSymbol} (NSE/BSE only).
 */
export function listingDisplaySymbol(
  ticker: string,
  market?: string | null,
): string | null {
  const sym = canonicalTicker(ticker);
  if (!sym) return null;
  if (bseScripCodeFromTicker(sym)) return null;
  const hint = clean(market);
  if (/SME|EMERGE/i.test(hint)) {
    if (marketLooksBse(hint) || /^BSE\b/i.test(hint)) return `BSE SME:${sym}`;
    return `NSE SME:${sym}`;
  }
  if (marketLooksBse(hint)) return `BSE:${sym}`;
  if (marketLooksNse(hint)) return `NSE:${sym}`;
  return tradingviewSymbol(sym, market);
}

export function tradingviewUrl(
  ticker: string,
  market?: string | null,
): string {
  const sym = canonicalTicker(ticker);
  if (!sym) return TV_CHART_BASE;
  // Never send BSE###### placeholders to TV — they are not chart symbols.
  const scrip = bseScripCodeFromTicker(sym);
  if (scrip) return bseIndiaQuoteUrl(scrip);

  const tvSym = tradingviewSymbol(sym, market);
  if (!tvSym) return TV_CHART_BASE;
  return `${TV_CHART_BASE}?symbol=${encodeURIComponent(tvSym)}`;
}

/**
 * Equity chart/quote URL: TradingView when we have a real symbol,
 * BSE India when we only have a numeric scrip placeholder.
 */
export function equityChartUrl(
  ticker: string,
  market?: string | null,
): string {
  return tradingviewUrl(ticker, market);
}

export function screenerUrl(ticker: string): string {
  const sym = canonicalTicker(ticker);
  if (!sym) return "https://www.screener.in/";
  // Screener uses NSE-style symbols; skip placeholders.
  if (isBsePlaceholderTicker(sym)) return "https://www.screener.in/";
  return `https://www.screener.in/company/${sym}/`;
}

/**
 * Company page URL for fetch. Accepts NSE ticker or numeric BSE scrip
 * (Screener hosts some SME pages under the scrip code, not the NSE symbol).
 */
export function screenerCompanyPageUrl(
  key: string,
  opts?: { consolidated?: boolean },
): string {
  const raw = clean(key);
  if (!raw) return "https://www.screener.in/";
  const scrip = bseScripCodeFromTicker(raw);
  const sym = scrip || canonicalTicker(raw);
  if (!sym || (!scrip && isBsePlaceholderTicker(sym))) {
    return "https://www.screener.in/";
  }
  if (opts?.consolidated) {
    return `https://www.screener.in/company/${sym}/consolidated/`;
  }
  return `https://www.screener.in/company/${sym}/`;
}

/** Consolidated P&L — matches most screeners' default research view. */
export function screenerConsolidatedUrl(ticker: string): string {
  const sym = canonicalTicker(ticker);
  if (!sym) return "https://www.screener.in/";
  return `https://www.screener.in/company/${sym}/consolidated/`;
}

export function screenerConcallsUrl(ticker: string): string {
  const sym = canonicalTicker(ticker);
  if (!sym) return "https://www.screener.in/";
  return `https://www.screener.in/company/${sym}/#documents`;
}

export function websiteUrl(website: string | null | undefined): string | null {
  const w = clean(website);
  if (!w) return null;
  if (/^https?:\/\//i.test(w)) return w;
  return `https://${w}`;
}

/** Google query `{company} zauba corp` — same shape you type in the search box. */
export function zaubaCorpSearchQuery(companyName: string): string {
  return `${clean(companyName)} zauba corp`.replace(/\s+/g, " ").trim();
}

export function zaubaCorpGoogleUrl(companyName: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(zaubaCorpSearchQuery(companyName))}`;
}

export function zaubaCorpSiteSearchUrl(companyName: string): string {
  return `https://www.zaubacorp.com/companysearchresults/${encodeURIComponent(clean(companyName))}`;
}

/**
 * Zaubacorp company page: NAME-WITH-DASHES-CIN, the slug Zaubacorp itself uses
 * (VAIDYA-SANE-AYURVED-LABORATORIES-LIMITED-L73100PN1999PLC013509). Without a CIN
 * on file (Zaubacorp blocks server lookups) a Google search that lands on its page.
 */
export function zaubaUrl(name: string, cin: string | null | undefined): string {
  const slug = clean(name)
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/\bLTD\b\.?/g, "LIMITED")
    .replace(/\bPVT\b\.?/g, "PRIVATE")
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const c = String(cin || "").trim().toUpperCase();
  if (/^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/.test(c)) return `https://www.zaubacorp.com/${slug}-${c}`;
  return `https://www.google.com/search?q=${encodeURIComponent(`site:zaubacorp.com ${clean(name)}`)}`;
}

export type ResearchLinks = {
  web: string | null;
  sc: string;
  tv: string;
};

export function researchLinks(
  ticker: string,
  market?: string | null,
  website?: string | null,
): ResearchLinks {
  return {
    web: websiteUrl(website),
    sc: screenerUrl(ticker),
    tv: tradingviewUrl(ticker, market),
  };
}
