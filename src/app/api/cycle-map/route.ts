import { NextResponse } from "next/server";
import { buildHeadwinds, buildIndustryCycle, CYCLE, WIND } from "@/lib/value-tools";
import { rankRotationBoard } from "@/lib/sector-rotation-board";
import { listRotationSectors } from "@/lib/sector-rotation";
import { commonStocks } from "@/lib/cycle-map-stocks";
import { withValueRank } from "@/lib/cycle-value-rank";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Value › Cycle Map: one payload joining the three cycle readings, from the same caches
 * as their own pages.
 *  - Breadth per industry (Value › Market Cycle): stocks above vs below their 50-day average.
 *  - Long-term status per industry (Value › Industry Cycle): median 3Y / 5Y return.
 *  - Sector Trend baskets: 1M / 3M / 1Y return next to the Nifty 500's.
 * The page does the counting.
 */
export async function GET() {
  try {
    const [winds, cycle, board] = await Promise.all([
      buildHeadwinds(),
      buildIndustryCycle(),
      rankRotationBoard("1Y").catch(() => null),
    ]);
    const status = new Map(cycle.rows.map((r) => [r.industry, r]));
    const market = winds.rows.find((r) => r.is_market) ?? null;
    const industries = winds.rows
      .filter((r) => !r.is_market)
      .map((r) => {
        const c = status.get(r.industry);
        return {
          industry: r.industry,
          sector: r.sector,
          n: r.n,
          above: r.above,
          below: r.below,
          score: r.score,
          ret3m: r.ret3m,
          status: c?.status ?? null,
          ret3y: c?.ret3y ?? null,
          ret5y: c?.ret5y ?? null,
        };
      });
    const baskets = board
      ? listRotationSectors()
          .filter((s) => s.members.length >= 3)
          .map((s) => {
            const p = board.returns[s.id] ?? {};
            return { id: s.id, label: s.label, n: s.members.length, r1m: p["1M"] ?? null, r3m: p["3M"] ?? null, r1y: p["1Y"] ?? null };
          })
          .filter((b) => b.r3m != null && b.r1y != null)
      : [];
    // Where the readings agree: out-of-favour industries now in an upcycle × Improving baskets.
    const turning = industries
      .filter((r) => r.n >= WIND.minStocks && (r.status === "deep_out" || r.status === "out") && r.score >= WIND.favour)
      .map((r) => r.industry);
    const b3 = board?.bench["3M"] ?? null;
    const b1 = board?.bench["1Y"] ?? null;
    const improving =
      b3 != null && b1 != null
        ? baskets.filter((b) => b.r1y! < b1 && b.r3m! > b3).map((b) => ({ id: b.id, label: b.label, entering: (b.r1m ?? 0) > 0 }))
        : [];
    const common = withValueRank(commonStocks(turning, improving));
    return NextResponse.json({
      ok: true,
      common,
      as_of: winds.as_of,
      rules: { wind: WIND, cycle: CYCLE },
      market: market && { n: market.n, above: market.above, below: market.below, score: market.score },
      industries,
      trend: board
        ? { as_of: board.as_of, bench: { r1m: board.bench["1M"] ?? null, r3m: board.bench["3M"] ?? null, r1y: board.bench["1Y"] ?? null }, baskets }
        : null,
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
