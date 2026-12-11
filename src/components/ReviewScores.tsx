"use client";

import { useEffect } from "react";
import { checkBubbleTone, finalRatingTone, tablePillTone } from "@/lib/review-score-tone";

/**
 * Portfolio-review score cells (Fundamental · Management · Quality · Valuation ·
 * Total · Final rating) and the checklist drawer, as on the Portfolio page.
 * Wrap in `.napkin-vx` (theme-aware vx colours) outside the Portfolio page.
 * Pill colours: screenshot gold (`review-score-tone` / eval-table.gold.json).
 */

export type ReviewCheck = { id: string; label: string; rule: string; value: string; points: number | null; note?: string };
export type ReviewScoreRow = {
  t: string;
  name: string;
  market: string;
  industry: string | null;
  fundamental: number;
  scored: number;
  checks: ReviewCheck[];
  management: number;
  m_scored: number;
  m_checks: ReviewCheck[];
  quality: number;
  valuation: number;
  v_scored: number;
  v_checks: ReviewCheck[];
  total: number;
  total_max: number;
  rating: "Excellent" | "Good" | "Average" | "Poor" | "Incomplete" | "No data";
  added_at?: string;
};
export type ReviewDrawerKind = "fundamental" | "management" | "quality" | "valuation";

const DRAWER: Record<ReviewDrawerKind, { title: string; label: string; max: number; }> = {
  fundamental: { title: "Fundamental parameters", label: "Fundamental score", max: 6 },
  management: { title: "Management parameters", label: "Management score", max: 6 },
  quality: { title: "Quality parameters", label: "Quality score", max: 12 },
  valuation: { title: "Valuation parameters", label: "Valuation score", max: 7 },
};

const FUND_MAX = 6;
const MGMT_MAX = 6;
const QUALITY_MAX = 12;

export const REVIEW_SCORE_HEADERS: Array<{ label: string; title: string; num: boolean }> = [
  { label: "Fundamental score", title: "", num: true },
  { label: "Management score", title: "", num: true },
  { label: "Quality score", title: "", num: true },
  { label: "Valuation score", title: "", num: true },
  { label: "Total score", title: "", num: true },
  { label: "Final rating", title: "", num: false },
];

/** Six <td>s. `r` missing = not scored yet (`pending` text in the first cell). */
export function ReviewScoreCells({
  r,
  pending,
  onOpen,
}: {
  r: ReviewScoreRow | null | undefined;
  pending?: string;
  onOpen: (row: ReviewScoreRow, kind: ReviewDrawerKind) => void;
}) {
  if (!r || r.scored < 0) {
    return (
      <>
        <td className="num">
          <span className="vx-hint">{pending ?? "Scoring…"}</span>
        </td>
        <td />
        <td />
        <td />
        <td />
        <td />
      </>
    );
  }
  return (
    <>
      <td className="num">
        <button
          type="button"
          className={`vx-score vx-score--${tablePillTone(r.fundamental, r.scored > 0)}`}
          onClick={() => onOpen(r, "fundamental")}
          title={`Fundamental checklist · / ${FUND_MAX}`}
        >
          {r.scored ? r.fundamental : "—"}
        </button>
      </td>
      <td className="num">
        <button
          type="button"
          className={`vx-score vx-score--${tablePillTone(r.management, r.m_scored > 0)}`}
          onClick={() => onOpen(r, "management")}
          title={`Management checklist · / ${MGMT_MAX}`}
        >
          {r.m_scored ? r.management : "—"}
        </button>
      </td>
      <td className="num">
        <button
          type="button"
          className="vx-score vx-score--text"
          onClick={() => onOpen(r, "quality")}
          title="Fundamental + management checklist"
        >
          {r.scored + r.m_scored ? r.quality : "—"}
          <small>/ {QUALITY_MAX}</small>
        </button>
      </td>
      <td className="num">
        <button
          type="button"
          className={`vx-score vx-score--val vx-score--${tablePillTone(r.valuation, r.v_scored > 0)}`}
          onClick={() => onOpen(r, "valuation")}
          title="Valuation checklist · −5…+6"
        >
          {r.v_scored ? r.valuation : "—"}
        </button>
      </td>
      <td className="num vx-total-cell">
        {r.total} <small>/ {r.total_max || 19}</small>
      </td>
      <td>
        <span className={`vx-rating vx-rating--${finalRatingTone(r.rating)}`}>{r.rating}</span>
      </td>
    </>
  );
}

/** The checklist drawer for one score. */
export function ReviewScoreDrawer({
  drawer,
  onClose,
}: {
  drawer: { row: ReviewScoreRow; kind: ReviewDrawerKind } | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!drawer) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [drawer, onClose]);
  if (!drawer) return null;
  const { row, kind } = drawer;
  const list =
    kind === "fundamental" ? row.checks : kind === "management" ? row.m_checks : kind === "quality" ? [...row.checks, ...row.m_checks] : row.v_checks;
  return (
    <div className="vx-drawer-wrap napkin-vx" onClick={onClose}>
      <aside className="vx-drawer" role="dialog" aria-label={`${row.name} ${kind} checks`} onClick={(e) => e.stopPropagation()}>
        <header className="vx-drawer-head">
          <span className="vx-eyebrow">{DRAWER[kind].title}</span>
          <button type="button" className="vx-drawer-x" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </header>
        <h3 className="vx-drawer-title">{row.name}</h3>
        <p className="vx-hint">
          {row.market}: {row.t}
          {row.industry ? ` · ${row.industry}` : ""}
        </p>
        <div className="vx-drawer-score">
          <span>{DRAWER[kind].label}</span>
          <strong>
            {kind === "fundamental" ? row.fundamental : kind === "management" ? row.management : kind === "quality" ? row.quality : row.valuation}
            <small> / {DRAWER[kind].max}</small>
          </strong>
        </div>
        <span className="vx-label vx-drawer-k">Detailed checks checklist</span>
        <ul className="vx-checks">
          {list.map((c) => (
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
  );
}
