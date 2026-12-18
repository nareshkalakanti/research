"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  rotationRangeDays,
  rotationWindowStart,
  sessionSpanReturnPct,
  tradingSessionsForRange,
} from "@/lib/sector-rotation-series";

type Pt = { date: string; close: number; open?: number; high?: number; low?: number };
type Candle = { date: string; open: number; high: number; low: number; close: number };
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
  // Whole rupees unless a fine step (₹2.5 on a ₹150 stock) needs the decimal.
  const digits = Number.isInteger(n) || n >= 1000 ? 0 : n >= 100 ? 1 : 2;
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
/** RS (Nifty 500, 52, 10): 52-week return of the stock vs the index, with a 10-week average. */
const RS_WEEKS = 52;
const RS_MA_WEEKS = 10;

function fmtTipDate(iso: string): string {
  const d = (iso || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${fmtAxisDate(d)} ${d.slice(0, 4)}` : d;
}

function fmtTipPx(n: number): string {
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: n >= 100 ? 0 : 2, minimumFractionDigits: 0 })}`;
}

/** Daily candles; a bar without open/high/low opens at the prior close. */
function toCandles(points: Pt[]): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]!;
    const prev = i > 0 ? points[i - 1]!.close : p.close;
    const open = p.open != null && p.open > 0 ? p.open : prev;
    const high = Math.max(p.high != null && p.high > 0 ? p.high : -Infinity, open, p.close);
    const low = Math.min(p.low != null && p.low > 0 ? p.low : Infinity, open, p.close);
    out.push({ date: p.date, open, high, low, close: p.close });
  }
  return out;
}

/** Monday of the week for an ISO date (the week key). */
function weekKey(iso: string): string | null {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(d.getTime())) return null;
  const day = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - (day === 0 ? 6 : day - 1));
  return d.toISOString().slice(0, 10);
}

/** Last close in each week, keyed by Monday. */
function weeklyCloseMap(points: Array<{ date: string; close: number }>): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of points) {
    const k = weekKey(p.date);
    if (k && p.close > 0) m.set(k, p.close);
  }
  return m;
}

/**
 * Weekly RS vs the index, by week key:
 * RS = (stock / stock 52 weeks ago) ÷ (index / index 52 weeks ago) − 1, and its 10-week average.
 */
function weeklyRs(
  stock: Pt[],
  bench: Array<{ date: string; close: number }>,
): Map<string, { rs: number; ma: number | null }> {
  const s = weeklyCloseMap(stock);
  const b = weeklyCloseMap(bench);
  const keys = [...s.keys()].filter((k) => b.has(k)).sort();
  const rs: Array<number | null> = keys.map((k, i) => {
    if (i < RS_WEEKS) return null;
    const k0 = keys[i - RS_WEEKS]!;
    const sr = s.get(k)! / s.get(k0)!;
    const br = b.get(k)! / b.get(k0)!;
    return br > 0 ? sr / br - 1 : null;
  });
  const out = new Map<string, { rs: number; ma: number | null }>();
  keys.forEach((k, i) => {
    const v = rs[i];
    if (v == null || !Number.isFinite(v)) return;
    let ma: number | null = null;
    if (i >= RS_MA_WEEKS - 1) {
      const win = rs.slice(i - RS_MA_WEEKS + 1, i + 1);
      if (win.every((x) => x != null)) ma = (win as number[]).reduce((a, c) => a + c, 0) / RS_MA_WEEKS;
    }
    out.set(k, { rs: v, ma });
  });
  return out;
}

/**
 * Where the CWA Dashboard table sits: the top corner of the price pane with the fewest candles
 * under it (top-left starts below the OHLC readout); a bottom corner only when both tops are busy.
 * Box size is in chart units (~150 × 105 px at the usual width).
 */
function cwaDashSpot(chart: {
  w: number;
  h: number;
  padL: number;
  padR: number;
  priceTop: number;
  priceBot: number;
  bars: Array<{ x: number; yHigh: number; yLow: number }>;
}, bh = 64): CSSProperties {
  const bw = chart.w * 0.16;
  const readout = 44;
  const left = chart.padL + 2;
  const right = chart.w - chart.padR - 2 - bw;
  const spots = [
    { x: left, y: chart.priceTop + readout, side: "left" },
    { x: right, y: chart.priceTop + 2, side: "right" },
    { x: left, y: chart.priceBot - bh, side: "left" },
    { x: right, y: chart.priceBot - bh, side: "right" },
  ] as const;
  const hits = (sp: (typeof spots)[number]) =>
    chart.bars.filter((b) => b.x >= sp.x && b.x <= sp.x + bw && b.yLow >= sp.y && b.yHigh <= sp.y + bh).length;
  let best: (typeof spots)[number] = spots[0];
  let bestHits = hits(best);
  for (const sp of spots.slice(1)) {
    const n = hits(sp);
    // Bottom corners only when they are clearly emptier than both tops.
    if (n < bestHits && (sp.y < chart.priceBot - bh || n + 2 < bestHits)) {
      best = sp;
      bestHits = n;
    }
  }
  const top = `${(best.y / chart.h) * 100}%`;
  return best.side === "left"
    ? { top, left: `${(best.x / chart.w) * 100}%` }
    : { top, left: "auto", right: `${((chart.padR + 2) / chart.w) * 100}%` };
}

