/**
 * Screener.in shareholding pattern for Management Score.
 */
import * as cheerio from "cheerio";
import { fetchScreenerCompanyHtml, stockBlockedUntil } from "./screener-fetch";
import {
  parseScreenerSectionTable,
  pickScreenerRow,
} from "./screener-annual";
import { openSqliteNamed } from "./sqlite-utils";

const CACHE_MS = 7 * 24 * 60 * 60 * 1000;
/** Page had no shareholding table: wait this long before asking again. */
const EMPTY_RETRY_MS = 24 * 60 * 60 * 1000;
const BLOCK_MS = 6 * 60 * 60 * 1000;

export type ScreenerShareholding = {
  dates: string[];
  promoters: Array<number | null>;
  fii: Array<number | null>;
  dii: Array<number | null>;
  public: Array<number | null>;
  shareholders: Array<number | null>;
  /** Latest promoter pledge % when disclosed (0 = none). */
  pledged_pct: number | null;
  /** Screener's yearly shareholding table (~10 years). Missing on old cache rows. */
  yearly_dates?: string[];
  promoters_yearly?: Array<number | null>;
};

type CacheRow = {
  sh_json: string;
  fetched_at: string;
  blocked_until: string | null;
};

function empty(): ScreenerShareholding {
  return {
    dates: [],
    promoters: [],
    fii: [],
    dii: [],
    public: [],
    shareholders: [],
    pledged_pct: null,
  };
}

