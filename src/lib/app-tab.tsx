"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type AppTab =
  | "dashboard"
  | "scan"
  | "governance"
  | "governance-intel"
  | "board-filings"
  | "missing-boards"
  | "research"
  | "watchlist"
  | "napkin"
  | "concall-drift"
  | "rotation"
  | "cycle-map"
  | "price-action"
  | "breakouts"
  | "microcap"
  | "micro-sectors"
  | "vmono"
  | "gmono"
  | "micro-highlow"
  | "sme-discovery"
  | "buybacks"
  | "demergers"
  | "momentum-money"
  | "ipo2"
  | "picks"
  | "scanner"
  | "screener-in"
  | "value"
  | "vstock"
  | "portfolio"
  | "about";

/** Top nav tabs only — other panels stay wired but are not listed here. */
export const APP_TABS: { id: AppTab; label: string; short: string }[] = [
  { id: "napkin", label: "Napkin", short: "Napkin" },
  { id: "dashboard", label: "Governance", short: "Gov" },
  { id: "value", label: "Intrinsic Value Tool", short: "Value" },
  { id: "vstock", label: "V-Stock (StockScans industries)", short: "VStock" },
  { id: "rotation", label: "Trend", short: "Trend" },
  { id: "cycle-map", label: "Cycle Map", short: "Cycle" },
  { id: "price-action", label: "Price Action", short: "PA" },
  { id: "breakouts", label: "Breakouts", short: "BO" },
  { id: "microcap", label: "Microcap", short: "Micro" },
  { id: "micro-sectors", label: "Micro Monopolies", short: "µMono" },
  { id: "vmono", label: "V-Mono (StockScans industries)", short: "VMono" },
  { id: "gmono", label: "G-Mono (business groups)", short: "GMono" },
  { id: "momentum-money", label: "Money & Momentum", short: "M&M" },
  { id: "ipo2", label: "IPO", short: "IPO" },
  { id: "picks", label: "Picks tracker", short: "Picks" },
  { id: "portfolio", label: "Portfolio", short: "Port" },
  { id: "concall-drift", label: "Concall Drift", short: "Drift" },
  { id: "buybacks", label: "Buybacks", short: "Buyback" },
  { id: "demergers", label: "Demergers", short: "Demerger" },
  { id: "scan", label: "Strategy", short: "Strategy" },
  { id: "watchlist", label: "Watchlist", short: "Watch" },
  { id: "scanner", label: "Stocks scan", short: "Scan" },
  { id: "screener-in", label: "Screener.in", short: "Scr" },
  { id: "research", label: "Research", short: "Research" },
  { id: "about", label: "About", short: "About" },
];

export const PAGE_TABS: { id: AppTab; label: string; short: string }[] = [];

/**
 * Top nav groups. Every page keeps its own tab id and URL (`?tab=…`); the header shows the
 * groups and a sub-tab row for the open group's pages.
 */
