import { loadLlmConfig } from "./llm-config";
import {
  hasUsableAboutText,
  invalidateCompanyCache,
  loadAllCompanies,
  type CompanyRow,
} from "./db";
import { completeJson, checkLlmStatus } from "./llm-client";
import { ensureLlmAboutSchema } from "./llm-about-schema";
import { loadPrompt } from "./prompts";
import { runConcurrent } from "./scrape-pool";
import { openSqliteNamed } from "./sqlite-utils";
import { validateLlmAboutFields } from "./llm-about-validate";

const ABOUT_FALLBACK = `Return ONLY JSON: {"who_buys":"Not specified","who_uses":"Not specified","where_used":"Not specified","problem_solved":"Not specified","about":"","confidence":"reject"}`;

/** Empty / "Not specified" → "" for stitching; keep label for callers that want the flag. */
function cleanField(raw: unknown, max = 280): string {
  const t = String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, max);
  if (!t || /^not specified\.?$/i.test(t)) return "";
  return t;
}

function fieldOrNotSpecified(raw: unknown, max = 280): string {
  const t = cleanField(raw, max);
  return t || "Not specified";
}

/** Prefer model "about"; else stitch the buy→use→where→problem chain. */
function composeAbout(parsed: Record<string, unknown>): string {
  const about = cleanField(parsed.about, 1200);
  if (about.length >= 40) return about;
  const chain = [
    cleanField(parsed.who_buys),
    cleanField(parsed.who_uses),
    cleanField(parsed.where_used),
    cleanField(parsed.problem_solved),
  ].filter(Boolean);
  return chain.join(" → ").slice(0, 1200);
}

/** Keep source About text intact for extraction (no aggressive pre-trim). */
function sourceBlock(label: string, text: string | null | undefined, max = 6000): string {
  const t = (text || "").trim();
  if (!t) return "";
  return `${label}:\n${t.length > max ? `${t.slice(0, max)}\n…` : t}`;
}

/**
 * LLM source corpus: website scrape + business model + curated/Screener about.
 * Prefer scrape so end-market verticals survive into where_used.
 */
export function llmAboutSourceCorpus(c: {
  scraped_about_clean?: string | null;
  scraped_about?: string | null;
  business_model?: string | null;
  about?: string | null;
  screener_about?: string | null;
  screener_key_points?: string | null;
}): string {
  // Screener Key Points name clients, revenue mix and end markets — best input for the chain.
  const kp = (c.screener_key_points || "").trim();
  const parts = [
    kp ? `Screener key points:\n${kp.replace(/^## /gm, "")}` : "",
    (c.screener_about || "").trim(),
    (c.scraped_about_clean || "").trim(),
    (c.business_model || "").trim(),
    (c.about || "").trim() || (c.scraped_about || "").trim(),
  ].filter(Boolean);
  // Drop duplicate consecutive blocks (BM often already inside scrape).
  const out: string[] = [];
  for (const p of parts) {
    if (out.some((x) => x === p || x.includes(p) || p.includes(x))) continue;
    out.push(p);
  }
  return out.join("\n\n");
}

function normalizeConfidence(raw: unknown): "high" | "low" | "reject" {
  const v = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (v === "high" || v === "low" || v === "reject") return v;
  return "reject";
}

export function companyNeedsLlmAbout(c: {
  about?: string | null;
  llm_about?: string | null;
}): boolean {
  if (hasUsableAboutText(c.about)) return false;
  return !hasUsableAboutText(c.llm_about);
}

export function saveLlmAbout(
  ticker: string,
  about: string | null,
  chain?: {
    who_buys?: string;
    who_uses?: string;
    where_used?: string;
    problem_solved?: string;
    confidence?: string;
  },
): void {
  ensureLlmAboutSchema();
  const key = ticker.toUpperCase();
  const text = about?.trim() || null;
  const now = new Date().toISOString();
  const blank = (s: string | undefined) => {
    const t = (s || "").trim();
    if (!t || /^not specified\.?$/i.test(t)) return null;
    return t;
  };
  const db = openSqliteNamed("company_about.db", { readonly: false, wal: true });
  try {
    db.pragma("busy_timeout = 5000");
    db.prepare(
      `UPDATE company_about SET
         llm_about = @text,
         has_llm_about = @has,
         llm_about_at = @at,
         llm_who_buys = @who_buys,
         llm_who_uses = @who_uses,
         llm_where_used = @where_used,
         llm_problem_solved = @problem_solved,
         llm_confidence = @confidence
       WHERE ticker = @ticker`,
    ).run({
      ticker: key,
      text,
      has: text && text.length >= 40 ? 1 : 0,
      at: text ? now : null,
      who_buys: blank(chain?.who_buys),
      who_uses: blank(chain?.who_uses),
      where_used: blank(chain?.where_used),
      problem_solved: blank(chain?.problem_solved),
      confidence: blank(chain?.confidence),
    });
  } finally {
    db.close();
  }
  invalidateCompanyCache();
}

