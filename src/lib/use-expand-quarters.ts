"use client";

import { useEffect, useRef, useState } from "react";
import type { EarnAnnualSeries } from "@/lib/earn-annual";
import type { PanelYoY, QuarterExtraMetrics, QuarterPanel } from "@/lib/quarter-panel";

export type ExpandQuarterData = {
  panel: QuarterPanel | null;
  /** Annual sales / PAT / OP in ₹ Cr for Revenue vs Earnings toggle. */
  annual: EarnAnnualSeries | null;
  forward_pe: number | null;
  yoy: PanelYoY | null;
  extras: QuarterExtraMetrics | null;
  source: string | null;
  loading: boolean;
  error: string | null;
  /** Data check warning for the chart (mismatch with annual report, jumps, stale). */
  warning?: string | null;
};

/**
 * Loads quarters when expanded. Collapse must not cancel or clear — task keeps
 * running in the background and results apply when ready.
 */
export function useExpandQuarters(
  ticker: string,
  market: string | null | undefined,
  price: number | null | undefined,
  enabled: boolean,
): ExpandQuarterData {
  const [panel, setPanel] = useState<QuarterPanel | null>(null);
  const [annual, setAnnual] = useState<EarnAnnualSeries | null>(null);
  const [forwardPe, setForwardPe] = useState<number | null>(null);
  const [yoy, setYoy] = useState<PanelYoY | null>(null);
  const [extras, setExtras] = useState<QuarterExtraMetrics | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const genRef = useRef(0);
  const paramsRef = useRef({ ticker, market, price });

  // Invalidate in-flight work only when identity params change (not on minimise)
  useEffect(() => {
    const prev = paramsRef.current;
    const changed =
      prev.ticker !== ticker ||
      prev.market !== market ||
      prev.price !== price;
    const identityChanged =
      prev.ticker !== ticker || prev.market !== market;
    paramsRef.current = { ticker, market, price };
    if (!changed) return;
    genRef.current += 1;
    // New stock: drop the previous stock's panel so its score / Fwd PE never
    // show under the new name (or stick there if the new fetch fails).
    // A price-only change keeps the panel while it refreshes.
    if (!ticker || identityChanged) {
      setPanel(null);
      setAnnual(null);
      setForwardPe(null);
      setYoy(null);
      setExtras(null);
      setSource(null);
      setWarning(null);
      setLoading(false);
      setError(null);
    }
  }, [ticker, market, price]);

  useEffect(() => {
    if (!enabled || !ticker) return;

    const gen = ++genRef.current;
    setLoading(true);
    setError(null);

    const params = new URLSearchParams({ ticker });
    if (market) params.set("market", market);
    if (price != null && Number.isFinite(price) && price > 0) {
      params.set("price", String(price));
    }

    void fetch(`/api/quarters?${params}`, { signal: AbortSignal.timeout(90_000) })
      .then(async (r) => {
        const j = (await r.json()) as {
          ok?: boolean;
          quarters?: QuarterPanel | null;
          annual?: EarnAnnualSeries | null;
          forward_pe?: number;
          yoy?: PanelYoY | null;
          extras?: QuarterExtraMetrics | null;
          source?: string;
          error?: string;
          warning?: string | null;
        };
        if (gen !== genRef.current) return;
        if (!r.ok || j.ok === false) {
          setPanel(null);
          setAnnual(null);
          setForwardPe(null);
          setYoy(null);
          setExtras(null);
          setSource(null);
          setWarning(null);
          setError(j.error || "Could not load quarters");
          return;
        }
        setAnnual(j.annual?.labels?.length ? j.annual : null);
        if (!j.quarters?.labels?.length) {
          setPanel(null);
          setForwardPe(j.forward_pe ?? null);
          setYoy(j.yoy ?? null);
          setExtras(j.extras ?? null);
          setSource(j.source ?? null);
          setWarning(null);
          setError(j.annual?.labels?.length ? null : j.error || "No quarterly data available");
          return;
        }
        setPanel(j.quarters ?? null);
        setForwardPe(j.forward_pe ?? null);
        setYoy(j.yoy ?? null);
        setExtras(j.extras ?? null);
        setSource(j.source ?? null);
        setWarning(j.warning ?? null);
      })
      .catch(() => {
        if (gen === genRef.current) {
          setError("Could not load quarters");
        }
      })
      .finally(() => {
        if (gen === genRef.current) setLoading(false);
      });
  }, [ticker, market, price, enabled]);

  return {
    panel,
    annual,
    forward_pe: forwardPe,
    yoy,
    extras,
    source,
    loading,
    error,
    warning,
  };
}
