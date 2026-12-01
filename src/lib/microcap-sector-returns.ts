import {
  boardIntelOverlayForTickers,
  boardLinkedCountsForTickers,
  independentDirectorCountsForTickers,
  listedVcGovForTickers,
} from "./company-network";
import { companyBoardScoresForTickers } from "./governance-map";
import { BRIDGE_TINY_MAX_CR } from "./gov-score";
import { loadHoldings } from "./holdings";
import { loadMetricsMap } from "./metrics";
import { adjustedKey, loadAdjustedSeries } from "./adjusted-bars";
import { loadExchangeHistory } from "./exchange-bars";
import {
  byReturn,
  DEFAULT_AGGREGATION,
  groupStats,
  mean,
  poles,
  checkedReturn12m,
  PRICE_TOLERANCE_DAYS,
  twelveMonthsBefore,
  type Aggregation,
  type CompanyReturn,
  type ExclusionReason,
  type GroupStats,
  type Return12m,
} from "./sector-divergence";
import { loadStockscansIndustry } from "./stockscans";
import { loadStockMaster } from "./stock-master";
import { runConcurrent } from "./scrape-pool";
import {
  loadTickertapeRatiosMap,
  tickertapeDivChecked,
  writeTickertapeRatiosCache,
} from "./tickertape-ratios-cache";
import { tickertapeStockRatios } from "./web-mcap";
import { valueLegsForTickers, type ValueNa } from "./value-tools";

/** Microcap board for the sector-return table (≤ this market cap). */
export const MICROCAP_SECTOR_MAX_CR = 1000;

/** Main = NSE + BSE, SME = NSE SME + BSE SME. SME names are never mixed into Main. */
export const MICROCAP_BOARDS = ["Main", "SME"] as const;
export type MicrocapBoardFilter = (typeof MICROCAP_BOARDS)[number];

const BOARD_EXCHANGES: Record<MicrocapBoardFilter, readonly string[]> = {
  Main: ["NSE", "BSE"],
  SME: ["NSE SME", "BSE SME"],
};

const boardOf = (market: string) => MICROCAP_BOARDS.find((b) => BOARD_EXCHANGES[b].includes(market)) ?? null;

/** Value-style ranks inside the Top/Bot pocket or sector set (lower total = better). */
export type MicrocapValueRanks = {
  /** Names with Sales + ROCE + P/B usable for the Value ranking. */
  n_value: number;
  avg_sales3y: number | null;
  avg_roce3y: number | null;
  avg_pb: number | null;
  gR: number | null;
  rR: number | null;
  pR: number | null;
  /** gR + rR + pR — null when the pocket/sector is not Value-rankable. */
  total: number | null;
};

/** Groups with no valid return are left off the board, so the average always exists. */
type Averaged = GroupStats & { avg_ret_1y: number };

export type MicrocapIndustryReturn = {
  industry: string;
} & Averaged &
  MicrocapValueRanks;

export type MicrocapSectorReturn = {
  sector: string;
  /** Best / worst sub-sector with enough valid names. */
  low: MicrocapIndustryReturn | null;
  high: MicrocapIndustryReturn | null;
  /** High minus Low, percentage points. */
  divergence: number | null;
  industries: MicrocapIndustryReturn[];
} & Averaged &
  MicrocapValueRanks;

export type MicrocapExcluded = {
  ticker: string;
  name: string;
  reason: ExclusionReason;
  sector: string | null;
  industry: string | null;
};

export type MicrocapPole = { sector: string; industry: string; ret_1y: number };

export type MicrocapSectorBoard = {
  min_mcap_cr: number;
  max_mcap_cr: number;
  board: MicrocapBoardFilter;
  /** Min names with a valid return before a sub-sector can rank High / Low. */
  min_industry_n: number;
  aggregation: Aggregation;
  sectors: MicrocapSectorReturn[];
  /** Best and worst sub-sector across every sector on this exchange board. */
  board_high: MicrocapPole | null;
  board_low: MicrocapPole | null;
  board_divergence: number | null;
  stocks_with_return: number;
  /** Names with a StockScans sector in the band on this board. */
  stocks_in_universe: number;
  excluded: MicrocapExcluded[];
  /** First day in the window whose exchange files are missing (nothing can be checked). */
  exchange_gap: string | null;
  /** Calculation date (latest close held for this board) and its 12-months-earlier target. */
  as_of: string | null;
  start_target: string | null;
  /** Included names whose end close is older than the calculation date. */
  lagging_end_n: number;
  /** Classified in-band names per exchange. */
  board_counts: Record<string, number>;
  /** StockScans industries of personal holdings. */
  holdings_industries: string[];
};

const marketOf = (market: string | null | undefined) => (market || "NSE").trim().toUpperCase();

type Taxonomy = ReturnType<typeof loadStockscansIndustry>;

/** Micro Monopolies taxonomy = StockScans: sector on top, industry under it. */
function resolveSectorIndustry(ticker: string, taxonomy: Taxonomy): { sector: string; industry: string } | null {
  const row = taxonomy.get(ticker.toUpperCase());
  const sector = (row?.sector || "").trim();
  if (!sector) return null;
  return { sector, industry: (row!.industry || "").trim() || "Unlabelled" };
}

