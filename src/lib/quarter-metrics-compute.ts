import { invalidateMetricsDb, loadMetricsMap } from "@/lib/metrics";
import {
  buildQuarterPanel,
  computeCfProfit,
  extraMetricsFromPanel,
  extraMetricsFromQuarters,
  yoyFromPanel,
  yoyFromQuarters,
} from "@/lib/quarter-panel";
import {
  invalidateQuarterMetricsDb,
  isQuarterMetricsFresh,
  isQuarterMetricsTombstone,
  loadQuarterMetricsMap,
  saveQuarterMetrics,
  tickerNeedsExtrasBackfill,
  type QuarterMetricsRow,
} from "@/lib/quarter-metrics-cache";
import { isSqliteWalDamage } from "@/lib/sqlite-utils";
import { usableAnnounceResultDate } from "@/lib/result-dates";
import { forwardPeFromPanel } from "@/lib/valuation";
import { fetchQuarterlyFundamentals } from "@/lib/yahoo-quarters";

import type { QuarterExtraMetrics } from "@/lib/quarter-panel";

export type QuarterMetricsSnapshot = {
  forward_pe: number | null;
  eps_yoy: number | null;
  sales_yoy: number | null;
  np_yoy: number | null;
  extras?: QuarterExtraMetrics | null;
  result_date?: string | null;
};

function snapshotFromRow(row: QuarterMetricsRow): QuarterMetricsSnapshot {
  return {
    forward_pe: row.forward_pe,
    eps_yoy: row.eps_yoy,
    sales_yoy: row.sales_yoy,
    np_yoy: row.np_yoy,
    extras: {
      sales_qoq: row.sales_qoq,
      np_qoq: row.np_qoq,
      eps_qoq: row.eps_qoq,
      ebidt_yoy: row.ebidt_yoy,
      ebidt_qoq: row.ebidt_qoq ?? null,
      cf_profit: row.cf_profit,
    },
    result_date: row.result_date ?? null,
  };
}

export function metricsSnapshotFromPanel(
  panel: NonNullable<ReturnType<typeof buildQuarterPanel>>,
  price: number | null,
  cfProfit?: number | null,
  resultDate?: string | null,
  quarters?: Parameters<typeof yoyFromQuarters>[0],
): QuarterMetricsSnapshot {
  const forwardPe = price ? forwardPeFromPanel(price, panel) : null;
  const yoy =
    quarters && quarters.length
      ? yoyFromQuarters(quarters)
      : yoyFromPanel(panel);
  const extras =
    quarters && quarters.length
      ? extraMetricsFromQuarters(quarters, cfProfit)
      : extraMetricsFromPanel(panel, cfProfit);
  return {
    forward_pe: forwardPe,
    eps_yoy: yoy?.eps_yoy ?? null,
    sales_yoy: yoy?.sales_yoy ?? null,
    np_yoy: yoy?.np_yoy ?? null,
    extras,
    result_date: resultDate ?? null,
  };
}

function saveTombstone(ticker: string): void {
  try {
    saveQuarterMetrics(ticker, {
      forward_pe: null,
      eps_yoy: null,
      sales_yoy: null,
      np_yoy: null,
      sales_qoq: null,
      np_qoq: null,
      eps_qoq: null,
      ebidt_yoy: null,
      cf_profit: null,
    });
  } catch (e) {
    console.warn(
      "[quarters] tombstone persist failed",
      ticker,
      e instanceof Error ? e.message : e,
    );
  }
}

