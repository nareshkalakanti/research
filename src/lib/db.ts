import { cleanAboutText, cleanHeadline } from "./about-clean";
import Database from "better-sqlite3";
import { loadStockMaster, masterLabels } from "./stock-master";
import fs from "fs";
import path from "path";
import { researchLinks } from "./links";
import { loadMetricsMap } from "./metrics";
import { openSqliteNamed, isSqliteCorrupt, removeWalSidecars } from "./sqlite-utils";
import {
  dropIfConflictsListing,
  listingAboutCorpus,
} from "./listing-extract-trust";

const DATA_DIR = path.join(process.cwd(), "data");

export type CompanyRow = {
  ticker: string;
  name: string;
  market: string;
  website: string | null;
  about: string | null;
  /** Yahoo long business summary — brand lists often live here. */
  yf_about: string | null;
  scraped_about: string | null;
  scraped_about_clean: string | null;
  llm_about: string | null;
  scrape_source_url: string | null;
  headquarters: string | null;
  ceo: string | null;
  managing_director: string | null;
  founded_year: string | null;
  /** Parent / promoter group from cleaned scrape (not listing sector). */
  group_name: string | null;
  /** Mergers, demergers, renames from cleaned scrape. */
  recent_moves: string | null;
  /** Cleaned scrape: products / end markets / business model. */
  products: string | null;
  end_markets: string | null;
  business_model: string | null;
  sector: string | null;
  sub_sector: string | null;
  price: number | null;
  mcap_cr: number | null;
  search_text: string;
  /** About + Yahoo only — used by Theme Scanner (no website scrape). */
  theme_search_text: string;
  /** Same sources as theme_search_text + optional cleaned website summary for LLM briefs. */
  dossier_text: string;
  web: string | null;
  sc: string;
  tv: string;
};

let aboutDb: Database.Database | null = null;
let govDb: Database.Database | null = null;
let cache: { at: number; rows: CompanyRow[]; sig: string } | null = null;
const CACHE_MS = 5 * 60_000;

/** Databases the company list is built from. */
const LIST_INPUTS = ["company_about.db", "governance.db", "metrics.db", "scraper.db", "stock_master.db"];

/**
 * Cheap change check for the list's inputs: each file's mtime + size, plus its WAL
 * when the WAL holds data (an empty WAL is touched on every open, so it is ignored).
 */
function listInputsSignature(): string {
  const stat = (f: string): string => {
    try {
      const s = fs.statSync(path.join(DATA_DIR, f));
      return `${s.mtimeMs}:${s.size}`;
    } catch {
      return "-";
    }
  };
  return LIST_INPUTS.map((f) => {
    const wal = stat(`${f}-wal`);
    return `${f}=${stat(f)}${wal === "-" || wal.endsWith(":0") ? "" : `+${wal}`}`;
  }).join("|");
}
let scrapeSourceCache: Map<string, string> | null = null;

