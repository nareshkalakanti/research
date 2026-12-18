/**
 * CWA 2 Sigma (weekly), as read from the TradingView indicator's inputs:
 *   Bollinger (close, 50, 2) · EMA 100 · ATR 14 × 1.8 · stop loss 20%.
 *
 * Buy  — out of a trade, the close breaks above the upper band (it was at or
 *        below it the bar before). The 100 EMA is not a buy filter: COHANCE
 *        bought at 573.15 (Dec 2026) with the EMA at ~595.
 * SL   — the highest of: last bar's close − 1.8 × last bar's ATR (set fresh each
 *        bar), the 100 EMA, and 20% below the buy. AXISBANK 2026-12: SL 1347.0 =
 *        1467.5 − 1.8 × 66.9; COHANCE: SL 594.2 = the EMA; MARKSANS: the EMA exit
 *        sells Aug 2025 at 178.6, then Buy 246.2 May 2026, SL 242.8.
 * Sell — a weekly close below the SL. TradingView fills the exit the next week,
 *        so a close below the SL on the latest week still shows the trade open
 *        (COHANCE 18 Dec 2026: close 565.05 under SL 594.2, Dashboard still open).
 * No new buy until after a sell. Pure: bars in, dates out.
 */
import { atr, bollingerBands, ema, type Bar } from "./indicators";

export const CWA = {
  bbPeriod: 50,
  bbWidth: 2,
  emaPeriod: 100,
  atrPeriod: 14,
  atrFactor: 1.8,
  stopPct: 20,
} as const;

export type CwaSell = { date: string; reason: "trail" | "stop" | "ema" };

/**
 * The trade still open after the last bar — TradingView's Dashboard: Buy (entry
 * close), SL for the latest bar (the higher of the ATR stop and the 20% stop).
 */
export type CwaOpen = { date: string; entry: number; sl: number };

export function cwaSigmaTrades(bars: Bar[]): { buys: string[]; sells: CwaSell[]; open: CwaOpen | null } {
  const buys: string[] = [];
  const sells: CwaSell[] = [];
  if (bars.length < CWA.bbPeriod + 2) return { buys, sells, open: null };
  const closes = bars.map((b) => b.close);
  const { upper } = bollingerBands(closes, CWA.bbPeriod, CWA.bbWidth);
  const emaV = ema(closes, CWA.emaPeriod);
  const atrV = atr(bars, CWA.atrPeriod);

  let inTrade = false;
  let entry = 0;
  let entryDate = "";
  let sl = 0;
  for (let k = 1; k < bars.length; k++) {
    const c = closes[k]!;
    const a = atrV[k];
    if (!inTrade) {
      const u = upper[k];
      const pu = upper[k - 1];
      const e = emaV[k];
      if (u == null || pu == null || a == null) continue;
      if (c > u && closes[k - 1]! <= pu) {
        buys.push(bars[k]!.date);
        inTrade = true;
        entry = c;
        entryDate = bars[k]!.date;
        const e = emaV[k];
        // Stop for the next bar: this close − 1.8 × this ATR, the EMA, or the 20% stop.
        sl = Math.max(c - CWA.atrFactor * a, entry * (1 - CWA.stopPct / 100), e ?? -Infinity);
      }
      continue;
    }
    // In a trade: this close against the stop (last week's close and ATR, this week's EMA).
    const pa = atrV[k - 1];
    const atrStop = pa != null ? closes[k - 1]! - CWA.atrFactor * pa : -Infinity;
    const hard = entry * (1 - CWA.stopPct / 100);
    const e = emaV[k] ?? -Infinity;
    sl = Math.max(atrStop, hard, e);
    // The exit fills the week after the close below the SL: not yet on the latest week.
    if (c < sl && k < bars.length - 1) {
      const reason = sl === atrStop ? "trail" : sl === hard ? "stop" : "ema";
      sells.push({ date: bars[k]!.date, reason });
      inTrade = false;
    }
  }
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return { buys, sells, open: inTrade ? { date: entryDate, entry: r1(entry), sl: r1(sl) } : null };
}