function persistSnapshot(ticker: string, snapshot: QuarterMetricsSnapshot): void {
  try {
    saveQuarterMetrics(ticker, {
      forward_pe: snapshot.forward_pe,
      eps_yoy: snapshot.eps_yoy,
      sales_yoy: snapshot.sales_yoy,
      np_yoy: snapshot.np_yoy,
      sales_qoq: snapshot.extras?.sales_qoq ?? null,
      np_qoq: snapshot.extras?.np_qoq ?? null,
      eps_qoq: snapshot.extras?.eps_qoq ?? null,
      ebidt_yoy: snapshot.extras?.ebidt_yoy ?? null,
      ebidt_qoq: snapshot.extras?.ebidt_qoq ?? null,
      cf_profit: snapshot.extras?.cf_profit ?? null,
      result_date: snapshot.result_date ?? null,
    });
  } catch (e) {
    // Panel still usable — don't fail the request on cache write I/O.
    console.warn(
      "[quarters] metrics persist failed",
      ticker,
      e instanceof Error ? e.message : e,
    );
  }
}

function healMetricsHandlesAfterIo(): void {
  invalidateQuarterMetricsDb();
  invalidateMetricsDb();
}

export function persistQuarterMetricsSnapshot(
  ticker: string,
  snapshot: QuarterMetricsSnapshot,
): void {
  persistSnapshot(ticker, snapshot);
}

function resolveRowPrice(
  ticker: string,
  priceOverride?: number | null,
): number | null {
  if (
    priceOverride != null &&
    Number.isFinite(priceOverride) &&
    priceOverride > 0
  ) {
    return priceOverride;
  }
  return loadMetricsMap().get(ticker.toUpperCase())?.price ?? null;
}

function needsQuarterRefetch(
  ticker: string,
  map = loadQuarterMetricsMap(),
  force?: boolean,
): boolean {
  if (force) return true;
  const row = map.get(ticker.toUpperCase());
  if (!row) return true;
  if (isQuarterMetricsTombstone(row)) return true;
  if (!isQuarterMetricsFresh(row)) return true;
  if (tickerNeedsExtrasBackfill(ticker, map)) return true;
  return false;
}

/** Quarter series for the panel. Cached snapshot is fresh here, so reuse the
 *  series for a while instead of hitting Groww / Yahoo on every page view.
 *  The price comes from the row, so the chart pull is skipped. */
const PANEL_LIVE_MS = 30 * 60_000;
const panelLiveMemo = new Map<string, { at: number; p: ReturnType<typeof fetchQuarterlyFundamentals> }>();
/** Top-bar Refresh: re-read quarterly panels from the caches. */
export function clearQuarterPanelMemo(): void {
  panelLiveMemo.clear();
}
function panelLive(key: string, market: string | null, force: boolean) {
  const hit = panelLiveMemo.get(key);
  if (!force && hit && Date.now() - hit.at < PANEL_LIVE_MS) return hit.p;
  const p = fetchQuarterlyFundamentals(key, market, { screenerForce: force, skipChart: true });
  panelLiveMemo.set(key, { at: Date.now(), p });
  p.catch(() => panelLiveMemo.delete(key));
  if (panelLiveMemo.size > 500) panelLiveMemo.delete(panelLiveMemo.keys().next().value!);
  return p;
}

/** Load QTR panel + metrics; refetch and heal cache when stale or empty. */
export async function resolveQuarterPanelData(
  ticker: string,
  market: string | null,
  priceOverride?: number | null,
  opts?: { force?: boolean },
): Promise<{
  ok: boolean;
  snapshot: QuarterMetricsSnapshot | null;
  panel: ReturnType<typeof buildQuarterPanel>;
  price: number | null;
  symbol?: string;
  source?: string;
  fromCache?: boolean;
  error?: string;
}> {
  const key = ticker.toUpperCase();
  if (needsQuarterRefetch(key, loadQuarterMetricsMap(), opts?.force)) {
    return computeAndCacheQuarterMetrics(ticker, market, priceOverride, opts);
  }

  const rowPrice = resolveRowPrice(key, priceOverride);

  try {
    const live = await panelLive(key, market, !!opts?.force);
    const panel = buildQuarterPanel(live.quarters, 9);
    if (!panel) {
      return computeAndCacheQuarterMetrics(ticker, market, priceOverride, {
        force: true,
      });
    }

    const snapshot = metricsSnapshotFromPanel(
      panel,
      rowPrice,
      computeCfProfit(
        live.operating_cashflow,
        live.operating_cashflow_np ??
          live.quarters.at(-1)?.netIncome ??
          null,
      ),
      usableAnnounceResultDate(loadQuarterMetricsMap().get(key)?.result_date),
      live.quarters,
    );
    persistSnapshot(key, snapshot);
    return {
      ok: true,
      snapshot,
      panel,
      price: rowPrice,
      symbol: live.symbol,
      source: live.source,
      fromCache: true,
    };
  } catch {
    return computeAndCacheQuarterMetrics(ticker, market, priceOverride, {
      force: true,
    });
  }
}