function loadScrapeSourceMap(): Map<string, string> {
  if (scrapeSourceCache) return scrapeSourceCache;
  scrapeSourceCache = new Map();
  const scrapePath = path.join(DATA_DIR, "scraper.db");
  if (!fs.existsSync(scrapePath)) return scrapeSourceCache;
  let db: Database.Database | null = null;
  try {
    db = openSqliteNamed("scraper.db", { readonly: true, fileMustExist: true });
    const cols = db.prepare(`PRAGMA table_info(company_scrape)`).all() as Array<{
      name: string;
    }>;
    if (!cols.some((c) => c.name === "source_url")) return scrapeSourceCache;
    for (const r of db
      .prepare(
        `SELECT ticker, source_url FROM company_scrape
         WHERE TRIM(COALESCE(source_url, '')) != ''`,
      )
      .all() as Array<{ ticker: string; source_url: string }>) {
      scrapeSourceCache.set(r.ticker.toUpperCase(), r.source_url.trim());
    }
  } catch (err) {
    console.error(
      "[db] scraper.db unavailable — continuing without scrape URLs:",
      err instanceof Error ? err.message : err,
    );
    scrapeSourceCache = new Map();
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
  return scrapeSourceCache;
}

function openReadonly(name: string): Database.Database {
  return openSqliteNamed(name, { readonly: true, fileMustExist: true });
}

function resetAboutHandle(): void {
  try {
    aboutDb?.close();
  } catch {
    /* ignore */
  }
  aboutDb = null;
  cache = null;
  removeWalSidecars(path.join(DATA_DIR, "company_about.db"));
}

function getAbout(): Database.Database {
  if (aboutDb) {
    try {
      aboutDb.prepare("SELECT 1").get();
      return aboutDb;
    } catch (err) {
      if (!isSqliteCorrupt(err)) throw err;
      resetAboutHandle();
    }
  }
  try {
    aboutDb = openReadonly("company_about.db");
    return aboutDb;
  } catch (err) {
    if (!isSqliteCorrupt(err)) throw err;
    resetAboutHandle();
    aboutDb = openReadonly("company_about.db");
    return aboutDb;
  }
}

function getGov(): Database.Database | null {
  if (govDb) return govDb;
  try {
    govDb = openReadonly("governance.db");
    return govDb;
  } catch {
    return null;
  }
}

type RawAbout = {
  ticker: string;
  name: string | null;
  market: string;
  website: string | null;
  about: string | null;
  yf_about: string | null;
  llm_about: string | null;
  scraped_about: string | null;
  scraped_about_clean: string | null;
  company_sector: string | null;
  company_industry: string | null;
  headquarters: string | null;
  ceo: string | null;
  managing_director: string | null;
  founded_year: string | null;
  products: string | null;
  end_markets: string | null;
  theme_tags: string | null;
  group_name: string | null;
  recent_moves: string | null;
  business_model: string | null;
};

function normalizeForDedupe(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * When true, LLM-cleaned website prose joins Theme Scanner keyword corpus.
 * Default on when scraped_about_clean exists; set USE_CLEAN_SCRAPE_IN_THEMES=0 to disable.
 */
export function useCleanScrapeInThemes(): boolean {
  const v = process.env.USE_CLEAN_SCRAPE_IN_THEMES?.trim().toLowerCase();
  if (v === "0" || v === "false" || v === "no") return false;
  return true;
}

/**
 * Merge manual, Yahoo, LLM about, and cleaned website summary.
 * Raw website scrapes stay out — nav junk (e.g. a footer “aerospace”) poisoned Theme Scanner.
 */
export function mergeAboutSourcesForThemeSearch(row: {
  about: string | null;
  yf_about: string | null;
  llm_about?: string | null;
  scraped_about?: string | null;
  scraped_about_clean?: string | null;
}): string {
  const sources: Array<string | null> = [
    row.about,
    row.yf_about,
    row.llm_about ?? null,
  ];
  if (useCleanScrapeInThemes()) {
    const listing = listingAboutCorpus(row);
    const trusted = dropIfConflictsListing(listing, row.scraped_about_clean);
    const clean = (trusted ?? "").trim();
    // Cap length so Theme/Scan company cache stays fast after bulk clean imports.
    sources.push(clean.length > 900 ? clean.slice(0, 900) : clean || null);
  }
  const filtered = sources
    .map(nonempty)
    .filter((t): t is string => !!t && t.length >= 40);

  const kept: string[] = [];
  for (const text of filtered) {
    const norm = normalizeForDedupe(text);
    const probe = norm.slice(0, Math.min(norm.length, 240));
    const duplicate = kept.some((k) => {
      const kn = normalizeForDedupe(k);
      return kn.includes(probe) || norm.includes(kn.slice(0, Math.min(kn.length, 240)));
    });
    if (!duplicate) kept.push(text);
  }
  return kept.join("\n\n");
}

/**
 * Merge manual, Yahoo, and website-scrape prose for general keyword search.
 * Display still uses {@link pickAboutText}; theme matching uses {@link mergeAboutSourcesForThemeSearch}.
 */
export function mergeAboutSourcesForSearch(row: {
  about: string | null;
  yf_about: string | null;
  scraped_about: string | null;
}): string {
  const listing = listingAboutCorpus(row);
  const rawScrape = dropIfConflictsListing(listing, row.scraped_about);
  const scrape = looksLikeNavJunk(rawScrape ?? "")
    ? extractWebsiteSignal(rawScrape)
    : rawScrape;
  const sources = [row.about, row.yf_about, scrape]
    .map(nonempty)
    .filter(
      (t): t is string => !!t && t.length >= 40,
    );

  const kept: string[] = [];
  for (const text of sources) {
    const norm = normalizeForDedupe(text);
    const probe = norm.slice(0, Math.min(norm.length, 240));
    const duplicate = kept.some((k) => {
      const kn = normalizeForDedupe(k);
      return kn.includes(probe) || norm.includes(kn.slice(0, Math.min(kn.length, 240)));
    });
    if (!duplicate) kept.push(text);
  }
  return kept.join("\n\n");
}

function trustedScrapeFields(row: RawAbout): Pick<
  RawAbout,
  | "scraped_about"
  | "scraped_about_clean"
  | "products"
  | "end_markets"
  | "business_model"
  | "llm_about"
> {
  const listing = listingAboutCorpus(row);
  return {
    scraped_about: dropIfConflictsListing(listing, row.scraped_about),
    scraped_about_clean: dropIfConflictsListing(
      listing,
      row.scraped_about_clean,
    ),
    // Short AI fields: drop "not specified in the text" placeholders and shared template headlines.
    products: cleanAboutText(dropIfConflictsListing(listing, row.products)),
    end_markets: cleanAboutText(dropIfConflictsListing(listing, row.end_markets)),
    business_model: cleanHeadline(dropIfConflictsListing(listing, row.business_model)),
    llm_about: dropIfConflictsListing(listing, row.llm_about),
  };
}

function buildThemeSearchText(
  row: RawAbout,
  sector?: string | null,
  sub?: string | null,
): string {
  const trusted = trustedScrapeFields(row);
  const aboutCorpus = mergeAboutSourcesForThemeSearch({
    ...row,
    ...trusted,
  });
  return [
    row.headquarters,
    row.name,
    row.ticker,
    aboutCorpus,
    trusted.products,
    trusted.end_markets,
    row.group_name,
    row.recent_moves,
    trusted.business_model,
    row.theme_tags,
    sector,
    sub,
    row.headquarters,
  ]
    .filter(Boolean)
    .join(" \n ");
}

function buildSearchText(
  row: RawAbout,
  sector?: string | null,
  sub?: string | null,
): string {
  const trusted = trustedScrapeFields(row);
  const aboutCorpus = mergeAboutSourcesForSearch({ ...row, ...trusted });
  // HQ first so location themes (e.g. Mumbai) can AND with about terms.
  return [
    row.headquarters,
    row.name,
    row.ticker,
    aboutCorpus,
    trusted.products,
    trusted.end_markets,
    row.group_name,
    row.recent_moves,
    trusted.business_model,
    row.theme_tags,
    sector,
    sub,
    row.headquarters,
  ]
    .filter(Boolean)
    .join(" \n ");
}

/** Rich text for LLM business briefs — Theme Scanner corpus plus cleaned website summary. */
export function buildCompanyDossierText(row: {
  name: string;
  ticker: string;
  market: string;
  sector: string | null;
  sub_sector: string | null;
  headquarters: string | null;
  mcap_cr: number | null;
  theme_search_text: string;
  scraped_about_clean: string | null;
  group_name?: string | null;
  recent_moves?: string | null;
  products?: string | null;
  end_markets?: string | null;
  business_model?: string | null;
}): string {
  const header = [
    `${row.name} (${row.ticker}) · ${row.market}`,
    row.sector || row.sub_sector
      ? `Sector: ${[row.sector, row.sub_sector].filter(Boolean).join(" / ")}`
      : null,
    row.group_name ? `Group: ${row.group_name}` : null,
    row.recent_moves ? `Recent moves: ${row.recent_moves}` : null,
    row.business_model ? `Business model: ${row.business_model}` : null,
    row.products ? `Products: ${row.products}` : null,
    row.end_markets ? `End markets: ${row.end_markets}` : null,
    row.headquarters ? `HQ: ${row.headquarters}` : null,
    row.mcap_cr != null ? `Mcap: ₹${Math.round(row.mcap_cr)} Cr` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const blocks = [header];
  const themeText = row.theme_search_text?.trim();
  if (themeText) blocks.push(`Company profile:\n${themeText.slice(0, 4500)}`);

  const clean = row.scraped_about_clean?.trim();
  if (clean && clean.length >= 80 && !looksLikeNavJunk(clean)) {
    const normTheme = normalizeForDedupe(themeText ?? "");
    const probe = normalizeForDedupe(clean).slice(0, Math.min(220, clean.length));
    if (!probe || !normTheme.includes(probe)) {
      blocks.push(`Website summary (cleaned):\n${clean.slice(0, 2200)}`);
    }
  }

  return blocks.join("\n\n");
}

function loadGovMap() {
  const govMap = new Map<
    string,
    { sector: string | null; industry: string | null; sub_sector: string | null }
  >();

  const gov = getGov();
  if (gov) {
    const rows = gov
      .prepare(`SELECT ticker, sector, industry, sub_sector FROM companies`)
      .all() as Array<{
      ticker: string;
      sector: string | null;
      industry: string | null;
      sub_sector: string | null;
    }>;
    for (const r of rows) govMap.set(r.ticker, r);
  }

  return govMap;
}

function enrichAll(rows: RawAbout[]): CompanyRow[] {
  const govMap = loadGovMap();
  const metricsMap = loadMetricsMap();
  const scrapeSources = loadScrapeSourceMap();
  const master = masterLabels();

  return rows.map((row) => {
    const ml = master.get(row.ticker.toUpperCase());
    const g = govMap.get(row.ticker);
    const m = metricsMap.get(row.ticker.toUpperCase());

    // StockScans only (via stock master). No classifications / Yahoo / gov fallbacks.
    const sector = nonempty(ml?.sector) || null;
    const sub_sector = nonempty(ml?.industry) || null;

    const links = researchLinks(row.ticker, row.market, row.website);
    const about = pickAboutText(row);
    const name = resolveCompanyName(row, about);
    const trusted = trustedScrapeFields(row);
    const searchRow = { ...row, name, ...trusted };

    const theme_search_text = buildThemeSearchText(searchRow, sector, sub_sector);

    const enriched = {
      ticker: row.ticker,
      name,
      market: row.market,
      website: row.website,
      about,
      yf_about: nonempty(row.yf_about),
      scraped_about: nonempty(trusted.scraped_about),
      scraped_about_clean: nonempty(trusted.scraped_about_clean),
      llm_about: nonempty(trusted.llm_about),
      scrape_source_url: scrapeSources.get(row.ticker.toUpperCase()) ?? null,
      headquarters: nonempty(row.headquarters),
      ceo: nonempty(row.ceo),
      managing_director: nonempty(row.managing_director),
      founded_year: nonempty(row.founded_year),
      group_name: nonempty(row.group_name),
      recent_moves: nonempty(row.recent_moves),
      products: nonempty(trusted.products),
      end_markets: nonempty(trusted.end_markets),
      business_model: nonempty(trusted.business_model),
      sector,
      sub_sector,
      price: m?.price ?? null,
      mcap_cr: m?.market_cap_cr ?? null,
      search_text: buildSearchText(searchRow, sector, sub_sector),
      theme_search_text,
      web: links.web,
      sc: links.sc,
      tv: links.tv,
    };

    return {
      ...enriched,
      dossier_text: buildCompanyDossierText(enriched),
    };
  });
}

function nonempty(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  return s || null;
}

/** BSE sometimes stores SCRIP_CD (e.g. 1201) instead of Issuer_Name in `name`. */
function looksLikeScripCodeName(name: string | null | undefined): boolean {
  const n = (name ?? "").trim();
  return /^\d{1,6}$/.test(n);
}

/** Placeholder when ingest left ticker (or empty) as the company name. */
function looksLikeTickerAsName(
  name: string | null | undefined,
  ticker: string,
): boolean {
  const n = (name ?? "").trim();
  if (!n) return true;
  return n.toUpperCase() === ticker.trim().toUpperCase();
}

/** Parse "Acme Widgets Limited designs…" from Yahoo/BSE about prose. */
export function nameFromAboutText(
  about: string | null | undefined,
): string | null {
  const text = (about ?? "").trim();
  if (text.length < 20) return null;
  // Prefer legal-entity end (Limited/Ltd) so "X Limited, a Y company, provides…" stays short.
  const legal = text.match(
    /^([A-Z][\w.'’\-]*(?:\s+(?:&|and|[A-Z][\w.'’\-]*))*\s+(?:Limited|Ltd\.?|LLP|PLC))\b/,
  );
  if (legal?.[1]) return legal[1].trim();
  const m = text.match(
    /^(.{3,120}?)\s+(designs|engages|operates|provides|manufactures|develops|offers|is an|is a|specializes|focuses|distributes|produces|supplies|markets|trades in)\b/i,
  );
  const raw = m?.[1]?.trim() || null;
  if (!raw) return null;
  // Drop trailing ", a … company" clause if the verb path over-captured.
  const cut = raw.split(/,\s+a\s+/i)[0]?.trim();
  return cut || raw;
}

function resolveCompanyName(row: RawAbout, about: string | null): string {
  const stored = nonempty(row.name);
  const needsParse =
    !stored ||
    looksLikeScripCodeName(stored) ||
    looksLikeTickerAsName(stored, row.ticker);
  if (!needsParse && stored) return stored;
  const parsed = nameFromAboutText(about ?? row.about ?? row.yf_about);
  if (parsed) return parsed;
  return stored || row.ticker;
}

/** Nav-scrape / menu dump heuristic (e.g. "About Us Investor Relations Career…"). */
export function looksLikeNavJunk(text: string): boolean {
  const t = text.trim();
  if (t.length < 80) return false;
  const navHits = (
    t.match(
      /\b(About Us|Investor Relations|Board of Directors|Corporate Governance|Press and Media|Leadership Team|Our Vision|Policy & Disclosure|Career|CSR)\b/gi,
    ) || []
  ).length;
  if (navHits >= 3) return true;
  // Dense Title-Case tokens without sentence punctuation
  const sentences = (t.match(/[.!?]/g) || []).length;
  const words = t.split(/\s+/).length;
  if (words > 40 && sentences === 0 && navHits >= 2) return true;
  return false;
}

function isNavLine(line: string): boolean {
  const t = line.trim();
  if (t.length < 20) return true;
  if (
    /^(home|about(\s+us)?|contact|careers?|investors?|login|menu|search|privacy|cookies?)$/i.test(
      t,
    )
  ) {
    return true;
  }
  const navHits = (
    t.match(
      /\b(About Us|Investor Relations|Board of Directors|Corporate Governance|Press and Media|Leadership Team|Careers?|CSR|Cookie)\b/gi,
    ) || []
  ).length;
  return navHits >= 2 && t.length < 140;
}

/**
 * Pull usable business prose out of a raw website scrape (menus, IR chrome).
 * Used when cleaned scrape is missing so search can still hit CDMO/CRAMS etc.
 */
export function extractWebsiteSignal(
  raw: string | null | undefined,
  maxLen = 2800,
): string {
  const t = (raw ?? "").trim();
  if (t.length < 40) return "";

  const lines = t
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length >= 24 && !isNavLine(l));

  let out = lines.join(" ").replace(/\s+/g, " ").trim();
  if (out.length < 80) {
    const sentences = t
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter((s) => s.length > 48 && !isNavLine(s));
    out = sentences.join(" ").replace(/\s+/g, " ").trim();
  }
  if (out.length < 80 && !looksLikeNavJunk(t)) {
    out = t.replace(/\s+/g, " ").trim();
  }
  if (out.length <= maxLen) return out;
  return `${out.slice(0, maxLen).trim()}…`;
}

