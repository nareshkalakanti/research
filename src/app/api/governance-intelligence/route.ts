import { NextRequest, NextResponse } from "next/server";
import { loadGovernanceIntelligence } from "@/lib/governance-intelligence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const q = (sp.get("q") || "").trim();
    const mcapMin =
      sp.get("mcapMin") != null && Number.isFinite(Number(sp.get("mcapMin")))
        ? Number(sp.get("mcapMin"))
        : 0;
    const mcapMax =
      sp.get("mcapMax") != null && Number.isFinite(Number(sp.get("mcapMax")))
        ? Number(sp.get("mcapMax"))
        : 1000;
    const data = loadGovernanceIntelligence({ q, mcapMin, mcapMax });
    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    const message =
      err instanceof Error ? err.message.slice(0, 240) : "Governance intelligence load failed";
    console.error("[api/governance-intelligence]", err);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
