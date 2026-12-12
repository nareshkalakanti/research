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
 *
 * Kept simple: price and the median line by default (min / max behind a toggle), on a log
 * price scale so an early buy zone (Mazagon at ₹120 against ₹2,000 now) stays visible.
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

/** Price ticks for a log scale: 1-2-5 steps in each decade, thinned to about 5. */
function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++)
    for (const k of [1, 2, 5]) {
      const v = k * 10 ** e;
      if (v >= lo && v <= hi) out.push(v);
    }
  if (out.length <= 6) return out;
  const step = Math.ceil(out.length / 5);
  return out.filter((_, i) => i % step === 0);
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
  /** Min / max lines: off by default, the median rule is the main read. */
  const [band, setBand] = useState(false);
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
    const vals = ms
      .flatMap((m) => [m.close, m.med, ...(band ? [m.min, m.max] : [])])
      .filter((v): v is number => v != null && v > 0);
    const lo = Math.min(...vals) * 0.92;
    const hi = Math.max(...vals) * 1.08;
    const x = (i: number) =>
      PAD.l + (i / (ms.length - 1)) * (W - PAD.l - PAD.r);
    // Log scale: equal height for each doubling.
    const L = (v: number) => Math.log(Math.max(v, lo));
    const y = (v: number) =>
      PAD.t + (1 - (L(v) - L(lo)) / (L(hi) - L(lo))) * (H - PAD.t - PAD.b);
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
      ticks: logTicks(lo, hi),
      years,
      price: path((m) => m.close, false),
      min: path((m) => m.min, true),
      max: path((m) => m.max, true),
      med: path((m) => m.med, true),
    };
  }, [ok, band]);

  const bases = (["pb", "ps", "pcf"] as const).filter(
    (b) => b === "pb" || loaded?.[b],
  );
  const switcher = (
    <div className="nai-bar">
      {bases.length > 1 ? (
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
      ) : null}
      <div className="nai-basis">
        <button
          type="button"
          className={band ? "on" : ""}
          onClick={() => setBand((v) => !v)}
          title="Show the min and max lines (lowest and highest multiple of the previous 5 years)"
        >
          Min / Max
        </button>
      </div>
    </div>
  );

  if (!data)
    return <p className="nai-note">Loading intrinsic value…</p>;
  if (!ok)
    return (
      <p className="nai-note">
        Intrinsic value not available:{" "}
        {"error" in data ? data.error : ""}
      </p>
    );
  const n = ok.now;
  const ind = ok.industry;
  if ((!n || !view) && basis === "pb" && ind)
    return (
      <div className="nai">
        {switcher}
        <div className="nai-stats">
          <span className="nai-stat" title={`Latest monthly close, ${monLabel(ind.ym)}. P/B ${(ind.price / ind.b).toFixed(2)}.`}>
            <em>Price</em>
            <b>{rs(ind.price)}</b>
          </span>
          <span
            className="nai-stat"
            title={[
              `Industry band: ${ind.sector} › ${ind.industry}, ${ind.n} peers with 2+ years of P/B (of the ${ind.tried} biggest).`,
              `Each peer's 5-year lowest / median / highest P/B; the band is the median of each across peers: ${ind.lo.toFixed(2)} / ${ind.mid.toFixed(2)} / ${ind.hi.toFixed(2)}.`,
              `× this stock's book value per share ${rs(ind.b)} = ${rs(ind.min)} / ${rs(ind.med)} / ${rs(ind.max)}.`,
              "Used because the stock has under 2 years of its own P/B: the industry's valuation range, not the stock's own.",
              `Peers: ${ind.peers.map((p) => p.t).join(", ")}`,
            ].join("\n")}
          >
            <em>Industry median</em>
            <b>{rs(ind.med)}</b>
          </span>
          <span className="nai-stat" title={`P/B now ${(ind.price / ind.b).toFixed(2)} against the industry band ${ind.lo.toFixed(2)} – ${ind.hi.toFixed(2)}; price at ${Math.round(ind.pos * 100)}% of it (0% min, 100% max).`}>
            <em>
              P/B {(ind.price / ind.b).toFixed(1)} · industry median {ind.mid.toFixed(1)}
            </em>
            <b>{ind.pos < 0 ? "Below industry min" : ind.pos > 1 ? "Above industry max" : ind.price < ind.med ? "Below industry median" : "Above industry median"}</b>
          </span>
          <span className="nai-stat" title={`Industry's lowest P/B ${ind.lo.toFixed(2)} × ${rs(ind.b)}`}>
            <em>Industry min</em>
            <b className="nai-min">{rs(ind.min)}</b>
          </span>
          <span className="nai-stat" title={`Industry's highest P/B ${ind.hi.toFixed(2)} × ${rs(ind.b)}`}>
            <em>Industry max</em>
            <b className="nai-max">{rs(ind.max)}</b>
          </span>
        </div>
        <p className="nai-note">Industry band ({ind.n} peers): the stock has under 2 years of its own P/B history.</p>
      </div>
    );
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
      ? "Below min: buying zone"
      : n.pos > 1
        ? "Above max: selling zone"
        : n.mid == null
          ? `${Math.round(n.pos * 100)}% of the band`
          : n.pb < n.mid
            ? "Below median: comfortable buy"
            : "Above median";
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
    `${M} now ${n.pb.toFixed(2)}${n.mid != null ? ` · 5-year median ${n.mid.toFixed(2)}` : ""}. Below the median: the stock can be bought comfortably.\n` +
    `${win(n.from, n.to, n.n, n.ipoSkip)}.\n` +
    `Band: low ${n.lo.pb.toFixed(2)} (${monLabel(n.lo.ym)}) · high ${n.hi.pb.toFixed(2)} (${monLabel(n.hi.ym)}); price at ${Math.round(n.pos * 100)}% of it (0% min, 100% max).\n` +
    "Above max is a selling zone only with the sector in an up cycle (not measured here).";
  const h = hover != null ? view.ms[hover] : null;
  const perTitle =
    basis === "pcf"
      ? `Operating cash flow per share ${rs(n.b)}, results for ${n.bFrom} (Screener cash flow from operations ÷ shares). March results count from June.`
      : basis === "ps"
        ? `Sales per share ${rs(n.b)}, results for ${n.bFrom} (Screener yearly sales ÷ shares). March results count from June.`
        : (n.bKind === "half"
            ? `Book value per share ${rs(n.b)}, half-year balance sheet for ${n.bFrom} (Screener book value ÷ shares). September results count from December.`
            : n.bKind === "derived"
              ? `Book value per share ${rs(n.b)} for ${n.bFrom}: the next March book less the October–March profit (Screener half-yearly results). September results count from December.`
              : `Book value per share ${rs(n.b)}, results for ${n.bFrom} (Screener book value ÷ shares). March results count from June.`) +
          (ok.screener
            ? `\nScreener's Book Value: ${rs(ok.screener.bv)}${ok.screener.at ? ` (balance sheet ${ok.screener.at})` : ""}` +
              (Math.abs(ok.screener.bv / n.b - 1) > 0.15
                ? " · differs by more than 15% from ours"
                : " · matches ours within 15%")
            : "");

  return (
    <div className="nai">
      {switcher}
      <div className="nai-stats">
        <span
          className="nai-stat"
          title={`Latest monthly close, ${monLabel(n.ym)}. ${M} ${n.pb.toFixed(2)}.`}
        >
          <em>Price</em>
          <b>{rs(n.price)}</b>
        </span>
        {n.mid != null && n.med != null ? (
          <span
            className="nai-stat"
            title={`Median ${M}, ${win(n.from, n.to, n.n, n.ipoSkip)}: ${n.mid.toFixed(2)}\n× ${perTitle}\n= ${rs(n.med)}. Below it the stock can be bought comfortably.`}
          >
            <em>Median</em>
            <b>{rs(n.med)}</b>
          </span>
        ) : null}
        <span className="nai-stat" title={zoneTitle}>
          <em>
            {M} {n.pb.toFixed(1)}
            {n.mid != null ? ` · median ${n.mid.toFixed(1)}` : ""}
          </em>
          <b>{zone}</b>
        </span>
        {band ? (
          <>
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
          </>
        ) : null}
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
          {band ? (
            <>
              <path className="nai-line-max" d={view.max} />
              <path className="nai-line-min" d={view.min} />
            </>
          ) : null}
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
            {band && h.max != null ? (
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
            {band && h.min != null ? (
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
          <span
            title={`Median ${M} of the previous 5 years × ${per}: below it, a comfortable buy`}
          >
            <i className="nai-key nai-key-med" />
            Median
          </span>
          {band ? (
            <>
              <span title={`Highest ${M} of the previous 5 years × ${per}`}>
                <i className="nai-key nai-key-max" />
                Max
              </span>
              <span title={`Lowest ${M} of the previous 5 years × ${per}`}>
                <i className="nai-key nai-key-min" />
                Min
              </span>
            </>
          ) : null}
          <span className="nai-legend-note">Log price scale</span>
        </div>
      </div>
    </div>
  );
}
