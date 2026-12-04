/**
 * Napkin About panel — company_about rich fields, Yahoo fill when empty.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  invalidateCompanyCache,
  loadAllCompanies,
  pickAboutText,
} from "@/lib/db";
import { cleanAboutText, cleanHeadline, isPlaceholderText } from "@/lib/about-clean";
import { ensureCompanyAboutRow, saveYfAboutProfile } from "@/lib/company-about-write";
import { fetchScreenerAbout, saveScreenerAbout } from "@/lib/screener-about";
import { ScreenerPausedError } from "@/lib/screener-fetch";
import { generateLlmAbout, llmAboutSourceCorpus, saveLlmAbout } from "@/lib/llm-about";
import { ensureLlmAboutSchema } from "@/lib/llm-about-schema";
import { resolveListingMarket } from "@/lib/listing-market";
import { isSqliteCorrupt, openSqliteNamed } from "@/lib/sqlite-utils";
import { masterLabel } from "@/lib/stock-master";
import { fetchYfAboutProfile } from "@/lib/yfinance";

export const runtime = "nodejs";
export const maxDuration = 180;

/** Napkin sector meta = StockScans only (same as hero / Scan / Rotation). */
function stockscansSector(ticker: string): { sector: string | null; sub_sector: string | null } {
  const ml = masterLabel(ticker);
  if (!ml) return { sector: null, sub_sector: null };
  return { sector: ml.sector ?? ml.industry, sub_sector: ml.industry };
}

export type NapkinAboutPayload = {
  ok: boolean;
  ticker: string;
  name: string | null;
  headline: string | null;
  sector: string | null;
  sub_sector: string | null;
  about: string | null;
  products: string[];
  headquarters: string | null;
  market: string | null;
  who_buys: string | null;
  who_uses: string | null;
  where_used: string | null;
  problem_solved: string | null;
  /** Screener.in community notes (About + Key Points); `screener_at` = last tried. */
  screener_about?: string | null;
  screener_key_points?: string | null;
  screener_at?: string | null;
  source: "company_about" | "yahoo" | "none";
  error?: string;
};

function blankChain(s: string | null | undefined): string | null {
  const t = (s || "").trim();
  if (!t || /^not specified\.?$/i.test(t)) return null;
  return t;
}

function splitProducts(raw: string | null | undefined): string[] {
  const t = (raw || "").trim();
  if (!t) return [];
  return t
    .split(/\s*[;|·]\s*|\s*,\s*|\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2 && !isPlaceholderText(p));
}

/** Pull "products include / consisting A, B and C" style lists from about text. */
function productsFromAbout(about: string | null | undefined): string[] {
  const t = (about || "").trim();
  if (!t) return [];
  const patterns = [
    /products?\s+include\s+(.+?)(?:\.|$)/gi,
    /(?:products?|range)\s*,?\s*consisting(?:\s+of)?\s+(.+?)(?:\.|$)/gi,
    /offers?\s+(?:comfort\s+)?(?:foam\s+and\s+)?(?:home\s+care\s+)?products?\s*,?\s*consisting(?:\s+of)?\s+(.+?)(?:\.|$)/gi,
  ];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t)) != null) {
      for (const raw of (m[1] || "").split(/\s*,\s*|\s+and\s+/i)) {
        const p = raw
          .trim()
          .replace(/[.;,]+$/g, "")
          .replace(/^and\s+/i, "")
          .trim();
        if (p.length < 3 || p.length > 64) continue;
        if (/^(products?|services?|etc)$/i.test(p)) continue;
        if (/\b(we|our|they|design|make|retail|share|focus)\b/i.test(p)) continue;
        const key = p.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(p);
      }
    }
  }
  return out;
}

const BRAND_STOP = new Set([
  "the",
  "its",
  "their",
  "our",
  "a",
  "an",
  "and",
  "or",
  "brand",
  "brands",
  "name",
  "names",
  "product",
  "products",
]);

/** True when a candidate looks like marketing prose, not a brand/product name. */
function looksLikeProseFragment(p: string): boolean {
  const t = p.trim();
  if (!t) return true;
  if (/\b(we|our|they|them|this|these|that|those)\b/i.test(t)) return true;
  if (/\b(share|design|make|move|retail|focus|deliver|orchestrate|care|perform|support)\b/i.test(t)) return true;
  if (/[;:]/.test(t)) return true;
  // Brand names are short title-ish phrases, not clauses.
  if (t.split(/\s+/).length > 5) return true;
  return false;
}