export async function generateLlmAbout(input: {
  ticker: string;
  name: string;
  market: string;
  sector?: string | null;
  sub_sector?: string | null;
  about?: string | null;
  yf_about?: string | null;
  products?: string | null;
  end_markets?: string | null;
  llmPreChecked?: boolean;
}): Promise<{
  about: string | null;
  confidence: "high" | "low" | "reject";
  who_buys: string;
  who_uses: string;
  where_used: string;
  problem_solved: string;
  validation_status: "valid" | "ambiguous";
  validation_issues: Array<{ field: string; code: string; detail: string }>;
}> {
  const cfg = loadLlmConfig();
  // Keep source About text unchanged for extraction (generous cap only).
  const aboutUsText = [
    `Ticker: ${input.ticker}`,
    `Name: ${input.name}`,
    `Market: ${input.market}`,
    input.sector ? `Listed sector: ${input.sector}` : "",
    input.sub_sector ? `Sub-sector: ${input.sub_sector}` : "",
    input.products?.trim() ? `Products:\n${input.products.trim()}` : "",
    sourceBlock("End markets", input.end_markets),
    sourceBlock("Company about (scrape / curated)", input.about),
    input.yf_about?.trim() &&
    input.yf_about.trim() !== (input.about ?? "").trim()
      ? sourceBlock("Yahoo about", input.yf_about)
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const systemRaw = loadPrompt("llm-about", ABOUT_FALLBACK);
  const system = systemRaw.includes("{{ABOUT_US_TEXT}}")
    ? systemRaw.replaceAll("{{ABOUT_US_TEXT}}", aboutUsText)
    : systemRaw;
  const user = systemRaw.includes("{{ABOUT_US_TEXT}}")
    ? "Return the JSON object now."
    : aboutUsText;

  const parsed = await completeJson(cfg, system, user, {
    numPredict: 640,
    maxTokens: 640,
    temperature: 0.1,
    // Plain extraction: qwen3's thinking pass ate the token budget and returned empty JSON.
    think: false,
    skipStatusCheck: input.llmPreChecked === true,
  });
  let confidence = normalizeConfidence(parsed.confidence);
  const who_buys = fieldOrNotSpecified(parsed.who_buys);
  let who_uses = fieldOrNotSpecified(parsed.who_uses);
  const where_used = fieldOrNotSpecified(parsed.where_used);
  const problem_solved = fieldOrNotSpecified(parsed.problem_solved);
  const about = composeAbout(parsed);

  // Missing buyers/users ≠ reject when the business description is clear.
  if (confidence === "reject" && about.length >= 40) confidence = "low";

  const validated = validateLlmAboutFields(
    { about, confidence, who_buys, who_uses, where_used, problem_solved },
    aboutUsText,
  );
  const v = validated.fields;

  if (!v.about || v.about.length < 40) {
    return {
      about: null,
      confidence: "reject",
      who_buys: v.who_buys,
      who_uses: v.who_uses,
      where_used: v.where_used,
      problem_solved: v.problem_solved,
      validation_status: validated.status,
      validation_issues: validated.issues,
    };
  }
  return {
    about: v.about,
    confidence: v.confidence,
    who_buys: v.who_buys,
    who_uses: v.who_uses,
    where_used: v.where_used,
    problem_solved: v.problem_solved,
    validation_status: validated.status,
    validation_issues: validated.issues,
  };
}

export type LlmAboutFillResult = {
  tried: number;
  saved: number;
  failed: number;
  remaining: number;
  saved_tickers: string[];
};

function filterMarket(rows: CompanyRow[], market: string): CompanyRow[] {
  if (market === "All") return rows;
  if (market === "NSE") {
    return rows.filter((c) => c.market === "NSE" || c.market === "NSE SME");
  }
  return rows.filter((c) => c.market === market);
}

export function llmAboutCandidates(opts?: {
  market?: string;
  tickers?: string[];
}): CompanyRow[] {
  ensureLlmAboutSchema();
  let rows = loadAllCompanies().filter((c) => companyNeedsLlmAbout(c));
  rows = filterMarket(rows, opts?.market ?? "All");
  if (opts?.tickers?.length) {
    const set = new Set(opts.tickers.map((t) => t.toUpperCase()));
    rows = rows.filter((c) => set.has(c.ticker.toUpperCase()));
  }
  rows.sort((a, b) => {
    const sme =
      Number(b.market.includes("SME")) - Number(a.market.includes("SME"));
    if (sme) return sme;
    return a.name.localeCompare(b.name);
  });
  return rows;
}

export async function fillLlmAboutBatch(opts?: {
  market?: string;
  tickers?: string[];
  limit?: number;
  concurrency?: number;
}): Promise<LlmAboutFillResult> {
  const limit = Math.min(20, Math.max(1, opts?.limit ?? 8));
  const concurrency = Math.min(3, Math.max(1, opts?.concurrency ?? 2));
  const pending = llmAboutCandidates({
    market: opts?.market,
    tickers: opts?.tickers,
  }).slice(0, limit);

  if (!pending.length) {
    return { tried: 0, saved: 0, failed: 0, remaining: 0, saved_tickers: [] };
  }

  const cfg = loadLlmConfig();
  const status = await checkLlmStatus(cfg);
  if (!status.available) {
    throw new Error(status.hint || status.detail || "LLM unavailable");
  }

  const saved_tickers: string[] = [];
  let failed = 0;
  await runConcurrent(pending, concurrency, async (c) => {
    try {
      const result = await generateLlmAbout({
        ticker: c.ticker,
        name: c.name,
        market: c.market,
        sector: c.sector,
        sub_sector: c.sub_sector,
        about: llmAboutSourceCorpus(c),
        yf_about: c.yf_about,
        products: c.products,
        end_markets: c.end_markets,
        llmPreChecked: true,
      });
      if (result.about) {
        saveLlmAbout(c.ticker, result.about, {
          who_buys: result.who_buys,
          who_uses: result.who_uses,
          where_used: result.where_used,
          problem_solved: result.problem_solved,
          confidence: result.confidence,
        });
        saved_tickers.push(c.ticker);
      } else {
        failed += 1;
      }
    } catch (err) {
      failed += 1;
      console.warn(
        "[llm-about]",
        c.ticker,
        err instanceof Error ? err.message : err,
      );
    }
  });

  const remaining = llmAboutCandidates({
    market: opts?.market,
    tickers: opts?.tickers,
  }).length;

  return {
    tried: pending.length,
    saved: saved_tickers.length,
    failed,
    remaining,
    saved_tickers,
  };
}
