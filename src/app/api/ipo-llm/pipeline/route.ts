import { NextResponse } from "next/server";
import { pipelineStatus, startStep } from "@/lib/llm-pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: where the LLM pipeline stands. POST {step}: start one step in the background. */
export async function GET() {
  try {
    return NextResponse.json(pipelineStatus());
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { step?: string };
  const r = startStep(String(body.step ?? ""));
  return NextResponse.json(r, { status: r.ok ? 200 : 409 });
}
