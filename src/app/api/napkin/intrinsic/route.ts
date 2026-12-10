import { NextRequest, NextResponse } from "next/server";
import { intrinsicRange } from "@/lib/napkin/intrinsic-range";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Napkin › Min / max intrinsic value: 5-year low and high P/B × current book value per share. */
export async function GET(req: NextRequest) {
  const ticker = (req.nextUrl.searchParams.get("ticker") || "").trim().toUpperCase();
  const exchange = (req.nextUrl.searchParams.get("exchange") || "").trim() || null;
  if (!ticker) return NextResponse.json({ ok: false, error: "Need ticker" }, { status: 400 });
  try {
    return NextResponse.json(await intrinsicRange(ticker, exchange));
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}
