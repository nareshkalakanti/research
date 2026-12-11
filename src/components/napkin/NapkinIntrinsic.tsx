"use client";

import { useEffect, useMemo, useState } from "react";
import type { IntrinsicRange } from "@/lib/napkin/intrinsic-range";

/**
 * Napkin › Min / max intrinsic value: monthly price against the min line (lowest P/B of the
 * previous 5 years × book value per share) and the max line (highest P/B × the same).
 * notes/README-filters.md › "A model for min and max intrinsic value". The P/S switch draws
 * the same lines on price ÷ sales per share (the Fiem slide, same note › "Fiem"), P/CF on
 * operating cash flow per share. The dashed line is the 5-year median: below it the stock
 * can be bought comfortably (same note › "Valuation formula", Tata Power).
 */

const W = 720;
const H = 240;
const PAD = { l: 8, r: 52, t: 10, b: 22 };

const rs = (v: number) =>
  `₹${v >= 1000 ? Math.round(v).toLocaleString("en-IN") : v >= 100 ? v.toFixed(0) : v.toFixed(1)}`;
const MON = [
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
const monLabel = (ym: string | null | undefined) =>
  ym && /^\d{4}-\d{2}/.test(ym)
    ? `${MON[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`
    : "—";

function niceTicks(lo: number, hi: number, n = 4): number[] {
  const raw = (hi - lo) / n;
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const step =
    [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
  return out;
}

type Basis = "pb" | "ps" | "pcf";
const BASIS: Record<
  Basis,
  { m: string; per: string; what: string; title: string }
> = {
  pb: {
    m: "P/B",
    per: "book value per share",
    what: "book value",
    title: "Lines on price ÷ book value per share",
  },
  ps: {
    m: "P/S",
    per: "sales per share",
    what: "sales",
    title:
      "Lines on price ÷ sales per share (the Fiem slide's Market Cap / Sales)",
  },
  pcf: {
    m: "P/CF",
    per: "operating cash flow per share",
    what: "cash flow",
    title: "Lines on price ÷ operating cash flow per share",
  },
};

export function NapkinIntrinsic({
  ticker,
  exchange,
}: {
  ticker: string;
  exchange: string | null;
}) {
  const [res, setRes] = useState<{
    key: string;
    data: IntrinsicRange | { ok: false; error: string };
  } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [basis, setBasis] = useState<Basis>("pb");
  const key = `${ticker}|${exchange ?? ""}`;

  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ ticker });
    if (exchange) q.set("exchange", exchange);
    void fetch(`/api/napkin/intrinsic?${q}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => alive && setRes({ key, data: j }))
      .catch(
        (e) => alive && setRes({ key, data: { ok: false, error: String(e) } }),
      );
    return () => {
      alive = false;
    };
  }, [ticker, exchange, key]);

  const data = res?.key === key ? res.data : null;
  const loaded = data && data.ok ? data : null;
  // The chosen basis: P/B (book value per share), P/S (sales) or P/CF (operating cash flow).
  const ok = useMemo(() => {
    const alt = loaded && basis !== "pb" ? loaded[basis] : null;
    return loaded && alt
      ? { ...loaded, months: alt.months, now: alt.now }
      : loaded;
  }, [loaded, basis]);
  const M = BASIS[basis].m;
  const per = BASIS[basis].per;

  // Chart from the first month with a line, so the price is read against the band.
  const view = useMemo(() => {
    if (!ok) return null;
    // The median of a recent listing starts before min and max.
    const first = ok.months.findIndex((m) => m.min != null || m.med != null);
    const ms = first >= 0 ? ok.months.slice(first) : [];
    if (ms.length < 2) return null;
    const vals = ms.flatMap((m) => [
      m.close,
      m.min ?? m.close,
      m.max ?? m.close,
      m.med ?? m.close,
    ]);
    const lo = Math.min(...vals) * 0.95;
    const hi = Math.max(...vals) * 1.03;
    const x = (i: number) =>
      PAD.l + (i / (ms.length - 1)) * (W - PAD.l - PAD.r);
    const y = (v: number) =>
      PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    const path = (
      get: (m: (typeof ms)[number]) => number | null,
      step: boolean,
    ) => {
      let d = "";
      ms.forEach((m, i) => {
        const v = get(m);
        if (v == null) return;
        if (!d) d = `M${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        else if (step) {
          const prev = get(ms[i - 1]!);
          d +=
            `H${x(i).toFixed(1)}` +
            (prev != null && prev !== v ? `V${y(v).toFixed(1)}` : "");
        } else d += `L${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      });
      return d;
    };
    const years = ms
      .map((m, i) => ({ i, ym: m.ym }))
      .filter((m) => m.ym.endsWith("-01"));
    return {
      ms,
      x,
      y,
      lo,
      hi,
      ticks: niceTicks(lo, hi, 5),
      years,
      price: path((m) => m.close, false),
      min: path((m) => m.min, true),
      max: path((m) => m.max, true),
      med: path((m) => m.med, true),
    };
  }, [ok]);

  const bases = (["pb", "ps", "pcf"] as const).filter(
    (b) => b === "pb" || loaded?.[b],
  );
  const switcher =
    bases.length > 1 ? (
      <div className="nai-basis" role="group" aria-label="Lines on">
        {bases.map((b) => (
          <button
            key={b}
            type="button"
            className={basis === b ? "on" : ""}
            onClick={() => setBasis(b)}
            title={BASIS[b].title}
          >
            {BASIS[b].m}
          </button>
        ))}
      </div>
    ) : null;

  if (!data)
    return <p className="nai-note">Loading min - max intrinsic value…</p>;
  if (!ok)
    return (
      <p className="nai-note">
        Min - Max intrinsic value not available:{" "}
        {"error" in data ? data.error : ""}
      </p>
    );
  const n = ok.now;
  if (!n || !view)
    return (
      <div className="nai">
        {switcher}
        <p className="nai-note">
          Not enough history: the lines need at least 2 years of monthly prices
          on {BASIS[basis].what} published after listing
          {basis === "pcf" ? ", with positive cash flow now" : ""}.
        </p>
      </div>
    );

  const zone =
    n.pos < 0
      ? "Buying zone: below min"
      : n.pos > 1
        ? "Selling zone: above max"
        : n.mid != null && n.pb < n.mid
          ? "Below median: comfortable buy"
          : `${Math.round(n.pos * 100)}% of the band`;
  // Under 60 months: a stock that listed inside the history counts from its first post-listing results.
  const winName = (months: number, ipoSkip?: boolean) =>
    months >= 60
      ? "5-year window"
      : ipoSkip
        ? "Window"
        : ok.listed
          ? "Since listing"
          : "Window";
  const win = (
    from: string | null,
    to: string | null,
    months: number,
    ipoSkip?: boolean,
  ) =>
    `${winName(months, ipoSkip)} ${monLabel(from)} – ${monLabel(to)}${months >= 60 ? "" : ` (${months} months)`}` +
    (ipoSkip
      ? ` · first 2 years after listing (${monLabel(ok.listed)}) left out`
      : "");
  const zoneTitle =
    "Where the price sits between the lines: 0% on the min line, 100% on the max line.\n" +
    `${win(n.from, n.to, n.n, n.ipoSkip)}.\n` +
    `${M} now ${n.pb.toFixed(2)} · low ${n.lo.pb.toFixed(2)} (${monLabel(n.lo.ym)}) · ${n.mid != null ? `median ${n.mid.toFixed(2)} · ` : ""}high ${n.hi.pb.toFixed(2)} (${monLabel(n.hi.ym)}).\n` +
    `Below the median ${M}: the stock can be bought comfortably. Band position ${Math.round(n.pos * 100)}%.\n` +
    "Selling zone also needs the sector to be in an up cycle (not measured here).";
  const h = hover != null ? view.ms[hover] : null;

  return (
    <div className="nai">
      {switcher}
      <div className="nai-stats">
        <span
          className="nai-stat"
          title={`Lowest ${M}, ${win(n.from, n.to, n.n, n.ipoSkip)}: ${n.lo.pb.toFixed(2)} in ${monLabel(n.lo.ym)}\n× ${per} ${rs(n.b)} = ${rs(n.min)}`}
        >
          <em>Min</em>
          <b className="nai-min">{rs(n.min)}</b>
        </span>
        <span
          className="nai-stat"
          title={`Highest ${M}, ${win(n.from, n.to, n.n, n.ipoSkip)}: ${n.hi.pb.toFixed(2)} in ${monLabel(n.hi.ym)}\n× ${per} ${rs(n.b)} = ${rs(n.max)}`}
        >
          <em>Max</em>
          <b className="nai-max">{rs(n.max)}</b>
        </span>
        {n.mid != null && n.med != null ? (
          <span
            className="nai-stat"
            title={`Median ${M}, ${win(n.from, n.to, n.n, n.ipoSkip)}: ${n.mid.toFixed(2)}\n× ${per} ${rs(n.b)} = ${rs(n.med)}\nBelow it the stock can be bought comfortably.`}
          >
            <em>Median</em>
            <b>{rs(n.med)}</b>
          </span>
        ) : null}
        <span
          className="nai-stat"
          title={`Latest monthly close, ${monLabel(n.ym)}. ${M} ${n.pb.toFixed(2)}.`}
        >
          <em>Price</em>
          <b>{rs(n.price)}</b>
        </span>
        <span className="nai-stat" title={zoneTitle}>
          <em>Position</em>
          <b>{zone}</b>
        </span>
        <span
          className="nai-stat"
          title={
            basis === "pcf"
              ? `Operating cash flow per share from results for ${n.bFrom} (Screener cash flow from operations ÷ shares). March results count from June.`
              : basis === "ps"
                ? `Sales per share from results for ${n.bFrom} (Screener yearly sales ÷ shares). March results count from June.`
                : (n.bKind === "half"
                    ? `Book value per share from the half-year balance sheet for ${n.bFrom} (Screener book value ÷ shares). September results count from December.`
                    : n.bKind === "derived"
                      ? `Book value per share for ${n.bFrom}: the next March book less the October–March profit (Screener half-yearly results). September results count from December.`
                      : `Book value per share from results for ${n.bFrom} (Screener book value ÷ shares). March results count from June.`) +
                  (ok.screener
                    ? `\nScreener's Book Value: ${rs(ok.screener.bv)}${ok.screener.at ? ` (balance sheet ${ok.screener.at})` : ""}` +
                      (Math.abs(ok.screener.bv / n.b - 1) > 0.15
                        ? " · differs by more than 15% from ours"
                        : " · matches ours within 15%")
                    : "")
          }
        >
          <em>
            {basis === "pcf"
              ? "Cash flow / share"
              : basis === "ps"
                ? "Sales / share"
                : "Book / share"}
          </em>
          <b>{rs(n.b)}</b>
        </span>
      </div>

      <div className="nai-chart">
        <svg
          shapeRendering="geometricPrecision"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Monthly price with min and max intrinsic value lines for ${ok.ticker}`}
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const px = ((e.clientX - r.left) / r.width) * W;
            const i = Math.round(
              ((px - PAD.l) / (W - PAD.l - PAD.r)) * (view.ms.length - 1),
            );
            setHover(Math.max(0, Math.min(view.ms.length - 1, i)));
          }}
        >
          {view.ticks.map((t) => (
            <g key={t}>
              <line
                className="nai-grid"
                x1={PAD.l}
                x2={W - PAD.r}
                y1={view.y(t)}
                y2={view.y(t)}
              />
              <text className="nai-axis" x={W - PAD.r + 6} y={view.y(t) + 3}>
                {rs(t)}
              </text>
            </g>
          ))}
          {view.years.map((yy) => (
            <text
              key={yy.ym}
              className="nai-axis"
              x={view.x(yy.i)}
              y={H - 6}
              textAnchor={view.x(yy.i) < 24 ? "start" : "middle"}
            >
              {yy.ym.slice(0, 4)}
            </text>
          ))}
          <path className="nai-line-max" d={view.max} />
          <path className="nai-line-min" d={view.min} />
          <path className="nai-line-med" d={view.med} />
          <path className="nai-line-price" d={view.price} />
          {hover != null && h ? (
            <g>
              <line
                className="nai-cross"
                x1={view.x(hover)}
                x2={view.x(hover)}
                y1={PAD.t}
                y2={H - PAD.b}
              />
              <circle
                className="nai-dot"
                cx={view.x(hover)}
                cy={view.y(h.close)}
                r={3}
              />
            </g>
          ) : null}
        </svg>
        {hover != null && h ? (
          <div
            className="nai-tip"
            style={{
              left: `${(view.x(hover) / W) * 100}%`,
              transform:
                hover > view.ms.length / 2
                  ? "translateX(-105%)"
                  : "translateX(5%)",
            }}
          >
            <strong>{monLabel(h.ym)}</strong>
            <span>
              Price {rs(h.close)}
              {h.pb != null ? ` · ${M} ${h.pb.toFixed(2)}` : ""}
            </span>
            {h.max != null ? (
              <span>
                Max {rs(h.max)}
                {h.hi
                  ? ` · ${M} ${h.hi.pb.toFixed(2)} (${monLabel(h.hi.ym)})`
                  : ""}
              </span>
            ) : null}
            {h.med != null && h.mid != null ? (
              <span>
                Median {rs(h.med)} · {M} {h.mid.toFixed(2)}
              </span>
            ) : null}
            {h.min != null ? (
              <span>
                Min {rs(h.min)}
                {h.lo
                  ? ` · ${M} ${h.lo.pb.toFixed(2)} (${monLabel(h.lo.ym)})`
                  : ""}
              </span>
            ) : null}
            {h.from && h.to && (h.min != null || h.med != null) ? (
              <span className="nai-tip-win">
                {win(h.from, h.to, h.n, h.ipoSkip)}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="nai-legend">
          <span>
            <i className="nai-key nai-key-price" />
            Price
          </span>
          <span title={`Highest ${M} of the previous 5 years × ${per}`}>
            <i className="nai-key nai-key-max" />
            Max intrinsic value
          </span>
          <span
            title={`Median ${M} of the previous 5 years × ${per}: below it, a comfortable buy`}
          >
            <i className="nai-key nai-key-med" />
            Median
          </span>
          <span title={`Lowest ${M} of the previous 5 years × ${per}`}>
            <i className="nai-key nai-key-min" />
            Min intrinsic value
          </span>
        </div>
      </div>
    </div>
  );
}