/** Pull brand lists from Yahoo/about prose ("under the X, Y, and Z brand names"). */
function brandsFromAbout(text: string | null | undefined): string[] {
  const t = (text || "").trim();
  if (!t) return [];
  const patterns = [
    /under\s+the\s+(.+?)\s+brand\s+names?\b/gi,
    /under\s+(.+?)\s+brand\s+names?\b/gi,
    /under\s+(?:its|their|our)\s+(?:brand\s+names?|brands)\s+(.+?)(?:\.|;|$)/gi,
    /products?\s+(?:are\s+)?(?:sold|marketed|offered)\s+under\s+(?:the\s+)?(.+?)(?:\s+brand\s+names?)?(?:\.|;|$)/gi,
    /distributes?\s+its\s+products\s+through\s+[^.]+?\s+under\s+(.+?)\s+brand\s+names?\b/gi,
    // Singular: "under Pigeon brand" / "under Gilma brand" / "under Black+Decker brand"
    /under\s+([A-Z][\w+&.]*(?:\s+[A-Z][\w+&.,]*){0,3})\s+brands?\b/g,
    // Dual: "under Pigeon and Gilma brands"
    /under\s+([A-Z][\w+&.]*\s+and\s+[A-Z][\w+&.,]*)\s+brands?\b/g,
  ];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t)) != null) {
      const chunk = (m[1] || "").trim();
      // Do not prose-filter the whole list chunk — only each split name.
      if (!chunk) continue;
      if (!/,|\band\b/i.test(chunk) && looksLikeProseFragment(chunk)) continue;
      for (const raw of chunk.split(/\s*,\s*(?:and\s+)?|\s+and\s+/i)) {
        const p = raw
          .trim()
          .replace(/^[\s"'“”]+|[\s"'“”.]+$/g, "")
          .replace(/^and\s+/i, "")
          .trim();
        if (p.length < 2 || p.length > 48) continue;
        if (BRAND_STOP.has(p.toLowerCase())) continue;
        if (/^(including|such as|like)\b/i.test(p)) continue;
        if (looksLikeProseFragment(p)) continue;
        const key = p.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(p);
      }
    }
  }
  return out;
}

/** Tokens from "under X, Y brand names" — own brands, not buyers. */
function brandNameClauseTokens(sourceText: string): Set<string> {
  const out = new Set<string>();
  for (const b of brandsFromAbout(sourceText)) {
    for (const t of b.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ")) {
      if (t.length >= 3) out.add(t);
    }
  }
  return out;
}

function whoBuysLooksLikeOwnBrands(whoBuys: string, sourceText: string): boolean {
  const brands = brandNameClauseTokens(sourceText);
  if (brands.size < 2) return false;
  const toks = whoBuys
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length >= 3);
  if (!toks.length) return false;
  const hit = toks.filter((t) => brands.has(t)).length;
  return hit / toks.length >= 0.5;
}

function looksLikeManufacturingActivity(problem: string): boolean {
  return /^(manufactures?|manufacturing|sells?|selling|produces?|producing|trades?|trading)\b/i.test(
    problem.trim(),
  );
}

function mergeProductLists(...lists: string[][]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const p of list) {
      const key = p.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
  }
  return out;
}

