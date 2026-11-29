/**
 * Complexity rank within a StockScans sector / industry.
 * Proxies:
 *   OPM % = latest Screener operating profit ÷ sales
 *   Mcap / Sales = quote/metrics (or Screener) market cap ÷ latest sales
 * Rank: higher OPM first, then higher Mcap/Sales.
 * Incomplete legs (missing OPM, sales, or mcap) are never scored.
 */
import { govGroupForTicker, govGroupsForUniverse } from "@/lib/gov-company-groups";
import { loadMetricsMap, refreshPagePrices } from "@/lib/metrics";
import { indianFyLabel } from "@/lib/napkin/cagr-history";
import { NAPKIN_PERF } from "@/lib/napkin/performance";
import {
  recentlyTried,
  runFill,
  type FillResult,
  type Progress,
} from "@/lib/nanocap-champs";
import { fetchScreenerAnnualPl, type ScreenerAnnualPl } from "@/lib/screener-annual";
import { loadScreenerRatiosMap } from "@/lib/screener-ratios";
import { openSqliteNamed } from "@/lib/sqlite-utils";
import { loadStockMaster } from "@/lib/stock-master";

export type ComplexityBoard = "all" | "main" | "sme" | "group";

export type ComplexityRow = {
  t: string;
  name: string;
  market: string;
  board: "main" | "sme";
  sector: string | null;
  industry: string | null;
  /** Governance business group (`company_groups`). */
  group_key: string | null;
  group_name: string | null;
  /** Latest annual sales ₹ Cr. */
  revenue_cr: number | null;
  revenue_fy: string | null;
  /** Market cap ₹ Cr. */
  mcap_cr: number | null;
  /** Operating profit ÷ sales (ratio). */
  opm: number | null;
  /** Market cap ÷ sales. */
  mcap_sales: number | null;
  /** True when OPM ≥ Napkin complexity bar (15%). */
  opm_high: boolean;
  /** Has enough cache to rank (OPM + sales + mcap). */
  filled: boolean;
  /** Rank within the filtered set (1 = most complex by sort). Null if not rankable. */
  rank: number | null;
};

export type ComplexityGroup = {
  key: string;
  name: string;
  n: number;
  ranked: number;
};

export type ComplexityIndustry = {
  name: string;
  sector: string | null;
  n: number;
  ranked: number;
};

export type ComplexitySector = {
  name: string;
  n: number;
  ranked: number;
};

export type ComplexityCoverage = {
  total: number;
  filled: number;
  missing: number;
  fetchable: number;
};

function isSmeMarket(market: string | null | undefined): boolean {
  const m = (market || "").toUpperCase();
  return m.includes("SME") || m.includes("EMERGE");
}

function lastFinite(values: Array<number | null | undefined>): {
  value: number;
  index: number;
} | null {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i];
    if (v != null && Number.isFinite(v)) return { value: v, index: i };
  }
  return null;
}

function loadPlMap(): Map<string, ScreenerAnnualPl> {
  const out = new Map<string, ScreenerAnnualPl>();
  try {
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      for (const r of db
        .prepare(`SELECT UPPER(ticker) AS t, pl_json FROM screener_annual_pl_cache`)
        .all() as Array<{ t: string; pl_json: string }>) {
        try {
          out.set(r.t, JSON.parse(r.pl_json) as ScreenerAnnualPl);
        } catch {
          /* skip */
        }
      }
    } finally {
      db.close();
    }
  } catch {
    /* missing db */
  }
  return out;
}

/** Market cap ₹ Cr: quote/metrics first (ticker is enough), Screener ratios as fallback. */
function resolveMcapCr(
  t: string,
  metrics: ReturnType<typeof loadMetricsMap>,
  ratios: ReturnType<typeof loadScreenerRatiosMap>,
): number | null {
  const fromQuote = metrics.get(t)?.market_cap_cr;
  if (fromQuote != null && Number.isFinite(fromQuote) && fromQuote > 0) return fromQuote;
  const fromSc = ratios.get(t)?.market_cap_cr;
  if (fromSc != null && Number.isFinite(fromSc) && fromSc > 0) return fromSc;
  return null;
}