/** Monday-keyed weekly candles: first open, highest high, lowest low, last close (dated on the last day). */
function toWeeklyCandles(points: Pt[]): Candle[] {
  const map = new Map<string, Candle>();
  for (const c of toCandles(points)) {
    const d = new Date(`${c.date}T12:00:00Z`);
    if (!Number.isFinite(d.getTime())) continue;
    const day = d.getUTCDay(); // 0 Sun … 6 Sat
    d.setUTCDate(d.getUTCDate() - (day === 0 ? 6 : day - 1));
    const key = d.toISOString().slice(0, 10);
    const w = map.get(key);
    if (!w) map.set(key, { ...c });
    else {
      w.date = c.date;
      w.high = Math.max(w.high, c.high);
      w.low = Math.min(w.low, c.low);
      w.close = c.close;
    }
  }
  return [...map.values()];
}

/** Header %: session chips for Daily/Weekly; else first→last of plot window. */
function periodChangePct(full: Pt[], range: RangeKey): number | null {
  if (range === "Daily") return windowRetPct(full, "1D");
  if (range === "Weekly") return windowRetPct(full, "1W");
  return windowRetPct(full, range);
}

/**
 * Napkin price chart under the hero: period toggle, change %, line, MAs, return cards.
 */
/** CWA 2 Sigma weekly trades from /api/quote-tape (Monday week keys). */
type Cwa = {
  buys: string[];
  sells: Array<{ date: string; reason: "trail" | "stop" | "ema" }>;
  /** Trade still open: buy close, its week, and this week's stop. */
  open: { date: string; entry: number; sl: number } | null;
};

const CWA_BUY_TIP =
  "CWA 2 Sigma buy: weekly close broke above the upper Bollinger band (50, 2).";
type TqZone = "green" | "yellow" | "red";
type TqPt = { date: string; v: number; z: TqZone };
const TQ_LINE_TIP =
  "TQ : W52 = (stock ÷ stock 52 weeks ago) ÷ (Nifty 50 ÷ Nifty 50 52 weeks ago) − 1, as on TradingView. Green: every TQ entry condition holds. Red: below 0 and falling. Amber: anything else.";
const TQ_TIP =
  "TQ : W52 turns green this week: 52-week and 13-week strength vs the Nifty 50 above 0, RSI (21) over 55, price above the SuperTrend (10, 3), ADX over 20 with +DI over −DI, and price and volume above their 13-week averages.";
const CWA_SELL_TIP: Record<"trail" | "stop" | "ema", string> = {
  trail: "CWA 2 Sigma sell: weekly close fell below the ATR stop (last week's close − 1.8 × ATR 14).",
  ema: "CWA 2 Sigma sell: weekly close fell below the 100-week EMA.",
  stop: "CWA 2 Sigma sell: weekly close 20% or more below the buy.",
};