function payloadFromRow(
  key: string,
  row: {
    name?: string | null;
    products?: string | null;
    business_model?: string | null;
    sector?: string | null;
    sub_sector?: string | null;
    headquarters?: string | null;
    market?: string | null;
    about?: string | null;
    yf_about?: string | null;
    scraped_about?: string | null;
    scraped_about_clean?: string | null;
    llm_about?: string | null;
    llm_who_buys?: string | null;
    llm_who_uses?: string | null;
    llm_where_used?: string | null;
    llm_problem_solved?: string | null;
    screener_about?: string | null;
    screener_key_points?: string | null;
    screener_about_at?: string | null;
  },
): NapkinAboutPayload | null {
  const picked = pickAboutText({
    about: row.about ?? null,
    yf_about: row.yf_about,
    llm_about: row.llm_about,
    scraped_about: row.scraped_about,
  });
  // About text = Yahoo's description whenever we have it (Napkin + About tool);
  // other sources only when Yahoo has none.
  const yf = cleanAboutText(row.yf_about) || "";
  const about = yf.replace(/\s/g, "").length >= 80 && !isPlaceholderText(yf) ? yf : picked;
  // Brands often live in Yahoo/scrape even when displayed about is a short LLM blurb.
  const brandCorpus = [
    row.yf_about,
    row.scraped_about,
    row.scraped_about_clean,
    about,
  ]
    .filter(Boolean)
    .join("\n");
  const brands = brandsFromAbout(brandCorpus);
  const products = splitProducts(row.products);
  const fromAbout =
    products.length < 2 ? productsFromAbout(brandCorpus) : [];
  // Brands first so About shows Gowardhan/Go-style names ahead of category nouns.
  const merged = mergeProductLists(brands, products, fromAbout);
  const headline = cleanHeadline(row.business_model);
  const hasBody = !!(about && about.replace(/\s/g, "").length >= 40);
  if (!headline && !hasBody && !merged.length) return null;
  const ss = stockscansSector(key);
  return {
    ok: true,
    ticker: key,
    name: row.name ?? null,
    headline,
    sector: ss.sector,
    sub_sector: ss.sub_sector,
    about: hasBody ? about : null,
    products: merged.slice(0, 8),
    headquarters: cleanAboutText(row.headquarters),
    market: row.market ?? null,
    who_buys: (() => {
      const wb = blankChain(row.llm_who_buys);
      if (!wb) return null;
      const corpus = [row.yf_about, row.scraped_about, about].filter(Boolean).join("\n");
      return whoBuysLooksLikeOwnBrands(wb, corpus) ? null : wb;
    })(),
    who_uses: blankChain(row.llm_who_uses),
    where_used: blankChain(row.llm_where_used),
    problem_solved: (() => {
      const ps = blankChain(row.llm_problem_solved);
      if (!ps) return null;
      return looksLikeManufacturingActivity(ps) ? null : ps;
    })(),
    screener_about: row.screener_about ?? null,
    screener_key_points: row.screener_key_points ?? null,
    screener_at: row.screener_about_at ?? null,
    source: "company_about",
  };
}

/** Direct ticker read — avoids full-universe load when About cache hits disk I/O. */
type AboutSqlRow = {
  name: string | null;
  market: string | null;
  about: string | null;
  yf_about: string | null;
  scraped_about: string | null;
  scraped_about_clean: string | null;
  llm_about: string | null;
  llm_who_buys: string | null;
  llm_who_uses: string | null;
  llm_where_used: string | null;
  llm_problem_solved: string | null;
  llm_about_at: string | null;
  sector: string | null;
  sub_sector: string | null;
  headquarters: string | null;
  products: string | null;
  business_model: string | null;
  end_markets: string | null;
  screener_about: string | null;
  screener_key_points: string | null;
  screener_about_at: string | null;
};

