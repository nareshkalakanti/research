"use client";

import { useEffect, useState } from "react";
import { napkinMetric, parseDisplayedMoney } from "@/lib/napkin/format";
import type { NapkinResearch } from "@/lib/napkin/types";
import {
  RDCF_DISCOUNT,
  RDCF_MARGIN,
  RDCF_MAX_G,
  RDCF_MIN_G,
  RDCF_TERMINAL_GROWTH,
  RDCF_YEARS,
  RDCF_MARGIN_YEARS,
  rdcfFairValue,
  rdcfImpliedCagr,
  type RdcfOwnMargin,
} from "@/lib/napkin/reverse-dcf";

/** "₹16,979 Cr" → 16979. */
function crOf(s: string): number | null {
  if (!/\bcr\b/i.test(s)) return null;
  const n = Number(s.replace(/[₹,]|cr/gi, "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

const pct = (r: number, d = 2) => `${(r * 100).toFixed(d)}%`;
/** Whole rupees, as the other Napkin stats. */
const rs = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const rupee = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Napkin › Reverse DCF: the revenue CAGR the price implies, and a slider to try others. */
export function NapkinReverseDcf({ data }: { data: NapkinResearch }) {
  const price = parseDisplayedMoney(napkinMetric(data.overview, "price"));
  const mcapCr = crOf(napkinMetric(data.overview, "mcap"));
  // Latest full-year revenue: the annual series (exact), else the overview figure.
  const lastAnnual = [...(data.annuals ?? [])].reverse().find((a) => a.revenue != null && a.revenue > 0);
  const revenueCr = lastAnnual ? lastAnnual.revenue! / 1e7 : crOf(napkinMetric(data.overview, "revenue"));
  const fy = napkinMetric(data.overview, "rev_fy");
  const sharesCr = price && mcapCr ? mcapCr / price : null;
  const [g, setG] = useState<number | null>(null);
  // The stock's own margin (median of its last 5 full years); undefined while loading, null when it has none.
  const [own, setOwn] = useState<RdcfOwnMargin | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    fetch(`/api/napkin/margin?ticker=${encodeURIComponent(data.ticker)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok?: boolean; own?: RdcfOwnMargin | null }) => live && setOwn(j.ok ? (j.own ?? null) : null))
      .catch(() => live && setOwn(null));
    return () => {
      live = false;
    };
  }, [data.ticker]);
  const margin = own ? own.margin : RDCF_MARGIN;

  if (!price || !revenueCr || !sharesCr) {
    return <p className="nai-note">Reverse DCF needs price, market cap and annual revenue.</p>;
  }
  if (own === undefined) return <p className="nai-note">Loading margins…</p>;
  // Banks, lenders and insurers report no operating margin: a revenue × margin DCF doesn't describe them.
  if (own === null && /financ/i.test(data.sector || "")) {
    return <p className="nai-note">No reverse DCF for banks, lenders and insurers: they have no operating margin to value revenue on.</p>;
  }
  if (!(margin > 0)) {
    return (
      <p className="nai-note">
        No reverse DCF: the median operating margin over the last {RDCF_MARGIN_YEARS} years is {pct(margin, 1)}, so no growth rate makes
        the business worth its price on margins.
      </p>
    );
  }
  const implied = rdcfImpliedCagr(revenueCr, sharesCr, price, margin);
  const marginTitle = own
    ? `Median operating margin (operating profit ÷ sales), last ${own.years.length} full years:\n${own.years
        .map((y) => `${y.fy} ${pct(y.opm, 1)}`)
        .join(" · ")}`
    : "Fewer than 3 full years of results: Tradl's flat 9%";
  // The slider reaches the implied rate when it falls outside 0–50% (e.g. a slow grower priced for 4%).
  const lo = Math.min(RDCF_MIN_G, implied != null ? Math.floor(implied * 100) / 100 : RDCF_MIN_G);
  const hi = Math.max(RDCF_MAX_G, implied != null ? Math.ceil(implied * 100) / 100 : RDCF_MAX_G);
  const clamp = (x: number) => Math.min(hi, Math.max(lo, x));
  const at = g ?? (implied != null ? clamp(implied) : 0.15);
  const fair = rdcfFairValue(revenueCr, sharesCr, at, margin);
  const gap = fair / price - 1;

  const moved = g != null && Math.abs(gap) >= 0.005;

  return (
    <div className="nai rdcf">
      <div className="nai-stats">
        <span className="nai-stat" title="Current price">
          <em>Price</em>
          <b>{rs(price)}</b>
        </span>
        <span
          className="nai-stat"
          title={
            implied == null
              ? "No revenue growth between −50% and 200% a year explains the price."
              : `At ${rupee(price)} the business is worth its price if revenue grows ${pct(implied)} a year for ${RDCF_YEARS} years, on its own margin.`
          }
        >
          <em>Revenue CAGR priced in · {RDCF_YEARS}Y</em>
          <b>{implied == null ? "—" : pct(implied, 1)}</b>
        </span>
        <span className="nai-stat" title={marginTitle}>
          <em>{own ? `Margin · ${own.years.length}Y median` : "Margin · default"}</em>
          <b>{pct(margin, 1)}</b>
        </span>
        <span
          className="nai-stat"
          title={`Value at ${pct(at)} revenue CAGR: ${rupee(fair)}${moved ? ` (${gap > 0 ? "+" : ""}${pct(gap, 1)} vs price)` : ""}`}
        >
          <em>Fair value at {pct(at, 1)}</em>
          <b className={moved ? (gap > 0 ? "nai-min" : "nai-max") : undefined}>
            {rs(fair)}
            {moved ? <small className="rdcf-gap"> {gap > 0 ? "+" : ""}{pct(gap, 0)}</small> : null}
          </b>
        </span>
      </div>
      <div className="rdcf-try">
        <span className="rdcf-try-k">Try a revenue CAGR</span>
        <span className="rdcf-try-end">{pct(lo, 0)}</span>
        <input
          type="range"
          min={lo * 100}
          max={hi * 100}
          step={0.1}
          value={at * 100}
          onChange={(e) => setG(Number(e.target.value) / 100)}
          aria-label="Revenue CAGR"
        />
        <span className="rdcf-try-end">{pct(hi, 0)}</span>
        {implied != null && g != null ? (
          <button type="button" className="link-btn rdcf-reset" onClick={() => setG(null)}>
            Back to priced in
          </button>
        ) : null}
      </div>
      <p className="nai-legend rdcf-foot">
        Discount rate {pct(RDCF_DISCOUNT, 0)} · margin on revenue each year · terminal growth {pct(RDCF_TERMINAL_GROWTH, 0)} ·{" "}
        {fy !== "N/A" ? `${fy} ` : ""}revenue ₹{revenueCr.toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr · {sharesCr.toFixed(2)} Cr
        shares · no cash or debt adjustment. A calculation, not a target.
      </p>
    </div>
  );
}
