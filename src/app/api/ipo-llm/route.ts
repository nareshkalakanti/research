import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { RATING, scoreReviewTicker } from "@/lib/portfolio-review";
import { masterLabel } from "@/lib/stock-master";
import { loadAllCompanies } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * IPO momentum picks (notes/README-llm.md). The model is trained offline (`npm run
 * llm:model` writes data/llm/model.json); this route only applies the last filter:
 * walk the candidates in model order (those the model gives ≥ 50%), keep the ones
 * the Portfolio score rates Good or Excellent, stop at MAX.
 */
const FILE = join(process.cwd(), "data", "llm", "model.json");
const MAX = 6;
const MIN_SCORE = 0.5;
const TTL_MS = 6 * 3_600_000;

type Candidate = {
  ticker: string;
  name: string;
  listing_date: string;
  issue_price: number;
  last_close: number | null;
  since_listing: number | null;
  score: number;
  years: string | null;
  features: Record<string, number | null>;
  rhp_id: string;
  sources: Record<string, unknown>;
};
type Model = {
  built_at: string;
  label: string;
  candidate_window: { from: string; to: string };
  counts: Record<string, number>;
  test: Record<string, number | string | null>;
  weights: Array<{ id: string; label: string; weight: number }>;
  candidates: Candidate[];
};

let memo: { mtime: number; at: number; body: unknown } | null = null;
let building: Promise<unknown> | null = null;

async function build(model: Model) {
  const webOf = new Map(loadAllCompanies().map((c) => [c.ticker.toUpperCase(), c.website]));
  const picks = [];
  const passedOver: Array<{ ticker: string; score: number; rating: string; total: number }> = [];
  for (const c of model.candidates) {
    if (c.score < MIN_SCORE || picks.length >= MAX) break;
    const row = await scoreReviewTicker(c.ticker);
    const pass = row.rating === "Excellent" || row.rating === "Good";
    if (!pass) {
      passedOver.push({ ticker: c.ticker, score: c.score, rating: row.rating, total: row.total });
      continue;
    }
    const lab = masterLabel(c.ticker);
    picks.push({
      ...c,
      industry: lab?.industry ?? null,
      sector: lab?.sector ?? null,
      web: webOf.get(c.ticker.toUpperCase()) ?? null,
      portfolio: { rating: row.rating, total: row.total, total_max: row.total_max, quality: row.quality, valuation: row.valuation },
    });
  }
  return {
    ok: true,
    ready: true,
    built_at: model.built_at,
    label: model.label,
    window: model.candidate_window,
    counts: model.counts,
    test: model.test,
    weights: model.weights,
    rules: { max: MAX, min_score: MIN_SCORE, rating: `Portfolio score Good (≥ ${RATING.good}) or Excellent (≥ ${RATING.excellent})` },
    picks,
    passed_over: passedOver,
  };
}

/** How far the offline steps have got (files under data/llm), for the page while there is no model yet. */
function progress() {
  const dir = join(process.cwd(), "data", "llm");
  const count = (sub: string, ext: string) => (existsSync(join(dir, sub)) ? readdirSync(join(dir, sub)).filter((f) => f.endsWith(ext)).length : 0);
  let read = 0;
  if (existsSync(join(dir, "signals")))
    for (const f of readdirSync(join(dir, "signals")).filter((x) => x.endsWith(".json")))
      if ((JSON.parse(readFileSync(join(dir, "signals", f), "utf8")) as { version?: number }).version === EXTRACT_VERSION) read++;
  // Only prospectuses dated 6+ months ago are downloaded (companies trading 6+ months).
  const cutoff = new Date(Date.now() - 182 * 86_400_000).toISOString().slice(0, 10);
  const index = existsSync(join(dir, "rhp_index.json")) ? (JSON.parse(readFileSync(join(dir, "rhp_index.json"), "utf8")) as Array<{ date: string }>) : [];
  return { listed: index.filter((r) => r.date <= cutoff).length, downloaded: count("rhp", ".pdf"), matched: existsSync(join(dir, "matched.json")) ? (JSON.parse(readFileSync(join(dir, "matched.json"), "utf8")) as Array<{ rhp_date: string }>).filter((m) => m.rhp_date <= cutoff).length : 0, read };
}
/** Same as PROMPT_VERSION in scripts/llm-rhp-extract.ts. */
const EXTRACT_VERSION = 3;

export async function GET() {
  try {
    if (!existsSync(FILE)) return NextResponse.json({ ok: true, ready: false, progress: progress() });
    const mtime = statSync(FILE).mtimeMs;
    if (memo && memo.mtime === mtime && Date.now() - memo.at < TTL_MS) return NextResponse.json(memo.body);
    if (!building) {
      const model = JSON.parse(readFileSync(FILE, "utf8")) as Model;
      building = build(model)
        .then((body) => {
          memo = { mtime, at: Date.now(), body };
          return body;
        })
        .finally(() => {
          building = null;
        });
    }
    return NextResponse.json(await building);
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
