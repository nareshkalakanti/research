"use client";

import { useEffect, useMemo, useState } from "react";
import type { StageResult, StageWeek } from "@/lib/stage-analysis";

type Rules = { maWeeks: number; slopeWeeks: number; flatPct: number; confirmWeeks: number; extendedPct: number };
type Data = StageResult & { t: string; rules: Rules };

const NAME: Record<number, string> = { 1: "Basing", 2: "Advancing", 3: "Topping", 4: "Declining" };
/** Weinstein: buy only in Stage 2; Stage 1 waits for the breakout, Stages 3 and 4 are avoided. */
const ACTION: Record<number, string> = {
  1: "Don't buy yet: wait for the breakout into Stage 2",
  2: "Buy zone",
  3: "Don't buy: topping",
  4: "Don't buy: declining",
};
const W = 900;
const H = 300;
const L = 56;
const R = 12;
const T = 26;
const B = 24;

const inr = (v: number) => `₹${v >= 1000 ? Math.round(v).toLocaleString("en-IN") : v >= 100 ? v.toFixed(0) : v.toFixed(1)}`;
const day = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Runs of weeks in one stage: [stage, first index, last index]. */
function runs(weeks: StageWeek[]): Array<{ stage: number; a: number; e: number }> {
  const out: Array<{ stage: number; a: number; e: number }> = [];
  weeks.forEach((w, i) => {
    if (w.stage == null) return;
    const last = out[out.length - 1];
    if (last && last.stage === w.stage && last.e === i - 1) last.e = i;
    else out.push({ stage: w.stage, a: i, e: i });
  });
  return out;
}

/**
 * Napkin › Stage analysis (Weinstein): weekly closes, the 30-week moving average,
 * and each stretch shaded by its stage.
 */
export function NapkinStageChart({ ticker, market }: { ticker: string; market?: string | null }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    const qs = new URLSearchParams({ ticker, ...(market ? { market } : {}) });
    fetch(`/api/napkin/stage?${qs}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok: boolean; error?: string; rules?: Rules } & Partial<StageResult>) => {
        if (!live) return;
        if (j.ok && j.weeks && j.rules) setData({ t: ticker, weeks: j.weeks, current: j.current ?? null, rules: j.rules });
        else setError(j.error ?? "Could not load");
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [ticker, market]);

  const ready = data && data.t === ticker ? data : null;
  const chart = useMemo(() => {
    if (!ready || ready.weeks.length < 2) return null;
    const weeks = ready.weeks;
    const vals = weeks.flatMap((w) => (w.ma != null ? [w.close, w.ma] : [w.close]));
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const pad = (hi - lo) * 0.06 || hi * 0.05;
    const y0 = lo - pad;
    const y1 = hi + pad;
    const x = (i: number) => L + (i / (weeks.length - 1)) * (W - L - R);
    const y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    const ticks = Array.from({ length: 4 }, (_, k) => y0 + ((k + 0.5) / 4) * (y1 - y0));
    const years: Array<{ i: number; label: string }> = [];
    weeks.forEach((w, i) => {
      const yr = w.date.slice(0, 4);
      if (i > 0 && weeks[i - 1]!.date.slice(0, 4) !== yr) years.push({ i, label: yr });
    });
    const price = weeks.map((w, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(w.close).toFixed(1)}`).join("");
    const ma = weeks
      .map((w, i) => (w.ma == null ? null : `${x(i).toFixed(1)},${y(w.ma).toFixed(1)}`))
      .reduce<string>((d, p, i, all) => (p == null ? d : `${d}${all[i - 1] == null ? "M" : "L"}${p}`), "");
    const half = (W - L - R) / (weeks.length - 1) / 2;
    return { weeks, x, y, ticks, years, price, ma, half, bands: runs(weeks) };
  }, [ready]);

  if (error) return <p className="napkin-holders-note">Stage analysis: {error}</p>;
  if (!ready) return <p className="napkin-holders-note">Loading weekly prices…</p>;
  const c = ready.current;
  const Rr = ready.rules;
  const ruleText = `Weekly closes vs their ${Rr.maWeeks}-week average. Stage 2: average rising (over +${Rr.flatPct}% in ${Rr.slopeWeeks} weeks) and price above it. Stage 4: average falling and price below it. Otherwise a base: Stage 3 after an advance, Stage 1 after a decline. A new stage counts after ${Rr.confirmWeeks} weeks in a row. Extended late Stage 2: price more than ${Rr.extendedPct}% above the average; don't chase, wait for a pullback toward it.`;
  const ext = c?.extended === true;

  return (
    <div className="nk-stage">
      <p className="nk-stage-now" title={ruleText}>
        {c ? (
          <>
            <b className={`nk-stage-tag nk-stage-tag--${ext ? "ext" : c.stage}`}>
              {ext ? "Extended late Stage 2: don't chase, wait for a pullback" : `${ACTION[c.stage]} · Stage ${c.stage}`}
            </b>{" "}
            {NAME[c.stage].toLowerCase()} since {day(c.since)} ({c.weeks} week{c.weeks === 1 ? "" : "s"}) · {Rr.maWeeks}-week average {c.slope_pct > 0 ? "+" : ""}
            {c.slope_pct}% over {Rr.slopeWeeks} weeks · price {Math.abs(c.vs_ma_pct)}% {c.vs_ma_pct >= 0 ? "above" : "below"} it
          </>
        ) : (
          `Needs ${Rr.maWeeks} weeks of prices for a stage (${ready.weeks.length} so far)`
        )}
      </p>
      {chart ? (
        <svg className="nk-stage-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${ticker} weekly stage chart`}>
          {chart.bands.map((b) => {
            const x0 = chart.x(b.a) - chart.half;
            const x1 = chart.x(b.e) + chart.half;
            const n = b.e - b.a + 1;
            return (
              <g key={`${b.stage}-${b.a}`} className={`nk-stage-band nk-stage-band--${b.stage}`}>
                <rect x={x0} y={T} width={Math.max(1, x1 - x0)} height={H - T - B}>
                  <title>{`${ACTION[b.stage]} · Stage ${b.stage} (${NAME[b.stage]}): ${day(chart.weeks[b.a]!.date)} – ${day(chart.weeks[b.e]!.date)}, ${n} week${n === 1 ? "" : "s"}`}</title>
                </rect>
                {x1 - x0 >= 22 ? (
                  <text x={(x0 + x1) / 2} y={T - 8} textAnchor="middle">
                    {b.stage}
                  </text>
                ) : null}
              </g>
            );
          })}
          {chart.ticks.map((t) => (
            <g key={t}>
              <line className="mmc-grid" x1={L} x2={W - R} y1={chart.y(t)} y2={chart.y(t)} />
              <text className="mmc-ax" x={L - 6} y={chart.y(t) + 4} textAnchor="end">
                {inr(t)}
              </text>
            </g>
          ))}
          {chart.years.map((yr) => (
            <text key={yr.label} className="mmc-ax" x={chart.x(yr.i)} y={H - 6} textAnchor="middle">
              {yr.label}
            </text>
          ))}
          <path className="nk-stage-ma" d={chart.ma} />
          <path className="mmc-line" d={chart.price} />
        </svg>
      ) : null}
      <p className="napkin-holders-note nk-stage-key">
        Line: weekly close · grey: {Rr.maWeeks}-week average · green: buy (Stage 2) · red: don&apos;t buy (1 basing, 3 topping, 4 declining, or Stage 2 over {Rr.extendedPct}% above the average)
      </p>
    </div>
  );
}
