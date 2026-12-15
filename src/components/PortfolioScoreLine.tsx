"use client";

/**
 * Portfolio score for an opened stock row (Value › Ranking, Signals): the Napkin
 * evaluation columns (Fundamental · Management · Quality · Valuation · Total ·
 * Rating) with pills but no borders. Clicking a score opens its checklist, the
 * same popup as Napkin. Same scoring as Portfolio / Napkin (`/api/portfolio-review?score=`).
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { checkBubbleTone, finalRatingTone, tablePillTone } from "@/lib/review-score-tone";

type Check = { id: string; label: string; rule: string; value: string; points: number | null; note?: string };
type ScoreRow = {
  fundamental: number;
  checks: Check[];
  management: number;
  m_checks: Check[];
  quality: number;
  valuation: number;
  v_checks: Check[];
  total: number;
  total_max: number;
  rating: "Excellent" | "Good" | "Average" | "Poor" | "Incomplete" | "No data";
};

type Drawer = "fundamental" | "management" | "quality" | "valuation";
/** Same titles and maximums as Napkin's checklist popup. */
const DRAWER: Record<Drawer, { title: string; label: string; max: number }> = {
  fundamental: { title: "Fundamental parameters", label: "Fundamental score", max: 6 },
  management: { title: "Management parameters", label: "Management score", max: 5 },
  quality: { title: "Quality parameters", label: "Quality score", max: 11 },
  valuation: { title: "Valuation parameters", label: "Valuation score", max: 7 },
};

const scored = (cs: Check[]) => cs.some((c) => c.points != null);

export function PortfolioScoreLine({ ticker }: { ticker: string }) {
  const [row, setRow] = useState<ScoreRow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<Drawer | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/portfolio-review?score=${encodeURIComponent(ticker)}`, { cache: "no-store" })
      .then((r) => r.json() as Promise<{ ok?: boolean; error?: string; row?: ScoreRow }>)
      .then((j) => {
        if (!live) return;
        if (j.ok === false || !j.row) setErr(j.error || "no score");
        else setRow(j.row);
      })
      .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [ticker]);

  useEffect(() => {
    if (!drawer) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [drawer]);

  if (err) return <div className="psl-msg">Portfolio score: could not load ({err})</div>;
  if (!row) return <div className="psl-msg">Portfolio score…</div>;

  const checks =
    drawer === "fundamental"
      ? row.checks
      : drawer === "management"
        ? row.m_checks
        : drawer === "quality"
          ? [...row.checks, ...row.m_checks]
          : drawer === "valuation"
            ? row.v_checks
            : [];
  const scoreVal =
    drawer === "fundamental" ? row.fundamental : drawer === "management" ? row.management : drawer === "quality" ? row.quality : row.valuation;
  const open = (d: Drawer, has: boolean) => () => has && setDrawer(d);

  return (
    <>
      <div className="psl">
        <span className="psl-h">Fundamental</span>
        <span className="psl-h">Management</span>
        <span className="psl-h">Quality</span>
        <span className="psl-h">Valuation</span>
        <span className="psl-h">Total</span>
        <span className="psl-h">Rating</span>
        <span>
          <button
            type="button"
            className={`vx-score vx-score--${tablePillTone(row.fundamental, scored(row.checks))}`}
            onClick={open("fundamental", scored(row.checks))}
            title="Click for the checklist"
          >
            {scored(row.checks) ? row.fundamental : "—"}
          </button>
        </span>
        <span>
          <button
            type="button"
            className={`vx-score vx-score--${tablePillTone(row.management, scored(row.m_checks))}`}
            onClick={open("management", scored(row.m_checks))}
            title="Click for the checklist"
          >
            {scored(row.m_checks) ? row.management : "—"}
          </button>
        </span>
        <span>
          <button
            type="button"
            className="psl-num"
            onClick={open("quality", scored(row.checks) || scored(row.m_checks))}
            title="Click for the checklist"
          >
            {row.quality} <small>/ 11</small>
          </button>
        </span>
        <span>
          <button
            type="button"
            className={`vx-score vx-score--val vx-score--${tablePillTone(row.valuation, scored(row.v_checks))}`}
            onClick={open("valuation", scored(row.v_checks))}
            title="Click for the checklist"
          >
            {scored(row.v_checks) ? row.valuation : "—"}
          </button>
        </span>
        <span className="psl-num psl-total">
          {row.total} <small>/ {row.total_max || 18}</small>
        </span>
        <span>
          <span className={`vx-rating vx-rating--${finalRatingTone(row.rating)}`}>{row.rating}</span>
        </span>
      </div>

      {/* On the page body: inside a table card the overlay is trapped by the card's
          blur and the drawer lands off screen. */}
      {drawer && typeof document !== "undefined"
        ? createPortal(
        <div className="nsc-drawer-wrap psl-pop" onClick={() => setDrawer(null)}>
          <aside className="nsc-drawer" role="dialog" aria-label={DRAWER[drawer].title} onClick={(e) => e.stopPropagation()}>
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
        </div>,
            document.body,
          )
        : null}
    </>
  );
}
