import { NextRequest, NextResponse } from "next/server";
import { loadMetricsMap } from "@/lib/metrics";
import { rankValueSet } from "@/lib/value-rank";
import { buildSectorLeaders, buildTrendLeaders } from "@/lib/sector-leaders";
import { valueLegsForTickers } from "@/lib/value-tools";
import { bootstrapCompanyTicker } from "@/lib/company-ticker-bootstrap";
import { invalidateCompanyCache } from "@/lib/db";
import {
  addRotationMember,
  createRotationSector,
  deleteRotationSector,
  getRotationSector,
  listRotationSectors,
  removeRotationMember,
  renameRotationSector,
  setRotationStarred,
} from "@/lib/sector-rotation";
import {
  buildRotationDetail,
  buildRotationList,
  buildRotationTopStocks,
  buildUpcycle,
  ALL_CAPS,
  businessGroupNamesByTicker,
  buildDivergence,
  tickerInMcapBand,
  isDivergenceId,
  divergenceBasket,
  divergenceSubSectorIndex,
  parseDivergenceSource,
  parseDivergenceBoard,
  buildRotationLiteBoard,
  hydrateRotationCards,
  invalidateRotationRank,
  isRollupSectorId,
  rankRotationBoard,
  resolveRotationSector,
  loadRotationMemberHtPatches,
  refreshAllMissingHtIv,
  refreshAllRotationMetricsGaps,
  refreshMissingHtIvForMembers,
  refreshRotationMemberMetrics,
  syncMetricsFromBars,
  parseMcapBand,
} from "@/lib/sector-rotation-board";

