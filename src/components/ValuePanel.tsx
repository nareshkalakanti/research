"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { PortfolioScoreLine } from "@/components/PortfolioScoreLine";
import { exchangeMatch, MultiPick, type ExchangeId } from "@/components/FilterBar";
import { readStockFilter, saveStockFilter } from "@/components/StockFilterBar";
import { MarketScoreChart } from "@/components/MarketScoreChart";
import { useValueSource, valueApi, ValueSourceContext, type ValueSource } from "@/components/value-source";
import { PageScanButton } from "@/components/PageScanButton";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import { PORTFOLIO_BAG } from "@/lib/portfolio-review-types";
import { napkinUrl, tradingviewUrl, websiteUrl } from "@/lib/links";
import { RevenueEarningsChart } from "@/components/RevenueEarningsChart";
import type { QuarterPanel } from "@/lib/quarter-panel";
import { useUrlEnumParam } from "@/lib/url-enum-param";
import { rankValueSet } from "@/lib/value-rank";

/**
 * Value page (dark): an Intrinsic Value style ranking tool — Sales growth 3Y,
 * ROCE 3Y and P/B ranked inside whatever set you filter to, ranks summed into a
 * total score (lower = better) — and industry Favour / Out of favour breadth
 * (Full Market + industries). Industries are Screener.in leaves.
 */

type Stock = {
  t: string;
  name: string;
  market: string;
  sector: string | null;
  industry: string | null;
  group_key?: string | null;
  group_name?: string | null;
  mcap: number | null;
  web: string | null;
  sales3y: number | null;
  roce3y: number | null;
  pb: number | null;
  src?: "screener" | "upstox" | "yahoo" | null;
  /** Legs can't be completed from the company's own results (not a data gap). */
  na?: "no_revenue" | "short_history" | "erratic" | "negative_equity" | null;
  /** 3-yr sales growth measured from a trough: shown, ranked last on growth. */
  sales_recovery?: boolean;
};

const NA_LABEL: Record<NonNullable<Stock["na"]>, { short: string; title: string }> = {
  no_revenue: { short: "No revenue", title: "No or tiny sales (under ₹1 Cr) in the 3-year window: growth has no meaning" },
  short_history: { short: "Under 4 yrs", title: "Fewer than 4 years of annual results: no 3-year growth yet" },
  erratic: { short: "Erratic revenue", title: "Erratic revenue" },
  negative_equity: { short: "Negative equity", title: "Negative equity" },
};

function NaChip({ na }: { na: NonNullable<Stock["na"]> }) {
  return (
    <span className="vx-na" title={NA_LABEL[na].title}>
      {NA_LABEL[na].short}
    </span>
  );
}
type Industry = { name: string; n: number; ranked: number };
type Wind = {
  industry: string;
  sector: string | null;
  n: number;
  above: number;
  below: number;
  score: number;
  ret3m: number | null;
  indicator: "FAVOUR" | "OUT" | "NEUTRAL" | "FEW";
  is_market?: boolean;
  is_index?: boolean;
};
type Ranked = Stock & { gR: number; rR: number; pR: number; total: number; rank: number };
/** Unranked: no Sales growth / ROCE / P/B yet — listed after the ranked ones. */
type Row = Ranked | (Stock & { gR: null; rR: null; pR: null; total: null; rank: null });

type Filters = {
  q: string;
  sectors: string[];
  industries: string[];
  minCount: number;
  minCap: string;
  maxCap: string;
  exch: string;
  /** Set when a company is picked from the suggestions: show that code only. */
  code?: string;
};

/** Default: full Screener universe (~5K). Min market cap is opt-in via the filter. */
const EMPTY: Filters = {
  q: "",
  sectors: [],
  industries: [],
  minCount: 0,
  minCap: "",
  maxCap: "",
  exch: "all",
};

const EXCH_IDS: ExchangeId[] = ["all", "NSE", "NSE SME", "BSE", "BSE SME"];
/** Exchange filter: All · NSE · NSE SME · BSE · BSE SME (the shared stock filter). Older "main" / "sme" read as All. */
function boardOf(exch: string): ExchangeId {
  return EXCH_IDS.includes(exch as ExchangeId) ? (exch as ExchangeId) : "all";
}

function matchesBoard(r: Pick<Stock, "market">, board: ExchangeId): boolean {
  return exchangeMatch(r.market, board);
}

/** Value's own filter values, saved like every page's stock filter (V-Stock keeps its own). */
const saveKeyOf = (source: ValueSource) => (source === "stockscans" ? "vstock" : "value");
function savedFilters(source: ValueSource): Filters {
  const s = readStockFilter(saveKeyOf(source));
  // No exchange control on Ranking: a saved exchange choice must not filter unseen.
  return { ...EMPTY, minCap: s.min, maxCap: s.max, industries: s.industries, exch: "all" };
}

/** Market cap band; a min above the max is read the other way round. */
function capBand(f: Filters): [number, number] {
  const a = Number(f.minCap) || 0;
  const b = Number(f.maxCap) || 0;
  return a && b && a > b ? [b, a] : [a, b];
}

function inCap(r: Pick<Stock, "mcap">, [min, max]: [number, number]): boolean {
  if (min && (r.mcap ?? 0) < min) return false;
  if (max && (r.mcap ?? Infinity) > max) return false;
  return true;
}

/** Search: an exact code shows that company only; otherwise name, code or industry. */
function matchesSearch(r: Pick<Stock, "t" | "name" | "industry">, raw: string, exact: boolean): boolean {
  const q = raw.trim().toLowerCase();
  if (!q) return true;
  if (exact) return r.t.toLowerCase() === q;
  return r.name.toLowerCase().includes(q) || r.t.toLowerCase().includes(q) || (r.industry ?? "").toLowerCase().includes(q);
}

const isDefault = (f: Filters) =>
  !f.q.trim() &&
  !f.sectors.length &&
  !f.industries.length &&
  !f.minCount &&
  !f.minCap &&
  !f.maxCap &&
  boardOf(f.exch) === "all";

/** One industry opened from a link (all sizes, so the companies seen elsewhere are here). */
const industryFilters = (name: string): Filters => ({ ...EMPTY, industries: [name], minCap: "" });

/** `?ind=` keeps an opened industry in browser history, so Back returns to the full list. */
function readIndParam(): string {
  if (typeof window === "undefined") return "";
  return (new URLSearchParams(window.location.search).get("ind") || "").trim();
}

function setIndParam(name: string, mode: "push" | "replace"): void {
  const url = new URL(window.location.href);
  if (name) url.searchParams.set("ind", name);
  else url.searchParams.delete("ind");
  const href = `${url.pathname}${url.search}${url.hash}`;
  if (href === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  if (mode === "push") window.history.pushState(window.history.state, "", href);
  else window.history.replaceState(window.history.state, "", href);
}

const PAGE = 25;

/** Market cap with two decimals (₹16,727.26 Cr), as in the ranking table. */
const cr2 = (v: number | null) =>
  v == null ? "—" : `₹${v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Cr`;
const cr = (v: number | null) => (v == null ? "—" : `₹${v.toLocaleString("en-IN", { maximumFractionDigits: v < 100 ? 2 : 0 })} Cr`);
const pct = (v: number | null) => (v == null ? "—" : `${v.toFixed(2)}%`);

/** Rank each leg inside the set (ties share the lower rank), sum = total score. */
function rankSet(rows: Stock[]): Ranked[] {
  return rankValueSet(rows);
}

type Job = { kind: string; running: boolean; done: number; total: number; filled: number; error: string | null } | null;

/** One line: what the 30-min background job has filled, and when it runs next. */
function AutoFillStatus() {
  type S = {
    last_run: string | null;
    next_run: string | null;
    tried_24h: number;
    filled_24h: number;
    screener_paused_until: string | null;
    pages_left_this_hour: number;
    job: Job & { kind?: string };
  };
  const [st, setSt] = useState<S | null>(null);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const j = (await (await fetch("/api/value-tools?kind=auto", { cache: "no-store" })).json()) as S & { ok?: boolean };
        if (live && j.ok !== false) setSt(j);
      } catch {
        /* status is optional */
      }
    };
    void load();
    const id = window.setInterval(load, 60_000);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, []);
  if (!st) return null;
  const hm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—");
  const running = !!st.job?.running && st.job.kind === "auto";
  return (
    <p className="vx-hint vx-auto">
      <span className={`vx-auto-dot${running ? " on" : st.screener_paused_until ? " paused" : ""}`} aria-hidden />
      Auto-fill (every 30 min while the app is open):{" "}
      {running ? `running now · ${st.job!.done} of ${st.job!.total}` : `last run ${hm(st.last_run)} · next ≈ ${hm(st.next_run)}`} ·{" "}
      {st.filled_24h} filled of {st.tried_24h} tried in 24 h ·{" "}
      {st.screener_paused_until
        ? `Paused until ${hm(st.screener_paused_until)}`
        : `${st.pages_left_this_hour} pages left this hour`}
    </p>
  );
}

