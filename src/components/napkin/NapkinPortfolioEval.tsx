"use client";

import { useEffect, useState } from "react";
import { parseDisplayedPct } from "@/lib/napkin/format";
import { NAPKIN_PERF } from "@/lib/napkin/performance";
import { checkBubbleTone, finalRatingTone, tablePillTone } from "@/lib/review-score-tone";

/**
 * Evaluation on Napkin (second row, below Score /20):
 * Fundamental /6 · Management /5 · Quality /11 · Valuation (−6…+7 cell, /7 drawer) · Total /18.
 * Matches Portfolio review labels, drawer score, and checklist layout.
 * Pill colours from screenshot gold (`review-score-tone`).
 */

type FundCheck = {
  id: string;
  label: string;
  rule: string;
  value: string;
  points: number | null;
  note?: string;
};

type EvalRow = {
  t: string;
  fundamental: number;
  scored: number;
  checks: FundCheck[];
  management: number;
  m_scored: number;
  m_checks: FundCheck[];
  quality: number;
  valuation: number;
  v_scored: number;
  v_checks: FundCheck[];
  total: number;
  total_max: number;
  rating: "Excellent" | "Good" | "Average" | "Poor" | "Incomplete" | "No data";
};

type DrawerKind = "fundamental" | "management" | "quality" | "valuation";

/** Same labels / max as Portfolio review (drawer uses /7; cell shows −6…+7). */
const DRAWER: Record<
  DrawerKind,
  { title: string; label: string; max: number; }
> = {
  fundamental: {
    title: "Fundamental parameters",
    label: "Fundamental score",
    max: 6,
  },
  management: {
    title: "Management parameters",
    label: "Management score",
    max: 5,
  },
  quality: {
    title: "Quality parameters",
    label: "Quality score",
    max: 11,
  },
  valuation: {
    title: "Valuation parameters",
    label: "Valuation score",
    max: 7,
  },
};

const FUND_MAX = 6;
const MGMT_MAX = 5;
const QUALITY_MAX = 11;

function metricOk(v: string | null | undefined): string | null {
  const t = (v || "").trim();
  if (!t || t === "N/A") return null;
  return t;
}

