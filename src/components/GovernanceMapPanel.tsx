"use client";

import { StockLinks } from "@/components/StockLinks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  MarketCapRangeBar,
  MCAP_RANGE_STEPS,
  mcapBoundsNarrowed,
  mcapCrToIndex,
  resolveMcapBounds,
  type McapExactBounds,
} from "@/components/MarketCapRangeBar";
import { GovernanceScanBar } from "@/components/GovernanceScanBar";
import { GovernanceDinCrud } from "@/components/GovernanceDinCrud";
import { onGovOpen } from "@/lib/gov-open";
import { useOptionalSetAppTab, type AppTab } from "@/lib/app-tab";
import { GovernanceChangesPanel } from "@/components/GovernanceChangesPanel";
import { HighlightedText } from "@/components/HighlightedText";
import { FundWatchlistTags } from "@/components/FundWatchlistTags";
import {
  appendFundParams,
  FUND_WATCHLIST_KEYS,
  type FundFilterState,
  type FundWatchlistKey,
} from "@/lib/fund-watchlist-meta";
import {
  BRIDGE_TI_MAX_CR,
  BRIDGE_TINY_MAX_CR,
  GOV_BOARD_SCORE_TITLE,
  GOV_CAP_BRIDGE_TITLE,
  GOV_MIC_BRIDGE_TITLE,
  GOV_TI_BRIDGE_TITLE,
  GOV_MULTI_LC_LABEL,
  GOV_MULTI_LC_TITLE,
  GOV_SME_CROSS_TITLE,
} from "@/lib/gov-score";
import { formatMcap } from "@/lib/types";
import { tradingviewUrl } from "@/lib/links";

type View = "director" | "company" | "independence";

const IND_FLOORS = [50, 60, 70, 80] as const;

const MCAP_DEFAULT_MAX = MCAP_RANGE_STEPS.length - 1;

type DrillFrame =
  | {
      kind: "director";
      personId: string;
      name: string;
      fromLabel: string;
      restoreY: number;
    }
  | {
      kind: "company";
      ticker: string;
      fromLabel: string;
      restoreY: number;
    };

type Stats = {
  directors: number;
  din_backed: number;
  name_only: number;
  nameless_din?: number;
  independent_boards?: number;
  independence_floors?: Partial<Record<number, number>>;
  bridges: number;
  tiny_bridges: number;
  ti_bridges: number;
  multi_lc: number;
  sme_cross: number;
  companies: number;
  hold?: number;
  edge?: number;
  funds?: Partial<Record<FundWatchlistKey, number>>;
  caps?: Partial<Record<"NC" | "TI" | "MIC" | "SC" | "MC" | "LC", number>>;
};

type Seat = {
  ticker: string;
  name: string;
  market: string;
  designation: string;
  category: string | null;
  market_cap_cr: number | null;
  price: number | null;
  cap_code: string | null;
  about: string | null;
  headquarters?: string | null;
  sector: string | null;
  industry: string | null;
  is_sme: boolean;
  has_bb: boolean;
  has_bb_w?: boolean;
  has_bb_m?: boolean;
  has_tq: boolean;
  has_hold?: boolean;
  has_edge?: boolean;
  fund_tags?: FundWatchlistKey[];
  fund_changes?: Partial<
    Record<FundWatchlistKey, import("@/lib/fund-watchlist-meta").FundChangeInfo>
  >;
  web: string | null;
  sc: string;
  tv: string;
};

type ScoreBreakdown = {
  board_count: number;
  big_n: number;
  small_n: number;
  tiny_n?: number;
  bridge?: boolean;
  tiny_bridge?: boolean;
  ti_bridge?: boolean;
  multi_lc?: boolean;
  lc_n?: number;
  bonus: number;
  overload_penalty: number;
};

type DirectorRow = {
  person_id: string;
  din: string | null;
  name: string;
  board_count: number;
  dir_score: number;
  din_backed: boolean;
  name_collision: boolean;
  bridge: boolean;
  tiny_bridge?: boolean;
  ti_bridge?: boolean;
  multi_lc?: boolean;
  lc_n?: number;
  sme_cross?: boolean;
  score_breakdown?: ScoreBreakdown;
  companies: Seat[];
};

type CompanyRow = {
  ticker: string;
  name: string;
  market: string;
  market_cap_cr: number | null;
  price: number | null;
  cap_code: string | null;
  board_score?: number;
  has_bb: boolean;
  has_bb_w?: boolean;
  has_bb_m?: boolean;
  has_tq: boolean;
  has_hold?: boolean;
  has_edge?: boolean;
  fund_tags?: FundWatchlistKey[];
  fund_changes?: Partial<
    Record<FundWatchlistKey, import("@/lib/fund-watchlist-meta").FundChangeInfo>
  >;
  about?: string | null;
  headquarters?: string | null;
  sc: string;
  tv: string;
  web: string | null;
  sector: string | null;
  industry: string | null;
  independent_pct?: number | null;
  independent_n?: number;
  board_n?: number;
  independent_ok?: boolean;
  rank?: number;
  family_control?: boolean;
  directors: Array<{
    person_id: string;
    name: string;
    din: string | null;
    dir_score: number;
    pledged_score?: number;
    din_backed: boolean;
    designation: string;
    category: string | null;
    independent?: boolean;
    other_boards?: Array<{
      ticker: string;
      name: string;
      market?: string;
      cap_code: string | null;
      is_sme?: boolean;
    }>;
  }>;
};


