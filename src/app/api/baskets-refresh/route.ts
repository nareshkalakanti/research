import { NextResponse } from "next/server";
import { lastBasketsRefresh, startBasketsRefresh } from "@/lib/baskets-refresh";
import { runListingSyncIfDue } from "@/lib/listing-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Background refresh of the Nano-tab baskets — pinged by the app while open. */
export async function POST() {
  // Listing sync (new listings, renames, delistings): once a day, in the background.
  void runListingSyncIfDue()
    .then((res) => {
      if (res) console.log(`[listing-sync] ${res.skipped ?? `${res.renamed.length} renamed, ${res.delisted.length} delisted`}`);
    })
    .catch((e) => console.warn("[listing-sync] failed:", e));
  const last = lastBasketsRefresh();
  // At most every 30 minutes, whoever pings.
  if (last && Date.now() - Date.parse(last) < 30 * 60_000) {
    return NextResponse.json({ ok: true, started: false, reason: "recent", last });
  }
  return NextResponse.json({ ok: true, ...startBasketsRefresh(), last });
}
