import { NextRequest, NextResponse } from "next/server";
import { resolveListingMarket } from "@/lib/listing-market";
import { rotationCloses } from "@/lib/rotation-bars";
import { rotationFetchYears } from "@/lib/sector-rotation-series";
import { STAGE_RULES, stageAnalysis } from "@/lib/stage-analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Napkin › Stage analysis: weekly closes, 30-week average and stage per week (?ticker=&market=). */
export async function GET(req: NextRequest) {
  const ticker = (req.nextUrl.searchParams.get("ticker") || "").trim().toUpperCase();
  if (!ticker) return NextResponse.json({ ok: false, error: "Need ticker" }, { status: 400 });
  const market = (req.nextUrl.searchParams.get("market") || "").trim() || resolveListingMarket(ticker) || "NSE";
  try {
    const daily = await rotationCloses(ticker, market, rotationFetchYears());
    if (!daily.length) return NextResponse.json({ ok: false, error: `No prices for ${ticker}` }, { status: 404 });
    return NextResponse.json({ ok: true, ticker, market, rules: STAGE_RULES, ...stageAnalysis(daily) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