const daysBefore = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

type Universe = {
  asOf: string | null;
  /** Classified names in the band on this board, each with its 12M result. */
  names: Array<{
    ticker: string;
    market: string;
    mcap_cr: number;
    sector: string;
    industry: string;
    result: Return12m;
  }>;
  unclassified: string[];
  boardCounts: Record<string, number>;
  /** First day in the window whose exchange files are missing. */
  exchangeGap: string | null;
};

/**
 * One board's universe and returns — shared by every Micro Monopolies view, so
 * they all use the same calculation date. The date is the latest close held for
 * any classified name on the board, whatever the market-cap band.
 */
function microcapUniverse(
  board: MicrocapBoardFilter,
  minMcap: number,
  maxMcap: number,
  taxonomy: Taxonomy,
): Universe {
  const series = loadAdjustedSeries();
  const metrics = loadMetricsMap();
  let asOf = "";
  const boardCounts: Record<string, number> = {};
  const unclassified: string[] = [];
  const inBand: Array<Omit<Universe["names"][number], "result">> = [];
  for (const [ticker, row] of metrics) {
    const market = marketOf(row.market);
    const t = ticker.toUpperCase();
    const own = boardOf(market);
    const resolved = resolveSectorIndustry(t, taxonomy);
    if (own === board && resolved) {
      const last = series.get(adjustedKey(t, market))?.bars.at(-1)?.date ?? "";
      if (last > asOf) asOf = last;
    }
    const mcap = row.market_cap_cr;
    if (!own || mcap == null || !inMcapBand(mcap, minMcap, maxMcap)) continue;
    if (resolved) boardCounts[own] = (boardCounts[own] ?? 0) + 1;
    if (own !== board) continue;
    if (!resolved) unclassified.push(t);
    else inBand.push({ ticker: t, market, mcap_cr: mcap, ...resolved });
  }
  const exchangeOf = (market: string) => (market.startsWith("BSE") ? "BSE" : "NSE") as "NSE" | "BSE";
  const histories = new Map(
    [...new Set(BOARD_EXCHANGES[board].map(exchangeOf))].map((ex) => [ex, loadExchangeHistory(ex)] as const),
  );
  // One date for both exchanges, never past either one's last file (those closes couldn't be checked).
  for (const h of histories.values()) if (h.lastDay && h.lastDay < asOf) asOf = h.lastDay;
  const windowStart = asOf ? daysBefore(twelveMonthsBefore(asOf), PRICE_TOLERANCE_DAYS) : "";
  const downloaded = [...histories.values()].every((h) => h.lastDay);
  const exchangeGap =
    asOf && downloaded
      ? ([...histories.values()]
          .map((h) => h.firstGap(windowStart, asOf))
          .filter((d): d is string => !!d)
          .sort()[0] ?? null)
      : null;
  const checked = !!asOf && downloaded && !exchangeGap;
  const names = inBand.map((c) => {
    const s = series.get(adjustedKey(c.ticker, c.market));
    const result: Return12m =
      !s || !asOf
        ? { ok: false, reason: "no_prices" }
        : !checked
          ? { ok: false, reason: "unchecked" }
          : checkedReturn12m(s.bars, histories.get(exchangeOf(c.market))!.trades(c.ticker), asOf, s.corrected);
    return { ...c, result };
  });
  return { asOf: asOf || null, names, unclassified, boardCounts, exchangeGap };
}

/** Names the price update covers for this board and band. */
export function microcapPriceTargets(opts: {
  board: MicrocapBoardFilter;
  minMcapCr?: number;
  maxMcapCr?: number;
}): Array<{ ticker: string; market: string }> {
  return microcapUniverse(
    opts.board,
    Math.max(0, opts.minMcapCr ?? 0),
    opts.maxMcapCr ?? MICROCAP_SECTOR_MAX_CR,
    loadStockscansIndustry(),
  ).names.map(({ ticker, market }) => ({ ticker, market }));
}

type ValueAgg = {
  total: number;
  valid: CompanyReturn[];
  sales: number[];
  roce: number[];
  pb: number[];
  /** Recoveries counted in sales avg but flagged for pocket-level growth ranking. */
  recovery_n: number;
};

function emptyAgg(): ValueAgg {
  return { total: 0, valid: [], sales: [], roce: [], pb: [], recovery_n: 0 };
}

function valueRanksFromAgg(a: ValueAgg): MicrocapValueRanks {
  // sales/roce/pb only get a push when the stock has a full triple.
  return {
    n_value: a.sales.length,
    avg_sales3y: mean(a.sales),
    avg_roce3y: mean(a.roce),
    avg_pb: mean(a.pb),
    gR: null,
    rR: null,
    pR: null,
    total: null,
  };
}

