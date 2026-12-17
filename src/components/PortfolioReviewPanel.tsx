"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { subscribeReviewMembership } from "@/components/ReviewPlusButton";
import { napkinUrl, tradingviewUrl, websiteUrl } from "@/lib/links";
import { PORTFOLIO_BAG, type ReviewBag } from "@/lib/portfolio-review-types";
import { checkBubbleTone, finalRatingTone, tablePillTone } from "@/lib/review-score-tone";

/** Suggestion name: no "Limited" / "Ltd", and ALL-CAPS names in normal case. */
function displayName(name: string): string {
  const n = name.replace(/\s+(limited|ltd\.?)$/i, "").trim();
  if (n !== n.toUpperCase()) return n;
  return n.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

function PortfolioDrawerPortal({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return createPortal(children, document.body);
}

/** Trend: an industry's 3M / 6M return and whether it is in today's Top 20 for each. */
export type TrendTopInfo = {
  r3m: number | null;
  r6m: number | null;
  top3m: boolean;
  top6m: boolean;
  /** Place in today's Top 20 (1 = best), null when outside it. */
  rank3m: number | null;
  rank6m: number | null;
  /** Picking up (3M rank well ahead of 6M): its 3M rank; null when not. */
  picking: number | null;
};
/**
 * Trend order, lower first:
 * 1. in both Top 20s (strong for 6 months and still strong), by the average of the two ranks;
 * 2. in one Top 20 only, by that rank (3M and 6M mixed; 6M first on a tie);
 * 3. not in Top 20 (the caller then orders by average score).
 */
function trendOrder(g: TrendTopInfo | undefined): number {
  if (g && g.rank3m == null && g.rank6m == null && g.picking != null) return 2500 + g.picking * 10;
  if (!g || (g.rank3m == null && g.rank6m == null)) return 3000;
  if (g.rank3m != null && g.rank6m != null) return 1000 + ((g.rank3m + g.rank6m) / 2) * 10 + (g.rank6m < g.rank3m ? 0 : 1);
  return g.rank6m != null ? 2000 + g.rank6m * 10 : 2000 + g.rank3m! * 10 + 1;
}
function trendTier(g: TrendTopInfo | undefined): { label: string; hint: string } | null {
  if (g && !g.top3m && !g.top6m && g.picking != null)
    return { label: "Picking up", hint: `3M rank #${g.picking}, well ahead of its 6M rank: a new move outside the Top 20s` };
  if (!g || (!g.top3m && !g.top6m)) return null;
  if (g.top3m && g.top6m) return { label: "Both", hint: "In today's Top 20 for 3M and for 6M: strong for 6 months and still strong" };
  return g.top6m
    ? { label: "6M only", hint: "In the 6M Top 20 but not the 3M: momentum may be fading" }
    : { label: "3M only", hint: "In the 3M Top 20 but not the 6M: a newer move" };
}

const fmtRet = (v: number | null) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`);

export type ReviewUniverseStock = {
  t: string;
  name: string;
  market: string;
  industry: string | null;
  mcap: number | null;
};

type FundCheck = { id: string; label: string; rule: string; value: string; points: number | null; note?: string };
type ReviewRow = {
  t: string;
  name: string;
  market: string;
  industry: string | null;
  sector?: { sector: string | null; industry: string | null } | null;
  /** Company website, when saved. */
  web?: string | null;
  mcap: number | null;
  sales3y?: number | null;
  roce3y?: number | null;
  pb?: number | null;
  fundamental: number;
  scored: number;
  checks: FundCheck[];
  management: number;
  m_scored: number;
  m_checks: FundCheck[];
  quality: number;
  valuation: number;
  v_scored: number;
  v_checks: FundCheck[];
  total: number;
  total_max: number;
  rating: "Excellent" | "Good" | "Average" | "Poor" | "Incomplete" | "No data";
  /** Latest promoter holding % (for the Cash rich filter). */
  promoter?: number | null;
};
type DrawerKind = "fundamental" | "management" | "quality" | "valuation";
/** Score filter: "" all · ">=k" at least k · "<0" below zero. A "—" (no data) score never passes a set filter. */
function scorePass(f: string, score: number, has: boolean): boolean {
  if (!f) return true;
  if (!has) return false;
  if (f === "<0") return score < 0;
  return score >= Number(f.slice(2));
}
/** Final rating for a total out of 18 (same cuts as the server: 13 · 9 · 5). */
function ratingOfTotal(t: number): ReviewRow["rating"] {
  return t >= 13 ? "Excellent" : t >= 9 ? "Good" : t >= 5 ? "Average" : "Poor";
}
type PickOpt = { v: string; label: string };
const atLeast = (max: number): PickOpt[] => [
  { v: "", label: "All" },
  { v: `>=${max}`, label: `${max} / ${max}` },
  ...Array.from({ length: max - 1 }, (_, i) => ({ v: `>=${max - 1 - i}`, label: `${max - 1 - i}+` })),
];
const VALUATION_OPTS: PickOpt[] = [
  { v: "", label: "All" },
  { v: ">=4", label: "4+" },
  { v: ">=2", label: "2+" },
  { v: ">=0", label: "0+" },
  { v: "<0", label: "Below 0" },
];
/** Total out of 18, by the rating cuts: Excellent 13+ · Good 9–12 · Average 5–8 · Poor ≤ 4. */
const TOTAL_OPTS: PickOpt[] = [
  { v: "", label: "All" },
  { v: ">=13", label: "13+" },
  { v: ">=9", label: "9+" },
  { v: ">=5", label: "5+" },
  { v: "<5", label: "Below 5" },
];
type SavedFilters = { f: string; m: string; v: string; t: string; grouped: boolean; cash: boolean };

/**
 * Cash rich (value arbitrage): promoter holding > 45% AND cash − debt > market cap AND
 * promoter pledge 0%. Uses the review's own Cash rich check (+2 when cash − debt > market cap)
 * and Pledge check (+1 at 0%).
 */
const CASH_RICH_PROMOTER_MIN = 45;
function cashRich(r: ReviewRow): boolean {
  const cash = r.v_checks.find((c) => c.id === "cash")?.points;
  const pledge = r.m_checks.find((c) => c.id === "pledge")?.points;
  return r.promoter != null && r.promoter > CASH_RICH_PROMOTER_MIN && cash === 2 && pledge === 1;
}
function readSavedFilters(bag: string): SavedFilters {
  const none: SavedFilters = { f: "", m: "", v: "", t: "", grouped: true, cash: false };
  try {
    const j = JSON.parse(window.localStorage.getItem(`review-filters:${bag}`) || "null") as Partial<SavedFilters> | null;
    if (!j) return none;
    const ok = (x: unknown, opts: PickOpt[]) => (typeof x === "string" && opts.some((o) => o.v === x) ? x : "");
    return {
      f: ok(j.f, atLeast(6)),
      m: ok(j.m, atLeast(6)),
      v: ok(j.v, VALUATION_OPTS),
      t: ok(j.t, TOTAL_OPTS),
      grouped: j.grouped !== false,
      cash: j.cash === true,
    };
  } catch {
    return none;
  }
}
function totalPass(f: string, total: number): boolean {
  if (!f) return true;
  return f === "<5" ? total < 5 : total >= Number(f.slice(2));
}
function ScorePick({ label, value, onChange, options, hint }: { label: string; value: string; onChange: (v: string) => void; options: PickOpt[]; hint?: string }) {
  return (
    <label className={value ? "an-pick on" : "an-pick"} title={hint}>
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={`${label} score`}>
        {options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.label}
          </option>
        ))}
      </select>
      <svg viewBox="0 0 12 12" aria-hidden="true">
        <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </label>
  );
}

const DRAWER: Record<DrawerKind, { title: string; label: string; max: number; }> = {
  fundamental: { title: "Fundamental parameters", label: "Fundamental score", max: 6 },
  management: { title: "Management parameters", label: "Management score", max: 5 },
  quality: { title: "Quality parameters", label: "Quality score", max: 11 },
  valuation: { title: "Valuation parameters", label: "Valuation score", max: 7 },
};


export function PortfolioReviewPanel({
  universe = null,
  bag = PORTFOLIO_BAG,
  onMembershipChange,
  scoreFilters = false,
  cashFilter = false,
  groupByIndustry = false,
  actions,
  groupInfo = null,
  onlyIndustries = null,
}: {
  universe?: ReviewUniverseStock[] | null;
  bag?: ReviewBag;
  onMembershipChange?: () => void;
  /** Fundamental / Management / Valuation filters and a find box above the table. */
  scoreFilters?: boolean;
  /** Only the Cash rich filter (promoter > 45% · cash − debt > market cap · no pledge). */
  cashFilter?: boolean;
  /** Rows grouped under their industry, with each group's average score. */
  groupByIndustry?: boolean;
  /** Page controls shown in the filter row (e.g. Trend's Add Top 20). */
  actions?: React.ReactNode;
  /** Trend: per industry, its 3M / 6M return and Top 20 status (stocks outside today's Top 20 are faded). */
  groupInfo?: Record<string, TrendTopInfo> | null;
  /** Show only stocks of these industries (Trend's Picking up); null = all. */
  onlyIndustries?: Set<string> | null;
}) {
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState<{ row: ReviewRow; kind: DrawerKind } | null>(null);
  /** Screener rate-limit: stocks without data cannot be scored until then. */
  const [pausedUntil, setPausedUntil] = useState<string | null>(null);
  /** Background "Score now" job running, and saved scores past their refresh time. */
  const [scoring, setScoring] = useState(false);
  const [stale, setStale] = useState(0);
  /** The running job: stocks in it, done so far, and those still waiting (dimmed in the table). */
  const [progress, setProgress] = useState<{ total: number; done: number; waiting: string[] } | null>(null);
  /** Score filters: "" = all, ">=k" = at least k, "<0" = below zero. */
  // Remembered per list in this browser (the panel only renders on the client).
  const saved = useMemo(() => readSavedFilters(bag), [bag]);
  const [fF, setFF] = useState(saved.f);
  const [fM, setFM] = useState(saved.m);
  const [fV, setFV] = useState(saved.v);
  const [fT, setFT] = useState(saved.t);
  /** Cash rich: promoter > 45%, cash − debt > market cap, no pledge. */
  const [fCash, setFCash] = useState(saved.cash);
  const [find, setFind] = useState("");
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  /** Grouped by industry, or one list ranked by total. */
  const [grouped, setGrouped] = useState(saved.grouped);
  useEffect(() => {
    if (!scoreFilters && !cashFilter) return;
    try {
      window.localStorage.setItem(`review-filters:${bag}`, JSON.stringify({ f: fF, m: fM, v: fV, t: fT, grouped, cash: fCash }));
    } catch {
      /* private mode: keep for this visit */
    }
  }, [scoreFilters, cashFilter, bag, fF, fM, fV, fT, grouped, fCash]);
  /** Set while a Refresh runs, so its end can be announced. */
  const refreshing = useRef(false);

  const load = useCallback(async (opts?: { fresh?: boolean }) => {
    try {
      const qsp = new URLSearchParams({ bag });
      if (opts?.fresh) qsp.set("fresh", "1");
      const res = await fetch(`/api/portfolio-review?${qsp}`, { cache: "no-store" });
      const j = (await res.json()) as {
        ok?: boolean;
        error?: string;
        rows?: ReviewRow[];
        pending?: number;
        screener_paused_until?: string | null;
        peer_columns_missing?: boolean;
        scoring?: boolean;
        progress?: { total: number; done: number; waiting: string[] } | null;
        stale?: number;
      };
      if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
      setErr(null);
      setScoring(!!j.scoring);
      setProgress(j.scoring ? j.progress ?? null : null);
      if (!j.scoring && refreshing.current) {
        refreshing.current = false;
        setMsg(`Refreshed ${(j.rows ?? []).length} from Screener · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
      }
      setStale(j.stale ?? 0);
      setRows(j.rows ?? []);
      setPausedUntil(j.screener_paused_until ?? null);
      return j.pending ?? (j.rows ?? []).filter((r) => r.scored < 0).length;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      return 0;
    }
  }, [bag]);
  // Load the bag, then auto-start background scoring for unscored / stale names.
  useEffect(() => {
    let cancelled = false;
    const id = window.setTimeout(() => {
      void (async () => {
        await load();
        if (cancelled) return;
        try {
          const res = await fetch("/api/portfolio-review", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ score: true, bag }),
          });
          const j = (await res.json()) as {
            ok?: boolean;
            started?: number;
            running?: boolean;
            error?: string;
          };
          if (cancelled || j.ok === false) return;
          setScoring(!!j.running);
          if (j.started) setMsg(`Scoring ${j.started} in the background`);
        } catch {
          /* Score now remains available if auto-start fails */
        }
      })();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [load, bag]);
  // Poll while the background job runs so scores fill in.
  useEffect(() => {
    if (!scoring) return;
    const id = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(id);
  }, [scoring, load]);
  // Names still without a score (Screener slow or paused on the last try): try again every 5 minutes
  // while the page is open (an empty try is kept 5 minutes on the server).
  const unscored = (rows ?? []).filter((r) => r.scored < 0).length;
  useEffect(() => {
    if (!unscored || scoring) return;
    const id = window.setInterval(() => {
      void (async () => {
        try {
          const res = await fetch("/api/portfolio-review", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ score: true, bag }),
          });
          const j = (await res.json()) as { running?: boolean };
          if (j.running) setScoring(true);
        } catch {
          /* next tick */
        }
      })();
    }, 5 * 60_000 + 5_000);
    return () => window.clearInterval(id);
  }, [unscored, scoring, bag]);
  // + / ✓ on this page — reload when that bag's membership changes.
  useEffect(() => {
    let t: number | null = null;
    return subscribeReviewMembership(() => {
      if (t != null) window.clearTimeout(t);
      // The server starts scoring on add; the reload picks up "scoring" and polls until scores land.
      t = window.setTimeout(() => void load(), 150);
    }, bag);
  }, [load, bag]);
  useEffect(() => {
    if (!drawer) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [drawer]);

  const post = async (body: object) => {
    const res = await fetch("/api/portfolio-review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, bag }),
    });
    return (await res.json()) as { ok?: boolean; error?: string; added?: number; missing?: string[] };
  };
  const add = async (codes: string[]) => {
    if (!codes.length) return;
    setBusy(true);
    setMsg("Adding and scoring…");
    try {
      const j = (await post({ add: codes })) as { ok?: boolean; error?: string; added?: number; found?: string[]; missing?: string[] };
      if (j.ok === false) throw new Error(j.error);
      const miss = j.missing?.length
        ? ` · not found: ${j.missing.slice(0, 8).join(", ")}${j.missing.length > 8 ? ` +${j.missing.length - 8}` : ""}`
        : "";
      // Show new stocks at once ("Scoring…"); scores fill in when ready.
      const have = new Set((rows ?? []).map((r) => r.t));
      const fresh = (j.found ?? []).filter((t) => !have.has(t));
      if (fresh.length) {
        const byT = new Map((universe ?? []).map((u) => [u.t, u] as const));
        setRows((cur) => [
          ...(cur ?? []),
          ...fresh.map((t) => ({
            t,
            name: byT.get(t)?.name ?? t,
            market: byT.get(t)?.market ?? "NSE",
            industry: byT.get(t)?.industry ?? null,
            mcap: byT.get(t)?.mcap ?? null,
            sales3y: null,
            roce3y: null,
            pb: null,
            fundamental: 0,
            scored: -1,
            checks: [],
            management: 0,
            m_scored: 0,
            m_checks: [],
            quality: 0,
            valuation: 0,
            v_scored: 0,
            v_checks: [],
            total: 0,
            total_max: 0,
            rating: "No data" as const,
          })),
        ]);
      }
      setMsg(
        j.added
          ? `Added ${j.added} — scoring…${miss}`
          : (j.found?.length ? "Already in your list" : "Nothing added") + miss,
      );
      setQ("");
      setBusy(false);
      // Scoring runs in the background; the new row is already showing "Scoring…".
      if (j.added) {
        setScoring(true);
        void post({ score: true }).then((sj) => setScoring(!!(sj as { running?: boolean }).running));
        setMsg(`Added ${j.added} · scoring in the background${miss}`);
      }
      void load();
      onMembershipChange?.();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  /** Remove at once on screen; save in the background, put the row back if that fails. */
  const remove = (r: ReviewRow) => {
    const before = rows;
    setRows((cur) => (cur ?? []).filter((x) => x.t !== r.t));
    void post({ remove: r.t })
      .then((j) => {
        if (j.ok === false) throw new Error(j.error || "Could not remove");
        onMembershipChange?.();
      })
      .catch((e: unknown) => {
        setRows(before);
        setMsg(`Could not remove ${r.t}: ${e instanceof Error ? e.message : String(e)}`);
      });
  };
  const local = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!universe || needle.length < 2) return [];
    return universe
      .filter((r) => r.t.toLowerCase().startsWith(needle) || r.name.toLowerCase().includes(needle))
      .sort((a, b) => (b.mcap ?? 0) - (a.mcap ?? 0))
      .slice(0, 8);
  }, [universe, q]);

  // The ranking list is cached and misses brand-new listings (e.g. a recent
  // IPO): also ask the app-wide ticker search, then Groww/BSE if that is empty.
  type Hit = { t: string; name: string; market: string; mcap: number | null; remote: boolean };
  const [extra, setExtra] = useState<Hit[]>([]);
  useEffect(() => {
    const needle = q.trim();
    if (needle.length < 2) {
      setExtra([]);
      return;
    }
    // No AbortController on cleanup — Next's overlay reports abort as
    // "signal is aborted without reason" (same as NapkinQualityFlags / PriceAction).
    let live = true;
    const id = window.setTimeout(() => {
      void (async () => {
        type Api = { hits?: Array<{ ticker: string; name: string; market: string; mcap_cr?: number | null; source?: string }> };
        const ask = async (remote: 0 | 1) =>
          ((await (await fetch(`/api/tickers?q=${encodeURIComponent(needle)}&limit=8&remote=${remote}`)).json()) as Api).hits ?? [];
        try {
          let hits = await ask(0);
          if (!hits.length) hits = await ask(1);
          if (!live) return;
          setExtra(
            hits.map((h) => ({
              t: h.ticker.toUpperCase(),
              name: h.name,
              market: h.market || "NSE",
              mcap: h.mcap_cr ?? null,
              remote: h.source === "groww" || h.source === "bse",
            })),
          );
        } catch {
          /* typing moved on, or search failed — keep the local list */
        }
      })();
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(id);
    };
  }, [q]);

  const listId = useId();
  const [focused, setFocused] = useState(false);
  const [hi, setHi] = useState(0);
  const suggestions = useMemo(() => {
    const seen = new Set(local.map((r) => r.t));
    const more = extra.filter((h) => !seen.has(h.t));
    return [...local.map((r) => ({ t: r.t, name: r.name, market: r.market, mcap: r.mcap, remote: false })), ...more].slice(0, 8);
  }, [local, extra]);
  const inList = useMemo(() => new Set((rows ?? []).map((r) => r.t)), [rows]);
  const showSuggest = focused && suggestions.length > 0;

  /** A listing the app has never seen: save it first (as the Dashboard does), then add. */
  const pick = async (h: { t: string; name: string; market: string; remote: boolean }) => {
    if (h.remote) {
      setBusy(true);
      setMsg(`Adding ${h.t} as a new listing…`);
      try {
        await fetch("/api/tickers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticker: h.t, name: h.name, market: h.market }),
        });
      } catch {
        /* add() reports "not found" if this failed */
      } finally {
        setBusy(false);
      }
    }
    await add([h.t]);
  };

  /** Enter before suggestions arrived: ask the ticker search directly, add its top hit. */
  const addTopMatch = async (needle: string) => {
    // Several codes at once ("TCS, INFY" or "TCS INFY" typed in capitals) go straight in.
    // A name in words ("high energy batteries") is searched, not read as codes.
    if (/[,\s]/.test(needle) && (needle.includes(",") || needle === needle.toUpperCase()) && needle.split(/[,\s]+/).filter(Boolean).every((x) => /^[A-Z0-9&-]+$/i.test(x) && x.length <= 12)) {
      await add([needle]);
      return;
    }
    setBusy(true);
    setMsg(`Searching “${needle}”…`);
    type Api = { hits?: Array<{ ticker: string; name: string; market: string; source?: string }> };
    const ask = async (remote: 0 | 1) =>
      ((await (await fetch(`/api/tickers?q=${encodeURIComponent(needle)}&limit=1&remote=${remote}`)).json()) as Api).hits ?? [];
    let top: Api["hits"] extends Array<infer T> | undefined ? T | undefined : never;
    try {
      top = (await ask(0))[0] ?? (await ask(1))[0];
    } catch {
      top = undefined;
    }
    setBusy(false);
    if (top) {
      await pick({
        t: top.ticker.toUpperCase(),
        name: top.name,
        market: top.market || "NSE",
        remote: top.source === "groww" || top.source === "bse",
      });
    } else await add([needle]);
  };

  const FUND_MAX = 6;
  const MGMT_MAX = 5;
  const QUALITY_MAX = 11;

  const filtering = !!(fF || fM || fV || fT || fCash || find.trim() || onlyIndustries);
  const shown = useMemo(() => {
    if (!rows) return null;
    const needle = find.trim().toLowerCase();
    return rows.filter((r) => {
      if (onlyIndustries && !onlyIndustries.has(r.sector?.industry || r.industry || "Other")) return false;
      if (needle && ![r.t, r.name, r.industry ?? "", r.sector?.sector ?? "", r.sector?.industry ?? ""].some((x) => x.toLowerCase().includes(needle))) return false;
      if ((fF || fM || fV || fT) && r.scored < 0) return false;
      if (fCash && !cashRich(r)) return false;
      return (
        scorePass(fF, r.fundamental, r.scored > 0) &&
        scorePass(fM, r.management, r.m_scored > 0) &&
        scorePass(fV, r.valuation, r.v_scored > 0) &&
        totalPass(fT, r.total)
      );
    });
  }, [rows, fF, fM, fV, fT, fCash, find, onlyIndustries]);
  /** Industry groups, best average total first; inside, best total first (not yet scored last). */
  const groups = useMemo(() => {
    if (!shown || !groupByIndustry || !grouped) return null;
    const by = new Map<string, ReviewRow[]>();
    for (const r of shown) {
      const k = r.sector?.industry || r.industry || "Other";
      by.set(k, [...(by.get(k) ?? []), r]);
    }
    return [...by.entries()]
      .map(([name, list]) => {
        const done = list.filter((r) => r.scored >= 0);
        const avg = done.length ? done.reduce((a, r) => a + r.total, 0) / done.length : null;
        const counts = new Map<string, number>();
        for (const r of done) counts.set(r.rating, (counts.get(r.rating) ?? 0) + 1);
        return {
          name,
          avg,
          counts,
          rows: [...list].sort((a, b) => (b.scored < 0 ? -99 : b.total) - (a.scored < 0 ? -99 : a.total)),
        };
      })
      .sort(
        (a, b) =>
          (groupInfo ? trendOrder(groupInfo[a.name]) - trendOrder(groupInfo[b.name]) : 0) ||
          (b.avg ?? -99) - (a.avg ?? -99) ||
          a.name.localeCompare(b.name),
      );
  }, [shown, groupByIndustry, grouped, groupInfo]);
  /** Flat view: best total first, not yet scored last. */
  const flat = useMemo(
    () =>
      !shown || !groupByIndustry
        ? shown
        : [...shown].sort((a, b) => (b.scored < 0 ? -99 : b.total) - (a.scored < 0 ? -99 : a.total) || (b.quality - a.quality)),
    [shown, groupByIndustry],
  );
  const industryOf = (r: ReviewRow) => r.sector?.industry || r.industry || "Other";
  /** Industry no longer in today's Top 20 (3M or 6M); null when unknown. */
  const leftTop = (name: string): boolean => {
    const g = groupInfo?.[name];
    return !!groupInfo && !!g && !g.top3m && !g.top6m && g.picking == null;
  };

  const rowEl = (r: ReviewRow) => (
                  <tr
                    key={r.t}
                    className={[progress?.waiting.includes(r.t) ? "an-wait" : "", leftTop(industryOf(r)) ? "an-out" : ""].filter(Boolean).join(" ") || undefined}
                    title={
                      progress?.waiting.includes(r.t)
                        ? "Being scored again from Screener: scores shown are the previous ones"
                        : leftTop(industryOf(r))
                          ? `${industryOf(r)} is not in today's Top 20 for 3M or 6M`
                          : undefined
                    }
                  >
                    <td>
                      <a className="vx-co" href={tradingviewUrl(r.t, r.market)} target="_blank" rel="noopener noreferrer">
                        {r.name}
                      </a>
                      <span className="vx-sub">
                        {r.t}
                        {r.market !== "NSE" ? <em>{r.market}</em> : null}
                        <a className="np-chip" href={napkinUrl(r.t)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                          NP
                        </a>
                        {websiteUrl(r.web ?? null) ? (
                          <a className="np-chip" href={websiteUrl(r.web ?? null)!} target="_blank" rel="noopener noreferrer" title={r.web ?? ""}>
                            Web
                          </a>
                        ) : null}
                      </span>
                    </td>
                    <td className="pa-sector">
                      {r.sector?.sector || "—"}
                      {r.sector?.industry && r.sector.industry !== r.sector.sector ? (
                        <small className="ind-sector">{r.sector.industry}</small>
                      ) : null}
                    </td>
                    <td className="num">
                      {r.scored < 0 ? (
                        <span className="vx-hint">{scoring ? "Scoring…" : "Not scored"}</span>
                      ) : (
                        <button
                          type="button"
                          className={`vx-score vx-score--${tablePillTone(r.fundamental, r.scored > 0)}`}
                          onClick={() => setDrawer({ row: r, kind: "fundamental" })}
                          title={`Fundamental checklist · / ${FUND_MAX}`}
                        >
                          {r.scored ? r.fundamental : "—"}
                        </button>
                      )}
                    </td>
                    <td className="num">
                      {r.scored < 0 ? null : (
                        <button
                          type="button"
                          className={`vx-score vx-score--${tablePillTone(r.management, r.m_scored > 0)}`}
                          onClick={() => setDrawer({ row: r, kind: "management" })}
                          title={`Management checklist · / ${MGMT_MAX}`}
                        >
                          {r.m_scored ? r.management : "—"}
                        </button>
                      )}
                    </td>
                    <td className="num">
                      {r.scored < 0 ? null : (
                        <button
                          type="button"
                          className="vx-score vx-score--text"
                          onClick={() => setDrawer({ row: r, kind: "quality" })}
                          title="Fundamental + management checklist"
                        >
                          {r.scored + r.m_scored ? r.quality : "—"}
                          <small>/ {QUALITY_MAX}</small>
                        </button>
                      )}
                    </td>
                    <td className="num">
                      {r.scored < 0 ? null : (
                        <button
                          type="button"
                          className={`vx-score vx-score--val vx-score--${tablePillTone(r.valuation, r.v_scored > 0)}`}
                          onClick={() => setDrawer({ row: r, kind: "valuation" })}
                          title="Valuation checklist · −6…+7"
                        >
                          {r.v_scored ? r.valuation : "—"}
                        </button>
                      )}
                    </td>
                    <td className="num vx-total-cell">
                      {r.scored < 0 ? null : (
                        <>
                          {r.total} <small>/ {r.total_max || 18}</small>
                        </>
                      )}
                    </td>
                    <td>
                      {r.scored < 0 ? null : <span className={`vx-rating vx-rating--${finalRatingTone(r.rating)}`}>{r.rating}</span>}
                    </td>
                    <td className="num">
                      <button
                        type="button"
                        className="vx-del"
                        aria-label={`Remove ${r.name}`}
                        title="Remove"
                        onClick={() => remove(r)}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
  );

  return (
    <>
      <div className="vx-card vx-table-card an-card">
        <div className="vx-table-head an-head">
          <span className="vx-label vx-label--title">
            Stocks{rows?.length ? <span className="vx-hint"> · {rows.length}</span> : null}
          </span>
          <div className="an-search">
          <form
            className="vx-add"
            onSubmit={(e) => {
              e.preventDefault();
              // Enter adds the highlighted suggestion. With none yet (search still
              // running, or the list closed), search now and add the top match;
              // only with no match at all is the typed code(s) tried as is.
              const h = suggestions.length ? suggestions[Math.min(hi, suggestions.length - 1)] : null;
              if (h) void pick(h);
              else if (q.trim()) void addTopMatch(q.trim());
            }}
          >
            <label className="vx-field vx-field--grow">
              <svg className="an-search-icon" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <input
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setHi(0);
                }}
                onFocus={() => setFocused(true)}
                // Delay so a click on a suggestion lands before the list closes.
                onBlur={() => window.setTimeout(() => setFocused(false), 150)}
                onKeyDown={(e) => {
                  if (!showSuggest) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setHi((i) => (i + 1) % suggestions.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setHi((i) => (i - 1 + suggestions.length) % suggestions.length);
                  } else if (e.key === "Escape") {
                    setFocused(false);
                  }
                }}
                disabled={busy}
                placeholder="Search a stock to add: name, ticker or BSE code"
                aria-label="Add a stock"
                autoComplete="off"
                role="combobox"
                aria-expanded={showSuggest}
                aria-controls={listId}
              />
              {showSuggest ? (
                <ul className="vx-suggest" role="listbox" id={listId}>
                  {suggestions.map((r, i) => (
                    <li key={r.t}>
                      <button
                        type="button"
                        className={i === hi ? "on" : undefined}
                        role="option"
                        aria-selected={i === hi}
                        onMouseEnter={() => setHi(i)}
                        onClick={() => void pick(r)}
                      >
                        <span className="an-sg-main">
                          <strong title={r.name}>{displayName(r.name)}</strong>
                          <small>
                            {r.t} · {r.market}
                          </small>
                        </span>
                        <span className="an-sg-side">
                          {inList.has(r.t) ? <em>In list</em> : null}
                          {r.mcap ? `₹${Math.round(r.mcap).toLocaleString("en-IN")} Cr` : ""}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </label>
          </form>
          </div>
          <div className="vx-table-actions">
            {rows?.length ? (
              <span className="vx-hint">
                {scoring
                  ? "Scoring in the background…"
                  : [
                      rows.filter((r) => r.scored < 0).length ? `${rows.filter((r) => r.scored < 0).length} not scored` : "",
                      stale ? `${stale} older than a week` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Scores saved"}
              </span>
            ) : null}
            <button
              type="button"
              className="vx-btn"
              disabled={busy || scoring || !rows?.length}
              title="Re-read every stock from Screener and score it again (about 2 Screener pages a stock). Scores shown stay until each new one is in."
              onClick={async () => {
                setBusy(true);
                try {
                  const j = (await post({ score: true, all: true })) as { ok?: boolean; started?: number; running?: boolean; error?: string };
                  if (j.ok === false) throw new Error(j.error);
                  setScoring(!!j.running);
                  if (j.started) {
                    refreshing.current = true;
                    setProgress({ total: j.started, done: 0, waiting: rows?.map((r) => r.t) ?? [] });
                    setMsg(null);
                  } else setMsg("Already scoring, try again when it finishes");
                } catch (e) {
                  setMsg(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {scoring ? (progress ? `Scoring ${progress.done} / ${progress.total}…` : "Scoring…") : "Refresh"}
            </button>
            {rows?.length ? (
              <button
                type="button"
                className="link-btn an-clear"
                onClick={async () => {
                  if (!window.confirm("Remove every stock from the review?")) return;
                  await post({ clear: true });
                  await load();
                  onMembershipChange?.();
                }}
              >
                Clear all
              </button>
            ) : null}
          </div>
        </div>
        {msg ? <p className="vx-hint an-msg">{msg}</p> : null}
        {pausedUntil && rows?.some((r) => r.rating === "No data") ? (
          <p className="vx-hint an-msg">
            Paused until{" "}
            {new Date(pausedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} — stocks showing
            “No data” are scored after that (or use Refresh).
          </p>
        ) : null}
        {scoreFilters || cashFilter || actions ? (
          <div className="an-filters">
            {cashFilter && !scoreFilters ? (
              <>
                <div className="an-view" role="group" aria-label="Cash rich filter">
                  <button
                    type="button"
                    className={fCash ? "on" : ""}
                    aria-pressed={fCash}
                    onClick={() => setFCash((x) => !x)}
                    title={`Cash rich (value arbitrage): promoter holding > ${CASH_RICH_PROMOTER_MIN}% · cash − debt > market cap · promoter pledge 0%`}
                  >
                    Cash rich
                  </button>
                </div>
                {fCash ? (
                  <span className="vx-hint">
                    {shown?.length ?? 0} of {rows?.length ?? 0}
                  </span>
                ) : null}
              </>
            ) : null}
            {scoreFilters ? (
              <>
                <span className="an-filters-k">
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M2.5 3.5h11l-4.25 5v4l-2.5 1.25V8.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                  </svg>
                  Score filters
                </span>
                <ScorePick label="Fundamental" value={fF} onChange={setFF} options={atLeast(FUND_MAX)} />
                <ScorePick label="Management" value={fM} onChange={setFM} options={atLeast(MGMT_MAX)} />
                <ScorePick label="Valuation" value={fV} onChange={setFV} options={VALUATION_OPTS} />
                <ScorePick label="Total" value={fT} onChange={setFT} options={TOTAL_OPTS} hint="Out of 18 · Excellent 13+ · Good 9–12 · Average 5–8 · Poor below 5" />
                {groupByIndustry ? (
                  <div className="an-view" role="group" aria-label="List view">
                    <button type="button" className={grouped ? "on" : ""} aria-pressed={grouped} onClick={() => setGrouped(true)} title={groupInfo ? "Grouped by industry in Trend order: in both Top 20s first (by average rank), then in one Top 20 (by rank), then the rest" : "Grouped by industry, best average first"}>
                      By industry
                    </button>
                    <button type="button" className={grouped ? "" : "on"} aria-pressed={!grouped} onClick={() => setGrouped(false)} title="One list, best total first">
                      Ranked
                    </button>
                  </div>
                ) : null}
                <label className="an-find">
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="7" cy="7" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                  <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find in list" aria-label="Find a stock or industry in the list" />
                </label>
                {filtering ? (
                  <>
                    <span className="vx-hint">
                      {shown?.length ?? 0} of {rows?.length ?? 0}
                    </span>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => {
                        setFF("");
                        setFM("");
                        setFV("");
                        setFT("");
                        setFCash(false);
                        setFind("");
                      }}
                    >
                      Reset
                    </button>
                  </>
                ) : null}
              </>
            ) : null}
            {actions ? <div className="an-filters-actions">{actions}</div> : null}
          </div>
        ) : null}
        <div className="vx-scroll">
          <table className="vx-table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Sector</th>
                <th className="num" title="Click a score for its checklist · out of 6">Fundamental</th>
                <th className="num" title="Click a score for its checklist · out of 5">Management</th>
                <th className="num" title="Fundamental + management · out of 11">Quality</th>
                <th className="num" title="−6 to +7">Valuation</th>
                <th className="num" title="Quality + valuation · out of 18">Total</th>
                <th>Rating</th>
                <th className="num" aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {err ? (
                <tr>
                  <td colSpan={9} className="vx-empty vx-msg--err">
                    Could not load: {err}
                  </td>
                </tr>
              ) : !rows ? (
                <tr>
                  <td colSpan={9} className="vx-empty">
                    Loading portfolio…
                  </td>
                </tr>
              ) : !rows.length ? (
                <tr>
                  <td colSpan={9} className="vx-empty">
                    Search above to add a stock, or tap + on Napkin, Value or Trends.
                  </td>
                </tr>
              ) : (
                shown && !shown.length ? (
                  <tr>
                    <td colSpan={9} className="vx-empty">
                      No stock matches these filters.
                    </td>
                  </tr>
                ) : groups ? (
                  groups.flatMap((g) => [
                    <tr key={`g:${g.name}`} className={leftTop(g.name) ? "an-group an-out" : "an-group"}>
                      <th colSpan={9}>
                        <button
                          type="button"
                          className="an-group-btn"
                          aria-expanded={!closed.has(g.name)}
                          onClick={() =>
                            setClosed((cur) => {
                              const next = new Set(cur);
                              if (next.has(g.name)) next.delete(g.name);
                              else next.add(g.name);
                              return next;
                            })
                          }
                        >
                          <svg className="an-group-caret" viewBox="0 0 12 12" aria-hidden="true">
                            <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                          <span className="an-group-name">{g.name}</span>
                          <span className="an-group-n">
                            {g.rows.length} {g.rows.length === 1 ? "stock" : "stocks"}
                          </span>
                          {groupInfo?.[g.name] ? (
                            <span className="an-group-trend">
                              {(() => {
                                const tier = trendTier(groupInfo[g.name]);
                                return tier ? (
                                  <span className={tier.label === "Both" ? "an-tier both" : "an-tier"} title={tier.hint}>
                                    {tier.label}
                                  </span>
                                ) : null;
                              })()}
                              {(["3M", "6M"] as const).map((k) => {
                                const gi = groupInfo[g.name]!;
                                const v = k === "3M" ? gi.r3m : gi.r6m;
                                const top = k === "3M" ? gi.top3m : gi.top6m;
                                return (
                                  <span
                                    key={k}
                                    className={top ? "an-ret top" : "an-ret"}
                                    title={`${k} return of the industry${top ? ` · #${k === "3M" ? gi.rank3m : gi.rank6m} in today's Top 20 for ${k}` : ""}`}
                                  >
                                    <em>{k}</em>
                                    <b className={v == null ? undefined : v >= 0 ? "pos" : "neg"}>{fmtRet(v)}</b>
                                    {top ? <i>#{k === "3M" ? gi.rank3m : gi.rank6m}</i> : null}
                                  </span>
                                );
                              })}
                              {leftTop(g.name) ? (
                                <span className="an-left" title="Not in today's Top 20 for 3M or 6M: added earlier or from another page">
                                  Not in Top 20
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                          {g.avg != null ? (
                            <span
                              className="an-group-avg"
                              title={`Average total of the scored stocks\n${["Excellent", "Good", "Average", "Poor", "Incomplete", "No data"]
                                .filter((k) => g.counts.get(k))
                                .map((k) => `${k}: ${g.counts.get(k)}`)
                                .join(" · ")}`}
                            >
                              <span className={`vx-rating vx-rating--${finalRatingTone(ratingOfTotal(g.avg))}`}>{ratingOfTotal(g.avg)}</span>
                              <b>{g.avg.toFixed(1)}</b>
                              <small>/ 18 avg</small>
                            </span>
                          ) : null}
                        </button>
                      </th>
                    </tr>,
                    ...(closed.has(g.name) ? [] : g.rows.map((r) => rowEl(r))),
                  ])
                ) : (
                  (flat ?? []).map((r) => rowEl(r))
                )
              )}
            </tbody>
          </table>
        </div>
      </div>

      {drawer ? (
        <PortfolioDrawerPortal>
          <div className="vx-drawer-wrap" onClick={() => setDrawer(null)}>
            <aside className="vx-drawer" role="dialog" aria-label={`${drawer.row.name} ${drawer.kind} checks`} onClick={(e) => e.stopPropagation()}>
              <header className="vx-drawer-head">
                <span className="vx-eyebrow">{DRAWER[drawer.kind].title}</span>
                <button type="button" className="vx-drawer-x" aria-label="Close" onClick={() => setDrawer(null)}>
                  ✕
                </button>
              </header>
              <h3 className="vx-drawer-title">{drawer.row.name}</h3>
              <p className="vx-hint">
                {drawer.row.market}: {drawer.row.t}
                {drawer.row.industry ? ` · ${drawer.row.industry}` : ""}
              </p>
              <div className="vx-drawer-score">
                <span>{DRAWER[drawer.kind].label}</span>
                <strong>
                  {drawer.kind === "fundamental" ? drawer.row.fundamental : drawer.kind === "management" ? drawer.row.management : drawer.kind === "quality" ? drawer.row.quality : drawer.row.valuation}
                  <small> / {DRAWER[drawer.kind].max}</small>
                </strong>
              </div>
              <span className="vx-label vx-drawer-k">Detailed checks checklist</span>
              <ul className="vx-checks">
                {(drawer.kind === "fundamental" ? drawer.row.checks : drawer.kind === "management" ? drawer.row.m_checks : drawer.kind === "quality" ? [...drawer.row.checks, ...drawer.row.m_checks] : drawer.row.v_checks).map((c) => (
                  <li key={c.id} title={c.note ? `${c.rule}\n${c.note}` : c.rule}>
                    <div>
                      <strong>{c.label}</strong>
                      <span className="vx-hint">
                          <b>{c.value}</b>
                        </span>
                    </div>
                    <span className={`vx-pt vx-pt--${checkBubbleTone(c.points)}`}>
                      {c.points == null ? "n/a" : c.points > 0 ? `+${c.points}` : String(c.points)}
                    </span>
                  </li>
                ))}
              </ul>
            </aside>
          </div>
        </PortfolioDrawerPortal>
      ) : null}
    </>
  );
}
