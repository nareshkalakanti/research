import { NextRequest, NextResponse } from "next/server";
import { demergerFetchJob, startDemergerFetch } from "@/lib/demerger-fetch";
import { listDemergers } from "@/lib/demergers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown, status = 500) =>
  NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status });

/** GET: every company's latest demerger and its steps, plus the "Fetch latest" job state. */
export async function GET() {
  try {
    return NextResponse.json({ ok: true, rows: listDemergers(), job: demergerFetchJob() });
  } catch (e) {
    return fail(e);
  }
}

/** POST { fetchLatest: true } → start reading Screener's demerger announcements in the background. */
export async function POST(req: NextRequest) {
  let body: { fetchLatest?: boolean };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("Invalid JSON", 400);
  }
  if (!body.fetchLatest) return fail("Nothing to do", 400);
  try {
    return NextResponse.json({ ok: true, job: startDemergerFetch() });
  } catch (e) {
    return fail(e);
  }
}
