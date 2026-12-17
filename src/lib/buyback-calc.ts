/**
 * Buyback returns — the user's buyback sheet, formula for formula.
 * All percents are percent points (1.79 = 1.79%). Pure: no I/O.
 *
 *   General acceptance   = buyback% × (1 − small holding%) ÷ participation%
 *   Small acceptance     = 15% × buyback% ÷ (small holding% × participation%)
 *                          (15% of a buyback is reserved for small shareholders)
 *   Expected money       = (acceptance × buyback price + (1 − acceptance) × post price − pre price) ÷ pre price
 *
 * Acceptance is not capped at 100% (as in the sheet).
 */

export type BuybackInput = {
  buyback_pct: number | null;
  small_pct: number | null;
  participation_pct: number | null;
  pre_price: number | null;
  buyback_price: number | null;
  post_price: number | null;
};

export type BuybackCalc = {
  general_accept_pct: number | null;
  small_accept_pct: number | null;
  general_return_pct: number | null;
  small_return_pct: number | null;
};

/** Step 7 of the sheet: apply when the small shareholder return is above this. */
export const BUYBACK_APPLY_PCT = 8;
/** Share of a buyback reserved for small shareholders (SEBI). */
export const SMALL_RESERVE = 0.15;

const ok = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

export function buybackCalc(r: BuybackInput): BuybackCalc {
  const b = ok(r.buyback_pct) ? r.buyback_pct / 100 : null;
  const s = ok(r.small_pct) ? r.small_pct / 100 : null;
  const p = ok(r.participation_pct) && r.participation_pct > 0 ? r.participation_pct / 100 : null;
  const gen = b != null && s != null && p != null ? (b * (1 - s)) / p : null;
  const small = b != null && s != null && s > 0 && p != null ? (SMALL_RESERVE * b) / (s * p) : null;
  const ret = (acc: number | null): number | null => {
    if (acc == null || !ok(r.pre_price) || r.pre_price <= 0 || !ok(r.buyback_price) || !ok(r.post_price)) return null;
    return ((acc * r.buyback_price + (1 - acc) * r.post_price - r.pre_price) / r.pre_price) * 100;
  };
  return {
    general_accept_pct: gen != null ? gen * 100 : null,
    small_accept_pct: small != null ? small * 100 : null,
    general_return_pct: ret(gen),
    small_return_pct: ret(small),
  };
}
