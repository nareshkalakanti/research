"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { subscribeReviewMembership } from "@/components/ReviewPlusButton";
import { napkinUrl, tradingviewUrl } from "@/lib/links";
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
};
type DrawerKind = "fundamental" | "management" | "quality" | "valuation";
const DRAWER: Record<DrawerKind, { title: string; label: string; max: number; }> = {
  fundamental: { title: "Fundamental parameters", label: "Fundamental score", max: 6 },
  management: { title: "Management parameters", label: "Management score", max: 5 },
  quality: { title: "Quality parameters", label: "Quality score", max: 11 },
  valuation: { title: "Valuation parameters", label: "Valuation score", max: 6 },
};


export function PortfolioReviewPanel({
  universe = null,
  bag = PORTFOLIO_BAG,
  onMembershipChange,
}: {
  universe?: ReviewUniverseStock[] | null;
  bag?: ReviewBag;
  onMembershipChange?: () => void;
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
    // Several codes at once ("TCS, INFY") go straight in.
    if (/[,\s]/.test(needle) && needle.split(/[,\s]+/).every((x) => /^[A-Z0-9&-]+$/i.test(x) && x.length <= 12)) {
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
        <div className="vx-scroll">
          <table className="vx-table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Sector</th>
                <th className="num" title="Click a score for its checklist · out of 6">Fundamental</th>
                <th className="num" title="Click a score for its checklist · out of 5">Management</th>
                <th className="num" title="Fundamental + management · out of 11">Quality</th>
                <th className="num" title="−5 to +6">Valuation</th>
                <th className="num" title="Quality + valuation · out of 17">Total</th>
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
                rows.map((r) => (
                  <tr
                    key={r.t}
                    className={progress?.waiting.includes(r.t) ? "an-wait" : undefined}
                    title={progress?.waiting.includes(r.t) ? "Being scored again from Screener: scores shown are the previous ones" : undefined}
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
                          title="Valuation checklist · −5…+6"
                        >
                          {r.v_scored ? r.valuation : "—"}
                        </button>
                      )}
                    </td>
                    <td className="num vx-total-cell">
                      {r.scored < 0 ? null : (
                        <>
                          {r.total} <small>/ 17</small>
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
                ))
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
