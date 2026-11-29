import { NextRequest, NextResponse } from "next/server";
import {
  buildComplexityUniverse,
  complexityCoverage,
  complexityOpmMin,
  fillComplexityMissing,
  rankComplexityRows,
  type ComplexityBoard,
  type ComplexityFilterOpts,
} from "@/lib/complexity-rank";
import { nanoFillJob, startNanoFill } from "@/lib/nanocap-champs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function numParam(sp: URLSearchParams, key: string): number | null {
  const raw = (sp.get(key) || "").trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Comma-separated and/or repeated query keys → unique non-empty strings. */
function listParam(sp: URLSearchParams, key: string): string[] {
  const out: string[] = [];
  for (const raw of sp.getAll(key)) {
    for (const part of String(raw || "").split(",")) {
      const v = part.trim();
      if (v) out.push(v);
    }
  }
  return [...new Set(out)];
}

function filtersFrom(sp: URLSearchParams): ComplexityFilterOpts {
  const boardRaw = (sp.get("board") || "all").trim().toLowerCase();
  const board: ComplexityBoard =
    boardRaw === "main" || boardRaw === "sme" || boardRaw === "group" ? boardRaw : "all";
  const industries = listParam(sp, "industry");
  const groups = listParam(sp, "group");
  return {
    sector: sp.get("sector"),
    industry: industries[0] ?? null,
    industries,
    groups,
    board,
    q: sp.get("q"),
    highOnly: sp.get("high") === "1" || sp.get("high") === "true",
    minCap: numParam(sp, "minCap"),
    maxCap: numParam(sp, "maxCap"),
  };
}

/**
 * GET /api/complexity — StockScans complexity rank + coverage.
 * GET ?job=1 — background fill job status.
 */
export async function GET(req: NextRequest) {
  try {
    if (req.nextUrl.searchParams.get("job") === "1") {
      return NextResponse.json({ ok: true, job: nanoFillJob() });
    }

    const filters = filtersFrom(req.nextUrl.searchParams);
    const uni = buildComplexityUniverse();
    const rows = rankComplexityRows(uni.rows, filters);
    const coverage = complexityCoverage(uni.rows, filters);

    return NextResponse.json({
      ok: true,
      rows,
      sectors: uni.sectors,
      industries: uni.industries,
      groups: uni.groups,
      as_of: uni.as_of,
      opm_min: complexityOpmMin(),
      coverage,
      ranked: coverage.filled,
      total: coverage.total,
      job: nanoFillJob(),
    });
  } catch (e) {
    return NextResponse.json(
      {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      },
      { status: 500 },
    );
  }
}

/** POST { scan: true, ...filters } — fill missing Screener PL/ratios. */
export async function POST(req: NextRequest) {
  let body: {
    scan?: boolean;
    stop?: boolean;
    sector?: string | null;
    industry?: string | null;
    industries?: string[] | null;
    groups?: string[] | null;
    board?: ComplexityBoard | null;
    high?: boolean;
    q?: string | null;
    minCap?: number | null;
    maxCap?: number | null;
    limit?: number;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }

  if (body.stop) {
    const job = nanoFillJob();
    if (job?.running && job.kind === "cx") {
      job.running = false;
      job.error = "stopped";
      job.finished_at = new Date().toISOString();
    }
    return NextResponse.json({ ok: true, job: nanoFillJob() });
  }

  if (!body.scan) {
    return NextResponse.json({ ok: false, error: "scan required" }, { status: 400 });
  }

  const industries =
    body.industries?.filter(Boolean) ??
    (body.industry ? [body.industry] : []);

  const filters: ComplexityFilterOpts = {
    sector: body.sector,
    industry: industries[0] ?? null,
    industries,
    groups: body.groups ?? [],
    board: body.board ?? "all",
    highOnly: !!body.high,
    q: body.q,
    minCap: body.minCap != null && body.minCap > 0 ? body.minCap : null,
    maxCap: body.maxCap != null && body.maxCap > 0 ? body.maxCap : null,
  };

  const job = startNanoFill("cx", (onProgress) =>
    fillComplexityMissing(
      { ...filters, limit: body.limit ?? 25 },
      onProgress,
      () => {
        const j = nanoFillJob();
        return !j?.running || j.kind !== "cx";
      },
    ),
  );

  return NextResponse.json({ ok: true, job });
}
