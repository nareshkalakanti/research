"use client";

import { useEffect, useMemo, useState } from "react";
import {
  rotationRangeDays,
  rotationWindowStart,
  sessionSpanReturnPct,
  tradingSessionsForRange,
} from "@/lib/sector-rotation-series";

type Pt = { date: string; close: number };
type RangeKey = "Daily" | "Weekly" | "1M" | "6M" | "1Y" | "5Y";
type CardKey = "1M" | "3M" | "6M" | "1Y";

const CHART_RANGES: RangeKey[] = ["Daily", "Weekly", "1M", "6M", "1Y", "5Y"];
const CARD_RANGES: CardKey[] = ["1M", "3M", "6M", "1Y"];
const RANGE_LABEL: Record<RangeKey, string> = {
  Daily: "Daily",
  Weekly: "Weekly",
  "1M": "1M",
  "6M": "6M",
  "1Y": "1Y",
  "5Y": "5Y",
};

function fmtPct(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(1)}%`;
}

function fmtAxisPx(n: number): string {
  const digits = n >= 1000 ? 0 : n >= 100 ? 0 : 1;
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: digits })}`;
}

/** Compact axis date so labels fit inside the plot. */
function fmtAxisDate(iso: string): string {
  const d = (iso || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const m = months[Number(d.slice(5, 7)) - 1] ?? d.slice(5, 7);
  return `${Number(d.slice(8, 10))} ${m}`;
}

function idxOnOrBefore(points: Pt[], date: string): number {
  let lo = 0;
  let hi = points.length - 1;
  let hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const d = points[mid]!.date;
    if (d <= date) {
      hit = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return hit;
}

/** Close→close % over a rotation-style window ending at the last bar. */
function windowRetPct(points: Pt[], range: string): number | null {
  if (points.length < 2) return null;
  const sessions = tradingSessionsForRange(range);
  if (sessions != null) {
    const pct = sessionSpanReturnPct(
      points.map((p) => ({ date: p.date, value: p.close })),
      sessions,
    );
    return pct == null ? null : Math.round(pct * 10) / 10;
  }
  const tip = points[points.length - 1]!;
  const start = rotationWindowStart(tip.date, range);
  let i = idxOnOrBefore(points, start);
  if (i < 0) i = 0;
  if (points[i]!.date < start && i + 1 < points.length) i += 1;
  const base = points[i]!;
  if (!(base.close > 0) || tip.date <= base.date) return null;
  const need = rotationRangeDays(range) * 0.55;
  const span =
    (Date.parse(`${tip.date}T12:00:00Z`) - Date.parse(`${base.date}T12:00:00Z`)) /
    (24 * 3600 * 1000);
  if (!(span >= need)) return null;
  return Math.round((tip.close / base.close - 1) * 1000) / 10;
}

function rollingMean(closes: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length < period) return out;
  let sum = 0;
  for (let i = 0; i < closes.length; i += 1) {
    sum += closes[i]!;
    if (i >= period) sum -= closes[i - period]!;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Exponential moving average, seeded with the simple average of the first `period` closes. */
function ema(closes: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length < period) return out;
  const k = 2 / (period + 1);
  let e = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = e;
  for (let i = period; i < closes.length; i += 1) {
    e = closes[i]! * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

const EMA_WEEKS = 30;

function fmtTipDate(iso: string): string {
  const d = (iso || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${fmtAxisDate(d)} ${d.slice(0, 4)}` : d;
}

function fmtTipPx(n: number): string {
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: n >= 100 ? 0 : 2, minimumFractionDigits: 0 })}`;
}

/** Monday-keyed weekly closes (last daily close in each week). */
function toWeeklyCloses(points: Pt[]): Pt[] {
  if (points.length < 2) return points;
  const map = new Map<string, Pt>();
  for (const p of points) {
    const d = new Date(`${p.date}T12:00:00Z`);
    if (!Number.isFinite(d.getTime())) continue;
    const day = d.getUTCDay(); // 0 Sun … 6 Sat
    const sinceMon = day === 0 ? 6 : day - 1;
    d.setUTCDate(d.getUTCDate() - sinceMon);
    const key = d.toISOString().slice(0, 10);
    map.set(key, { date: p.date, close: p.close });
  }
  return [...map.values()];
}

/** Build the series actually drawn for a range (enough bars for MAs to read). */
function plotSeriesForRange(points: Pt[], range: RangeKey): Pt[] {
  if (points.length < 2) return points;
  if (range === "Daily") {
    // ~1Y of daily bars — MA50 solid, MA200 mostly filled.
    return points.slice(-Math.min(points.length, 252));
  }
  if (range === "Weekly") {
    // Weekly aggregation over full history (up to ~5Y of weeks).
    const weekly = toWeeklyCloses(points);
    return weekly.slice(-Math.min(weekly.length, 260));
  }
  const tip = points[points.length - 1]!.date;
  const start = rotationWindowStart(tip, range);
  let i = idxOnOrBefore(points, start);
  if (i < 0) i = 0;
  if (points[i]!.date < start && i + 1 < points.length) i += 1;
  return points.slice(i);
}

/** Header %: session chips for Daily/Weekly; else first→last of plot window. */
function periodChangePct(full: Pt[], range: RangeKey): number | null {
  if (range === "Daily") return windowRetPct(full, "1D");
  if (range === "Weekly") return windowRetPct(full, "1W");
  return windowRetPct(full, range);
}

function downsampleIndexed(n: number, maxPts: number): number[] {
  if (n <= maxPts) return Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  const step = (n - 1) / (maxPts - 1);
  for (let i = 0; i < maxPts; i += 1) out.push(Math.round(i * step));
  return out;
}

function pathLine(
  values: Array<number | null>,
  lo: number,
  span: number,
  w: number,
  h: number,
  padL: number,
  padR: number,
  padT: number,
  padB: number,
): string {
  const n = values.length;
  if (n < 2) return "";
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  let d = "";
  let penUp = true;
  for (let i = 0; i < n; i += 1) {
    const v = values[i];
    if (v == null || !Number.isFinite(v)) {
      penUp = true;
      continue;
    }
    const x = padL + (i / (n - 1)) * innerW;
    const y = padT + innerH - ((v - lo) / span) * innerH;
    d += `${penUp ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    penUp = false;
  }
  return d;
}

/** Closed area under the close line (for soft fill). */
function pathArea(
  values: number[],
  lo: number,
  span: number,
  w: number,
  h: number,
  padL: number,
  padR: number,
  padT: number,
  padB: number,
): string {
  const n = values.length;
  if (n < 2) return "";
  const line = pathLine(values, lo, span, w, h, padL, padR, padT, padB);
  if (!line) return "";
  const innerW = w - padL - padR;
  const baseY = padT + (h - padT - padB);
  const x0 = padL;
  const x1 = padL + innerW;
  return `${line} L${x1.toFixed(1)} ${baseY.toFixed(1)} L${x0.toFixed(1)} ${baseY.toFixed(1)} Z`;
}

/**
 * Napkin price chart under the hero: period toggle, change %, line, MAs, return cards.
 */
export function NapkinPeriodChart({
  ticker,
  market,
}: {
  ticker: string;
  market?: string | null;
}) {
  const [series, setSeries] = useState<Pt[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [range, setRange] = useState<RangeKey>("Weekly");
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    const t = ticker.trim().toUpperCase();
    if (!t) {
      setSeries(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const q = new URLSearchParams({ ticker: t, series: "1" });
    if (market?.trim()) q.set("market", market.trim());
    void fetch(`/api/quote-tape?${q}`, { signal: AbortSignal.timeout(60_000) })
      .then((r) => r.json())
      .then((j: { ok?: boolean; tape?: { series?: Pt[] } }) => {
        if (!live) return;
        setSeries(j.ok && Array.isArray(j.tape?.series) ? j.tape!.series! : null);
      })
      .catch(() => {
        if (live) setSeries(null);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [ticker, market]);

  const cards = useMemo(() => {
    const pts = series ?? [];
    return CARD_RANGES.map((k) => ({ key: k, pct: windowRetPct(pts, k) }));
  }, [series]);

  const periodPct = useMemo(
    () => (series ? periodChangePct(series, range) : null),
    [series, range],
  );

  const chart = useMemo(() => {
    if (!series || series.length < 2) return null;
    // Warm MAs on the full daily (or weekly) series, then window for display.
    const base =
      range === "Weekly" ? toWeeklyCloses(series) : series;
    if (base.length < 2) return null;
    const closes = base.map((p) => p.close);
    const showMa = range === "Daily";
    const ma50Full = showMa ? rollingMean(closes, 50) : closes.map(() => null);
    const ma200Full = showMa ? rollingMean(closes, 200) : closes.map(() => null);
    // Weekly: 30-week EMA, warmed on all weeks before the plotted window.
    const emaFull = range === "Weekly" ? ema(closes, EMA_WEEKS) : closes.map(() => null);
    const plotted = plotSeriesForRange(series, range);
    // Align MA slices to the plotted window inside `base`.
    let startIdx = Math.max(0, base.length - plotted.length);
    if (range !== "Daily" && range !== "Weekly") {
      const tipDate = plotted[0]?.date;
      if (tipDate) {
        const hit = base.findIndex((p) => p.date >= tipDate);
        if (hit >= 0) startIdx = hit;
      }
    }

    const rawClose = base.slice(startIdx).map((p) => p.close);
    const rawMa50 = ma50Full.slice(startIdx);
    const rawMa200 = ma200Full.slice(startIdx);
    const rawEma = emaFull.slice(startIdx);
    const rawDates = base.slice(startIdx).map((p) => p.date);
    if (rawClose.length < 2) return null;

    // Weekly keeps every week (up to 260) so hover shows each week's close.
    const idx = downsampleIndexed(rawClose.length, range === "Weekly" ? 260 : 140);
    const close = idx.map((i) => rawClose[i]!);
    const ma50 = idx.map((i) => rawMa50[i] ?? null);
    const ma200 = idx.map((i) => rawMa200[i] ?? null);
    const ema30 = idx.map((i) => rawEma[i] ?? null);
    const dates = idx.map((i) => rawDates[i]!);

    const band = [...close, ...ma50, ...ma200, ...ema30].filter(
      (v): v is number => v != null && Number.isFinite(v),
    );
    const lo0 = Math.min(...band);
    const hi0 = Math.max(...band);
    const pad = (hi0 - lo0) * 0.08 || 1;
    const lo = lo0 - pad;
    const hi = hi0 + pad;
    const span = hi - lo || 1;
    // Fixed canvas for every range — width must not jump when toggling Daily/Weekly/…
    const w = 720;
    const h = 188;
    const padL = 32;
    const padR = 16;
    const padT = 10;
    const padB = 26;
    const innerH = h - padT - padB;
    const ticks = [hi0, (lo0 + hi0) / 2, lo0];
    const nLab = Math.min(5, dates.length);
    const xLabs: Array<{ x: number; label: string; anchor: "start" | "middle" | "end" }> = [];
    for (let i = 0; i < nLab; i += 1) {
      const ix = Math.round((i / Math.max(nLab - 1, 1)) * (dates.length - 1));
      const anchor = i === 0 ? "start" : i === nLab - 1 ? "end" : "middle";
      xLabs.push({
        x: padL + (ix / (dates.length - 1)) * (w - padL - padR),
        label: fmtAxisDate(dates[ix]!),
        anchor,
      });
    }
    const plotRet =
      close[0]! > 0
        ? ((close[close.length - 1]! / close[0]! - 1) * 100)
        : null;
    return {
      w,
      h,
      padL,
      padR,
      padT,
      padB,
      path: pathLine(close, lo, span, w, h, padL, padR, padT, padB),
      area: pathArea(close, lo, span, w, h, padL, padR, padT, padB),
      pathMa50: pathLine(ma50, lo, span, w, h, padL, padR, padT, padB),
      pathMa200: pathLine(ma200, lo, span, w, h, padL, padR, padT, padB),
      hasMa50: ma50.some((v) => v != null),
      hasMa200: ma200.some((v) => v != null),
      pathEma: pathLine(ema30, lo, span, w, h, padL, padR, padT, padB),
      hasEma: ema30.some((v) => v != null),
      close,
      ema30,
      dates,
      xAt: (i: number) => padL + (i / (close.length - 1)) * (w - padL - padR),
      yAt: (v: number) => padT + innerH - ((v - lo) / span) * innerH,
      ticks: ticks.map((v) => ({
        v,
        y: padT + innerH - ((v - lo) / span) * innerH,
      })),
      xLabs,
      plotRet,
      maLabel: "day" as const,
    };
  }, [series, range]);

  // Line colour follows the same signed % as the header (not a stuck default green).
  const lineUp =
    periodPct != null
      ? periodPct >= 0
      : chart?.plotRet != null
        ? chart.plotRet >= 0
        : true;
  const periodTone =
    periodPct == null ? "" : periodPct >= 0 ? " napkin-px-chg--up" : " napkin-px-chg--down";

  return (
    <section className="napkin-px-chart" aria-label="Price change over period" aria-busy={loading}>
      <header className="napkin-px-chart-head">
        <div className="napkin-px-chart-change">
          Change over period:{" "}
          <strong className={`napkin-px-chg${periodTone}`}>{loading ? "…" : fmtPct(periodPct)}</strong>
        </div>
        <div className="napkin-px-chart-ranges" role="group" aria-label="Chart period">
          {CHART_RANGES.map((k) => (
            <button
              key={k}
              type="button"
              className={range === k ? "on" : ""}
              aria-pressed={range === k}
              onClick={() => setRange(k)}
            >
              {RANGE_LABEL[k]}
            </button>
          ))}
        </div>
      </header>

      <div className="napkin-px-chart-plot">
        {chart ? (
          <svg
            viewBox={`0 0 ${chart.w} ${chart.h}`}
            width="100%"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label={`Price chart ${range}`}
            className={lineUp ? "napkin-px-svg--up" : "napkin-px-svg--down"}
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              if (!(r.width > 0)) return;
              const sx = ((e.clientX - r.left) / r.width) * chart.w;
              const f = (sx - chart.padL) / (chart.w - chart.padL - chart.padR);
              const n = chart.close.length;
              setHover(Math.max(0, Math.min(n - 1, Math.round(f * (n - 1)))));
            }}
            onMouseLeave={() => setHover(null)}
          >
            <defs>
              <linearGradient
                id={`napkin-px-fill-${lineUp ? "up" : "down"}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
                <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            {chart.ticks.map((t) => (
              <g key={`t-${t.v}`}>
                <line
                  className="napkin-px-guide"
                  x1={chart.padL}
                  x2={chart.w - chart.padR}
                  y1={t.y}
                  y2={t.y}
                />
                <text className="napkin-px-axis" x={chart.padL - 6} y={t.y + 3} textAnchor="end">
                  {fmtAxisPx(t.v)}
                </text>
              </g>
            ))}
            {chart.area ? (
              <path
                className="napkin-px-fill"
                d={chart.area}
                fill={`url(#napkin-px-fill-${lineUp ? "up" : "down"})`}
              />
            ) : null}
            {chart.hasMa200 && chart.pathMa200 ? (
              <path className="napkin-px-ma napkin-px-ma--200" d={chart.pathMa200} fill="none" />
            ) : null}
            {chart.hasMa50 && chart.pathMa50 ? (
              <path className="napkin-px-ma napkin-px-ma--50" d={chart.pathMa50} fill="none" />
            ) : null}
            {chart.hasEma && chart.pathEma ? (
              <path className="napkin-px-ma napkin-px-ma--ema30" d={chart.pathEma} fill="none" />
            ) : null}
            <path className="napkin-px-line" d={chart.path} fill="none" />
            {hover != null && hover < chart.close.length ? (
              <g>
                <line
                  className="napkin-px-hover-line"
                  x1={chart.xAt(hover)}
                  x2={chart.xAt(hover)}
                  y1={chart.padT}
                  y2={chart.h - chart.padB}
                />
                <circle
                  className="napkin-px-hover-dot"
                  cx={chart.xAt(hover)}
                  cy={chart.yAt(chart.close[hover]!)}
                  r={2.5}
                />
              </g>
            ) : null}
            {chart.xLabs.map((x) => (
              <text
                key={`${x.label}-${x.x}-${x.anchor}`}
                className="napkin-px-axis napkin-px-axis--x"
                x={x.x}
                y={chart.h - 7}
                textAnchor={x.anchor}
              >
                {x.label}
              </text>
            ))}
          </svg>
        ) : (
          <p className="napkin-px-empty">{loading ? "Loading chart…" : "No price history yet."}</p>
        )}
        {chart && hover != null && hover < chart.close.length ? (
          <div
            className="napkin-px-tip"
            style={{
              left: `${Math.min(88, Math.max(12, (chart.xAt(hover) / chart.w) * 100))}%`,
            }}
          >
            {fmtTipDate(chart.dates[hover]!)} · <b>{fmtTipPx(chart.close[hover]!)}</b>
            {chart.ema30[hover] != null ? ` · EMA ${EMA_WEEKS}: ${fmtTipPx(chart.ema30[hover]!)}` : ""}
          </div>
        ) : null}
        {/* Fixed legend slot so Daily (with MAs) does not change plot box height vs other ranges. */}
        <div className="napkin-px-legend" aria-hidden={!chart?.hasMa50 && !chart?.hasMa200 && !chart?.hasEma}>
          {chart?.hasEma ? null : chart?.hasMa50 ? (
            <span className="napkin-px-legend-item napkin-px-legend-item--50">MA 50</span>
          ) : (
            <span className="napkin-px-legend-item napkin-px-legend-item--ghost">MA 50</span>
          )}
          {chart?.hasEma ? (
            <span className="napkin-px-legend-item napkin-px-legend-item--ema30">EMA {EMA_WEEKS} (weeks)</span>
          ) : chart?.hasMa200 ? (
            <span className="napkin-px-legend-item napkin-px-legend-item--200">MA 200</span>
          ) : (
            <span className="napkin-px-legend-item napkin-px-legend-item--ghost">MA 200</span>
          )}
        </div>
      </div>

      <div className="napkin-px-entries" role="list" aria-label="Returns over period">
        {cards.map((c) => {
          const tone =
            c.pct == null
              ? ""
              : c.pct >= 0
                ? " napkin-px-entry--up"
                : " napkin-px-entry--down";
          return (
            <div key={c.key} className={`napkin-px-entry${tone}`} role="listitem">
              <span className="napkin-px-entry-lab">{c.key}</span>
              <strong className="napkin-px-entry-num">{loading ? "…" : fmtPct(c.pct)}</strong>
            </div>
          );
        })}
      </div>
    </section>
  );
}