function readAboutSqlRow(ticker: string): AboutSqlRow | null {
  const key = ticker.toUpperCase();
  try {
    ensureLlmAboutSchema();
    const db = openSqliteNamed("company_about.db", {
      readonly: true,
      wal: true,
      quickCheck: false,
    });
    try {
      return (
        (db
          .prepare(
            `SELECT ticker, name, market, about, yf_about, scraped_about,
                    scraped_about_clean, llm_about,
                    llm_who_buys, llm_who_uses, llm_where_used, llm_problem_solved,
                    llm_about_at,
                    company_sector AS sector, company_industry AS sub_sector,
                    headquarters, products, business_model, end_markets,
                    screener_about, screener_key_points, screener_about_at
             FROM company_about WHERE UPPER(ticker) = ? LIMIT 1`,
          )
          .get(key) as AboutSqlRow | undefined) ?? null
      );
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

function payloadFromDirectSql(ticker: string): NapkinAboutPayload | null {
  const key = ticker.toUpperCase();
  const row = readAboutSqlRow(key);
  if (!row) return null;
  return payloadFromRow(key, row);
}

/** Fill llm_about + chain when missing (even if screener about already exists). */
async function ensureLlmAboutForNapkin(
  ticker: string,
  force = false,
): Promise<NapkinAboutPayload | null> {
  const key = ticker.toUpperCase();
  const row = readAboutSqlRow(key);
  if (!row) return null;
  // where_used is the Napkin end-markets row — regenerate when missing,
  // or when the summary came back thin (retry at most once a day).
  if (
    !force &&
    hasUsableLlm(row.llm_about) &&
    blankChain(row.llm_where_used) &&
    !(llmLooksThin(row) && llmRetryDue(row.llm_about_at))
  ) {
    return payloadFromRow(key, row);
  }
  try {
    const ss = stockscansSector(key);
    const result = await generateLlmAbout({
      ticker: key,
      name: row.name || key,
      market: row.market || "NSE",
      sector: ss.sector,
      sub_sector: ss.sub_sector,
      about: llmAboutSourceCorpus(row),
      yf_about: row.yf_about,
      products: row.products,
      end_markets: row.end_markets,
    });
    if (result.about) {
      saveLlmAbout(key, result.about, {
        who_buys: result.who_buys,
        who_uses: result.who_uses,
        where_used: result.where_used,
        problem_solved: result.problem_solved,
        confidence: result.confidence,
      });
    }
  } catch {
    /* keep existing payload if LLM unavailable */
  }
  return payloadFromDirectSql(key);
}

function hasUsableLlm(text: string | null | undefined): boolean {
  return !!(text && text.replace(/\s/g, "").length >= 40);
}

/** Prompt asks for 70–100 words; < 55 words or no buyers + no users = thin. */
const LLM_THIN_WORDS = 55;
const LLM_RETRY_MS = 24 * 60 * 60 * 1000;

function llmLooksThin(row: {
  llm_about: string | null;
  llm_who_buys: string | null;
  llm_who_uses: string | null;
}): boolean {
  if (wordCount(row.llm_about) < LLM_THIN_WORDS) return true;
  return !blankChain(row.llm_who_buys) && !blankChain(row.llm_who_uses);
}

function wordCount(text: string | null | undefined): number {
  return (text || "").trim().split(/\s+/).filter(Boolean).length;
}

function llmRetryDue(at: string | null): boolean {
  const t = at ? Date.parse(at) : NaN;
  return !Number.isFinite(t) || Date.now() - t >= LLM_RETRY_MS;
}

function payloadFromCompany(ticker: string): NapkinAboutPayload | null {
  const key = ticker.toUpperCase();
  try {
    const row = loadAllCompanies().find((c) => c.ticker.toUpperCase() === key);
    if (row) return payloadFromRow(key, row);
  } catch (err) {
    if (isSqliteCorrupt(err)) {
      invalidateCompanyCache();
    }
  }
  return payloadFromDirectSql(key);
}

export async function GET(req: NextRequest) {
  const ticker = (req.nextUrl.searchParams.get("ticker") || "")
    .trim()
    .toUpperCase();
  const market = (req.nextUrl.searchParams.get("market") || "").trim() || null;
  const nameHint = (req.nextUrl.searchParams.get("name") || "").trim() || null;
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";

  if (!ticker) {
    return NextResponse.json(
      { ok: false, error: "ticker required", source: "none" },
      { status: 400 },
    );
  }

  // Screener.in About + Key Points for one stock (paced, pauses on block), saved to company_about.
  if (req.nextUrl.searchParams.get("screener") === "1") {
    try {
      if (!readAboutSqlRow(ticker)) ensureCompanyAboutRow(ticker);
      saveScreenerAbout(ticker, await fetchScreenerAbout(ticker));
      return NextResponse.json(payloadFromDirectSql(ticker) ?? { ok: false, ticker, error: "Saved, but could not re-read" });
    } catch (e) {
      const msg = e instanceof ScreenerPausedError || e instanceof Error ? e.message : String(e);
      return NextResponse.json({ ok: false, ticker, error: msg });
    }
  }

  // Local LLM only (Ollama): answer the About prompt questions for one stock and save them.
  if (req.nextUrl.searchParams.get("generate") === "1") {
    const row = readAboutSqlRow(ticker);
    if (!row) return NextResponse.json({ ok: false, ticker, error: "No company text saved for this stock" });
    const corpus = llmAboutSourceCorpus(row);
    if (!corpus.trim() && !(row.yf_about || "").trim())
      return NextResponse.json({ ok: false, ticker, error: "No About text saved to read from" });
    try {
      const ss = stockscansSector(ticker);
      const result = await generateLlmAbout({
        ticker,
        name: row.name || ticker,
        market: row.market || "NSE",
        sector: ss.sector,
        sub_sector: ss.sub_sector,
        about: corpus,
        yf_about: row.yf_about,
        products: row.products,
        end_markets: row.end_markets,
      });
      if (!result.about) return NextResponse.json({ ok: false, ticker, error: "The local AI could not read this company's text" });
      saveLlmAbout(ticker, result.about, {
        who_buys: result.who_buys,
        who_uses: result.who_uses,
        where_used: result.where_used,
        problem_solved: result.problem_solved,
        confidence: result.confidence,
      });
      return NextResponse.json(payloadFromDirectSql(ticker) ?? { ok: false, ticker, error: "Saved, but could not re-read" });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return NextResponse.json({ ok: false, ticker, error: `Local AI unavailable: ${msg}` });
    }
  }

  // Saved text only, no AI / Yahoo fill: answers at once (About tool, Napkin first paint).
  if (req.nextUrl.searchParams.get("cached") === "1") {
    try {
      const row = readAboutSqlRow(ticker);
      return NextResponse.json(row ? payloadFromRow(ticker, row) : { ok: false, ticker, error: "No saved about yet", source: "none" });
    } catch (e) {
      return NextResponse.json({ ok: false, ticker, error: e instanceof Error ? e.message : String(e), source: "none" });
    }
  }

  try {
    {
      const existing = await ensureLlmAboutForNapkin(ticker, refresh);
      if (existing) return NextResponse.json(existing);
    }

    const listing = market || resolveListingMarket(ticker);
    const yf = await fetchYfAboutProfile(ticker, listing);
    if (yf?.about || yf?.website || yf?.headquarters) {
      try {
        saveYfAboutProfile(ticker, {
          about: yf.about,
          website: yf.website,
          headquarters: yf.headquarters,
          sector: yf.sector,
          industry: yf.industry,
          name: nameHint,
          market: listing ?? undefined,
        });
        invalidateCompanyCache();
      } catch {
        /* keep Yahoo live response even if local write hits disk I/O */
      }
      const after = payloadFromCompany(ticker);
      if (after) {
        return NextResponse.json({ ...after, source: "yahoo" });
      }
      // Row may still fail length checks — return Yahoo live body, StockScans sector.
      const about = yf.about?.trim() || null;
      const ss = stockscansSector(ticker);
      return NextResponse.json({
        ok: true,
        ticker,
        name: nameHint,
        headline: null,
        sector: ss.sector,
        sub_sector: ss.sub_sector,
        about,
        products: mergeProductLists(
          brandsFromAbout(about),
          productsFromAbout(about),
        ),
        headquarters: yf.headquarters,
        market: listing,
        who_buys: null,
        who_uses: null,
        where_used: null,
        problem_solved: null,
        source: "yahoo",
      } satisfies NapkinAboutPayload);
    }

    {
      const ss = stockscansSector(ticker);
      return NextResponse.json({
        ok: true,
        ticker,
        name: nameHint,
        headline: null,
        sector: ss.sector,
        sub_sector: ss.sub_sector,
        about: null,
        products: [],
        headquarters: null,
        market: listing,
        who_buys: null,
        who_uses: null,
        where_used: null,
        problem_solved: null,
        source: "none",
      } satisfies NapkinAboutPayload);
    }
  } catch (e) {
    invalidateCompanyCache();
    const recovered = payloadFromDirectSql(ticker);
    if (recovered) return NextResponse.json(recovered);
    return NextResponse.json(
      {
        ok: false,
        ticker,
        name: nameHint,
        headline: null,
        sector: null,
        sub_sector: null,
        about: null,
        products: [],
        headquarters: null,
        market: market || resolveListingMarket(ticker),
        who_buys: null,
        who_uses: null,
        where_used: null,
        problem_solved: null,
        source: "none",
        error: e instanceof Error ? e.message : String(e),
      } satisfies NapkinAboutPayload,
      { status: 500 },
    );
  }
}