function buildRows(): ComplexityRow[] {
  const master = loadStockMaster();
  const plMap = loadPlMap();
  const ratios = loadScreenerRatiosMap();
  const metrics = loadMetricsMap();
  const rows: ComplexityRow[] = [];

  for (const [t, m] of master) {
    if (m.source !== "stockscans") continue;
    if (!m.sector && !m.industry) continue;

    const market = (m.exchange || "NSE").trim() || "NSE";
    const board: "main" | "sme" = isSmeMarket(market) ? "sme" : "main";

    const pl = plMap.get(t);
    const salesHit = pl ? lastFinite(pl.revenue) : null;
    const revenue_cr = salesHit?.value ?? null;
    const revenue_fy =
      salesHit && pl ? indianFyLabel(pl.dates[salesHit.index] || "") : null;

    let opm: number | null = null;
    if (pl && salesHit && salesHit.value > 0) {
      const op = pl.operating_profit[salesHit.index];
      if (op != null && Number.isFinite(op)) opm = op / salesHit.value;
    }

    const mcap_cr = resolveMcapCr(t, metrics, ratios);
    const mcap_sales =
      mcap_cr != null && revenue_cr != null && revenue_cr > 0
        ? mcap_cr / revenue_cr
        : null;

    // All three legs required — never rank incomplete rows.
    const filled =
      opm != null &&
      revenue_cr != null &&
      revenue_cr > 0 &&
      mcap_sales != null;
    const g = govGroupForTicker(t);

    rows.push({
      t,
      name: m.name || t,
      market,
      board,
      sector: m.sector,
      industry: m.industry,
      group_key: g?.key ?? null,
      group_name: g?.name ?? null,
      revenue_cr,
      revenue_fy,
      mcap_cr,
      opm,
      mcap_sales,
      opm_high: opm != null && opm >= NAPKIN_PERF.ebitdaMarginMin,
      filled,
      rank: null,
    });
  }
  return rows;
}

function isRankable(r: ComplexityRow): boolean {
  return r.filled;
}

function sortComplexity(a: ComplexityRow, b: ComplexityRow): number {
  const ao = a.opm ?? -Infinity;
  const bo = b.opm ?? -Infinity;
  if (bo !== ao) return bo - ao;
  const am = a.mcap_sales ?? -Infinity;
  const bm = b.mcap_sales ?? -Infinity;
  if (bm !== am) return bm - am;
  return a.t.localeCompare(b.t);
}

