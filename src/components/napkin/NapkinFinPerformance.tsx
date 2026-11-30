"use client";

import { useMemo } from "react";
import { observeGrowthCagr } from "@/lib/napkin/chart-grade";
import { indianFyLabel } from "@/lib/napkin/cagr-history";

const CR = 10_000_000;

export type NapkinAnnualPoint = {
  year: string;
  revenue: number | null;
  net_income: number | null;
};

function toCr(v: number | null | undefined): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  // Screener overlay stores ₹; tiny values are already Cr.
  if (Math.abs(v) < 50_000) return Math.round(v * 10) / 10;
  return Math.round((v / CR) * 10) / 10;
}

function cagrPct(start: number, end: number, years: number): number | null {
  if (!(start > 0) || !(end > 0) || !(years > 0)) return null;
  return Math.round((Math.pow(end / start, 1 / years) - 1) * 1000) / 10;
}

function fmtCr(n: number): string {
  if (Math.abs(n) >= 100) return n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
  return n.toLocaleString("en-IN", { maximumFractionDigits: 1 });
}

type SeriesPt = { label: string; value: number };

function GrowthBars({
  title,
  period,
  kind,
  points,
  cagr,
}: {
  title: string;
  period: string;
  kind: "revenue" | "pat";
  points: SeriesPt[];
  cagr: number | null;
}) {
  const chart = useMemo(() => {
    if (points.length < 2) return null;
    const W = 520;
    const H = 170;
    const padL = 48;
    const padR = 12;
    const padT = 28;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxV = Math.max(...points.map((p) => p.value), 1);
    const gap = 10;
    const bw = Math.max(20, (plotW - gap * (points.length + 1)) / points.length);
    // ~4 axis ticks; old step capped at 2500 and exploded for large ₹ Cr series.
    const rawStep = maxV / 4;
    const pow = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1))));
    const n = rawStep / pow;
    const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
    const yTop = Math.ceil(maxV / step) * step || step;
    const yOf = (v: number) => padT + plotH * (1 - v / yTop);
    const ticks: number[] = [];
    for (let v = 0; v <= yTop + step * 0.01; v += step) {
      ticks.push(Math.round(v * 1000) / 1000);
    }
    return { W, H, padL, padR, padT, padB, plotW, plotH, yTop, bw, gap, yOf, ticks };
  }, [points]);

  const first = points[0]!;
  const last = points[points.length - 1]!;
  const lastYoY =
    points.length >= 2 && points[points.length - 2]!.value !== 0
      ? Math.round(
          ((last.value / points[points.length - 2]!.value) - 1) * 1000,
        ) / 10
      : null;
  const multiple =
    first.value > 0 ? Math.round((last.value / first.value) * 10) / 10 : null;

  const obs = useMemo(
    () =>
      observeGrowthCagr({
        cagr,
        years: Math.max(1, points.length - 1),
        latest: last?.value ?? null,
        kind,
      }),
    [cagr, points.length, last, kind],
  );

  if (!chart) return <p className="vx-empty">Not enough years for {title}.</p>;

  const x0 = chart.padL + chart.gap + chart.bw / 2;
  const x1 =
    chart.padL + chart.gap + (points.length - 1) * (chart.bw + chart.gap) + chart.bw / 2;
  const y0 = chart.yOf(first.value);
  const y1 = chart.yOf(last.value);
  const barClass = kind === "revenue" ? "vx-earn-bar--rev" : "vx-earn-bar--earn";

  return (
    <div className="napkin-alpha-card napkin-alpha-card--earn">
      <div className="vx-earn-head">
        <div>
          <h3 className="vx-earn-title">{title}</h3>
          <p className="vx-earn-sub">Annual · ₹ Cr</p>
          <div className="vx-earn-legend">
            <span className={`vx-earn-leg ${kind === "revenue" ? "vx-earn-leg--rev" : "vx-earn-leg--earn"}`}>
              Latest ₹{fmtCr(last.value)} Cr
            </span>
            {cagr != null ? (
              <span className="vx-earn-leg">
                CAGR {cagr >= 0 ? "" : "−"}
                {Math.abs(cagr).toFixed(0)}%
              </span>
            ) : null}
          </div>
          {obs ? (
            <p
              className={`vx-earn-grade vx-earn-grade--${obs.grade.toLowerCase()}`}
              title={obs.summary}
            >
              <strong>{obs.grade}</strong>
              <span>
                · score {obs.score.toFixed(1)}/10 · {obs.summary}
              </span>
            </p>
          ) : null}
        </div>
        <span className="vx-earn-period">{period}</span>
      </div>

      <div className="vx-earn-body">
        <svg
          className="vx-earn-svg"
          viewBox={`0 0 ${chart.W} ${chart.H}`}
          width="100%"
          role="img"
          aria-label={title}
        >
          {chart.ticks.map((v) => {
            const y = chart.yOf(v);
            return (
              <g key={v}>
                <line
                  x1={chart.padL}
                  y1={y}
                  x2={chart.W - chart.padR}
                  y2={y}
                  className="vx-earn-guide"
                />
                <text x={chart.padL - 6} y={y + 3} textAnchor="end" className="vx-earn-axis">
                  {fmtCr(v)}
                </text>
              </g>
            );
          })}
          {cagr != null ? (
            <g className="napkin-alpha-cagr-line">
              <line x1={x0} y1={y0} x2={x1} y2={y1} />
              <polygon
                points={`${x1},${y1} ${x1 - 7},${y1 + (y1 <= y0 ? 5 : -5)} ${x1 - 2},${y1 + (y1 <= y0 ? 5 : -5)}`}
              />
            </g>
          ) : null}
          {points.map((p, i) => {
            const x = chart.padL + chart.gap + i * (chart.bw + chart.gap);
            const y = chart.yOf(p.value);
            const h = Math.max(2, chart.padT + chart.plotH - y);
            const lastBar = i === points.length - 1;
            return (
              <g key={p.label}>
                <rect
                  x={x}
                  y={y}
                  width={chart.bw}
                  height={h}
                  rx={3}
                  className={lastBar ? "vx-earn-bar--earn" : barClass}
                  opacity={lastBar ? 1 : 0.85}
                >
                  <title>{`${p.label}: ₹${fmtCr(p.value)} Cr`}</title>
                </rect>
                <text x={x + chart.bw / 2} y={y - 5} textAnchor="middle" className="vx-earn-axis">
                  {fmtCr(p.value)}
                </text>
                <text
                  x={x + chart.bw / 2}
                  y={chart.padT + chart.plotH + 14}
                  textAnchor="middle"
                  className="vx-earn-axis"
                >
                  {p.label}
                </text>
              </g>
            );
          })}
        </svg>

        <aside className="vx-earn-metrics">
          <span className="vx-label vx-label--title">Observation</span>
          <div className="vx-earn-metric">
            <span>CAGR</span>
            <strong className={cagr != null && cagr >= 0 ? "pos-t" : "neg"}>
              {cagr == null
                ? "—"
                : `${cagr >= 0 ? "+" : ""}${cagr.toFixed(0)}%`}
            </strong>
          </div>
          <div className="vx-earn-metric">
            <span>Last YoY</span>
            <strong className={lastYoY != null && lastYoY >= 0 ? "pos-t" : "neg"}>
              {lastYoY == null
                ? "—"
                : `${lastYoY >= 0 ? "+" : ""}${lastYoY.toFixed(0)}%`}
            </strong>
          </div>
          <div className="vx-earn-metric">
            <span>Latest</span>
            <strong>₹{fmtCr(last.value)} Cr</strong>
          </div>
          <div className="vx-earn-metric">
            <span>Years</span>
            <strong>{points.length}</strong>
          </div>
          {multiple != null ? (
            <div className="vx-earn-metric">
              <span>Multiple</span>
              <strong>{multiple.toFixed(1)}×</strong>
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

/** Revenue Growth + PAT Growth as separate earn-style cards with grades. */
export function NapkinFinPerformance({
  annuals,
}: {
  annuals?: NapkinAnnualPoint[] | null;
}) {
  const series = useMemo(() => {
    const rows = (annuals ?? [])
      .map((a) => ({
        year: a.year,
        label: indianFyLabel(a.year) ?? a.year,
        revenue: toCr(a.revenue),
        pat: toCr(a.net_income),
      }))
      .filter((r) => r.revenue != null || r.pat != null);
    const last = rows.slice(-5);
    const rev = last
      .filter((r) => r.revenue != null && r.revenue > 0)
      .map((r) => ({ label: `${r.label}a`, value: r.revenue! }));
    const pat = last
      .filter((r) => r.pat != null)
      .map((r) => ({ label: `${r.label}a`, value: r.pat! }));
    const revCagr =
      rev.length >= 2
        ? cagrPct(rev[0]!.value, rev[rev.length - 1]!.value, rev.length - 1)
        : null;
    const patPos = pat.filter((p) => p.value > 0);
    const patCagr =
      patPos.length >= 2
        ? cagrPct(patPos[0]!.value, patPos[patPos.length - 1]!.value, patPos.length - 1)
        : null;
    return { rev, pat, revCagr, patCagr };
  }, [annuals]);

  if (series.rev.length < 2 && series.pat.length < 2) {
    return (
      <div className="napkin-alpha-card napkin-alpha-card--earn">
        <h3 className="vx-earn-title">Financial Performance</h3>
        <p className="vx-empty">Need at least two annual years of revenue or PAT.</p>
      </div>
    );
  }

  return (
    <>
      {series.rev.length >= 2 ? (
        <GrowthBars
          title="Revenue Growth"
          period="Annual"
          kind="revenue"
          points={series.rev}
          cagr={series.revCagr}
        />
      ) : null}
      {series.pat.length >= 2 ? (
        <GrowthBars
          title="PAT Growth"
          period="Annual"
          kind="pat"
          points={series.pat}
          cagr={series.patCagr}
        />
      ) : null}
    </>
  );
}