/** Rank items like Value: Sales ↑ · ROCE ↑ · P/B ↓ · total = sum of ranks (lower better). */
function applyValueRanks<T extends MicrocapValueRanks>(
  rows: T[],
  opts: {
    sales: (r: T) => number;
    roce: (r: T) => number;
    pb: (r: T) => number;
    /** True → ranked last on the growth leg (recovery-heavy pocket). */
    recovery?: (r: T) => boolean;
  },
): void {
  const work = rows.filter((r) => r.n_value > 0 && r.avg_sales3y != null && r.avg_roce3y != null && r.avg_pb != null);
  const rankBy = (vals: Array<[T, number]>, desc: boolean) => {
    const s = [...vals].sort((a, b) => (desc ? b[1] - a[1] : a[1] - b[1]));
    const out = new Map<T, number>();
    s.forEach(([row, v], i) => out.set(row, i > 0 && v === s[i - 1]![1] ? out.get(s[i - 1]![0])! : i + 1));
    return out;
  };
  const g = rankBy(
    work.map((r) => [r, opts.recovery?.(r) ? Number.NEGATIVE_INFINITY : opts.sales(r)] as [T, number]),
    true,
  );
  const o = rankBy(
    work.map((r) => [r, opts.roce(r)] as [T, number]),
    true,
  );
  const p = rankBy(
    work.map((r) => [r, opts.pb(r)] as [T, number]),
    false,
  );
  for (const r of work) {
    const gR = g.get(r)!;
    const rR = o.get(r)!;
    const pR = p.get(r)!;
    r.gR = gR;
    r.rR = rR;
    r.pR = pR;
    r.total = gR + rR + pR;
  }
}

/** Inclusive mcap band in ₹ Cr (min 0 = no floor). */
function inMcapBand(mcap: number, minMcap: number, maxMcap: number): boolean {
  if (!(mcap > 0) || !Number.isFinite(mcap)) return false;
  if (mcap > maxMcap) return false;
  if (minMcap > 0 && mcap < minMcap) return false;
  return true;
}

/**
 * One board, names in the mcap band: 12M return by StockScans sector ›
 * industry on adjusted closes, plus Value-style Sales / ROCE / P/B ranks.
 * Every sub-sector is listed; only those with `minIndustryN` valid names rank.
 */
