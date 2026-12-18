"use client";

import type { ExpandQuarterData } from "@/lib/use-expand-quarters";
import {
  epsFromQuarterPanel,
  epsPeriodsPerYear,
  FORWARD_PE_NM,
  formatPeDisplay,
  forwardPeClass,
  epsYoy as epsYoyOf,
  forwardPeRunRate,
} from "@/lib/valuation";

/**
 * Compact header stat: P/E and Fwd PE (latest result's EPS × 4 for quarterly
 * filers, × 2 for half-yearly; the trailing year if the latest is a loss).
 */
export function NapkinPeStrip({
  data,
  pe,
  ttmEps,
}: {
  data: ExpandQuarterData;
  /** Trailing P/E as displayed in the Napkin overview. */
  pe?: string | null;
  /** Trailing 12-month EPS — negative means P/E is a loss, not missing. */
  ttmEps?: number | null;
}) {
  const fpe = data.forward_pe;
  const loading = data.loading && !data.panel;
  const fpeNm = fpe != null && fpe >= FORWARD_PE_NM;
  // 999 = loss-making (no positive EPS run-rate) or a real PE above 500.
  const qEps = data.panel ? epsFromQuarterPanel(data.panel) : [];
  const perYear = data.panel ? epsPeriodsPerYear(data.panel.labels) : 4;
  const fpeLoss = fpeNm && qEps.length > 0 && forwardPeRunRate(qEps, perYear) == null;
  const peMissing = !pe || pe === "N/A" || pe === "N/Ax";
  const peLoss = peMissing && ttmEps != null && ttmEps < 0;
  const yoy = data.panel ? epsYoyOf(data.panel) : null;
  // A loss a year ago: as Screener, the change ÷ the size of the loss (−₹2.06 → ₹0.91 = +144%).
  const lossBase = !!(yoy?.latest && yoy.yearAgo && yoy.yearAgo.eps < 0);
  const epsYoy =
    yoy?.growth ??
    (lossBase ? Math.round(((yoy!.latest!.eps - yoy!.yearAgo!.eps) / Math.abs(yoy!.yearAgo!.eps)) * 1000) / 10 : null);

  return (
    <div className="napkin-pe-strip" aria-busy={loading}>
      <div
        className="napkin-pe-stat"
        title={peLoss ? "Loss-making" : undefined}
      >
        <span className="napkin-pe-stat-label">P/E</span>
        <span className={`napkin-pe-stat-num${peLoss ? " fpe-bad" : ""}`}>
          {peLoss ? "Loss" : peMissing ? "—" : pe}
        </span>
      </div>
      <div
        className="napkin-pe-stat"
        title={fpeLoss ? "Loss-making" : undefined}
      >
        <span className="napkin-pe-stat-label">Fwd PE</span>
        <span
          className={`napkin-pe-stat-num ${
            fpe == null ? "fpe-na" : forwardPeClass(fpe)
          }`}
        >
          {loading
            ? "…"
            : fpe == null
              ? "—"
              : fpeLoss
                ? "Loss"
                : fpeNm
                  ? "N/M"
                  : formatPeDisplay(fpe)}
        </span>
      </div>
      <div
        className="napkin-pe-stat"
        title={
          yoy?.latest && yoy.yearAgo
            ? `EPS growth YoY: ${yoy.latest.label} ₹${yoy.latest.eps} vs ${yoy.yearAgo.label} ₹${yoy.yearAgo.eps}${
                lossBase ? `\n${yoy.latest.eps > 0 ? "Loss → profit" : "Still a loss"}: change ÷ size of the loss (as Screener)` : ""
              }`
            : yoy?.reason ?? undefined
        }
      >
        <span className="napkin-pe-stat-label">EPS YoY</span>
        <span
          className={`napkin-pe-stat-num ${
            epsYoy == null ? "fpe-na" : epsYoy >= 0 ? "fpe-good" : "fpe-bad"
          }`}
        >
          {loading
            ? "…"
            : epsYoy != null
              ? `${epsYoy > 0 ? "+" : ""}${epsYoy.toFixed(1)}%`
              : "—"}
        </span>
      </div>
    </div>
  );
}
