import { NextRequest, NextResponse } from "next/server";
import { buildMicrocapDistribution } from "@/lib/microcap-distribution";
import {
  buildMicrocapSectorReturns,
  fillMicrocapDivYields,
  listMicrocapMissingDivYields,
  listMicrocapRanking,
  listMicrocapStocks,
  MICROCAP_BOARDS,
  microcapPriceTargets,
  type MicrocapBoardFilter,
} from "@/lib/microcap-sector-returns";
import { refreshAdjusted, staleAdjusted } from "@/lib/adjusted-bars";
import { missingExchangeDays, refreshExchangeDays } from "@/lib/exchange-bars";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Main or SME — the two are never blended. */
function parseBoard(raw: string): MicrocapBoardFilter | null {
  const want = raw.trim().toLowerCase();
  return MICROCAP_BOARDS.find((b) => b.toLowerCase() === want) ?? null;
}

const badBoard = () =>
  NextResponse.json({ ok: false, error: `board must be one of ${MICROCAP_BOARDS.join(", ")}` }, { status: 400 });

function parseMinN(raw: string | null): number {
  const n = Number(raw || "2");
  return Number.isFinite(n) ? Math.max(1, Math.min(50, Math.floor(n))) : 2;
}

function parseMaxMcap(raw: string | null): number {
  const n = Number(raw || "1000");
  // Allow small ceilings (e.g. ≤50 Cr); floor at 1 so an empty/zero max is not open-ended.
  return Number.isFinite(n) ? Math.max(1, Math.min(100_000, Math.floor(n))) : 1000;
}

/** Inclusive floor in ₹ Cr; 0 = no floor. */
function parseMinMcap(raw: string | null): number {
  const n = Number(raw || "0");
  return Number.isFinite(n) ? Math.max(0, Math.min(100_000, Math.floor(n))) : 0;
}

/**
 * GET /api/microcap              → cumulative mcap distribution (Main vs SME)
 * Other views need &board=Main|SME:
 * GET /api/microcap?view=sectors → 12M returns by sector › sub_sector &agg=equal|median
 * GET /api/microcap?view=stocks&sector=…&industry=… → names in that sub-sector / sector
 * GET /api/microcap?view=ranking → Value-ranked companies from a pocket cohort
 * GET /api/microcap?view=missing-div → board-wide names missing cached div yield
 *   &minN=2 &maxMcap=1000 &minMcap=0 (Cr)
 *   &pocketSide=top|mid|bot|all &pocketN=20 (ranking only)
 *
 * POST /api/microcap
 *   { action: "refresh-prices", board, maxMcap?, minMcap? }
 *   → one batch: missing exchange price files first, then stale adjusted closes
 *   { action: "fill-div", board, maxMcap?, tickers?: [...] }
 *   → if tickers omitted, fills all missing on the board (batched server-side up to 200 / call)
 */
