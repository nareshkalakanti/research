"use client";

import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { MultiPick, Seg } from "@/components/FilterBar";
import { PortfolioPanel } from "@/components/PortfolioPanel";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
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

const BOARD_OPTS: Array<{ id: MicrocapBoardFilter; label: string }> = [
  { id: "Main", label: "Main" },
  { id: "SME", label: "SME" },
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

/** Why a board has no company to show, from the main exclusion reason. */
function emptyReason(d: MicrocapSectorBoard): string {
  const counts = new Map<string, number>();
  for (const e of d.excluded) counts.set(e.reason, (counts.get(e.reason) ?? 0) + 1);
  // Missing sectors are always there; they explain an empty board only on their own.
  const main = [...counts].filter(([r]) => r !== "no_sector").sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!d.as_of) return "No prices stored for this board yet — press Update prices.";
  if (main === "unchecked")
    return d.exchange_gap
      ? `Exchange prices are missing for ${d.exchange_gap}, so returns can’t be checked — press Update prices.`
      : "Exchange prices not downloaded — press Update prices.";
  if (main === "no_prices") return "No stored prices for these companies — press Update prices.";
  if (main === "end_stale") return "Stored prices are out of date — press Update prices.";
  if (main) return "No company in this band has a usable 12-month return (price history or exchange checks).";
  return counts.size ? "No company in this band has a StockScans sector." : "No companies in this market-cap band.";
}

