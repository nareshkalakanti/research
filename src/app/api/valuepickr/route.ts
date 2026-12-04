import { NextRequest, NextResponse } from "next/server";
import {
  analyzeVpTopic,
  startVpSync,
  stopVpSync,
  vpAnalyzing,
  vpCachedAnalysis,
  vpJob,
  vpMonthlyCounts,
  vpProgress,
  vpTopics,
} from "@/lib/valuepickr";

export const runtime = "nodejs";
export const maxDuration = 600;

/**
 * GET  /api/valuepickr                 → topics with 2026 posts + sync job
 * GET  /api/valuepickr?topic=ID        → saved analysis (or null) + monthly post counts
 * POST /api/valuepickr {action:"sync"|"stop"}
 * POST /api/valuepickr {action:"analyze", topic: ID}  → runs the local LLM (minutes)
 */
export async function GET(req: NextRequest) {
  const id = Number(req.nextUrl.searchParams.get("topic"));
  try {
    if (id) {
      return NextResponse.json({ ok: true, analysis: vpCachedAnalysis(id), counts: vpMonthlyCounts(id), analyzing: vpAnalyzing(id), progress: vpProgress(id) });
    }
    return NextResponse.json({ ok: true, ...vpTopics(), job: vpJob() });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { action?: string; topic?: number };
  try {
    if (body.action === "sync") return NextResponse.json({ ok: true, job: startVpSync() });
    if (body.action === "stop") return NextResponse.json({ ok: true, stopping: stopVpSync(), job: vpJob() });
    if (body.action === "analyze" && body.topic) {
      const analysis = await analyzeVpTopic(Number(body.topic));
      return NextResponse.json({ ok: true, analysis, counts: vpMonthlyCounts(Number(body.topic)) });
    }
    return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}