export function NapkinPortfolioEval({
  ticker,
  ebitdaMarginLabel,
}: {
  ticker: string;
  /** EBITDA / OPM margin (Napkin financials). */
  ebitdaMarginLabel?: string | null;
}) {
  const t = ticker.trim().toUpperCase();
  const [row, setRow] = useState<EvalRow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [drawer, setDrawer] = useState<DrawerKind | null>(null);
  const ebitda = metricOk(ebitdaMarginLabel);
  const showMetrics = !!ebitda;
  /** High margin (same bar as Napkin performance screen). */
  const ebitdaPct = parseDisplayedPct(ebitda ?? undefined);
  const ebitdaHigh = ebitdaPct != null && ebitdaPct >= NAPKIN_PERF.ebitdaMarginMin;

  useEffect(() => {
    if (!t) return;
    let live = true;
    setLoading(true);
    setErr(null);
    setRow(null);
    void (async () => {
      try {
        const res = await fetch(
          `/api/portfolio-review?score=${encodeURIComponent(t)}`,
          { cache: "no-store" },
        );
        const j = (await res.json()) as {
          ok?: boolean;
          error?: string;
          row?: EvalRow;
        };
        if (!live) return;
        if (!res.ok || j.ok === false || !j.row) {
          throw new Error(j.error || `HTTP ${res.status}`);
        }
        setRow(j.row);
        setErr(null);
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [t]);

  useEffect(() => {
    if (!drawer) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [drawer]);

  const pending = loading || (row != null && row.scored < 0);
  const checks =
    drawer && row
      ? drawer === "fundamental"
        ? row.checks
        : drawer === "management"
          ? row.m_checks
          : drawer === "quality"
            ? [...row.checks, ...row.m_checks]
            : row.v_checks
      : [];
  const scoreVal =
    drawer && row
      ? drawer === "fundamental"
        ? row.fundamental
        : drawer === "management"
          ? row.management
          : drawer === "quality"
            ? row.quality
            : row.valuation
      : null;

  return (
    <div className="napkin-sheet-section napkin-eval-section">
      {err ? (
        <p className="qf-msg qf-msg--err">Could not score: {err}</p>
      ) : (
        <>
          <div className="napkin-vx vx-scroll">
            <table
              className={`vx-table napkin-vx-table ${showMetrics ? "napkin-vx-table--eval7" : "napkin-vx-table--6"}`}
            >
              <thead>
                {showMetrics ? (
                  <tr className="napkin-eval-group-row">
                    <th aria-hidden />
                    <th colSpan={6} scope="colgroup" className="napkin-eval-group napkin-eval-group--eval">
                      Evaluation
                    </th>
                  </tr>
                ) : (
                  <tr className="napkin-eval-group-row">
                    <th colSpan={6} scope="colgroup" className="napkin-eval-group napkin-eval-group--eval">
                      Evaluation
                    </th>
                  </tr>
                )}
                <tr>
                  {showMetrics ? (
                    <>
                      <th className="num napkin-eval-cx" title="EBITDA / operating margin">
                        EBITDA Margin
                      </th>
                    </>
                  ) : null}
                  <th className="num" title="Click a score for the checklist">Fundamental score</th>
                  <th className="num" title="Click a score for the checklist">Management score</th>
                  <th className="num">Quality score</th>
                  <th className="num">Valuation score</th>
                  <th className="num">Total score</th>
                  <th>Final rating</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  {pending || !row ? (
                    <td colSpan={showMetrics ? 7 : 6} className="vx-empty">
                      Scoring…
                    </td>
                  ) : (
                    <>
                      {showMetrics ? (
                        <>
                          <td
                            className={`num napkin-eval-metric-cell napkin-eval-cx${ebitdaHigh ? " napkin-eval-metric-cell--high" : ebitdaPct != null ? " napkin-eval-metric-cell--low" : ""}`}
                            title={
                              ebitdaHigh
                                ? `EBITDA margin ≥ ${(NAPKIN_PERF.ebitdaMarginMin * 100).toFixed(0)}% — elevated vs typical engineering`
                                : ebitda
                                  ? `EBITDA margin below ${(NAPKIN_PERF.ebitdaMarginMin * 100).toFixed(0)}%`
                                  : undefined
                            }
                          >
                            <b>{ebitda ?? "—"}</b>
                          </td>
                        </>
                      ) : null}
                      <td className="num">
                        <button
                          type="button"
                          className={`vx-score vx-score--${tablePillTone(row.fundamental, row.scored > 0)}`}
                          onClick={() => row.scored > 0 && setDrawer("fundamental")}
                          title={`Fundamental checklist · / ${FUND_MAX}`}
                        >
                          {row.scored ? row.fundamental : "—"}
                        </button>
                      </td>
                      <td className="num">
                        <button
                          type="button"
                          className={`vx-score vx-score--${tablePillTone(row.management, row.m_scored > 0)}`}
                          onClick={() => row.m_scored > 0 && setDrawer("management")}
                          title={`Management checklist · / ${MGMT_MAX}`}
                        >
                          {row.m_scored ? row.management : "—"}
                        </button>
                      </td>
                      <td className="num">
                        <button
                          type="button"
                          className="vx-score vx-score--text"
                          onClick={() => row.scored + row.m_scored > 0 && setDrawer("quality")}
                          title="Fundamental + management checklist"
                        >
                          {row.scored + row.m_scored ? row.quality : "—"}
                          <small>/ {QUALITY_MAX}</small>
                        </button>
                      </td>
                      <td className="num">
                        <button
                          type="button"
                          className={`vx-score vx-score--val vx-score--${tablePillTone(row.valuation, row.v_scored > 0)}`}
                          onClick={() => row.v_scored > 0 && setDrawer("valuation")}
                          title="Valuation checklist · −6…+7"
                        >
                          {row.v_scored ? row.valuation : "—"}
                        </button>
                      </td>
                      <td className="num vx-total-cell">
                        {row.total} <small>/ {row.total_max || 18}</small>
                      </td>
                      <td>
                        <span
                          className={`vx-rating vx-rating--${finalRatingTone(row.rating)}`}
                          title={
                            row.rating === "Incomplete"
                              ? "A section has no data yet (Fundamental, Management or Valuation): not rated"
                              : undefined
                          }
                        >
                          {row.rating}
                        </span>
                      </td>
                    </>
                  )}
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}

      {drawer && row ? (
        <div className="nsc-drawer-wrap" onClick={() => setDrawer(null)}>
          <aside
            className="nsc-drawer"
            role="dialog"
            aria-label={DRAWER[drawer].title}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="nsc-drawer-head">
              <span>{DRAWER[drawer].title}</span>
              <button type="button" aria-label="Close" onClick={() => setDrawer(null)}>
                ✕
              </button>
            </header>
            <div className="vx-drawer-score">
              <span>{DRAWER[drawer].label}</span>
              <strong>
                {scoreVal}
                <small> / {DRAWER[drawer].max}</small>
              </strong>
            </div>
            <span className="vx-label vx-drawer-k">Detailed checks checklist</span>
            <ul className="vx-checks">
              {checks.map((c) => (
                <li key={c.id} title={c.note ? `${c.rule}\n${c.note}` : c.rule}>
                  <div>
                    <strong>{c.label}</strong>
                    <span className="vx-hint">
                          <b>{c.value}</b>
                        </span>
                  </div>
                  <span className={`vx-pt vx-pt--${checkBubbleTone(c.points)}`}>
                    {c.points == null ? "n/a" : c.points > 0 ? `+${c.points}` : String(c.points)}
                  </span>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      ) : null}
    </div>
  );
}