export async function computeAndCacheQuarterMetrics(
  ticker: string,
  market: string | null,
  priceOverride?: number | null,
  opts?: { force?: boolean; _ioRetried?: boolean },
): Promise<{
  ok: boolean;
  snapshot: QuarterMetricsSnapshot | null;
  panel: ReturnType<typeof buildQuarterPanel>;
  price: number | null;
  symbol?: string;
  source?: string;
  fromCache?: boolean;
  error?: string;
}> {
  const key = ticker.toUpperCase();
  const metricsMap = loadQuarterMetricsMap();
  const cached = metricsMap.get(key);
  if (
    !opts?.force &&
    cached &&
    isQuarterMetricsFresh(cached) &&
    !isQuarterMetricsTombstone(cached) &&
    !tickerNeedsExtrasBackfill(key, metricsMap)
  ) {
    return {
      ok: true,
      snapshot: snapshotFromRow(cached),
      panel: null,
      price: priceOverride ?? loadMetricsMap().get(key)?.price ?? null,
      fromCache: true,
    };
  }

  const run = async () => {
    const {
      quarters,
      price: yahooPrice,
      symbol,
      source,
      operating_cashflow,
      operating_cashflow_np,
    } = await fetchQuarterlyFundamentals(key, market, {
      screenerForce: opts?.force,
    });
    const panel = buildQuarterPanel(quarters, 9);
    if (!panel) {
      saveTombstone(key);
      return {
        ok: true as const,
        snapshot: null,
        panel: null,
        price: null,
        symbol,
        source,
      };
    }

    const metrics = loadMetricsMap();
    const priceRow = metrics.get(key);
    const { listedPriceFor } = await import("./listed-price");
    // Live Yahoo first, then freshest cached (Screener may beat stale stock_metrics).
    const freshest = listedPriceFor(key)?.price ?? null;
    const price =
      priceOverride != null &&
      Number.isFinite(priceOverride) &&
      priceOverride > 0
        ? priceOverride
        : (yahooPrice ?? freshest ?? priceRow?.price ?? null);

    const latestNp = quarters[quarters.length - 1]?.netIncome ?? null;
    const cfProfit = computeCfProfit(
      operating_cashflow,
      operating_cashflow_np ?? latestNp,
    );
    const snapshot = metricsSnapshotFromPanel(
      panel,
      price,
      cfProfit,
      usableAnnounceResultDate(loadQuarterMetricsMap().get(key)?.result_date),
      quarters,
    );
    persistSnapshot(key, snapshot);
    return { ok: true as const, snapshot, panel, price, symbol, source };
  };

  try {
    return await run();
  } catch (e) {
    if (isSqliteWalDamage(e) && !opts?._ioRetried) {
      healMetricsHandlesAfterIo();
      return computeAndCacheQuarterMetrics(ticker, market, priceOverride, {
        force: true,
        _ioRetried: true,
      });
    }
    // Transient network/Yahoo errors — do not tombstone; allow immediate retry.
    const msg = e instanceof Error ? e.message : String(e);
    console.warn("[quarters] compute failed", key, msg);
    if (isSqliteWalDamage(e)) healMetricsHandlesAfterIo();
    return {
      ok: false,
      snapshot: null,
      panel: null,
      price: null,
      error: msg || "fetch failed",
    };
  }
}