/** Prose usable as company about (Yahoo, manual, scraped, etc.). */
export function hasUsableAboutText(text: string | null | undefined): boolean {
  const t = nonempty(text);
  if (!t || t.length < 40) return false;
  if (looksLikeNavJunk(t)) return false;
  return true;
}

/** Yahoo Finance longBusinessSummary is usable (website scrape not needed). */
export function hasUsableYfAbout(row: {
  yf_about: string | null;
}): boolean {
  return hasUsableAboutText(row.yf_about);
}

/**
 * Display About only (Screener manual + Yahoo). Website scrape stays on the Website tab;
 * general search uses {@link mergeAboutSourcesForSearch}; Theme Scanner uses {@link mergeAboutSourcesForThemeSearch}.
 * Prefer the longest clean prose — short Screener blurbs must not hide Yahoo's full summary.
 */
/**
 * Display about: prefer a short curated blurb over a long Yahoo/scrape dump.
 * Order: llm_about → about → yf_about (first usable, non-nav text).
 * Theme/search still merge sources via {@link mergeAboutSourcesForThemeSearch}.
 */
export function pickAboutText(row: {
  about: string | null;
  yf_about?: string | null;
  llm_about?: string | null;
  scraped_about?: string | null;
}): string | null {
  const about = nonempty(row.about);
  const yf = nonempty(row.yf_about);
  const llm = nonempty(row.llm_about);

  const usable = (t: string | null | undefined) =>
    t && !looksLikeNavJunk(t) ? t : null;

  return usable(llm) || usable(about) || usable(yf) || llm || about || yf || null;
}

