"use client";

import { useMemo, useState } from "react";
import {
  type EarnAnnualSeries,
  yoyFromAnnual,
} from "@/lib/earn-annual";
import { observeYoyGrowth, type ChartObservation } from "@/lib/napkin/chart-grade";
import {
  profitYoyPct,
  yoyPct,
  type PanelYoY,
  type QuarterPanel,
} from "@/lib/quarter-panel";

type EarnPeriod = "quarterly" | "annual";

type GlanceSeries = {
  title: string;
  unit: "cr" | "eps";
  kind: "revenue" | "profit";
  labels: string[];
  values: Array<number | null>;
  yoy: number | null;
  /** YoY lag in periods (4 for quarters, 1 for annual). */
  lag: number;
  period: EarnPeriod;
};

function shortPeriodLabel(raw: string): string {
  const m = raw.match(/^([A-Za-z]{3})\s+(\d{4})$/);
  if (m) return `${m[1]} ${m[2]!.slice(2)}`;
  const fy = raw.match(/^FY\s*(\d{2,4})$/i);
  if (fy) {
    const y = fy[1]!;
    return `FY${y.length === 4 ? y.slice(2) : y}`;
  }
  if (/^\d{4}$/.test(raw)) return raw.slice(2);
  return raw;
}

function fmtAxis(v: number, unit: "cr" | "eps"): string {
  if (unit === "eps") {
    if (Math.abs(v) >= 10) return v.toFixed(0);
    if (Math.abs(v) >= 1) return v.toFixed(1);
    return v.toFixed(2);
  }
  const a = Math.abs(v);
  if (a >= 1000) {
    const k = v / 1000;
    return `${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(0);
  return v.toFixed(a >= 1 ? 1 : 2);
}

function fmtValue(v: number, unit: "cr" | "eps"): string {
  if (unit === "eps") {
    return `₹${v.toLocaleString("en-IN", {
      minimumFractionDigits: v >= 10 ? 0 : 2,
      maximumFractionDigits: 2,
    })}`;
  }
  const abs = Math.abs(v);
  const body =
    abs >= 100
      ? v.toLocaleString("en-IN", { maximumFractionDigits: 0 })
      : v.toLocaleString("en-IN", { maximumFractionDigits: 1 });
  return `₹${body} Cr`;
}

function fmtYoy(yoy: number | null): string | null {
  if (yoy == null || !Number.isFinite(yoy)) return null;
  const sign = yoy > 0 ? "+" : "";
  return `${sign}${yoy.toFixed(1)}%`;
}

function yoyTone(cur: number | null, prior: number | null, profitStyle: boolean): "up" | "down" | "base" {
  if (cur == null || prior == null) return "base";
  const pct = profitStyle ? profitYoyPct(cur, prior) : yoyPct(cur, prior);
  if (pct == null) return "base";
  if (pct > 0) return "up";
  if (pct < 0) return "down";
  return "base";
}

function rowOf(panel: QuarterPanel, label: string): Array<number | null> {
  return panel.rows.find((r) => r.label === label)?.values ?? [];
}

function seriesYoy(
  values: Array<number | null>,
  lag: number,
  profitStyle: boolean,
): number | null {
  const i = values.length - 1;
  if (i < lag) return null;
  const cur = values[i] ?? null;
  const prior = values[i - lag] ?? null;
  return profitStyle ? profitYoyPct(cur, prior) : yoyPct(cur, prior);
}

function buildQuarterly(
  panel: QuarterPanel,
  yoy: PanelYoY | null,
): GlanceSeries[] {
  const labels = panel.labels.map(shortPeriodLabel);
  const sales = rowOf(panel, "Sales");
  const op = rowOf(panel, "Operating Profit");
  const np = rowOf(panel, "Net Profit");
  const eps = rowOf(panel, "EPS in Rs");
  const lag = 4;
  const period = "quarterly" as const;
  return [
    {
      title: "Revenue",
      unit: "cr",
      kind: "revenue",
      labels,
      values: sales,
      yoy: yoy?.sales_yoy ?? seriesYoy(sales, lag, false),
      lag,
      period,
    },
    {
      title: "Operating profit",
      unit: "cr",
      kind: "profit",
      labels,
      values: op,
      yoy: yoy?.ebidt_yoy ?? seriesYoy(op, lag, true),
      lag,
      period,
    },
    {
      title: "Net profit",
      unit: "cr",
      kind: "profit",
      labels,
      values: np,
      yoy: yoy?.np_yoy ?? seriesYoy(np, lag, true),
      lag,
      period,
    },
    {
      title: "EPS",
      unit: "eps",
      kind: "profit",
      labels,
      values: eps,
      yoy: yoy?.eps_yoy ?? seriesYoy(eps, lag, true),
      lag,
      period,
    },
  ];
}

function buildAnnual(annual: EarnAnnualSeries): GlanceSeries[] {
  const labels = annual.labels.map(shortPeriodLabel);
  const yoy = yoyFromAnnual(annual);
  const eps = annual.eps ?? [];
  const period = "annual" as const;
  return [
    {
      title: "Revenue",
      unit: "cr",
      kind: "revenue",
      labels,
      values: annual.sales,
      yoy: yoy?.sales_yoy ?? null,
      lag: 1,
      period,
    },
    {
      title: "Operating profit",
      unit: "cr",
      kind: "profit",
      labels,
      values: annual.ebit,
      yoy: yoy?.ebidt_yoy ?? null,
      lag: 1,
      period,
    },
    {
      title: "Net profit",
      unit: "cr",
      kind: "profit",
      labels,
      values: annual.np,
      yoy: yoy?.np_yoy ?? null,
      lag: 1,
      period,
    },
    {
      title: "EPS",
      unit: "eps",
      kind: "profit",
      labels,
      values: eps,
      yoy: yoy?.eps_yoy ?? null,
      lag: 1,
      period,
    },
  ];
}

function GlanceCard({ series }: { series: GlanceSeries }) {
  const lastI = series.values.length - 1;
  const last = series.values[lastI] ?? null;
  const obs: ChartObservation | null = useMemo(
    () =>
      observeYoyGrowth({
        yoy: series.yoy,
        latest: last,
        kind: series.kind,
        period: series.period,
      }),
    [series.yoy, series.kind, series.period, last],
  );

  const chart = useMemo(() => {
    const vals = series.values;
    const nums = vals.filter((v): v is number => v != null && Number.isFinite(v));
    if (!nums.length) return null;
    const W = 320;
    const H = 168;
    const padL = 36;
    const padR = 8;
    const padT = 14;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const minV = Math.min(0, ...nums);
    const maxV = Math.max(0, ...nums);
    const span = Math.max(maxV - minV, series.unit === "eps" ? 1 : 5);
    const yTop = maxV <= 0 ? 0 : maxV + span * 0.08;
    const yBot = minV >= 0 ? 0 : minV - span * 0.08;
    const range = Math.max(yTop - yBot, 1e-9);
    const n = vals.length;
    const gap = 4;
    const bw = Math.max(8, (plotW - gap * (n + 1)) / n);
    const yOf = (v: number) => padT + plotH * (1 - (v - yBot) / range);
    const zeroY = yOf(0);
    const ticks: number[] = [];
    const nice =
      range <= 5
        ? 1
        : range <= 20
          ? 5
          : range <= 100
            ? 20
            : range <= 500
              ? 100
              : range <= 2000
                ? 250
                : range <= 10000
                  ? 1000
                  : 2500;
    for (let v = Math.ceil(yBot / nice) * nice; v <= yTop + nice * 0.01; v += nice) {
      ticks.push(Math.round(v * 1000) / 1000);
    }
    if (!ticks.includes(0) && yBot < 0 && yTop > 0) ticks.push(0);
    ticks.sort((a, b) => a - b);
    return { W, H, padL, padT, plotH, bw, gap, yOf, zeroY, ticks, yTop, yBot };
  }, [series]);

  if (!chart) {
    return (
      <article className="napkin-glance-card">
        <header className="napkin-glance-card-head">
          <h4>{series.title}</h4>
        </header>
        <p className="napkin-glance-empty">No data</p>
      </article>
    );
  }

  const lastLabel = series.labels[lastI] ?? "";
  const yoyLabel = fmtYoy(series.yoy);
  const yoyClass =
    series.yoy == null ? "" : series.yoy > 0 ? "is-up" : series.yoy < 0 ? "is-down" : "";
  const profitStyle = series.kind === "profit";
  const xLabelEvery = Math.max(1, Math.ceil(series.labels.length / 4));

  return (
    <article className="napkin-glance-card">
      <header className="napkin-glance-card-head">
        <div className="napkin-glance-card-titles">
          <h4>{series.title}</h4>
          {obs ? (
            <p
              className={`vx-earn-grade napkin-glance-verdict vx-earn-grade--${obs.grade.toLowerCase()}`}
              title={obs.summary}
            >
              <strong>{obs.grade}</strong>
              <span>
                · {obs.score.toFixed(1)}/10 · {obs.summary}
              </span>
            </p>
          ) : null}
        </div>
        {last != null ? (
          <p className="napkin-glance-latest">
            <span className="napkin-glance-when">{lastLabel}</span>
            <span className="napkin-glance-amt">{fmtValue(last, series.unit)}</span>
            {yoyLabel ? (
              <span className={`napkin-glance-yoy ${yoyClass}`}>
                ({yoyLabel})
              </span>
            ) : null}
          </p>
        ) : null}
      </header>
      <svg
        className="napkin-glance-svg"
        viewBox={`0 0 ${chart.W} ${chart.H}`}
        role="img"
        aria-label={`${series.title} trend`}
      >
        {chart.ticks.map((t) => {
          const y = chart.yOf(t);
          return (
            <g key={`t-${t}`}>
              <line
                x1={chart.padL}
                x2={chart.W - 8}
                y1={y}
                y2={y}
                className="napkin-glance-guide"
              />
              <text x={chart.padL - 6} y={y + 3} textAnchor="end" className="napkin-glance-axis">
                {fmtAxis(t, series.unit)}
              </text>
            </g>
          );
        })}
        {series.values.map((v, i) => {
          if (v == null || !Number.isFinite(v)) return null;
          const x = chart.padL + chart.gap + i * (chart.bw + chart.gap);
          const y = chart.yOf(v);
          const top = Math.min(y, chart.zeroY);
          const h = Math.max(1.5, Math.abs(chart.zeroY - y));
          const prior = i >= series.lag ? series.values[i - series.lag] ?? null : null;
          const tone =
            i === 0 ? "base" : yoyTone(v, prior, profitStyle);
          const showX = i === 0 || i === lastI || i % xLabelEvery === 0;
          return (
            <g key={`b-${i}`}>
              <rect
                x={x}
                y={top}
                width={chart.bw}
                height={h}
                rx={2}
                className={`napkin-glance-bar napkin-glance-bar--${tone}`}
              />
              {showX ? (
                <text
                  x={x + chart.bw / 2}
                  y={chart.H - 8}
                  textAnchor="middle"
                  className="napkin-glance-xlabel"
                >
                  {series.labels[i]}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </article>
  );
}

export function NapkinResultsGlance({
  panel,
  yoy,
  annual,
  loading,
  error,
}: {
  panel: QuarterPanel | null;
  yoy: PanelYoY | null;
  annual: EarnAnnualSeries | null;
  loading?: boolean;
  error?: string | null;
}) {
  const hasQ = !!(panel?.labels?.length);
  const hasA = !!(annual?.labels?.length && annual.labels.length >= 2);
  const [period, setPeriod] = useState<EarnPeriod>("quarterly");
  const active: EarnPeriod =
    period === "annual" && hasA ? "annual" : hasQ ? "quarterly" : hasA ? "annual" : "quarterly";

  const cards = useMemo(() => {
    if (active === "annual" && annual) return buildAnnual(annual);
    if (panel) return buildQuarterly(panel, yoy);
    return [];
  }, [active, annual, panel, yoy]);

  if (loading && !hasQ && !hasA) {
    return (
      <section className="napkin-glance">
        <header className="napkin-glance-head">
          <h3 className="napkin-glance-title">Results at a glance</h3>
        </header>
        <p className="napkin-glance-msg">Loading results…</p>
      </section>
    );
  }

  if (!hasQ && !hasA) {
    return error ? (
      <section className="napkin-glance">
        <header className="napkin-glance-head">
          <h3 className="napkin-glance-title">Results at a glance</h3>
        </header>
        <p className="napkin-glance-msg napkin-glance-msg--err">{error}</p>
      </section>
    ) : null;
  }

  return (
    <section className="napkin-glance">
      <header className="napkin-glance-head">
        <div className="napkin-glance-titles">
          <h3 className="napkin-glance-title">Results at a glance</h3>
          <p className="napkin-glance-legend">
            Green: up on a year earlier · red: down
          </p>
        </div>
        <div className="napkin-glance-toggle" role="group" aria-label="Period">
          <button
            type="button"
            className={`napkin-glance-period${active === "quarterly" ? " on" : ""}`}
            disabled={!hasQ}
            onClick={() => setPeriod("quarterly")}
          >
            Quarterly
          </button>
          <button
            type="button"
            className={`napkin-glance-period${active === "annual" ? " on" : ""}`}
            disabled={!hasA}
            onClick={() => setPeriod("annual")}
          >
            Annual
          </button>
        </div>
      </header>
      <div className="napkin-glance-grid">
        {cards.map((s) => (
          <GlanceCard key={`${active}-${s.title}`} series={s} />
        ))}
      </div>
    </section>
  );
}