/** A page in a top-menu section; `view` opens an in-page view through its URL setting (e.g. Value's `?v=cycle`). */
export type AppGroupItem = { id: AppTab; label: string; view?: { param: string; value: string | null } };
export type AppGroup = { id: string; label: string; short: string; tabs: AppGroupItem[] };
export const APP_GROUPS: AppGroup[] = [
  { id: "napkin", label: "Napkin", short: "Napkin", tabs: [{ id: "napkin", label: "Napkin" }] },
  { id: "markets", label: "Trends", short: "Trends", tabs: [{ id: "rotation", label: "Trends" }] },
  { id: "portfolio", label: "Analyst", short: "Analyst", tabs: [{ id: "portfolio", label: "Analyst" }] },
  {
    id: "momentum",
    label: "IPO",
    short: "IPO",
    tabs: [{ id: "ipo2", label: "IPO", view: { param: "v", value: null } }],
  },
  {
    id: "value",
    label: "Intrinsic Value Tool",
    short: "Value",
    tabs: [
      { id: "value", label: "Market Cycle", view: { param: "v", value: "winds" } },
      { id: "value", label: "Ranking", view: { param: "v", value: null } },
      { id: "value", label: "Industry Cycle", view: { param: "v", value: "cycle" } },
      { id: "value", label: "Groups", view: { param: "v", value: "groups" } },
    ],
  },
  {
    // The Value tool's three cycle / ranking pages, grouped by StockScans' industries.
    id: "vstock",
    label: "V-Stock · StockScans industries",
    short: "VStock",
    tabs: [
      { id: "vstock", label: "Market Cycle", view: { param: "v", value: "winds" } },
      { id: "vstock", label: "Ranking", view: { param: "v", value: null } },
      { id: "vstock", label: "Industry Cycle", view: { param: "v", value: "cycle" } },
    ],
  },
  // Micro Monopolies on Screener's sector › sub-sector, V-Mono on StockScans' sector › industry,
  // G-Mono on sector › business group (Governance map).
  {
    id: "micro-sectors",
    label: "Micro Monopolies",
    short: "Mono",
    tabs: [
      { id: "micro-sectors", label: "µMono · Screener" },
      { id: "vmono", label: "V-Mono · StockScans" },
      { id: "gmono", label: "G-Mono · Business groups" },
    ],
  },
  {
    id: "governance",
    label: "Governance",
    short: "Gov",
    tabs: [
      { id: "dashboard", label: "Governance Map", view: { param: "d", value: null } },
      { id: "governance-intel", label: "Governance Intelligence" },
      { id: "board-filings", label: "Board filings" },
      { id: "missing-boards", label: "Missing boards" },
    ],
  },
  {
    id: "data",
    label: "Data",
    short: "Data",
    tabs: [
      { id: "scanner", label: "Stocks scan" },
      { id: "screener-in", label: "Screener.in" },
    ],
  },
  {
    id: "research",
    label: "Research",
    short: "More",
    tabs: [
      { id: "research", label: "Research" },
      { id: "cycle-map", label: "Cycle Map" },
      { id: "ipo2", label: "LLM Strategy", view: { param: "v", value: "llm" } },
      { id: "sme-discovery", label: "SME Discovery" },
      { id: "buybacks", label: "Buybacks" },
      { id: "demergers", label: "Demergers" },
      { id: "price-action", label: "Price Action" },
      { id: "breakouts", label: "Breakouts" },
      { id: "momentum-money", label: "Money & Momentum" },
      { id: "concall-drift", label: "Concall Drift" },
      { id: "microcap", label: "Distribution" },
      { id: "watchlist", label: "Watchlist" },
      { id: "picks", label: "Picks tracker" },
      { id: "scan", label: "Signals" },
      { id: "about", label: "About" },
    ],
  },
];

/** The group a tab belongs to (Governance's hidden company / person view sits under Governance). */
export function groupOfTab(tab: AppTab, search?: string): AppGroup {
  if (tab === "governance") return APP_GROUPS.find((g) => g.id === "governance")!;
  // A page split across groups by its in-page view (IPO vs LLM Strategy under More): match the view too.
  if (search != null) {
    const q = new URLSearchParams(search);
    const hit = APP_GROUPS.find((g) => g.tabs.some((t) => t.id === tab && t.view && (q.get(t.view.param) ?? null) === t.view.value));
    if (hit) return hit;
  }
  return APP_GROUPS.find((g) => g.tabs.some((t) => t.id === tab)) ?? APP_GROUPS[0]!;
}

/** Hidden from top nav; opened from Dashboard and Napkin person / company links. */
const HIDDEN_TABS: AppTab[] = ["governance", "governance-intel", "board-filings", "missing-boards", "micro-highlow", "sme-discovery"];

export function tabFromParam(raw: string | null): AppTab {
  if (raw === "ht") return "scan";
  // Removed tabs (Quality Growth, Shortlist, Smart Money, Special) open the Scanner.
  if (
    raw === "nano" ||
    raw === "momentum" ||
    raw === "quality" ||
    raw === "shortlist" ||
    raw === "smart-money" ||
    raw === "special"
  )
    return "scanner";
  if (raw === "review" || raw === "port" || raw === "portfolio-review") {
    return "portfolio";
  }
  if (
    raw === "strategy" ||
    raw === "concall" ||
    raw === "drift" ||
    raw === "track" ||
    raw === "tracks" ||
    raw === "tracked"
  ) {
    return "concall-drift";
  }
  if (raw === "buyback" || raw === "corporate") {
    return "watchlist";
  }
  if (raw === "fund") return "watchlist";
  if (raw === "funds") return "picks";
  if (raw === "rights") return "dashboard";
  if (raw === "radar") return "dashboard";
  if (
    raw &&
    (APP_TABS.some((t) => t.id === raw) ||
      HIDDEN_TABS.includes(raw as AppTab))
  ) {
    return raw as AppTab;
  }
  return "napkin";
}

function pathOnly(): string {
  const p = window.location.pathname.replace(/\/+$/, "");
  return p || "/";
}

export function readTabFromLocation(): AppTab {
  if (typeof window === "undefined") return "napkin";
  const path = pathOnly();
  if (path === "/watchlist" || path === "/fund") return "watchlist";
  if (path === "/dashboard") return "dashboard";
  return tabFromParam(new URLSearchParams(window.location.search).get("tab"));
}

