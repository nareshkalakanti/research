import { NextRequest, NextResponse } from "next/server";
import { cachedAnnualPlBs } from "@/lib/screener-annual";
import { rdcfOwnMargin } from "@/lib/napkin/reverse-dcf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Napkin › Reverse DCF: the stock's own operating margin (median of its last 5 full years, Screener P&L). */
export async function GET(req: NextRequest) {
  const ticker = (req.nextUrl.searchParams.get("ticker") || "").trim().toUpperCase();
  if (!ticker) return NextResponse.json({ ok: false, error: "Need ticker" }, { status: 400 });
  try {
    const { pl } = cachedAnnualPlBs(ticker);
    return NextResponse.json({ ok: true, own: pl ? rdcfOwnMargin(pl) : null });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}
