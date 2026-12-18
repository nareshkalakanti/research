"use client";

import type { SevenRuleId, SevenRuleResult } from "@/lib/seven-rule-score";

/**
 * Score (first Napkin row; Evaluation sits below) — the user's 7-rule sheet:
 *
 *   ROCE ≥ 15 · ROE ≥ 15 · QoQ sales ≥ 5 · QoQ profit ≥ 5 ·
 *   Qtr sales var (YoY) ≥ 10 · Qtr profit var (YoY) ≥ 10 ·
 *   OPM latest − prior quarter > −1.5 pts
 *
 * Score = passes ÷ 7 × 10. Rating: 7 Strong Buy · 6 Buy · 5 Deep Dive · else NO.
 */

const COLS: Array<{ id: SevenRuleId; head: string }> = [
  { id: "roce", head: "ROCE" },
  { id: "roe", head: "ROE" },
  { id: "sales_qoq", head: "QoQ Sales" },
  { id: "profit_qoq", head: "QoQ Profit" },
  { id: "sales_yoy", head: "Qtr Sales Var" },
  { id: "profit_yoy", head: "Qtr Profit Var" },
  { id: "opm_trend", head: "OPM" },
];

export function NapkinScorecard({ sevenRule }: { sevenRule: SevenRuleResult | null }) {
  const byId = new Map((sevenRule?.rules ?? []).map((r) => [r.id, r]));
  const rCls =
    sevenRule?.rating === "strong_buy"
      ? "top"
      : sevenRule?.rating === "buy"
        ? "good"
        : sevenRule?.rating === "deep_dive"
          ? "mid"
          : "bad";
  return (
    <div className="napkin-sheet-section">
      <h2 className="napkin-block-title">Score</h2>
      <div className="napkin-vx vx-scroll">
        <table className="vx-table napkin-vx-table napkin-vx-table--score">
          <thead>
            <tr>
              {COLS.map((c) => (
                <th key={c.id} className="num" title={byId.get(c.id)?.label}>
                  {c.head}
                </th>
              ))}
              <th className="num">Score</th>
              <th>Rating</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              {COLS.map((c) => {
                const r = byId.get(c.id);
                const tone = !r || r.verdict === "unknown" ? "na" : r.verdict === "pass" ? "good" : "bad";
                return (
                  <td key={c.id} className="num">
                    <span
                      className={`vx-score vx-score--${tone}`}
                      title={
                        r
                          ? `${r.label}${r.value ? ` · ${r.value}` : ""} · ${r.verdict === "pass" ? "pass" : r.verdict === "fail" ? "fail" : "no data"}`
                          : "no data"
                      }
                    >
                      {/* OPM pill shows the latest quarter; "vs prior", loss-base and unknown-rule notes are in the hover. */}
                      {r?.value && r.verdict !== "unknown" ? r.value.split(/ vs | · /)[0] : "—"}
                    </span>
                  </td>
                );
              })}
              <td className="num vx-total-cell">
                {sevenRule ? sevenRule.score.toFixed(1) : "…"} <small>/ 10</small>
              </td>
              <td>
                <span
                  className={`vx-rating vx-rating--${sevenRule ? rCls : "na"}`}
                  title={
                    sevenRule
                      ? `${sevenRule.passed} of 7 rules pass${sevenRule.provisional ? " · some rules have no data" : ""}`
                      : undefined
                  }
                >
                  {sevenRule?.ratingLabel ?? "…"}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