/** Drop in-memory company cache (call after Yahoo fill / website scrape). */
export function invalidateCompanyCache(): void {
  cache = null;
  scrapeSourceCache = null;
  try {
    aboutDb?.close();
  } catch {
    /* ignore */
  }
  aboutDb = null;
  try {
    govDb?.close();
  } catch {
    /* ignore */
  }
  govDb = null;
}

/** Ticker / name / site only — skip enrichAll (theme corpus + metrics). */
/**
 * Tickers marked delisted / renamed by the daily listing sync
 * (lib/listing-sync.ts). They stay in the DBs but leave the universe.
 */
function inactiveTickers(db: ReturnType<typeof getAbout>): Set<string> {
  try {
    const has = db
      .prepare(
        `SELECT 1 FROM sqlite_master WHERE type='table' AND name='listing_status'`,
      )
      .get();
    if (!has) return new Set();
    return new Set(
      (db.prepare(`SELECT UPPER(ticker) AS t FROM listing_status`).all() as Array<{
        t: string;
      }>).map((r) => r.t),
    );
  } catch {
    return new Set();
  }
}

/** Delisted / renamed tickers (listing sync), upper-case. */
export function inactiveListingTickerSet(): Set<string> {
  return inactiveTickers(getAbout());
}

export function listListingCompaniesLite(): Array<{
  ticker: string;
  name: string;
  market: string;
  website: string | null;
}> {
  const rows = getAbout()
    .prepare(
      `SELECT ticker, name, market, website FROM company_about ORDER BY ticker`,
    )
    .all() as Array<{
      ticker: string;
      name: string | null;
      market: string;
      website: string | null;
    }>;
  const seen = inactiveTickers(getAbout());
  const out: Array<{
    ticker: string;
    name: string;
    market: string;
    website: string | null;
  }> = [];
  for (const r of rows) {
    const ticker = (r.ticker || "").trim().toUpperCase();
    if (!ticker || seen.has(ticker)) continue;
    seen.add(ticker);
    out.push({
      ticker,
      name: (r.name || ticker).trim() || ticker,
      market: r.market || "",
      website: r.website,
    });
  }
  return out;
}

