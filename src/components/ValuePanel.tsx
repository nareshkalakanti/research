"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { MultiPick } from "@/components/FilterBar";
import { MarketScoreChart } from "@/components/MarketScoreChart";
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
  erratic: { short: "Erratic revenue", title: "Sales moved more than 20× over 3 years: growth would mislead" },
  negative_equity: { short: "Negative equity", title: "Book value is zero or negative: no P/B (ranked last on P/B)" },
};

function NaChip({ na }: { na: NonNullable<Stock["na"]> }) {
  return (
    <span className="vx-na" title={NA_LABEL[na].title}>
      {NA_LABEL[na].short}
    </span>
  );
}
type Industry = { name: string; n: number; ranked: number };
type GovGroup = { key: string; name: string; n: number; ranked: number };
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
};
type Ranked = Stock & { gR: number; rR: number; pR: number; total: number; rank: number };
/** Unranked: no Sales growth / ROCE / P/B yet — listed after the ranked ones. */
type Row = Ranked | (Stock & { gR: null; rR: null; pR: null; total: null; rank: null });

type Filters = {
  q: string;
  sectors: string[];
  industries: string[];
  /** Governance `group_key` values (empty = all). */
  groups: string[];
  minCount: number;
  minCap: string;
  maxCap: string;
  exch: string;
};
/**
 * Board filter: all · main (NSE/BSE) · sme · group (governance business-group members only).
 */
type BoardExch = "all" | "main" | "sme" | "group";

/** Default: full Screener universe (~5K). Min market cap is opt-in via the filter. */
const EMPTY: Filters = {
  q: "",
  sectors: [],
  industries: [],
  groups: [],
  minCount: 0,
  minCap: "",
  maxCap: "",
  exch: "all",
};

function isSmeListing(market: string | null | undefined): boolean {
  const m = (market || "").toUpperCase();
  return m.includes("SME") || m.includes("EMERGE");
}

function boardOf(exch: string): BoardExch {
  return exch === "main" || exch === "sme" || exch === "group" ? exch : "all";
}

function matchesBoard(r: Pick<Stock, "market" | "group_key">, board: BoardExch): boolean {
  if (board === "main") return !isSmeListing(r.market);
  if (board === "sme") return isSmeListing(r.market);
  if (board === "group") return !!r.group_key;
  return true;
}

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
        ? `Screener paused until ${hm(st.screener_paused_until)}`
        : `Screener OK · ${st.pages_left_this_hour} pages left this hour`}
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
            Fetching Sales growth / ROCE / P/B (Yahoo, then Screener for the rest) · {job!.done.toLocaleString("en-IN")} of{" "}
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
                  ? `; ${(missing - fetchable).toLocaleString("en-IN")} have no usable data (new listing, sales of zero, negative book value or not on Screener)`
                  : ""}
                .
              </>
            ) : (
              <>All have been checked — they have no usable data (new listing, sales of zero, negative book value or not on Screener).</>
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
                  : "Sales/ROCE first (never-fetched → gaps → failed), then P/B · Screener → Upstox → Yahoo · paced; stops if Screener pushes back"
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
  valuation: "Valuation",
  earnings: "Earnings Trends",
};