export function buildMicrocapSectorReturns(opts: {
  board: MicrocapBoardFilter;
  maxMcapCr?: number;
  /** Inclusive floor in ₹ Cr (0 = no floor). */
  minMcapCr?: number;
  minIndustryN?: number;
  aggregation?: Aggregation;
}): MicrocapSectorBoard {
  const maxMcap = opts.maxMcapCr ?? MICROCAP_SECTOR_MAX_CR;
  const minMcap = Math.max(0, opts.minMcapCr ?? 0);
  const { board } = opts;
  const minInd = Math.max(1, opts.minIndustryN ?? 2);
  const aggregation = opts.aggregation ?? DEFAULT_AGGREGATION;
  const taxonomy = loadStockscansIndustry();
  const master = loadStockMaster();
  const uni = microcapUniverse(board, minMcap, maxMcap, taxonomy);
  const nameOf = (t: string) => master.get(t)?.name?.trim() || t;

  const hits = uni.names.filter((c) => c.result.ok);
  const legs = valueLegsForTickers(
    hits.map((h) => h.ticker),
    new Map(hits.map((h) => [h.ticker, h.mcap_cr] as const)),
  );

  const bySector = new Map<string, ValueAgg>();
  const byInd = new Map<string, Map<string, ValueAgg>>();
  const excluded: MicrocapExcluded[] = uni.unclassified.map((ticker) => ({
    ticker,
    name: nameOf(ticker),
    reason: "no_sector",
    sector: null,
    industry: null,
  }));

  for (const c of uni.names) {
    const push = (a: ValueAgg) => {
      a.total += 1;
      if (!c.result.ok) return;
      a.valid.push({ ticker: c.ticker, name: nameOf(c.ticker), ret: c.result.ret });
      const leg = legs.get(c.ticker);
      // Pocket/sector Value avg needs a real P/B (skip negative-equity names here).
      if (!leg || leg.sales3y == null || leg.roce3y == null || leg.pb == null || !(leg.pb > 0)) return;
      a.sales.push(leg.sales3y);
      a.roce.push(leg.roce3y);
      a.pb.push(leg.pb);
      if (leg.sales_recovery) a.recovery_n += 1;
    };

    const sec = bySector.get(c.sector) ?? emptyAgg();
    push(sec);
    bySector.set(c.sector, sec);

    const indMap = byInd.get(c.sector) ?? new Map<string, ValueAgg>();
    const ind = indMap.get(c.industry) ?? emptyAgg();
    push(ind);
    indMap.set(c.industry, ind);
    byInd.set(c.sector, indMap);

    if (!c.result.ok)
      excluded.push({
        ticker: c.ticker,
        name: nameOf(c.ticker),
        reason: c.result.reason,
        sector: c.sector,
        industry: c.industry,
      });
  }

  type Recovering = { _recovery?: boolean };
  const recovering = (a: ValueAgg) => a.sales.length > 0 && a.recovery_n > a.sales.length / 2;
  const averaged = <T extends GroupStats>(g: T) => g as T & Averaged;
  const withReturn = [...bySector.entries()].filter(([, a]) => a.valid.length);
  const sectors: Array<MicrocapSectorReturn & Recovering> = withReturn.map(([sector, agg]) => {
    const industries: Array<MicrocapIndustryReturn & Recovering> = [...byInd.get(sector)!.entries()]
      .filter(([, a]) => a.valid.length)
      .map(([industry, a]) => ({
        industry,
        ...averaged(groupStats(a.total, a.valid, aggregation)),
        ...valueRanksFromAgg(a),
        _recovery: recovering(a),
      }))
      .sort(byReturn("desc", (x) => x.industry));
    const { high, low, divergence } = poles(industries, minInd);
    return {
      sector,
      ...averaged(groupStats(agg.total, agg.valid, aggregation)),
      ...valueRanksFromAgg(agg),
      low,
      high,
      divergence,
      industries,
      _recovery: recovering(agg),
    };
  });
  sectors.sort(byReturn("desc", (x) => x.sector));

  // Value-rank pockets across the board (mutate industry objects in place).
  const valueLegsOf = {
    sales: (r: MicrocapValueRanks) => r.avg_sales3y!,
    roce: (r: MicrocapValueRanks) => r.avg_roce3y!,
    pb: (r: MicrocapValueRanks) => r.avg_pb!,
    recovery: (r: MicrocapValueRanks & Recovering) => !!r._recovery,
  };
  applyValueRanks(
    sectors.flatMap((s) => s.industries as Array<MicrocapIndustryReturn & Recovering>).filter((i) => i.n_value >= minInd),
    valueLegsOf,
  );
  applyValueRanks(
    sectors.filter((s) => s.n_value >= minInd),
    valueLegsOf,
  );
  for (const s of sectors) {
    delete s._recovery;
    for (const ind of s.industries) delete (ind as Recovering)._recovery;
  }

  const across = poles(
    sectors.flatMap((s) => s.industries.map((i) => ({ sector: s.sector, industry: i.industry, n: i.n, ret_1y: i.ret_1y }))),
    minInd,
  );
  const pole = (p: (typeof across)["high"]): MicrocapPole | null =>
    p ? { sector: p.sector, industry: p.industry, ret_1y: p.ret_1y! } : null;

  excluded.sort((a, b) => a.reason.localeCompare(b.reason) || a.name.localeCompare(b.name));

  return {
    min_mcap_cr: minMcap,
    max_mcap_cr: maxMcap,
    board,
    min_industry_n: minInd,
    aggregation,
    sectors,
    board_high: pole(across.high),
    board_low: pole(across.low),
    board_divergence: across.divergence,
    stocks_with_return: hits.length,
    stocks_in_universe: uni.names.length,
    excluded,
    exchange_gap: uni.exchangeGap,
    as_of: uni.asOf,
    start_target: uni.asOf ? twelveMonthsBefore(uni.asOf) : null,
    lagging_end_n: hits.filter((h) => h.result.ok && h.result.end_date !== uni.asOf).length,
    board_counts: uni.boardCounts,
    holdings_industries: holdingsIndustries(taxonomy),
  };
}

