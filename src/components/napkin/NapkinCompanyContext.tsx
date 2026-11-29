"use client";

import { useMemo } from "react";
import { NapkinFundHolders } from "@/components/napkin/NapkinFundHolders";
import { NapkinScorecard } from "@/components/napkin/NapkinScorecard";
import { NapkinPortfolioEval } from "@/components/napkin/NapkinPortfolioEval";
import { NapkinPeriodChart } from "@/components/napkin/NapkinPeriodChart";
import { useQualityFlags } from "@/components/napkin/NapkinQualityFlags";
import { quarterRankFromPanel } from "@/lib/quarter-rank";
import { sevenRuleFromPanel } from "@/lib/seven-rule-score";
import type { ExpandQuarterData } from "@/lib/use-expand-quarters";

export function NapkinCompanyContext({
  ticker,
  exchange,
  price,
  roe,
  roce,
  qtr,
  revenueLabel,
  revenueFyLabel,
  mcapLabel,
  ebitdaMarginLabel,
}: {
  /** Quarter data loaded once by the panel (shared with the P/E strip). */
  qtr: ExpandQuarterData;
  ticker: string;
  exchange?: string | null;
  price: number | null;
  roe?: number | null;
  roce?: number | null;
  revenueLabel?: string | null;
  revenueFyLabel?: string | null;
  mcapLabel?: string | null;
  ebitdaMarginLabel?: string | null;
}) {
  const market = (exchange || "").trim() || null;
  const sevenRule = useMemo(
    () =>
      qtr.panel
        ? sevenRuleFromPanel(qtr.panel, { roe: roe ?? null, roce: roce ?? null })
        : null,
    [qtr.panel, roe, roce],
  );

  const qrank = useMemo(
    () => (qtr.panel?.labels?.length ? quarterRankFromPanel(qtr.panel, qtr.yoy) : null),
    [qtr.panel, qtr.yoy],
  );
  const quality = useQualityFlags(ticker);

  return (
    <>
      <div className="napkin-sheet-section">
        <NapkinPeriodChart ticker={ticker} market={market} />
      </div>

      <NapkinFundHolders ticker={ticker} />

      <NapkinScorecard
        sevenRule={sevenRule}
        qrank={qrank}
        qtr={qtr}
        price={price}
        quality={quality.q}
        qualityReady={quality.ready}
        ticker={ticker}
        market={market}
      />

      <NapkinPortfolioEval
        ticker={ticker}
        revenueLabel={revenueLabel}
        revenueFyLabel={revenueFyLabel}
        mcapLabel={mcapLabel}
        ebitdaMarginLabel={ebitdaMarginLabel}
      />
    </>
  );
}
