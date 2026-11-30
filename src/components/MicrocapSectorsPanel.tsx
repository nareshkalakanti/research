"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import {
  ReviewScoreCells,
  ReviewScoreDrawer,
  type ReviewDrawerKind,
  type ReviewScoreRow,
} from "@/components/ReviewScores";
import { napkinUrl, tradingviewUrl } from "@/lib/links";
import type {
  MicrocapBoardFilter,
  MicrocapSectorBoard,
  MicrocapSectorReturn,
  MicrocapStockList,
  MicrocapStockRow,
} from "@/lib/microcap-sector-returns";

type Data = (MicrocapSectorBoard & { ok: true }) | { ok: false; error: string };
type StocksData = (MicrocapStockList & { ok: true }) | { ok: false; error: string };

type RankSide = "top" | "bot";
type Sel = { sector: string; industry: string | null; side: RankSide };

const MIN_N_OPTS = [1, 2, 3, 5, 10] as const;
/** Default max market cap ₹1,000 Cr. */
const DEFAULT_MAX_CAP = "1000";

function pct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n > 0 ? "+" : ""}${n.toFixed(0)}%`;
}

function sharePct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n.toFixed(1)}%`;
}

function scoreNum(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/** Industry with sector under it — same pattern as Price Action. */
function IndustryCell({ sector, industry }: { sector: string | null | undefined; industry: string | null | undefined }) {
  const label = industry || sector || "—";
  const title = [sector, industry].filter(Boolean).join(" › ") || undefined;
  return (
    <td className="pa-sector" title={title}>
      {label}
      {industry && sector && sector !== industry ? <small className="ind-sector">{sector}</small> : null}
    </td>
  );
}

/** Compact headers so Final rating stays on-screen without horizontal scroll. */
const PORTFOLIO_SCORE_HEADERS: Array<{ label: string; title: string; num: boolean }> = [
  { label: "Fund", title: "Fundamental score out of 6", num: true },
  { label: "Mgmt", title: "Management score out of 5", num: true },
  { label: "Qual", title: "Quality score out of 11", num: true },
  { label: "Val", title: "Valuation score −4 to +6", num: true },
  { label: "Total", title: "Total score out of 17", num: true },
  { label: "Final rating", title: "Excellent 13+ · Good 9–12 · Average 5–8 · Poor ≤ 4", num: false },
];

function cr(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`;
}

function parseCap(raw: string, fallback: number): number {
  const t = raw.trim();
  // Number("") === 0 in JS — treat blank as "use default", not ₹0 Cr.
  if (!t) return fallback;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function Ret({ n, light }: { n: number; light?: boolean }) {
  const cls = light ? "mcs-ret mcs-ret--light" : n > 0 ? "mcs-ret up" : n < 0 ? "mcs-ret down" : "mcs-ret";
  return <span className={cls}>{pct(n)}</span>;
}

function selKey(s: Sel | null): string {
  if (!s) return "";
  return `${s.side}::${s.sector}::${s.industry ?? ""}`;
}

function sameSel(a: Sel | null, b: Sel | null): boolean {
  return selKey(a) === selKey(b);
}

/** Best named industry inside a sector — never the residual Other bucket. */
function pickHigh(
  s: MicrocapSectorReturn,
): MicrocapSectorReturn["high"] {
  if (s.high && s.high.industry !== "Other") return s.high;
  const named = s.industries.filter((x) => x.industry && x.industry !== "Other");
  if (!named.length) return null;
  return (
    [...named].sort(
      (a, b) =>
        b.avg_ret_1y - a.avg_ret_1y || a.industry.localeCompare(b.industry),
    )[0] ?? null
  );
}

function SectorRail({
  s,
  sel,
  onPick,
}: {
  s: MicrocapSectorReturn;
  sel: Sel | null;
  onPick: (next: Sel) => void;
}) {
  const high = s.high && s.high.industry !== "Other" ? s.high : null;
  const low =
    s.low &&
    s.low.industry !== "Other" &&
    high &&
    (s.low.industry !== high.industry || s.low.avg_ret_1y !== high.avg_ret_1y)
      ? s.low
      : null;
  const showHigh = !!high;
  const showLow = !!low;
  const sectorOn = sameSel(sel, { sector: s.sector, industry: null, side: "top" });

  return (
    <article className={`mcs-rail${sectorOn ? " on" : ""}`}>
      <div className="mcs-rail-lead">
        <button
          type="button"
          className="mcs-rail-sector mcs-pick"
          title="Show all stocks in this sector"
          onClick={() => onPick({ sector: s.sector, industry: null, side: "top" })}
        >
          <h3>{s.sector}</h3>
          <span>{s.n.toLocaleString("en-IN")} names</span>
        </button>
        <div className="mcs-rail-metric">
          <b className={s.avg_ret_1y >= 0 ? "up" : "down"}>{pct(s.avg_ret_1y)}</b>
        </div>
      </div>

      {(showHigh || showLow) && (
        <div className="mcs-rail-poles">
          {showHigh && high ? (
            <button
              type="button"
              className={`mcs-pole high${sameSel(sel, { sector: s.sector, industry: high.industry, side: "top" }) ? " on" : ""}`}
              title={`${high.n} stocks · click for list`}
              onClick={() => onPick({ sector: s.sector, industry: high.industry, side: "top" })}
            >
              <em>High</em>
              <strong>{high.industry}</strong>
              <Ret n={high.avg_ret_1y} />
            </button>
          ) : null}
          {showLow && low ? (
            <button
              type="button"
              className={`mcs-pole low${sameSel(sel, { sector: s.sector, industry: low.industry, side: "bot" }) ? " on" : ""}`}
              title={`${low.n} stocks · click for list`}
              onClick={() => onPick({ sector: s.sector, industry: low.industry, side: "bot" })}
            >
              <em>Low</em>
              <strong>{low.industry}</strong>
              <Ret n={low.avg_ret_1y} />
            </button>
          ) : null}
        </div>
      )}

      {s.industries.length ? (
        <div className="mcs-rail-leaves" role="list">
          {s.industries.map((i) => {
            const on = sameSel(sel, { sector: s.sector, industry: i.industry, side: "top" });
            return (
              <button
                key={i.industry}
                type="button"
                role="listitem"
                className={`mcs-leaf${on ? " on" : ""}`}
                title={`${i.n} stocks · click for list`}
                onClick={() => onPick({ sector: s.sector, industry: i.industry, side: "top" })}
              >
                <span className="mcs-leaf-name">{i.industry}</span>
                <span className="mcs-leaf-meta">
                  <Ret n={i.avg_ret_1y} />
                  <small>{i.n}</small>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </article>
  );
}

function StocksBelow({
  sel,
  board,
  minN,
  minMcap,
  maxMcap,
  from,
  onClose,
  scoresRefresh = 0,
  scanRunning = false,
}: {
  sel: Sel;
  board: MicrocapBoardFilter;
  minN: number;
  minMcap: number;
  maxMcap: number;
  /** Top / Board: load saved scores only. Top Scan (toolbar) queues scoring for all. */
  from: "board" | "top";
  onClose: () => void;
  /** Bumped when Top Scan finishes queueing so open tables refresh. */
  scoresRefresh?: number;
  /** Toolbar Scan job running — show Scoring… in cells; progress lives under toolbar. */
  scanRunning?: boolean;
}) {
  const [data, setData] = useState<StocksData | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [scores, setScores] = useState<Record<string, ReviewScoreRow>>({});
  const [scoreMeta, setScoreMeta] = useState<{
    total: number;
    scored: number;
    missing: number;
    job: { running: boolean; total: number; done: number; failed: number } | null;
    paused: string | null;
  } | null>(null);
  const [scorePoll, setScorePoll] = useState(0);
  const [scoreDrawer, setScoreDrawer] = useState<{ row: ReviewScoreRow; kind: ReviewDrawerKind } | null>(null);
  const closeScoreDrawer = useCallback(() => setScoreDrawer(null), []);

  useEffect(() => {
    let live = true;
    setData(null);
    setScores({});
    setScoreMeta(null);
    const sp = new URLSearchParams({
      view: "stocks",
      sector: sel.sector,
      board,
      minN: String(minN),
      minMcap: String(minMcap),
      maxMcap: String(maxMcap),
    });
    if (sel.industry != null) sp.set("industry", sel.industry);
    void fetch(`/api/microcap?${sp}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: StocksData) => {
        if (!live) return;
        // Board High / leaf → best 12M first; Low → worst first (Value total is a separate tool).
        if (j.ok && Array.isArray(j.stocks)) {
          const asc = sel.side === "bot";
          j.stocks = [...j.stocks].sort(
            (a, b) => (asc ? a.ret_1y - b.ret_1y : b.ret_1y - a.ret_1y) || a.name.localeCompare(b.name),
          );
        }
        setData(j);
      })
      .catch((e) => {
        if (live) setData({ ok: false, error: String(e) });
      });
    return () => {
      live = false;
    };
  }, [sel.sector, sel.industry, sel.side, board, minN, minMcap, maxMcap, reloadToken]);

  const tickers = useMemo(
    () => (data?.ok ? data.stocks.map((s) => s.ticker.toUpperCase()) : []),
    [data],
  );
  const tickerKey = tickers.join(",");

  useEffect(() => {
    if (!tickerKey) return;
    let live = true;
    const list = tickerKey.split(",");
    // Saved scores only — Top toolbar Scan queues scoring for all High leaves.
    void fetch("/api/watchlist/scores", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tickers: list, all: list }),
    })
      .then((r) => r.json())
      .then(
        (j: {
          ok?: boolean;
          scores?: Record<string, ReviewScoreRow>;
          total?: number;
          scored?: number;
          missing?: number;
          job?: { running: boolean; total: number; done: number; failed: number } | null;
          screener_paused_until?: string | null;
        }) => {
          if (!live || !j.ok) return;
          setScores(j.scores ?? {});
          setScoreMeta({
            total: j.total ?? list.length,
            scored: j.scored ?? 0,
            missing: j.missing ?? 0,
            job: j.job ?? null,
            paused: j.screener_paused_until ?? null,
          });
        },
      )
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [tickerKey, scorePoll, scoresRefresh]);

  useEffect(() => {
    if (scoresRefresh == null || scoresRefresh <= 0) return;
    setScorePoll((n) => n + 1);
  }, [scoresRefresh]);

  const scoreJobRunning = !!scoreMeta?.job?.running;
  useEffect(() => {
    // Poll while a Top Scan job is running so open tables fill in.
    if (!scoreJobRunning && !(scoreMeta && scoreMeta.missing > 0 && scoreMeta.paused)) return;
    const t = window.setTimeout(() => setScorePoll((n) => n + 1), scoreJobRunning ? 8_000 : 30_000);
    return () => window.clearTimeout(t);
  }, [scoreJobRunning, scoreMeta, scorePoll]);

  useEffect(() => {
    const onFilled = () => setReloadToken((n) => n + 1);
    window.addEventListener("mcs-div-filled", onFilled);
    return () => window.removeEventListener("mcs-div-filled", onFilled);
  }, []);

  const ratingCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tickers) {
      const r = scores[t];
      const key = !r || r.scored < 0 ? "Not scored" : r.rating;
      m.set(key, (m.get(key) ?? 0) + 1);
    }
    return m;
  }, [tickers, scores]);

  const title =
    sel.industry == null
      ? sel.sector
      : sel.industry === "Other"
        ? `${sel.sector} · Other`
        : `${sel.industry} · ${sel.sector}`;

  const cellsPending = scanRunning || scoreJobRunning;

  return (
    <div className="vx-card vx-table-card mcs-stocks napkin-vx" id="mcs-stocks">
      <div className="vx-table-head">
        <span className="vx-label vx-label--title">
          {title}
          {data?.ok ? (
            <span className="vx-hint"> · {data.stocks.length.toLocaleString("en-IN")} companies</span>
          ) : null}
        </span>
        <button type="button" className="link-btn" onClick={onClose}>
          Close
        </button>
      </div>
      {data?.ok && data.stocks.length && from === "top" && scoreMeta && tickers.length ? (
        <div className="mcs-score-top" aria-label="Portfolio metrics">
          <div className="mcs-rating-boxes" role="group" aria-label="Final rating counts">
            <span className="mcs-rating-boxes-label">Final rating</span>
            {["Excellent", "Good", "Average", "Poor", "Incomplete", "No data", "Not scored"]
              .filter((o) => (ratingCounts.get(o) ?? 0) > 0)
              .map((o) => (
                <span key={o} className="mcs-rating-box">
                  {o} <em>{ratingCounts.get(o)}</em>
                </span>
              ))}
          </div>
        </div>
      ) : null}
      {!data ? (
        <p className="vx-empty">Loading stocks…</p>
      ) : !data.ok ? (
        <p className="vx-empty vx-msg--err">Could not load: {data.error}</p>
      ) : !data.stocks.length ? (
        <p className="vx-empty">No companies with 1Y prices in this sector / industry.</p>
      ) : (
        <div className="vx-scroll mcs-fit-scroll">
          <table className="vx-table mcs-score-table mcs-fit-table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Industry</th>
                <th className="num">Mcap</th>
                <th className="num">12M</th>
                <th className="num" title="Connected listed companies with larger market cap">
                  Larger Cos
                </th>
                <th className="num" title="Share of directors also seated on other listed boards">
                  Ext %
                </th>
                <th className="num" title="Governance Map board score">
                  Board
                </th>
                {PORTFOLIO_SCORE_HEADERS.map((h) => (
                  <th key={h.label} className={h.num ? "num" : undefined} title={h.title}>
                    {h.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.stocks.map((s: MicrocapStockRow) => {
                const sc = scores[s.ticker.toUpperCase()];
                return (
                  <tr key={s.ticker}>
                    <td className="mcs-co-cell">
                      <a className="vx-co" href={napkinUrl(s.ticker)} target="_blank" rel="noopener noreferrer">
                        {s.name}
                      </a>
                      <span className="vx-sub">
                        {s.ticker}
                        {s.market && s.market !== "NSE" ? <em>{s.market}</em> : null}
                        <ReviewPlusButton ticker={s.ticker} />
                        <a className="np-chip" href={napkinUrl(s.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                          NP
                        </a>
                        <a className="np-chip" href={tradingviewUrl(s.ticker, s.market)} target="_blank" rel="noopener noreferrer" title="Open in TradingView">
                          TV
                        </a>
                      </span>
                    </td>
                    <IndustryCell sector={s.sector} industry={s.industry} />
                    <td className="num">{cr(s.mcap_cr)}</td>
                    <td className="num">
                      <Ret n={s.ret_1y} />
                    </td>
                    <td className="num">{s.larger_connected_companies}</td>
                    <td className="num">{sharePct(s.external_share_pct)}</td>
                    <td className="num">{scoreNum(s.board_score)}</td>
                    <ReviewScoreCells
                      r={sc && sc.scored >= 0 ? sc : null}
                      pending={
                        sc && sc.scored >= 0 ? undefined : cellsPending ? "Scoring…" : "—"
                      }
                      onOpen={(row, kind) => setScoreDrawer({ row, kind })}
                    />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ReviewScoreDrawer drawer={scoreDrawer} onClose={closeScoreDrawer} />
    </div>
  );
}

const PORTFOLIO_RATINGS = ["Excellent", "Good", "Average"] as const;
type PortfolioRating = (typeof PORTFOLIO_RATINGS)[number];
const PORTFOLIO_RATING_RANK: Record<PortfolioRating, number> = {
  Excellent: 0,
  Good: 1,
  Average: 2,
};

/** Top Scan hits that landed Excellent / Good / Average. */
function PortfolioHits({
  topHighRows,
  board,
  minN,
  minMcap,
  maxMcap,
  scoresRefresh = 0,
  scanRunning = false,
  sortMode = "portfolio",
}: {
  topHighRows: {
    sector: string;
    industry: string;
    avg_ret_1y: number;
    n: number;
  }[];
  board: MicrocapBoardFilter;
  minN: number;
  minMcap: number;
  maxMcap: number;
  scoresRefresh?: number;
  scanRunning?: boolean;
  /** portfolio = rating/total; gov = Larger Cos → Ext Dir Share → Board */
  sortMode?: "portfolio" | "gov";
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stocks, setStocks] = useState<MicrocapStockRow[]>([]);
  const [scores, setScores] = useState<Record<string, ReviewScoreRow>>({});
  const [scorePoll, setScorePoll] = useState(0);
  const [ratingFilter, setRatingFilter] = useState<"all" | PortfolioRating>("all");
  const [scoreDrawer, setScoreDrawer] = useState<{ row: ReviewScoreRow; kind: ReviewDrawerKind } | null>(null);
  const closeScoreDrawer = useCallback(() => setScoreDrawer(null), []);

  const leafKey = useMemo(
    () => topHighRows.map((r) => `${r.sector}::${r.industry}`).join("|"),
    [topHighRows],
  );

  useEffect(() => {
    if (!topHighRows.length) {
      setStocks([]);
      setScores({});
      setLoading(false);
      setError(null);
      return;
    }
    let live = true;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const lists = await Promise.all(
          topHighRows.map(async (r) => {
            const sp = new URLSearchParams({
              view: "stocks",
              sector: r.sector,
              industry: r.industry,
              board,
              minN: String(minN),
              minMcap: String(minMcap),
              maxMcap: String(maxMcap),
            });
            const j = (await fetch(`/api/microcap?${sp}`, { cache: "no-store" }).then((res) =>
              res.json(),
            )) as StocksData;
            return j.ok ? j.stocks : [];
          }),
        );
        if (!live) return;
        const byTicker = new Map<string, MicrocapStockRow>();
        for (const row of lists.flat()) {
          const t = row.ticker.toUpperCase();
          if (!byTicker.has(t)) byTicker.set(t, { ...row, ticker: t });
        }
        const all = [...byTicker.values()];
        setStocks(all);
        if (!all.length) {
          setScores({});
          return;
        }
        const tickers = all.map((s) => s.ticker);
        const j = (await fetch("/api/watchlist/scores", {
          method: "POST",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tickers, all: tickers }),
        }).then((res) => res.json())) as {
          ok?: boolean;
          scores?: Record<string, ReviewScoreRow>;
          error?: string;
        };
        if (!live) return;
        if (!j.ok) {
          setError(j.error || "Could not load scores");
          return;
        }
        setScores(j.scores ?? {});
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [leafKey, board, minN, minMcap, maxMcap, scorePoll, scoresRefresh, topHighRows]);

  useEffect(() => {
    if (!scanRunning) return;
    const t = window.setTimeout(() => setScorePoll((n) => n + 1), 8_000);
    return () => window.clearTimeout(t);
  }, [scanRunning, scorePoll, scoresRefresh]);

  const hits = useMemo(() => {
    const rows = stocks
      .map((s) => {
        const sc = scores[s.ticker.toUpperCase()];
        if (!sc || sc.scored < 0) return null;
        if (!PORTFOLIO_RATINGS.includes(sc.rating as PortfolioRating)) return null;
        return { stock: s, score: sc, rating: sc.rating as PortfolioRating, govRank: 0 };
      })
      .filter(
        (
          x,
        ): x is {
          stock: MicrocapStockRow;
          score: ReviewScoreRow;
          rating: PortfolioRating;
          govRank: number;
        } => !!x,
      );
    if (sortMode === "gov") {
      rows.sort(
        (a, b) =>
          b.stock.larger_connected_companies - a.stock.larger_connected_companies ||
          (b.stock.external_share_pct ?? -1) - (a.stock.external_share_pct ?? -1) ||
          (b.stock.board_score ?? -1) - (a.stock.board_score ?? -1) ||
          PORTFOLIO_RATING_RANK[a.rating] - PORTFOLIO_RATING_RANK[b.rating] ||
          b.score.total - a.score.total ||
          a.stock.name.localeCompare(b.stock.name),
      );
    } else {
      rows.sort(
        (a, b) =>
          PORTFOLIO_RATING_RANK[a.rating] - PORTFOLIO_RATING_RANK[b.rating] ||
          b.score.total - a.score.total ||
          a.stock.name.localeCompare(b.stock.name),
      );
    }
    return rows.map((row, i) => ({ ...row, govRank: i + 1 }));
  }, [stocks, scores, sortMode]);

  const counts = useMemo(() => {
    const m: Record<PortfolioRating, number> = { Excellent: 0, Good: 0, Average: 0 };
    for (const h of hits) m[h.rating] += 1;
    return m;
  }, [hits]);

  const shown = useMemo(() => {
    const rows =
      ratingFilter === "all" ? hits : hits.filter((h) => h.rating === ratingFilter);
    // Keep list order for the active filter; renumber when a rating pill is on.
    if (ratingFilter === "all" || sortMode !== "gov") return rows;
    return rows.map((row, i) => ({ ...row, govRank: i + 1 }));
  }, [hits, ratingFilter, sortMode]);

  return (
    <div className="vx-card vx-table-card mcs-stocks mcs-portfolio napkin-vx">
      <div className="vx-table-head">
        <span className="vx-label vx-label--title">
          {sortMode === "gov" ? "Gov rank" : "Portfolio"}
          <span className="vx-hint">
            {" "}
            ·{" "}
            {sortMode === "gov"
              ? "Same Top Scan hits, ordered by Larger Cos → Ext Dir Share → Board"
              : "Excellent / Good / Average from Top Scan"}
            {hits.length ? ` · ${hits.length.toLocaleString("en-IN")}` : ""}
          </span>
        </span>
        <div className="mcs-seg mcs-portfolio-filter" role="group" aria-label="Rating filter">
          {(
            [
              ["all", "All", hits.length],
              ["Excellent", "Excellent", counts.Excellent],
              ["Good", "Good", counts.Good],
              ["Average", "Average", counts.Average],
            ] as const
          ).map(([id, label, n]) => (
            <button
              key={id}
              type="button"
              className={ratingFilter === id ? "on" : ""}
              aria-pressed={ratingFilter === id}
              onClick={() => setRatingFilter(id)}
            >
              {label}
              {n > 0 ? <em>{n}</em> : null}
            </button>
          ))}
        </div>
      </div>
      {loading ? (
        <p className="vx-empty">Loading Top Scan scores…</p>
      ) : error ? (
        <p className="vx-empty vx-msg--err">{error}</p>
      ) : !topHighRows.length ? (
        <p className="vx-empty">No Top High leaves in this band.</p>
      ) : !hits.length ? (
        <p className="vx-empty">
          {scanRunning
            ? "Scan running — Excellent / Good / Average will show here as scores land."
            : "No Excellent / Good / Average yet. Run Scan on Top first."}
        </p>
      ) : !shown.length ? (
        <p className="vx-empty">No names in this rating.</p>
      ) : (
        <div className="mcs-fit-scroll">
          <table className="vx-table mcs-score-table mcs-fit-table">
            <thead>
              <tr>
                {sortMode === "gov" ? (
                  <th className="num" title="Governance rank in this list">
                    #
                  </th>
                ) : null}
                <th>Company</th>
                <th>Industry</th>
                <th className="num">Mcap</th>
                <th className="num">12M</th>
                {sortMode === "gov" ? (
                  <>
                    <th className="num" title="Connected listed companies with larger market cap">
                      Larger Cos
                    </th>
                    <th className="num" title="Share of directors also seated on other listed boards">
                      Ext %
                    </th>
                    <th className="num" title="Governance Map board score">
                      Board
                    </th>
                  </>
                ) : null}
                {PORTFOLIO_SCORE_HEADERS.map((h) => (
                  <th key={h.label} className={h.num ? "num" : undefined} title={h.title}>
                    {h.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map(({ stock: s, score: sc, govRank }) => (
                <tr key={s.ticker}>
                  {sortMode === "gov" ? <td className="num mcs-gov-rank">{govRank}</td> : null}
                  <td className="mcs-co-cell">
                    <a className="vx-co" href={napkinUrl(s.ticker)} target="_blank" rel="noopener noreferrer">
                      {s.name}
                    </a>
                    <span className="vx-sub">
                      {s.ticker}
                      {s.market && s.market !== "NSE" ? <em>{s.market}</em> : null}
                      <ReviewPlusButton ticker={s.ticker} />
                      <a className="np-chip" href={napkinUrl(s.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                        NP
                      </a>
                      <a className="np-chip" href={tradingviewUrl(s.ticker, s.market)} target="_blank" rel="noopener noreferrer" title="Open in TradingView">
                        TV
                      </a>
                    </span>
                  </td>
                  <IndustryCell sector={s.sector} industry={s.industry} />
                  <td className="num">{cr(s.mcap_cr)}</td>
                  <td className="num">
                    <Ret n={s.ret_1y} />
                  </td>
                  {sortMode === "gov" ? (
                    <>
                      <td className="num">{s.larger_connected_companies}</td>
                      <td className="num">{sharePct(s.external_share_pct)}</td>
                      <td className="num">{scoreNum(s.board_score)}</td>
                    </>
                  ) : null}
                  <ReviewScoreCells r={sc} onOpen={(row, kind) => setScoreDrawer({ row, kind })} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ReviewScoreDrawer drawer={scoreDrawer} onClose={closeScoreDrawer} />
    </div>
  );
}

/** Micro Monopolies — Screener.in sectors with High / Low leaf by equal-weight 12M. */
export function MicrocapSectorsPanel() {
  const [board, setBoard] = useState<MicrocapBoardFilter>("all");
  const [minN, setMinN] = useState(2);
  const [minCap, setMinCap] = useState("");
  const [maxCap, setMaxCap] = useState(DEFAULT_MAX_CAP);
  /** Band actually sent to the API — committed on blur / Enter / idle debounce. */
  const [minMcapClamped, setMinMcapClamped] = useState(0);
  const [maxMcap, setMaxMcap] = useState(1000);
  const [data, setData] = useState<Data | null>(null);
  const [boardLoading, setBoardLoading] = useState(true);
  const [sel, setSel] = useState<Sel | null>(null);
  const [limit, setLimit] = useState(7);
  /** Board · Top High leaves · Portfolio / Gov rank = Excellent/Good/Average after Scan. */
  const [panelTab, setPanelTab] = useState<"board" | "top" | "portfolio" | "gov">("top");
  const [missingDivN, setMissingDivN] = useState<number | null>(null);
  const [fillingDiv, setFillingDiv] = useState(false);
  const [fillDivMsg, setFillDivMsg] = useState<string | null>(null);
  const [divFillDone, setDivFillDone] = useState(false);
  const [topScanning, setTopScanning] = useState(false);
  const [topScanTickers, setTopScanTickers] = useState<string[]>([]);
  const [topScanMeta, setTopScanMeta] = useState<{
    total: number;
    scored: number;
    missing: number;
    job: { running: boolean; total: number; done: number; failed: number } | null;
    paused: string | null;
  } | null>(null);
  const [topScanPoll, setTopScanPoll] = useState(0);
  const [scoresRefresh, setScoresRefresh] = useState(0);

  const commitCaps = useCallback(() => {
    const max = Math.max(1, parseCap(maxCap, 1000));
    const min = Math.min(parseCap(minCap, 0), max);
    setMaxMcap((prev) => (prev === max ? prev : max));
    setMinMcapClamped((prev) => (prev === min ? prev : min));
  }, [minCap, maxCap]);

  // Idle commit after typing stops (paste / tab-away without blur on some browsers).
  useEffect(() => {
    const id = window.setTimeout(commitCaps, 700);
    return () => window.clearTimeout(id);
  }, [commitCaps]);

  const refreshMissingDiv = useCallback(() => {
    void fetch(
      `/api/microcap?view=missing-div&board=${board}&minMcap=${minMcapClamped}&maxMcap=${maxMcap}`,
      { cache: "no-store" },
    )
      .then((r) => r.json())
      .then((j: { ok?: boolean; missing?: unknown[] }) => {
        if (j?.ok && Array.isArray(j.missing)) setMissingDivN(j.missing.length);
      })
      .catch(() => {
        /* ignore */
      });
  }, [board, minMcapClamped, maxMcap]);

  useEffect(() => {
    let live = true;
    setBoardLoading(true);
    // Keep the previous board painted until the new band lands (no blank flash).
    // Do not clear sel / collapse "Show all" here — remapped after data lands.
    void fetch(
      `/api/microcap?view=sectors&board=${board}&minN=${minN}&minMcap=${minMcapClamped}&maxMcap=${maxMcap}`,
      { cache: "no-store" },
    )
      .then((r) => r.json())
      .then((j: Data) => {
        if (!live) return;
        setData(j);
        setBoardLoading(false);
      })
      .catch((e) => {
        if (!live) return;
        setData({ ok: false, error: String(e) });
        setBoardLoading(false);
      });
    return () => {
      live = false;
    };
  }, [board, minN, minMcapClamped, maxMcap]);

  useEffect(() => {
    setDivFillDone(false);
    setFillDivMsg(null);
    refreshMissingDiv();
  }, [refreshMissingDiv]);

  useEffect(() => {
    setSel(null);
  }, [panelTab]);

  /** Drop / remap open pocket when minN · band · board folds it away. */
  useEffect(() => {
    if (!data?.ok) return;
    setSel((cur) => {
      if (!cur) return cur;
      const sec = data.sectors.find((s) => s.sector === cur.sector);
      if (!sec) return null;
      if (cur.industry == null) return cur;
      if (sec.industries.some((i) => i.industry === cur.industry)) return cur;
      // Named leaf folded into residual Other — follow the names there.
      if (cur.industry !== "Other" && sec.industries.some((i) => i.industry === "Other")) {
        return { ...cur, industry: "Other" };
      }
      return null;
    });
  }, [data]);

  const fillAllMissingDiv = async () => {
    if (fillingDiv) return;
    setFillingDiv(true);
    setFillDivMsg("Finding names missing div yield…");
    let filled = 0;
    let tried = 0;
    let failed = 0;
    let still = 0;
    const BATCH = 12;
    const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

    type FillJson = {
      ok?: boolean;
      error?: string;
      tried?: number;
      filled?: number;
      failed?: number;
      still_missing?: number;
    };

    const postTickers = async (
      tickers: Array<{ ticker: string; name: string }>,
    ): Promise<FillJson> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          const res = await fetch("/api/microcap", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "fill-div",
              board,
              minMcap: minMcapClamped,
              maxMcap,
              tickers,
            }),
          });
          const j = (await res.json()) as FillJson;
          if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
          return j;
        } catch (e) {
          lastErr = e;
          const msg = e instanceof Error ? e.message : String(e);
          const transient =
            msg === "Failed to fetch" ||
            msg.includes("NetworkError") ||
            /fetch/i.test(msg);
          if (!transient || attempt === 3) break;
          setFillDivMsg(`Network hiccup — retrying batch (${attempt + 1}/3)…`);
          await sleep(800 * (attempt + 1));
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    };

    try {
      const listRes = await fetch(
        `/api/microcap?view=missing-div&board=${board}&minMcap=${minMcapClamped}&maxMcap=${maxMcap}`,
        { cache: "no-store" },
      );
      const listJ = (await listRes.json()) as {
        ok?: boolean;
        error?: string;
        missing?: Array<{ ticker: string; name: string }>;
      };
      if (!listRes.ok || listJ.ok === false) throw new Error(listJ.error || `HTTP ${listRes.status}`);
      const queue = Array.isArray(listJ.missing) ? listJ.missing : [];
      setMissingDivN(queue.length);
      if (!queue.length) {
        setFillDivMsg("Nothing missing");
        setDivFillDone(true);
        return;
      }

      for (let i = 0; i < queue.length; i += BATCH) {
        const chunk = queue.slice(i, i + BATCH);
        const left = queue.length - i;
        setFillDivMsg(
          `Pulling div yields… ${tried ? `${tried} tried · ${filled} filled` : "starting"}` +
            ` · ${left.toLocaleString("en-IN")} left`,
        );
        const j = await postTickers(chunk);
        tried += j.tried ?? 0;
        filled += j.filled ?? 0;
        failed += j.failed ?? 0;
        still += j.still_missing ?? 0;
        setMissingDivN(Math.max(0, queue.length - (i + chunk.length)));
        await sleep(100);
      }

      setMissingDivN(0);
      setFillDivMsg(
        `Done · filled ${filled} of ${tried}` +
          (still ? ` · ${still} have no yield on Tickertape` : "") +
          (failed ? ` · ${failed} failed` : ""),
      );
      setDivFillDone(true);
      window.dispatchEvent(new Event("mcs-div-filled"));
      refreshMissingDiv();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setFillDivMsg(
        msg === "Failed to fetch"
          ? `Paused after network drop · ${tried} done — click Fill to continue`
          : msg,
      );
      refreshMissingDiv();
    } finally {
      setFillingDiv(false);
    }
  };

  const pick = (next: Sel) => {
    setSel((cur) => (sameSel(cur, next) ? null : next));
  };

  useEffect(() => {
    if (!sel) return;
    const t = window.setTimeout(() => {
      document.getElementById("mcs-stocks")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
    return () => window.clearTimeout(t);
  }, [sel]);

  const sectors = useMemo(() => {
    if (!data?.ok) return [];
    return data.sectors;
  }, [data]);

  /** Top tab: positive sectors (API rank) → each sector’s High industry. */
  const topHighRows = useMemo(() => {
    const rows: {
      sector: string;
      sector_ret: number;
      industry: string;
      avg_ret_1y: number;
      n: number;
    }[] = [];
    for (const s of sectors) {
      if (s.avg_ret_1y <= 0) continue;
      const h = pickHigh(s);
      if (!h) continue;
      rows.push({
        sector: s.sector,
        sector_ret: s.avg_ret_1y,
        industry: h.industry,
        avg_ret_1y: h.avg_ret_1y,
        n: h.n,
      });
    }
    return rows;
  }, [sectors]);

  const boardSectors = sectors;
  const shownBoard = boardSectors.slice(0, limit);
  const mcapHint =
    minMcapClamped > 0
      ? `₹${minMcapClamped.toLocaleString("en-IN")}–${maxMcap.toLocaleString("en-IN")} Cr`
      : `≤ ₹${maxMcap.toLocaleString("en-IN")} Cr`;

  const refreshTopScanMeta = useCallback(async (tickers: string[], queue: boolean) => {
    if (!tickers.length) return;
    try {
      const j = (await fetch("/api/watchlist/scores", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tickers, all: tickers, ...(queue ? { score: true } : {}) }),
      }).then((res) => res.json())) as {
        ok?: boolean;
        missing?: number;
        scored?: number;
        total?: number;
        job?: { running: boolean; total: number; done: number; failed: number } | null;
        screener_paused_until?: string | null;
        error?: string;
      };
      if (!j.ok) return;
      setTopScanMeta({
        total: j.total ?? tickers.length,
        scored: j.scored ?? 0,
        missing: j.missing ?? 0,
        job: j.job ?? null,
        paused: j.screener_paused_until ?? null,
      });
      if (queue) setScoresRefresh((n) => n + 1);
    } catch {
      /* ignore poll errors */
    }
  }, []);

  const scanAllTop = useCallback(async () => {
    if (!topHighRows.length || topScanning) return;
    setTopScanning(true);
    setTopScanMeta(null);
    try {
      const lists = await Promise.all(
        topHighRows.map(async (r) => {
          const sp = new URLSearchParams({
            view: "stocks",
            sector: r.sector,
            industry: r.industry,
            board,
            minN: String(minN),
            minMcap: String(minMcapClamped),
            maxMcap: String(maxMcap),
          });
          const j = (await fetch(`/api/microcap?${sp}`, { cache: "no-store" }).then((res) =>
            res.json(),
          )) as StocksData;
          return j.ok ? j.stocks.map((s) => s.ticker.toUpperCase()) : [];
        }),
      );
      const all = [...new Set(lists.flat())];
      if (!all.length) {
        setTopScanMeta({
          total: 0,
          scored: 0,
          missing: 0,
          job: null,
          paused: null,
        });
        return;
      }
      setTopScanTickers(all);
      await refreshTopScanMeta(all, true);
    } finally {
      setTopScanning(false);
    }
  }, [topHighRows, topScanning, board, minN, minMcapClamped, maxMcap, refreshTopScanMeta]);

  const topScanRunning = !!topScanMeta?.job?.running;
  useEffect(() => {
    if ((panelTab !== "top" && panelTab !== "portfolio" && panelTab !== "gov") || !topScanTickers.length) return;
    if (!topScanRunning && !(topScanMeta && topScanMeta.missing > 0 && topScanMeta.paused)) return;
    const t = window.setTimeout(() => setTopScanPoll((n) => n + 1), topScanRunning ? 8_000 : 30_000);
    return () => window.clearTimeout(t);
  }, [panelTab, topScanTickers, topScanRunning, topScanMeta, topScanPoll]);

  useEffect(() => {
    if ((panelTab !== "top" && panelTab !== "portfolio" && panelTab !== "gov") || !topScanTickers.length || topScanPoll === 0) return;
    void refreshTopScanMeta(topScanTickers, false);
  }, [topScanPoll, panelTab, topScanTickers, refreshTopScanMeta]);

  const topFillTotal = topScanMeta?.total ?? topScanTickers.length;
  const topFillScored = topScanMeta?.scored ?? 0;
  const topFillLeft = topScanMeta?.missing ?? Math.max(0, topFillTotal - topFillScored);
  const topFillPct = topFillTotal > 0 ? Math.round((topFillScored / topFillTotal) * 100) : 0;
  const topFillEtaMin = Math.max(1, Math.round(topFillLeft / 2));
  const topFillNote = !topScanMeta
    ? topScanning
      ? "Collecting Top High names…"
      : null
    : topFillTotal === 0
      ? "No names to scan in Top"
      : topFillLeft === 0
        ? "All metrics filled"
        : topScanMeta.paused
          ? `Screener paused until ${new Date(topScanMeta.paused).toLocaleTimeString("en-IN", {
              hour: "2-digit",
              minute: "2-digit",
            })}`
          : topScanRunning
            ? `${topFillLeft.toLocaleString("en-IN")} left · ~2/min (~${topFillLeft >= 120 ? `${Math.round(topFillLeft / 120)} h` : `${topFillEtaMin} min`})`
            : `${topFillLeft.toLocaleString("en-IN")} not scored yet`;

  return (
    <section className="vx mcs">
      <header className="vx-head mcs-head">
        <div>
          <span className="vx-eyebrow">Screener.in · equal-weight 12M · {mcapHint}</span>
          <h2 className="vx-title mcs-title">
            Micro <span>Monopolies</span>
          </h2>
          <p className="vx-hint mcs-lede">
            {panelTab === "top"
              ? "High leaf of each positive sector, ordered by sector 12M. Scan scores all Top names; click a row for the list."
              : panelTab === "portfolio"
                ? "Excellent, Good, and Average names from Top Scan — sorted by rating, then total score."
                : panelTab === "gov"
                  ? "Same Top Scan portfolio, ordered by Larger Cos → Ext Dir Share → Board."
                  : "One rail per sector — 12M, High / Low, then every leaf. Click any name for the list."}
          </p>
        </div>
      </header>

      <div className="mcs-toolbar">
        <label className="vx-field">
          <span className="vx-label">View</span>
          <div className="mcs-seg" role="group" aria-label="Board, Top, Portfolio, or Gov rank">
            {(
              [
                ["board", "Board"],
                ["top", "Top"],
                ["portfolio", "Portfolio"],
                ["gov", "Gov rank"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={panelTab === id ? "on" : ""}
                aria-pressed={panelTab === id}
                onClick={() => setPanelTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </label>
        <label className="vx-field">
          <span className="vx-label">Exchange</span>
          <div className="mcs-seg" role="group" aria-label="Exchange board">
            {(
              [
                ["all", "All"],
                ["main", "Main board"],
                ["sme", "SME"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={board === id ? "on" : ""}
                aria-pressed={board === id}
                onClick={() => setBoard(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </label>
        <label className="vx-field vx-field--inline">
          <span className="vx-label">Min market cap</span>
          <input
            inputMode="numeric"
            value={minCap}
            onChange={(e) => setMinCap(e.target.value.replace(/[^\d.]/g, ""))}
            onBlur={commitCaps}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitCaps();
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder="₹ Cr"
            aria-label="Minimum market cap in crore"
            title="Applies on Enter or when you leave the field"
          />
        </label>
        <label className="vx-field vx-field--inline">
          <span className="vx-label">Max market cap</span>
          <input
            inputMode="numeric"
            value={maxCap}
            onChange={(e) => setMaxCap(e.target.value.replace(/[^\d.]/g, ""))}
            onBlur={commitCaps}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitCaps();
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder="₹ Cr"
            aria-label="Maximum market cap in crore"
            title="Applies on Enter or when you leave the field"
          />
        </label>
        <label className="vx-field vx-field--inline" title="Industry needs this many names before High / Low / list">
          <span className="vx-label">Min companies</span>
          <select value={minN} onChange={(e) => setMinN(Number(e.target.value))} aria-label="Minimum companies">
            {MIN_N_OPTS.map((n) => (
              <option key={n} value={n}>
                {n}+
              </option>
            ))}
          </select>
        </label>
        {panelTab === "top" ? (
          <button
            type="button"
            className="vx-btn vx-btn--scan"
            disabled={topScanning || !topHighRows.length || boardLoading}
            onClick={() => void scanAllTop()}
            title="Score every company in Top High leaves (portfolio metrics)"
          >
            {topScanning ? "Scanning…" : "Scan"}
          </button>
        ) : null}
        {missingDivN != null && missingDivN > 0 && !divFillDone ? (
          <button
            type="button"
            className="vx-btn"
            disabled={fillingDiv}
            onClick={() => void fillAllMissingDiv()}
            title="Pull Tickertape dividend yield for every name on this board still missing it"
          >
            {fillingDiv ? "Filling div yields…" : `Fill ${missingDivN.toLocaleString("en-IN")} missing div yields`}
          </button>
        ) : null}
        <span className="vx-hint mcs-meta">
          Sector / leaf avg = equal-weight raw 12M · High / Low = named leaves
          {data?.ok ? ` · ${mcapHint} · ${data.stocks_with_return.toLocaleString("en-IN")} names` : ""}
          {boardLoading ? (data ? " · updating…" : " · computing…") : ""}
          {fillDivMsg ? ` · ${fillDivMsg}` : ""}
        </span>
      </div>

      {(panelTab === "top" || panelTab === "portfolio" || panelTab === "gov") && (topScanMeta || topScanning) ? (
        <div className="mcs-score-progress mcs-score-progress--toolbar" role="status" aria-label="Top Scan progress">
          <div className="mcs-score-progress-head">
            <span>
              <b>Metrics fill</b>{" "}
              {topFillTotal > 0
                ? `${topFillScored.toLocaleString("en-IN")} of ${topFillTotal.toLocaleString("en-IN")}`
                : "—"}
              {topFillTotal > 0 ? (
                <em className="mcs-score-progress-pct"> · {topFillPct}%</em>
              ) : null}
            </span>
            <span className="mcs-score-progress-note">{topFillNote}</span>
          </div>
          <div
            className={`mcs-score-bar${topScanRunning || topScanning ? " mcs-score-bar--run" : ""}${topFillLeft === 0 && topFillTotal > 0 ? " mcs-score-bar--done" : ""}`}
            aria-valuenow={topFillPct}
            aria-valuemin={0}
            aria-valuemax={100}
            role="progressbar"
            aria-label={`Metrics filled ${topFillPct}%`}
          >
            <span style={{ width: `${topFillPct}%` }} />
          </div>
        </div>
      ) : null}

      {!data ? (
        <div className="vx-card vx-empty">Computing 12-month returns…</div>
      ) : !data.ok ? (
        <div className="vx-card vx-empty vx-msg--err">Could not load: {data.error}</div>
      ) : panelTab === "portfolio" || panelTab === "gov" ? (
        <PortfolioHits
          topHighRows={topHighRows}
          board={board}
          minN={minN}
          minMcap={minMcapClamped}
          maxMcap={maxMcap}
          scoresRefresh={scoresRefresh}
          scanRunning={topScanRunning || topScanning}
          sortMode={panelTab === "gov" ? "gov" : "portfolio"}
        />
      ) : panelTab === "top" ? (
        !topHighRows.length ? (
          <div className="vx-card vx-empty">No positive sectors with a High industry in this band.</div>
        ) : (
          <>
            <div className={`mcs-top${boardLoading ? " is-updating" : ""}`} aria-label="Top High industries by sector 12M">
              <div className="mcs-top-head">
                <span>Rank</span>
                <span>High leaf · sector</span>
                <span>12M</span>
                <span>n</span>
              </div>
              <ol className="mcs-top-list">
                {topHighRows.map((r, i) => {
                  const next: Sel = {
                    sector: r.sector,
                    industry: r.industry,
                    side: "top",
                  };
                  const on = sameSel(sel, next);
                  return (
                    <li key={`${r.sector}::${r.industry}`}>
                      <button
                        type="button"
                        className={`mcs-top-row${on ? " on" : ""}`}
                        onClick={() => pick(next)}
                        title={`${r.industry} · High in ${r.sector} · ${pct(r.avg_ret_1y)} · sector ${pct(r.sector_ret)}`}
                      >
                        <span className="mcs-top-rank">{i + 1}</span>
                        <span className="mcs-top-main">
                          <strong title={r.industry}>{r.industry}</strong>
                          <em>{r.sector}</em>
                        </span>
                        <span className="mcs-top-pct">{pct(r.avg_ret_1y)}</span>
                        <span className="mcs-top-n">{r.n}</span>
                      </button>
                      {on ? (
                        <StocksBelow
                          sel={sel!}
                          board={board}
                          minN={minN}
                          minMcap={minMcapClamped}
                          maxMcap={maxMcap}
                          from="top"
                          onClose={() => setSel(null)}
                          scoresRefresh={scoresRefresh}
                          scanRunning={topScanRunning || topScanning}
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </div>
          </>
        )
      ) : !boardSectors.length ? (
        <div className="vx-card vx-empty">No sectors match.</div>
      ) : (
        <>
          <div className={`mcs-rails${boardLoading ? " is-updating" : ""}`} role="list" aria-label="Sector rails">
            {shownBoard.map((s) => (
              <div key={s.sector} role="listitem" className="mcs-rail-block">
                <SectorRail s={s} sel={sel} onPick={pick} />
                {sel && sel.sector === s.sector ? (
                  <StocksBelow
                    sel={sel}
                    board={board}
                    minN={minN}
                    minMcap={minMcapClamped}
                    maxMcap={maxMcap}
                    from="board"
                    onClose={() => setSel(null)}
                  />
                ) : null}
              </div>
            ))}
          </div>
          {sectors.length > limit ? (
            <button type="button" className="vx-btn mcs-more" onClick={() => setLimit(sectors.length)}>
              Show all {sectors.length} sectors
            </button>
          ) : limit > 7 && sectors.length > 7 ? (
            <button type="button" className="link-btn mcs-more" onClick={() => setLimit(7)}>
              Show top 7
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}