/** StockScans industries of personal holdings. */
function holdingsIndustries(taxonomy: Taxonomy): string[] {
  const out = new Set<string>();
  try {
    for (const h of loadHoldings()) {
      const r = resolveSectorIndustry(h.ticker.toUpperCase(), taxonomy);
      if (r?.industry) out.add(r.industry);
    }
  } catch {
    /* no holdings db */
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

export type MicrocapStockRow = {
  ticker: string;
  name: string;
  market: string | null;
  mcap_cr: number | null;
  ret_1y: number;
  /** Closes the return was measured between. */
  start_date: string;
  start_close: number;
  end_date: string;
  end_close: number;
  sector: string;
  industry: string;
  /** Dividend yield in percent points when cached (Tickertape). */
  div_yield_pct: number | null;
  /** Other listed boards sharing ≥1 director (gov board map). */
  board_links: number;
  /** Connected listed companies with larger market cap (Governance Intelligence). */
  larger_connected_companies: number;
  /** Share of directors also seated on other listed boards (%). */
  external_share_pct: number | null;
  /** Governance Map board score (null when unscored). */
  board_score: number | null;
  /** Independent directors on this board (0 when none / unknown). */
  independent_n: number;
  /** Listed-VC gov: not family-heavy + ≥1 really-small board link. */
  gov_pass: boolean;
  /** Continuous Listed-VC gov score (higher better). */
  gov_score: number;
  family_n: number;
  board_n: number;
  /** Linked listed boards with mcap ≤ ₹500 Cr. */
  small_link_n: number;
  /** Gov rank among passers (1 = best; null = filtered / unscored). */
  govR: number | null;
  /** Value legs (same sources as Value / Intrinsic Value). */
  sales3y: number | null;
  roce3y: number | null;
  pb: number | null;
  na: ValueNa | null;
  sales_recovery: boolean;
  /** Rank of each leg inside this pocket/sector list (null = not rankable). */
  gR: number | null;
  rR: number | null;
  pR: number | null;
  /** gR + rR + pR — lower is better (null = not rankable / missing data). */
  total: number | null;
};

export type MicrocapStockList = {
  sector: string;
  /** null = whole sector. */
  industry: string | null;
  max_mcap_cr: number;
  board: MicrocapBoardFilter;
  stocks: MicrocapStockRow[];
};

/** Tickertape stores yield as ratio or percent points — normalize to percent points. */
function divYieldPct(raw: number | null | undefined): number | null {
  if (raw == null || !Number.isFinite(raw) || raw < 0) return null;
  if (raw > 0 && raw < 0.05) return raw * 100; // ratio e.g. 0.012 → 1.2%
  return raw; // already percent points (0.5, 1.2, …)
}


type Hit = {
  ticker: string;
  market: string;
  mcap_cr: number;
  sector: string;
  industry: string;
  ret_1y: number;
  start_date: string;
  start_close: number;
  end_date: string;
  end_close: number;
};

/** Names with a valid 12M return. */
function hitsOf(uni: Universe): Hit[] {
  return uni.names.flatMap(({ result, ...c }) =>
    result.ok
      ? [
          {
            ...c,
            ret_1y: result.ret,
            start_date: result.start_date,
            start_close: result.start_close,
            end_date: result.end_date,
            end_close: result.end_close,
          },
        ]
      : [],
  );
}

/** Stocks behind a sector or sub-sector (same universe and calculation as the board). */
export function listMicrocapStocks(opts: {
  sector: string;
  board: MicrocapBoardFilter;
  industry?: string | null;
  maxMcapCr?: number;
  /** Inclusive floor in ₹ Cr (0 = no floor). */
  minMcapCr?: number;
}): MicrocapStockList {
  const maxMcap = opts.maxMcapCr ?? MICROCAP_SECTOR_MAX_CR;
  const minMcap = Math.min(Math.max(0, opts.minMcapCr ?? 0), maxMcap);
  const { board } = opts;
  const wantSector = opts.sector.trim();
  const wantInd = opts.industry == null || opts.industry === "" ? null : opts.industry.trim();
  const master = loadStockMaster();
  const tape = loadTickertapeRatiosMap();
  const filtered = hitsOf(microcapUniverse(board, minMcap, maxMcap, loadStockscansIndustry())).filter(
    (h) => h.sector === wantSector && (wantInd == null || h.industry === wantInd),
  );

  const tickers = filtered.map((h) => h.ticker);
  const linkCounts = boardLinkedCountsForTickers(tickers);
  const intel = boardIntelOverlayForTickers(tickers);
  const boardScores = companyBoardScoresForTickers(tickers);
  const indCounts = independentDirectorCountsForTickers(tickers);
  const mcapBy = new Map(filtered.map((h) => [h.ticker, h.mcap_cr] as const));
  const legs = valueLegsForTickers(tickers, mcapBy);

  const stocks: MicrocapStockRow[] = filtered.map((h) => {
    const leg = legs.get(h.ticker);
    const board = intel.get(h.ticker);
    return {
      ticker: h.ticker,
      name: master.get(h.ticker)?.name?.trim() || h.ticker,
      market: h.market,
      mcap_cr: h.mcap_cr,
      ret_1y: h.ret_1y,
      start_date: h.start_date,
      start_close: h.start_close,
      end_date: h.end_date,
      end_close: h.end_close,
      sector: h.sector,
      industry: h.industry,
      div_yield_pct: divYieldPct(tape.get(h.ticker)?.div_yield ?? null),
      board_links: linkCounts.get(h.ticker) ?? 0,
      larger_connected_companies: board?.larger_connected_companies ?? 0,
      external_share_pct: board?.external_share_pct ?? null,
      board_score: boardScores.get(h.ticker.toUpperCase()) ?? null,
      independent_n: indCounts.get(h.ticker) ?? 0,
      gov_pass: false,
      gov_score: 0,
      family_n: 0,
      board_n: 0,
      small_link_n: 0,
      govR: null,
      sales3y: leg?.sales3y ?? null,
      roce3y: leg?.roce3y ?? null,
      pb: leg?.pb ?? null,
      na: leg?.na ?? null,
      sales_recovery: !!leg?.sales_recovery,
      gR: null,
      rR: null,
      pR: null,
      total: null,
    };
  });

  // Same ranking as Value: Sales ↑ · ROCE ↑ · P/B ↓ inside this pocket / sector list.
  const rankable = stocks.filter(
    (r) => r.sales3y != null && r.roce3y != null && ((r.pb != null && r.pb > 0) || r.na === "negative_equity"),
  );
  const rankBy = (vals: Array<[string, number]>, desc: boolean) => {
    const s = [...vals].sort((a, b) => (desc ? b[1] - a[1] : a[1] - b[1]));
    const out = new Map<string, number>();
    s.forEach(([t, v], i) => out.set(t, i > 0 && v === s[i - 1]![1] ? out.get(s[i - 1]![0])! : i + 1));
    return out;
  };
  const g = rankBy(
    rankable.map((r) => [r.ticker, r.sales_recovery ? Number.NEGATIVE_INFINITY : r.sales3y!] as [string, number]),
    true,
  );
  const o = rankBy(
    rankable.map((r) => [r.ticker, r.roce3y!] as [string, number]),
    true,
  );
  const p = rankBy(
    rankable.map((r) => [r.ticker, r.pb != null && r.pb > 0 ? r.pb : Number.POSITIVE_INFINITY] as [string, number]),
    false,
  );
  for (const r of stocks) {
    const gR = g.get(r.ticker);
    const rR = o.get(r.ticker);
    const pR = p.get(r.ticker);
    if (gR == null || rR == null || pR == null) continue;
    r.gR = gR;
    r.rR = rR;
    r.pR = pR;
    r.total = gR + rR + pR;
  }

  // Ranked first (lower total better), then board strength, then 12M return.
  stocks.sort(
    (a, b) =>
      (a.total == null ? 1 : 0) - (b.total == null ? 1 : 0) ||
      (a.total ?? 0) - (b.total ?? 0) ||
      b.larger_connected_companies - a.larger_connected_companies ||
      (b.external_share_pct ?? -1) - (a.external_share_pct ?? -1) ||
      b.ret_1y - a.ret_1y ||
      a.name.localeCompare(b.name),
  );

  return {
    sector: wantSector,
    industry: wantInd,
    max_mcap_cr: maxMcap,
    board,
    stocks,
  };
}

/** Default cohort size for Top / Mid / Bot pocket → company Ranking. */
const RANK_POCKET_N = 20;

export type MicrocapPocketSide = "top" | "mid" | "bot" | "all";

export type MicrocapRankedRow = MicrocapStockRow & {
  /** 1-based Value rank inside this list (null = not rankable / no data). */
  rank: number | null;
};

export type MicrocapRanking = {
  min_mcap_cr: number;
  max_mcap_cr: number;
  board: MicrocapBoardFilter;
  min_industry_n: number;
  /** Which Value-pocket cohort names were drawn from. */
  pocket_side: MicrocapPocketSide;
  /** Cohort size (Top/Mid/Bot N); 0 when pocket_side is all. */
  from_pockets: number;
  pocket_keys: string[];
  /** Dropped by Listed-VC gov hard filter (family-heavy or no small-board link). */
  gov_dropped: number;
  ranked: number;
  no_data: number;
  not_rankable: number;
  stocks: MicrocapRankedRow[];
};

function pickPocketCohort<T extends { key: string; total: number }>(
  all: T[],
  side: MicrocapPocketSide,
  n: number,
): T[] {
  if (side === "all" || n <= 0) return all;
  const sortedAsc = [...all].sort((a, b) => a.total - b.total || a.key.localeCompare(b.key));
  if (side === "top") return sortedAsc.slice(0, n);
  if (side === "bot") return [...sortedAsc].reverse().slice(0, n);
  // Mid: drop Top N and Bot N, then take N around the median (worst → best).
  const topKeys = new Set(sortedAsc.slice(0, n).map((p) => p.key));
  const botKeys = new Set([...sortedAsc].reverse().slice(0, n).map((p) => p.key));
  const rest = sortedAsc.filter((p) => !topKeys.has(p.key) && !botKeys.has(p.key));
  if (rest.length <= n) return rest;
  const start = Math.max(0, Math.floor((rest.length - n) / 2));
  return rest.slice(start, start + n);
}

/**
 * Value-style company ranking (Sales ↑ · ROCE ↑ · P/B ↓ → total, lower better).
 * Default: names in the Top 20 Value pockets; `pocketSide` switches Mid / Bot / All.
 */
export function listMicrocapRanking(opts: {
  board: MicrocapBoardFilter;
  maxMcapCr?: number;
  /** Inclusive floor in ₹ Cr (0 = no floor). */
  minMcapCr?: number;
  minIndustryN?: number;
  /** Top / Mid / Bot Value-pocket cohort, or all pockets on the board. */
  pocketSide?: MicrocapPocketSide;
  /** Cohort size for Top / Mid / Bot (ignored when pocketSide is all). */
  pocketN?: number;
  /** When set, keep only these industry / sub_sector names (exact match). */
  industries?: string[];
}): MicrocapRanking {
  const maxMcap = opts.maxMcapCr ?? MICROCAP_SECTOR_MAX_CR;
  const minMcapRaw = Math.max(0, opts.minMcapCr ?? 0);
  const minMcap = Math.min(minMcapRaw, maxMcap);
  const { board } = opts;
  const minInd = Math.max(1, opts.minIndustryN ?? 2);
  const pocketSide: MicrocapPocketSide = opts.pocketSide ?? "top";
  const pocketN = Math.max(0, opts.pocketN ?? RANK_POCKET_N);
  const industryWant = new Set(
    (opts.industries ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
  const master = loadStockMaster();
  const tape = loadTickertapeRatiosMap();
  const hits = hitsOf(microcapUniverse(board, minMcap, maxMcap, loadStockscansIndustry()));

  let pocketKeys: string[] = [];
  let pool = hits;
  if (pocketSide !== "all") {
    const boardData = buildMicrocapSectorReturns({
      maxMcapCr: maxMcap,
      minMcapCr: minMcap,
      board,
      minIndustryN: minInd,
    });
    const allPockets = boardData.sectors.flatMap((s) =>
      s.industries
        .filter((i) => i.industry !== "Other" && i.total != null)
        .map((i) => ({
          key: `${s.sector}/${i.industry}`,
          sector: s.sector,
          industry: i.industry,
          total: i.total!,
        })),
    );
    const pockets = pickPocketCohort(allPockets, pocketSide, pocketN);
    pocketKeys = pockets.map((p) => p.key);
    const want = new Set(pockets.map((p) => `${p.sector}\u0000${p.industry}`));
    pool = hits.filter((h) => want.has(`${h.sector}\u0000${h.industry}`));
  }

  if (industryWant.size) {
    pool = pool.filter((h) => industryWant.has(h.industry.toLowerCase()));
  }

  // Listed-VC Gov C: hard-filter family-heavy / no really-small board link, then score.
  const preGovN = pool.length;
  const govMap = listedVcGovForTickers(
    pool.map((h) => h.ticker),
    { smallMaxCr: BRIDGE_TINY_MAX_CR },
  );
  pool = pool.filter((h) => govMap.get(h.ticker)?.pass === true);
  const gov_dropped = preGovN - pool.length;

  const poolTickers = pool.map((h) => h.ticker);
  const linkCounts = boardLinkedCountsForTickers(poolTickers);
  const intel = boardIntelOverlayForTickers(poolTickers);
  const boardScores = companyBoardScoresForTickers(poolTickers);
  const indCounts = independentDirectorCountsForTickers(poolTickers);
  const mcapBy = new Map(pool.map((h) => [h.ticker, h.mcap_cr] as const));
  const legs = valueLegsForTickers(poolTickers, mcapBy);

  const stocks: MicrocapRankedRow[] = pool.map((h) => {
    const leg = legs.get(h.ticker);
    const gov = govMap.get(h.ticker);
    const board = intel.get(h.ticker);
    return {
      ticker: h.ticker,
      name: master.get(h.ticker)?.name?.trim() || h.ticker,
      market: h.market,
      mcap_cr: h.mcap_cr,
      ret_1y: h.ret_1y,
      start_date: h.start_date,
      start_close: h.start_close,
      end_date: h.end_date,
      end_close: h.end_close,
      sector: h.sector,
      industry: h.industry,
      div_yield_pct: divYieldPct(tape.get(h.ticker)?.div_yield ?? null),
      board_links: linkCounts.get(h.ticker) ?? 0,
      larger_connected_companies: board?.larger_connected_companies ?? 0,
      external_share_pct: board?.external_share_pct ?? null,
      board_score: boardScores.get(h.ticker.toUpperCase()) ?? null,
      independent_n: indCounts.get(h.ticker) ?? 0,
      gov_pass: true,
      gov_score: gov?.score ?? 0,
      family_n: gov?.family_n ?? 0,
      board_n: gov?.board_n ?? 0,
      small_link_n: gov?.small_link_n ?? 0,
      govR: null,
      sales3y: leg?.sales3y ?? null,
      roce3y: leg?.roce3y ?? null,
      pb: leg?.pb ?? null,
      na: leg?.na ?? null,
      sales_recovery: !!leg?.sales_recovery,
      gR: null,
      rR: null,
      pR: null,
      total: null,
      rank: null,
    };
  });

  // Gov rank among passers (higher continuous score → better → lower govR).
  {
    const byScore = [...stocks].sort(
      (a, b) =>
        b.gov_score - a.gov_score ||
        b.small_link_n - a.small_link_n ||
        a.family_n - b.family_n ||
        a.name.localeCompare(b.name),
    );
    let prevScore: number | null = null;
    let prevRank = 0;
    byScore.forEach((r, i) => {
      const rank =
        prevScore != null && r.gov_score === prevScore ? prevRank : i + 1;
      r.govR = rank;
      prevScore = r.gov_score;
      prevRank = rank;
    });
  }

  const rankable = stocks.filter(
    (r) => r.sales3y != null && r.roce3y != null && ((r.pb != null && r.pb > 0) || r.na === "negative_equity"),
  );
  const rankBy = (vals: Array<[string, number]>, desc: boolean) => {
    const s = [...vals].sort((a, b) => (desc ? b[1] - a[1] : a[1] - b[1]));
    const out = new Map<string, number>();
    s.forEach(([t, v], i) => out.set(t, i > 0 && v === s[i - 1]![1] ? out.get(s[i - 1]![0])! : i + 1));
    return out;
  };
  const g = rankBy(
    rankable.map((r) => [r.ticker, r.sales_recovery ? Number.NEGATIVE_INFINITY : r.sales3y!] as [string, number]),
    true,
  );
  const o = rankBy(
    rankable.map((r) => [r.ticker, r.roce3y!] as [string, number]),
    true,
  );
  const p = rankBy(
    rankable.map((r) => [r.ticker, r.pb != null && r.pb > 0 ? r.pb : Number.POSITIVE_INFINITY] as [string, number]),
    false,
  );
  for (const r of rankable) {
    const gR = g.get(r.ticker)!;
    const rR = o.get(r.ticker)!;
    const pR = p.get(r.ticker)!;
    r.gR = gR;
    r.rR = rR;
    r.pR = pR;
    r.total = gR + rR + pR;
  }

  const ordered = [...rankable].sort(
    (a, b) =>
      (a.total ?? 0) - (b.total ?? 0) ||
      (a.gR ?? 0) - (b.gR ?? 0) ||
      (a.rR ?? 0) - (b.rR ?? 0) ||
      (a.pR ?? 0) - (b.pR ?? 0) ||
      a.name.localeCompare(b.name),
  );
  ordered.forEach((r, i) => {
    r.rank = i + 1;
  });

  const unranked = stocks.filter((r) => r.rank == null);
  unranked.sort((a, b) => a.name.localeCompare(b.name));
  const out = [...ordered, ...unranked];

  const not_rankable = unranked.filter((r) => r.na != null && r.na !== "negative_equity").length;
  const no_data = unranked.length - not_rankable;

  return {
    min_mcap_cr: minMcap,
    max_mcap_cr: maxMcap,
    board,
    min_industry_n: minInd,
    pocket_side: pocketSide,
    from_pockets: pocketSide === "all" ? 0 : pocketN,
    pocket_keys: pocketKeys,
    gov_dropped,
    ranked: ordered.length,
    no_data,
    not_rankable,
    stocks: out,
  };
}

export type MicrocapMissingDivRow = { ticker: string; name: string };

export type MicrocapMissingDivList = {
  max_mcap_cr: number;
  board: MicrocapBoardFilter;
  universe_with_ret: number;
  missing: MicrocapMissingDivRow[];
};

/**
 * Board-wide names (same mcap / board / 12M filter as Micro Monopolies) still missing
 * a cached Tickertape dividend yield.
 */
export function listMicrocapMissingDivYields(opts: {
  board: MicrocapBoardFilter;
  maxMcapCr?: number;
  minMcapCr?: number;
}): MicrocapMissingDivList {
  const maxMcap = opts.maxMcapCr ?? MICROCAP_SECTOR_MAX_CR;
  const minMcap = Math.min(Math.max(0, opts.minMcapCr ?? 0), maxMcap);
  const { board } = opts;
  const master = loadStockMaster();
  const tape = loadTickertapeRatiosMap();
  const hits = hitsOf(microcapUniverse(board, minMcap, maxMcap, loadStockscansIndustry()));

  const missing: MicrocapMissingDivRow[] = [];
  const universe_with_ret = hits.length;
  for (const c of hits) {
    const tapeRow = tape.get(c.ticker);
    const y = divYieldPct(tapeRow?.div_yield ?? null);
    if (y != null) continue;
    // Already asked Tickertape for yield (blank is a real answer) — don't keep re-filling.
    if (tickertapeDivChecked(tapeRow)) continue;
    missing.push({ ticker: c.ticker, name: master.get(c.ticker)?.name?.trim() || c.ticker });
  }

  missing.sort((a, b) => a.ticker.localeCompare(b.ticker));
  return { max_mcap_cr: maxMcap, board, universe_with_ret, missing };
}

export type MicrocapDivFillResult = {
  tried: number;
  filled: number; // got a numeric div yield
  failed: number; // no Tickertape hit / error
  still_missing: number; // fetched but yield blank
};

/**
 * Pull Tickertape ratios for names missing div yield and cache them.
 * Concurrency kept low to avoid hammering Tickertape.
 */
export async function fillMicrocapDivYields(
  items: Array<{ ticker: string; name?: string | null }>,
): Promise<MicrocapDivFillResult> {
  const byTicker = new Map<string, string>();
  for (const it of items) {
    const t = it.ticker.trim().toUpperCase();
    if (!t) continue;
    if (!byTicker.has(t)) byTicker.set(t, (it.name || t).trim() || t);
  }
  const list = [...byTicker.entries()].map(([ticker, name]) => ({ ticker, name }));
  let filled = 0;
  let failed = 0;
  let still_missing = 0;

  const emptyTape = {
    roe: null,
    roce: null,
    pe: null,
    ttm_pe: null,
    eps: null,
    price: null,
    mcap_cr: null,
    high_52w: null,
    low_52w: null,
    div_yield: null,
  };

  await runConcurrent(list, 3, async ({ ticker, name }) => {
    try {
      const tape = await tickertapeStockRatios(ticker, name);
      if (!tape) {
        writeTickertapeRatiosCache(ticker, emptyTape, { divChecked: true });
        failed += 1;
        return;
      }
      writeTickertapeRatiosCache(ticker, tape, { divChecked: true });
      if (tape.div_yield != null && Number.isFinite(tape.div_yield)) filled += 1;
      else still_missing += 1;
    } catch {
      writeTickertapeRatiosCache(ticker, emptyTape, { divChecked: true });
      failed += 1;
    }
  });

  return { tried: list.length, filled, failed, still_missing };
}
