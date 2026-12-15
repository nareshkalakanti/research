"use client";

import { useEffect, useState } from "react";

/**
 * Napkin top card: where the market and this stock's industry stand, on the same
 * readings as Value › Upcycle / Downcycle (breadth: stocks above vs below their 50-day
 * average), Value › Industry cycle (median 3Y / 5Y return) and Sector Trend (the stock's
 * basket vs the Nifty 500). Facts only; the workings are in hover.
 */

type Breadth = { n: number; above: number; below: number; score: number };
type CycleStatus = "deep_out" | "out" | "extreme_hot" | "hot" | "neutral" | "few" | "no_history";
type Resp =
  | { ok: false; error: string }
  | {
      ok: true;
      as_of: string | null;
      rules: { wind: { favour: number; out: number; minStocks: number; smaDays: number }; cycle: Record<string, number> };
      industry_name: string | null;
      sector_name: string | null;
      market: Breadth | null;
      industry: Breadth | null;
      cycle: { status: CycleStatus; ret3y: number | null; ret5y: number | null; n: number } | null;
      trend: {
        as_of: string | null;
        label: string;
        n: number;
        r1m: number | null;
        r3m: number | null;
        r1y: number | null;
        bench: { r1m: number | null; r3m: number | null; r1y: number | null };
        entering: boolean;
      } | null;
    };

/** Same labels as Value › Industry cycle. */
const CYCLE_LABEL: Record<CycleStatus, string> = {
  deep_out: "Deep out of favour",
  out: "Out of favour",
  neutral: "Neutral",
  hot: "Hot",
  extreme_hot: "Extremely hot",
  few: "Too few companies",
  no_history: "Not enough history",
};

const pct = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);

function signal(b: Breadth, band: number, min: number): { label: string; tone: "up" | "down" | "neu" } {
  if (b.n < min) return { label: "Too few stocks", tone: "neu" };
  if (b.score >= band) return { label: "Upcycle", tone: "up" };
  if (b.score <= -band) return { label: "Downcycle", tone: "down" };
  return { label: "Neutral", tone: "neu" };
}

/** 0–2 scale, Neutral at 1.00 (Value page's reading). */
const score = (b: Breadth) => (1 + b.score).toFixed(2);

function breadthTitle(what: string, b: Breadth, band: number, smaDays: number, asOf: string | null): string {
  return [
    `${what}: ${b.above} of ${b.n} stocks above their ${smaDays}-day average, ${b.below} below${asOf ? ` (${asOf})` : ""}.`,
    `Score 1 + (above − below) ÷ n = ${score(b)}.`,
    `Upcycle at ${(1 + band).toFixed(2)} or more, Downcycle at ${(1 - band).toFixed(2)} or less, Neutral between.`,
  ].join("\n");
}

