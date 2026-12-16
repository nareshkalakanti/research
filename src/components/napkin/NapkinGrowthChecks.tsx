"use client";

import { useMemo } from "react";
import { napkinGrowth, patTtmGrowthFromQuarters } from "@/lib/napkin/growth";
import type { NapkinResearch } from "@/lib/napkin/types";
import type { QuarterPanel } from "@/lib/quarter-panel";

/**
 * Napkin growth checks (Evaluation's Growth bubble): revenue YoY, PAT growth, EPS YoY,
 * EPS 3Y (rules in NAPKIN_GROWTH). PAT uses the last 4 quarters vs the 4 before when the
 * quarter panel has them; otherwise the latest year vs the year before.
 */
export function useNapkinGrowth(growth: NapkinResearch["growth"], panel: QuarterPanel | null) {
  return useMemo(() => {
    if (!growth?.checks?.length) return null;
    const val = (id: string) => growth.checks.find((c) => c.id === id)?.value ?? null;
    const np = panel?.rows.find((r) => r.label === "Net Profit")?.values ?? null;
    return napkinGrowth({
      revenue_yoy: val("revenue_yoy"),
      pat_ttm: patTtmGrowthFromQuarters(np),
      pat_yoy: val("pat_yoy") ?? val("pat_ttm"),
      eps_yoy: val("eps_yoy"),
      eps_cagr_3y: val("eps_cagr_3y"),
    });
  }, [growth, panel]);
}
