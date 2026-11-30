/**
 * Shared Napkin chart grades (Excellent / Good / Average / Bad) — same labels
 * as Revenue vs. Earnings. Pure helpers; no issuer special-cases.
 */
import type { EarningsTrendGrade } from "@/lib/quarter-rank";

export type ChartObservation = {
  grade: EarningsTrendGrade;
  /** 0–10 for display parity with earnings trends. */
  score: number;
  /** Plain-English one-liner. */
  summary: string;
};

function clampScore(n: number): number {
  return Math.min(10, Math.max(0, Math.round(n * 10) / 10));
}

function gradeFromScore(score: number): EarningsTrendGrade {
  if (score >= 7) return "Excellent";
  if (score >= 5.5) return "Good";
  if (score >= 4) return "Average";
  return "Bad";
}

function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Peer P/E: cheaper vs peer median is better.
 * ratio = own / median → ≤0.7 Excellent · ≤0.9 Good · ≤1.15 Average · else Bad.
 */
export function observePeerPe(opts: {
  ownPe: number | null;
  peerPes: number[];
}): ChartObservation | null {
  const { ownPe, peerPes } = opts;
  if (ownPe == null || !(ownPe > 0) || peerPes.length < 1) return null;
  const med = median(peerPes);
  if (med == null || !(med > 0)) return null;
  const ratio = ownPe / med;
  // Map ratio to 0–10: 0.5× → 10, 1× → 5.5, 1.5× → 2, 2×+ → 0.
  const score = clampScore(10 - (ratio - 0.5) * (10 / 1.5));
  const pct = Math.round((ratio - 1) * 100);
  const vs =
    pct === 0
      ? "in line with median"
      : pct < 0
        ? `${Math.abs(pct)}% below median`
        : `${pct}% above median`;
  return {
    grade: gradeFromScore(score),
    score,
    summary: `${ownPe.toFixed(1)}x vs ${med.toFixed(1)}x · ${vs}`,
  };
}

/**
 * Annual growth (revenue or PAT): CAGR bands.
 * ≥25% Excellent · ≥12% Good · ≥0% Average · else Bad.
 * Loss-making latest PAT caps at Average.
 */
export function observeGrowthCagr(opts: {
  cagr: number | null;
  years: number;
  latest: number | null;
  kind: "revenue" | "pat";
}): ChartObservation | null {
  const { cagr, years, latest, kind } = opts;
  if (cagr == null || !(years >= 1)) return null;
  let score: number;
  if (cagr >= 25) score = 8.5 + Math.min(1.5, (cagr - 25) / 40);
  else if (cagr >= 12) score = 5.5 + ((cagr - 12) / 13) * 1.5;
  else if (cagr >= 0) score = 4 + (cagr / 12) * 1.5;
  else score = Math.max(0, 4 + cagr / 25);
  score = clampScore(score);

  const loss = kind === "pat" && latest != null && latest < 0;
  if (loss) score = Math.min(score, 4.9);

  const cagrLabel = `${cagr >= 0 ? "" : "−"}${Math.abs(cagr).toFixed(0)}% CAGR`;
  const span = `${years}Y`;
  const lossNote = loss ? " · latest year loss" : "";
  return {
    grade: gradeFromScore(score),
    score,
    summary: `${cagrLabel} over ${span}${lossNote}`,
  };
}

/**
 * Results-at-a-glance: grade one series from latest YoY %.
 * Same bands as CAGR (≥25 Excellent · ≥12 Good · ≥0 Average · else Bad).
 * Loss-making latest (profit-style metrics) caps at Average.
 */
export function observeYoyGrowth(opts: {
  yoy: number | null;
  latest: number | null;
  /** Revenue keeps sales YoY rules; profit-style allows loss prior. */
  kind: "revenue" | "profit";
  period: "quarterly" | "annual";
}): ChartObservation | null {
  const { yoy, latest, kind, period } = opts;
  if (yoy == null || !Number.isFinite(yoy)) return null;
  let score: number;
  if (yoy >= 25) score = 8.5 + Math.min(1.5, (yoy - 25) / 40);
  else if (yoy >= 12) score = 5.5 + ((yoy - 12) / 13) * 1.5;
  else if (yoy >= 0) score = 4 + (yoy / 12) * 1.5;
  else score = Math.max(0, 4 + yoy / 25);
  score = clampScore(score);

  const loss = kind === "profit" && latest != null && latest < 0;
  if (loss) score = Math.min(score, 4.9);

  const sign = yoy > 0 ? "+" : "";
  const lossNote = loss ? " · latest period loss" : "";
  return {
    grade: gradeFromScore(score),
    score,
    summary: `${sign}${yoy.toFixed(1)}% YoY${period === "annual" ? " (annual)" : ""}${lossNote}`,
  };
}
