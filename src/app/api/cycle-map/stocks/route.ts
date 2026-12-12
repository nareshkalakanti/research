import { NextRequest, NextResponse } from "next/server";
import { cycleStocks } from "@/lib/cycle-map-stocks";
import { withValueRank } from "@/lib/cycle-value-rank";
import { listRotationSectors } from "@/lib/sector-rotation";
import { buildHeadwinds } from "@/lib/value-tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cycle Map stocks.
 *  ?industry= / ?basket= (repeatable): stocks in those Screener industries / Sector Trend baskets.
 *  ?all=1: every stock in the breadth universe, each with its Sector Trend basket (the one
 *  named like its industry, else the smallest holding it), so the page can tag all three readings.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  try {
    if (sp.get("all") === "1") {
      const winds = await buildHeadwinds();
      const industries = winds.rows.filter((r) => !r.is_market).map((r) => r.industry);
      const norm = (x: string) => x.toLowerCase().replace(/ & /g, " and ").replace(/\s+/g, " ").trim();
      const holding = new Map<string, Array<{ id: string; label: string; n: number }>>();
      for (const s of listRotationSectors()) {
        if (s.members.length < 3) continue;
        for (const m of s.members) {
          const k = m.ticker.toUpperCase();
          const list = holding.get(k) ?? [];
          list.push({ id: s.id, label: s.label, n: s.members.length });
          holding.set(k, list);
        }
      }
      const stocks = cycleStocks({ industries }).map((st) => {
        const hs = holding.get(st.ticker.toUpperCase()) ?? [];
        const b =
          (st.industry ? hs.find((h) => norm(h.label) === norm(st.industry!)) : undefined) ??
          [...hs].sort((x, y) => x.n - y.n)[0];
        return { ...st, basket_id: b?.id ?? null, basket: b?.label ?? null };
      });
      return NextResponse.json({ ok: true, stocks: withValueRank(stocks) });
    }
    const industries = sp.getAll("industry").filter(Boolean);
    const baskets = sp.getAll("basket").filter(Boolean);
    if (!industries.length && !baskets.length) return NextResponse.json({ ok: false, error: "Need industry, basket or all=1" }, { status: 400 });
    return NextResponse.json({ ok: true, stocks: withValueRank(cycleStocks({ industries, baskets })) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