export function ValuePanel() {
  const [tab, setTab] = useUrlEnumParam("v", VALUE_SUBTABS, "rank");
  const [rows, setRows] = useState<Stock[] | null>(null);
  const [industries, setIndustries] = useState<Industry[]>([]);
  const [groups, setGroups] = useState<GovGroup[]>([]);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<Filters>(() => {
    const ind = readIndParam();
    return ind ? industryFilters(ind) : EMPTY;
  });
  const [applied, setApplied] = useState<Filters>(draft);
  const [page, setPage] = useState(0);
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

  useEffect(() => {
    let live = true;
    setScanning(true);
    void (async () => {
      try {
        const res = await fetch("/api/value-tools?kind=universe", { cache: "no-store" });
        const j = (await res.json()) as {
          ok?: boolean;
          error?: string;
          rows?: Stock[];
          industries?: Industry[];
          groups?: GovGroup[];
          as_of?: string | null;
          unranked_fetchable?: number;
        };
        if (!live) return;
        if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
        setRows(j.rows ?? []);
        setGroups(j.groups ?? []);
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
  }, [reloadKey]);

  /** Real data gaps: legs incomplete and not explained by the company's own results. */
  const missingAll = useMemo(
    () => (rows ?? []).filter((r) => !r.na && (r.sales3y == null || r.roce3y == null || r.pb == null || r.pb <= 0)).length,
    [rows],
  );

  const apply = useCallback((f: Filters) => {
    setApplied(f);
    setPage(0);
  }, []);

  /** Draft + rank immediately (Industry / Group / Board picks). */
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

  /** Debounce typed filters (search · min/max cap) into applied ranking. */
  useEffect(() => {
    const id = window.setTimeout(() => {
      setApplied((prev) => {
        if (
          prev.q === draft.q &&
          prev.minCap === draft.minCap &&
          prev.maxCap === draft.maxCap &&
          prev.minCount === draft.minCount &&
          prev.exch === draft.exch &&
          prev.industries === draft.industries &&
          prev.groups === draft.groups &&
          prev.sectors === draft.sectors
        ) {
          return prev;
        }
        setPage(0);
        return draft;
      });
    }, 250);
    return () => window.clearTimeout(id);
  }, [draft]);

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

  const ranked = useMemo(() => {
    if (!rows) return [];
    const counts = new Map(industries.map((i) => [i.name, i.n]));
    const min = Number(applied.minCap) || 0;
    const max = Number(applied.maxCap) || 0;
    const set = rows.filter((r) => {
      if (applied.sectors.length && !applied.sectors.includes(r.sector ?? "")) return false;
      if (applied.industries.length && !applied.industries.includes(r.industry ?? "")) return false;
      if (applied.groups.length && !applied.groups.includes(r.group_key ?? "")) return false;
      if (applied.minCount && (counts.get(r.industry ?? "") ?? 0) < applied.minCount) return false;
      if (min && (r.mcap ?? 0) < min) return false;
      if (max && (r.mcap ?? Infinity) > max) return false;
      if (!matchesBoard(r, boardOf(applied.exch))) return false;
      return true;
    });
    // Rank the whole filtered set, then search only narrows what is shown.
    const done = rankSet(set);
    // Group board: only show ranked names (governance house stocks with legs).
    if (boardOf(applied.exch) === "group") {
      const q = applied.q.trim().toLowerCase();
      return q
        ? done.filter((r) => r.name.toLowerCase().includes(q) || r.t.toLowerCase().includes(q))
        : done;
    }
    const have = new Set(done.map((r) => r.t));
    const rest = set
      .filter((r) => !have.has(r.t))
      .sort((a, b) => (b.mcap ?? 0) - (a.mcap ?? 0))
      .map((r) => ({ ...r, gR: null, rR: null, pR: null, total: null, rank: null }));
    const all: Row[] = [...done, ...rest];
    const q = applied.q.trim().toLowerCase();
    return q ? all.filter((r) => r.name.toLowerCase().includes(q) || r.t.toLowerCase().includes(q)) : all;
  }, [rows, industries, applied]);
  const rankedN = useMemo(() => ranked.filter((r) => r.rank != null).length, [ranked]);

  const unranked = ranked.length - rankedN;
  /** Unranked because the company's own results rule it out (not a data gap). */
  const notRankable = useMemo(() => ranked.filter((r) => r.rank == null && r.na).length, [ranked]);
  const noData = unranked - notRankable;

  const pages = Math.max(1, Math.ceil(ranked.length / PAGE));
  const shown = ranked.slice(page * PAGE, page * PAGE + PAGE);
  const nInd = new Set(ranked.map((r) => r.industry)).size;

  /** Typeahead: companies + industries from the loaded universe (respects Board). */
  const searchSuggest = useMemo(() => {
    const needle = draft.q.trim().toLowerCase();
    if (needle.length < 2 || !rows) return { cos: [] as Stock[], inds: [] as Industry[] };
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
  }, [draft.q, draft.exch, rows, industries]);

  return (
    <section className={tab === "rank" ? "pcd panel strategy-panel vx-pcd vx" : "vx"}>
      <header className={tab === "rank" ? "pcd-hero" : "vx-head"}>
        <div>
          {tab === "rank" ? (
            <>
              <h1 className="pcd-title">
                Intrinsic Value <em>Ranking</em>
              </h1>
              <p className="pcd-sub">Sales 3Y · ROCE 3Y · P/B · ranks summed · missing not scored</p>
            </>
          ) : (
            <>
              <span className={`vx-eyebrow${tab === "winds" ? " vx-eyebrow--cycle" : ""}`}>
                {tab === "cycle"
                  ? "Industry cycle map"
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
            title="Rebuild Value tables from Screener / Upstox caches"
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
            <div className="vx-filters-one">
              <div className="vx-field vx-filters-board">
                <span className="vx-label">Board</span>
                <div className="pcd-sort" role="group" aria-label="Main board, SME, or governance groups">
                  {(
                    [
                      ["all", "All"],
                      ["main", "Main"],
                      ["sme", "SME"],
                      ["group", "Group"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={boardOf(draft.exch) === id ? "on" : ""}
                      aria-pressed={boardOf(draft.exch) === id}
                      title={
                        id === "group"
                          ? "Only stocks in a governance business group, ranked"
                          : undefined
                      }
                      onClick={() => applyNow({ ...draft, exch: id })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <label className="vx-field vx-filters-search">
                <span className="vx-label">Search</span>
                <input
                  value={draft.q}
                  onChange={(e) => setDraft({ ...draft, q: e.target.value })}
                  placeholder="Company, code, or industry"
                  autoComplete="off"
                  aria-autocomplete="list"
                />
                {searchSuggest.cos.length || searchSuggest.inds.length ? (
                  <ul className="vx-suggest" role="listbox">
                    {searchSuggest.inds.map((i) => (
                      <li key={`ind-${i.name}`}>
                        <button
                          type="button"
                          onClick={() =>
                            applyNow({
                              ...draft,
                              q: "",
                              industries: [i.name],
                              sectors: [],
                            })
                          }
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
                          onClick={() =>
                            applyNow({
                              ...draft,
                              q: r.t,
                              industries: [],
                              sectors: [],
                            })
                          }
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
              <div className="vx-field vx-filters-pick">
                <span className="vx-label">Industry</span>
                <MultiPick
                  label="Industry"
                  allLabel="All industries"
                  values={draft.industries}
                  onChange={(v) => applyNow({ ...draft, industries: v, sectors: [] })}
                  options={industries.map((i) => ({ id: i.name, label: i.name, count: i.n, title: `${i.ranked} of ${i.n} ranked` }))}
                  searchable
                />
              </div>
              <div className="vx-field vx-filters-pick">
                <span className="vx-label">Group</span>
                <MultiPick
                  label="Group"
                  allLabel="All groups"
                  values={draft.groups}
                  onChange={(v) => applyNow({ ...draft, groups: v })}
                  options={groups.map((g) => ({
                    id: g.key,
                    label: g.name,
                    count: g.n,
                    title: `${g.ranked} of ${g.n} ranked · ${g.name}`,
                  }))}
                  searchable
                />
              </div>
              <label className="vx-field vx-filters-compact">
                <span className="vx-label">Stock count</span>
                <select
                  value={draft.minCount}
                  onChange={(e) => applyNow({ ...draft, minCount: Number(e.target.value) })}
                >
                  <option value={0}>No Filter</option>
                  {[5, 10, 20, 50].map((n) => (
                    <option key={n} value={n}>
                      Industries with {n}+ stocks
                    </option>
                  ))}
                </select>
              </label>
              <label className="vx-field vx-filters-compact">
                <span className="vx-label">Min cap</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  value={draft.minCap}
                  onChange={(e) => setDraft({ ...draft, minCap: e.target.value.replace(/[^\d.]/g, "") })}
                  placeholder="₹ Cr"
                />
              </label>
              <label className="vx-field vx-filters-compact">
                <span className="vx-label">Max cap</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  value={draft.maxCap}
                  onChange={(e) => setDraft({ ...draft, maxCap: e.target.value.replace(/[^\d.]/g, "") })}
                  placeholder="₹ Cr"
                />
              </label>
              <div className="vx-actions vx-filters-actions">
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
              </div>
            </div>
          </form>

          {rows ? <FillBar missing={missingAll} fetchable={fetchable} onDone={reload} /> : null}

          <div className="vx-kpis">
            <div className="vx-card vx-kpi">
              <span className="vx-label">Companies shown</span>
              <strong>{rows ? ranked.length.toLocaleString("en-IN") : "…"}</strong>
            </div>
            <div className="vx-card vx-kpi">
              <span className="vx-label">Industries</span>
              <strong>{rows ? nInd : "…"}</strong>
            </div>
            <div className="vx-card vx-kpi vx-kpi--best">
              <span className="vx-label">Best ranked</span>
              <strong>{ranked[0]?.rank ? ranked[0].name : "—"}</strong>
            </div>
          </div>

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
                      <td colSpan={10} className="vx-empty">
                        Loading…
                      </td>
                    </tr>
                  ) : !shown.length ? (
                    <tr>
                      <td colSpan={10} className="vx-empty">
                        No companies match these filters.
                      </td>
                    </tr>
                  ) : (
                    shown.map((r) => {
                      const web = websiteUrl(r.web);
                      return (
                        <tr key={r.t} className={r.rank === 1 ? "is-best" : undefined}>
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
                          <td className="num">{cr(r.mcap)}</td>
                          <td className="num">
                            <span
                              title={
                                r.src === "yahoo"
                                  ? "From Yahoo (no Screener annual data cached yet)"
                                  : r.src === "upstox"
                                    ? "From Upstox Fundamentals (free Analytics Token)"
                                    : r.src === "screener"
                                      ? "Screener: 3-year sales CAGR"
                                      : undefined
                              }
                            >
                              {r.sales3y == null && r.na && r.na !== "negative_equity" ? <NaChip na={r.na} /> : pct(r.sales3y)}
                              {r.sales_recovery ? (
                                <>
                                  {" "}
                                  <span className="vx-na" title="The 3-year window starts in a trough (below 60% of an earlier year's sales): this is a recovery, not growth. Ranked last on growth.">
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
      ) : tab === "valuation" ? (
        <ValuationView />
      ) : tab === "earnings" ? (
        <EarningsTrendsView universe={rows} />
      ) : (
        <WindsView onOpen={openIndustry} />
      )}
    </section>
  );
}

type CycleStatus = "deep_out" | "out" | "extreme_hot" | "hot" | "neutral";
type CycleRow = {
  industry: string;
  status: CycleStatus;
  ret3y: number | null;
  ret5y: number | null;
  n: number;
  cov3y: number;
  cov5y: number;
};
type CycleFavor = CycleStatus | "breadth_favour" | "breadth_out" | "breadth_neutral" | "few";
/** Industry + Full Market signal labels match the reference (DOWNCYCLE, not HEADWIND). */
type WindSignal = "UPCYCLE" | "DOWNCYCLE" | "NEUTRAL";

const FAVOR_LABEL: Record<CycleFavor, string> = {
  deep_out: "Deep out of favor",
  out: "Out of favor",
  neutral: "Neutral",
  hot: "Hot",
  extreme_hot: "Extremely hot",
  breadth_favour: "In favor",
  breadth_out: "Out of favor",
  breadth_neutral: "Neutral",
  few: "Too few stocks",
};

function windSignalFromScore(score: number): WindSignal {
  const display = 1 + score;
  if (display >= 1.02) return "UPCYCLE";
  if (display <= 0.98) return "DOWNCYCLE";
  return "NEUTRAL";
}

/** Display score: Neutral at 1.0 (same scale as Market Score chart). */
function windDisplayScore(score: number): number {
  return 1 + score;
}

function fmtWindScore(score: number): string {
  const d = windDisplayScore(score);
  const s = d.toFixed(2);
  return d > 0 ? `+${s}` : s;
}

function cycleReturnTitle(ret3y: number | null | undefined, ret5y: number | null | undefined): string | undefined {
  const fmt = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
  const parts: string[] = [];
  if (ret3y != null) parts.push(`3Y Avg Return: ${fmt(ret3y)}`);
  if (ret5y != null) parts.push(`5Y Avg Return: ${fmt(ret5y)}`);
  return parts.length ? parts.join(" | ") : undefined;
}

function favorFromWind(r: Wind, cycle?: CycleStatus | null): CycleFavor {
  if (cycle) return cycle;
  if (r.indicator === "FAVOUR") return "breadth_favour";
  if (r.indicator === "OUT") return "breadth_out";
  if (r.indicator === "FEW") return "few";
  return "breadth_neutral";
}

function favorTone(favor: CycleFavor): "deep" | "hot" | "neu" {
  if (favor === "deep_out" || favor === "out" || favor === "breadth_out") return "deep";
  if (favor === "hot" || favor === "extreme_hot" || favor === "breadth_favour") return "hot";
  return "neu";
}

/** Upcycle / Downcycle / Favor chips for one Screener leaf (ranking or cycle focus). */
function IndustrySignalChips({ industry }: { industry: string }) {
  const [signal, setSignal] = useState<WindSignal | null>(null);
  const [favor, setFavor] = useState<CycleFavor | null>(null);
  const [retTitle, setRetTitle] = useState<string | undefined>(undefined);

  useEffect(() => {
    let live = true;
    const name = industry.trim();
    if (!name) {
      setSignal(null);
      setFavor(null);
      setRetTitle(undefined);
      return;
    }
    void (async () => {
      try {
        const [wRes, cRes] = await Promise.all([
          fetch("/api/value-tools?kind=winds", { cache: "no-store" }),
          fetch("/api/value-tools?kind=cycle", { cache: "no-store" }),
        ]);
        const wj = (await wRes.json()) as { ok?: boolean; rows?: Wind[] };
        const cj = (await cRes.json()) as { ok?: boolean; rows?: CycleRow[] };
        if (!live) return;
        const wind = (wj.rows ?? []).find((r) => !r.is_market && r.industry === name) ?? null;
        const cycleRow = (cj.rows ?? []).find((r) => r.industry === name) ?? null;
        const cycle = cycleRow?.status ?? null;
        setRetTitle(cycleReturnTitle(cycleRow?.ret3y, cycleRow?.ret5y));
        if (wind) {
          setSignal(windSignalFromScore(wind.score));
          setFavor(favorFromWind(wind, cycle));
        } else if (cycle) {
          setSignal(null);
          setFavor(cycle);
        } else {
          setSignal(null);
          setFavor(null);
        }
      } catch {
        if (live) {
          setSignal(null);
          setFavor(null);
          setRetTitle(undefined);
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [industry]);

  if (!signal && !favor) return null;
  const signalTone = signal === "UPCYCLE" ? "up" : signal === "DOWNCYCLE" ? "down" : "neu";
  return (
    <span className="vx-ind-chips" aria-label={`${industry} cycle signals`}>
      {favor ? (
        <span className={`vx-pill vx-pill--favor-${favorTone(favor)}`} title={retTitle}>
          {FAVOR_LABEL[favor].toUpperCase()}
        </span>
      ) : null}
      {signal ? (
        <span className={`vx-pill vx-pill--signal-${signalTone}`}>
          {signal === "UPCYCLE" ? "▲ " : signal === "DOWNCYCLE" ? "▼ " : "● "}
          {signal}
        </span>
      ) : null}
    </span>
  );
}

function WindsView({ onOpen }: { onOpen: (industry: string) => void }) {
  const [rows, setRows] = useState<Wind[] | null>(null);
  const [cycleBy, setCycleBy] = useState<Map<string, CycleRow>>(new Map());
  const [asOf, setAsOf] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [marketSignal, setMarketSignal] = useState<WindSignal | null>(null);
  /** Default: out-of-favor list, industries with 2+ stocks (1+ stays selectable). */
  const [show, setShow] = useState<"all" | "outlist" | "upcycle" | "downcycle">("outlist");
  const [picked, setPicked] = useState<string[]>([]);
  const [minN, setMinN] = useState(2);
  /** Market Score history — Full Market only; expands under that row. */
  const [marketScoreOpen, setMarketScoreOpen] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [wRes, cRes, mRes] = await Promise.all([
          fetch("/api/value-tools?kind=winds", { cache: "no-store" }),
          fetch("/api/value-tools?kind=cycle", { cache: "no-store" }),
          fetch("/api/value-tools?kind=market-score&industry=Full%20Market", { cache: "no-store" }),
        ]);
        const wj = (await wRes.json()) as { ok?: boolean; error?: string; rows?: Wind[]; as_of?: string | null };
        const cj = (await cRes.json()) as { ok?: boolean; error?: string; rows?: CycleRow[] };
        if (!live) return;
        if (!wRes.ok || wj.ok === false) throw new Error(wj.error || `HTTP ${wRes.status}`);
        setRows(wj.rows ?? []);
        setAsOf(wj.as_of ?? null);
        const map = new Map<string, CycleRow>();
        if (cRes.ok && cj.ok !== false) {
          for (const r of cj.rows ?? []) map.set(r.industry, r);
        }
        setCycleBy(map);
        if (mRes.ok) {
          const mj = (await mRes.json()) as { ok?: boolean; signal?: string };
          if (mj.ok !== false && mj.signal) {
            if (mj.signal === "UPCYCLE") setMarketSignal("UPCYCLE");
            else if (mj.signal === "DOWNCYCLE" || mj.signal === "REVERSAL") setMarketSignal("DOWNCYCLE");
            else if (mj.signal === "NEUTRAL") setMarketSignal("NEUTRAL");
          }
        }
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const enriched = useMemo(() => {
    return (rows ?? []).map((r) => {
      const cycleRow = r.is_market ? null : cycleBy.get(r.industry) ?? null;
      const favor = favorFromWind(r, cycleRow?.status ?? null);
      const fromScore = windSignalFromScore(r.score);
      const signal: WindSignal = r.is_market && marketSignal ? marketSignal : fromScore;
      return { ...r, cycleRow, favor, signal };
    });
  }, [rows, cycleBy, marketSignal]);

  const counts = useMemo(() => {
    const c = { outlist: 0, upcycle: 0, downcycle: 0, all: 0 };
    for (const r of enriched) {
      if (r.is_market || r.n < minN) continue;
      c.all++;
      if (r.favor === "deep_out" || r.favor === "out") c.outlist++;
      if (r.signal === "UPCYCLE") c.upcycle++;
      if (r.signal === "DOWNCYCLE") c.downcycle++;
    }
    return c;
  }, [enriched, minN]);

  const list = useMemo(() => {
    const industries = enriched
      .filter((r) => {
        if (r.is_market || r.n < minN) return false;
        if (picked.length && !picked.includes(r.industry)) return false;
        if (show === "outlist") return r.favor === "deep_out" || r.favor === "out";
        if (show === "upcycle") return r.signal === "UPCYCLE";
        if (show === "downcycle") return r.signal === "DOWNCYCLE";
        return true;
      })
      .sort((a, b) => b.score - a.score || b.n - a.n);
    const market = enriched.find((r) => r.is_market);
    return market ? [market, ...industries] : industries;
  }, [enriched, show, minN, picked]);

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
        <span className="vx-hint vx-push">
          Favor from 3Y/5Y industry cycle · score Neutral at 1.0 (breadth vs 50-day average) · signal vs 1.02 / 0.98
          {asOf ? ` · prices to ${asOf}` : ""}
          {" · click Full Market for score history"}
        </span>
      </div>

      <div className="vx-card vx-winds">
        <div className="vx-wind vx-wind--head" aria-hidden>
          <span>Market</span>
          <span>Favor / out of favor</span>
          <span>Score</span>
          <span>Signal</span>
        </div>
        {err ? (
          <p className="vx-msg vx-msg--err">Could not load: {err}</p>
        ) : !rows ? (
          <p className="vx-empty">Reading prices for every industry…</p>
        ) : !list.length ? (
          <p className="vx-empty">No industries match.</p>
        ) : (
          list.map((r) => {
            const mag = Math.min(1, Math.abs(r.score)) * 100;
            const favorTone =
              r.favor === "deep_out" || r.favor === "out" || r.favor === "breadth_out"
                ? "deep"
                : r.favor === "hot" || r.favor === "extreme_hot" || r.favor === "breadth_favour"
                  ? "hot"
                  : "neu";
            const signalTone = r.signal === "UPCYCLE" ? "up" : r.signal === "DOWNCYCLE" ? "down" : "neu";
            const scoreTone = r.signal === "DOWNCYCLE" ? "neg" : r.signal === "UPCYCLE" ? "pos" : r.score >= 0 ? "pos" : "neg";
            const favorTitle = r.cycleRow ? cycleReturnTitle(r.cycleRow.ret3y, r.cycleRow.ret5y) : undefined;
            return (
              <Fragment key={r.industry}>
                <div
                  className={`vx-wind vx-wind--ind${r.is_market ? " vx-wind--market" : ""}${r.is_market ? " vx-wind--selected" : ""}${r.signal === "DOWNCYCLE" && r.is_market ? " vx-wind--down" : ""}`}
                  title={r.is_market ? undefined : "Click to view companies in ranking tool"}
                >
                  {r.is_market ? (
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
                      title="Click to view companies in ranking tool"
                    >
                      {r.industry}
                      <span aria-hidden>↗</span>
                    </button>
                  )}
                  <span className={`vx-pill vx-pill--favor-${favorTone}`} title={favorTitle}>
                    {FAVOR_LABEL[r.favor].toUpperCase()}
                  </span>
                  <div className={`vx-wind-scorecol vx-wind-scorecol--${scoreTone}`}>
                    <span className="vx-meter vx-meter--left" aria-hidden>
                      <span
                        className="vx-meter-fill"
                        style={
                          r.score >= 0
                            ? { left: 0, width: `${mag}%` }
                            : { left: `${100 - mag}%`, width: `${mag}%` }
                        }
                      />
                    </span>
                    <span className="vx-wind-score" title={`Breadth ${(r.score > 0 ? "+" : "") + r.score.toFixed(4)} · ${r.above} above / ${r.below} below 50-day`}>
                      {fmtWindScore(r.score)}
                    </span>
                  </div>
                  <span className={`vx-pill vx-pill--signal-${signalTone}`}>
                    {r.signal === "UPCYCLE" ? "▲ " : r.signal === "DOWNCYCLE" ? "▼ " : "● "}
                    {r.signal}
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
};
const CYCLE_RULE: Record<CycleStatus, string> = {
  deep_out: "5Y < 2% a year",
  out: "3Y < 0% a year",
  extreme_hot: "5Y > 35% a year",
  hot: "3Y > 25% a year",
  neutral: "everything else",
};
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
  const [show, setShow] = useState<CycleStatus | "all" | "picks" | "outlist">("picks");
  const [minN, setMinN] = useState(1);
  const [q] = useState("");
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/value-tools?kind=cycle", { cache: "no-store" });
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
  }, []);

  const eligible = useMemo(() => (data ?? []).filter((r) => r.n >= minN), [data, minN]);
  const counts = useMemo(() => {
    const c: Record<CycleStatus, number> = { deep_out: 0, out: 0, neutral: 0, hot: 0, extreme_hot: 0 };
    for (const r of eligible) c[r.status]++;
    return c;
  }, [eligible]);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return eligible.filter(
      (r) =>
        (show === "all" ||
          show === "picks" ||
          (show === "outlist" ? r.status === "deep_out" || r.status === "out" : r.status === show)) &&
        (!needle || r.industry.toLowerCase().includes(needle)) &&
        (!picked.length || picked.includes(r.industry)),
    );
  }, [eligible, show, q, picked]);
  const shownList = useMemo(
    () =>
      show === "outlist"
        ? [...list].sort((a, b) => (a.status === b.status ? (a.ret3y ?? 0) - (b.ret3y ?? 0) : a.status === "deep_out" ? -1 : 1))
        : list,
    [list, show],
  );

  /** Funnel: out-of-favour industries → rank inside each → top 3 over ₹200 Cr. */
  const picks = useMemo(() => {
    if (!rows || show !== "picks") return [];
    const out = list.filter((r) => r.status === "deep_out" || r.status === "out");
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
        Median company return per year · Deep out of favour: 5Y &lt; 2% · Out of favour: 3Y &lt; 0% · Extremely hot: 5Y &gt; 35% · Hot: 3Y
        &gt; 25% · Neutral: rest · “—” = too few companies with that much price history{asOf ? ` · prices to ${asOf}` : ""}
      </p>

      {err ? (
        <p className="vx-msg vx-msg--err">Could not load: {err}</p>
      ) : !data ? (
        <p className="vx-empty">Reading 5 years of prices for every industry…</p>
      ) : show === "picks" ? (
        <div className="vx-card vx-table-card">
          <div className="vx-table-head">
            <span className="vx-label vx-label--title">
              Top {PICKS_PER_INDUSTRY} from each out-of-favour industry · ₹{PICKS_MIN_CAP} Cr+
            </span>
            <span className="vx-hint">
              {pickCount} companies from {picks.length} industries · ranked on Sales growth 3Y, ROCE 3Y and P/B inside each industry
            </span>
          </div>
          <div className="vx-scroll">
            <table className="vx-table">
              <thead>
                <tr>
                  <th>Industry / company</th>
                  <th className="num">3Y / 5Y return</th>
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
                        <span className={(c.ret3y ?? 0) < 0 ? "neg" : ""}>{pct(c.ret3y)}</span> /{" "}
                        <span className={(c.ret5y ?? 0) < 0 ? "neg" : ""}>{pct(c.ret5y)}</span>
                      </td>
                      <td colSpan={5} className="vx-hint">
                        {c.n} companies · {rankedN} ranked
                      </td>
                    </tr>
                    {top.map((r) => (
                      <tr key={r.t}>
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
                          {r.pb?.toFixed(2)} <span className="vx-r">({r.pR})</span>
                        </td>
                        <td className="num vx-total">
                          #{r.rank} <span className="vx-r">· {r.total}</span>
                        </td>
                      </tr>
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
                  <th className="num">3Y avg return</th>
                  <th className="num">5Y avg return</th>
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
                    <td>
                      <span className={`vx-cyc vx-cyc--${r.status}`}>{CYCLE_LABEL[r.status]}</span>
                    </td>
                    <td
                      className={`num ${(r.ret3y ?? 0) < 0 ? "neg" : ""}`}
                      title={r.ret3y == null ? `Not enough history: ${r.cov3y} of ${r.n} companies have 3 years of prices` : undefined}
                    >
                      {pct(r.ret3y)}
                    </td>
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
type ValDistribution = { analyzed: number; buckets: ValDistBucket[] };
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
  const [open, setOpen] = useState(false);
  const maxN = Math.max(1, ...(dist?.buckets.map((b) => b.n) ?? [1]));
  const maxUnder = Math.max(1, ...(segments?.map((s) => s.under_pct) ?? [1]));
  const maxOver = Math.max(1, ...(segments?.map((s) => s.over_pct) ?? [1]));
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
              <span
                className="vx-vdist-badge"
                title="Only companies with ≥3 years of own year-end P/E (price ÷ EPS) in cache — not the full market list"
              >
                Scored: {(dist?.analyzed ?? 0).toLocaleString("en-IN")}
                <span className="vx-vdist-badge-note"> · ≥3Y own P/E</span>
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
                          style={{ width: `${Math.max(s.under_pct ? 3 : 0, (s.under_pct / maxUnder) * 100)}%` }}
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
                          style={{ width: `${Math.max(s.over_pct ? 3 : 0, (s.over_pct / maxOver) * 100)}%` }}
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
      <p className="vx-hint">
        P/E vs each company&apos;s own 5-year median · under = &gt;15% below · over = &gt;15% above · extreme = 30%+
        {asOf ? ` · prices to ${asOf}` : ""}
      </p>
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