/** Sectors as a plain table; a sector row opens its industries, an industry row its companies. */
function SectorTable({
  sectors,
  sel,
  onPick,
  list,
}: {
  sectors: MicrocapSectorReturn[];
  sel: Sel | null;
  onPick: (next: Sel) => void;
  /** Company list for the current selection. */
  list: ReactNode;
}) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (sector: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(sector)) next.add(sector);
      return next;
    });
  const pickIndustry = (sector: string, industry: string, side: RankSide) => {
    setOpen((cur) => new Set(cur).add(sector));
    onPick({ sector, industry, side });
  };
  const pole = (sector: string, i: MicrocapSectorReturn["high"], side: RankSide) =>
    i ? (
      <button type="button" className="mcs-tbl-link" onClick={() => pickIndustry(sector, i.industry, side)}>
        <span>{i.industry}</span> <Ret n={i.avg_ret_1y} />
      </button>
    ) : (
      "—"
    );

  return (
    <div className="vx-card vx-table-card napkin-vx">
      <div className="vx-table-head">
        <span className="vx-label vx-label--title">Sector table</span>
        <span className="vx-hint">{sectors.length} sectors</span>
      </div>
      <div className="vx-scroll">
        <table className="vx-table mcs-tbl">
          <thead>
            <tr>
              <th>Sector</th>
              <th className="num">Companies</th>
              <th className="num">12M average</th>
              <th>High industry</th>
              <th>Low industry</th>
            </tr>
          </thead>
          <tbody>
            {sectors.map((s) => {
              const isOpen = open.has(s.sector);
              const allSel: Sel = { sector: s.sector, industry: null, side: "top" };
              return (
                <Fragment key={s.sector}>
                  <tr>
                    <td>
                      <button type="button" className="mcs-tbl-sector" aria-expanded={isOpen} onClick={() => toggle(s.sector)}>
                        <span aria-hidden>{isOpen ? "▾" : "▸"}</span> {s.sector}
                      </button>
                    </td>
                    <td className="num">
                      <button
                        type="button"
                        className="mcs-tbl-link"
                        title="Show all companies in this sector"
                        onClick={() => {
                          setOpen((cur) => new Set(cur).add(s.sector));
                          onPick(allSel);
                        }}
                      >
                        {s.n.toLocaleString("en-IN")}
                      </button>
                    </td>
                    <td className="num">
                      <Ret n={s.avg_ret_1y} />
                    </td>
                    <td>{pole(s.sector, s.high, "top")}</td>
                    <td>{pole(s.sector, s.low, "bot")}</td>
                  </tr>
                  {isOpen
                    ? s.industries.map((i) => {
                        const side: RankSide = i.industry === s.low?.industry ? "bot" : "top";
                        const on = sameSel(sel, { sector: s.sector, industry: i.industry, side });
                        return (
                          <tr key={i.industry} className={`mcs-tbl-sub${on ? " on" : ""}`}>
                            <td>
                              <button type="button" className="mcs-tbl-link" aria-pressed={on} onClick={() => onPick({ sector: s.sector, industry: i.industry, side })}>
                                {i.industry}
                              </button>
                            </td>
                            <td className="num">{i.n}</td>
                            <td className="num">
                              <Ret n={i.avg_ret_1y} />
                            </td>
                            <td colSpan={2} />
                          </tr>
                        );
                      })
                    : null}
                  {isOpen && sel?.sector === s.sector ? (
                    <tr className="mcs-tbl-list">
                      <td colSpan={5}>{list}</td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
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
                      <a className="vx-co" href={tradingviewUrl(s.ticker, s.market)} target="_blank" rel="noopener noreferrer">
                        {s.name}
                      </a>
                      <span className="vx-sub">
                        {s.ticker}
                        {s.market && s.market !== "NSE" ? <em>{s.market}</em> : null}
                        <ReviewPlusButton ticker={s.ticker} />
                        <a className="np-chip" href={napkinUrl(s.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                          NP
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

/** Micro Monopolies — StockScans sectors with High / Low industry by simple-average 12M. */
export function MicrocapSectorsPanel() {
  const [board, setBoard] = useState<MicrocapBoardFilter>("Main");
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
  /** Board · Top High leaves · Portfolio = the app’s Portfolio. */
  const [panelTab, setPanelTab] = useState<"board" | "top" | "portfolio">("top");

  /** Bumped after a price update so the board reloads. */
  const [reload, setReload] = useState(0);
  const [priceStatus, setPriceStatus] = useState<{ busy: boolean; text: string }>({ busy: false, text: "" });

  const updatePrices = async () => {
    setPriceStatus({ busy: true, text: "Updating prices…" });
    let updated = 0;
    let failed = 0;
    let daysDone = 0;
    try {
      for (;;) {
        const j = (await fetch("/api/microcap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "refresh-prices", board, minMcap: minMcapClamped, maxMcap, daysDone }),
        }).then((r) => r.json())) as
          | {
              ok: true;
              phase: "exchange" | "stocks";
              tried: number;
              updated: number;
              failed: number;
              remaining: number;
              daysDone?: number;
            }
          | { ok: false; error: string };
        if (!j.ok) throw new Error(j.error);
        if (j.phase === "exchange") {
          daysDone = j.daysDone ?? 0;
          setPriceStatus({ busy: true, text: `Downloading exchange price files… ${j.remaining} days left` });
          continue;
        }
        updated += j.updated;
        failed += j.failed;
        if (!j.remaining || !j.tried) break;
        setPriceStatus({ busy: true, text: `Updating prices… ${j.remaining.toLocaleString("en-IN")} left` });
      }
      setPriceStatus({ busy: false, text: `${board}: ${updated} updated${failed ? ` · ${failed} failed` : ""}` });
    } catch (e) {
      setPriceStatus({ busy: false, text: `Price update failed: ${e instanceof Error ? e.message : String(e)}` });
    }
    setReload((n) => n + 1);
  };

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
        // Min companies hides smaller sectors and industries; averages still count every company.
        if (j.ok)
          j.sectors = j.sectors
            .filter((s) => s.n >= minN)
            .map((s) => ({ ...s, industries: s.industries.filter((i) => i.n >= minN) }));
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
  }, [board, minN, minMcapClamped, maxMcap, reload]);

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
      avg_ret_1y: number;
      n: number;
    }[] = [];
    for (const s of sectors) {
      if (s.avg_ret_1y <= 0) continue;
      const h = s.high;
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

  const mcapHint =
    minMcapClamped > 0
      ? `₹${minMcapClamped.toLocaleString("en-IN")}–${maxMcap.toLocaleString("en-IN")} Cr`
      : `≤ ₹${maxMcap.toLocaleString("en-IN")} Cr`;

  return (
    <section className="vx mcs">
      <header className="vx-head mcs-head">
        <div>
          <span className="vx-eyebrow">
            StockScans · {board} · equal-weight 12M · {mcapHint}
          </span>
          <h2 className="vx-title mcs-title">
            Micro <span>Monopolies</span>
          </h2>
          <p className="vx-hint mcs-lede">
            {panelTab === "top"
              ? "High leaf of each positive sector, ordered by sector 12M. Click a row for the list."
              : panelTab === "portfolio"
                ? "Your portfolio — the same list as the Portfolio page. Search to add a stock, ✕ to remove it."
                : "Sectors ranked by 12M average. Open a sector for its industries; click an industry for the companies."}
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
        {panelTab !== "portfolio" ? (
          <>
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
            label="Board"
            value={board}
            onChange={setBoard}
            options={BOARD_OPTS.map((e) => ({
              ...e,
              count: data?.ok ? data.board_counts?.[e.id] ?? 0 : undefined,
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
        <label className="vx-field vx-field--inline" title="Industry needs this many companies with a return before it can be High or Low">
          <span className="vx-label">Min companies</span>
          <select value={minN} onChange={(e) => setMinN(Number(e.target.value))} aria-label="Minimum companies">
            {MIN_N_OPTS.map((n) => (
              <option key={n} value={n}>
                {n}+
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="vx-btn" disabled={priceStatus.busy} onClick={() => void updatePrices()}>
          Update prices
        </button>
        <span className="vx-hint mcs-meta">
          Sector / industry = simple average of 12M returns · High / Low within each sector
          {data?.ok ? ` · ${mcapHint} · ${data.stocks_with_return.toLocaleString("en-IN")} names` : ""}
          {data?.ok
            ? data.as_of
              ? ` · prices to ${data.as_of}`
              : " · no prices stored yet — press Update prices"
            : ""}
          {priceStatus.text ? ` · ${priceStatus.text}` : ""}
          {boardLoading ? (data ? " · updating…" : " · computing…") : ""}
        </span>
          </>
        ) : null}
      </div>

      {panelTab === "portfolio" ? (
        <PortfolioPanel />
      ) : !data ? (
        <div className="vx-card vx-empty">Computing 12-month returns…</div>
      ) : !data.ok ? (
        <div className="vx-card vx-empty vx-msg--err">Could not load: {data.error}</div>
      ) : !data.stocks_with_return ? (
        <div className="vx-card vx-empty">{emptyReason(data)}</div>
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
                          <em>
                            {r.sector} · sector{" "}
                            <span className={r.sector_ret < 0 ? "down" : undefined}>{pct(r.sector_ret)}</span>
                          </em>
                        </span>
                        <span className={`mcs-top-pct${r.avg_ret_1y < 0 ? " down" : ""}`}>{pct(r.avg_ret_1y)}</span>
                        <span className="mcs-top-n">{r.n}</span>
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
      ) : !sectors.length ? (
        <div className="vx-card vx-empty">No sectors match.</div>
      ) : (
        <>
          <div className={boardLoading ? "mcs-tbl-wrap is-updating" : "mcs-tbl-wrap"}>
            <SectorTable
              sectors={sectors}
              sel={sel}
              onPick={pick}
              list={
                sel ? (
                  <StocksBelow
                    sel={sel}
                    board={board}
                    minN={minN}
                    minMcap={minMcapClamped}
                    maxMcap={maxMcap}
                    onClose={() => setSel(null)}
                  />
                ) : null
              }
            />
          </div>
        </>
      )}
    </section>
  );
}