export function NapkinCycle({ ticker }: { ticker: string }) {
  const [res, setRes] = useState<{ t: string; data: Resp } | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch(`/api/napkin/cycle?ticker=${encodeURIComponent(ticker)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: Resp) => alive && setRes({ t: ticker, data: j }))
      .catch((e) => alive && setRes({ t: ticker, data: { ok: false, error: String(e) } }));
    return () => {
      alive = false;
    };
  }, [ticker]);

  const data = res?.t === ticker ? res.data : null;
  if (!data) return <div className="napkin-cycle napkin-cycle--loading">Market and sector cycle…</div>;
  if (!data.ok) return <div className="napkin-cycle napkin-cycle--loading">Cycle not available: {data.error}</div>;

  const { wind } = data.rules;
  const m = data.market ? signal(data.market, wind.favour, wind.minStocks) : null;
  const ind = data.industry ? signal(data.industry, wind.favour, wind.minStocks) : null;
  const t = data.trend;

  // Long-term status tone: out of favour reads down, hot reads up (both are facts, not advice).
  const cycTone = (st: CycleStatus): Tone =>
    st === "deep_out" || st === "out" ? "down" : st === "hot" || st === "extreme_hot" ? "up" : "neu";
  // Sector Trend: the Cycle Map page's four groups vs the Nifty 500.
  const trendTag = (() => {
    if (!t || t.r3m == null || t.r1y == null || t.bench.r3m == null || t.bench.r1y == null) return null;
    const above3 = t.r3m > t.bench.r3m;
    const above1 = t.r1y >= t.bench.r1y;
    if (t.entering) return { label: "Entering upcycle", tone: "up" as Tone };
    if (above3 && above1) return { label: "Leading", tone: "up" as Tone };
    if (above3) return { label: "Improving", tone: "up" as Tone };
    if (above1) return { label: "Weakening", tone: "down" as Tone };
    return { label: "Lagging", tone: "down" as Tone };
  })();
  const num = (v: number | null) => <b className={`napkin-cyc-n napkin-cyc-n--${v == null ? "neu" : v >= 0 ? "up" : "down"}`}>{pct(v)}</b>;

  return (
    <div className="napkin-cycle" role="group" aria-label="Market and sector cycle">
      <div className="napkin-cycle-cell">
        <em>Market</em>
        {m && data.market ? (
          <Tag tone={m.tone} title={breadthTitle("Full Market", data.market, wind.favour, wind.smaDays, data.as_of)}>
            {m.label}
          </Tag>
        ) : (
          <span className="vx-hint">—</span>
        )}
      </div>

      <div className="napkin-cycle-cell">
        <em title={data.sector_name ? `${data.sector_name} › ${data.industry_name}` : undefined}>
          Industry · {data.industry_name ?? "not classified"}
        </em>
        <span className="napkin-cycle-pair">
          {ind && data.industry ? (
            <Tag
              tone={ind.tone}
              title={`Short term (breadth).\n${breadthTitle(data.industry_name ?? "Industry", data.industry, wind.favour, wind.smaDays, data.as_of)}`}
            >
              <small>Now</small> {ind.label}
            </Tag>
          ) : null}
          {data.cycle ? (
            <Tag
              tone={cycTone(data.cycle.status)}
              title={[
                "Long term (Industry cycle).",
                `Average company return a year (5+ companies: top and bottom 10% left out): 3Y ${pct(data.cycle.ret3y)} · 5Y ${pct(data.cycle.ret5y)} (${data.cycle.n} ${data.cycle.n === 1 ? "company" : "companies"}${data.cycle.n < 3 ? ": a thin read" : ""}).`,
                "Deep out of favour: 5Y < 2% · Out: 3Y < 0% · Extremely hot: 5Y > 35% · Hot: 3Y > 25% · else Neutral.",
              ].join("\n")}
            >
              <small>3–5Y</small> {CYCLE_LABEL[data.cycle.status]}
            </Tag>
          ) : null}
          {!ind && !data.cycle ? <span className="vx-hint">—</span> : null}
        </span>
      </div>

      <div className="napkin-cycle-cell">
        <em title={t ? `Sector Trend basket: ${t.label} (${t.n} stocks), equal weight` : undefined}>
          Sector Trend{t ? ` · ${t.label}` : ""}
        </em>
        {t ? (
          <span
            className="napkin-cycle-pair"
            title={[
              `${t.label} (${t.n} stocks) vs Nifty 500${t.as_of ? `, to ${t.as_of}` : ""}:`,
              `1M ${pct(t.r1m)} vs ${pct(t.bench.r1m)}`,
              `3M ${pct(t.r3m)} vs ${pct(t.bench.r3m)}`,
              `1Y ${pct(t.r1y)} vs ${pct(t.bench.r1y)}`,
              "Leading: 3M and 1Y above the Nifty · Improving: 1Y below, 3M above · Weakening: 1Y above, 3M below · Lagging: both below.",
              "Entering upcycle: Improving and up over 1M (3+ stocks).",
            ].join("\n")}
          >
            {trendTag ? <Tag tone={trendTag.tone}>{trendTag.label}</Tag> : null}
            <span className="napkin-cycle-num">3M {num(t.r3m)}</span>
            <span className="napkin-cycle-num">1Y {num(t.r1y)}</span>
            <span className="napkin-cycle-vs">Nifty {pct(t.bench.r3m)} / {pct(t.bench.r1y)}</span>
          </span>
        ) : (
          <span className="vx-hint">Not in a Sector Trend basket</span>
        )}
      </div>
    </div>
  );
}

type Tone = "up" | "down" | "neu";
/** Coloured tag: green up, red down, grey neutral (meaning only). */
function Tag({ tone, title, children }: { tone: Tone; title?: string; children: React.ReactNode }) {
  return (
    <span className={`napkin-cyc-tag napkin-cyc-tag--${tone}`} title={title}>
      <i aria-hidden />
      {children}
    </span>
  );
}
