"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { MultiPick, Seg } from "@/components/FilterBar";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import type { ReviewScoreRow } from "@/components/ReviewScores";
import { napkinUrl, tradingviewUrl } from "@/lib/links";
import type {
  MicrocapBoardFilter,
  MicrocapSectorBoard,
  MicrocapSectorReturn,
  MicrocapStockList,
  MicrocapStockRow,
} from "@/lib/microcap-sector-returns";
import { HIGH_MIN_N } from "@/lib/microcap-high";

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

const EXCHANGE_OPTS: Array<{ id: MicrocapBoardFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "NSE", label: "NSE" },
  { id: "NSE SME", label: "NSE SME" },
  { id: "BSE", label: "BSE" },
  { id: "BSE SME", label: "BSE SME" },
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

/** Hover text: median, how many rose, and the (outlier-prone) average for reference. */
function retTitle(x: { n: number; n_up: number; med_ret_1y: number; avg_ret_1y: number }): string {
  return `Median ${pct(x.med_ret_1y)} · ${x.n_up} of ${x.n} up · average ${pct(x.avg_ret_1y)}`;
}

/** Best named industry (≥ HIGH_MIN_N names) inside a sector — never the residual Other bucket. */
function pickHigh(
  s: MicrocapSectorReturn,
): MicrocapSectorReturn["high"] {
  if (s.high && s.high.industry !== "Other") return s.high;
  const named = s.industries.filter((x) => x.industry && x.industry !== "Other" && x.n >= HIGH_MIN_N);
  if (!named.length) return null;
  return (
    [...named].sort(
      (a, b) =>
        b.med_ret_1y - a.med_ret_1y || a.industry.localeCompare(b.industry),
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
    s.low.industry !== high?.industry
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
          <span>
            {s.n.toLocaleString("en-IN")} names · {s.n_up} up
          </span>
        </button>
        <div className="mcs-rail-metric" title={retTitle(s)}>
          <b className={s.med_ret_1y >= 0 ? "up" : "down"}>{pct(s.med_ret_1y)}</b>
        </div>
      </div>

      {(showHigh || showLow) && (
        <div className="mcs-rail-poles">
          {showHigh && high ? (
            <button
              type="button"
              className={`mcs-pole high${sameSel(sel, { sector: s.sector, industry: high.industry, side: "top" }) ? " on" : ""}`}
              title={`${retTitle(high)} · click for list`}
              onClick={() => onPick({ sector: s.sector, industry: high.industry, side: "top" })}
            >
              <em>High</em>
              <strong>{high.industry}</strong>
              <Ret n={high.med_ret_1y} />
            </button>
          ) : null}
          {showLow && low ? (
            <button
              type="button"
              className={`mcs-pole low${sameSel(sel, { sector: s.sector, industry: low.industry, side: "bot" }) ? " on" : ""}`}
              title={`${retTitle(low)} · click for list`}
              onClick={() => onPick({ sector: s.sector, industry: low.industry, side: "bot" })}
            >
              <em>Low</em>
              <strong>{low.industry}</strong>
              <Ret n={low.med_ret_1y} />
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
                title={`${retTitle(i)} · click for list`}
                onClick={() => onPick({ sector: s.sector, industry: i.industry, side: "top" })}
              >
                <span className="mcs-leaf-name">{i.industry}</span>
                <span className="mcs-leaf-meta">
                  <Ret n={i.med_ret_1y} />
                  <small>
                    {i.n_up}/{i.n}
                  </small>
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
  onClose,
}: {
  sel: Sel;
  board: MicrocapBoardFilter;
  minN: number;
  minMcap: number;
  maxMcap: number;
  onClose: () => void;
}) {
  const [data, setData] = useState<StocksData | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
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
  }, [sel.sector, sel.industry, sel.side, board, minN, minMcap, maxMcap]);

  const title =
    sel.industry == null
      ? sel.sector
      : sel.industry === "Other"
        ? `${sel.sector} · Other`
        : `${sel.industry} · ${sel.sector}`;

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
              </tr>
            </thead>
            <tbody>
              {data.stocks.map((s: MicrocapStockRow) => {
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
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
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

/** Top names with a saved Excellent / Good / Average score. */
function PortfolioHits({
  topHighRows,
  board,
  minN,
  minMcap,
  maxMcap,
}: {
  topHighRows: {
    sector: string;
    industry: string;
    med_ret_1y: number;
    n: number;
  }[];
  board: MicrocapBoardFilter;
  minN: number;
  minMcap: number;
  maxMcap: number;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stocks, setStocks] = useState<MicrocapStockRow[]>([]);
  const [scores, setScores] = useState<Record<string, ReviewScoreRow>>({});
  const [ratingFilter, setRatingFilter] = useState<"all" | PortfolioRating>("all");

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
  }, [leafKey, board, minN, minMcap, maxMcap, topHighRows]);

  const hits = useMemo(() => {
    const rows = stocks
      .map((s) => {
        const sc = scores[s.ticker.toUpperCase()];
        if (!sc || sc.scored < 0) return null;
        if (!PORTFOLIO_RATINGS.includes(sc.rating as PortfolioRating)) return null;
        return { stock: s, score: sc, rating: sc.rating as PortfolioRating };
      })
      .filter(
        (
          x,
        ): x is {
          stock: MicrocapStockRow;
          score: ReviewScoreRow;
          rating: PortfolioRating;
        } => !!x,
      );
    rows.sort(
      (a, b) =>
        PORTFOLIO_RATING_RANK[a.rating] - PORTFOLIO_RATING_RANK[b.rating] ||
        b.score.total - a.score.total ||
        a.stock.name.localeCompare(b.stock.name),
    );
    return rows;
  }, [stocks, scores]);

  const counts = useMemo(() => {
    const m: Record<PortfolioRating, number> = { Excellent: 0, Good: 0, Average: 0 };
    for (const h of hits) m[h.rating] += 1;
    return m;
  }, [hits]);

  const shown = useMemo(
    () => (ratingFilter === "all" ? hits : hits.filter((h) => h.rating === ratingFilter)),
    [hits, ratingFilter],
  );

  return (
    <div className="vx-card vx-table-card mcs-stocks mcs-portfolio napkin-vx">
      <div className="vx-table-head">
        <span className="vx-label vx-label--title">
          Portfolio
          <span className="vx-hint">
            {" "}
            ·{" "}
            Excellent / Good / Average from saved scores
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
        <p className="vx-empty">Loading scores…</p>
      ) : error ? (
        <p className="vx-empty vx-msg--err">{error}</p>
      ) : !topHighRows.length ? (
        <p className="vx-empty">No Top High leaves in this band.</p>
      ) : !hits.length ? (
        <p className="vx-empty">
          No Excellent / Good / Average scores yet for these names.
        </p>
      ) : !shown.length ? (
        <p className="vx-empty">No names in this rating.</p>
      ) : (
        <div className="mcs-fit-scroll">
          <table className="vx-table mcs-score-table mcs-fit-table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Industry</th>
                <th className="num">Mcap</th>
                <th className="num">12M</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ stock: s }) => (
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
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Micro Monopolies — Screener.in sectors with High / Low leaf by equal-weight 12M. */
export function MicrocapSectorsPanel() {
  const [board, setBoard] = useState<MicrocapBoardFilter>("all");
  const [industries, setIndustries] = useState<string[]>([]);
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
  /** Board · Top High leaves · Portfolio = saved Excellent/Good/Average. */
  const [panelTab, setPanelTab] = useState<"board" | "top" | "portfolio">("top");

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

  useEffect(() => {
    let live = true;
    setBoardLoading(true);
    // Keep the previous board painted until the new band lands (no blank flash).
    // Do not clear sel / collapse "Show all" here — remapped after data lands.
    void fetch(
      `/api/microcap?view=sectors&board=${encodeURIComponent(board)}&minN=${minN}&minMcap=${minMcapClamped}&maxMcap=${maxMcap}`,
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

  const industryOptions = useMemo(() => {
    if (!data?.ok) return [];
    const counts = new Map<string, number>();
    for (const s of data.sectors) {
      for (const i of s.industries) {
        if (!i.industry || i.industry === "Other") continue;
        counts.set(i.industry, (counts.get(i.industry) ?? 0) + i.n);
      }
    }
    return [...counts.entries()]
      .map(([id, count]) => ({ id, label: id, count }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [data]);

  const holdingsTarget = useMemo(() => {
    if (!data?.ok) return [] as string[];
    const allow = new Set(industryOptions.map((o) => o.id));
    return (data.holdings_industries ?? []).filter((i) => allow.has(i));
  }, [data, industryOptions]);
  const holdingsOn =
    holdingsTarget.length > 0 &&
    industries.length === holdingsTarget.length &&
    holdingsTarget.every((i) => industries.includes(i));

  const sectors = useMemo(() => {
    if (!data?.ok) return [];
    if (!industries.length) return data.sectors;
    const pick = new Set(industries);
    return data.sectors
      .map((s) => {
        const inds = s.industries.filter((i) => pick.has(i.industry));
        return {
          ...s,
          industries: inds,
          high: s.high && pick.has(s.high.industry) ? s.high : null,
          low: s.low && pick.has(s.low.industry) ? s.low : null,
        };
      })
      .filter((s) => s.industries.length > 0);
  }, [data, industries]);

  /** Top tab: positive sectors (API rank) → each sector’s High industry. */
  const topHighRows = useMemo(() => {
    const rows: {
      sector: string;
      sector_ret: number;
      industry: string;
      med_ret_1y: number;
      avg_ret_1y: number;
      n: number;
      n_up: number;
    }[] = [];
    for (const s of sectors) {
      if (s.med_ret_1y <= 0) continue;
      const h = pickHigh(s);
      if (!h) continue;
      rows.push({
        sector: s.sector,
        sector_ret: s.med_ret_1y,
        industry: h.industry,
        med_ret_1y: h.med_ret_1y,
        avg_ret_1y: h.avg_ret_1y,
        n: h.n,
        n_up: h.n_up,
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

  return (
    <section className="vx mcs">
      <header className="vx-head mcs-head">
        <div>
          <span className="vx-eyebrow">Screener.in · median 12M · {mcapHint}</span>
          <h2 className="vx-title mcs-title">
            Micro <span>Monopolies</span>
          </h2>
          <p className="vx-hint mcs-lede">
            {panelTab === "top"
              ? `Best industry (${HIGH_MIN_N}+ names) of each sector with a positive median 12M, ordered by sector median. Click a row for the list.`
              : panelTab === "portfolio"
                ? "Excellent, Good, and Average names from saved scores — sorted by rating, then total score."
                : "One rail per sector — median 12M, High / Low, then every leaf. Click any name for the list."}
          </p>
        </div>
      </header>

      <div className="mcs-toolbar">
        <label className="vx-field">
          <span className="vx-label">View</span>
          <div className="mcs-seg" role="group" aria-label="Board, Top, or Portfolio">
            {(
              [
                ["board", "Board"],
                ["top", "Top"],
                ["portfolio", "Portfolio"],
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
        <div className="mcs-filter-row">
          <MultiPick
            label="Industry"
            allLabel="All industries"
            values={industries}
            onChange={setIndustries}
            options={industryOptions}
            searchable
          />
          <button
            type="button"
            className={`fb-toggle fb-hold-ind${holdingsOn ? " on" : ""}`}
            aria-pressed={holdingsOn}
            disabled={!holdingsTarget.length}
            title={
              holdingsTarget.length
                ? holdingsOn
                  ? "Showing your holdings' industries · click to clear"
                  : `Select ${holdingsTarget.length} industries from your holdings`
                : "No holdings industries on this board"
            }
            onClick={() => setIndustries(holdingsOn ? [] : holdingsTarget)}
          >
            <span className="fb-dot" aria-hidden />
            My holdings
            {holdingsTarget.length ? <span className="fb-n">{holdingsTarget.length.toLocaleString("en-IN")}</span> : null}
          </button>
          <Seg
            label="Exchange"
            value={board}
            onChange={setBoard}
            options={EXCHANGE_OPTS.map((e) => ({
              ...e,
              count: data?.ok
                ? e.id === "all"
                  ? Object.values(data.board_counts ?? {}).reduce((x, y) => x + y, 0)
                  : data.board_counts?.[e.id] ?? 0
                : undefined,
            }))}
          />
        </div>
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
        <span className="vx-hint mcs-meta">
          Sector / leaf = median 12M · up = names with a positive 12M · High needs {HIGH_MIN_N}+ names
          {data?.ok ? ` · ${mcapHint} · ${data.stocks_with_return.toLocaleString("en-IN")} names` : ""}
          {boardLoading ? (data ? " · updating…" : " · computing…") : ""}
        </span>
      </div>

      {!data ? (
        <div className="vx-card vx-empty">Computing 12-month returns…</div>
      ) : !data.ok ? (
        <div className="vx-card vx-empty vx-msg--err">Could not load: {data.error}</div>
      ) : panelTab === "portfolio" ? (
        <PortfolioHits
          topHighRows={topHighRows}
          board={board}
          minN={minN}
          minMcap={minMcapClamped}
          maxMcap={maxMcap}
        />
      ) : panelTab === "top" ? (
        !topHighRows.length ? (
          <div className="vx-card vx-empty">No sectors with a positive median and a {HIGH_MIN_N}+ name industry in this band.</div>
        ) : (
          <>
            <div className={`mcs-top${boardLoading ? " is-updating" : ""}`} aria-label="Top High industries by sector 12M">
              <div className="mcs-top-head">
                <span>Rank</span>
                <span>High leaf · sector</span>
                <span>Median 12M</span>
                <span>Up</span>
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
                        title={`${r.industry} · High in ${r.sector} · ${retTitle(r)} · sector median ${pct(r.sector_ret)}`}
                      >
                        <span className="mcs-top-rank">{i + 1}</span>
                        <span className="mcs-top-main">
                          <strong title={r.industry}>{r.industry}</strong>
                          <em>
                            {r.sector} · sector median {pct(r.sector_ret)}
                          </em>
                        </span>
                        <span className={`mcs-top-pct${r.med_ret_1y < 0 ? " down" : ""}`}>{pct(r.med_ret_1y)}</span>
                        <span className="mcs-top-n">
                          {r.n_up}/{r.n}
                        </span>
                      </button>
                      {on ? (
                        <StocksBelow
                          sel={sel!}
                          board={board}
                          minN={minN}
                          minMcap={minMcapClamped}
                          maxMcap={maxMcap}
                          onClose={() => setSel(null)}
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