function ensureSchema(): void {
  const db = openSqliteNamed("metrics.db", { readonly: false, wal: true });
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS screener_shareholding_cache (
        ticker TEXT PRIMARY KEY,
        sh_json TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        blocked_until TEXT
      );
    `);
  } finally {
    db.close();
  }
}

function readCache(
  ticker: string,
  opts?: { allowExpired?: boolean },
): ScreenerShareholding | "blocked" | null {
  ensureSchema();
  const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
  try {
    const row = db
      .prepare(
        `SELECT sh_json, fetched_at, blocked_until FROM screener_shareholding_cache WHERE ticker = ?`,
      )
      .get(ticker.toUpperCase()) as CacheRow | undefined;
    if (!row) return null;
    if (row.blocked_until && Date.parse(row.blocked_until) > Date.now()) {
      return "blocked";
    }
    if (
      opts?.allowExpired ||
      Date.now() - Date.parse(row.fetched_at) < CACHE_MS
    ) {
      return JSON.parse(row.sh_json) as ScreenerShareholding;
    }
    return null;
  } finally {
    db.close();
  }
}

function writeCache(
  ticker: string,
  series: ScreenerShareholding,
  blockedUntil?: string | null,
): void {
  ensureSchema();
  const db = openSqliteNamed("metrics.db", { readonly: false, wal: true });
  try {
    db.prepare(
      `INSERT INTO screener_shareholding_cache (ticker, sh_json, fetched_at, blocked_until)
       VALUES (@ticker, @sh_json, @fetched_at, @blocked_until)
       ON CONFLICT(ticker) DO UPDATE SET
         sh_json = excluded.sh_json,
         fetched_at = excluded.fetched_at,
         blocked_until = excluded.blocked_until`,
    ).run({
      ticker: ticker.toUpperCase(),
      sh_json: JSON.stringify(series),
      fetched_at: new Date().toISOString(),
      blocked_until: blockedUntil ?? null,
    });
  } finally {
    db.close();
  }
}

function align(
  n: number,
  vals: Array<number | null> | null,
): Array<number | null> {
  return (vals ?? Array(n).fill(null)).slice(0, n);
}

/**
 * Promoter pledge as a % of the promoters' own shares (Screener's wording:
 * "Promoters have pledged 87.4% of their holding"). Not % of the company.
 */
export function parsePledgeFromHtml(html: string): number | null {
  const text = html.replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/\s+/g, " ");
  const num = (v: string | undefined) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
  };
  // 1) Screener's own sentence.
  const own = text.match(/promoters?\s+ha(?:ve|s)\s+pledged\s+(\d+(?:\.\d+)?)\s*%\s+of\s+their\s+holding/i);
  if (own) return num(own[1]);
  // 2) A change line ("… pledge … from 30% to 10%") — the new figure counts.
  const change = text.match(/pledg[^.%]{0,80}?from\s+\d+(?:\.\d+)?\s*%\s+to\s+(\d+(?:\.\d+)?)\s*%/i);
  if (change) return num(change[1]);
  // 3) Generic fallback.
  const m = text.match(/pledged[^%.]{0,80}?(\d+(?:\.\d+)?)\s*%|(\d+(?:\.\d+)?)\s*%[^%.]{0,40}?pledged/i);
  if (!m) {
    if (/no\s+pledged|pledged\s*[:=]\s*0|pledged.*?none/i.test(text)) return 0;
    return null;
  }
  return num(m[1] || m[2]);
}

export function parseScreenerShareholdingHtml(html: string): ScreenerShareholding {
  const out = empty();
  if (/captcha|access denied|rate limit/i.test(html)) return out;
  const $ = cheerio.load(html);
  // One column is valid: a company listed this quarter has a single filing.
  const section = parseScreenerSectionTable($, "shareholding", 1);
  if (!section?.dates.length) return out;
  const n = section.dates.length;
  const promoters = pickScreenerRow(section.rows, [/^Promoters?\b/i]);
  const fii = pickScreenerRow(section.rows, [/^FIIs?\b/i, /^FPI\b/i]);
  const dii = pickScreenerRow(section.rows, [/^DIIs?\b/i]);
  const pub = pickScreenerRow(section.rows, [/^Public\b/i]);
  const holders = pickScreenerRow(section.rows, [
    /^No\.?\s*of\s*Shareholders\b/i,
    /^Number of Shareholders\b/i,
  ]);
  // Yearly table (#yearly-shp) — Screener's ~10-year promoter history.
  const yearly = parseScreenerSectionTable($, "yearly-shp", 1);
  const promYearly = yearly ? pickScreenerRow(yearly.rows, [/^Promoters?\b/i]) : null;
  let pledged = parsePledgeFromHtml(html);
  // Screener often omits pledge row when 0 — treat usable promoter series as 0 pledge.
  if (pledged == null && promoters?.some((v) => v != null)) pledged = 0;

  return {
    dates: section.dates.slice(0, n),
    promoters: align(n, promoters),
    fii: align(n, fii),
    dii: align(n, dii),
    public: align(n, pub),
    shareholders: align(n, holders),
    pledged_pct: pledged,
    yearly_dates: yearly?.dates ?? [],
    promoters_yearly: yearly ? align(yearly.dates.length, promYearly) : [],
  };
}

function usable(s: ScreenerShareholding): boolean {
  return s.promoters.some((v) => v != null) || s.shareholders.some((v) => v != null);
}

/** Parse + cache shareholding from an already-fetched company page (no HTTP). */
export function ingestShareholdingHtml(ticker: string, html: string): boolean {
  const key = ticker.trim().toUpperCase();
  if (!key || !html) return false;
  const series = parseScreenerShareholdingHtml(html);
  if (usable(series)) {
    writeCache(key, series);
    return true;
  }
  return false;
}

/** Latest promoter holding % from the saved shareholding (age ignored; no fetch), or null. */
export function cachedPromoterPct(ticker: string): number | null {
  try {
    const cached = readCache(ticker, { allowExpired: true });
    if (!cached || cached === "blocked") return null;
    for (let i = cached.promoters.length - 1; i >= 0; i--) {
      const v = cached.promoters[i];
      if (v != null && Number.isFinite(v)) return v;
    }
    return null;
  } catch {
    return null;
  }
}

/** True when a usable shareholding row is cached (age ignored). */
export function hasUsableShareholdingCache(ticker: string): boolean {
  const cached = readCache(ticker, { allowExpired: true });
  return !!(cached && cached !== "blocked" && usable(cached));
}

/** True when shareholding was fetched within `ms` (default: normal cache TTL). */
export function shareholdingFetchedWithin(
  ticker: string,
  ms = CACHE_MS,
): boolean {
  try {
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      const r = db
        .prepare(`SELECT fetched_at FROM screener_shareholding_cache WHERE ticker = ?`)
        .get(ticker.trim().toUpperCase()) as { fetched_at: string } | undefined;
      return !!r && Date.now() - Date.parse(r.fetched_at) < ms;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

export async function fetchScreenerShareholding(
  ticker: string,
  opts?: { force?: boolean },
): Promise<ScreenerShareholding> {
  const key = ticker.trim().toUpperCase();
  if (!key) return empty();

  if (!opts?.force) {
    const cached = readCache(key);
    if (cached === "blocked") return empty();
    if (cached && usable(cached)) return cached;
  }

  try {
    const html = await fetchScreenerCompanyHtml(key, { consolidated: true });
    const series = parseScreenerShareholdingHtml(html);
    // Nothing usable: remember that for a day so every page view does not
    // ask Screener again for the same empty table.
    if (usable(series)) writeCache(key, series);
    else writeCache(key, empty(), new Date(Date.now() + EMPTY_RETRY_MS).toISOString());
    return series;
  } catch (err) {
    // Pause / rate-limit: keep any usable cache (even age-expired). Do not
    // overwrite good shareholding with an empty blocked row.
    const cached = readCache(key, { allowExpired: true });
    if (cached && cached !== "blocked" && usable(cached)) return cached;
    const msg = err instanceof Error ? err.message : String(err);
    if (/blocked|429|403|captcha/i.test(msg) && !(err instanceof Error && err.name === "ScreenerPausedError")) {
      writeCache(key, empty(), stockBlockedUntil());
    }
    return empty();
  }
}
