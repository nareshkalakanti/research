"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loading } from "@/components/Loading";
import SectorLeaders, { BusinessGroupTags } from "@/components/SectorLeaders";
import SectorDivergence, { rankSubs, RANGE_WORDS_SHORT, type Sector } from "@/components/SectorDivergence";
import { ReviewPlusButton, subscribeReviewMembership } from "@/components/ReviewPlusButton";
import { napkinUrl, tradingviewUrl } from "@/lib/links";
import { ROTATION_RANGES } from "@/lib/sector-rotation-series";

/**
 * Microcap › Sector Divergence: companies under ₹1,000 Cr, each sector's
 * return next to its best and worst sub-sectors; click one for its stocks.
 */

type Point = { date: string; value: number };

type Member = {
  ticker: string;
  name: string;
  market: string;
  mcap_cr: number | null;
  price: number | null;
  window_pct: number | null;
  listed_since?: string | null;
  spark: Point[];
};

type Detail = {
  card: { id: string; label: string; n: number; up?: number; down?: number; sector_pct: number | null; bench_pct: number | null };
  members: Member[];
  as_of: string | null;
  bench_label: string;
};

/** Value › Ranking legs and ranks, among the drawer's stocks. */
type ValueRow = { t: string; sales3y: number; roce3y: number; pb: number | null; gR: number; rR: number; pR: number; total: number; rank: number };

function valueTitle(v: ValueRow, of: number): string {
  return [
    `Value rank ${v.rank} of ${of} ranked stocks in this list (score ${v.total}, lower is better)`,
    `· Sales 3Y ${v.sales3y.toFixed(1)}% (#${v.gR})`,
    `· ROCE 3Y ${v.roce3y.toFixed(1)}% (#${v.rR})`,
    `· P/B ${v.pb != null ? v.pb.toFixed(2) : "negative equity"} (#${v.pR})`,
    "Same method as Value › Ranking: rank on each, add the three ranks.",
  ].join("\n");
}

const MIN_N_OPTS = [1, 2, 3, 5, 10] as const;
const CAP_KEY = "micro-monopolies:cap";
const BOARD_KEY = "micro-monopolies:board";
const VIEW_KEY = "micro-monopolies:view";
type View = "divergence" | "leaders";
type Board = "all" | "main" | "sme" | "mc250";
const BOARDS: Array<{ id: Board; label: string; title: string }> = [
  { id: "all", label: "All", title: "Main board and SME" },
  { id: "main", label: "Main board", title: "NSE and BSE main board" },
  { id: "sme", label: "SME", title: "NSE SME and BSE SME" },
  { id: "mc250", label: "Microcap 250", title: "Nifty Microcap 250 members (NSE's list, re-read monthly)" },
];
/** The slide's universe: under ₹1,000 Cr, no lower bound. */
const CAP_DEFAULT = { min: "", max: "1000" };
/** No market-cap bounds. */
const CAP_ALL = { min: "", max: "" };

const capNum = (v: string): number => {
  const n = Number(v);
  return v.trim() !== "" && Number.isFinite(n) && n > 0 ? n : 0;
};

function readCap(key: string, dflt: { min: string; max: string }): { min: string; max: string } {
  try {
    const j = JSON.parse(window.localStorage.getItem(key) || "null") as { min?: unknown; max?: unknown } | null;
    if (j && typeof j.min === "string" && typeof j.max === "string") return { min: j.min, max: j.max };
  } catch {
    /* default */
  }
  return dflt;
}

function capWords(min: number, max: number): string {
  const cr = (n: number) => `₹${n.toLocaleString("en-IN")} Cr`;
  if (min && max) return `from ${cr(min)} to ${cr(max)} market cap`;
  if (max) return `up to ${cr(max)} market cap`;
  if (min) return `from ${cr(min)} market cap up`;
  return "of every market cap";
}

function fmtPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function fmtCr(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`;
}

function MiniSpark({ pts }: { pts: Point[] }) {
  if (pts.length < 2) return null;
  const up = (pts[pts.length - 1]?.value ?? 0) >= (pts[0]?.value ?? 0);
  const w = 72;
  const h = 22;
  const ys = pts.map((p) => p.value);
  const lo = Math.min(...ys);
  const span = Math.max(...ys) - lo || 1;
  const d = pts
    .map((p, i) => `${i === 0 ? "M" : "L"}${((i / (pts.length - 1)) * w).toFixed(1)} ${(h - ((p.value - lo) / span) * h).toFixed(1)}`)
    .join(" ");
  return (
    <svg className="rot-mini" width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
      <path d={d} fill="none" stroke={up ? "#22c55e" : "#ef4444"} strokeWidth="1.6" />
    </svg>
  );
}

/**
 * Screener's sector › sub-sector (Micro Monopolies), Stocks Scan's sector › industry (VMono),
 * or sector › business group from the Governance map (G-Mono).
 */
export type MonoSource = "screener" | "stockscans" | "groups";

export function MicroDivergencePanel({ source = "screener" }: { source?: MonoSource }) {
  const ss = source === "stockscans";
  const grp = source === "groups";
  const subWord = ss ? "industry" : grp ? "business group" : "sub-sector";
  const subsWord = ss ? "industries" : grp ? "business groups" : "sub-sectors";
  const srcQs = ss ? "&src=ss" : grp ? "&src=grp" : "";
  // Business groups are mostly larger companies: their own saved range, every market cap by default.
  const capKey = grp ? `${CAP_KEY}:groups` : CAP_KEY;
  const capDefault = grp ? CAP_ALL : CAP_DEFAULT;
  const [range, setRange] = useState("1Y");
  const [weight, setWeight] = useState<"equal" | "cap">("equal");
  const [minN, setMinN] = useState(2);
  // Typed values, and the range applied after a pause (each range is a fresh server build).
  const [cap, setCap] = useState(capDefault);
  const [applied, setApplied] = useState(capDefault);
  useEffect(() => {
    const saved = readCap(capKey, capDefault);
    setCap(saved);
    setApplied(saved);
  }, [capKey, capDefault]);
  useEffect(() => {
    const t = setTimeout(() => {
      setApplied(cap);
      try {
        window.localStorage.setItem(capKey, JSON.stringify(cap));
      } catch {
        /* ignore */
      }
    }, 700);
    return () => clearTimeout(t);
  }, [cap, capKey]);
  const [view, setViewState] = useState<View>("divergence");
  const setView = (v: View) => {
    setViewState(v);
    try {
      window.localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* ignore */
    }
  };
  const [board, setBoardState] = useState<Board>("all");
  useEffect(() => {
    try {
      const b = window.localStorage.getItem(BOARD_KEY);
      if (b === "main" || b === "sme" || b === "mc250") setBoardState(b);
      if (window.localStorage.getItem(VIEW_KEY) === "leaders") setViewState("leaders");
    } catch {
      /* default */
    }
  }, []);
  const setBoard = (b: Board) => {
    setBoardState(b);
    try {
      window.localStorage.setItem(BOARD_KEY, b);
    } catch {
      /* ignore */
    }
  };
  const minCr = capNum(applied.min);
  const maxCr = capNum(applied.max);
  // Market cap and board, sent with every divergence and drawer request.
  const capQs = `&minCap=${minCr}&maxCap=${maxCr}&board=${board}${srcQs}`;
  const filterWords = `${capWords(minCr, maxCr)}${board === "main" ? ", main board only" : board === "sme" ? ", SME only" : board === "mc250" ? ", Nifty Microcap 250 only" : ""}`;
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailErr, setDetailErr] = useState("");
  const [showAll, setShowAll] = useState(false);
  const gen = useRef(0);

  const close = useCallback(() => {
    gen.current += 1;
    setOpenId(null);
    setDetail(null);
    setDetailErr("");
  }, []);

  useEffect(() => {
    if (!openId) return;
    const g = ++gen.current;
    setDetailErr("");
    fetch(`/api/sector-rotation?id=${encodeURIComponent(openId)}&range=${encodeURIComponent(range)}&weight=${weight}${capQs}`, {
      cache: "no-store",
    })
      .then((r) => r.json())
      .then((j: Detail & { ok?: boolean; error?: string }) => {
        if (g !== gen.current) return;
        if (j.ok === false || !j.card) throw new Error(j.error || "Could not load stocks");
        setDetail(j);
      })
      .catch((e: unknown) => g === gen.current && setDetailErr(e instanceof Error ? e.message : String(e)));
  }, [openId, range, weight, capQs]);

  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openId, close]);

  // Value ranking among the drawer's stocks (Sales 3Y, ROCE 3Y, P/B), from saved data.
  const [value, setValue] = useState<{ id: string; of: number; by: Map<string, ValueRow> } | null>(null);
  const [sortBy, setSortBy] = useState<"return" | "value">("value");
  useEffect(() => {
    if (!openId) return;
    let live = true;
    fetch(`/api/sector-rotation?id=${encodeURIComponent(openId)}&value=1${capQs}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok?: boolean; of?: number; rows?: ValueRow[] }) => {
        if (live && j.ok) setValue({ id: openId, of: j.of ?? 0, by: new Map((j.rows ?? []).map((r) => [r.t, r])) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [openId, capQs]);
  const vals = value?.id === openId ? value : null;
  const members = useMemo(() => {
    const byReturn = (a: Member, b: Member) => (b.window_pct ?? -Infinity) - (a.window_pct ?? -Infinity);
    const list = [...(detail?.members ?? [])];
    if (sortBy === "return" || !vals) return list.sort(byReturn);
    // Ranked stocks by Value rank; the rest after them, by return.
    const r = (m: Member) => vals.by.get(m.ticker.toUpperCase())?.rank ?? Infinity;
    return list.sort((a, b) => r(a) - r(b) || byReturn(a, b));
  }, [detail?.members, sortBy, vals]);
  const card = detail?.card.id === openId ? detail.card : null;

  // Notes §4, "you need the tailwind": where each sub-sector ranks inside its sector (same order as the cards).
  const [divSectors, setDivSectors] = useState<Sector[]>([]);
  const [subOf, setSubOf] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    fetch(`/api/sector-rotation?divergence=subs${srcQs}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok?: boolean; subOf?: Record<string, string> }) => live && j.ok && setSubOf(j.subOf ?? {}))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [srcQs]);
  const rankOf = useMemo(() => {
    const out = new Map<string, { rank: number; of: number; pct: number; sector: string }>();
    for (const s of divSectors) {
      const ranked = rankSubs(s, range, minN);
      ranked.forEach((b, i) => out.set(`${s.key}|${b.label}`, { rank: i + 1, of: ranked.length, pct: b.pct[range]!, sector: s.label }));
    }
    return out;
  }, [divSectors, range, minN]);
  const tailTitle = (sub: string, t: { rank: number; of: number; pct: number; sector: string }) =>
    `Tailwind: ${sub} ${fmtPct(t.pct)} (${RANGE_WORDS_SHORT(range)}), #${t.rank} of ${t.of} ${subsWord} in ${t.sector}${minN > 1 ? ` (${minN}+ stocks)` : ""}`;
  const openSub = openId && openId.includes("|") ? openId.slice(4) : null;
  const openTail = openSub ? rankOf.get(openSub) : undefined;

  // Business group of each stock (Governance map): shown as a tag in place of the ticker.
  const [groupsOf, setGroupsOf] = useState<Record<string, string[]>>({});
  useEffect(() => {
    let live = true;
    fetch(`/api/sector-rotation?groupsOf=1`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok?: boolean; groups?: Record<string, string[]> }) => live && j.ok && setGroupsOf(j.groups ?? {}))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  // Notes §4, "start from a diversified basket": how the Portfolio list (+) spreads across the broad sectors.
  const [bag, setBag] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch(`/api/portfolio-review?tickers=1&bag=portfolio`, { cache: "no-store" })
        .then((r) => r.json())
        .then((j: { ok?: boolean; tickers?: string[] }) => live && j.ok !== false && setBag((j.tickers ?? []).map((t) => t.toUpperCase())))
        .catch(() => {});
    void load();
    const off = subscribeReviewMembership(() => void load());
    return () => {
      live = false;
      off();
    };
  }, []);
  const spread = useMemo(() => {
    if (!bag.length) return null;
    const by = new Map<string, number>();
    let unplaced = 0;
    for (const t of bag) {
      const k = subOf[t]?.split("|")[0];
      if (k) by.set(k, (by.get(k) ?? 0) + 1);
      else unplaced++;
    }
    const placed = bag.length - unplaced;
    const rows = [...by.entries()].sort((a, b) => b[1] - a[1]);
    const label = (k: string) => divSectors.find((s) => s.key === k)?.label ?? k;
    const ret = (k: string) => divSectors.find((s) => s.key === k)?.pct[range];
    const top = rows[0];
    const heavy = !!top && placed >= 2 && top[1] * 2 > placed;
    const title = [
      `Portfolio list by broad sector (sector return, ${RANGE_WORDS_SHORT(range)}, ${filterWords}):`,
      ...rows.map(([k, n]) => `· ${label(k)}: ${n} stock${n === 1 ? "" : "s"} · ${fmtPct(ret(k))}`),
      unplaced ? `· No sector: ${unplaced}` : "",
      "",
      "Many stocks in one sector that doesn't perform means poor returns, however good the stock selection (framework notes §4).",
      "Flagged when one sector holds more than half the list.",
    ]
      .filter((l, i, a) => l || a[i - 1])
      .join("\n");
    return { n: bag.length, sectors: rows.length, top: top ? { label: label(top[0]), n: top[1] } : null, heavy, title };
  }, [bag, subOf, divSectors, range, filterWords]);

  return (
    <section className="rot-dash">
      <div className="rot-bar">
        <div className="rot-bar-row rot-bar-row--period">
          <div className="rot-seg rot-seg--quiet" role="group" aria-label="View">
            <button type="button" className={view === "divergence" ? "on" : ""} aria-pressed={view === "divergence"} onClick={() => setView("divergence")} title={`Each sector next to its best and worst ${subsWord}`}>
              Divergence
            </button>
            <button
              type="button"
              className={view === "leaders" ? "on" : ""}
              aria-pressed={view === "leaders"}
              onClick={() => {
                close();
                setView("leaders");
              }}
              title={`Top ${subsWord} over 1Y, 6M, 3M and 1M, and the leaders' stocks by Value rank`}
            >
              Leaders
            </button>
          </div>
          {view === "divergence" ? (
            <div className="rot-seg rot-seg--quiet rot-seg--period" role="group" aria-label="Period">
              {ROTATION_RANGES.map((r) => (
                <button key={r} type="button" className={range === r ? "on" : ""} aria-pressed={range === r} onClick={() => setRange(r)}>
                  {r}
                </button>
              ))}
            </div>
          ) : null}
          <span className="rot-bar-spacer" />
          <div className="rot-seg rot-seg--quiet" role="group" aria-label="Index type">
            <button type="button" className={weight === "equal" ? "on" : ""} aria-pressed={weight === "equal"} onClick={() => setWeight("equal")} title="Every stock counts the same">
              Equal
            </button>
            <button type="button" className={weight === "cap" ? "on" : ""} aria-pressed={weight === "cap"} onClick={() => setWeight("cap")} title="Bigger companies count more">
              Cap
            </button>
          </div>
          <div className="rot-seg rot-seg--quiet" role="group" aria-label="Board">
            {BOARDS.map((b) => (
              <button key={b.id} type="button" className={board === b.id ? "on" : ""} aria-pressed={board === b.id} onClick={() => setBoard(b.id)} title={b.title}>
                {b.label}
              </button>
            ))}
          </div>
          {(["min", "max"] as const).map((k) => (
            <label key={k} className="vx-field vx-field--inline div-cap">
              <span className="vx-label">{k === "min" ? "Min market cap" : "Max market cap"}</span>
              <input
                className="vx-input"
                inputMode="numeric"
                placeholder="₹ Cr"
                value={cap[k]}
                onChange={(e) => setCap((c) => ({ ...c, [k]: e.target.value.replace(/[^0-9.]/g, "") }))}
                aria-label={`${k === "min" ? "Minimum" : "Maximum"} market cap in crore`}
                title={k === "max" ? (grp ? "Leave empty for every market cap" : "The slide's universe is under ₹1,000 Cr") : "Leave empty for no lower bound"}
              />
            </label>
          ))}
          <label className="rot-min-n" title={`Leave out ${subsWord} with fewer stocks`}>
            <span className="rot-min-n-label">Min</span>
            <select value={minN} onChange={(e) => setMinN(Number(e.target.value))} aria-label={`Minimum stocks per ${subWord}`}>
              {MIN_N_OPTS.map((n) => (
                <option key={n} value={n}>
                  {n}+
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className={openId ? "rot-shell is-drawer" : "rot-shell"}>
        <div className="rot-shell-main">
          {view === "leaders" ? (
            <SectorLeaders weight={weight} minN={minN} capQs={capQs} filterWords={filterWords} source={source} groupsOf={groupsOf} />
          ) : null}
          {view === "divergence" && spread ? (
            <p className="div-spread" title={spread.title}>
              Portfolio list: {spread.n} stock{spread.n === 1 ? "" : "s"} across {spread.sectors} sector{spread.sectors === 1 ? "" : "s"}
              {spread.top ? ` · most in ${spread.top.label} (${spread.top.n})` : ""}
              {spread.heavy ? <strong> · over half in one sector</strong> : null}
            </p>
          ) : null}
          {view === "divergence" ? (
          <SectorDivergence
            source={source}
            onSectors={setDivSectors}
            range={range}
            weight={weight}
            minN={minN}
            capQs={capQs}
            capLabel={filterWords}
            tick={0}
            openId={openId}
            onOpen={(id) => {
              setShowAll(false);
              setDetail(null);
              setOpenId(id);
            }}
          />
          ) : null}
        </div>

        {openId ? (
          <>
            <button type="button" className="rot-drawer-backdrop" aria-label="Close" onClick={close} />
            <aside className="rot-drawer" aria-label="Stocks">
              <div className="rot-drawer-head">
                <div className="rot-drawer-title">
                  <h3>{card?.label ?? "…"}</h3>
                  <button type="button" className="rot-drawer-x" onClick={close} aria-label="Close">
                    ×
                  </button>
                </div>
                {card ? (
                  <>
                    <div className="rot-drawer-stats">
                      <span className={(card.sector_pct ?? 0) >= 0 ? "pos" : "neg"}>Sector: {fmtPct(card.sector_pct)}</span>
                      <span className={(card.bench_pct ?? 0) >= 0 ? "pos" : "neg"}>
                        {detail?.bench_label}: {fmtPct(card.bench_pct)}
                      </span>
                      <span className="rot-muted">{card.n} stocks</span>
                      {openSub && openTail ? (
                        <span className="rot-muted" title={tailTitle(openSub.split("|")[1] ?? "", openTail)}>
                          #{openTail.rank} of {openTail.of} in {openTail.sector}
                        </span>
                      ) : null}
                    </div>
                    <p className="rot-drawer-sub">
                      {detail?.as_of ? `as of ${detail.as_of} · ` : ""}
                      {card.up ?? 0} stocks up, {card.down ?? 0} down · {filterWords}
                    </p>
                    <div className="div-drawer-sort">
                      <div className="rot-seg rot-seg--quiet" role="group" aria-label="Sort stocks">
                        <button type="button" className={sortBy === "return" ? "on" : ""} aria-pressed={sortBy === "return"} onClick={() => setSortBy("return")}>
                          Return
                        </button>
                        <button
                          type="button"
                          className={sortBy === "value" ? "on" : ""}
                          aria-pressed={sortBy === "value"}
                          onClick={() => setSortBy("value")}
                          title={`Value rank, as on Value › Ranking: Sales 3Y, ROCE 3Y and P/B ranked among this list's stocks, the three ranks added (lower is better)${vals ? `. ${vals.of} of ${card.n} stocks have all three` : ""}`}
                        >
                          Value
                        </button>
                      </div>
                    </div>
                  </>
                ) : null}
              </div>
              {detailErr ? (
                <p className="table-meta">{detailErr}</p>
              ) : !card ? (
                <Loading label="Loading stocks" variant="block" />
              ) : (
                <ol className="rot-drawer-list">
                  {(showAll ? members : members.slice(0, 10)).map((m, i) => (
                    <li key={m.ticker} className="rot-drawer-row">
                      <span className="rot-drawer-rank">{i + 1}</span>
                      <div className="rot-drawer-name">
                        <a className="rot-drawer-stock" href={tradingviewUrl(m.ticker, m.market)} target="_blank" rel="noopener noreferrer" title={m.name}>
                          {m.name}
                        </a>
                        <span className="rot-drawer-meta">
                          <BusinessGroupTags names={groupsOf[m.ticker.toUpperCase()]} skip={grp && openSub ? openSub.split("|")[1] : undefined} />
                          {m.market && m.market !== "NSE" ? <span className="rot-muted">{m.market}</span> : null}
                          {(() => {
                            const v = vals?.by.get(m.ticker.toUpperCase());
                            return v && vals ? (
                              <span className="div-tail" title={valueTitle(v, vals.of)}>
                                V{v.rank}/{vals.of}
                              </span>
                            ) : null;
                          })()}
                          {(() => {
                            if (openSub) return null;
                            const key = subOf[m.ticker.toUpperCase()];
                            const t = key ? rankOf.get(key) : undefined;
                            return key && t ? (
                              <span className="div-tail" title={tailTitle(key.split("|")[1] ?? "", t)}>
                                #{t.rank}/{t.of}
                              </span>
                            ) : null;
                          })()}
                          <ReviewPlusButton ticker={m.ticker} />
                          <a className="np-chip" href={napkinUrl(m.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                            NP
                          </a>
                        </span>
                      </div>
                      <MiniSpark pts={m.spark} />
                      <span className={m.window_pct == null ? "rot-drawer-pct" : m.window_pct >= 0 ? "rot-drawer-pct pos" : "rot-drawer-pct neg"}>
                        {fmtPct(m.window_pct)}
                        {m.listed_since && m.window_pct != null ? (
                          <small className="rot-drawer-since" title={`Listed ${m.listed_since}: return since listing, not the full ${range}`}>
                            since {new Date(`${m.listed_since}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                          </small>
                        ) : null}
                      </span>
                      <span className="rot-drawer-price">
                        {m.price == null ? "—" : `₹${m.price.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`}
                        <small className="rot-drawer-mcap" title="Market cap">
                          {fmtCr(m.mcap_cr)}
                        </small>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {card && members.length > 10 ? (
                <button type="button" className="rot-drawer-more" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? "Show top 10 ↑" : `Show all ${members.length} stocks ↓`}
                </button>
              ) : null}
            </aside>
          </>
        ) : null}
      </div>
    </section>
  );
}
