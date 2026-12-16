import { NextRequest, NextResponse } from "next/server";
import { screenerAnnouncements } from "@/lib/screener-announcements";
import { ScreenerPausedError } from "@/lib/screener-fetch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Napkin: Screener announcements with their AI summaries (?ticker=). */
export async function GET(req: NextRequest) {
  const ticker = (req.nextUrl.searchParams.get("ticker") || "").trim().toUpperCase();
  if (!ticker) return NextResponse.json({ ok: false, error: "Need ticker" }, { status: 400 });
  try {
    const data = await screenerAnnouncements(ticker);
    return NextResponse.json({ ok: true, ticker, ...data });
  } catch (e) {
    const error = e instanceof ScreenerPausedError ? `Screener paused until ${e.until}` : e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error }, { status: 502 });
  }
}