export async function GET(req: NextRequest) {
  try {
    const view = (req.nextUrl.searchParams.get("view") || "").trim().toLowerCase();
    const board = parseBoard(req.nextUrl.searchParams.get("board") || "");
    const minIndustryN = parseMinN(req.nextUrl.searchParams.get("minN"));
    const maxMcapCr = parseMaxMcap(req.nextUrl.searchParams.get("maxMcap"));
    const minMcapCr = Math.min(parseMinMcap(req.nextUrl.searchParams.get("minMcap")), maxMcapCr);

    if (!view) return NextResponse.json({ ok: true, ...buildMicrocapDistribution() });
    if (!board) return badBoard();
    if (view === "sectors") {
      const aggregation = req.nextUrl.searchParams.get("agg") === "median" ? "median" : "equal";
      return NextResponse.json({
        ok: true,
        ...buildMicrocapSectorReturns({ board, minIndustryN, maxMcapCr, minMcapCr, aggregation }),
      });
    }
    if (view === "stocks") {
      const sector = (req.nextUrl.searchParams.get("sector") || "").trim();
      if (!sector) {
        return NextResponse.json({ ok: false, error: "sector is required" }, { status: 400 });
      }
      const industryRaw = req.nextUrl.searchParams.get("industry");
      const industry = industryRaw == null || industryRaw === "" ? null : industryRaw;
      return NextResponse.json({
        ok: true,
        ...listMicrocapStocks({ sector, industry, board, maxMcapCr, minMcapCr }),
      });
    }
    if (view === "ranking") {
      const sideRaw = (req.nextUrl.searchParams.get("pocketSide") || "top").toLowerCase();
      const pocketSide =
        sideRaw === "mid" || sideRaw === "bot" || sideRaw === "all" || sideRaw === "top" ? sideRaw : "top";
      const nRaw = Number(req.nextUrl.searchParams.get("pocketN") ?? "20");
      const pocketN = Number.isFinite(nRaw) ? Math.max(0, Math.min(200, Math.floor(nRaw))) : 20;
      const industries = (req.nextUrl.searchParams.get("industries") || "")
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      return NextResponse.json({
        ok: true,
        ...listMicrocapRanking({
          board,
          minIndustryN,
          maxMcapCr,
          minMcapCr,
          pocketSide,
          pocketN,
          industries,
        }),
      });
    }
    if (view === "missing-div") {
      return NextResponse.json({
        ok: true,
        ...listMicrocapMissingDivYields({ board, maxMcapCr, minMcapCr }),
      });
    }
    return NextResponse.json({ ok: false, error: "Unknown view" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: string;
      board?: string;
      maxMcap?: number | string;
      minMcap?: number | string;
      /** Optional explicit list; otherwise fill next batch of board-wide missing. */
      tickers?: Array<{ ticker?: string; name?: string | null }>;
      /** Max names to pull this request (default 60). */
      limit?: number;
      /** refresh-prices: exchange days already tried that are still missing. */
      daysDone?: number;
    };
    const action = (body.action || "").trim().toLowerCase();
    if (action !== "fill-div" && action !== "refresh-prices") {
      return NextResponse.json({ ok: false, error: "Unknown action" }, { status: 400 });
    }

    const board = parseBoard(body.board || "");
    if (!board) return badBoard();
    const maxMcapCr = parseMaxMcap(body.maxMcap != null ? String(body.maxMcap) : "1000");
    const minMcapCr = Math.min(
      parseMinMcap(body.minMcap != null ? String(body.minMcap) : "0"),
      maxMcapCr,
    );
    if (action === "refresh-prices") {
      // Exchange files first; `done` lets the client skip days that stay unpublished.
      const days = missingExchangeDays().reverse();
      const done = Math.max(0, Number(body.daysDone) || 0);
      const next = days.slice(done, done + 30);
      if (next.length) {
        const result = await refreshExchangeDays(next);
        const still = new Set(missingExchangeDays());
        return NextResponse.json({
          ok: true,
          phase: "exchange",
          ...result,
          daysDone: done + next.filter((d) => still.has(d)).length,
          remaining: Math.max(1, days.length - done - next.length),
        });
      }
      const stale = staleAdjusted(microcapPriceTargets({ board, minMcapCr, maxMcapCr }));
      const batch = stale.slice(0, 40);
      const result = await refreshAdjusted(batch);
      return NextResponse.json({ ok: true, phase: "stocks", ...result, remaining: stale.length - batch.length });
    }
    // Keep batches small — Tickertape + long scans trip proxies / browser fetch.
    const limitRaw = Number(body.limit ?? 15);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(40, Math.floor(limitRaw))) : 15;

    let items = (body.tickers || [])
      .map((t) => ({ ticker: (t.ticker || "").trim().toUpperCase(), name: t.name ?? null }))
      .filter((t) => t.ticker);

    let remaining_after = 0;
    if (!items.length) {
      const miss = listMicrocapMissingDivYields({ board, maxMcapCr, minMcapCr });
      items = miss.missing.slice(0, limit).map((m) => ({ ticker: m.ticker, name: m.name }));
      remaining_after = Math.max(0, miss.missing.length - items.length);
    }
    if (!items.length) {
      return NextResponse.json({
        ok: true,
        tried: 0,
        filled: 0,
        failed: 0,
        still_missing: 0,
        remaining: 0,
      });
    }

    const result = await fillMicrocapDivYields(items);
    // Only re-scan the board when the client did not send an explicit ticker list
    // (board-wide auto-batch). Explicit batches already know remaining client-side.
    const remaining =
      body.tickers && body.tickers.length
        ? remaining_after
        : listMicrocapMissingDivYields({ board, maxMcapCr, minMcapCr }).missing.length;
    return NextResponse.json({
      ok: true,
      ...result,
      remaining,
      remaining_queued: remaining_after,
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
}
