/**
 * Annual Revenue vs Earnings series (₹ Cr) for the shared chart toggle.
 * Pure helpers — facts from Screener P&L / Napkin annuals only.
 */
import { indianFyLabel } from "@/lib/napkin/cagr-history";
import type { ScreenerAnnualPl } from "@/lib/screener-annual";
import type { PanelYoY } from "@/lib/quarter-panel";
import {
  earningsGradeFromBand,
  type EarningsTrendGrade,
  type QuarterRankBand,
} from "@/lib/quarter-rank";

export type EarnAnnualSeries = {
  labels: string[];
  sales: Array<number | null>;
  np: Array<number | null>;
  ebit: Array<number | null>;
  /** EPS in ₹ (not Cr) — optional for Results at a glance. */
  eps?: Array<number | null>;
};

const CR = 10_000_000;

/** Napkin/Yahoo absolute ₹ → Cr; values already in Cr stay as-is. */
export function toCrAmount(v: number | null | undefined): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  if (Math.abs(v) < 50_000) return Math.round(v * 10) / 10;
  return Math.round((v / CR) * 10) / 10;
}

export function earnAnnualFromNapkin(
  annuals: Array<{
    year: string;
    revenue: number | null;
    net_income: number | null;
    ebitda?: number | null;
    eps?: number | null;
  }> | null | undefined,
  limit = 8,
): EarnAnnualSeries | null {
  const rows = (annuals ?? [])
    .map((a) => ({
      label: indianFyLabel(a.year) ?? a.year,
      sales: toCrAmount(a.revenue),
      np: toCrAmount(a.net_income),
      ebit: toCrAmount(a.ebitda ?? null),
      eps: a.eps != null && Number.isFinite(a.eps) ? Math.round(a.eps * 100) / 100 : null,
    }))
    .filter((r) => r.sales != null || r.np != null);
  if (rows.length < 2) return null;
  const slice = rows.slice(-Math.max(2, limit));
  return {
    labels: slice.map((r) => r.label),
    sales: slice.map((r) => r.sales),
    np: slice.map((r) => r.np),
    ebit: slice.map((r) => r.ebit),
    eps: slice.map((r) => r.eps),
  };
}

/** Screener annual P&L is already ₹ Cr; EPS stays in ₹. */
export function earnAnnualFromPl(pl: ScreenerAnnualPl | null | undefined, limit = 8): EarnAnnualSeries | null {
  if (!pl?.dates?.length) return null;
  const rows: Array<{
    label: string;
    sales: number | null;
    np: number | null;
    ebit: number | null;
    eps: number | null;
  }> = [];
  const n = pl.dates.length;
  for (let i = 0; i < n; i++) {
    const sales = pl.revenue[i];
    const np = pl.pat[i];
    const ebit = pl.operating_profit[i];
    const eps = pl.eps[i];
    if ((sales == null || !Number.isFinite(sales)) && (np == null || !Number.isFinite(np))) continue;
    rows.push({
      label: indianFyLabel(pl.dates[i] || "") ?? String(pl.dates[i]),
      sales: sales != null && Number.isFinite(sales) ? Math.round(sales * 10) / 10 : null,
      np: np != null && Number.isFinite(np) ? Math.round(np * 10) / 10 : null,
      ebit: ebit != null && Number.isFinite(ebit) ? Math.round(ebit * 10) / 10 : null,
      eps: eps != null && Number.isFinite(eps) ? Math.round(eps * 100) / 100 : null,
    });
  }
  if (rows.length < 2) return null;
  const slice = rows.slice(-Math.max(2, limit));
  return {
    labels: slice.map((r) => r.label),
    sales: slice.map((r) => r.sales),
    np: slice.map((r) => r.np),
    ebit: slice.map((r) => r.ebit),
    eps: slice.map((r) => r.eps),
  };
}

function yoyPct(cur: number | null, prev: number | null): number | null {
  if (cur == null || prev == null || !Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
  return Math.round(((cur / prev) - 1) * 10000) / 100;
}

export function yoyFromAnnual(series: EarnAnnualSeries): PanelYoY | null {
  const i = series.labels.length - 1;
  if (i < 1) return null;
  const eps = series.eps ?? [];
  return {
    sales_yoy: yoyPct(series.sales[i] ?? null, series.sales[i - 1] ?? null),
    np_yoy: yoyPct(series.np[i] ?? null, series.np[i - 1] ?? null),
    eps_yoy: yoyPct(eps[i] ?? null, eps[i - 1] ?? null),
    ebidt_yoy: yoyPct(series.ebit[i] ?? null, series.ebit[i - 1] ?? null),
  };
}

function pctToPoints(pct: number): number {
  const p = 5 + (pct / 25) * 5;
  return Math.min(10, Math.max(0, p));
}

function bandFor(score: number): QuarterRankBand {
  if (score >= 7) return "Strong";
  if (score >= 5.5) return "Growing";
  if (score >= 4) return "Mixed";
  return "Weak";
}

/** Annual grade from latest YoY sales + PAT (same Excellent/Good/Average/Bad labels). */
export function annualEarnGrade(series: EarnAnnualSeries): {
  grade: EarningsTrendGrade;
  score: number;
  summary: string;
} | null {
  const yoy = yoyFromAnnual(series);
  if (!yoy) return null;
  const parts: { w: number; pts: number; label: string }[] = [];
  if (yoy.sales_yoy != null) {
    parts.push({
      w: 0.5,
      pts: pctToPoints(yoy.sales_yoy),
      label: `Sales ${yoy.sales_yoy >= 0 ? "+" : ""}${yoy.sales_yoy.toFixed(1)}% YoY`,
    });
  }
  if (yoy.np_yoy != null) {
    parts.push({
      w: 0.5,
      pts: pctToPoints(yoy.np_yoy),
      label: `Profit ${yoy.np_yoy >= 0 ? "+" : ""}${yoy.np_yoy.toFixed(1)}% YoY`,
    });
  }
  if (!parts.length) return null;
  const tw = parts.reduce((s, p) => s + p.w, 0);
  let score = parts.reduce((s, p) => s + p.pts * (p.w / tw), 0);
  const lastNp = series.np[series.np.length - 1];
  if (lastNp != null && lastNp < 0) score = Math.min(score, 3.99);
  score = Math.round(score * 10) / 10;
  const grade = earningsGradeFromBand(bandFor(score));
  return { grade, score, summary: parts.map((p) => p.label).join(" · ") };
}