let refreshQueued = false;

/** All companies. In-app writes call invalidateCompanyCache(); the timer only
 *  catches outside changes, so a stale list is served at once and rebuilt in
 *  the background (the rebuild takes ~1 s and used to stall a request every
 *  30 s). */
export function loadAllCompanies(): CompanyRow[] {
  const now = Date.now();
  if (cache) {
    if (now - cache.at >= CACHE_MS && !refreshQueued) {
      // The rebuild takes seconds and blocks every request: skip it when no input changed.
      // (Writes through the app call invalidateCompanyCache, which rebuilds on next read.)
      if (listInputsSignature() === cache.sig) {
        cache.at = now;
        return cache.rows;
      }
      refreshQueued = true;
      setTimeout(() => {
        try {
          const prev = cache;
          cache = null;
          try {
            buildAllCompanies();
          } catch {
            cache = prev;
          }
        } finally {
          refreshQueued = false;
        }
      }, 0);
    }
    return cache.rows;
  }
  return buildAllCompanies();
}

function buildAllCompanies(): CompanyRow[] {
  const now = Date.now();
  const sig = listInputsSignature(); // taken before reading, so a write during the build triggers the next one

  const sql = `SELECT ticker, name, market, website, about, yf_about, scraped_about,
              scraped_about_clean, llm_about,
              company_sector, company_industry, headquarters,
              ceo, managing_director, founded_year,
              products, end_markets, theme_tags,
              group_name, recent_moves, business_model
       FROM company_about ORDER BY ticker`;
  let unique: RawAbout[] = [];
  try {
    const db = getAbout();
    const rows = db.prepare(sql).all() as RawAbout[];
    // Pre-seeding `seen` drops delisted / renamed tickers from the universe.
    const seen = inactiveTickers(db);
    for (const row of rows) {
      const key = row.ticker.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(row);
    }
  } catch (err) {
    if (!isSqliteCorrupt(err)) throw err;
    resetAboutHandle();
    const db = getAbout();
    const rows = db.prepare(sql).all() as RawAbout[];
    const seen = inactiveTickers(db);
    for (const row of rows) {
      const key = row.ticker.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(row);
    }
  }
  // stock_master is the full universe (~6k). Names without a company_about row
  // join as bare rows so scans / lists cover every active listing.
  const have = new Set(unique.map((r) => r.ticker.toUpperCase()));
  let delisted = new Set<string>();
  try {
    delisted = inactiveTickers(getAbout());
  } catch {
    /* ignore */
  }
  for (const m of loadStockMaster().values()) {
    const key = m.ticker.toUpperCase();
    if (!m.active || have.has(key) || delisted.has(key)) continue;
    have.add(key);
    unique.push({
      ticker: m.ticker,
      name: m.name,
      market: m.exchange || "NSE",
      website: null,
      about: null,
      yf_about: null,
      llm_about: null,
      scraped_about: null,
      scraped_about_clean: null,
      company_sector: m.sector,
      company_industry: m.industry,
      headquarters: null,
      ceo: null,
      managing_director: null,
      founded_year: null,
      products: null,
      end_markets: null,
      theme_tags: null,
      group_name: null,
      recent_moves: null,
      business_model: null,
    });
  }
  unique.sort((a, b) =>
    (a.name || a.ticker).localeCompare(b.name || b.ticker, undefined, {
      sensitivity: "base",
    }),
  );

  const enriched = enrichAll(unique);
  cache = { at: now, rows: enriched, sig };
  return enriched;
}

