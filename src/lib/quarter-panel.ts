import { opmPctSeries } from "./opm-math";
import { qoqCellTone } from "./stock-detail-metrics";

/**
 * Screener-style quarterly panel.
 * Last 5 quarters, ₹ → Cr when Yahoo amounts look like rupees.
 * Keep this module browser-safe (no yahoo-finance2 / node builtins).
 */
export type QuarterPoint = {
  date: string; // YYYY-MM-DD period end
  revenue: number | null;
  netIncome: number | null;
  eps: number | null;
  /** Operating profit (EBIDT / operating income). */
  ebit: number | null;
  otherIncome?: number | null;
};

export type QuarterRow = {
  label: string;
  values: Array<number | null>;
  good_up: boolean;
  decimals: number;
};

export type QuarterPanel = {
  labels: string[];
  rows: QuarterRow[];
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Default number of result columns in the quarterly panel. */
export const QUARTER_PANEL_COLUMNS = 5;

/** Absolute ₹ vs ₹ Cr threshold. */
export const INR_CRORE = 10_000_000;
/** Inside a rupee series, amounts this large are rupees (smaller ones are ₹ Cr cells mixed in). */
const ABSOLUTE_INR_FLOOR = 1e5;
/**
 * A series is in absolute rupees only when it has an amount ≥ ₹1 Cr written in
 * rupees (10,000,000+). No Indian company's quarterly sales in ₹ Cr come near
 * that (Reliance ≈ 3.3 lakh Cr = 330,000), so ₹ Cr series are never divided:
 * the old 1e5 test turned Reliance's and SBI's quarters into 0.
 */
const RUPEE_SERIES_FLOOR = 1e7;

function toDateStr(d: Date | string | number): string {
  const x = new Date(d);
  if (!Number.isFinite(x.getTime())) return "";
  return x.toISOString().slice(0, 10);
}

/**
 * Drop Yahoo placeholder quarters whose period-end is still in the future
 * (allow +5 days grace).
 */
export function trimReportedQuarters(
  quarters: QuarterPoint[],
  asOf = new Date(),
): QuarterPoint[] {
  const cutoff = new Date(asOf);
  cutoff.setUTCHours(0, 0, 0, 0);
  cutoff.setUTCDate(cutoff.getUTCDate() + 5);
  const cut = toDateStr(cutoff);
  return quarters
    .filter((q) => q.date && q.date <= cut)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** True when a P&L amount can only be absolute ₹ (not ₹ Cr). EPS is never this large. */
export function amountLooksAbsoluteInr(v: number | null | undefined): boolean {
  return v != null && Number.isFinite(v) && Math.abs(v) >= RUPEE_SERIES_FLOOR;
}

function amountLooksCroreScale(v: number | null | undefined): boolean {
  return (
    v != null && Number.isFinite(v) && Math.abs(v) > 0 && Math.abs(v) < ABSOLUTE_INR_FLOOR
  );
}

function seriesHasAbsoluteInr(qs: readonly QuarterPoint[]): boolean {
  return qs.some(
    (q) =>
      amountLooksAbsoluteInr(q.revenue) ||
      amountLooksAbsoluteInr(q.ebit) ||
      amountLooksAbsoluteInr(q.netIncome) ||
      amountLooksAbsoluteInr(q.otherIncome),
  );
}

function seriesHasCroreScale(qs: readonly QuarterPoint[]): boolean {
  return qs.some(
    (q) =>
      amountLooksCroreScale(q.revenue) ||
      amountLooksCroreScale(q.ebit) ||
      amountLooksCroreScale(q.netIncome) ||
      amountLooksCroreScale(q.otherIncome),
  );
}

/** Within a rupee series: rupee amounts → ₹ Cr; small ₹ Cr cells mixed in stay as they are. */
function toCroreAmount(v: number | null | undefined): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  if (Math.abs(v) < ABSOLUTE_INR_FLOOR) return v;
  return Math.round((v / INR_CRORE) * 100) / 100;
}

/** Convert absolute-₹ P&L fields to ₹ Cr; leave EPS and already-Cr amounts alone. */
export function normalizeQuarterPointToCrore(q: QuarterPoint): QuarterPoint {
  return {
    ...q,
    revenue: toCroreAmount(q.revenue),
    ebit: toCroreAmount(q.ebit),
    netIncome: toCroreAmount(q.netIncome),
    otherIncome: toCroreAmount(q.otherIncome ?? null),
  };
}

/**
 * Never stitch Yahoo absolute ₹ onto Screener/Groww ₹ Cr in one series.
 * Convert any absolute-₹ cells to Cr before merge (handles mixed series too).
 */
export function alignQuarterSeriesUnits(
  a: QuarterPoint[],
  b: QuarterPoint[],
): [QuarterPoint[], QuarterPoint[]] {
  const aAbs = seriesHasAbsoluteInr(a);
  const bAbs = seriesHasAbsoluteInr(b);
  const aCr = seriesHasCroreScale(a);
  const bCr = seriesHasCroreScale(b);
  // Pure Yahoo abs on both sides — leave for panel divisor.
  if (aAbs && bAbs && !aCr && !bCr) return [a, b];
  return [
    aAbs ? a.map(normalizeQuarterPointToCrore) : a,
    bAbs ? b.map(normalizeQuarterPointToCrore) : b,
  ];
}

/**
 * Fill null P&L fields from another series; union dates.
 * `base` wins on overlap (pass live/fresher series as base).
 */
export function mergeQuarterFill(
  base: QuarterPoint[],
  extra: QuarterPoint[],
): QuarterPoint[] {
  if (!extra.length) return base;
  const [left, rightAll] = alignQuarterSeriesUnits(base, extra);
  // Half-yearly filer (SME: Mar / Sep): another source's quarter inside that history
  // (e.g. a Dec quarter) double counts part of a half-year — keep only its periods on
  // the same rhythm, or newer than the last half (a move to quarterly reporting).
  const halves = halfYearRhythm(left);
  const right = halves
    ? rightAll.filter((q) => {
        const d = q.date.slice(0, 10);
        return d > halves.last || halves.months.has(Number(d.slice(5, 7)));
      })
    : rightAll;
  const byDate = new Map<string, QuarterPoint>();
  for (const q of [...left, ...right]) {
    const date = q.date.slice(0, 10);
    const prev = byDate.get(date);
    if (!prev) {
      byDate.set(date, { ...q, date });
      continue;
    }
    byDate.set(date, {
      date,
      revenue: prev.revenue ?? q.revenue,
      ebit: prev.ebit ?? q.ebit,
      netIncome: prev.netIncome ?? q.netIncome,
      eps: prev.eps ?? q.eps,
      otherIncome: prev.otherIncome ?? q.otherIncome,
    });
  }
  return trimReportedQuarters(
    [...byDate.values()].filter(
      (q) =>
        q.revenue != null ||
        q.netIncome != null ||
        q.eps != null ||
        q.ebit != null,
    ),
  );
}

/** The series' report months and last date when it files every ~6 months (2+ steps), else null. */
export function halfYearRhythm(qs: QuarterPoint[]): { months: Set<number>; last: string } | null {
  const ds = [...new Set(qs.map((q) => q.date.slice(0, 10)))].sort();
  if (ds.length < 3) return null;
  const mi = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  for (let i = 1; i < ds.length; i++) {
    const gap = mi(ds[i]!) - mi(ds[i - 1]!);
    if (gap < 5 || gap > 7) return null;
  }
  return { months: new Set(ds.map((d) => Number(d.slice(5, 7)))), last: ds[ds.length - 1]! };
}

export function missingSalesOrProfit(quarters: QuarterPoint[]): boolean {
  return (
    !quarters.some((q) => q.revenue != null) ||
    !quarters.some((q) => q.netIncome != null)
  );
}

function quarterLabel(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (!Number.isFinite(d.getTime())) return dateStr;
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Divisor that converts absolute ₹ to ₹ Cr when needed. */
export function inrCroreDivisor(values: Array<number | null>): number {
  const nums = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (!nums.length) return 1;
  if (Math.max(...nums.map(Math.abs)) >= RUPEE_SERIES_FLOOR) return INR_CRORE;
  return 1;
}

function scaleValues(
  values: Array<number | null>,
  decimals: number,
): Array<number | null> {
  if (decimals === 2) {
    return values.map((v) => (v == null ? null : Math.round(v * 100) / 100));
  }
  const nums = values.filter((v): v is number => v != null && Number.isFinite(v));
  const rupees = nums.some((v) => Math.abs(v) >= RUPEE_SERIES_FLOOR);
  const cr = values.map((v) => {
    if (v == null || !Number.isFinite(v)) return null;
    // Rupee row (Yahoo): convert rupee cells; ₹ Cr cells mixed in stay. ₹ Cr row: untouched.
    return rupees && Math.abs(v) >= ABSOLUTE_INR_FLOOR ? v / INR_CRORE : v;
  });
  // Kept to 2 decimals (₹ Cr): QoQ / YoY / OPM are worked out from these, and whole crores
  // made Kopran's ₹4.39 vs ₹6.70 Cr quarter read −42.9% instead of Screener's −34.5%.
  // The table rounds for display (fmtQVal).
  return cr.map((v) => (v == null ? null : Math.round(v * 100) / 100));
}

/**
 * A reported 0 sales between non-zero neighbours is a missing figure, not zero
 * revenue: drop it so charts show a gap, not a fake −100% quarter.
 */
export function dropZeroSalesPlaceholders(quarters: QuarterPoint[]): QuarterPoint[] {
  const qs = [...quarters].sort((a, b) => a.date.localeCompare(b.date));
  const nz = (v: number | null | undefined) => v != null && Number.isFinite(v) && v !== 0;
  return qs.map((q, i) =>
    q.revenue === 0 && (nz(qs[i - 1]?.revenue) || nz(qs[i + 1]?.revenue)) ? { ...q, revenue: null } : q,
  );
}

/**
 * Build last N quarters panel — oldest → newest.
 * Build quarter comparison panel rows.
 */
export function buildQuarterPanel(
  quarters: QuarterPoint[],
  maxQuarters = QUARTER_PANEL_COLUMNS,
): QuarterPanel | null {
  const qs = trimReportedQuarters(
    dropZeroSalesPlaceholders(quarters).filter(
      (q) =>
        q.revenue != null ||
        q.netIncome != null ||
        q.eps != null ||
        q.ebit != null,
    ),
  );
  if (!qs.length) return null;

  const slice = qs.slice(-maxQuarters);
  const labels = slice.map((q) => quarterLabel(q.date));

  const sales = scaleValues(
    slice.map((q) => q.revenue),
    0,
  );
  const op = scaleValues(
    slice.map((q) => q.ebit),
    0,
  );
  const np = scaleValues(
    slice.map((q) => q.netIncome),
    0,
  );
  const eps = scaleValues(
    slice.map((q) => q.eps),
    2,
  );

  const rows: QuarterRow[] = [
    { label: "Sales", values: sales, good_up: true, decimals: 0 },
    { label: "Operating Profit", values: op, good_up: true, decimals: 0 },
  ];

  const opm = opmPctSeries(sales, op);
  if (opm.some((v) => v != null)) {
    rows.push({ label: "OPM %", values: opm, good_up: true, decimals: 1 });
  }

  const oiRaw = slice.map((q) => q.otherIncome ?? null);
  if (oiRaw.some((v) => v != null && v !== 0)) {
    rows.push({
      label: "Other Income",
      values: scaleValues(oiRaw, 0),
      good_up: true,
      decimals: 0,
    });
  }

  rows.push(
    { label: "Net Profit", values: np, good_up: true, decimals: 0 },
    { label: "EPS in Rs", values: eps, good_up: true, decimals: 2 },
  );

  return { labels, rows };
}

export function qCellClass(
  row: QuarterRow,
  i: number,
): "q-up" | "q-down" | "q-flat" | "" {
  // First column neutral; colour strictly by QoQ sign.
  return qoqCellTone(
    row.values[i],
    i > 0 ? row.values[i - 1] : null,
    i,
    row.good_up !== false,
  );
}

export function fmtQVal(v: number | null, decimals: number): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (decimals === 1) {
    return v.toLocaleString("en-IN", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  }
  if (decimals === 2) {
    return v.toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  return v.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

const MONTH_ORDER: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

export function parseQuarterLabel(
  label: string,
): { month: number; year: number } | null {
  const parts = label.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const month = MONTH_ORDER[parts[0]!.slice(0, 3).toLowerCase()];
  const year = Number(parts[1]);
  if (!month || !Number.isFinite(year)) return null;
  return { month, year };
}

/** Latest column vs same fiscal quarter one year earlier (by label, not first column). */
export function yoyPairFromPanel(
  values: Array<number | null>,
  labels: string[],
): [number | null, number | null] {
  if (values.length < 2 || labels.length !== values.length) return [null, null];
  const latestIdx = values.length - 1;
  const latest = parseQuarterLabel(labels[latestIdx]!);
  if (!latest) return [null, null];

  for (let i = latestIdx - 1; i >= 0; i -= 1) {
    const prior = parseQuarterLabel(labels[i]!);
    if (
      prior &&
      prior.month === latest.month &&
      prior.year === latest.year - 1
    ) {
      return [values[latestIdx] ?? null, values[i] ?? null];
    }
  }
  return [null, null];
}

export function yoyPct(
  latest: number | null,
  prior: number | null,
): number | null {
  if (latest == null || prior == null || !Number.isFinite(latest)) return null;
  if (!Number.isFinite(prior) || prior <= 0) return null;
  return Math.round(((latest / prior) - 1) * 1000) / 10;
}

/** PAT / EPS / OP YoY when the prior period can be a loss (abs(prior) in the denominator). */
export function profitYoyPct(
  latest: number | null,
  prior: number | null,
): number | null {
  if (latest == null || prior == null || !Number.isFinite(latest)) return null;
  if (!Number.isFinite(prior) || prior === 0) return null;
  return Math.round(((latest - prior) / Math.abs(prior)) * 1000) / 10;
}

export type PanelYoY = {
  sales_yoy: number | null;
  np_yoy: number | null;
  eps_yoy: number | null;
  ebidt_yoy: number | null;
};

export type PanelQoQ = {
  sales_qoq: number | null;
  np_qoq: number | null;
  eps_qoq: number | null;
  ebidt_qoq: number | null;
};

export type QuarterExtraMetrics = PanelQoQ &
  Pick<PanelYoY, "ebidt_yoy"> & {
    cf_profit: number | null;
  };

function rowValues(
  panel: QuarterPanel,
  label: string,
): Array<number | null> {
  return panel.rows.find((r) => r.label === label)?.values ?? [];
}

/** Latest quarter vs previous quarter (sequential). */
export function qoqPairFromPanel(
  values: Array<number | null>,
): [number | null, number | null] {
  if (values.length < 2) return [null, null];
  return [values[values.length - 1] ?? null, values[values.length - 2] ?? null];
}

export function qoqFromPanel(panel: QuarterPanel): PanelQoQ | null {
  if (panel.labels.length < 2) return null;
  const sales = yoyPct(...qoqPairFromPanel(rowValues(panel, "Sales")));
  const np = profitYoyPct(...qoqPairFromPanel(rowValues(panel, "Net Profit")));
  const eps = profitYoyPct(...qoqPairFromPanel(rowValues(panel, "EPS in Rs")));
  const ebidt = profitYoyPct(
    ...qoqPairFromPanel(rowValues(panel, "Operating Profit")),
  );
  if (sales == null && np == null && eps == null && ebidt == null) return null;
  return { sales_qoq: sales, np_qoq: np, eps_qoq: eps, ebidt_qoq: ebidt };
}

/** Align Yahoo absolute INR vs Screener ₹ Cr before dividing. */
function alignCashflowToProfit(
  cfo: number,
  netProfit: number,
): { cfo: number; np: number } {
  const a = Math.abs(cfo);
  const b = Math.abs(netProfit);
  if (a >= 1e5 && b < 1e5) return { cfo: cfo / 1e7, np: netProfit };
  if (b >= 1e5 && a < 1e5) return { cfo, np: netProfit / 1e7 };
  return { cfo, np: netProfit };
}

/** Operating cash flow ÷ net profit (Fisher-style quality). */
export function computeCfProfit(
  cfo: number | null | undefined,
  netProfit: number | null | undefined,
): number | null {
  if (cfo == null || netProfit == null || !Number.isFinite(cfo)) return null;
  if (!Number.isFinite(netProfit) || netProfit === 0) return null;
  const { cfo: c, np } = alignCashflowToProfit(cfo, netProfit);
  if (np === 0) return null;
  return Math.round((c / np) * 100) / 100;
}

export function cfProfitClass(ratio: number | null | undefined): string {
  if (ratio == null || !Number.isFinite(ratio)) return "cf-na";
  if (ratio >= 1.2) return "cf-good";
  if (ratio >= 0.5) return "cf-mid";
  return "cf-bad";
}

export function extraMetricsFromPanel(
  panel: QuarterPanel,
  cfProfit?: number | null,
): QuarterExtraMetrics | null {
  const qoq = qoqFromPanel(panel);
  const ebidtRow = rowValues(panel, "Operating Profit");
  const ebidt_yoy = profitYoyPct(...yoyPairFromPanel(ebidtRow, panel.labels));
  const cf_profit = cfProfit ?? null;
  if (
    !qoq &&
    ebidt_yoy == null &&
    cf_profit == null
  ) {
    return null;
  }
  return {
    sales_qoq: qoq?.sales_qoq ?? null,
    np_qoq: qoq?.np_qoq ?? null,
    eps_qoq: qoq?.eps_qoq ?? null,
    ebidt_qoq: qoq?.ebidt_qoq ?? null,
    ebidt_yoy,
    cf_profit,
  };
}

export function yoyFromPanel(panel: QuarterPanel): PanelYoY | null {
  if (panel.labels.length < 2) return null;
  const sales = yoyPct(...yoyPairFromPanel(rowValues(panel, "Sales"), panel.labels));
  const np = profitYoyPct(...yoyPairFromPanel(rowValues(panel, "Net Profit"), panel.labels));
  const eps = profitYoyPct(...yoyPairFromPanel(rowValues(panel, "EPS in Rs"), panel.labels));
  const ebidt = profitYoyPct(
    ...yoyPairFromPanel(rowValues(panel, "Operating Profit"), panel.labels),
  );
  if (sales == null && np == null && eps == null && ebidt == null) return null;
  return { sales_yoy: sales, np_yoy: np, eps_yoy: eps, ebidt_yoy: ebidt };
}

/**
 * YoY from the full reported series. The 5-column panel can drop the
 * year-ago quarter, which makes same-month YoY null even when history exists.
 */
export function yoyFromQuarters(quarters: QuarterPoint[]): PanelYoY | null {
  const panel = buildQuarterPanel(quarters, Math.max(quarters.length, QUARTER_PANEL_COLUMNS));
  return panel ? yoyFromPanel(panel) : null;
}

export function extraMetricsFromQuarters(
  quarters: QuarterPoint[],
  cfProfit?: number | null,
): QuarterExtraMetrics | null {
  const panel = buildQuarterPanel(quarters, Math.max(quarters.length, QUARTER_PANEL_COLUMNS));
  return panel ? extraMetricsFromPanel(panel, cfProfit) : null;
}

export function fmtYoYPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "N/M";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`;
}

export function yoyClass(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "yoy-na";
  if (v > 0) return "yoy-up";
  if (v < 0) return "yoy-down";
  return "yoy-flat";
}

export type QuarterBriefInput = {
  forward_pe?: number | null;
  yoy?: PanelYoY | null;
  extras?: QuarterExtraMetrics | null;
  price?: number | null;
};

/** Text block for LLM — matches what the QTR tab shows. */
export function formatQuarterBriefBlock(
  panel: QuarterPanel,
  input: QuarterBriefInput = {},
): string {
  const latest = panel.labels.at(-1) ?? null;
  const lines: string[] = [];
  if (latest) lines.push(`Latest quarter: ${latest}`);
  lines.push("Quarterly financials (Rs Cr except EPS in Rs):");
  lines.push(`Quarters (oldest → newest): ${panel.labels.join(" | ")}`);
  for (const row of panel.rows) {
    const vals = row.values
      .map((v) => fmtQVal(v, row.decimals))
      .join(" | ");
    lines.push(`${row.label}: ${vals}`);
  }

  const metrics: string[] = [];
  const yoy = input.yoy;
  if (yoy?.sales_yoy != null) {
    metrics.push(`Sales YoY ${fmtYoYPct(yoy.sales_yoy)}`);
  }
  if (yoy?.np_yoy != null) {
    metrics.push(`NP YoY ${fmtYoYPct(yoy.np_yoy)}`);
  }
  if (yoy?.eps_yoy != null) {
    metrics.push(`EPS YoY ${fmtYoYPct(yoy.eps_yoy)}`);
  }
  const ex = input.extras;
  if (ex?.ebidt_yoy != null) {
    metrics.push(`Op profit YoY ${fmtYoYPct(ex.ebidt_yoy)}`);
  }
  if (ex?.sales_qoq != null) {
    metrics.push(`Sales QoQ ${fmtYoYPct(ex.sales_qoq)}`);
  }
  if (ex?.np_qoq != null) {
    metrics.push(`NP QoQ ${fmtYoYPct(ex.np_qoq)}`);
  }
  if (ex?.eps_qoq != null) {
    metrics.push(`EPS QoQ ${fmtYoYPct(ex.eps_qoq)}`);
  }
  if (input.forward_pe != null && Number.isFinite(input.forward_pe)) {
    metrics.push(`Fwd PE ${input.forward_pe.toFixed(1)}x`);
  }
  if (ex?.cf_profit != null) {
    metrics.push(`CF/Profit ${ex.cf_profit.toFixed(2)}x`);
  }

  if (metrics.length) {
    lines.push(`Key metrics: ${metrics.join(", ")}`);
  } else {
    lines.push("Key metrics: none computed");
  }

  const hasYoY =
    yoy?.sales_yoy != null ||
    yoy?.np_yoy != null ||
    yoy?.eps_yoy != null ||
    ex?.ebidt_yoy != null;
  if (!hasYoY) lines.push("YoY: not available (insufficient prior-year quarter)");

  const price = input.price;
  if (price != null && Number.isFinite(price) && price > 0) {
    lines.push(`Share price: ₹${price.toLocaleString("en-IN")}`);
  }

  return lines.join("\n");
}