import { syncRotationFromMaster } from "@/lib/stock-master";
import {
  addThemeMember,
  createTheme,
  deleteTheme,
  getTheme,
  isThemeId,
  removeThemeMember,
  renameTheme,
  setThemeStarred,
} from "@/lib/rotation-themes";
import { screenerPausedUntil } from "@/lib/screener-fetch";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const range = sp.get("range") || "6M";
  const weight = sp.get("weight") === "cap" ? "cap" : "equal";
  const id = (sp.get("id") || "").trim();
  // The page's market-cap range: returns are built from the stocks inside it.
  const band = parseMcapBand(sp.get("minCap"), sp.get("maxCap"));
  // Divergence pages send both fields: blank means every market cap (no bounds), not the slide's default.
  const divBand = band ?? (sp.has("maxCap") ? { min: 0, max: 0 } : null);
  try {
    if (sp.get("summary") === "1") {
      const rows = listRotationSectors().map((s) => ({
        id: s.id,
        label: s.label,
        n: s.members.length,
        starred: s.starred,
        created_at: s.created_at,
      }));
      return NextResponse.json({
        ok: true,
        n: rows.length,
        sectors: rows,
      });
    }
    if (id) {
      // Divergence groups take the page's range as their membership: the return is built from all of them.
      if (isDivergenceId(id)) {
        const sector = divergenceBasket(id, divBand, parseDivergenceBoard(sp.get("board")));
        if (!sector) return NextResponse.json({ error: "not found" }, { status: 404 });
        // Value ranking (as on Value › Ranking) among this basket's stocks only.
        if (sp.get("value") === "1") {
          const metrics = loadMetricsMap();
          const tickers = sector.members.map((m) => m.ticker.toUpperCase());
          const legs = valueLegsForTickers(tickers, new Map(tickers.map((t) => [t, metrics.get(t)?.market_cap_cr ?? null])));
          const ranked = rankValueSet(tickers.map((t) => ({ t, ...legs.get(t)! })));
          return NextResponse.json({ ok: true, of: ranked.length, rows: ranked });
        }
        return NextResponse.json({ ok: true, ...(await buildRotationDetail(sector, range, weight, null)) });
      }
      const sector = resolveRotationSector(id);
      if (!sector) {
        return NextResponse.json({ error: "not found" }, { status: 404 });
      }
      if (sp.get("list") === "1") {
        return NextResponse.json({ ok: true, id: sector.id, ...(await buildRotationList(sector, range)) });
      }
      // Value ranking (as on Value › Ranking) among this sector's stocks: the Trends drawer's Value sort.
      if (sp.get("value") === "1") {
        const metrics = loadMetricsMap();
        const tickers = sector.members.map((m) => m.ticker.toUpperCase());
        const legs = valueLegsForTickers(tickers, new Map(tickers.map((t) => [t, metrics.get(t)?.market_cap_cr ?? null])));
        const ranked = rankValueSet(tickers.map((t) => ({ t, ...legs.get(t)! })));
        return NextResponse.json({ ok: true, of: ranked.length, rows: ranked });
      }
      if (sp.get("members") === "1") {
        return NextResponse.json({
          ok: true,
          sector: { ...sector, members: sector.members, n: sector.members.length },
        });
      }
      const detail = await buildRotationDetail(sector, range, weight, band);
      return NextResponse.json({ ok: true, ...detail });
    }
    // Ticker → business group names, for the Mono pages' group tags.
    if (sp.get("groupsOf") === "1") {
      return NextResponse.json({ ok: true, groups: businessGroupNamesByTicker() });
    }
    // Every stock's Divergence sector and sub-sector (all sizes, both boards): for the basket spread line.
    if (sp.get("divergence") === "subs") {
      return NextResponse.json({ ok: true, subOf: Object.fromEntries(divergenceSubSectorIndex(parseDivergenceSource(sp.get("src"))).subOf) });
    }
    // Sector leaders: top sub-sectors over 1Y / 6M / 3M / 1M, and the leaders' stocks by Value rank.
    if (sp.get("leaders") === "1") {
      const minN = Math.max(1, Math.min(50, Number(sp.get("minN")) || 3));
      // Trends › Leaders: the Trends industry baskets on their card returns (the page's own cap range and Min).
      if (sp.get("src") === "trend") {
        return NextResponse.json({ ok: true, ...(await buildTrendLeaders(weight, band, minN)) });
      }
      return NextResponse.json({ ok: true, ...(await buildSectorLeaders(weight, divBand, parseDivergenceBoard(sp.get("board")), minN, parseDivergenceSource(sp.get("src")))) });
    }
    if (sp.get("divergence") === "1") {
      const src = parseDivergenceSource(sp.get("src"));
      if (src === "groups") {
        // Business groups: returns from all their companies; the market cap range keeps the groups with a company inside it.
        const d = await buildDivergence(weight, ALL_CAPS, parseDivergenceBoard(sp.get("board")), src);
        const metrics = loadMetricsMap();
        const sectors = d.sectors
          .map((s) => ({
            ...s,
            subs: s.subs.filter((b) => (d.subMembers.get(`${s.key}|${b.label}`) ?? []).some((m) => tickerInMcapBand(m.ticker, divBand, metrics))),
          }))
          .filter((s) => s.subs.length);
        return NextResponse.json({ ok: true, as_of: d.as_of, sectors, filled: d.filled });
      }
      const d = await buildDivergence(weight, divBand, parseDivergenceBoard(sp.get("board")), src);
      return NextResponse.json({ ok: true, as_of: d.as_of, sectors: d.sectors, filled: d.filled });
    }
    if (sp.get("upcycle") === "1") {
      return NextResponse.json({ ok: true, ...(await buildUpcycle(weight)) });
    }
    if (sp.get("top") === "1") {
      return NextResponse.json({ ok: true, ...(await buildRotationTopStocks(range, weight)) });
    }
    if (sp.get("lite") === "1") {
      const board = buildRotationLiteBoard();
      return NextResponse.json({ ok: true, ...board });
    }
    if (sp.get("rank") === "1") {
      const board = await rankRotationBoard(range, weight, band);
      return NextResponse.json({ ok: true, ...board });
    }
    const hydrateRaw = (sp.get("hydrate") || "").trim();
    if (hydrateRaw) {
      const ids = hydrateRaw.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 24);
      const board = await hydrateRotationCards(ids, range, weight, band);
      return NextResponse.json({ ok: true, ...board });
    }
    const board = buildRotationLiteBoard();
    return NextResponse.json({ ok: true, ...board });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  let body: {
    create?: boolean;
    /** With create: make a theme (hand-built basket) instead of an industry. */
    theme?: boolean;
    label?: string;
    id?: string;
    rename?: boolean;
    deleteSector?: boolean;
    add?: boolean;
    remove?: boolean;
    star?: boolean;
    starred?: boolean;
    refreshMetrics?: boolean;
    /** Fill missing Sales Growth / ROCE / P/B (Hard-Truth ranking legs). */
    refreshHt?: boolean;
    /** Rebuild baskets from StockScans sectors (stock master). */
    syncStockscans?: boolean;
    ticker?: string;
    name?: string;
    market?: string;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  try {
    if (body.syncStockscans) {
      const res = syncRotationFromMaster();
      invalidateRotationRank();
      return NextResponse.json({ ok: true, ...res, created: res.created.length, created_labels: res.created });
    }
    if (body.refreshHt) {
      const id = (body.id || "").trim();
      if (id) {
        const sector = resolveRotationSector(id);
        if (!sector) {
          return NextResponse.json({ ok: false, error: "not found" }, { status: 404 });
        }
        const result = await refreshMissingHtIvForMembers(sector.members);
        const members = loadRotationMemberHtPatches(
          sector.members,
          sector.label,
        );
        return NextResponse.json({ ok: true, ...result, members, paused_until: screenerPausedUntil() });
      }
      const result = await refreshAllMissingHtIv();
      return NextResponse.json({ ok: true, ...result, paused_until: screenerPausedUntil() });
    }
    if (body.refreshMetrics) {
      // Fresh prices → cached period ranks are stale.
      invalidateRotationRank();
      const id = (body.id || "").trim();
      if (id) {
        const sector = resolveRotationSector(id);
        if (!sector) {
          return NextResponse.json({ ok: false, error: "not found" }, { status: 404 });
        }
        const saved = await refreshRotationMemberMetrics(sector.members, {
          force: true,
        });
        return NextResponse.json({ ok: true, saved });
      }
      const saved = await refreshAllRotationMetricsGaps();
      // Stale rows: latest cached close → price and market cap (no Yahoo quote needed).
      const fromBars = syncMetricsFromBars();
      return NextResponse.json({ ok: true, saved, from_bars: fromBars });
    }
    if (body.create && body.theme) {
      const sector = createTheme(body.label || "");
      invalidateRotationRank();
      return NextResponse.json({ ok: true, sector });
    }
    if (body.create) {
      const sector = createRotationSector(body.label || "");
      return NextResponse.json({ ok: true, sector });
    }
    const id = (body.id || "").trim();
    if (!id) {
      return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
    }
    // Virtual baskets (StockScans sector rollups, Divergence groups) are read-only.
    if ((isRollupSectorId(id) || isDivergenceId(id)) && (body.rename || body.star || body.deleteSector || body.add || body.remove)) {
      return NextResponse.json(
        { ok: false, error: "This basket is built automatically and is read-only" },
        { status: 400 },
      );
    }
    // Themes: same actions, their own store (a stock can be in many themes).
    if (isThemeId(id)) {
      if (body.rename) {
        renameTheme(id, body.label || "");
        return NextResponse.json({ ok: true, sector: getTheme(id) });
      }
      if (body.star) {
        setThemeStarred(id, Boolean(body.starred));
        return NextResponse.json({ ok: true, sector: getTheme(id) });
      }
      if (body.deleteSector) {
        deleteTheme(id);
        return NextResponse.json({ ok: true });
      }
      if (body.add) {
        const ticker = (body.ticker || "").trim().toUpperCase();
        if (!ticker) return NextResponse.json({ ok: false, error: "ticker required" }, { status: 400 });
        addThemeMember(id, { ticker, name: body.name || ticker, market: body.market || "NSE" });
        void bootstrapCompanyTicker(ticker, { name: body.name || ticker, market: body.market || null })
          .then(() => invalidateCompanyCache())
          .catch(() => undefined);
        return NextResponse.json({ ok: true, sector: getTheme(id) });
      }
      if (body.remove) {
        removeThemeMember(id, body.ticker || "");
        return NextResponse.json({ ok: true, sector: getTheme(id) });
      }
      return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
    }
    if (body.rename) {
      const keptId = renameRotationSector(id, body.label || "");
      return NextResponse.json({
        ok: true,
        sector: getRotationSector(keptId),
      });
    }
    if (body.star) {
      setRotationStarred(id, Boolean(body.starred));
      return NextResponse.json({ ok: true, sector: getRotationSector(id) });
    }
    if (body.deleteSector) {
      deleteRotationSector(id);
      return NextResponse.json({ ok: true });
    }
    if (body.add) {
      const ticker = (body.ticker || "").trim().toUpperCase();
      if (!ticker) {
        return NextResponse.json(
          { ok: false, error: "ticker required" },
          { status: 400 },
        );
      }
      addRotationMember(id, {
        ticker,
        name: body.name || ticker,
        market: body.market || "NSE",
      });
      void bootstrapCompanyTicker(ticker, {
        name: body.name || ticker,
        market: body.market || null,
      })
        .then(() => invalidateCompanyCache())
        .catch((err) =>
          console.warn(
            "[rotation] about bootstrap skipped:",
            err instanceof Error ? err.message : err,
          ),
        );
      return NextResponse.json({ ok: true, sector: getRotationSector(id) });
    }
    if (body.remove) {
      removeRotationMember(id, body.ticker || "");
      return NextResponse.json({ ok: true, sector: getRotationSector(id) });
    }
    return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status: 400 });
  }
}
