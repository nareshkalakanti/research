"use client";

/**
 * Value pages' industry list: Screener.in (NSE, the Value tool) or StockScans (the V-Stock
 * pages). Same stocks, prices and rules; only the grouping differs.
 */
import { createContext, useContext } from "react";

export type ValueSource = "screener" | "stockscans";

export const ValueSourceContext = createContext<ValueSource>("screener");
export const useValueSource = (): ValueSource => useContext(ValueSourceContext);

/** Value API URL; the StockScans pages add `&source=stockscans`. */
export const valueApi = (query: string, source: ValueSource): string =>
  `/api/value-tools?${query}${source === "stockscans" ? "&source=stockscans" : ""}`;