/** "Fetch missing data": Yahoo fill for stocks without Sales / ROCE / P/B. */
function FillBar({ missing, fetchable, onDone }: { missing: number; fetchable: number; onDone: () => void }) {
  const [job, setJob] = useState<Job>(null);
  const load = useCallback(async () => {
    try {
      const j = (await (await fetch("/api/value-tools?kind=job", { cache: "no-store" })).json()) as { job: Job };
      setJob(j.job);
      return j.job;
    } catch {
      return null;
    }
  }, []);
  useEffect(() => {
    const id = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(id);
  }, [load]);
  const mine = !!job?.running && (job.kind === "rotqy" || job.kind === "valq");
  useEffect(() => {
    if (!mine) return;
    const id = window.setInterval(async () => {
      const j = await load();
      if (!j?.running) onDone();
    }, 5000);
    return () => window.clearInterval(id);
  }, [mine, load, onDone]);
  const post = async (body: object) => {
    const j = (await (
      await fetch("/api/value-tools", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    ).json()) as { job: Job };
    setJob(j.job);
  };
  if (!missing && !mine) return null;
  return (
    <>
    <div className="vx-fill">
      {mine ? (
        <>
          <span className="vx-fill-dot" aria-hidden />
          <span>
            Fetching missing data · {job!.done.toLocaleString("en-IN")} of{" "}
            {job!.total.toLocaleString("en-IN")} · {job!.filled.toLocaleString("en-IN")} found
          </span>
          <button type="button" className="vx-btn" onClick={() => void post({ stop: true })}>
            Stop
          </button>
        </>
      ) : (
        <>
          <span>
            {missing.toLocaleString("en-IN")} stocks can&apos;t be ranked yet.{" "}
            {fetchable > 0 ? (
              <>
                {fetchable.toLocaleString("en-IN")} still need their data fetched
                {missing - fetchable > 0
                  ? `; ${(missing - fetchable).toLocaleString("en-IN")} have no usable data`
                  : ""}
                .
              </>
            ) : (
              <>All have been checked — they have no usable data.</>
            )}
          </span>
          {fetchable > 0 ? (
            <button
              type="button"
              className="vx-btn"
              disabled={!!job?.running}
              title={
                job?.running
                  ? "Another background job is running — try again shortly"
                  : "Fetch missing data"
              }
              onClick={() => void post({})}
            >
              Fetch next {Math.min(40, fetchable)}
            </button>
          ) : null}
        </>
      )}
    </div>
    <AutoFillStatus />
    </>
  );
}

const VALUE_SUBTABS = [
  "rank",
  "cycle",
  "groups",
  "valuation",
  "winds",
  "earnings",
] as const;
type ValueSubTab = (typeof VALUE_SUBTABS)[number];

/** One history step: ranking tool + industry, leaving the previous Value subtab behind for Back. */
function pushRankIndustry(name: string, returnTab: ValueSubTab): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("v"); // rank is the default subtab
  url.searchParams.set("ind", name);
  const href = `${url.pathname}${url.search}${url.hash}`;
  if (href === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  window.history.pushState({ valueReturn: returnTab }, "", href);
}

const RETURN_TAB_LABEL: Partial<Record<ValueSubTab, string>> = {
  winds: "Upcycle / Downcycle",
  cycle: "Industry cycle",
  groups: "Groups",
  valuation: "Valuation",
  earnings: "Earnings Trends",
};

/**
 * `source="stockscans"`: the V-Stock pages, the same tool grouped by StockScans' industries
 * (Market Cycle, Ranking and Industry Cycle).
 */
export function ValuePanel({ source = "screener" }: { source?: ValueSource }) {
  const [tab, setTab] = useUrlEnumParam("v", VALUE_SUBTABS, "rank");
  const [rows, setRows] = useState<Stock[] | null>(null);
  const [industries, setIndustries] = useState<Industry[]>([]);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<Filters>(() => {
    const ind = readIndParam();
    return ind ? industryFilters(ind) : savedFilters(source);
  });
  const [applied, setApplied] = useState<Filters>(draft);
  const [page, setPage] = useState(0);
  /** Ranking row opened to show its Portfolio score. */
  const [openT, setOpenT] = useState<string | null>(null);
  /** Industry currently shown because of `?ind=` (cleared filters on Back). */
  const [openedInd, setOpenedInd] = useState(readIndParam);
  /** Value subtab to restore when leaving an industry opened from Cycle / Winds / Valuation. */
  const [returnTab, setReturnTab] = useState<ValueSubTab | null>(null);
  /** Bumped after a quality fill / page Scan so the table picks up the new data. */
  const [reloadKey, setReloadKey] = useState(0);
  const [scanning, setScanning] = useState(false);
  /** Unranked stocks Screener has not been asked about in the last 30 days. */
  const [fetchable, setFetchable] = useState(0);
  const reload = useCallback(() => setReloadKey((n) => n + 1), []);
  /** Search suggestions open while typing; a pick, Escape or leaving the box closes them. */
  const [suggestOn, setSuggestOn] = useState(false);

  useEffect(() => {
    let live = true;
    setScanning(true);
    void (async () => {
      try {
        const res = await fetch(valueApi("kind=universe", source), { cache: "no-store" });
        const j = (await res.json()) as {
          ok?: boolean;
          error?: string;
          rows?: Stock[];
          industries?: Industry[];
          as_of?: string | null;
          unranked_fetchable?: number;
        };
        if (!live) return;
        if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
        setRows(j.rows ?? []);
        setIndustries(j.industries ?? []);
        setAsOf(j.as_of ?? null);
        setFetchable(j.unranked_fetchable ?? 0);
        setErr(null);
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (live) setScanning(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [reloadKey, source]);

  /** Real data gaps: legs incomplete and not explained by the company's own results. */
  const missingAll = useMemo(
    () => (rows ?? []).filter((r) => !r.na && (r.sales3y == null || r.roce3y == null || r.pb == null || r.pb <= 0)).length,
    [rows],
  );

  const apply = useCallback((f: Filters) => {
    setApplied(f);
    setPage(0);
  }, []);

  /** Apply Ranking (and Reset): rank on these filters. */
  const applyNow = useCallback(
    (next: Filters) => {
      setDraft(next);
      apply(next);
      const ind = next.industries.length === 1 ? next.industries[0]! : "";
      setOpenedInd(ind);
      if (ind) setIndParam(ind, "replace");
      else setIndParam("", "replace");
    },
    [apply],
  );

  /** Filter changes rank on their own: lists at once, typed fields after a short pause. */
  const stage = useCallback((next: Filters) => setDraft(next), []);
  useEffect(() => {
    if (draft === applied) return;
    const id = window.setTimeout(() => applyNow(draft), 400);
    return () => window.clearTimeout(id);
  }, [draft, applied, applyNow]);

  // Remember the stock filter (not an industry opened from a link).
  useEffect(() => {
    if (openedInd) return;
    saveStockFilter(saveKeyOf(source), { min: applied.minCap, max: applied.maxCap, industries: applied.industries, exch: boardOf(applied.exch) });
  }, [applied, openedInd, source]);

  /** Open the ranking tool on one industry (from Cycle / Winds / Valuation). One Back returns. */
  const openIndustry = useCallback(
    (name: string) => {
      // All sizes: the companies seen on Valuation / Cycle / Winds must be here too.
      const from = tab;
      const f = industryFilters(name);
      setDraft(f);
      apply(f);
      setOpenedInd(name);
      setReturnTab(from === "rank" ? null : from);
      setTab("rank", "none");
      pushRankIndustry(name, from);
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    [apply, setTab, tab],
  );

  const backToReturnTab = useCallback(() => {
    const dest = returnTab;
    setReturnTab(null);
    setOpenedInd("");
    setDraft(EMPTY);
    apply(EMPTY);
    if (dest && window.history.state && (window.history.state as { valueReturn?: string }).valueReturn === dest) {
      window.history.back();
      return;
    }
    setIndParam("", "replace");
    if (dest) setTab(dest);
  }, [apply, returnTab, setTab]);

  // Back / Forward: restore or clear the industry opened via `?ind=` (tab comes from `v=`).
  useEffect(() => {
    const onPop = () => {
      const ind = readIndParam();
      if (ind === openedInd) return;
      setOpenedInd(ind);
      setReturnTab(ind ? returnTab : null);
      const f = ind ? industryFilters(ind) : EMPTY;
      setDraft(f);
      apply(f);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [apply, openedInd, returnTab]);

  /** Board · cap: the set that industry sizes and picker counts are read from. */
  const scope = useCallback(
    (f: Filters, skip: { industry?: boolean } = {}) => {
      const band = capBand(f);
      const board = boardOf(f.exch);
      return (rows ?? []).filter((r) => {
        if (!matchesBoard(r, board)) return false;
        if (!inCap(r, band)) return false;
        if (!skip.industry) {
          if (f.sectors.length && !f.sectors.includes(r.sector ?? "")) return false;
          if (f.industries.length && !f.industries.includes(r.industry ?? "")) return false;
        }
        return true;
      });
    },
    [rows],
  );

  const ranked = useMemo(() => {
    if (!rows) return [];
    // Industry size counts only the companies the other filters keep (board · cap).
    const sizes = new Map<string, number>();
    for (const r of scope(applied, { industry: true })) sizes.set(r.industry ?? "", (sizes.get(r.industry ?? "") ?? 0) + 1);
    const set = scope(applied).filter((r) => !applied.minCount || (sizes.get(r.industry ?? "") ?? 0) >= applied.minCount);
    // Rank the whole filtered set, then search only narrows what is shown.
    const done = rankSet(set);
    const have = new Set(done.map((r) => r.t));
    const rest = set
      .filter((r) => !have.has(r.t))
      .sort((a, b) => (b.mcap ?? 0) - (a.mcap ?? 0))
      .map((r) => ({ ...r, gR: null, rR: null, pR: null, total: null, rank: null }));
    const all: Row[] = [...done, ...rest];
    const exact = !!applied.code && applied.code.toLowerCase() === applied.q.trim().toLowerCase();
    return all.filter((r) => matchesSearch(r, applied.q, exact));
  }, [rows, applied, scope]);

  /** Picker counts follow the other filters; empty options are hidden (picked ones stay). */
  const industryOptions = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of scope(draft, { industry: true })) n.set(r.industry ?? "", (n.get(r.industry ?? "") ?? 0) + 1);
    return industries
      .filter((i) => (n.get(i.name) ?? 0) > 0 || draft.industries.includes(i.name))
      .map((i) => ({ id: i.name, label: i.name, count: n.get(i.name) ?? 0, title: `${i.ranked} of ${i.n} ranked in all of Value` }));
  }, [industries, scope, draft]);

  const rankedN = useMemo(() => ranked.filter((r) => r.rank != null).length, [ranked]);
  const shownIndustries = useMemo(() => new Set(ranked.map((r) => r.industry ?? "")).size, [ranked]);
  const best = useMemo(() => ranked.find((r) => r.rank === 1) ?? null, [ranked]);

  const unranked = ranked.length - rankedN;
  /** Unranked because the company's own results rule it out (not a data gap). */
  const notRankable = useMemo(() => ranked.filter((r) => r.rank == null && r.na).length, [ranked]);
  const noData = unranked - notRankable;

  const pages = Math.max(1, Math.ceil(ranked.length / PAGE));
  const shown = ranked.slice(page * PAGE, page * PAGE + PAGE);

  /** Typeahead: companies + industries from the loaded universe (respects Board). */
  const searchSuggest = useMemo(() => {
    const needle = draft.q.trim().toLowerCase();
    if (!suggestOn || needle.length < 2 || !rows) return { cos: [] as Stock[], inds: [] as Industry[] };
    const board = boardOf(draft.exch);
    const cos = rows
      .filter((r) => matchesBoard(r, board))
      .filter((r) => r.t.toLowerCase().startsWith(needle) || r.name.toLowerCase().includes(needle))
      .sort((a, b) => (b.mcap ?? 0) - (a.mcap ?? 0))
      .slice(0, 6);
    const inds = industries
      .filter((i) => i.name.toLowerCase().includes(needle))
      .slice(0, 4);
    return { cos, inds };
  }, [draft.q, draft.exch, rows, industries, suggestOn]);

  return (
    <ValueSourceContext.Provider value={source}>
    <section className={tab === "rank" ? "pcd panel strategy-panel vx-pcd vx" : "vx"}>
      <header className={tab === "rank" ? "pcd-hero" : "vx-head"}>
        <div>
          {tab === "rank" ? (
            <>
              <h1 className="pcd-title">
                Intrinsic Value <em>Ranking</em>
              </h1>
              {source === "stockscans" ? (
                <p className="vx-hint" title="Industries from StockScans; same stocks, prices and ranking rules as the Value tool">
                  V-Stock · StockScans industries
                </p>
              ) : null}
            </>
          ) : (
            <>
              <span className={`vx-eyebrow${tab === "winds" ? " vx-eyebrow--cycle" : ""}`}>
                {tab === "cycle"
                  ? "Industry cycle map"
                  : tab === "groups"
                    ? "Business groups"
                  : tab === "valuation"
                    ? "Sector valuation"
                    : tab === "earnings"
                      ? "Wealth & analytics"
                      : "UPCYCLE / DOWN CYCLE INDICATOR"}
              </span>
              <h2 className="vx-title">
                {tab === "cycle" ? (
                  <>
                    Industry <span>Cycle</span>
                  </>
                ) : tab === "groups" ? (
                  <>
                    Group <span>Ranking</span>
                  </>
                ) : tab === "valuation" ? (
                  <>
                    Sector <span>Valuation</span>
                  </>
                ) : tab === "earnings" ? (
                  <>
                    Earnings <span>Trends</span>
                  </>
                ) : (
                  <>
                    Market &amp; Sector <span>Upcycle &amp; Downcycle</span> indicator
                  </>
                )}
              </h2>
              {source === "stockscans" ? (
                <p className="vx-hint" title="Industries from StockScans; same stocks, prices and rules as the Value tool">
                  V-Stock · StockScans industries
                </p>
              ) : null}
            </>
          )}
          {tab === "rank" && returnTab && RETURN_TAB_LABEL[returnTab] ? (
            <div className="vx-back-row">
              <button type="button" className="vx-back" onClick={backToReturnTab}>
                ← Back to {RETURN_TAB_LABEL[returnTab]}
                {openedInd ? ` · ${openedInd}` : ""}
              </button>
              {openedInd ? <IndustrySignalChips industry={openedInd} /> : null}
            </div>
          ) : tab === "rank" && openedInd ? (
            <div className="vx-back-row">
              <span className="vx-ind-focus">{openedInd}</span>
              <IndustrySignalChips industry={openedInd} />
            </div>
          ) : null}
        </div>
        <div className="vx-actions">
          <PageScanButton
            busy={scanning}
            onScanned={reload}
            title="Rebuild Value tables"
          />
        </div>
      </header>

      {err ? <p className="vx-msg vx-msg--err">Could not load: {err}</p> : null}

      {tab === "rank" ? (
        <>
          <form
            className="vx-card vx-filters"
            onSubmit={(e) => {
              e.preventDefault();
              applyNow(draft);
            }}
          >
            <div className="vx-filters-one vx-filters-five">
              <label className="vx-field vx-filters-search">
                <span className="vx-label">Search Company</span>
                <input
                  type="search"
                  value={draft.q}
                  onChange={(e) => {
                    setDraft({ ...draft, q: e.target.value, code: undefined });
                    setSuggestOn(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setSuggestOn(false);
                  }}
                  onBlur={() => window.setTimeout(() => setSuggestOn(false), 150)}
                  placeholder="Search by company, NSE or BSE code"
                  autoComplete="off"
                  aria-autocomplete="list"
                />
                {searchSuggest.cos.length || searchSuggest.inds.length ? (
                  <ul className="vx-suggest" role="listbox">
                    {searchSuggest.inds.map((i) => (
                      <li key={`ind-${i.name}`}>
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setSuggestOn(false);
                            stage({ ...draft, q: "", code: undefined, industries: [i.name], sectors: [] });
                          }}
                        >
                          <strong>{i.name}</strong>
                          <span>
                            Industry · {i.n.toLocaleString("en-IN")} cos · {i.ranked} ranked
                          </span>
                        </button>
                      </li>
                    ))}
                    {searchSuggest.cos.map((r) => (
                      <li key={r.t}>
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setSuggestOn(false);
                            stage({ ...draft, q: r.t, code: r.t, industries: [], sectors: [] });
                          }}
                        >
                          <strong>{r.name}</strong>
                          <span>
                            {r.t} · {r.market}
                            {r.industry ? ` · ${r.industry}` : ""}
                            {r.mcap != null ? ` · ₹${Math.round(r.mcap).toLocaleString("en-IN")} Cr` : ""}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </label>
              <div className="vx-field vx-field--pick">
                <span className="vx-label">Industry</span>
                <MultiPick
                  label="Industry"
                  allLabel="All industries"
                  values={draft.industries}
                  options={industryOptions}
                  onChange={(v) => stage({ ...draft, industries: v, sectors: [] })}
                  searchable
                />
              </div>
              <label className="vx-field">
                <span className="vx-label">Stock Count</span>
                <select
                  value={draft.minCount}
                  onChange={(e) => stage({ ...draft, minCount: Number(e.target.value) })}
                  title="Keep industries with at least this many companies after the other filters"
                >
                  <option value={0}>No Filter</option>
                  {[5, 10, 20, 50].map((n) => (
                    <option key={n} value={n}>
                      {n}+ stocks
                    </option>
                  ))}
                </select>
              </label>
              <label className="vx-field">
                <span className="vx-label">Min Market Cap</span>
                <input
                  inputMode="numeric"
                  value={draft.minCap}
                  onChange={(e) => stage({ ...draft, minCap: e.target.value.replace(/[^\d.]/g, "") })}
                  placeholder="₹ Cr"
                  aria-label="Min market cap in crore"
                />
              </label>
              <label className="vx-field">
                <span className="vx-label">Max Market Cap</span>
                <input
                  inputMode="numeric"
                  value={draft.maxCap}
                  onChange={(e) => stage({ ...draft, maxCap: e.target.value.replace(/[^\d.]/g, "") })}
                  placeholder="₹ Cr"
                  aria-label="Max market cap in crore"
                />
              </label>
              <div className="vx-actions vx-filters-actions">
                {!isDefault(draft) || !isDefault(applied) ? (
                  <button
                    type="button"
                    className="vx-btn"
                    onClick={() => {
                      applyNow(EMPTY);
                      setReturnTab(null);
                    }}
                  >
                    Reset
                  </button>
                ) : null}
              </div>
            </div>
          </form>

          {rows ? <FillBar missing={missingAll} fetchable={fetchable} onDone={reload} /> : null}

          {rows ? (
            <div className="vx-kpis">
              <div className="vx-card vx-kpi" title={`${rankedN.toLocaleString("en-IN")} of them ranked`}>
                <span className="vx-label">Companies shown</span>
                <strong>{ranked.length.toLocaleString("en-IN")}</strong>
              </div>
              <div className="vx-card vx-kpi">
                <span className="vx-label">Industries</span>
                <strong>{shownIndustries.toLocaleString("en-IN")}</strong>
              </div>
              <div className="vx-card vx-kpi" title={best ? `${best.name} (${best.t}) · score ${best.total ?? "—"}` : undefined}>
                <span className="vx-label">Best ranked</span>
                <strong>{best?.name ?? "—"}</strong>
              </div>
            </div>
          ) : null}
          <div className="pcd-meta">
            <span>Ranked companies</span>
            <span>
              {noData ? `${noData.toLocaleString("en-IN")} without legs (listed last) · ` : ""}
              {notRankable ? `${notRankable.toLocaleString("en-IN")} not rankable · ` : ""}
              {asOf ? `data to ${asOf.slice(0, 10)}` : ""}
            </span>
          </div>
          <div className="pcd-table-wrap">
              <table className="pcd-table vx-pcd-table">
                <colgroup>
                  <col className="vx-col-rank" />
                  <col className="vx-col-co" />
                  <col className="vx-col-ind" />
                  <col className="vx-col-mcap" />
                  <col className="vx-col-leg" />
                  <col className="vx-col-leg" />
                  <col className="vx-col-leg" />
                  <col className="vx-col-total" />
                </colgroup>
                <thead>
                  <tr>
                    <th className="num">#</th>
                    <th>Company</th>
                    <th>Industry</th>
                    <th className="num">Market cap</th>
                    <th className="num">Sales 3Y ↑</th>
                    <th className="num">ROCE 3Y ↑</th>
                    <th className="num">P/B ↓</th>
                    <th className="num">Score</th>
                  </tr>
                </thead>
                <tbody>
                  {!rows ? (
                    <tr>
                      <td colSpan={8} className="vx-empty">
                        Loading…
                      </td>
                    </tr>
                  ) : !shown.length ? (
                    <tr>
                      <td colSpan={8} className="vx-empty">
                        No companies match these filters.
                      </td>
                    </tr>
                  ) : (
                    shown.map((r) => {
                      const web = websiteUrl(r.web);
                      return (
                        <Fragment key={r.t}>
                        <tr
                          className={`vx-rank-row${r.rank === 1 ? " is-best" : ""}${openT === r.t ? " open" : ""}`}
                          title="Click for the Portfolio score"
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest("a,button")) return;
                            setOpenT((t) => (t === r.t ? null : r.t));
                          }}
                        >
                          <td className="vx-rank">{r.rank ?? "—"}</td>
                          <td>
                            <a className="vx-co" href={tradingviewUrl(r.t, r.market)} target="_blank" rel="noopener noreferrer">
                              {r.name}
                            </a>
                            <span className="vx-sub">
                              {r.t}
                              {r.market !== "NSE" ? <em>{r.market}</em> : null}
                              <ReviewPlusButton ticker={r.t} bag={PORTFOLIO_BAG} />
                              <a className="np-chip" href={napkinUrl(r.t)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                                NP
                              </a>
                              {web ? (
                                <a className="np-chip" href={web} target="_blank" rel="noopener noreferrer" title={r.web ?? ""}>
                                  Web
                                </a>
                              ) : null}
                            </span>
                          </td>
                          <td>
                            <button type="button" className="vx-link" onClick={() => openIndustry(r.industry ?? "")} title="Rank this industry only">
                              {r.industry ?? "—"}
                            </button>
                          </td>
                          <td className="num">{cr2(r.mcap)}</td>
                          <td className="num">
                            <span>
                              {r.sales3y == null && r.na && r.na !== "negative_equity" ? <NaChip na={r.na} /> : pct(r.sales3y)}
                              {r.sales_recovery ? (
                                <>
                                  {" "}
                                  <span className="vx-na" title="3-year sales growth measured from a trough: shown, ranked last on growth">
                                    Recovery
                                  </span>
                                </>
                              ) : null}
                              {r.src === "yahoo" ? <sup className="vx-src">Y</sup> : null}
                              {r.src === "upstox" ? <sup className="vx-src">U</sup> : null}
                            </span>{" "}
                            {r.gR != null ? <span className="vx-r">({r.gR})</span> : null}
                          </td>
                          <td className={`num ${(r.roce3y ?? 0) < 0 ? "neg" : ""}`}>
                            {pct(r.roce3y)} {r.rR != null ? <span className="vx-r">({r.rR})</span> : null}
                          </td>
                          <td className="num">
                            {r.pb != null ? r.pb.toFixed(2) : r.na === "negative_equity" ? <NaChip na="negative_equity" /> : "—"}{" "}
                            {r.pR != null ? <span className="vx-r">({r.pR})</span> : null}
                          </td>
                          <td className="num vx-total">
                            {r.total ?? (r.na ? <span className="vx-nodata">Not rankable</span> : <span className="vx-nodata">No data yet</span>)}
                          </td>
                        </tr>
                        {openT === r.t ? (
                          <tr className="vx-rank-open">
                            <td />
                            <td colSpan={7}>
                              <PortfolioScoreLine ticker={r.t} />
                            </td>
                          </tr>
                        ) : null}
                        </Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
          </div>
          <div className="vx-pager">
            <button type="button" className="pcd-ghost-btn" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              Previous
            </button>
            <span className="pcd-sub" style={{ margin: 0, letterSpacing: "0.06em" }}>
              Page {page + 1} of {pages}
            </span>
            <button type="button" className="pcd-ghost-btn" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>
              Next
            </button>
          </div>
        </>
      ) : tab === "cycle" ? (
        <CycleView rows={rows} onOpen={openIndustry} />
      ) : tab === "groups" ? (
        <GroupsView rows={rows} />
      ) : tab === "valuation" ? (
        <ValuationView />
      ) : tab === "earnings" ? (
        <EarningsTrendsView universe={rows} />
      ) : (
        <WindsView onOpen={openIndustry} />
      )}
    </section>
    </ValueSourceContext.Provider>
  );
}

type CycleStatus = "deep_out" | "out" | "extreme_hot" | "hot" | "neutral" | "few" | "no_history";
type CycleRow = {
  industry: string;
  status: CycleStatus;
  ret3y: number | null;
  ret5y: number | null;
  avg3y?: number | null;
  avg5y?: number | null;
  status_median?: CycleStatus;
  thin?: boolean;
  n: number;
  cov3y: number;
  cov5y: number;
};
/** Breadth signal: share of stocks above vs below their 50-day average. */
type WindSignal = "UPCYCLE" | "DOWNCYCLE" | "NEUTRAL" | "FEW";

/** Same cut-offs as the server's In favour / Out of favour (±0.2, i.e. 1.20 / 0.80 on the 0–2 scale). */
const WIND_BAND = 0.2;
const WIND_MIN_STOCKS = 3;

function windSignal(score: number, n: number): WindSignal {
  if (n < WIND_MIN_STOCKS) return "FEW";
  if (score >= WIND_BAND) return "UPCYCLE";
  if (score <= -WIND_BAND) return "DOWNCYCLE";
  return "NEUTRAL";
}

const SIGNAL_LABEL: Record<WindSignal, string> = {
  UPCYCLE: "▲ UPCYCLE",
  DOWNCYCLE: "▼ DOWNCYCLE",
  NEUTRAL: "● NEUTRAL",
  FEW: "TOO FEW STOCKS",
};
const signalTone = (s: WindSignal) => (s === "UPCYCLE" ? "up" : s === "DOWNCYCLE" ? "down" : "neu");

/** 0–2 scale with Neutral at 1.0: no "+" sign — 0.78 is below neutral, not a gain. */
function fmtWindScore(score: number): string {
  // 3 decimals within 0.01 of a cut-off (0.80 / 1.20), so 0.805 (Neutral) does not read as 0.80 (Downcycle).
  const v = 1 + score;
  const near = Math.abs(v - (1 - WIND_BAND)) < 0.01 || Math.abs(v - (1 + WIND_BAND)) < 0.01;
  return v.toFixed(near ? 3 : 2);
}

const fmtSigned = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;

function cycleReturnTitle(ret3y: number | null | undefined, ret5y: number | null | undefined): string | undefined {
  const parts: string[] = [];
  if (ret3y != null) parts.push(`3Y average: ${fmtSigned(ret3y)} a year`);
  if (ret5y != null) parts.push(`5Y average: ${fmtSigned(ret5y)} a year`);
  return parts.length ? parts.join(" · ") : undefined;
}

/** Long-term (3Y / 5Y) status pill — same look on Market cycle, Industry cycle and the ranking tool. */
function CycleTag({ row }: { row: CycleRow | null }) {
  if (!row) return <span className="vx-cyc vx-cyc--no_history" title="No 3Y / 5Y figures for this industry">—</span>;
  return (
    <span className={`vx-cyc vx-cyc--${row.status}`} title={cycleReturnTitle(row.avg3y, row.avg5y)}>
      {CYCLE_LABEL[row.status]}
    </span>
  );
}

/** Long-term status + breadth signal chips for one Screener leaf (ranking tool header). */
function IndustrySignalChips({ industry }: { industry: string }) {
  const source = useValueSource();
  const [signal, setSignal] = useState<WindSignal | null>(null);
  const [cycleRow, setCycleRow] = useState<CycleRow | null>(null);

  useEffect(() => {
    let live = true;
    const name = industry.trim();
    void (async () => {
      if (!name) {
        setSignal(null);
        setCycleRow(null);
        return;
      }
      try {
        const [wRes, cRes] = await Promise.all([
          fetch(valueApi("kind=winds", source), { cache: "no-store" }),
          fetch(valueApi("kind=cycle", source), { cache: "no-store" }),
        ]);
        const wj = (await wRes.json()) as { ok?: boolean; rows?: Wind[] };
        const cj = (await cRes.json()) as { ok?: boolean; rows?: CycleRow[] };
        if (!live) return;
        const wind = (wj.rows ?? []).find((r) => !r.is_market && r.industry === name) ?? null;
        setSignal(wind ? windSignal(wind.score, wind.n) : null);
        setCycleRow((cj.rows ?? []).find((r) => r.industry === name) ?? null);
      } catch {
        if (live) {
          setSignal(null);
          setCycleRow(null);
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [industry, source]);

  if (!signal && !cycleRow) return null;
  return (
    <span className="vx-ind-chips" aria-label={`${industry} cycle signals`}>
      {cycleRow ? <CycleTag row={cycleRow} /> : null}
      {signal ? <span className={`vx-pill vx-pill--signal-${signalTone(signal)}`}>{SIGNAL_LABEL[signal]}</span> : null}
    </span>
  );
}

function WindsView({ onOpen }: { onOpen: (industry: string) => void }) {
  const source = useValueSource();
  const [rows, setRows] = useState<Wind[] | null>(null);
  const [nifty500, setNifty500] = useState<Wind | null>(null);
  const [cycleBy, setCycleBy] = useState<Map<string, CycleRow>>(new Map());
  const [asOf, setAsOf] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** Full Market score history (weekly points): its direction goes in the hover text. */
  const [marketPts, setMarketPts] = useState<Array<{ date: string; score: number }>>([]);
  /** Default: out-of-favor list. */
  const [show, setShow] = useState<"all" | "outlist" | "upcycle" | "downcycle">("outlist");
  const [picked, setPicked] = useState<string[]>([]);
  const [minN, setMinN] = useState(WIND_MIN_STOCKS);
  /** Market Score history — Full Market only; expands under that row. */
  const [marketScoreOpen, setMarketScoreOpen] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [wRes, cRes, mRes] = await Promise.all([
          fetch(valueApi("kind=winds", source), { cache: "no-store" }),
          fetch(valueApi("kind=cycle", source), { cache: "no-store" }),
          fetch(valueApi("kind=market-score&industry=Full%20Market", source), { cache: "no-store" }),
        ]);
        const wj = (await wRes.json()) as { ok?: boolean; error?: string; rows?: Wind[]; as_of?: string | null; nifty500?: Wind | null };
        const cj = (await cRes.json()) as { ok?: boolean; error?: string; rows?: CycleRow[] };
        if (!live) return;
        if (!wRes.ok || wj.ok === false) throw new Error(wj.error || `HTTP ${wRes.status}`);
        setRows(wj.rows ?? []);
        setNifty500(wj.nifty500 ?? null);
        setAsOf(wj.as_of ?? null);
        const map = new Map<string, CycleRow>();
        if (cRes.ok && cj.ok !== false) {
          for (const r of cj.rows ?? []) map.set(r.industry, r);
        }
        setCycleBy(map);
        if (mRes.ok) {
          const mj = (await mRes.json()) as { ok?: boolean; points?: Array<{ date: string; score: number }> };
          if (live && mj.ok !== false) setMarketPts(mj.points ?? []);
        }
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [source]);

  /** "6 weeks ago 0.70 → now 0.85, rising" for the Full Market hover. */
  const marketTrend = useMemo(() => {
    if (marketPts.length < 2) return undefined;
    const cur = marketPts[marketPts.length - 1]!;
    const prev = marketPts[Math.max(0, marketPts.length - 7)]!;
    const d = cur.score - prev.score;
    const dir = d > 0.04 ? "rising" : d < -0.04 ? "falling" : "flat";
    return `Score ${prev.score.toFixed(2)} on ${prev.date} → ${cur.score.toFixed(2)} on ${cur.date}: ${dir}`;
  }, [marketPts]);

  const enriched = useMemo(() => {
    return (rows ?? []).map((r) => {
      const cycleRow = r.is_market ? null : cycleBy.get(r.industry) ?? null;
      const signal = windSignal(r.score, r.n);
      const outOfFavor = cycleRow?.status === "deep_out" || cycleRow?.status === "out";
      return { ...r, cycleRow, signal, outOfFavor };
    });
  }, [rows, cycleBy]);

  const counts = useMemo(() => {
    const c = { outlist: 0, upcycle: 0, downcycle: 0, all: 0 };
    for (const r of enriched) {
      if (r.is_market || r.n < minN) continue;
      if (picked.length && !picked.includes(r.industry)) continue;
      c.all++;
      if (r.outOfFavor) c.outlist++;
      if (r.signal === "UPCYCLE") c.upcycle++;
      if (r.signal === "DOWNCYCLE") c.downcycle++;
    }
    return c;
  }, [enriched, minN, picked]);

  const list = useMemo(() => {
    const industries = enriched
      .filter((r) => {
        if (r.is_market || r.n < minN) return false;
        if (picked.length && !picked.includes(r.industry)) return false;
        if (show === "outlist") return r.outOfFavor;
        if (show === "upcycle") return r.signal === "UPCYCLE";
        if (show === "downcycle") return r.signal === "DOWNCYCLE";
        return true;
      })
      .sort((a, b) => b.score - a.score || b.n - a.n);
    const market = enriched.find((r) => r.is_market);
    const idx = nifty500 ? { ...nifty500, cycleRow: null, signal: windSignal(nifty500.score, nifty500.n), outOfFavor: false } : null;
    return [...(market ? [market] : []), ...(idx ? [idx] : []), ...industries];
  }, [enriched, nifty500, show, minN, picked]);

  return (
    <>
      <div className="vx-card vx-wind-bar">
        <div className="vx-seg" role="group" aria-label="Show">
          {(
            [
              ["all", "All", counts.all],
              ["outlist", "Out of favor", counts.outlist],
              ["upcycle", "Upcycle", counts.upcycle],
              ["downcycle", "Downcycle", counts.downcycle],
            ] as const
          ).map(([id, label, n]) => (
            <button key={id} type="button" className={show === id ? "on" : ""} aria-pressed={show === id} onClick={() => setShow(id)}>
              {label}
              <span>{n}</span>
            </button>
          ))}
        </div>
        <label className="vx-field vx-field--inline">
          <span className="vx-label">Min stocks</span>
          <select value={minN} onChange={(e) => setMinN(Number(e.target.value))}>
            {[1, 2, 3, 5, 10, 20].map((n) => (
              <option key={n} value={n}>
                {n}+
              </option>
            ))}
          </select>
        </label>
        <MultiPick
          label="Industry"
          allLabel="All industries"
          values={picked}
          onChange={setPicked}
          options={enriched
            .filter((r) => !r.is_market && r.n >= minN)
            .map((r) => ({ id: r.industry, label: r.industry, count: r.n }))
            .sort((a, b) => a.label.localeCompare(b.label))}
          searchable
        />
        {asOf ? <span className="vx-hint vx-push">prices to {asOf}</span> : null}
      </div>

      <div className="vx-card vx-winds">
        <div className="vx-wind vx-wind--head">
          <span>Market</span>
          <span title="Median company return a year over 3 and 5 years (Industry cycle page)">Long term (3Y / 5Y)</span>
          <span title="1 + (stocks above − stocks below their 50-day average) ÷ stocks. 1.00 = as many above as below">
            Breadth score
          </span>
          <span title="Upcycle at 1.20 or more, Downcycle at 0.80 or less, Neutral between. Under 3 stocks: too few">Signal</span>
        </div>
        {err ? (
          <p className="vx-msg vx-msg--err">Could not load: {err}</p>
        ) : !rows ? (
          <p className="vx-empty">Reading prices for every industry…</p>
        ) : !list.length ? (
          <p className="vx-empty">No industries match.</p>
        ) : (
          list.map((r) => {
            // Bar grows from the 1.00 midpoint: right when more stocks are above their average, left when below.
            const half = Math.min(1, Math.abs(r.score)) * 50;
            const scoreTone = r.score >= WIND_BAND ? "pos" : r.score <= -WIND_BAND ? "neg" : "flat";
            const breadth = `${r.above} of ${r.n} above their 50-day average, ${r.below} below`;
            return (
              <Fragment key={r.industry}>
                <div className={`vx-wind vx-wind--ind${r.is_market ? " vx-wind--market vx-wind--selected" : r.is_index ? " vx-wind--market" : ""}`}>
                  {r.is_index ? (
                    <span className="vx-wind-name vx-wind-name--market" title={`${r.n} Nifty 500 stocks with prices`}>
                      {r.industry}
                    </span>
                  ) : r.is_market ? (
                    <button
                      type="button"
                      className="vx-wind-name vx-wind-name--market"
                      title={marketScoreOpen ? "Hide Full Market score history" : "Show Full Market score history"}
                      aria-expanded={marketScoreOpen}
                      onClick={() => setMarketScoreOpen((o) => !o)}
                    >
                      {r.industry}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="vx-wind-name"
                      onClick={() => onOpen(r.industry)}
                      title={`${r.n} stocks · click to view companies in ranking tool`}
                    >
                      {r.industry}
                      <span aria-hidden>↗</span>
                    </button>
                  )}
                  {r.is_market || r.is_index ? <span /> : <CycleTag row={r.cycleRow} />}
                  <div className={`vx-wind-scorecol vx-wind-scorecol--${scoreTone}`} title={breadth}>
                    <span className="vx-meter vx-meter--left" aria-hidden>
                      <span className="vx-meter-mid" />
                      <span
                        className="vx-meter-fill"
                        style={r.score >= 0 ? { left: "50%", width: `${half}%` } : { left: `${50 - half}%`, width: `${half}%` }}
                      />
                    </span>
                    <span className="vx-wind-score">{fmtWindScore(r.score)}</span>
                  </div>
                  <span
                    className={`vx-pill vx-pill--signal-${signalTone(r.signal)}`}
                    title={r.is_market ? marketTrend : r.signal === "FEW" ? `Only ${r.n} stocks: not a trend` : undefined}
                  >
                    {SIGNAL_LABEL[r.signal]}
                  </span>
                </div>
                {r.is_market && marketScoreOpen ? (
                  <div className="vx-wind-score-panel">
                    <MarketScoreChart industry="Full Market" />
                  </div>
                ) : null}
              </Fragment>
            );
          })
        )}
      </div>
    </>
  );
}

// ---- Industry cycle -------------------------------------------------------------------

const CYCLE_LABEL: Record<CycleStatus, string> = {
  deep_out: "Deep out of favour",
  out: "Out of favour",
  neutral: "Neutral",
  hot: "Hot",
  extreme_hot: "Extremely hot",
  few: "Too few companies",
  no_history: "Not enough history",
};
const CYCLE_RULE: Record<CycleStatus, string> = {
  deep_out: "5Y < 2% a year",
  out: "3Y < 0% a year",
  extreme_hot: "5Y > 35% a year",
  hot: "3Y > 25% a year",
  neutral: "everything else",
  few: "under 3 companies",
  no_history: "no company has 3Y or 5Y prices",
};
/**
 * Value › Groups: every business group (governance `company_groups`) with its listed
 * companies ranked inside the group, as the ranking tool does for an industry
 * (Sales 3Y ↑ + ROCE 3Y ↑ + P/B ↓ ranks, lowest total first). Groups by total market cap.
 */
function GroupsView({ rows }: { rows: Stock[] | null }) {
  /** Industry filter: show only these companies (their rank stays the rank inside the whole group). */
  const [inds, setInds] = useState<string[]>([]);
  /** Market cap range, ₹ Cr (either end may be blank; a min above the max is read the other way round). */
  const [minCap, setMinCap] = useState("");
  const [maxCap, setMaxCap] = useState("");
  /** Company row opened to show its Portfolio score. */
  const [openT, setOpenT] = useState<string | null>(null);
  /** A company row that opens its Portfolio score on click (links and buttons keep their own action). */
  const rowProps = (t: string) => ({
    className: `vx-rank-row${openT === t ? " open" : ""}`,
    title: "Click for the Portfolio score",
    onClick: (e: React.MouseEvent) => {
      if ((e.target as HTMLElement).closest("a,button")) return;
      setOpenT((cur) => (cur === t ? null : t));
    },
  });
  const scoreRow = (t: string) =>
    openT === t ? (
      <tr className="vx-rank-open">
        <td colSpan={7}>
          <PortfolioScoreLine ticker={t} />
        </td>
      </tr>
    ) : null;
  const all = useMemo(() => {
    if (!rows) return [];
    const by = new Map<string, { key: string; name: string; members: Stock[] }>();
    for (const r of rows) {
      if (!r.group_key) continue;
      const g = by.get(r.group_key) ?? { key: r.group_key, name: r.group_name || r.group_key, members: [] };
      g.members.push(r);
      by.set(r.group_key, g);
    }
    return [...by.values()]
      .map((g) => {
        const ranked = rankSet(g.members);
        const have = new Set(ranked.map((r) => r.t));
        const rest = g.members.filter((r) => !have.has(r.t)).sort((a, b) => (b.mcap ?? 0) - (a.mcap ?? 0));
        const mcap = g.members.reduce((a, r) => a + (r.mcap ?? 0), 0);
        return { ...g, ranked, rest, mcap };
      })
      .sort((a, b) => b.mcap - a.mcap);
  }, [rows]);
  /** Industries of group companies, most companies first. */
  const industryOpts = useMemo(() => {
    const n = new Map<string, number>();
    for (const g of all) for (const r of g.members) if (r.industry) n.set(r.industry, (n.get(r.industry) ?? 0) + 1);
    return [...n].sort((a, b) => a[0].localeCompare(b[0]));
  }, [all]);
  const list = useMemo(() => {
    const cap = capBand({ ...EMPTY, minCap, maxCap });
    if (!inds.length && !cap[0] && !cap[1]) return all;
    // Filters show fewer companies; each keeps its rank inside the whole group.
    const on = (r: Stock) => (!inds.length || inds.includes(r.industry ?? "")) && inCap(r, cap);
    return all
      .map((g) => ({ ...g, ranked: g.ranked.filter(on), rest: g.rest.filter(on), members: g.members.filter(on) }))
      .filter((g) => g.members.length > 0);
  }, [all, inds, minCap, maxCap]);
  const companies = list.reduce((a, g) => a + g.members.length, 0);
  const rankedN = list.reduce((a, g) => a + g.ranked.length, 0);

  const coCell = (r: Stock) => {
    const web = websiteUrl(r.web);
    return (
      <td className="vx-pick">
        <a className="vx-co" href={tradingviewUrl(r.t, r.market)} target="_blank" rel="noopener noreferrer">
          {r.name}
        </a>
        <span className="vx-sub">
          {r.t}
          {r.market !== "NSE" ? <em>{r.market}</em> : null}
          <ReviewPlusButton ticker={r.t} bag={PORTFOLIO_BAG} />
          <a className="np-chip" href={napkinUrl(r.t)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
            NP
          </a>
          {web ? (
            <a className="np-chip" href={web} target="_blank" rel="noopener noreferrer" title={r.web ?? ""}>
              Web
            </a>
          ) : null}
        </span>
      </td>
    );
  };

  const indCell = (r: Stock) => (
    <td className="pa-sector">
      {r.industry || r.sector || "—"}
      {r.industry && r.sector && r.sector !== r.industry ? <small className="ind-sector">{r.sector}</small> : null}
    </td>
  );

  return (
    <>
      <div className="vx-cyc-sum" role="group" aria-label="Business groups summary">
        {[
          { k: "Groups", v: list.length, rule: "with a listed company in Value" },
          { k: "Companies", v: companies, rule: "in a business group" },
          { k: "Ranked", v: rankedN, rule: "sales, ROCE and P/B all known" },
        ].map((b) => (
          <div key={b.k} className="vx-cyc-box vx-cyc-box--neutral">
            <span className="vx-cyc-box-k">{b.k}</span>
            <strong>{rows ? b.v.toLocaleString("en-IN") : "…"}</strong>
            <span className="vx-cyc-box-rule">{b.rule}</span>
          </div>
        ))}
      </div>
      <div className="vx-card vx-filters">
        <div className="vx-filters-one vx-filters-groups">
          <MultiPick
            label="Industry"
            allLabel="All industries"
            values={inds}
            options={industryOpts.map(([name, n]) => ({ id: name, label: name, count: n }))}
            onChange={setInds}
            searchable
          />
          <label className="vx-field">
            <span className="vx-label">Min Market Cap</span>
            <input inputMode="numeric" value={minCap} onChange={(e) => setMinCap(e.target.value.replace(/[^\d.]/g, ""))} placeholder="₹ Cr" />
          </label>
          <label className="vx-field">
            <span className="vx-label">Max Market Cap</span>
            <input inputMode="numeric" value={maxCap} onChange={(e) => setMaxCap(e.target.value.replace(/[^\d.]/g, ""))} placeholder="₹ Cr" />
          </label>
        </div>
      </div>
      {!rows ? (
        <p className="vx-empty">Loading groups…</p>
      ) : (
        <div className="vx-card vx-table-card">
          <div className="vx-table-head">
            <span className="vx-label vx-label--title">Companies ranked inside each group</span>
            <span className="vx-hint">Groups by total market cap</span>
          </div>
          <div className="vx-scroll">
            <table className="vx-table">
              <thead>
                <tr>
                  <th>Group / company</th>
                  <th>Industry</th>
                  <th className="num">Market cap</th>
                  <th className="num">Sales growth 3Y</th>
                  <th className="num">ROCE 3Y</th>
                  <th className="num">P/B</th>
                  <th className="num" title="Rank inside the group · total of the three ranks">Rank</th>
                </tr>
              </thead>
              <tbody>
                {list.map((g) => (
                  <Fragment key={g.key}>
                    <tr className="vx-grp">
                      <td>
                        <span className="vx-grp-name">{g.name}</span>
                      </td>
                      <td />
                      <td className="num">{cr(g.mcap)}</td>
                      <td
                        colSpan={4}
                        className="vx-hint"
                        title={inds.length ? `Rank is inside the whole group (${all.find((x) => x.key === g.key)?.members.length ?? 0} companies)` : undefined}
                      >
                        {g.members.length} {g.members.length === 1 ? "company" : "companies"} · {g.ranked.length} ranked
                      </td>
                    </tr>
                    {g.ranked.map((r) => (
                      <Fragment key={r.t}>
                      <tr {...rowProps(r.t)}>
                        {coCell(r)}
                        {indCell(r)}
                        <td className="num">{cr(r.mcap)}</td>
                        <td className="num">
                          {pct(r.sales3y)} <span className="vx-r">({r.gR})</span>
                        </td>
                        <td className="num">
                          {pct(r.roce3y)} <span className="vx-r">({r.rR})</span>
                        </td>
                        <td className="num">
                          {r.pb != null ? r.pb.toFixed(2) : r.na === "negative_equity" ? <NaChip na="negative_equity" /> : "—"}{" "}
                          <span className="vx-r">({r.pR})</span>
                        </td>
                        <td className="num vx-total">
                          #{r.rank} <span className="vx-r">· {r.total}</span>
                        </td>
                      </tr>
                      {scoreRow(r.t)}
                      </Fragment>
                    ))}
                    {g.rest.map((r) => (
                      <Fragment key={r.t}>
                      <tr {...rowProps(r.t)}>
                        {coCell(r)}
                        {indCell(r)}
                        <td className="num">{cr(r.mcap)}</td>
                        <td className="num">{pct(r.sales3y)}</td>
                        <td className="num">{pct(r.roce3y)}</td>
                        <td className="num">{r.pb != null && r.pb > 0 ? r.pb.toFixed(2) : r.na === "negative_equity" ? <NaChip na="negative_equity" /> : "—"}</td>
                        <td className="num">
                          <span className="vx-nodata">{r.na ? "Not rankable" : "No data yet"}</span>
                        </td>
                      </tr>
                      {scoreRow(r.t)}
                      </Fragment>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

const PICKS_MIN_CAP = 200;
const PICKS_PER_INDUSTRY = 3;

function CycleView({
  rows,
  onOpen,
}: {
  rows: Stock[] | null;
  onOpen: (industry: string) => void;
}) {
  const [data, setData] = useState<CycleRow[] | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [show, setShow] = useState<CycleStatus | "all" | "picks" | "deeppicks" | "outlist">("picks");
  const [minN, setMinN] = useState(3);
  const [picked, setPicked] = useState<string[]>([]);
  const source = useValueSource();
  /** Pick row opened to show its Portfolio score. */
  const [openT, setOpenT] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch(valueApi("kind=cycle", source), { cache: "no-store" });
        const j = (await res.json()) as { ok?: boolean; error?: string; rows?: CycleRow[]; as_of?: string | null };
        if (!live) return;
        if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
        setData(j.rows ?? []);
        setAsOf(j.as_of ?? null);
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [source]);

  const eligible = useMemo(() => (data ?? []).filter((r) => r.n >= minN), [data, minN]);
  const counts = useMemo(() => {
    const c: Record<CycleStatus, number> = { deep_out: 0, out: 0, neutral: 0, hot: 0, extreme_hot: 0, few: 0, no_history: 0 };
    for (const r of eligible) c[r.status]++;
    return c;
  }, [eligible]);
  const list = useMemo(
    () =>
      eligible.filter(
        (r) =>
          (show === "all" ||
            show === "picks" ||
            show === "deeppicks" ||
            (show === "outlist" ? r.status === "deep_out" || r.status === "out" : r.status === show)) &&
          (!picked.length || picked.includes(r.industry)),
      ),
    [eligible, show, picked],
  );
  const shownList = useMemo(
    () =>
      show === "outlist"
        ? [...list].sort((a, b) => (a.status === b.status ? (a.ret3y ?? 0) - (b.ret3y ?? 0) : a.status === "deep_out" ? -1 : 1))
        : list,
    [list, show],
  );

  /** Funnel: out-of-favour industries (deep only, or deep + out) → rank inside each → top 3 over ₹200 Cr. */
  const picks = useMemo(() => {
    if (!rows || (show !== "picks" && show !== "deeppicks")) return [];
    const out = list.filter((r) => r.status === "deep_out" || (show === "picks" && r.status === "out"));
    return out
      .map((c) => {
        const ranked = rankSet(rows.filter((s) => s.industry === c.industry));
        const top = ranked.filter((s) => (s.mcap ?? 0) >= PICKS_MIN_CAP).slice(0, PICKS_PER_INDUSTRY);
        return { c, top, rankedN: ranked.length };
      })
      .filter((g) => g.top.length);
  }, [rows, list, show]);
  const pickCount = picks.reduce((a, g) => a + g.top.length, 0);

  return (
    <>
      <div className="vx-cyc-sum" role="group" aria-label="Industry cycle summary">
        {(["deep_out", "out", "extreme_hot", "hot", "neutral"] as CycleStatus[]).map((st) => (
          <button
            key={st}
            type="button"
            className={`vx-cyc-box vx-cyc-box--${st}${show === st ? " on" : ""}`}
            aria-pressed={show === st}
            onClick={() => setShow((cur) => (cur === st ? "all" : st))}
          >
            <span className="vx-cyc-box-k">{CYCLE_LABEL[st]}</span>
            <strong>{data ? counts[st] : "…"}</strong>
            <span className="vx-cyc-box-rule">{CYCLE_RULE[st]}</span>
          </button>
        ))}
      </div>
      <div className="vx-card vx-wind-bar">
        <div className="vx-seg" role="group" aria-label="Show">
          <button type="button" className={show === "picks" ? "on" : ""} aria-pressed={show === "picks"} onClick={() => setShow("picks")}>
            Out-of-favour picks
          </button>
          <button
            type="button"
            className={show === "deeppicks" ? "on" : ""}
            aria-pressed={show === "deeppicks"}
            title="Top companies from Deep out of favour industries only (5Y < 2% a year)"
            onClick={() => setShow("deeppicks")}
          >
            Deep out-of-favour picks
          </button>
          <button
            type="button"
            className={show === "outlist" ? "on" : ""}
            aria-pressed={show === "outlist"}
            onClick={() => setShow("outlist")}
          >
            Deep + out of favour list<span>{counts.deep_out + counts.out}</span>
          </button>
          <button type="button" className={show === "all" ? "on" : ""} aria-pressed={show === "all"} onClick={() => setShow("all")}>
            All industries<span>{eligible.length}</span>
          </button>
        </div>
        <label className="vx-field vx-field--inline">
          <span className="vx-label">Min companies</span>
          <select value={minN} onChange={(e) => setMinN(Number(e.target.value))}>
            {[1, 2, 3, 5, 10].map((n) => (
              <option key={n} value={n}>
                {n}+
              </option>
            ))}
          </select>
        </label>
        <MultiPick
          label="Industry"
          allLabel="All industries"
          values={picked}
          onChange={setPicked}
          options={eligible.map((r) => ({ id: r.industry, label: r.industry, count: r.n })).sort((a, b) => a.label.localeCompare(b.label))}
          searchable
        />
      </div>
      <p className="vx-hint vx-cycle-rule">
        {asOf ? `prices to ${asOf}` : null}
        {(["no_history", "few"] as CycleStatus[]).map((st) =>
          counts[st] ? (
            <button
              key={st}
              type="button"
              className={`vx-cyc-more${show === st ? " on" : ""}`}
              aria-pressed={show === st}
              title={CYCLE_RULE[st]}
              onClick={() => setShow((cur) => (cur === st ? "all" : st))}
            >
              {counts[st]} {CYCLE_LABEL[st].toLowerCase()}
            </button>
          ) : null,
        )}
      </p>

      {err ? (
        <p className="vx-msg vx-msg--err">Could not load: {err}</p>
      ) : !data ? (
        <p className="vx-empty">Reading 5 years of prices for every industry…</p>
      ) : show === "picks" || show === "deeppicks" ? (
        <div className="vx-card vx-table-card">
          <div className="vx-table-head">
            <span className="vx-label vx-label--title">
              Top {PICKS_PER_INDUSTRY} from each {show === "deeppicks" ? "deep out-of-favour" : "out-of-favour"} industry · ₹{PICKS_MIN_CAP} Cr+
            </span>
            <span className="vx-hint">
              {pickCount} companies from {picks.length} industries
            </span>
          </div>
          <div className="vx-scroll">
            <table className="vx-table">
              <thead>
                <tr>
                  <th>Industry / company</th>
                  <th className="num" title="Industry average company return a year">3Y / 5Y a year</th>
                  <th className="num">Market cap</th>
                  <th className="num">Sales growth 3Y</th>
                  <th className="num">ROCE 3Y</th>
                  <th className="num">P/B</th>
                  <th className="num">Rank</th>
                </tr>
              </thead>
              <tbody>
                {picks.map(({ c, top, rankedN }) => (
                  <Fragment key={c.industry}>
                    <tr className="vx-grp">
                      <td>
                        <button type="button" className="vx-link vx-grp-name" onClick={() => onOpen(c.industry)} title="Open in the ranking tool">
                          {c.industry} ↗
                        </button>
                        <span className={`vx-cyc vx-cyc--${c.status}`}>{CYCLE_LABEL[c.status]}</span>
                      </td>
                      <td className="num">
                        <span className={(c.avg3y ?? 0) < 0 ? "neg" : ""}>{pct(c.avg3y ?? null)}</span> /{" "}
                        <span className={(c.avg5y ?? 0) < 0 ? "neg" : ""}>{pct(c.avg5y ?? null)}</span>
                      </td>
                      <td colSpan={5} className="vx-hint">
                        {c.n} {c.n === 1 ? "company" : "companies"} · {rankedN} ranked
                      </td>
                    </tr>
                    {top.map((r) => (
                      <Fragment key={r.t}>
                      <tr
                        className={`vx-rank-row${openT === r.t ? " open" : ""}`}
                        title="Click for the Portfolio score"
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest("a,button")) return;
                          setOpenT((t) => (t === r.t ? null : r.t));
                        }}
                      >
                        <td className="vx-pick">
                          <a className="vx-co" href={tradingviewUrl(r.t, r.market)} target="_blank" rel="noopener noreferrer">
                            {r.name}
                          </a>
                          <span className="vx-sub">
                            {r.t}
                            {r.market !== "NSE" ? <em>{r.market}</em> : null}
                            <ReviewPlusButton ticker={r.t} bag={PORTFOLIO_BAG} />
                            <a className="np-chip" href={napkinUrl(r.t)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                              NP
                            </a>
                            {websiteUrl(r.web) ? (
                              <a className="np-chip" href={websiteUrl(r.web)!} target="_blank" rel="noopener noreferrer" title={r.web ?? ""}>
                                Web
                              </a>
                            ) : null}
                          </span>
                        </td>
                        <td />
                        <td className="num">{cr(r.mcap)}</td>
                        <td className="num">
                          {pct(r.sales3y)} <span className="vx-r">({r.gR})</span>
                        </td>
                        <td className="num">
                          {pct(r.roce3y)} <span className="vx-r">({r.rR})</span>
                        </td>
                        <td className="num">
                          {r.pb != null ? r.pb.toFixed(2) : r.na === "negative_equity" ? <NaChip na="negative_equity" /> : "—"}{" "}
                          <span className="vx-r">({r.pR})</span>
                        </td>
                        <td className="num vx-total">
                          #{r.rank} <span className="vx-r">· {r.total}</span>
                        </td>
                      </tr>
                      {openT === r.t ? (
                        <tr className="vx-rank-open">
                          <td colSpan={7}>
                            <PortfolioScoreLine ticker={r.t} />
                          </td>
                        </tr>
                      ) : null}
                      </Fragment>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="vx-card vx-table-card">
          <div className="vx-scroll">
            <table className="vx-table">
              <thead>
                <tr>
                  <th>Industry</th>
                  <th>Status</th>
                  <th className="num" title="Average company return a year over 3 years, top and bottom 10% left out at 5+ companies (the status uses this, as on the reference slide)">3Y avg</th>
                  <th className="num" title="Median company return a year over 3 years (for comparison)">3Y median</th>
                  <th className="num" title="Average company return a year over 5 years, top and bottom 10% left out at 5+ companies (the status uses this, as on the reference slide)">5Y avg</th>
                  <th className="num" title="Median company return a year over 5 years (for comparison)">5Y median</th>
                  <th className="num">Companies</th>
                  <th className="num">Data coverage (3Y / 5Y)</th>
                </tr>
              </thead>
              <tbody>
                {shownList.map((r) => (
                  <tr key={r.industry}>
                    <td>
                      <button type="button" className="vx-link" onClick={() => onOpen(r.industry)} title="Rank this industry">
                        {r.industry} ↗
                      </button>
                    </td>
                    <td
                      title={
                        [
                          r.status_median && r.status_median !== r.status ? `By median it would be: ${CYCLE_LABEL[r.status_median]}` : "",
                          r.thin ? `Only ${r.n} ${r.n === 1 ? "company" : "companies"}: a thin read` : "",
                        ]
                          .filter(Boolean)
                          .join("\n") || undefined
                      }
                    >
                      <CycleTag row={r} />
                    </td>
                    <td className={`num ${(r.avg3y ?? 0) < 0 ? "neg" : ""}`}>{pct(r.avg3y ?? null)}</td>
                    <td
                      className={`num ${(r.ret3y ?? 0) < 0 ? "neg" : ""}`}
                      title={r.ret3y == null ? `Not enough history: ${r.cov3y} of ${r.n} companies have 3 years of prices` : undefined}
                    >
                      {pct(r.ret3y)}
                    </td>
                    <td className={`num ${(r.avg5y ?? 0) < 0 ? "neg" : ""}`}>{pct(r.avg5y ?? null)}</td>
                    <td
                      className={`num ${(r.ret5y ?? 0) < 0 ? "neg" : ""}`}
                      title={r.ret5y == null ? `Not enough history: ${r.cov5y} of ${r.n} companies have 5 years of prices` : undefined}
                    >
                      {pct(r.ret5y)}
                    </td>
                    <td className="num">{r.n}</td>
                    <td className="num vx-r">
                      {r.cov3y} / {r.cov5y}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

// ---- Sector valuation (distribution + mcap segment graphs) ------------------------------------

type ValDistBucket = { key: string; label: string; n: number };
type ValSkipReason = "no_results" | "no_prices" | "short_history" | "no_eps_now" | "pe_range" | "eps_swing" | "tiny_eps";
type ValDistribution = { analyzed: number; universe?: number; skipped?: Partial<Record<ValSkipReason, number>>; buckets: ValDistBucket[] };

const VAL_SKIP_LABEL: Record<ValSkipReason, string> = {
  no_results: "no annual results saved",
  no_prices: "no recent prices",
  short_history: "under 3 year-end P/Es in 5 years",
  no_eps_now: "loss or no current EPS",
  eps_swing: "one-off profit or earnings collapse (EPS 3× above or below usual)",
  tiny_eps: "EPS under ₹0.10",
  pe_range: "P/E under 2 or over 300",
};

/** "Scored 1,787 of 5,466" hover: why the rest were left out. */
function valSkipTitle(dist: ValDistribution): string | undefined {
  const sk = dist.skipped;
  if (!sk) return undefined;
  const lines = (Object.keys(VAL_SKIP_LABEL) as ValSkipReason[])
    .filter((k) => (sk[k] ?? 0) > 0)
    .sort((x, y) => (sk[y] ?? 0) - (sk[x] ?? 0))
    .map((k) => `${(sk[k] ?? 0).toLocaleString("en-IN")} · ${VAL_SKIP_LABEL[k]}`);
  return lines.length ? `Not scored:\n${lines.join("\n")}` : undefined;
}
type ValMcapSegment = { key: string; label: string; n: number; under_pct: number; over_pct: number };

function fmtPct1(n: number): string {
  return `${n % 1 ? n.toFixed(1) : n}%`;
}

function ValuationGraphs({
  dist,
  segments,
}: {
  dist: ValDistribution | null;
  segments: ValMcapSegment[] | null;
}) {
  const [open, setOpen] = useState(true);
  const maxN = Math.max(1, ...(dist?.buckets.map((b) => b.n) ?? [1]));
  return (
    <div className={`vx-card vx-vgraph${open ? " vx-vgraph--open" : ""}`}>
      <button
        type="button"
        className="vx-vgraph-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="vx-vgraph-toggle-title">
          Valuation &amp; Trend Graphs
          <span className="vx-vgraph-chevron" aria-hidden>
            {open ? "▾" : "▸"}
          </span>
        </span>
        <span className="vx-vgraph-toggle-hint">{open ? "Hide graphs" : "Show graphs"}</span>
      </button>
      {open ? (
        <div className="vx-vgraph-body">
          <div className="vx-vdist">
            <div className="vx-vdist-head">
              <h3 className="vx-vdist-title">Valuation Distribution</h3>
              <span className="vx-vdist-badge" title={dist ? valSkipTitle(dist) : undefined}>
                Scored {(dist?.analyzed ?? 0).toLocaleString("en-IN")}
                {dist?.universe ? ` of ${dist.universe.toLocaleString("en-IN")}` : ""}
              </span>
            </div>
            {!dist ? (
              <p className="vx-empty">Loading distribution…</p>
            ) : (
              <div className="vx-vdist-list">
                {dist.buckets.map((b) => (
                  <div key={b.key} className="vx-vdist-row">
                    <span className="vx-vdist-label">{b.label}</span>
                    <span className="vx-vdist-track" aria-hidden>
                      <span
                        className="vx-vdist-fill"
                        style={{ width: `${Math.max(b.n ? 4 : 0, (b.n / maxN) * 100)}%` }}
                      />
                    </span>
                    <span className="vx-vdist-n">{b.n.toLocaleString("en-IN")}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="vx-vseg-grid">
            <div className="vx-vseg">
              <h3 className="vx-vdist-title">Segment Undervaluation %</h3>
              {!segments ? (
                <p className="vx-empty">Loading…</p>
              ) : (
                <div className="vx-vdist-list">
                  {segments.map((s) => (
                    <div key={`u-${s.key}`} className="vx-vdist-row vx-vdist-row--seg">
                      <span className="vx-vdist-label">{s.label}</span>
                      <span className="vx-vdist-track" aria-hidden>
                        <span
                          className="vx-vdist-fill"
                          style={{ width: `${Math.min(100, s.under_pct)}%` }}
                        />
                      </span>
                      <span className="vx-vdist-n">{fmtPct1(s.under_pct)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="vx-vseg">
              <h3 className="vx-vdist-title">Segment Overvaluation %</h3>
              {!segments ? (
                <p className="vx-empty">Loading…</p>
              ) : (
                <div className="vx-vdist-list">
                  {segments.map((s) => (
                    <div key={`o-${s.key}`} className="vx-vdist-row vx-vdist-row--seg">
                      <span className="vx-vdist-label">{s.label}</span>
                      <span className="vx-vdist-track" aria-hidden>
                        <span
                          className="vx-vdist-fill"
                          style={{ width: `${Math.min(100, s.over_pct)}%` }}
                        />
                      </span>
                      <span className="vx-vdist-n">{fmtPct1(s.over_pct)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ValuationView() {
  const [dist, setDist] = useState<ValDistribution | null>(null);
  const [segments, setSegments] = useState<ValMcapSegment[] | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/value-tools?kind=valuation", { cache: "no-store" });
        const j = (await res.json()) as {
          ok?: boolean;
          error?: string;
          as_of?: string | null;
          distribution?: ValDistribution;
          mcap_segments?: ValMcapSegment[];
        };
        if (!live) return;
        if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
        setDist(j.distribution ?? null);
        setSegments(j.mcap_segments ?? null);
        setAsOf(j.as_of ?? null);
        setReady(true);
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  return (
    <>
      {asOf ? <p className="vx-hint">prices to {asOf}</p> : null}
      {err ? <p className="vx-msg vx-msg--err">Could not load: {err}</p> : null}
      {!ready && !err ? <p className="vx-empty">Working out 5 years of P/E for every company…</p> : null}
      {ready ? <ValuationGraphs dist={dist} segments={segments} /> : null}
    </>
  );
}

// ---- Earnings Trends (quarterly Revenue vs Earnings) ------------------------------------

function EarningsTrendsView({ universe }: { universe: Stock[] | null }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Stock | null>(null);
  const [panel, setPanel] = useState<QuarterPanel | null>(null);
  const [annual, setAnnual] = useState<import("@/lib/earn-annual").EarnAnnualSeries | null>(null);
  const [yoy, setYoy] = useState<{ sales_yoy: number | null; np_yoy: number | null; ebidt_yoy: number | null } | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const hits = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle || !universe) return [];
    return universe
      .filter((r) => r.t.toLowerCase().includes(needle) || r.name.toLowerCase().includes(needle))
      .slice(0, 8);
  }, [q, universe]);

  useEffect(() => {
    if (!picked) {
      setPanel(null);
      setAnnual(null);
      setYoy(null);
      setErr(null);
      return;
    }
    let live = true;
    setBusy(true);
    setErr(null);
    void (async () => {
      try {
        const sp = new URLSearchParams({ ticker: picked.t });
        if (picked.market) sp.set("market", picked.market);
        const res = await fetch(`/api/quarters?${sp}`, { cache: "no-store" });
        const j = (await res.json()) as {
          ok?: boolean;
          error?: string;
          quarters?: QuarterPanel | null;
          annual?: import("@/lib/earn-annual").EarnAnnualSeries | null;
          yoy?: { sales_yoy: number | null; np_yoy: number | null; ebidt_yoy: number | null };
          warning?: string | null;
        };
        if (!live) return;
        if (!res.ok || j.ok === false) throw new Error(j.error || "No data");
        if (!j.quarters && !j.annual) throw new Error(j.error || "No quarterly or annual data");
        setPanel(j.quarters ?? null);
        setAnnual(j.annual ?? null);
        setYoy(j.yoy ?? null);
        setWarning(j.warning ?? null);
      } catch (e) {
        if (live) {
          setPanel(null);
          setAnnual(null);
          setYoy(null);
          setErr(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (live) setBusy(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [picked]);

  return (
    <>
      <p className="vx-hint" style={{ marginBottom: 12 }}>
        Search any Indian stock to pull its historical Revenue vs. Earnings chart · quarterly
      </p>
      <div className="vx-earn">
        <aside className="vx-card vx-earn-side">
          <span className="vx-label vx-label--title">Search Stock</span>
          <input
            className="vx-earn-input"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Ticker or name"
            aria-label="Search stock"
          />
          {!universe ? <p className="vx-empty">Loading universe…</p> : null}
          {q.trim() && !hits.length ? <p className="vx-empty">No matches.</p> : null}
          <ul className="vx-earn-hits">
            {hits.map((h) => (
              <li key={h.t}>
                <button
                  type="button"
                  className={`vx-earn-hit${picked?.t === h.t ? " on" : ""}`}
                  onClick={() => {
                    setPicked(h);
                    setQ(h.t);
                  }}
                >
                  <strong>{h.t}</strong>
                  <span>{h.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <div className="vx-card vx-earn-main">
          {!picked ? (
            <p className="vx-empty">Pick a stock to see quarterly Revenue vs Earnings.</p>
          ) : (
            <RevenueEarningsChart
              panel={panel}
              yoy={yoy}
              annual={annual}
              name={picked.name}
              ticker={picked.t}
              market={picked.market}
              loading={busy}
              error={err}
              warning={warning}
            />
          )}
        </div>
      </div>
    </>
  );
}
