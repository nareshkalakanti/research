"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
  const r = Math.round(n);
  // −0.4 rounds to 0: show "0%", not "-0%" / "+0%".
  return `${r > 0 ? "+" : ""}${r === 0 ? 0 : r}%`;
}

/** Industry with sector under it — same pattern as Price Action. */
function IndustryCell({ sector, industry }: { sector: string | null | undefined; industry: string | null | undefined }) {
  const label = industry || sector || "—";
  const title = [sector, industry].filter(Boolean).join(" › ") || undefined;
  return (
    <td className="mm-ind" title={title}>
      {label}
      {industry && sector && sector !== industry ? <small className="ind-sector">{sector}</small> : null}
    </td>
  );
}

const BOARD_OPTS: Array<{ id: MicrocapBoardFilter; label: string }> = [
  { id: "Main", label: "Main" },
  { id: "SME", label: "SME" },
];

/** fetch → JSON; a non-JSON error page reads as "Server returned 500", not a SyntaxError. */
async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const j = (await r.json().catch(() => null)) as T | null;
  if (j == null) throw new Error(`Server returned ${r.status}`);
  return j;
}

function cr(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`;
}

/** Share price: 2 decimals under ₹100, whole rupees above. */
function price(n: number): string {
  return n.toLocaleString("en-IN", { maximumFractionDigits: n < 100 ? 2 : 0 });
}

function parseCap(raw: string, fallback: number): number {
  const t = raw.trim();
  // Number("") === 0 in JS — treat blank as "use default", not ₹0 Cr.
  if (!t) return fallback;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function Ret({ n }: { n: number }) {
  const r = Math.round(n);
  return <span className={r > 0 ? "mm-ret up" : r < 0 ? "mm-ret down" : "mm-ret"}>{pct(n)}</span>;
}

/** Bars fill half the track at ±50%; bigger moves stay full (the number gives the size). */
const BAR_CAP = 50;

/** 12M return with a bar growing right (gain) or left (loss) from zero. */
function RetBar({ n, title }: { n: number; title?: string }) {
  const w = Math.min(Math.abs(n) / BAR_CAP, 1) * 50;
  return (
    <span className="mm-rb" title={title}>
      <span className="mm-rb-track" aria-hidden>
        {n !== 0 ? <span className={`mm-rb-fill ${n > 0 ? "up" : "down"}`} style={{ width: `${w}%` }} /> : null}
      </span>
      <Ret n={n} />
    </span>
  );
}

/** The ranking figure: median 12M return (falls back to the average when absent). */
function med(g: { ret_1y: number | null; avg_ret_1y: number }): number {
  return g.ret_1y ?? g.avg_ret_1y;
}

/** Hover text for a group: median, average and how many rose. */
function groupTitle(g: { ret_1y: number | null; avg_ret_1y: number; up_n: number; n: number }): string {
  return `Median ${pct(med(g))} · average ${pct(g.avg_ret_1y)} · ${g.up_n} of ${g.n} companies up`;
}

/** Share of companies with a 12M gain. */
function UpShare({ up, n }: { up: number; n: number }) {
  if (!n) return <span className="mm-none">—</span>;
  const share = Math.round((up / n) * 100);
  return (
    <span className="mm-up" title={`${up} of ${n} companies up over 12 months`}>
      {share}%
    </span>
  );
}

type SortDir = { key: string; desc: boolean };

/** Column heading that sorts; numbers start high-to-low, names A–Z. */
function SortTh({
  k,
  label,
  sort,
  onSort,
  num,
  title,
  textFirst,
  children,
}: {
  k: string;
  label: string;
  sort: SortDir;
  onSort: (next: SortDir) => void;
  num?: boolean;
  title?: string;
  /** Names sort A–Z first; numbers high-to-low first. */
  textFirst?: boolean;
  children?: ReactNode;
}) {
  const on = sort.key === k;
  return (
    <th className={num ? "num" : undefined} aria-sort={on ? (sort.desc ? "descending" : "ascending") : "none"} title={title}>
      <button
        type="button"
        className={`mm-sort${on ? " on" : ""}`}
        onClick={() => onSort({ key: k, desc: on ? !sort.desc : !textFirst })}
      >
        {label}
        {children}
        <span className="mm-sort-arrow" aria-hidden>
          {on ? (sort.desc ? "↓" : "↑") : "↕"}
        </span>
      </button>
    </th>
  );
}

/** Compare with nulls always last, whichever way the column sorts. */
function cmp(a: number | string | null, b: number | string | null, desc: boolean): number {
  if (a == null || b == null) return (a == null ? 1 : 0) - (b == null ? 1 : 0);
  const d = typeof a === "string" ? a.localeCompare(b as string) : a - (b as number);
  return desc ? -d : d;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={`mm-chev${open ? " open" : ""}`} viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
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
  return counts.size ? "No company in this band has a sector." : "No companies in this market-cap band.";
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
  const [sort, setSort] = useState<SortDir>({ key: "ret", desc: true });
  const rows = useMemo(() => {
    const val = (s: MicrocapSectorReturn): number | string | null =>
      sort.key === "sector"
        ? s.sector
        : sort.key === "n"
          ? s.n
          : sort.key === "up"
            ? (s.n ? s.up_n / s.n : null)
            : sort.key === "high"
              ? (s.high ? med(s.high) : null)
              : sort.key === "low"
                ? (s.low ? med(s.low) : null)
                : med(s);
    return [...sectors].sort((a, b) => cmp(val(a), val(b), sort.desc) || a.sector.localeCompare(b.sector));
  }, [sectors, sort]);
  const pole = (sector: string, i: MicrocapSectorReturn["high"], side: RankSide) =>
    i ? (
      <button
        type="button"
        className="mm-pole"
        title={`${i.industry} · ${side === "top" ? "High" : "Low"} in ${sector} · ${groupTitle(i)}`}
        onClick={() => pickIndustry(sector, i.industry, side)}
      >
        <span className="mm-pole-name">{i.industry}</span>
        <Ret n={med(i)} />
      </button>
    ) : (
      <span className="mm-none">—</span>
    );

  return (
    <div className="mm-card">
      <table className="mm-tbl mm-sectors">
        <colgroup>
          <col className="mm-c-sector" />
          <col className="mm-c-n" />
          <col className="mm-c-ret" />
          <col className="mm-c-up" />
          <col />
          <col />
        </colgroup>
        <thead>
          <tr>
            <SortTh k="sector" label="Sector" sort={sort} onSort={setSort} textFirst>
              <span className="mm-th-count">{sectors.length}</span>
            </SortTh>
            <SortTh k="n" label="Companies" sort={sort} onSort={setSort} num />
            <SortTh k="ret" label="12M median" sort={sort} onSort={setSort} title="Median 12-month return of the sector’s companies (hover a row for the average)" />
            <SortTh k="up" label="Up" sort={sort} onSort={setSort} num title="Share of companies with a 12-month gain" />
            <SortTh k="high" label="High industry" sort={sort} onSort={setSort} title="Best industry in the sector by 12M median" />
            <SortTh k="low" label="Low industry" sort={sort} onSort={setSort} title="Worst industry in the sector by 12M median" />
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const isOpen = open.has(s.sector);
            const allSel: Sel = { sector: s.sector, industry: null, side: "top" };
            const allOn = sel?.sector === s.sector && sel.industry == null;
            return (
              <Fragment key={s.sector}>
                <tr className={`mm-row${isOpen ? " open" : ""}`}>
                  <td>
                    {s.industries.length ? (
                      <button type="button" className="mm-sector" aria-expanded={isOpen} onClick={() => toggle(s.sector)}>
                        <Chevron open={isOpen} />
                        <span>{s.sector}</span>
                      </button>
                    ) : (
                      // No industry clears Min companies: nothing to expand (the count still lists every company).
                      <span className="mm-sector mm-sector--flat" title="No industry has enough companies — click the count to see them">
                        <span className="mm-chev-gap" aria-hidden />
                        <span>{s.sector}</span>
                      </span>
                    )}
                  </td>
                  <td className="num">
                    <button
                      type="button"
                      className={`mm-count${allOn ? " on" : ""}`}
                      title="Show all companies in this sector"
                      aria-pressed={allOn}
                      onClick={() => {
                        setOpen((cur) => new Set(cur).add(s.sector));
                        onPick(allSel);
                      }}
                    >
                      {s.n.toLocaleString("en-IN")}
                    </button>
                  </td>
                  <td>
                    <RetBar n={med(s)} title={groupTitle(s)} />
                  </td>
                  <td className="num">
                    <UpShare up={s.up_n} n={s.n} />
                  </td>
                  <td>{pole(s.sector, s.high, "top")}</td>
                  <td>{pole(s.sector, s.low, "bot")}</td>
                </tr>
                {isOpen
                  ? s.industries.map((i) => {
                      const side: RankSide = i.industry === s.low?.industry ? "bot" : "top";
                      // Match on sector + industry only: a High-pole pick (side "top") must still light up
                      // an industry that is also the sector's Low.
                      const on = sel?.sector === s.sector && sel.industry === i.industry;
                      const tag = i.industry === s.high?.industry ? "High" : i.industry === s.low?.industry ? "Low" : null;
                      return (
                        <tr key={i.industry} className={`mm-sub${on ? " on" : ""}`}>
                          <td>
                            <button
                              type="button"
                              className="mm-sub-name"
                              aria-pressed={on}
                              onClick={() => onPick(on && sel ? sel : { sector: s.sector, industry: i.industry, side })}
                            >
                              {i.industry}
                            </button>
                          </td>
                          <td className="num mm-muted">{i.n}</td>
                          <td>
                            <RetBar n={med(i)} title={groupTitle(i)} />
                          </td>
                          <td className="num mm-muted">
                            <UpShare up={i.up_n} n={i.n} />
                          </td>
                          <td colSpan={2}>{tag ? <span className="mm-tag">{tag}</span> : null}</td>
                        </tr>
                      );
                    })
                  : null}
                {isOpen && sel?.sector === s.sector ? (
                  <tr className="mm-list">
                    <td colSpan={6}>{list}</td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function StocksBelow({
  sel,
  board,
  minN,
  minMcap,
  maxMcap,
  industries,
  onClose,
}: {
  sel: Sel;
  board: MicrocapBoardFilter;
  minN: number;
  minMcap: number;
  maxMcap: number;
  /** Industry filter: a whole-sector list ("Show all") keeps only these. Empty = no filter. */
  industries: string[];
  onClose: () => void;
}) {
  const query = useMemo(() => {
    const sp = new URLSearchParams({
      view: "stocks",
      sector: sel.sector,
      board,
      minN: String(minN),
      minMcap: String(minMcap),
      maxMcap: String(maxMcap),
    });
    if (sel.industry != null) sp.set("industry", sel.industry);
    return sp.toString();
  }, [sel.sector, sel.industry, board, minN, minMcap, maxMcap]);
  const reqKey = `${query}&side=${sel.side}`;
  /** Result tagged with the request it answers: a stale one reads as "loading" without a reset in the effect. */
  const [loaded, setLoaded] = useState<{ key: string; data: StocksData } | null>(null);
  const loadedData = loaded?.key === reqKey ? loaded.data : null;
  // Filter on the client so changing the industry pick does not refetch the sector.
  const data = useMemo((): StocksData | null => {
    if (!loadedData?.ok || sel.industry != null || !industries.length) return loadedData;
    const keep = new Set(industries);
    return { ...loadedData, stocks: loadedData.stocks.filter((s) => s.industry != null && keep.has(s.industry)) };
  }, [loadedData, sel.industry, industries]);

  // Column sort; a new selection starts from 12M (best first, worst first for a Low pick).
  const defaultSort: SortDir = { key: "ret", desc: sel.side !== "bot" };
  const [sortFor, setSortFor] = useState<{ key: string; sort: SortDir } | null>(null);
  const sort = sortFor?.key === reqKey ? sortFor.sort : defaultSort;
  const setSort = (next: SortDir) => setSortFor({ key: reqKey, sort: next });
  const stocks = useMemo(() => {
    if (!data?.ok) return [];
    const val = (r: MicrocapStockRow): number | string | null =>
      sort.key === "company" ? r.name : sort.key === "industry" ? r.industry : sort.key === "mcap" ? r.mcap_cr : r.ret_1y;
    return [...data.stocks].sort((a, b) => cmp(val(a), val(b), sort.desc) || a.name.localeCompare(b.name));
  }, [data, sort.key, sort.desc]);

  useEffect(() => {
    let live = true;
    const key = reqKey;
    const setData = (d: StocksData) => setLoaded({ key, data: d });
    void getJson<StocksData>(`/api/microcap?${query}`, { cache: "no-store" })
      .then((j) => {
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
        if (live) setData({ ok: false, error: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      live = false;
    };
  }, [query, reqKey, sel.side]);

  const title =
    sel.industry == null
      ? sel.sector
      : sel.industry === "Other"
        ? `${sel.sector} · Other`
        : `${sel.industry} · ${sel.sector}`;

  return (
    <div className="mm-stocks" id="mcs-stocks">
      <div className="mm-stocks-head">
        <div className="mm-stocks-title">
          <strong>{title}</strong>
          {data?.ok ? <span>{data.stocks.length.toLocaleString("en-IN")} companies</span> : null}
        </div>
        <button type="button" className="mm-close" onClick={onClose} aria-label="Close company list" title="Close">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      {!data ? (
        <p className="mm-empty">Loading companies…</p>
      ) : !data.ok ? (
        <p className="mm-empty mm-err">Could not load: {data.error}</p>
      ) : !data.stocks.length ? (
        <p className="mm-empty">No companies with 1Y prices in this sector / industry.</p>
      ) : (
        <table className="mm-tbl mm-stk">
          <colgroup>
            <col />
            <col className="mm-c-stk-ind" />
            <col className="mm-c-n" />
            <col className="mm-c-ret" />
          </colgroup>
          <thead>
            <tr>
              <SortTh k="company" label="Company" sort={sort} onSort={setSort} textFirst />
              <SortTh k="industry" label="Industry" sort={sort} onSort={setSort} textFirst />
              <SortTh k="mcap" label="Mcap" sort={sort} onSort={setSort} num />
              <SortTh k="ret" label="12M" sort={sort} onSort={setSort} title="Close to close over 12 months (exchange prices)" />
            </tr>
          </thead>
          <tbody>
            {stocks.map((s: MicrocapStockRow) => (
              <tr key={s.ticker}>
                <td>
                  <a className="mm-co" href={tradingviewUrl(s.ticker, s.market)} target="_blank" rel="noopener noreferrer">
                    {s.name}
                  </a>
                  <span className="mm-co-sub">
                    {s.ticker}
                    {s.market && s.market !== "NSE" ? <em>{s.market}</em> : null}
                    <ReviewPlusButton ticker={s.ticker} />
                    <a className="np-chip" href={napkinUrl(s.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                      NP
                    </a>
                  </span>
                </td>
                <IndustryCell sector={s.sector} industry={s.industry} />
                <td className="num mm-muted">{cr(s.mcap_cr)}</td>
                <td>
                  <RetBar n={s.ret_1y} />
                  <span className="mm-px" title={`Close on ${s.start_date} → close on ${s.end_date}`}>
                    ₹{price(s.start_close)} → ₹{price(s.end_close)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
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
  /** Request key of the board now on screen; loading = it differs from the one wanted. */
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [rawSel, setSel] = useState<Sel | null>(null);
  /** Last board load error, shown beside the board it failed to replace. */
  const [boardError, setBoardError] = useState<string | null>(null);
  /** Board · Top High leaves · Portfolio = the app’s Portfolio. */
  const [panelTab, setPanelTab] = useState<"board" | "top" | "portfolio">("board");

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
        const j = await getJson<
          | {
              ok: true;
              phase: "exchange" | "stocks";
              tried: number;
              updated: number;
              failed: number;
              remaining: number;
              daysDone?: number;
            }
          | { ok: false; error: string }
        >("/api/microcap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "refresh-prices", board, minMcap: minMcapClamped, maxMcap, daysDone }),
        });
        if (!j.ok) throw new Error(j.error);
        if (j.phase === "exchange") {
          daysDone = j.daysDone ?? 0;
          setPriceStatus({ busy: true, text: `Downloading exchange price files… ${j.remaining} days left` });
          continue;
        }
        updated += j.updated;
        failed += j.failed;
        // The server re-sends the same stale names each call: a batch that updates none would loop forever.
        if (!j.remaining || !j.tried || !j.updated) break;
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

  // Median ranks sectors and industries: a few huge winners can’t carry a group that mostly fell.
  const boardUrl = `/api/microcap?view=sectors&board=${encodeURIComponent(board)}&minN=${minN}&minMcap=${minMcapClamped}&maxMcap=${maxMcap}&agg=median`;
  const boardKey = `${boardUrl}#${reload}`;
  const boardLoading = loadedKey !== boardKey;

  useEffect(() => {
    let live = true;
    const setBoardLoading = (busy: boolean) => {
      if (!busy) setLoadedKey(boardKey);
    };
    // Keep the previous board painted until the new band lands (no blank flash).
    // Do not clear sel / collapse "Show all" here — remapped after data lands.
    void getJson<Data>(boardUrl, { cache: "no-store" })
      .then((j) => {
        if (!live) return;
        // Min companies hides smaller sectors and industries; averages still count every company.
        if (j.ok)
          j.sectors = j.sectors
            .filter((s) => s.n >= minN)
            .map((s) => ({ ...s, industries: s.industries.filter((i) => i.n >= minN) }));
        // A failed reload keeps the last good board on screen (error shown in the status line).
        setData((prev) => (!j.ok && prev?.ok ? prev : j));
        setBoardError(j.ok ? null : j.error);
        setBoardLoading(false);
      })
      .catch((e) => {
        if (!live) return;
        const error = e instanceof Error ? e.message : String(e);
        setData((prev) => (prev?.ok ? prev : { ok: false, error }));
        setBoardError(error);
        setBoardLoading(false);
      });
    return () => {
      live = false;
    };
  }, [boardUrl, boardKey, minN]);

  /** Drop / remap open pocket when minN · band · board folds it away (derived, not written back). */
  const sel = useMemo((): Sel | null => {
    const cur = rawSel;
    if (!cur || !data?.ok) return cur;
    const sec = data.sectors.find((s) => s.sector === cur.sector);
    if (!sec) return null;
    if (cur.industry == null) return cur;
    if (sec.industries.some((i) => i.industry === cur.industry)) return cur;
    // Named leaf folded into residual Other — follow the names there.
    if (cur.industry !== "Other" && sec.industries.some((i) => i.industry === "Other")) {
      return { ...cur, industry: "Other" };
    }
    return null;
  }, [rawSel, data]);

  const pick = (next: Sel) => {
    setSel(sameSel(sel, next) ? null : next);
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

  /** Picked industries that exist on this board / band — a pick from Main must not empty the SME view. */
  const activeIndustries = useMemo(() => {
    const allow = new Set(industryOptions.map((o) => o.id));
    return industries.filter((i) => allow.has(i));
  }, [industries, industryOptions]);


  const sectors = useMemo(() => {
    if (!data?.ok) return [];
    if (!activeIndustries.length) return data.sectors;
    const pick = new Set(activeIndustries);
    return data.sectors
      .map((s) => {
        const inds = s.industries.filter((i) => pick.has(i.industry));
        return {
          ...s,
          industries: inds,
          // Companies column = what "Show all" will list under the filter.
          n: inds.reduce((sum, i) => sum + i.n, 0),
          up_n: inds.reduce((sum, i) => sum + i.up_n, 0),
          high: s.high && pick.has(s.high.industry) ? s.high : null,
          low: s.low && pick.has(s.low.industry) ? s.low : null,
        };
      })
      .filter((s) => s.industries.length > 0);
  }, [data, activeIndustries]);

  /** Top tab: each sector’s High industry whose own median is rising (sectors in rank order). */
  const topHighRows = useMemo(() => {
    const rows: { sector: MicrocapSectorReturn; high: NonNullable<MicrocapSectorReturn["high"]> }[] = [];
    for (const s of sectors) if (s.high && med(s.high) > 0) rows.push({ sector: s, high: s.high });
    return rows;
  }, [sectors]);

  const mcapHint =
    minMcapClamped > 0
      ? `₹${minMcapClamped.toLocaleString("en-IN")}–${maxMcap.toLocaleString("en-IN")} Cr`
      : `≤ ₹${maxMcap.toLocaleString("en-IN")} Cr`;

  const capInput = (value: string, set: (v: string) => void, label: string, placeholder: string) => (
    <input
      inputMode="numeric"
      value={value}
      onChange={(e) => set(e.target.value.replace(/[^\d.]/g, ""))}
      onBlur={commitCaps}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commitCaps();
          (e.target as HTMLInputElement).blur();
        }
      }}
      placeholder={placeholder}
      aria-label={label}
      title="Applies on Enter or when you leave the field"
    />
  );

  // The filter bar sticks under the app header; table headings stick under the bar.
  const rootRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = barRef.current;
    const root = rootRef.current;
    if (!bar || !root) return;
    const ro = new ResizeObserver(() => root.style.setProperty("--mm-bar-h", `${bar.offsetHeight}px`));
    ro.observe(bar);
    return () => ro.disconnect();
  }, [panelTab]);

  const status = [
    data?.ok ? `${data.stocks_with_return.toLocaleString("en-IN")} companies` : "",
    data?.ok ? (data.as_of ? `prices to ${data.as_of}` : "no prices stored yet — press Update prices") : "",
    priceStatus.text,
    boardError && data?.ok && !boardLoading ? `reload failed: ${boardError} (showing the last board)` : "",
    boardLoading ? (data ? "updating…" : "computing…") : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className="mm" ref={rootRef}>
      <header className="mm-head">
        <div>
          <h2 className="mm-title">Micro Monopolies</h2>
          <p className="mm-sub">
            {board} board · {mcapHint} · 12-month return, median
          </p>
        </div>
        <div className="mm-views" role="tablist" aria-label="Board, Top, or Portfolio">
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
              role="tab"
              className={panelTab === id ? "on" : ""}
              aria-selected={panelTab === id}
              onClick={() => {
                setPanelTab(id);
                setSel(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      {panelTab !== "portfolio" ? (
        <div className="mm-bar" ref={barRef}>
          <div className="mm-filters">
            <MultiPick
              label="Industry"
              allLabel="All industries"
              values={activeIndustries}
              onChange={setIndustries}
              options={industryOptions}
              searchable
            />
            <Seg
              label="Board"
              value={board}
              onChange={setBoard}
              options={BOARD_OPTS.map((e) => ({
                ...e,
                count: data?.ok ? data.board_counts?.[e.id] ?? 0 : undefined,
              }))}
            />
            <div className="fb-pick mm-cap" role="group" aria-label="Market cap range in ₹ crore">
              <span className="fb-k">Mcap ₹ Cr</span>
              {capInput(minCap, setMinCap, "Minimum market cap in crore", "0")}
              <span className="mm-cap-dash" aria-hidden>
                –
              </span>
              {capInput(maxCap, setMaxCap, "Maximum market cap in crore", "1000")}
            </div>
            <label className="fb-pick" title="Industry needs this many companies with a return before it can be High or Low">
              <span className="fb-k">Min companies</span>
              <select value={minN} onChange={(e) => setMinN(Number(e.target.value))} aria-label="Minimum companies">
                {MIN_N_OPTS.map((n) => (
                  <option key={n} value={n}>
                    {n}+
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="mm-actions">
            <span className="mm-status" aria-live="polite">
              {status}
            </span>
            <button type="button" className="mm-btn" disabled={priceStatus.busy} onClick={() => void updatePrices()}>
              {priceStatus.busy ? "Updating…" : "Update prices"}
            </button>
          </div>
        </div>
      ) : null}

      {panelTab === "portfolio" ? (
        <PortfolioPanel />
      ) : !data ? (
        <div className="mm-card mm-empty">Computing 12-month returns…</div>
      ) : !data.ok ? (
        <div className="mm-card mm-empty mm-err">
          Could not load: {data.error}{" "}
          <button type="button" className="link-btn" onClick={() => setReload((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : !data.stocks_with_return ? (
        <div className="mm-card mm-empty">{emptyReason(data)}</div>
      ) : panelTab === "top" ? (
        !topHighRows.length ? (
          <div className="mm-card mm-empty">No sector has a High industry with a rising median in this band.</div>
        ) : (
          <div className={`mm-card${boardLoading ? " is-updating" : ""}`} aria-label="Top High industries by sector 12M">
            <table className="mm-tbl mm-top">
              <colgroup>
                <col className="mm-c-rank" />
                <col />
                <col className="mm-c-ret" />
                <col className="mm-c-up" />
                <col className="mm-c-sret" />
                <col className="mm-c-n" />
              </colgroup>
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th title="Best industry of each sector, where that industry’s median is rising; in sector order">High industry</th>
                  <th title="Median 12-month return of the industry’s companies">12M median</th>
                  <th className="num" title="Share of the industry’s companies with a 12-month gain">Up</th>
                  <th className="num" title="Median 12-month return of the whole sector">Sector 12M</th>
                  <th className="num">Companies</th>
                </tr>
              </thead>
              <tbody>
                {topHighRows.map(({ sector: s, high: h }, i) => {
                  const next: Sel = { sector: s.sector, industry: h.industry, side: "top" };
                  const on = sameSel(sel, next);
                  return (
                    <Fragment key={`${s.sector}::${h.industry}`}>
                      <tr className={`mm-row mm-click${on ? " on" : ""}`} onClick={() => pick(next)}>
                        <td className="num mm-rank">{i + 1}</td>
                        <td>
                          <button
                            type="button"
                            className="mm-top-name"
                            aria-pressed={on}
                            onClick={(e) => {
                              e.stopPropagation();
                              pick(next);
                            }}
                            title={`${h.industry} · High in ${s.sector} · ${groupTitle(h)}`}
                          >
                            <strong>{h.industry}</strong>
                            <small>{s.sector}</small>
                          </button>
                        </td>
                        <td>
                          <RetBar n={med(h)} title={groupTitle(h)} />
                        </td>
                        <td className="num">
                          <UpShare up={h.up_n} n={h.n} />
                        </td>
                        <td className="num" title={groupTitle(s)}>
                          <Ret n={med(s)} />
                        </td>
                        <td className="num mm-muted">{h.n}</td>
                      </tr>
                      {on ? (
                        <tr className="mm-list">
                          <td colSpan={6}>
                            <StocksBelow
                              sel={sel!}
                              board={board}
                              minN={minN}
                              minMcap={minMcapClamped}
                              maxMcap={maxMcap}
                              industries={activeIndustries}
                              onClose={() => setSel(null)}
                            />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : !sectors.length ? (
        <div className="mm-card mm-empty">No sectors match.</div>
      ) : (
        <div className={boardLoading ? "is-updating" : undefined}>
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
                  industries={activeIndustries}
                  onClose={() => setSel(null)}
                />
              ) : null
            }
          />
        </div>
      )}
    </section>
  );
}
