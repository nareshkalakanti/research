"use client";

import { useCallback, useMemo, useState } from "react";
import { ExchangeSeg, exchangeMatch, MultiPick, type ExchangeId, type Opt } from "@/components/FilterBar";

/**
 * The one stock filter used on every stock page: min / max market cap (₹ Cr),
 * industry, exchange (All · NSE · NSE SME · BSE · BSE SME, with counts).
 * Each page keeps its own values (saved per page in this browser).
 */

export type StockFilter = {
  /** ₹ Cr as typed; "" = no bound. */
  min: string;
  max: string;
  industries: string[];
  exch: ExchangeId;
};

export type StockFilterRow = {
  mcap: number | null | undefined;
  industry: string | null | undefined;
  market: string | null | undefined;
};

const EMPTY: StockFilter = { min: "", max: "", industries: [], exch: "all" };
const KEY = (page: string) => `stock-filter:${page}`;
const EXCH: ExchangeId[] = ["all", "NSE", "NSE SME", "BSE", "BSE SME"];

export const capNum = (s: string): number | null => {
  const n = Number(s);
  return s.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
};

function readSaved(page: string, defaults: Partial<StockFilter>): StockFilter {
  const base = { ...EMPTY, ...defaults };
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(KEY(page)) : null;
    if (!raw) return base;
    const j = JSON.parse(raw) as Partial<StockFilter>;
    return {
      min: typeof j.min === "string" ? j.min : base.min,
      max: typeof j.max === "string" ? j.max : base.max,
      industries: Array.isArray(j.industries) ? j.industries.filter((x) => typeof x === "string") : base.industries,
      exch: EXCH.includes(j.exch as ExchangeId) ? (j.exch as ExchangeId) : base.exch,
    };
  } catch {
    return base;
  }
}

/** A page's saved filter (for pages that keep the values in their own state). */
export function readStockFilter(page: string, defaults: Partial<StockFilter> = {}): StockFilter {
  return readSaved(page, defaults);
}

export function saveStockFilter(page: string, f: StockFilter): void {
  try {
    window.localStorage.setItem(KEY(page), JSON.stringify(f));
  } catch {
    /* private mode: keep it for this visit */
  }
}

/** This page's filter, remembered in this browser. `defaults` apply until the page is first changed. */
export function useStockFilter(
  page: string,
  defaults: Partial<StockFilter> = {},
): [StockFilter, (patch: Partial<StockFilter>) => void] {
  const [f, setF] = useState<StockFilter>(() => readSaved(page, defaults));
  const update = useCallback(
    (patch: Partial<StockFilter>) =>
      setF((cur) => {
        const next = { ...cur, ...patch };
        try {
          window.localStorage.setItem(KEY(page), JSON.stringify(next));
        } catch {
          /* private mode: keep it for this visit */
        }
        return next;
      }),
    [page],
  );
  return [f, update];
}

/** Market cap within the range. Missing market cap counts as 0 (as on Value / Trend). */
export function capMatch(f: StockFilter, mcap: number | null | undefined): boolean {
  const lo = capNum(f.min);
  const hi = capNum(f.max);
  const mc = mcap ?? 0;
  return (lo == null || mc >= lo) && (hi == null || mc <= hi);
}

export function industryMatch(f: StockFilter, industry: string | null | undefined): boolean {
  return !f.industries.length || (!!industry && f.industries.includes(industry.trim()));
}

/** Rows passing all three filters. */
export function applyStockFilter<T>(rows: T[], f: StockFilter, get: (r: T) => StockFilterRow): T[] {
  return rows.filter((r) => {
    const x = get(r);
    return capMatch(f, x.mcap) && industryMatch(f, x.industry) && exchangeMatch(x.market, f.exch);
  });
}

export function StockFilterBar({
  value,
  onChange,
  rows,
  capServer = false,
  industryOptions: industryOverride,
  exchangeCounts,
  children,
}: {
  value: StockFilter;
  onChange: (patch: Partial<StockFilter>) => void;
  /** The page's rows before this filter (for industry and exchange counts). */
  rows: StockFilterRow[];
  /** The page applies market cap on the server: rows are already within it. */
  capServer?: boolean;
  /** The page's own industry list (counts that follow its other filters); default: counted from `rows`. */
  industryOptions?: Opt<string>[];
  /** Counts per exchange from the server (paged lists); default: counted from `rows`. */
  exchangeCounts?: Partial<Record<ExchangeId, number>>;
  /** Page-specific controls after the common ones. */
  children?: React.ReactNode;
}) {
  // Industry counts: within the cap range and exchange. Exchange counts: within cap range and industry.
  const inCap = useMemo(() => (capServer ? rows : rows.filter((r) => capMatch(value, r.mcap))), [rows, value, capServer]);
  const industryOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of inCap) {
      if (!exchangeMatch(r.market, value.exch)) continue;
      const k = r.industry?.trim();
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    // Keep picked industries listed even when the other filters leave none.
    for (const k of value.industries) if (!counts.has(k)) counts.set(k, 0);
    return [...counts.entries()].map(([id, count]) => ({ id, label: id, count })).sort((a, b) => a.label.localeCompare(b.label));
  }, [inCap, value.exch, value.industries]);
  const exchRows = useMemo(() => inCap.filter((r) => industryMatch(value, r.industry)), [inCap, value]);
  const cap = (k: "min" | "max", label: string) => (
    <label className="vx-field vx-field--inline">
      <span className="vx-label">{label}</span>
      <input
        inputMode="numeric"
        value={value[k]}
        onChange={(e) => onChange({ [k]: e.target.value.replace(/[^\d.]/g, "") })}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        placeholder="₹ Cr"
        aria-label={`${label} in crore`}
      />
    </label>
  );
  return (
    <div className="stock-filter">
      {cap("min", "Min market cap")}
      {cap("max", "Max market cap")}
      <MultiPick
        label="Industry"
        allLabel="All industries"
        values={value.industries}
        onChange={(industries) => onChange({ industries })}
        options={industryOverride ?? industryOptions}
        searchable
      />
      <ExchangeSeg
        value={value.exch}
        onChange={(exch) => onChange({ exch })}
        markets={exchangeCounts ? undefined : exchRows.map((r) => r.market)}
        counts={exchangeCounts}
      />
      {children}
    </div>
  );
}
