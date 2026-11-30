import { NextRequest, NextResponse } from "next/server";
import { buildPeerPeComparison } from "@/lib/napkin/peer-pe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/napkin/peers?ticker=X[&pe=47.8][&limit=6] — same-industry P/E bars. */
export async function GET(req: NextRequest) {
  try {
    const ticker = (req.nextUrl.searchParams.get("ticker") || "").trim();
    if (!ticker) {
      return NextResponse.json({ ok: false, error: "ticker required" }, { status: 400 });
    }
    const peRaw = req.nextUrl.searchParams.get("pe");
    const peNum = peRaw != null && peRaw !== "" ? Number(peRaw) : null;
    const limitRaw = Number(req.nextUrl.searchParams.get("limit") || "6");
    const limit = Number.isFinite(limitRaw) ? limitRaw : 6;
    return NextResponse.json(
      buildPeerPeComparison(ticker, {
        pe: peNum != null && Number.isFinite(peNum) ? peNum : null,
        limit,
      }),
    );
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