export function NapkinPeriodChart({
  ticker,
  market,
}: {
  ticker: string;
  market?: string | null;
}) {
  const [series, setSeries] = useState<Pt[] | null>(null);
  const [bench, setBench] = useState<Array<{ date: string; close: number }> | null>(null);
  const [cwa, setCwa] = useState<Cwa | null>(null);
  const [tq, setTq] = useState<string[] | null>(null);
  const [tqLine, setTqLine] = useState<TqPt[] | null>(null);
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
      .then((j: { ok?: boolean; tape?: { series?: Pt[]; bench?: Array<{ date: string; close: number }>; cwa?: Cwa; tq?: string[]; tqLine?: TqPt[] } }) => {
        if (!live) return;
        setCwa(j.ok && j.tape?.cwa ? j.tape.cwa : null);
        setTq(j.ok && Array.isArray(j.tape?.tq) ? j.tape!.tq! : null);
        setTqLine(j.ok && Array.isArray(j.tape?.tqLine) ? j.tape!.tqLine! : null);
        setSeries(j.ok && Array.isArray(j.tape?.series) ? j.tape!.series! : null);
        setBench(j.ok && Array.isArray(j.tape?.bench) ? j.tape!.bench! : null);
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
    // Weekly and 5Y draw weekly candles (5Y of daily candles is too thin to read).
    const weekly = range === "Weekly" || range === "5Y";
    const base = weekly ? toWeeklyCandles(series) : toCandles(series);
    if (base.length < 2) return null;
    // Warm the averages on the full series, then window for display.
    const closes = base.map((p) => p.close);
    const showMa = range === "Daily";
    const ma50Full = showMa ? rollingMean(closes, 50) : closes.map(() => null);
    const ma200Full = showMa ? rollingMean(closes, 200) : closes.map(() => null);
    const emaFull = range === "Weekly" ? ema(closes, EMA_WEEKS) : closes.map(() => null);

    let startIdx = 0;
    if (range === "Daily") startIdx = Math.max(0, base.length - 252);
    else if (range === "Weekly") startIdx = Math.max(0, base.length - 260);
    else {
      const start = rotationWindowStart(base[base.length - 1]!.date, range);
      const hit = base.findIndex((p) => p.date >= start);
      startIdx = hit >= 0 ? hit : 0;
    }
    const candles = base.slice(startIdx);
    if (candles.length < 2) return null;
    // Close of the bar before each plotted bar (for the change % in the readout).
    const prevClose = candles.map((_, i) => base[startIdx + i - 1]?.close ?? null);
    const ma50 = ma50Full.slice(startIdx);
    const ma200 = ma200Full.slice(startIdx);
    const ema30 = emaFull.slice(startIdx);
    const dates = candles.map((c) => c.date);

    // ---- Layout: price pane, then RS pane (weekly views), then the date axis. Axis on the right.
    const w = 720;
    const padL = 6;
    const padR = 54;
    const innerW = w - padL - padR;
    const priceTop = 8;
    const priceH = 250;
    const n = candles.length;
    const slot = innerW / n;
    const xAt = (i: number) => padL + (i + 0.5) * slot;
    const bodyW = Math.max(0.6, Math.min(7, slot * 0.6));

    // Price scale: log on wide ranges (equal % moves get equal height); linear on
    // narrow ones (1M, 6M), where round ₹ gridlines must sit evenly spaced.
    const band = [
      ...candles.flatMap((c) => [c.high, c.low]),
      ...ma50,
      ...ma200,
      ...ema30,
    ].filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
    const lo0 = Math.min(...band);
    const hi0 = Math.max(...band);
    const useLog = hi0 / lo0 > 2.2;
    const tf = (v: number) => (useLog ? Math.log(v) : v);
    const fLo0 = tf(lo0);
    const fHi0 = tf(hi0);
    const fRange = fHi0 - fLo0 || Math.abs(fHi0) * 0.02 || 1;
    // Extra headroom on top: the OHLC readout sits over the top-left corner.
    const fLo = fLo0 - fRange * 0.05;
    const fSpan = fHi0 + fRange * 0.16 - fLo;
    const yAt = (v: number) => priceTop + priceH - ((tf(v) - fLo) / fSpan) * priceH;

    // Price ticks, at least 26px apart. Wide ranges: 1 / 1.5 / 2 / 2.5 / 3 / 4 / 5 / 6 / 8 × 10^k (log steps);
    // narrow ranges (1M, 6M): even round steps (e.g. every ₹10 or ₹25), about 5–8 of them.
    const ticks: Array<{ v: number; y: number }> = [];
    const pLo = useLog ? Math.exp(fLo) : fLo;
    const pHi = useLog ? Math.exp(fLo + fSpan) : fLo + fSpan;
    const cands: number[] = [];
    if (useLog) {
      for (let k = Math.floor(Math.log10(pLo)) - 1; k <= Math.ceil(Math.log10(pHi)); k += 1) {
        for (const m of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8]) cands.push(m * 10 ** k);
      }
    } else {
      const raw = (pHi - pLo) / 8;
      const mag = 10 ** Math.floor(Math.log10(raw));
      const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
      for (let v = Math.ceil(pLo / step) * step; v <= pHi; v += step) cands.push(Math.round(v * 100) / 100);
    }
    for (const v of cands.sort((a, b) => b - a)) {
      if (v < pLo || v > pHi) continue;
      const y = yAt(v);
      if (y < priceTop + 6 || y > priceTop + priceH - 4) continue;
      if (ticks.length && Math.abs(ticks[ticks.length - 1]!.y - y) < 26) continue;
      ticks.push({ v, y });
    }

    const line = (vals: Array<number | null>, y: (v: number) => number) => {
      let d = "";
      let penUp = true;
      vals.forEach((v, i) => {
        if (v == null || !Number.isFinite(v)) {
          penUp = true;
          return;
        }
        d += `${penUp ? "M" : "L"}${xAt(i).toFixed(1)} ${y(v).toFixed(1)}`;
        penUp = false;
      });
      return d;
    };
    const bars = candles.map((c, i) => {
      const top = yAt(Math.max(c.open, c.close));
      const bot = yAt(Math.min(c.open, c.close));
      return {
        up: c.close >= c.open,
        x: xAt(i),
        yHigh: yAt(c.high),
        yLow: yAt(c.low),
        bodyY: top,
        bodyH: Math.max(0.6, bot - top),
      };
    });

    // ---- RS pane: weekly views only (the settings are in weeks).
    let rs: {
      vals: Array<number | null>;
      top: number;
      h: number;
      y0: number;
      path: string;
      pathMa: string;
      ticks: Array<{ v: number; y: number }>;
    } | null = null;
    let cursor = priceTop + priceH;
    if (weekly && bench && bench.length > RS_WEEKS * 5) {
      const map = weeklyRs(series, bench);
      const vals = candles.map((c) => {
        const k = weekKey(c.date);
        return k ? (map.get(k)?.rs ?? null) : null;
      });
      const maVals = candles.map((c) => {
        const k = weekKey(c.date);
        return k ? (map.get(k)?.ma ?? null) : null;
      });
      if (vals.some((v) => v != null)) {
        const top = cursor + 10;
        const h = 86;
        const inT = 16;
        const inB = 6;
        const nums = [...vals, ...maVals, 0].filter((v): v is number => v != null && Number.isFinite(v));
        const rLo0 = Math.min(...nums);
        const rHi0 = Math.max(...nums);
        const rPad = (rHi0 - rLo0) * 0.08 || 0.1;
        const rLo = rLo0 - rPad;
        const rSpan = rHi0 + rPad - rLo || 1;
        const ry = (v: number) => top + inT + (h - inT - inB) - ((v - rLo) / rSpan) * (h - inT - inB);
        const tickVals = [rHi0, 0, rLo0].filter(
          (v, i, a) => a.findIndex((x) => Math.abs(ry(x) - ry(v)) < 12) === i,
        );
        rs = {
          vals,
          top,
          h,
          y0: ry(0),
          path: line(vals, ry),
          pathMa: line(maVals, ry),
          ticks: tickVals.map((v) => ({ v, y: ry(v) })),
        };
        cursor = top + h;
      }
    }

    // ---- TQ : W52 pane (weekly views): the line coloured by zone, as on TradingView.
    let tqPane: {
      vals: Array<number | null>;
      zones: Array<TqZone | null>;
      top: number;
      y0: number;
      segs: Array<{ z: TqZone; d: string }>;
      ticks: Array<{ v: number; y: number }>;
      last: { v: number; y: number; z: TqZone } | null;
    } | null = null;
    if (weekly && tqLine?.length) {
      const byWeek = new Map(tqLine.map((p) => [p.date, p]));
      const pts = candles.map((c) => {
        const k = weekKey(c.date);
        return k ? (byWeek.get(k) ?? null) : null;
      });
      const nums = [...pts.map((p) => p?.v ?? null), 0].filter((v): v is number => v != null && Number.isFinite(v));
      if (nums.length > 1) {
        const top = cursor + 10;
        const h = 86;
        const inT = 16;
        const inB = 6;
        const lo0 = Math.min(...nums);
        const hi0 = Math.max(...nums);
        const pad = (hi0 - lo0) * 0.08 || 0.1;
        const lo = lo0 - pad;
        const span = hi0 + pad - lo || 1;
        const ty = (v: number) => top + inT + (h - inT - inB) - ((v - lo) / span) * (h - inT - inB);
        // One path per run of the same colour; each run starts at the week before it.
        const segs: Array<{ z: TqZone; d: string }> = [];
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          if (!p) continue;
          const prevP = i > 0 ? pts[i - 1] : null;
          const cur = segs[segs.length - 1];
          const pt = `${xAt(i).toFixed(1)} ${ty(p.v).toFixed(1)}`;
          if (cur && cur.z === p.z && prevP) cur.d += `L${pt}`;
          else segs.push({ z: p.z, d: prevP ? `M${xAt(i - 1).toFixed(1)} ${ty(prevP.v).toFixed(1)}L${pt}` : `M${pt}` });
        }
        const lastP = [...pts].reverse().find((p) => p != null) ?? null;
        const lastY = lastP ? ty(lastP.v) : null;
        const tickVals = [hi0, 0, lo0]
          .filter((v, i, a) => a.findIndex((x) => Math.abs(ty(x) - ty(v)) < 12) === i)
          .filter((v) => lastY == null || Math.abs(ty(v) - lastY) >= 12);
        tqPane = {
          vals: pts.map((p) => p?.v ?? null),
          zones: pts.map((p) => p?.z ?? null),
          top,
          y0: ty(0),
          segs,
          ticks: tickVals.map((v) => ({ v, y: ty(v) })),
          last: lastP && lastY != null ? { v: lastP.v, y: lastY, z: lastP.z } : null,
        };
        cursor = top + h;
      }
    }

    // ---- Date axis: years on long views, months on short ones.
    const axisY = cursor + 14;
    const h = cursor + 20;
    const spanDays =
      (Date.parse(`${dates[n - 1]}T12:00:00Z`) - Date.parse(`${dates[0]}T12:00:00Z`)) / 86_400_000;
    const byYear = spanDays > 540;
    // Short views (1M): a label at the start of each week, e.g. "24 Nov".
    const byWeek = spanDays < 75;
    const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const xLabs: Array<{ x: number; label: string }> = [];
    for (let i = 1; i < n; i += 1) {
      const a = dates[i - 1]!;
      const b = dates[i]!;
      const turn = byYear
        ? a.slice(0, 4) !== b.slice(0, 4)
        : byWeek
          ? weekKey(a) !== weekKey(b)
          : a.slice(0, 7) !== b.slice(0, 7);
      if (!turn) continue;
      const x = xAt(i);
      if (x > w - padR - 14) continue;
      if (xLabs.length && x - xLabs[xLabs.length - 1]!.x < 44) continue;
      const label = byYear
        ? b.slice(0, 4)
        : byWeek
          ? fmtAxisDate(b)
          : b.slice(5, 7) === "01"
          ? b.slice(0, 4)
          : MON[Number(b.slice(5, 7)) - 1]!;
      xLabs.push({ x, label });
    }

    // ---- CWA 2 Sigma (weekly views): ↑ under the buy week, ↓ over the sell week.
    const marks: Array<{ i: number; x: number; y: number; sell: boolean; tip: string }> = [];
    if (weekly && cwa) {
      const buySet = new Set(cwa.buys);
      const sellMap = new Map(cwa.sells.map((s) => [s.date, s.reason]));
      candles.forEach((c, i) => {
        const k = weekKey(c.date);
        if (!k) return;
        if (buySet.has(k)) {
          marks.push({ i, x: xAt(i), y: Math.min(yAt(c.low) + 3, priceTop + priceH - 12), sell: false, tip: CWA_BUY_TIP });
        }
        const why = sellMap.get(k);
        if (why) marks.push({ i, x: xAt(i), y: Math.max(yAt(c.high) - 3, priceTop + 12), sell: true, tip: CWA_SELL_TIP[why] });
      });
    }

    // ---- TQ : W52 (weekly views): "TQ" under the week the line turns green,
    // below the CWA buy arrow when both fall on the same week.
    const tqMarks: Array<{ i: number; x: number; y: number }> = [];
    if (weekly && tq?.length) {
      const tqSet = new Set(tq);
      const cwaBuy = new Set(cwa?.buys ?? []);
      candles.forEach((c, i) => {
        const k = weekKey(c.date);
        if (!k || !tqSet.has(k)) return;
        const below = yAt(c.low) + (cwaBuy.has(k) ? 18 : 3);
        tqMarks.push({ i, x: xAt(i), y: Math.min(below, priceTop + priceH - 21) });
      });
    }

    const last = candles[n - 1]!;
    return {
      w,
      h,
      padL,
      padR,
      priceTop,
      priceBot: priceTop + priceH,
      axisY,
      slot,
      bodyW,
      bars,
      candles,
      prevClose,
      pathMa50: line(ma50, yAt),
      pathMa200: line(ma200, yAt),
      hasMa50: ma50.some((v) => v != null),
      hasMa200: ma200.some((v) => v != null),
      pathEma: line(ema30, yAt),
      hasEma: ema30.some((v) => v != null),
      ma50,
      ma200,
      ema30,
      dates,
      xAt,
      ticks,
      lastY: yAt(last.close),
      lastUp: prevClose[n - 1] == null ? last.close >= last.open : last.close >= prevClose[n - 1]!,
      xLabs,
      weekly,
      rs,
      marks,
      tqMarks,
      tqPane,
    };
  }, [series, bench, cwa, tq, tqLine, range]);

  const periodTone =
    periodPct == null ? "" : periodPct >= 0 ? " napkin-px-chg--up" : " napkin-px-chg--down";

  // Readout (top-left): the hovered bar, else the latest.
  const at = chart ? (hover != null && hover < chart.candles.length ? hover : chart.candles.length - 1) : -1;
  const bar = chart && at >= 0 ? chart.candles[at]! : null;
  const prev = chart && at >= 0 ? chart.prevClose[at] : null;
  const barChg = bar && prev != null && prev > 0 ? (bar.close / prev - 1) * 100 : null;
  const barTone = barChg == null ? "" : barChg >= 0 ? " napkin-px-chg--up" : " napkin-px-chg--down";
  const rsNow = chart?.rs && at >= 0 ? chart.rs.vals[at] : null;
  const markAt = chart ? chart.marks.find((m) => m.i === at) : undefined;
  const tqAt = chart ? chart.tqMarks.some((m) => m.i === at) : false;
  const tqNow = chart?.tqPane && at >= 0 ? chart.tqPane.vals[at] : null;
  const tqZoneNow = chart?.tqPane && at >= 0 ? chart.tqPane.zones[at] : null;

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
        {chart && bar ? (
          <div className="napkin-px-read">
            <div className="napkin-px-read-row">
              <span className="napkin-px-read-date">
                {chart.weekly ? "Week to " : ""}
                {fmtTipDate(chart.dates[at]!)}
              </span>
              <span>
                O <b className={barTone}>{fmtTipPx(bar.open)}</b>
              </span>
              <span>
                H <b className={barTone}>{fmtTipPx(bar.high)}</b>
              </span>
              <span>
                L <b className={barTone}>{fmtTipPx(bar.low)}</b>
              </span>
              <span>
                C <b className={barTone}>{fmtTipPx(bar.close)}</b>
              </span>
              {barChg != null ? <b className={barTone}>{fmtPct(barChg)}</b> : null}
              {markAt ? (
                <b className={markAt.sell ? "napkin-px-read-cwa napkin-px-read-cwa--sell" : "napkin-px-read-cwa"} title={markAt.tip}>
                  {markAt.sell ? "CWA sell" : "CWA buy"}
                </b>
              ) : null}
              {tqAt ? (
                <b className="napkin-px-read-tq" title={TQ_TIP}>
                  TQ
                </b>
              ) : null}
            </div>
            {chart.hasEma && chart.ema30[at] != null ? (
              <div className="napkin-px-read-row napkin-px-read-ema">
                EMA ({EMA_WEEKS}) <b>{fmtTipPx(chart.ema30[at]!)}</b>
              </div>
            ) : null}
            {chart.hasMa50 || chart.hasMa200 ? (
              <div className="napkin-px-read-row">
                {chart.ma50[at] != null ? (
                  <span className="napkin-px-read-ma50">
                    MA 50 <b>{fmtTipPx(chart.ma50[at]!)}</b>
                  </span>
                ) : null}
                {chart.ma200[at] != null ? (
                  <span className="napkin-px-read-ma200">
                    MA 200 <b>{fmtTipPx(chart.ma200[at]!)}</b>
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {chart?.weekly && (cwa?.open || chart.tqMarks.length) ? (() => {
          const o = cwa?.open ?? null;
          const lastPx = chart.candles[chart.candles.length - 1]!.close;
          const tqM = chart.tqMarks[chart.tqMarks.length - 1] ?? null;
          const tqBar = tqM ? chart.candles[tqM.i] : null;
          return (
            <div className="napkin-sig-dash" style={cwaDashSpot(chart, (o ? 64 : 0) + (tqBar ? (o ? 30 : 26) : 0))}>
              {o ? (() => {
                const pnl = lastPx - o.entry;
                const pnlPct = (pnl / o.entry) * 100;
                return (
            <table
              className="napkin-cwa-dash"
              aria-label="CWA 2 Sigma open trade"
            >
              <caption>CWA 2 Sigma</caption>
              <tbody>
                <tr className="napkin-cwa-dash--up" title={`Bought at the close of the week of ${fmtTipDate(o.date)}`}>
                  <th>Buy</th>
                  <td>{o.entry.toFixed(1)}</td>
                </tr>
                <tr className="napkin-cwa-dash--up">
                  <th>Qty.</th>
                  <td>1</td>
                </tr>
                <tr
                  className="napkin-cwa-dash--down"
                  title="Stop for this week: the highest of last week's close − 1.8 × ATR (14), 20% below the buy, and the 100-week EMA. A weekly close under it is a sell, filled the next week."
                >
                  <th>SL</th>
                  <td>{o.sl.toFixed(1)}</td>
                </tr>
                <tr className={pnl >= 0 ? "napkin-cwa-dash--up" : "napkin-cwa-dash--down"}>
                  <th>P&amp;L</th>
                  <td>
                    {pnl >= 0 ? "+" : ""}
                    {pnl.toFixed(1)} ({pnl >= 0 ? "+" : ""}
                    {pnlPct.toFixed(1)}%)
                  </td>
                </tr>
              </tbody>
            </table>
                );
              })() : null}
              {tqBar ? (
                <table className="napkin-cwa-dash" aria-label="TQ : W52 latest buy">
                  <caption>TQ</caption>
                  <tbody>
                    <tr className="napkin-cwa-dash--up" title={`Close of the week of ${fmtTipDate(tqBar.date)}, when the TQ : W52 line turned green`}>
                      <th>Buy</th>
                      <td>{tqBar.close.toFixed(1)}</td>
                    </tr>
                  </tbody>
                </table>
              ) : null}
            </div>
          );
        })() : null}
        {chart ? (
          <svg
            viewBox={`0 0 ${chart.w} ${chart.h}`}
            width="100%"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label={`Price chart ${range}`}
            style={{ aspectRatio: `${chart.w} / ${chart.h}` }}
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              if (!(r.width > 0)) return;
              const sx = ((e.clientX - r.left) / r.width) * chart.w;
              const n = chart.candles.length;
              setHover(Math.max(0, Math.min(n - 1, Math.floor((sx - chart.padL) / chart.slot))));
            }}
            onMouseLeave={() => setHover(null)}
          >
            {/* Grid */}
            {chart.ticks.map((t) => (
              <line key={`g-${t.v}`} className="napkin-px-guide" x1={chart.padL} x2={chart.w - chart.padR} y1={t.y} y2={t.y} />
            ))}
            {chart.xLabs.map((x) => (
              <line
                key={`gx-${x.x}`}
                className="napkin-px-guide"
                x1={x.x}
                x2={x.x}
                y1={chart.priceTop}
                y2={chart.axisY - 10}
              />
            ))}

            {/* Price pane */}
            <g className="napkin-px-candles">
              {chart.bars.map((b, i) => (
                <g key={i} className={b.up ? "napkin-px-candle--up" : "napkin-px-candle--down"}>
                  <line className="napkin-px-wick" x1={b.x} x2={b.x} y1={b.yHigh} y2={b.yLow} />
                  <rect
                    className="napkin-px-body"
                    x={b.x - chart.bodyW / 2}
                    y={b.bodyY}
                    width={chart.bodyW}
                    height={b.bodyH}
                  />
                </g>
              ))}
            </g>
            {chart.hasMa200 && chart.pathMa200 ? (
              <path className="napkin-px-ma napkin-px-ma--200" d={chart.pathMa200} fill="none" />
            ) : null}
            {chart.hasMa50 && chart.pathMa50 ? (
              <path className="napkin-px-ma napkin-px-ma--50" d={chart.pathMa50} fill="none" />
            ) : null}
            {chart.hasEma && chart.pathEma ? (
              <path className="napkin-px-ma napkin-px-ma--ema30" d={chart.pathEma} fill="none" />
            ) : null}
            {/* CWA 2 Sigma arrows: shaft + head, ↑ below the buy candle, ↓ above the sell candle. */}
            {chart.marks.map((m) => {
              const d = m.sell ? -1 : 1; // arrow points up (buy) or down (sell)
              const tipY = m.y;
              const tailY = m.y + d * 11;
              return (
                <g key={`cwa-${m.i}-${m.sell ? "s" : "b"}`} className={m.sell ? "napkin-px-cwa napkin-px-cwa--sell" : "napkin-px-cwa"}>
                  <title>{m.tip}</title>
                  <line x1={m.x} x2={m.x} y1={tipY + d * 3} y2={tailY} />
                  <path d={`M${m.x.toFixed(1)} ${tipY.toFixed(1)}l3.2 ${(d * 4.5).toFixed(1)}h-6.4z`} />
                </g>
              );
            })}
            {/* Latest TQ only, as a TradingView label pointing up at the candle; earlier ones show on hover. */}
            {chart.tqMarks.slice(-1).map((m) => (
              <g key={`tq-${m.i}`} className="napkin-px-tq" transform={`translate(${m.x.toFixed(1)} ${m.y.toFixed(1)}) scale(0.75)`}>
                <title>{TQ_TIP}</title>
                <path d="M0 0L4 5H11Q13 5 13 7V17Q13 19 11 19H-11Q-13 19 -13 17V7Q-13 5 -11 5H-4Z" />
                <text x={0} y={12.5} textAnchor="middle">
                  TQ
                </text>
              </g>
            ))}
            <line
              className="napkin-px-last-line"
              x1={chart.padL}
              x2={chart.w - chart.padR}
              y1={chart.lastY}
              y2={chart.lastY}
            />
            {chart.ticks.map((t) =>
              Math.abs(t.y - chart.lastY) < 10 ? null : (
                <text key={`t-${t.v}`} className="napkin-px-axis" x={chart.w - chart.padR + 6} y={t.y + 3}>
                  {fmtAxisPx(t.v)}
                </text>
              ),
            )}
            <g className={chart.lastUp ? "napkin-px-last napkin-px-last--up" : "napkin-px-last napkin-px-last--down"}>
              <rect x={chart.w - chart.padR + 2} y={chart.lastY - 7} width={chart.padR - 4} height={14} rx={2} />
              <text x={chart.w - chart.padR + 6} y={chart.lastY + 3}>
                {fmtAxisPx(chart.candles[chart.candles.length - 1]!.close)}
              </text>
            </g>

            {/* RS pane */}
            {chart.rs ? (
              <g>
                <defs>
                  <clipPath id="napkin-rs-above">
                    <rect x={0} y={0} width={chart.w} height={chart.rs.y0} />
                  </clipPath>
                  <clipPath id="napkin-rs-below">
                    <rect x={0} y={chart.rs.y0} width={chart.w} height={chart.h - chart.rs.y0} />
                  </clipPath>
                </defs>
                <line
                  className="napkin-rs-sep"
                  x1={0}
                  x2={chart.w}
                  y1={chart.rs.top - 4}
                  y2={chart.rs.top - 4}
                />
                <text className="napkin-px-axis napkin-rs-title" x={chart.padL} y={chart.rs.top + 8}>
                  <title>
                    RS = (stock ÷ stock {RS_WEEKS} weeks ago) ÷ (Nifty 500 ÷ Nifty 500 {RS_WEEKS} weeks ago) − 1. Above
                    0: beating the index over the last year. Grey line: {RS_MA_WEEKS}-week average.
                  </title>
                  RS (Nifty 500, {RS_WEEKS}, {RS_MA_WEEKS})
                  {rsNow != null ? (
                    <tspan className={rsNow >= 0 ? "napkin-rs-val--up" : "napkin-rs-val--down"}> {rsNow.toFixed(2)}</tspan>
                  ) : null}
                </text>
                {chart.rs.ticks.map((t) => (
                  <text key={`rs-${t.v}`} className="napkin-px-axis" x={chart.w - chart.padR + 6} y={t.y + 3}>
                    {t.v.toFixed(2)}
                  </text>
                ))}
                <line
                  className="napkin-rs-zero"
                  x1={chart.padL}
                  x2={chart.w - chart.padR}
                  y1={chart.rs.y0}
                  y2={chart.rs.y0}
                />
                <path className="napkin-rs-ma" d={chart.rs.pathMa} fill="none" />
                <path className="napkin-rs-line napkin-rs-line--up" d={chart.rs.path} fill="none" clipPath="url(#napkin-rs-above)" />
                <path className="napkin-rs-line napkin-rs-line--down" d={chart.rs.path} fill="none" clipPath="url(#napkin-rs-below)" />
              </g>
            ) : null}

            {/* TQ : W52 pane */}
            {chart.tqPane ? (
              <g>
                <line className="napkin-rs-sep" x1={0} x2={chart.w} y1={chart.tqPane.top - 4} y2={chart.tqPane.top - 4} />
                <text className="napkin-px-axis napkin-rs-title" x={chart.padL} y={chart.tqPane.top + 8}>
                  <title>{TQ_LINE_TIP}</title>
                  TQ : W52
                  <tspan className="napkin-tq-inputs"> NIFTY 52 −0.25 13 10 3 21 55 45 20 13 13</tspan>
                  {tqNow != null ? (
                    <tspan className={`napkin-tq-val napkin-tq--${tqZoneNow ?? "yellow"}`}> {tqNow.toFixed(2)}</tspan>
                  ) : null}
                </text>
                {chart.tqPane.ticks.map((t) => (
                  <text key={`tq-${t.v}`} className="napkin-px-axis" x={chart.w - chart.padR + 6} y={t.y + 3}>
                    {t.v.toFixed(2)}
                  </text>
                ))}
                <line className="napkin-tq-level" x1={chart.padL} x2={chart.w - chart.padR} y1={chart.tqPane.y0} y2={chart.tqPane.y0} />
                {chart.tqPane.segs.map((sg, i) => (
                  <path key={`tqs-${i}`} className={`napkin-tq-line napkin-tq--${sg.z}`} d={sg.d} fill="none" />
                ))}
                {chart.tqPane.last ? (
                  <g className={`napkin-tq-last napkin-tq--${chart.tqPane.last.z}`}>
                    <rect x={chart.w - chart.padR + 2} y={chart.tqPane.last.y - 7} width={chart.padR - 4} height={14} rx={2} />
                    <text x={chart.w - chart.padR + 6} y={chart.tqPane.last.y + 3}>
                      {chart.tqPane.last.v.toFixed(2)}
                    </text>
                  </g>
                ) : null}
              </g>
            ) : null}

            {/* Date axis */}
            {chart.xLabs.map((x) => (
              <text key={`${x.label}-${x.x}`} className="napkin-px-axis napkin-px-axis--x" x={x.x} y={chart.axisY} textAnchor="middle">
                {x.label}
              </text>
            ))}

            {hover != null && hover < chart.candles.length ? (
              <line
                className="napkin-px-hover-line"
                x1={chart.xAt(hover)}
                x2={chart.xAt(hover)}
                y1={chart.priceTop}
                y2={chart.axisY - 10}
              />
            ) : null}
          </svg>
        ) : (
          <p className="napkin-px-empty">{loading ? "Loading chart…" : "No price history yet."}</p>
        )}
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
