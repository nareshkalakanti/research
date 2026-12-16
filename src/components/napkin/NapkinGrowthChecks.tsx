"use client";

import { useMemo } from "react";
import { QfCard } from "@/components/napkin/NapkinQualityFlags";
import { napkinGrowth, patTtmGrowthFromQuarters } from "@/lib/napkin/growth";
import type { QfCheck } from "@/lib/napkin/quality-flags";
import type { NapkinResearch } from "@/lib/napkin/types";
import type { QuarterPanel } from "@/lib/quarter-panel";

/**
 * Napkin growth checks: revenue YoY, PAT growth, EPS YoY, EPS 3Y (rules in NAPKIN_GROWTH).
 * PAT uses the last 4 quarters vs the 4 before when the quarter panel has them;
 * otherwise the latest year vs the year before.
 */
/** The four growth checks, with PAT from the last 4 quarters when the panel has them. */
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

export function NapkinGrowthChecks({
  growth,
  panel,
}: {
  growth: NapkinResearch["growth"];
  panel: QuarterPanel | null;
}) {
  const g = useNapkinGrowth(growth, panel);

  if (!g) return <p className="qf-msg">No growth figures for this stock yet.</p>;
  const checks: QfCheck[] = g.checks.map((c) => ({
    id: c.id,
    label: c.label,
    rule: c.threshold,
    value: c.display,
    verdict: c.verdict,
    note:
      c.id === "pat_ttm"
        ? "Last 4 quarters vs the 4 before"
        : c.id === "pat_yoy" || c.id === "revenue_yoy" || c.id === "eps_yoy"
          ? "Latest year vs the year before"
          : c.id === "eps_cagr_3y"
            ? "3-year CAGR"
            : undefined,
  }));
  return (
    <QfCard
      checks={checks}
      kind="quality"
      startOpen
      headline={
        <>
          <span className="seven-rule-score-num">{g.passed}</span>
          <span className="seven-rule-score-denom">/ {g.scored} checks</span>
        </>
      }
      rating={
        !g.scored
          ? { label: "No data", cls: "seven-rule-rating--hold" }
          : g.passed === g.scored
            ? { label: "Strong", cls: "seven-rule-rating--buy" }
            : g.passed >= Math.ceil(g.scored / 2)
              ? { label: "Mixed", cls: "seven-rule-rating--hold" }
              : { label: "Weak", cls: "seven-rule-rating--sell" }
      }
    />
  );
}