export function marketCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const c of loadAllCompanies()) {
    counts[c.market] = (counts[c.market] ?? 0) + 1;
  }
  return counts;
}

/** Listing market from company_about (NSE / NSE SME / BSE / BSE SME). */
export function lookupCompanyMarket(ticker: string | null | undefined): string | null {
  const key = (ticker || "").trim().toUpperCase();
  if (!key) return null;
  return companyMarketIndex().get(key) ?? null;
}

let marketIndexRows: CompanyRow[] | null = null;
let marketIndexMap: Map<string, string> | null = null;

function companyMarketIndex(): Map<string, string> {
  const rows = loadAllCompanies();
  if (marketIndexRows === rows && marketIndexMap) return marketIndexMap;
  const map = new Map<string, string>();
  for (const c of rows) {
    const m = (c.market || "").trim();
    if (m) map.set(c.ticker.toUpperCase(), m);
  }
  marketIndexRows = rows;
  marketIndexMap = map;
  return map;
}

export function distinctSectors(): string[] {
  const set = new Set<string>();
  for (const c of loadAllCompanies()) {
    if (c.sector?.trim()) set.add(c.sector.trim());
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function distinctSubSectors(): string[] {
  const set = new Set<string>();
  for (const c of loadAllCompanies()) {
    if (c.sub_sector?.trim()) set.add(c.sub_sector.trim());
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}