type ApiResponse = {
  view: View;
  stats: Stats;
  total: number;
  page: number;
  pages: number;
  rows: DirectorRow[] | CompanyRow[];
};

function GovAbout({
  about,
  headquarters,
}: {
  about: string;
  headquarters?: string | null;
}) {
  const [more, setMore] = useState(false);
  const text = about.trim();
  if (!text && !headquarters) return null;
  const short = text.length > 320 && !more;
  const display = short ? `${text.slice(0, 320).trim()}…` : text;

  return (
    <div className="gov-about">
      {headquarters ? (
        <div className="gov-hq">
          <span className="gov-hq-label">HQ</span>
          <HighlightedText text={headquarters} keywords={[]} />
        </div>
      ) : null}
      {text ? (
        <p>
          <HighlightedText text={display} keywords={[]} />
        </p>
      ) : null}
      {text.length > 320 ? (
        <button
          type="button"
          className="show-more"
          onClick={() => setMore((m) => !m)}
        >
          {more ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}

function fmtPrice(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function formatSectorIndustry(
  sector: string | null,
  industry: string | null,
): string | null {
  const bits = [sector?.trim(), industry?.trim()].filter(Boolean);
  return bits.length ? bits.join(" · ") : null;
}

const EMPTY_FUNDS = Object.fromEntries(
  FUND_WATCHLIST_KEYS.map((k) => [k, false]),
) as FundFilterState;

export function GovernanceMapPanel() {
  const searchParams = useSearchParams();
  const deepPersonId = useMemo(() => {
    const raw =
      searchParams.get("personId") ||
      searchParams.get("din") ||
      "";
    const digits = raw.replace(/\D/g, "");
    return digits.length === 8 ? digits : raw.trim() || null;
  }, [searchParams]);
  const deepTicker = useMemo(() => {
    const t = (searchParams.get("ticker") || "").trim().toUpperCase();
    return t || null;
  }, [searchParams]);
  const deepQ = searchParams.get("q")?.trim() || "";

  const [view, setView] = useState<View>(() =>
    deepPersonId ? "director" : "company",
  );
  const [q, setQ] = useState(() => deepPersonId || deepTicker || deepQ || "");
  const [debouncedQ, setDebouncedQ] = useState(
    () => deepPersonId || deepTicker || deepQ || "",
  );
  const [page, setPage] = useState(1);
  const [minBoards, setMinBoards] = useState(() => (deepPersonId ? 1 : 2));
  const [filterIndependence, setFilterIndependence] = useState(false);
  const [minIndPct, setMinIndPct] = useState(50);
  const [fundFilters, setFundFilters] = useState<FundFilterState>(EMPTY_FUNDS);
  const [mcapMinIndex, setMcapMinIndex] = useState(0);
  const [mcapMaxIndex, setMcapMaxIndex] = useState(MCAP_DEFAULT_MAX);
  const [mcapExact, setMcapExact] = useState<McapExactBounds | null>(null);
  const mcapBounds = useMemo(
    () => resolveMcapBounds(mcapMinIndex, mcapMaxIndex, mcapExact),
    [mcapMinIndex, mcapMaxIndex, mcapExact],
  );
  const [data, setData] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [refreshingTicker, setRefreshingTicker] = useState<string | null>(null);
  const pendingOpenRef = useRef<string | null>(null);
  const pendingScrollRef = useRef<number | null>(null);
  const deepDrillDoneRef = useRef<string | null>(null);
  const [stack, setStack] = useState<DrillFrame[]>([]);
  const [drillData, setDrillData] = useState<ApiResponse | null>(null);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState<string | null>(null);
  const [changesRefreshKey, setChangesRefreshKey] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    setPage(1);
    setOpenId(null);
  }, [view, debouncedQ, minBoards, filterIndependence, minIndPct, fundFilters, mcapBounds.minCr, mcapBounds.maxCr]);

  const load = useCallback(
    async (opts?: { refresh?: boolean }) => {
      setLoading(true);
      const params = new URLSearchParams({
        view: filterIndependence ? "independence" : view,
        q: debouncedQ,
        page: String(page),
        pageSize: "40",
        minScore: "0",
        minBoards: String(minBoards),
        sort: filterIndependence ? "independence" : "score",
        dinOnly: "1",
      });
      if (filterIndependence) {
        params.set("independence", "1");
        params.set("minIndPct", String(minIndPct));
      }
      appendFundParams(params, fundFilters);
      const { minCr, maxCr } = mcapBounds;
      if (minCr != null && minCr > 0) params.set("mcapMin", String(minCr));
      if (maxCr != null) params.set("mcapMax", String(maxCr));
      if (opts?.refresh) params.set("refresh", "1");
      try {
        const res = await fetch(`/api/governance-map?${params}`);
        const text = await res.text();
        let json: ApiResponse & { error?: string };
        try {
          json = JSON.parse(text) as ApiResponse & { error?: string };
        } catch {
          setLoadError(
            res.ok
              ? "Invalid response from governance map"
              : `Governance map failed (${res.status})`,
          );
          setData(null);
          return;
        }
        if (!res.ok || json.error) {
          setLoadError(json.error || `Governance map failed (${res.status})`);
          setData(null);
          return;
        }
        setLoadError(null);
        setData(json);
        if (pendingOpenRef.current) {
          setOpenId(pendingOpenRef.current);
          pendingOpenRef.current = null;
        }
      } catch (err) {
        setLoadError(
          err instanceof Error ? err.message : "Governance map request failed",
        );
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [
      view,
      debouncedQ,
      page,
      minBoards,
      filterIndependence,
      minIndPct,
      fundFilters,
      mcapBounds.minCr,
      mcapBounds.maxCr,
    ],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const top = stack[stack.length - 1] ?? null;
  const inDrill = Boolean(top);

  useEffect(() => {
    if (!top) {
      setDrillData(null);
      setDrillError(null);
      setDrillLoading(false);
      return;
    }
    let cancelled = false;
    const q = top.kind === "director" ? top.name : top.ticker;
    const params = new URLSearchParams({
      view: top.kind,
      q,
      page: "1",
      pageSize: "40",
      minScore: "0",
      minBoards: "1",
      sort: "score",
      dinOnly: "0",
    });
    if (top.kind === "company") params.set("ticker", top.ticker);
    setDrillLoading(true);
    setDrillError(null);
    setDrillData(null);
    void (async () => {
      try {
        const res = await fetch(`/api/governance-map?${params}`);
        const text = await res.text();
        let json: ApiResponse & { error?: string };
        try {
          json = JSON.parse(text) as ApiResponse & { error?: string };
        } catch {
          if (cancelled) return;
          setDrillError(
            res.ok
              ? "Invalid response from governance map"
              : `Failed to open ${top.kind} (${res.status})`,
          );
          return;
        }
        if (cancelled) return;
        if (!res.ok || json.error) {
          setDrillError(json.error || `Failed to open ${top.kind}`);
          return;
        }
        setDrillData(json);
        if (top.kind === "director") {
          const rows = json.rows as DirectorRow[];
          const hit = rows.find((r) => r.person_id === top.personId);
          setOpenId(hit?.person_id ?? rows[0]?.person_id ?? top.personId);
        }
      } catch (err) {
        if (cancelled) return;
        setDrillError(
          err instanceof Error ? err.message : "Failed to open director",
        );
      } finally {
        if (!cancelled) setDrillLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [top]);

  useEffect(() => {
    if (pendingScrollRef.current == null) return;
    const y = pendingScrollRef.current;
    pendingScrollRef.current = null;
    window.scrollTo(0, y);
  }, [stack]);

  const stats = data?.stats;
  const listPageSize = 40;
  const start = data ? (data.page - 1) * listPageSize + 1 : 0;
  const end = data ? Math.min(data.page * listPageSize, data.total) : 0;
  const ready = inDrill
    ? drillData?.view === top?.kind
    : filterIndependence
      ? data?.view === "independence"
      : data?.view === view;
  const directorRows =
    ready && (inDrill ? top?.kind === "director" : view === "director" && !filterIndependence)
      ? ((inDrill ? drillData : data)?.rows as DirectorRow[])
      : [];
  const companyRows =
    ready &&
    (inDrill
      ? top?.kind === "company"
      : filterIndependence || view === "company")
      ? ((inDrill ? drillData : data)?.rows as CompanyRow[])
      : [];
  const showDirectors =
    inDrill ? top?.kind === "director" : view === "director" && !filterIndependence;
  const showCompanies =
    inDrill ? top?.kind === "company" : filterIndependence || view === "company";

  const pageTickers = useMemo(() => {
    const set = new Set<string>();
    if (view === "director") {
      for (const r of directorRows) {
        for (const c of r.companies ?? []) {
          if (c.ticker) set.add(c.ticker.toUpperCase());
        }
      }
    } else {
      for (const c of companyRows) {
        if (c.ticker) set.add(c.ticker.toUpperCase());
      }
    }
    return [...set];
  }, [view, directorRows, companyRows]);

  function drillDirector(personId: string, name: string, fromLabel?: string) {
    if (top?.kind === "director" && top.personId === personId) return;
    setStack((s) => [
      ...s,
      {
        kind: "director",
        personId,
        name,
        restoreY: typeof window !== "undefined" ? window.scrollY : 0,
        fromLabel:
          fromLabel ||
          (top?.kind === "company"
            ? top.ticker
            : top?.kind === "director"
              ? top.name
              : view === "company"
                ? "Companies"
                : "Directors"),
      },
    ]);
  }

  // Deep-link: /?tab=governance&personId=<DIN> (from BoardRoomIQ etc.)
  useEffect(() => {
    if (!deepPersonId) return;
    setView("director");
    setMinBoards(1);
    setQ(deepPersonId);
    setDebouncedQ(deepPersonId);
    deepDrillDoneRef.current = null;
  }, [deepPersonId]);

  useEffect(() => {
    if (!deepPersonId || loading || !data || data.view !== "director") return;
    if (deepDrillDoneRef.current === deepPersonId) return;
    const rows = data.rows as DirectorRow[];
    const hit =
      rows.find((r) => r.person_id === deepPersonId) ||
      rows.find((r) => (r.din || "") === deepPersonId);
    deepDrillDoneRef.current = deepPersonId;
    if (hit) {
      drillDirector(hit.person_id, hit.name, "DIN link");
      return;
    }
    pendingOpenRef.current = deepPersonId;
    setOpenId(deepPersonId);
  }, [deepPersonId, loading, data]);

  useEffect(() => {
    if (!deepTicker || deepPersonId) return;
    setView("company");
    setQ(deepTicker);
    setDebouncedQ(deepTicker);
  }, [deepTicker, deepPersonId]);

  useEffect(() => {
    if (!deepTicker || deepPersonId) return;
    const key = `t:${deepTicker}`;
    if (deepDrillDoneRef.current === key) return;
    deepDrillDoneRef.current = key;
    drillTicker(deepTicker, "link");
  }, [deepTicker, deepPersonId]);

  const setTab = useOptionalSetAppTab();
  const drillRef = useRef({ drillTicker, drillDirector, depth: stack.length });
  drillRef.current = { drillTicker, drillDirector, depth: stack.length };
  const returnRef = useRef<{ depth: number; tab: AppTab } | null>(null);
  useEffect(
    () =>
      onGovOpen((req) => {
        const cur = drillRef.current;
        returnRef.current = req.returnTab
          ? { depth: cur.depth + 1, tab: req.returnTab }
          : null;
        if (req.kind === "company") cur.drillTicker(req.ticker, req.from);
        else cur.drillDirector(req.personId, req.name, req.from);
      }),
    [],
  );

  function bumpChanges() {
    setChangesRefreshKey((k) => k + 1);
  }

  async function refreshCompanyBoard(ticker: string, market: string) {
    setRefreshingTicker(ticker);
    setLoadError(null);
    try {
      const res = await fetch("/api/governance-scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          market,
          tickers: [ticker],
          limit: 1,
          missingOnly: false,
        }),
      });
      const text = await res.text();
      let json: { error?: string; message?: string };
      try {
        json = JSON.parse(text) as { error?: string; message?: string };
      } catch {
        throw new Error(
          res.ok
            ? "Invalid response from governance refresh"
            : `Update failed (${res.status})`,
        );
      }
      if (!res.ok || json.error) {
        throw new Error(json.error || json.message || `Update failed (${res.status})`);
      }
      bumpChanges();
      await load({ refresh: true });
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Failed to refresh company board",
      );
    } finally {
      setRefreshingTicker(null);
    }
  }

  function drillTicker(ticker: string, fromLabel?: string) {
    if (top?.kind === "company" && top.ticker === ticker) return;
    const from =
      fromLabel ||
      (top?.kind === "director"
        ? top.name
        : view === "director"
          ? "Directors"
          : "Companies");
    setStack((s) => [
      ...s,
      {
        kind: "company",
        ticker,
        fromLabel: from,
        restoreY: typeof window !== "undefined" ? window.scrollY : 0,
      },
    ]);
  }

  function goBack() {
    const leaving = stack[stack.length - 1];
    pendingScrollRef.current = leaving?.restoreY ?? 0;
    setStack((s) => s.slice(0, -1));
    const ret = returnRef.current;
    if (ret && stack.length === ret.depth) {
      returnRef.current = null;
      setTab?.(ret.tab);
    }
  }

  const mcapNarrowed = mcapBoundsNarrowed(mcapBounds.minCr, mcapBounds.maxCr);

  const filtersActive =
    q.trim().length > 0 ||
    minBoards !== 2 ||
    filterIndependence ||
    minIndPct !== 50 ||
    FUND_WATCHLIST_KEYS.some((k) => fundFilters[k]) ||
    mcapNarrowed;

  function clearFilters() {
    setQ("");
    setDebouncedQ("");
    setMinBoards(2);
    setFilterIndependence(false);
    setMinIndPct(50);
    setFundFilters(EMPTY_FUNDS);
    setMcapMinIndex(0);
    setMcapMaxIndex(MCAP_DEFAULT_MAX);
    setMcapExact(null);
    setOpenId(null);
    setView("company");
    setStack([]);
  }

  return (
    <div className="panel">
      {inDrill && top ? (
        <div className="gov-back-bar">
          <button type="button" className="gov-back-btn" onClick={goBack}>
            ← Back to {top.fromLabel}
          </button>
          <span className="gov-back-now">
            {top.kind === "director" ? top.name : top.ticker}
          </span>
        </div>
      ) : null}

      <div hidden={inDrill}>
      <div className="toolbar gov-toolbar">
        <div className="gov-view-tabs" role="tablist" aria-label="Map view">
          {(
            [
              ["director", "Directors"],
              ["company", "Companies"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              className={view === id && !filterIndependence ? "tab on" : "tab"}
              aria-selected={view === id && !filterIndependence}
              onClick={() => {
                setStack([]);
                setFilterIndependence(false);
                setView(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <label className="field grow">
          <span>Search</span>
          <input
            value={q}
            onChange={(e) => {
              const v = e.target.value;
              setQ(v);
              if (!v.trim()) {
                setOpenId(null);
                setView("company");
              }
            }}
            placeholder="Director, DIN, company, ticker…"
            aria-label="Search directors and companies"
          />
        </label>

        {filterIndependence ? null : (
        <label className="field">
          <span>Boards</span>
          <select
            value={minBoards}
            onChange={(e) => setMinBoards(Number(e.target.value))}
          >
            <option value={2}>2+</option>
            <option value={3}>3+</option>
            <option value={4}>4+</option>
            <option value={5}>5+</option>
          </select>
        </label>
        )}

        <button
          type="button"
          className="btn-ghost"
          disabled={loading}
          onClick={() => load({ refresh: true })}
        >
          {loading ? "…" : "Refresh"}
        </button>
        <GovernanceScanBar
          variant="inline"
          market="All"
          pageTickers={pageTickers}
          onDone={async () => {
            bumpChanges();
            await load({ refresh: true });
          }}
        />
        <GovernanceDinCrud
          onChanged={() => {
            bumpChanges();
            void load({ refresh: true });
          }}
        />
      </div>

      <div className="gov-focus-bar">
        <div className="gov-focus-seg" role="group" aria-label="Board independence">
          <button
            type="button"
            className={filterIndependence ? "on" : undefined}
            onClick={() => {
              setFilterIndependence((v) => {
                const next = !v;
                if (next) setView("company");
                return next;
              });
            }}
            title="Ranked by independent share. Default: ≥50% independent, no promoter family on chair / MD / promoter seats"
          >
            Independent
            {stats?.independent_boards != null ? (
              <i>{stats.independent_boards}</i>
            ) : null}
          </button>
          {filterIndependence
            ? IND_FLOORS.map((floor) => (
                <button
                  key={floor}
                  type="button"
                  className={minIndPct === floor ? "on" : undefined}
                  onClick={() => setMinIndPct(floor)}
                  title={`Boards with at least ${floor}% independent directors`}
                >
                  ≥{floor}%
                  {stats?.independence_floors?.[floor] != null ? (
                    <i>{stats.independence_floors[floor]}</i>
                  ) : null}
                </button>
              ))
            : null}
        </div>
      </div>

      <div className="gov-cap-filters">
        <div className="scan-filter-row">
          <span className="scan-filter-label">Mcap</span>
          <MarketCapRangeBar
            minIndex={mcapMinIndex}
            maxIndex={mcapMaxIndex}
            minCr={mcapBounds.minCr}
            maxCr={mcapBounds.maxCr}
            onChange={(lo, hi) => {
              setMcapMinIndex(lo);
              setMcapMaxIndex(hi);
              setMcapExact(null);
            }}
            onCrChange={(minCr, maxCr) => {
              setMcapExact({ minCr: minCr ?? 0, maxCr });
              setMcapMinIndex(mcapCrToIndex(minCr ?? 0));
              setMcapMaxIndex(mcapCrToIndex(maxCr));
            }}
            onClear={
              mcapNarrowed
                ? () => {
                    setMcapMinIndex(0);
                    setMcapMaxIndex(MCAP_DEFAULT_MAX);
                    setMcapExact(null);
                  }
                : undefined
            }
            onRefresh={() => void load({ refresh: true })}
            refreshing={loading}
          />
        </div>
        {filtersActive ? (
          <button
            type="button"
            className="clear-filter"
            onClick={clearFilters}
            title="Reset search and filters"
          >
            Clear
          </button>
        ) : null}
      </div>

      <GovernanceChangesPanel
        refreshKey={changesRefreshKey}
        onDrillDirector={drillDirector}
        onDrillTicker={drillTicker}
      />

      {stats ? (
        <div className="gov-stats">
          <span>
            <strong>{stats.directors.toLocaleString()}</strong> multi-board
          </span>
          <span>
            <strong>{stats.companies.toLocaleString()}</strong> companies
          </span>
          <span>
            <strong>{(stats.independent_boards ?? 0).toLocaleString()}</strong> independent boards
          </span>
          <span>
            <strong>{(stats.ti_bridges ?? 0).toLocaleString()}</strong> &lt;₹100
          </span>
          <span>
            <strong>{stats.tiny_bridges.toLocaleString()}</strong> &lt;₹500
          </span>
          <span>
            <strong>{stats.bridges.toLocaleString()}</strong> cap bridges
          </span>
          <span>
            <strong>{(stats.sme_cross ?? 0).toLocaleString()}</strong> SME↔main
          </span>
          <span>
            <strong>{stats.din_backed.toLocaleString()}</strong> DIN-linked
          </span>
        </div>
      ) : null}

      <div className="table-meta">
        {loading && !data ? (
          <span>Loading governance map…</span>
        ) : loadError ? (
          <span className="gov-load-error" role="alert">
            {loadError}
          </span>
        ) : data ? (
          <span>
            Showing {start.toLocaleString()}–{end.toLocaleString()} of{" "}
            {data.total.toLocaleString()}
            {filterIndependence ? " · ranked by independence" : ""}
          </span>
        ) : null}
      </div>
      </div>

      {!ready && (inDrill ? drillLoading : loading) ? (
        <div className="table-meta">{inDrill ? "Opening…" : "Loading…"}</div>
      ) : null}
      {inDrill && drillError ? (
        <div className="table-meta">
          <span className="gov-load-error" role="alert">
            {drillError}
          </span>
        </div>
      ) : null}

      {showDirectors && ready ? (
        <div className="gov-list">
          {directorRows.map((r) => {
            const open = openId === r.person_id;
            const companies = r.companies ?? [];
            return (
              <article key={r.person_id} className="gov-card">
                <div
                  className="gov-card-head"
                  role="button"
                  tabIndex={0}
                  onClick={() => setOpenId(open ? null : r.person_id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpenId(open ? null : r.person_id);
                    }
                  }}
                >
                  <div className="gov-dir">
                    <div className="gov-dir-name">
                      {r.name}
                      {r.din_backed ? (
                        <span className="gov-badge">DIN</span>
                      ) : (
                        <span className="gov-badge name">name</span>
                      )}
                      {r.ti_bridge ? (
                        <span
                          className="gov-badge tiny-bridge"
                          title={GOV_TI_BRIDGE_TITLE}
                        >
                          &lt;₹100
                        </span>
                      ) : r.tiny_bridge ? (
                        <span
                          className="gov-badge tiny-bridge"
                          title={GOV_MIC_BRIDGE_TITLE}
                        >
                          &lt;₹500
                        </span>
                      ) : r.multi_lc ? (
                        <span
                          className="gov-badge multi-lc"
                          title={GOV_MULTI_LC_TITLE}
                        >
                          {GOV_MULTI_LC_LABEL}
                          {r.lc_n != null && r.lc_n > 0 ? ` · ${r.lc_n}` : ""}
                        </span>
                      ) : r.bridge ? (
                        <span
                          className="gov-badge bridge"
                          title={GOV_CAP_BRIDGE_TITLE}
                        >
                          cap bridge
                        </span>
                      ) : null}
                      {r.sme_cross ? (
                        <span
                          className="gov-badge cross"
                          title={GOV_SME_CROSS_TITLE}
                        >
                          SME↔main
                        </span>
                      ) : null}
                    </div>
                    <div className="gov-dir-sub">
                      {r.din ? (
                        <>
                          <span>DIN {r.din}</span>
                          <span className="gov-sep">·</span>
                        </>
                      ) : null}
                      <span>{r.board_count} boards</span>
                      {companies.length ? (
                        <>
                          <span className="gov-sep">·</span>
                          <span className="gov-tickers">
                            {companies.map((c, i) => (
                              <button
                                key={c.ticker}
                                type="button"
                                className="gov-ticker"
                                title={`Open ${c.ticker}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  drillTicker(c.ticker, r.name);
                                }}
                              >
                                {i > 0 ? ", " : null}
                                {c.ticker}
                              </button>
                            ))}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="gov-score" title="Professional network across this director's boards">
                    {r.dir_score.toFixed(1)}
                  </div>
                </div>
                {open ? (
                  <div className="gov-cos">
                    {r.score_breakdown ? (
                      <div className="gov-score-detail">
                        Score from {r.score_breakdown.board_count} boards
                        {r.score_breakdown.big_n > 0
                          ? ` · ${r.score_breakdown.big_n} mid/large`
                          : ""}
                        {r.score_breakdown.small_n > 0
                          ? ` · ${r.score_breakdown.small_n} sub-mid`
                          : ""}
                        {r.score_breakdown.lc_n > 0
                          ? ` · ${r.score_breakdown.lc_n} LC`
                          : ""}
                        {r.score_breakdown.ti_bridge
                          ? " · big→TI"
                          : r.score_breakdown.tiny_bridge
                            ? " · big→micro"
                            : r.score_breakdown.bridge
                              ? " · cap bridge"
                              : ""}
                        {r.score_breakdown.overload_penalty > 0
                          ? ` · −${r.score_breakdown.overload_penalty} overload`
                          : ""}
                      </div>
                    ) : null}
                    {companies.map((c) => {
                      const isTi =
                        c.market_cap_cr != null &&
                        c.market_cap_cr > 0 &&
                        c.market_cap_cr < BRIDGE_TI_MAX_CR;
                      const isTiny =
                        !isTi &&
                        c.market_cap_cr != null &&
                        c.market_cap_cr > 0 &&
                        c.market_cap_cr < BRIDGE_TINY_MAX_CR;
                      const isBig =
                        c.market_cap_cr != null &&
                        c.market_cap_cr >= 5_000;
                      return (
                      <div
                        key={`${r.person_id}-${c.ticker}`}
                        className={`gov-co${isTi ? " gov-co-ti" : ""}${isTiny ? " gov-co-tiny" : ""}${isBig ? " gov-co-big" : ""}`}
                      >
                        <div className="gov-co-top">
                          <div>
                            <div className="gov-co-name">
                              <a
                                href={tradingviewUrl(c.ticker)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {c.name}
                              </a>{" "}
                              <span className="mono">({c.ticker})</span>
                              <StockLinks ticker={c.ticker} />
                              {c.cap_code ? (
                                <span
                                  className={`result-tag tag-cap-${c.cap_code.toLowerCase()}`}
                                >
                                  {c.cap_code}
                                </span>
                              ) : null}
                              {isTi ? (
                                <span className="gov-tag gov-tag-ti">
                                  &lt;₹100 Cr
                                </span>
                              ) : null}
                              {isTiny ? (
                                <span className="gov-tag gov-tag-tiny">
                                  &lt;₹500 Cr
                                </span>
                              ) : null}
                              {c.is_sme ? (
                                <span className="gov-tag gov-tag-sme">SME</span>
                              ) : null}
                              {c.has_edge ? (
                                <span className="gov-tag gov-tag-edge">Edge</span>
                              ) : null}
                              <FundWatchlistTags
                                tags={c.fund_tags}
                                changes={c.fund_changes}
                                tagClass="gov-tag"
                              />
                              {c.has_hold ? (
                                <span className="gov-tag gov-tag-hold">
                                  Hold
                                </span>
                              ) : null}
                              {c.has_bb_w || (c.has_bb && !c.has_bb_m) ? (
                                <span className="gov-tag gov-tag-bb-w">BB W</span>
                              ) : null}
                              {c.has_bb_m ? (
                                <span className="gov-tag gov-tag-bb-m">BB M</span>
                              ) : null}
                              {c.has_tq ? (
                                <span className="gov-tag gov-tag-tq">TQ</span>
                              ) : null}
                            </div>
                            <div className="gov-co-meta">
                              {[c.designation, c.category]
                                .filter(Boolean)
                                .join(" · ")}
                              {c.headquarters ? ` · ${c.headquarters}` : ""}
                              {c.industry ? ` · ${c.industry}` : ""}
                              {c.sector && c.sector !== c.industry ? ` · ${c.sector}` : ""}
                              {c.market_cap_cr != null
                                ? ` · ₹${formatMcap(c.market_cap_cr)}`
                                : ""}
                            </div>
                          </div>
                          <div className="gov-co-links">
                            {c.web ? (
                              <a href={c.web} target="_blank" rel="noreferrer">
                                Web
                              </a>
                            ) : null}
                            <a href={c.sc} target="_blank" rel="noreferrer">
                              SC
                            </a>
                            <a href={c.tv} target="_blank" rel="noreferrer">
                              TV
                            </a>
                          </div>
                        </div>
                        {c.about || c.headquarters ? (
                          <GovAbout
                            about={c.about || ""}
                            headquarters={c.headquarters}
                          />
                        ) : null}
                      </div>
                      );
                    })}
                  </div>
                ) : null}
              </article>
            );
          })}
          {inDrill && directorRows.length === 0 ? (
            <div className="table-meta">No other boards found for this director.</div>
          ) : null}
        </div>
      ) : null}

      {showCompanies && ready ? (
        <div className="gov-list">
          {companyRows.map((c) => {
            const directors = c.directors ?? [];
            return (
              <article key={c.ticker} className="gov-card">
                <div className="gov-card-head static">
                  <div className="gov-dir">
                    <div className="gov-dir-name">
                      {c.rank != null ? (
                        <span className="gov-rank" title="Independence rank">
                          #{c.rank}
                        </span>
                      ) : null}
                      <a
                        href={tradingviewUrl(c.ticker)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {c.name}
                      </a>{" "}
                      <span className="mono">({c.ticker})</span>
                      <StockLinks ticker={c.ticker} />
                      {c.cap_code ? (
                        <span
                          className={`result-tag tag-cap-${c.cap_code.toLowerCase()}`}
                        >
                          {c.cap_code}
                        </span>
                      ) : null}
                      {c.has_edge ? (
                        <span className="gov-tag gov-tag-edge">Edge</span>
                      ) : null}
                      <FundWatchlistTags
                        tags={c.fund_tags}
                        changes={c.fund_changes}
                        tagClass="gov-tag"
                      />
                      {c.has_hold ? (
                        <span className="gov-tag gov-tag-hold">Hold</span>
                      ) : null}
                      {c.has_bb_w || (c.has_bb && !c.has_bb_m) ? (
                        <span className="gov-tag gov-tag-bb-w">BB W</span>
                      ) : null}
                      {c.has_bb_m ? (
                        <span className="gov-tag gov-tag-bb-m">BB M</span>
                      ) : null}
                      {c.has_tq ? (
                        <span className="gov-tag gov-tag-tq">TQ</span>
                      ) : null}
                      {c.independent_pct != null ? (
                        <span
                          className={`gov-tag ${c.independent_ok ? "gov-tag-ind-ok" : "gov-tag-ind"}`}
                          title={`${c.independent_n} of ${c.board_n} directors independent${c.independent_ok ? " · qualifies (no promoter-family control)" : ""}`}
                        >
                          {c.independent_n}/{c.board_n} ind
                        </span>
                      ) : null}
                    </div>
                    <div className="gov-dir-sub">
                      {c.market}
                      {c.market_cap_cr != null
                        ? ` · ₹${formatMcap(c.market_cap_cr)}`
                        : ""}
                      {c.price != null ? ` · ${fmtPrice(c.price)}` : ""}
                      {formatSectorIndustry(c.sector, c.industry)
                        ? ` · ${formatSectorIndustry(c.sector, c.industry)}`
                        : ""}
                      {c.rank != null
                        ? c.board_n
                          ? ` · ${c.board_n} directors`
                          : ""
                        : ` · ${directors.length} multi-board directors`}
                    </div>
                  </div>
                  <div
                    className="gov-score"
                    title={
                      c.rank != null
                        ? "Independent directors as % of full board"
                        : GOV_BOARD_SCORE_TITLE
                    }
                  >
                    {c.rank != null && c.independent_pct != null
                      ? `${c.independent_pct}%`
                      : (c.board_score ?? 0).toFixed(1)}
                  </div>
                  <div className="gov-co-links">
                    {c.web ? (
                      <a href={c.web} target="_blank" rel="noreferrer">
                        Web
                      </a>
                    ) : null}
                    <a href={c.sc} target="_blank" rel="noreferrer">
                      SC
                    </a>
                    <a href={c.tv} target="_blank" rel="noreferrer">
                      TV
                    </a>
                    {c.market.toUpperCase().startsWith("NSE") ? (
                      <button
                        type="button"
                        className="btn-ghost gov-update-btn"
                        disabled={refreshingTicker === c.ticker || loading}
                        onClick={() =>
                          void refreshCompanyBoard(c.ticker, c.market)
                        }
                        title="Refresh this board from NSE"
                      >
                        {refreshingTicker === c.ticker ? "Updating…" : "Update"}
                      </button>
                    ) : null}
                  </div>
                </div>
                {c.about || c.headquarters ? (
                  <GovAbout
                    about={c.about || ""}
                    headquarters={c.headquarters}
                  />
                ) : null}
                {c.rank != null ? null : (
                <ul className="gov-dir-list">
                  {directors
                    .slice()
                    .sort((a, b) => {
                      if (c.rank != null && Boolean(a.independent) !== Boolean(b.independent)) {
                        return a.independent ? -1 : 1;
                      }
                      return (
                        (b.pledged_score ?? b.dir_score) -
                        (a.pledged_score ?? a.dir_score)
                      );
                    })
                    .map((d) => {
                      const others = d.other_boards ?? [];
                      // Keep SME visible even when many large-cap boards exist.
                      const smeOthers = others.filter((b) => b.is_sme);
                      const mainOthers = others.filter((b) => !b.is_sme);
                      const shown = [
                        ...smeOthers.slice(0, 4),
                        ...mainOthers.slice(0, Math.max(2, 8 - Math.min(4, smeOthers.length))),
                      ].slice(0, 8);
                      const shownSet = new Set(shown.map((b) => b.ticker));
                      const extra = others.filter((b) => !shownSet.has(b.ticker)).length;
                      return (
                      <li key={`${c.ticker}-${d.person_id}`}>
                        {c.rank == null ? (
                        <span
                          className="gov-score inline"
                          title="Reputation this director is staking here (other boards)"
                        >
                          {(d.pledged_score ?? d.dir_score).toFixed(1)}
                        </span>
                        ) : null}
                        <span className="gov-dir-main">
                          <span className="gov-dir-name-row">
                            <button
                              type="button"
                              className="gov-dir-link"
                              title={`Show other boards for ${d.name}`}
                              onClick={() =>
                                drillDirector(
                                  d.person_id,
                                  d.name,
                                  `${c.name} (${c.ticker})`,
                                )
                              }
                            >
                              {d.name}
                            </button>
                            {d.din_backed ? (
                              <span className="gov-badge">DIN</span>
                            ) : null}
                            {d.independent ? (
                              <span className="gov-tag gov-tag-ind-ok">Ind</span>
                            ) : null}
                          </span>
                          {shown.length > 0 ? (
                            <span className="gov-other-boards">
                              {shown.map((b) => (
                                <a
                                  key={b.ticker}
                                  className={`gov-other-link${
                                    b.cap_code
                                      ? ` cap-${b.cap_code.toLowerCase()}`
                                      : " cap-nc"
                                  }${b.is_sme ? " is-sme" : ""}`}
                                  href={tradingviewUrl(b.ticker, b.market)}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={`${b.name}${b.cap_code ? ` · ${b.cap_code}` : ""}${b.is_sme ? " · SME" : ""} — TradingView`}
                                >
                                  {b.ticker.toUpperCase()}
                                  {b.is_sme ? <em className="gov-other-sme">SME</em> : null}
                                </a>
                              ))}
                              {extra > 0 ? (
                                <button
                                  type="button"
                                  className="gov-other-more"
                                  title={`Show all ${others.length} other boards`}
                                  onClick={() =>
                                    drillDirector(
                                      d.person_id,
                                      d.name,
                                      `${c.name} (${c.ticker})`,
                                    )
                                  }
                                >
                                  +{extra}
                                </button>
                              ) : null}
                            </span>
                          ) : null}
                        </span>
                        <span className="muted">
                          {[d.designation, d.category]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </li>
                      );
                    })}
                </ul>
                )}
              </article>
            );
          })}
        </div>
      ) : null}

      {!inDrill && data && data.pages > 1 ? (
        <div className="pager">
          <button
            type="button"
            className="btn-ghost"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Prev
          </button>
          <span>
            Page {data.page} / {data.pages}
          </span>
          <button
            type="button"
            className="btn-ghost"
            disabled={page >= data.pages || loading}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      ) : null}
    </div>
  );
}
