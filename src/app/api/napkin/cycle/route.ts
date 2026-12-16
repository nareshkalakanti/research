import { NextRequest, NextResponse } from "next/server";
import { buildHeadwinds, buildIndustryCycle, CYCLE, WIND } from "@/lib/value-tools";
import { fetchScreenerCompanyHtml, screenerPausedUntil } from "@/lib/screener-fetch";
import { loadScreenerIndustryMap, saveScreenerIndustryFromPage } from "@/lib/screener-industries";
import { rankRotationBoard } from "@/lib/sector-rotation-board";
import { listRotationSectors } from "@/lib/sector-rotation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Napkin's top card: the market and the stock's own industry on the same readings as
 * Value › Upcycle / Downcycle (breadth vs the 50-day average) and Value › Industry cycle
 * (median 3Y / 5Y return), plus its Sector Trend basket. Read from the same caches.
 */
/** Screener sector › leaf: the same key as value-tools' valueTaxonomy, which the breadth and cycle rows use. */
function industryOf(ticker: string): { sector: string; industry: string } | null {
  const row = loadScreenerIndustryMap().get(ticker);
  const sector = (row?.sector || "").trim();
  const leaf = (row?.sub_sector || "").trim() || (row?.industry || "").trim();
  return sector && leaf ? { sector, industry: leaf } : null;
}

/** Stocks whose Screener page was already read for a missing industry (once per server run). */
const pageTried = new Set<string>();

/**
 * Not in the market crawl (listed after its industry page was crawled): read the industry
 * from the stock's own Screener page and save it. Once per stock; not while Screener is paused.
 */
async function industryFromPage(ticker: string): Promise<{ sector: string; industry: string } | null> {
  if (pageTried.has(ticker) || screenerPausedUntil()) return null;
  pageTried.add(ticker);
  try {
    const html = await fetchScreenerCompanyHtml(ticker, { consolidated: true });
    return saveScreenerIndustryFromPage(ticker, html) ? industryOf(ticker) : null;
  } catch {
    return null;
  }
}

/**
 * Sector Trend for one stock: the Trend basket holding it, the basket's 1M / 3M / 1Y return
 * next to the Nifty 500's, and the "Entering an upcycle" test (1Y below the Nifty, 3M above
 * it, 1M up; 3+ stocks). In several baskets: the one named like its industry, else the smallest.
 */
async function sectorTrendFor(ticker: string, industry: string | null) {
  const norm = (x: string) => x.toLowerCase().replace(/ & /g, " and ").replace(/\s+/g, " ").trim();
  const holding = listRotationSectors().filter((sec) => sec.members.some((m) => m.ticker.toUpperCase() === ticker));
  if (!holding.length) return null;
  const sec =
    (industry ? holding.find((x) => norm(x.label) === norm(industry)) : undefined) ??
    [...holding].sort((a, b) => a.members.length - b.members.length)[0]!;
  const board = await rankRotationBoard("1Y");
  const pct = board.returns[sec.id] ?? {};
  const r1m = pct["1M"] ?? null;
  const r3m = pct["3M"] ?? null;
  const r1y = pct["1Y"] ?? null;
  const bench = { r1m: board.bench["1M"] ?? null, r3m: board.bench["3M"] ?? null, r1y: board.bench["1Y"] ?? null };
  const entering =
    sec.members.length >= 3 &&
    r1m != null && r3m != null && r1y != null && bench.r3m != null && bench.r1y != null &&
    r1y < bench.r1y && r3m > bench.r3m && r1m > 0;
  return { as_of: board.as_of, label: sec.label, n: sec.members.length, r1m, r3m, r1y, bench, entering };
}

export async function GET(req: NextRequest) {
  const ticker = (req.nextUrl.searchParams.get("ticker") || "").trim().toUpperCase();
  if (!ticker) return NextResponse.json({ ok: false, error: "Need ticker" }, { status: 400 });
  try {
    const tax = industryOf(ticker) ?? (await industryFromPage(ticker));
    const [winds, cycle, trend] = await Promise.all([
      buildHeadwinds(),
      buildIndustryCycle(),
      sectorTrendFor(ticker, tax?.industry ?? null).catch(() => null),
    ]);
    const market = winds.rows.find((r) => r.is_market) ?? null;
    const industry = tax ? (winds.rows.find((r) => !r.is_market && r.industry === tax.industry) ?? null) : null;
    const cyc = tax ? (cycle.rows.find((r) => r.industry === tax.industry) ?? null) : null;
    return NextResponse.json({
      ok: true,
      ticker,
      as_of: winds.as_of,
      rules: { wind: WIND, cycle: CYCLE },
      industry_name: tax?.industry ?? null,
      sector_name: tax?.sector ?? null,
      market: market && { n: market.n, above: market.above, below: market.below, score: market.score },
      industry: industry && { n: industry.n, above: industry.above, below: industry.below, score: industry.score },
      cycle: cyc && { status: cyc.status, ret3y: cyc.avg3y, ret5y: cyc.avg5y, n: cyc.n },
      trend,
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