export function buildComplexityUniverse(): {
  rows: ComplexityRow[];
  sectors: ComplexitySector[];
  industries: ComplexityIndustry[];
  groups: ComplexityGroup[];
  as_of: string | null;
} {
  const base = buildRows();
  const sectorMap = new Map<string, { n: number; ranked: number }>();
  const indMap = new Map<string, { sector: string | null; n: number; ranked: number }>();

  for (const r of base) {
    if (r.sector) {
      const s = sectorMap.get(r.sector) ?? { n: 0, ranked: 0 };
      s.n += 1;
      if (isRankable(r)) s.ranked += 1;
      sectorMap.set(r.sector, s);
    }
    if (r.industry) {
      const i = indMap.get(r.industry) ?? { sector: r.sector, n: 0, ranked: 0 };
      i.n += 1;
      if (isRankable(r)) i.ranked += 1;
      if (!i.sector && r.sector) i.sector = r.sector;
      indMap.set(r.industry, i);
    }
  }

  const sectors = [...sectorMap.entries()]
    .map(([name, v]) => ({ name, n: v.n, ranked: v.ranked }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const industries = [...indMap.entries()]
    .map(([name, v]) => ({
      name,
      sector: v.sector,
      n: v.n,
      ranked: v.ranked,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const rankedTickers = new Set(base.filter(isRankable).map((r) => r.t));
  const groups = govGroupsForUniverse(
    base.map((r) => r.t),
    (t) => rankedTickers.has(t),
  );

  return { rows: base, sectors, industries, groups, as_of: new Date().toISOString() };
}

export type ComplexityFilterOpts = {
  sector?: string | null;
  /** Single industry (legacy) or use `industries`. */
  industry?: string | null;
  /** Multi-select industries (empty / omit = all). */
  industries?: string[] | null;
  /** Governance group_key multi-select (empty / omit = all). */
  groups?: string[] | null;
  board?: ComplexityBoard | null;
  /** When true, only OPM ≥ 15%. */
  highOnly?: boolean;
  q?: string | null;
  /** Market cap floor ₹ Cr (0 / null = no floor). */
  minCap?: number | null;
  /** Market cap ceiling ₹ Cr (0 / null = no ceiling). */
  maxCap?: number | null;
};

function listParam(v: string[] | string | null | undefined): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x || "").trim()).filter(Boolean);
  const one = String(v || "").trim();
  return one ? [one] : [];
}

function matchesFilters(r: ComplexityRow, opts?: ComplexityFilterOpts): boolean {
  const sector = (opts?.sector || "").trim();
  const industries = listParam(opts?.industries?.length ? opts.industries : opts?.industry);
  const groups = listParam(opts?.groups);
  const q = (opts?.q || "").trim().toLowerCase();
  const board = (opts?.board || "all").trim().toLowerCase() as ComplexityBoard;
  const highOnly = !!opts?.highOnly;
  const minCap = opts?.minCap != null && Number.isFinite(opts.minCap) ? opts.minCap : 0;
  const maxCap = opts?.maxCap != null && Number.isFinite(opts.maxCap) ? opts.maxCap : 0;

  if (sector && r.sector !== sector) return false;
  if (industries.length && !industries.includes(r.industry ?? "")) return false;
  if (groups.length && !groups.includes(r.group_key ?? "")) return false;
  if (board === "main" && r.board !== "main") return false;
  if (board === "sme" && r.board !== "sme") return false;
  if (board === "group") {
    if (!r.group_key) return false;
    // Group board: only ranked (complete legs) names.
    if (!r.filled) return false;
  }
  if (highOnly && !r.opm_high) return false;
  if (minCap > 0 && (r.mcap_cr ?? 0) < minCap) return false;
  if (maxCap > 0 && (r.mcap_cr ?? Infinity) > maxCap) return false;
  if (q) {
    const blob = `${r.t} ${r.name} ${r.industry ?? ""} ${r.sector ?? ""} ${r.group_name ?? ""}`.toLowerCase();
    if (!blob.includes(q)) return false;
  }
  return true;
}

/**
 * Rank only rows with complete legs (OPM + sales + mcap).
 * Missing / unfilled names are never scored — they stay out of the table
 * (coverage / fetch bar still counts them).
 */
export function rankComplexityRows(
  rows: ComplexityRow[],
  opts?: ComplexityFilterOpts,
): ComplexityRow[] {
  const filtered = rows.filter((r) => matchesFilters(r, opts));
  return filtered
    .filter(isRankable)
    .sort(sortComplexity)
    .map((r, i) => ({ ...r, rank: i + 1 }));
}

export function complexityCoverage(
  rows: ComplexityRow[],
  opts?: ComplexityFilterOpts,
): ComplexityCoverage {
  const filtered = rows.filter((r) => matchesFilters(r, opts));
  const filled = filtered.filter((r) => r.filled).length;
  const missing = filtered.length - filled;
  const tried = recentlyTried("cx");
  const fetchable = filtered.filter((r) => !r.filled && !tried.has(r.t)).length;
  return {
    total: filtered.length,
    filled,
    missing,
    fetchable,
  };
}

/** Missing tickers in the current filter (need OPM/sales and/or mcap). */
export function complexityMissingTickers(
  rows: ComplexityRow[],
  opts?: ComplexityFilterOpts,
): string[] {
  return rows.filter((r) => matchesFilters(r, opts) && !r.filled).map((r) => r.t);
}

function needsPl(r: ComplexityRow): boolean {
  return r.opm == null || r.revenue_cr == null || !(r.revenue_cr > 0);
}

function needsMcap(r: ComplexityRow): boolean {
  return r.mcap_cr == null || !(r.mcap_cr > 0);
}

/**
 * Fill incomplete Complexity legs:
 * - Missing OPM/sales → Screener annual P&L
 * - Missing mcap only → Yahoo quote via metrics (ticker is enough; no Screener)
 */
export async function fillComplexityMissing(
  opts?: ComplexityFilterOpts & { limit?: number },
  onProgress?: Progress,
  shouldStop?: () => boolean,
): Promise<FillResult> {
  const uni = buildComplexityUniverse();
  const byT = new Map(uni.rows.map((r) => [r.t, r]));
  const missing = complexityMissingTickers(uni.rows, opts);
  const limit = opts?.limit ?? 25;
  return runFill(
    "cx",
    missing,
    limit,
    async (t) => {
      const row = byT.get(t);
      let hasPl = row ? !needsPl(row) : false;
      let hasMcap = row ? !needsMcap(row) : false;

      if (!hasPl) {
        const pl = await fetchScreenerAnnualPl(t, { force: true });
        const sales = lastFinite(pl.revenue);
        if (sales && sales.value > 0) {
          const op = pl.operating_profit[sales.index];
          hasPl = op != null && Number.isFinite(op);
        }
      }

      if (!hasMcap) {
        const market = row?.market || "NSE";
        await refreshPagePrices([{ ticker: t, market }], { force: true }).catch(() => 0);
        const m = loadMetricsMap().get(t);
        hasMcap = m?.market_cap_cr != null && m.market_cap_cr > 0;
      }

      return hasPl && hasMcap;
    },
    onProgress,
    shouldStop,
  );
}

export function complexityOpmMin(): number {
  return NAPKIN_PERF.ebitdaMarginMin;
}
