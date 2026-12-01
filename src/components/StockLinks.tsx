"use client";

import { NapkinLink } from "@/components/NapkinLink";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";

/**
 * Chips beside a company: + (Portfolio) and NP (Napkin).
 * TradingView is the company name / ticker link, not a third chip.
 */
export function StockLinks({ ticker }: { ticker: string; market?: string | null }) {
  return (
    <>
      <ReviewPlusButton ticker={ticker} />
      <NapkinLink ticker={ticker} />
    </>
  );
}
