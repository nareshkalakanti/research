import { NextRequest, NextResponse } from "next/server";
import { buildSmeDiscovery, isSmeTickId, setSmeTick } from "@/lib/sme-discovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: SME Discovery list (saved data only). */
export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...buildSmeDiscovery() });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

/** POST { ticker, check, on }: tick or untick a hand check (clean audits, exports, certifications, vendor reliability). */
export async function POST(req: NextRequest) {
  let body: { ticker?: string; check?: string; on?: boolean };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  const ticker = String(body.ticker || "").trim().toUpperCase();
  const check = String(body.check || "");
  if (!ticker || !isSmeTickId(check) || typeof body.on !== "boolean") {
    return NextResponse.json({ ok: false, error: "Need ticker, check and on" }, { status: 400 });
  }
  try {
    return NextResponse.json({ ok: true, ticker, ticks: setSmeTick(ticker, check, body.on) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
