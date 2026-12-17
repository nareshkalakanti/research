import { NextRequest, NextResponse } from "next/server";
import {
  addBuyback,
  BUYBACK_FIELDS,
  deleteBuyback,
  listBuybacks,
  updateBuyback,
  type BuybackField,
} from "@/lib/buybacks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown, status = 500) =>
  NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status });

/** GET: every tracked buyback (Active and Past). */
export async function GET() {
  try {
    return NextResponse.json({ ok: true, rows: listBuybacks() });
  } catch (e) {
    return fail(e);
  }
}

/**
 * POST
 *   { add: true, stock, status? }   → new row
 *   { id, field, value }            → edit one cell
 *   { id, delete: true }            → remove a row
 */
export async function POST(req: NextRequest) {
  let body: { add?: boolean; stock?: string; status?: string; id?: number; field?: string; value?: unknown; delete?: boolean };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("Invalid JSON", 400);
  }
  try {
    if (body.add) {
      const row = addBuyback(String(body.stock ?? ""), body.status === "past" ? "past" : "active");
      return NextResponse.json({ ok: true, row });
    }
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return fail("Need id", 400);
    if (body.delete) {
      deleteBuyback(id);
      return NextResponse.json({ ok: true });
    }
    const field = String(body.field ?? "");
    if (!(field in BUYBACK_FIELDS)) return fail("Unknown field", 400);
    const row = updateBuyback(id, field as BuybackField, body.value);
    return NextResponse.json({ ok: true, row });
  } catch (e) {
    return fail(e, 400);
  }
}
