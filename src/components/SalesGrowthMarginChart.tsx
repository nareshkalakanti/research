"use client";

import { useMemo } from "react";
import { fmtInrCr, fmtYoY, toFyLabel } from "@/components/RevenueEarningsChart";
import {
  OPERATING_METRICS_MIN_SALES_YOY,
  opmPctSeries,
  operatingMetricsVerdict,
} from "@/lib/opm-math";
import type { PanelYoY, QuarterPanel } from "@/lib/quarter-panel";

/** Quarterly Sales (₹ Cr) vs OPM % with an Operating Metrics verdict (Napkin). */
export function SalesGrowthMarginChart({
  panel,
  yoy,
  name,
  ticker,
  market,
  loading,
  error,
  warning,
  compact,
}: {
  compact?: boolean;
  warning?: string | null;
  panel: QuarterPanel | null;
  yoy: PanelYoY | null;
  name: string;
  ticker: string;
  market?: string | null;
  loading?: boolean;
  error?: string | null;
}) {
  const sales = useMemo(
    () => panel?.rows.find((r) => r.label === "Sales")?.values ?? [],
    [panel],
  );
  const ebit = useMemo(
    () => panel?.rows.find((r) => r.label === "Operating Profit")?.values ?? [],
    [panel],
  );
  const opmRow = useMemo(
    () => panel?.rows.find((r) => r.label === "OPM %")?.values ?? null,
    [panel],
  );
  const opm = useMemo(
    () => (opmRow && opmRow.some((v) => v != null) ? opmRow : opmPctSeries(sales, ebit)),
    [opmRow, sales, ebit],
  );

  const verdict = useMemo(
    () =>
      panel?.labels?.length
        ? operatingMetricsVerdict(sales, ebit, yoy?.sales_yoy ?? null)
        : null,
    [panel, sales, ebit, yoy],
  );

  const chart = useMemo(() => {
    if (!panel?.labels.length) return null;
    const n = panel.labels.length;
    const salesVals = sales.filter((v): v is number => v != null && Number.isFinite(v));
    const opmVals = opm.filter((v): v is number => v != null && Number.isFinite(v));
    if (!salesVals.length || !opmVals.length) return null;

    const sLo = Math.min(0, ...salesVals);
    const sHi = Math.max(...salesVals);
    const sSpan = sHi - sLo || 1;
    const oLo = Math.min(...opmVals);
    const oHi = Math.max(...opmVals);
    const oPad = Math.max(0.5, (oHi - oLo) * 0.15 || 1);
    const oMin = oLo - oPad;
    const oMax = oHi + oPad;
    const oSpan = oMax - oMin || 1;

    const w = compact ? 520 : 640;
    const h = compact ? 170 : 280;
    const padL = 52;
    const padR = 44;
    const padT = 16;
    const padB = compact ? 30 : 36;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;
    const groupW = innerW / n;
    const barW = Math.min(32, groupW * 0.45);
    const ySales = (v: number) => padT + innerH - ((v - sLo) / sSpan) * innerH;
    const yOpm = (v: number) => padT + innerH - ((v - oMin) / oSpan) * innerH;
    const zeroY = ySales(0);

    const bars: Array<{ x: number; y: number; bh: number }> = [];
    const points: Array<{ x: number; y: number; v: number }> = [];
    for (let i = 0; i < n; i += 1) {
      const cx = padL + i * groupW + groupW / 2;
      const rv = sales[i];
      if (rv != null && Number.isFinite(rv)) {
        const y = ySales(Math.max(rv, 0));
        const y2 = ySales(Math.min(rv, 0));
        bars.push({ x: cx - barW / 2, y, bh: Math.max(1, y2 - y) });
      }
      const ov = opm[i];
      if (ov != null && Number.isFinite(ov)) {
        points.push({ x: cx, y: yOpm(ov), v: ov });
      }
    }

    const path =
      points.length > 1
        ? points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")
        : "";

    const salesTicks = [sLo, (sLo + sHi) / 2, sHi].map((v) => Math.round(v * 10) / 10);
    const opmTicks = [oMin, (oMin + oMax) / 2, oMax].map((v) => Math.round(v * 10) / 10);

    return {
      w,
      h,
      padL,
      padR,
      labels: panel.labels.map(toFyLabel),
      bars,
      points,
      path,
      salesTicks,
      opmTicks,
      ySales,
      yOpm,
      zeroY,
      groupW,
      barW,
      sales,
      opm,
      lastI: n - 1,
    };
  }, [panel, sales, opm, compact]);

  if (loading) {
    return <p className="vx-empty">Loading quarters for {ticker}…</p>;
  }
  if (error) {
    return <p className="vx-msg vx-msg--err">{error}</p>;
  }
  if (!chart) {
    return <p className="vx-empty">No sales / OPM series for {ticker}.</p>;
  }

  const lastSales = chart.sales[chart.lastI];
  const lastOpm = chart.opm[chart.lastI];
  const mkt = (market || "").trim();
  const gradeCls = verdict ? verdict.grade.toLowerCase() : "incomplete";

  return (
    <>
      <div className="vx-earn-head">
        <div>
          <h3 className="vx-earn-title">Sales Growth vs. Margin Consistency</h3>
          <p className="vx-earn-sub">
            {name} ({ticker}
            {mkt ? `.${mkt}` : ""})
          </p>
          {warning ? <p className="vx-earn-warn">⚠ {warning}</p> : null}
          <div className="vx-earn-legend">
            <span className="vx-earn-leg vx-earn-leg--rev">Sales {fmtInrCr(lastSales)}</span>
            <span className="vx-earn-leg vx-earn-leg--opm">
              OPM {lastOpm == null ? "—" : `${lastOpm.toFixed(1)}%`}
            </span>
          </div>
          {verdict ? (
            <p
              className={`vx-earn-grade vx-earn-grade--${gradeCls}`}
              title={verdict.summary}
            >
              <strong>{verdict.grade}</strong>
              <span> · {verdict.summary}</span>
            </p>
          ) : null}
        </div>
        <span className="vx-earn-period">Quarterly</span>
      </div>

      <div className="vx-earn-body">
        <svg
          className="vx-earn-svg"
          viewBox={`0 0 ${chart.w} ${chart.h}`}
          width="100%"
          role="img"
          aria-label={`Quarterly sales and operating margin for ${ticker}`}
        >
          {chart.salesTicks.map((t) => (
            <g key={`s-${t}`}>
              <line
                className="vx-earn-guide"
                x1={chart.padL}
                x2={chart.w - chart.padR}
                y1={chart.ySales(t)}
                y2={chart.ySales(t)}
              />
              <text className="vx-earn-axis" x={chart.padL - 6} y={chart.ySales(t) + 3} textAnchor="end">
                {fmtInrCr(t)}
              </text>
            </g>
          ))}
          {chart.opmTicks.map((t) => (
            <text
              key={`o-${t}`}
              className="vx-earn-axis vx-earn-axis--opm"
              x={chart.w - chart.padR + 6}
              y={chart.yOpm(t) + 3}
              textAnchor="start"
            >
              {`${t.toFixed(1)}%`}
            </text>
          ))}
          <line
            className="vx-earn-guide"
            x1={chart.padL}
            x2={chart.w - chart.padR}
            y1={chart.zeroY}
            y2={chart.zeroY}
          />
          {chart.bars.map((b, i) => (
            <rect
              key={i}
              className="vx-earn-bar--rev"
              x={b.x}
              y={b.y}
              width={chart.barW}
              height={b.bh}
              rx="3"
            />
          ))}
          {chart.path ? <path className="vx-earn-opm-line" d={chart.path} fill="none" /> : null}
          {chart.points.map((p, i) => (
            <circle key={i} className="vx-earn-opm-dot" cx={p.x} cy={p.y} r="3.5" />
          ))}
          {chart.labels.map((lab, i) => (
            <text
              key={lab + i}
              className="vx-earn-axis"
              x={chart.padL + i * chart.groupW + chart.groupW / 2}
              y={chart.h - 10}
              textAnchor="middle"
            >
              {lab}
            </text>
          ))}
        </svg>

        <aside className="vx-earn-metrics">
          <span className="vx-label vx-label--title">Latest ({chart.labels[chart.lastI]})</span>
          <div className="vx-earn-metric">
            <span>Sales YoY</span>
            <strong className={(yoy?.sales_yoy ?? 0) >= 0 ? "pos-t" : "neg"}>{fmtYoY(yoy?.sales_yoy)}</strong>
          </div>
          <div className="vx-earn-metric">
            <span>OPM</span>
            <strong>{lastOpm == null ? "—" : `${lastOpm.toFixed(1)}%`}</strong>
          </div>
          <div className="vx-earn-metric">
            <span>Margin</span>
            <strong>{verdict?.consistency ?? "—"}</strong>
          </div>
          <div className="vx-earn-metric">
            <span>OPM range</span>
            <strong>
              {verdict?.opm_range_pp == null ? "—" : `${verdict.opm_range_pp.toFixed(1)} pp`}
            </strong>
          </div>
          <div className="vx-earn-metric vx-earn-metric--note">
            <span>
              Pass: Stable OPM (≤2.5pp) · Sales YoY ≥{OPERATING_METRICS_MIN_SALES_YOY}%
            </span>
          </div>
        </aside>
      </div>
    </>
  );
}