function buildHomeSearch(
  next: AppTab,
  current: URLSearchParams,
  ticker?: string | null,
): string {
  const params = new URLSearchParams(current.toString());
  if (next === "napkin") params.delete("tab");
  else params.set("tab", next);
  params.delete("ordersView");
  // Value and V-Stock share ?v= / ?ind=; an industry opened on one is not carried to the other
  // (their industry lists differ).
  if (next !== "value" && next !== "vstock") {
    params.delete("v");
    params.delete("ind");
  } else if (current.get("tab") !== next) params.delete("ind");
  if (next !== "dashboard") params.delete("d");
  if (next !== "concall-drift") params.delete("drift");
  if (next !== "rotation") params.delete("rot");
  if (next !== "scan") {
    params.delete("scan");
    params.delete("strat");
  }
  if (next !== "watchlist") params.delete("wl");
  if (next !== "governance") {
    params.delete("personId");
    params.delete("din");
  }
  const t = (ticker || "").trim().toUpperCase();
  if (next === "napkin") {
    // Header search / NP chips open Napkin with `?ticker=`; brand home clears it.
    if (t) params.set("ticker", t);
    else params.delete("ticker");
  } else if (t && (next === "research" || next === "governance")) {
    params.set("ticker", t);
  } else if (next !== "research" && next !== "governance") {
    params.delete("ticker");
  }
  return params.toString();
}

/** All workspace tabs stay on `/` so AppShell does not remount (no flicker). */
export function hrefForTab(next: AppTab): string {
  if (next === "napkin") return "/";
  return `/?tab=${encodeURIComponent(next)}`;
}

function urlForTab(next: AppTab, ticker?: string | null): string {
  // Always home + ?tab= — never /watchlist or /dashboard path hops (those remounted the shell).
  const fromHome =
    pathOnly() === "/"
      ? new URLSearchParams(window.location.search)
      : new URLSearchParams();
  const qs = buildHomeSearch(next, fromHome, ticker);
  return qs ? `/?${qs}` : "/";
}

function currentUrl(): string {
  return `${pathOnly()}${window.location.search}`;
}

const APP_TITLE = "Research · India equities";

function syncTabUrl(
  next: AppTab,
  mode: "push" | "replace",
  ticker?: string | null,
) {
  const url = urlForTab(next, ticker);
  if (currentUrl() === url) return;
  if (mode === "push") window.history.pushState(window.history.state, "", url);
  else window.history.replaceState(window.history.state, "", url);
  // Re-assert after History updates so Chrome does not flash the raw URL as the tab title.
  if (document.title !== APP_TITLE) document.title = APP_TITLE;
}

type AppTabContextValue = {
  tab: AppTab;
  setTab: (next: AppTab, opts?: { ticker?: string }) => void;
};

const TabStateContext = createContext<AppTab | null>(null);
const TabSetContext = createContext<AppTabContextValue["setTab"] | null>(null);

export function AppTabProvider({ children }: { children: ReactNode }) {
  // Local state drives the UI. History push/replace keeps Back working.
  // (useSearchParams often does not re-render after our pushState.)
  const [tab, setTabState] = useState<AppTab>("napkin");
  const tabRef = useRef(tab);
  tabRef.current = tab;

  useLayoutEffect(() => {
    const fromUrl = readTabFromLocation();
    if (fromUrl !== tabRef.current) setTabState(fromUrl);
  }, []);

  useEffect(() => {
    const onPop = () => setTabState(readTabFromLocation());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const setTab = useCallback((next: AppTab, opts?: { ticker?: string }) => {
    const prev = tabRef.current;
    if (next === prev && !opts?.ticker) return;
    setTabState(next);
    // Push when changing tabs so browser Back works. Stay on `/?tab=` (no path hop)
    // so AppShell does not remount. Same-tab updates (ticker) replace.
    syncTabUrl(next, next !== prev ? "push" : "replace", opts?.ticker);
  }, []);

  return (
    <TabSetContext.Provider value={setTab}>
      <TabStateContext.Provider value={tab}>{children}</TabStateContext.Provider>
    </TabSetContext.Provider>
  );
}

export function useAppTab(): AppTabContextValue {
  const tab = useContext(TabStateContext);
  const setTab = useContext(TabSetContext);
  if (tab == null || !setTab) {
    throw new Error("useAppTab must be used within AppTabProvider");
  }
  return { tab, setTab };
}

export function useSetAppTab(): AppTabContextValue["setTab"] {
  const setTab = useContext(TabSetContext);
  if (!setTab) {
    throw new Error("useSetAppTab must be used within AppTabProvider");
  }
  return setTab;
}

export function useOptionalSetAppTab(): AppTabContextValue["setTab"] | null {
  return useContext(TabSetContext);
}

export function useOptionalAppTab(): AppTabContextValue | null {
  const tab = useContext(TabStateContext);
  const setTab = useContext(TabSetContext);
  if (tab == null || !setTab) return null;
  return { tab, setTab };
}
