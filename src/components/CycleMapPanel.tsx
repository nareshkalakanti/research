"use client";

/**
 * Cycle Map (top-menu page after Trends): the Market Cycle (breadth), Industry Cycle (3Y / 5Y) and Sector Trend
 * readings counted side by side, laid out like Microcap Distribution (chart, then count
 * tables). Facts only: every count's companies and rules are in hover.
 */
import { Fragment, useEffect, useMemo, useState } from "react";
import { napkinUrl, tradingviewUrl, websiteUrl } from "@/lib/links";
import { MultiPick } from "@/components/FilterBar";
import { PortfolioScoreLine } from "@/components/PortfolioScoreLine";

type Status = "deep_out" | "out" | "neutral" | "hot" | "extreme_hot" | "few" | "no_history";
type Ind = {
  industry: string;
  sector: string | null;
  n: number;
  above: number;
  below: number;
  score: number;
  ret3m: number | null;
  status: Status | null;
  ret3y: number | null;
  ret5y: number | null;
};
type Basket = { id: string; label: string; n: number; r1m: number | null; r3m: number | null; r1y: number | null };
type Stock = {
  ticker: string;
  name: string;
  market: string;
  industry: string | null;
  sector: string | null;
  mcap: number | null;
  price: number | null;
  above50: boolean | null;
  ret3m: number | null;
  web: string | null;
  basket?: string;
  entering?: boolean;
  /** Value Ranking rank inside its industry; null when not ranked. */
  vrank?: { rank: number; of: number; total: number; gR: number; rR: number; pR: number; sales3y: number | null; roce3y: number | null; pb: number | null } | null;
};

/** Value Ranking rank inside the stock's industry, linking to that ranking; the legs in hover. */
function VRank({ r }: { r: Stock }) {
  const v = r.vrank;
  if (!v || !r.industry) return <span className="vx-hint" title="Not ranked: Sales 3Y, ROCE 3Y or P/B missing, or ruled out">—</span>;
  const f = (x: number | null, d = 1) => (x == null ? "—" : x.toFixed(d));
  return (
    <a
      className={`cm-vrank${v.rank <= 3 ? " cm-vrank--top" : ""}`}
      href={rankUrl(r.industry)}
      target="_blank"
      rel="noopener noreferrer"
      title={[
        `Value Ranking in ${r.industry}: #${v.rank} of ${v.of} (score ${v.total}, lower is better)`,
        `Sales growth 3Y ${f(v.sales3y)}% · rank ${v.gR}`,
        `ROCE 3Y ${f(v.roce3y)}% · rank ${v.rR}`,
        `P/B ${f(v.pb, 2)} · rank ${v.pR}`,
      ].join("\n")}
    >
      #{v.rank}
      <small> / {v.of}</small>
    </a>
  );
}
/** What the stock table at the bottom shows: some industries or some Sector Trend baskets. */
type Pick = { title: string; industries?: string[]; baskets?: string[] };
type Resp =
  | { ok: false; error: string }
  | {
      ok: true;
      as_of: string | null;
      rules: { wind: { favour: number; out: number; minStocks: number; smaDays: number } };
      market: { n: number; above: number; below: number; score: number } | null;
      industries: Ind[];
      common: Stock[];
      trend: { as_of: string | null; bench: { r1m: number | null; r3m: number | null; r1y: number | null }; baskets: Basket[] } | null;
    };

type Signal = "down" | "neu" | "up";
const SIGNAL: Record<Signal, string> = { down: "▼ Downcycle", neu: "● Neutral", up: "▲ Upcycle" };
const STATUS_ROWS: Array<{ id: Status; label: string; rule: string }> = [
  { id: "deep_out", label: "Deep out of favour", rule: "5Y < 2% a year" },
  { id: "out", label: "Out of favour", rule: "3Y < 0% a year" },
  { id: "neutral", label: "Neutral", rule: "everything else" },
  { id: "hot", label: "Hot", rule: "3Y > 25% a year" },
  { id: "extreme_hot", label: "Extremely hot", rule: "5Y > 35% a year" },
];

const pct = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
const sc = (s: number) => (1 + s).toFixed(2);
const rankUrl = (industry: string) => `/?tab=value&ind=${encodeURIComponent(industry)}`;
const names = (xs: string[], max = 40) => (xs.length > max ? `${xs.slice(0, max).join("\n")}\n… and ${xs.length - max} more` : xs.join("\n"));

/** Industries by breadth score (0–2), in 0.2 steps, with the market's score marked. */
function BreadthChart({ inds, market, band }: { inds: Ind[]; market: number | null; band: number }) {
  const W = 960;
  const H = 320;
  const padL = 64;
  const padR = 28;
  const padT = 50;
  const padB = 46;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const bins = useMemo(() => {
    const b = Array.from({ length: 10 }, (_, i) => ({ lo: i * 0.2, hi: (i + 1) * 0.2, items: [] as Ind[] }));
    // Edges follow the signal: below 1.0 a bar holds its top edge (0.80 is Downcycle), from
    // 1.0 up its bottom edge (1.20 is Upcycle).
    for (const r of inds) {
      const v = 1 + r.score;
      const i = v < 1 ? Math.ceil(v / 0.2 - 1e-9) - 1 : Math.floor(v / 0.2 + 1e-9);
      b[Math.min(9, Math.max(0, i))]!.items.push(r);
    }
    return b;
  }, [inds]);
  const yMax = Math.max(5, ...bins.map((b) => b.items.length));
  const yTop = Math.ceil(yMax / 10) * 10;
  const x = (v: number) => padL + (v / 2) * plotW;
  const y = (n: number) => padT + plotH * (1 - n / yTop);
  const ticks = Array.from({ length: 6 }, (_, i) => Math.round((yTop / 5) * i));
  const zone = (lo: number): Signal => (lo + 0.1 <= 1 - band ? "down" : lo + 0.1 >= 1 + band ? "up" : "neu");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mc-chart" role="img" aria-label="Industries by breadth score">
      <text x={W / 2} y={18} textAnchor="middle" className="mc-title">
        Distribution of industries by breadth score
      </text>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={padL} y1={y(t)} x2={W - padR} y2={y(t)} className="mc-grid" />
          <text x={padL - 10} y={y(t) + 4} textAnchor="end" className="mc-tick">
            {t}
          </text>
        </g>
      ))}
      {bins.map((b) => {
        const x0 = x(b.lo) + 3;
        const w = x(b.hi) - x(b.lo) - 6;
        const n = b.items.length;
        return (
          <g key={b.lo}>
            <rect x={x0} y={y(n)} width={w} height={Math.max(0, y(0) - y(n))} rx={3} className={`cm-bar cm-bar--${zone(b.lo)}`}>
              <title>
                {`Score ${b.lo.toFixed(1)}–${b.hi.toFixed(1)}: ${n} industries\n${names(
                  [...b.items].sort((p, q) => q.n - p.n).map((r) => `${r.industry} (${r.n}) ${sc(r.score)}`),
                )}`}
              </title>
            </rect>
            {n ? (
              <text x={x0 + w / 2} y={y(n) - 6} textAnchor="middle" className="mc-tick">
                {n}
              </text>
            ) : null}
          </g>
        );
      })}
      {Array.from({ length: 11 }, (_, i) => i * 0.2).map((v) => (
        <text key={v} x={x(v)} y={padT + plotH + 18} textAnchor="middle" className="mc-tick">
          {v.toFixed(1)}
        </text>
      ))}
      {[1 - band, 1 + band].map((v) => (
        <line key={v} x1={x(v)} y1={padT} x2={x(v)} y2={padT + plotH} className="cm-cut" />
      ))}
      {market != null ? (
        <g>
          <line x1={x(market)} y1={padT - 8} x2={x(market)} y2={padT + plotH} className="cm-market" />
          <text x={x(market)} y={padT - 12} textAnchor="middle" className="mc-legend-label">
            Full Market {market.toFixed(2)}
          </text>
        </g>
      ) : null}
      <line x1={padL} y1={padT + plotH} x2={W - padR} y2={padT + plotH} className="mc-axis" />
      <text x={W / 2} y={H - 8} textAnchor="middle" className="mc-axis-label">
        Breadth score: 1 + (stocks above − below their 50-day average) ÷ stocks · Downcycle ≤ {(1 - band).toFixed(2)} · Upcycle ≥ {(1 + band).toFixed(2)}
      </text>
      <text x={18} y={padT + plotH / 2} textAnchor="middle" className="mc-axis-label" transform={`rotate(-90 18 ${padT + plotH / 2})`}>
        Number of industries
      </text>
    </svg>
  );
}

const cr = (v: number | null) => (v == null ? "—" : `₹${Math.round(v).toLocaleString("en-IN")} Cr`);

/** Stock rows: name with exchange, NP and Web links (new tab); industry with sector under it. */
function StockTable({ rows, basket }: { rows: Stock[]; basket?: boolean }) {
  const [openT, setOpenT] = useState<string | null>(null);
  return (
    <table className="vx-table mc-table cm-stocks">
      <thead>
        <tr>
          <th>Stock</th>
          <th>Industry</th>
          <th className="num cm-vr" title="Value Ranking rank inside the stock's industry (Sales 3Y, ROCE 3Y, P/B)">Value rank</th>
          {basket ? <th>Sector Trend basket</th> : null}
          <th className="num">Market cap</th>
          <th className="num" title="Latest close vs its 50-day average (the breadth rule)">vs 50-day</th>
          <th className="num" title="Return over the last 3 months">3M</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const web = websiteUrl(r.web);
          return (
            <Fragment key={r.ticker}>
            <tr
              className={`vx-rank-row${openT === r.ticker ? " open" : ""}`}
              title="Click for the Portfolio score"
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("a,button")) return;
                setOpenT((t) => (t === r.ticker ? null : r.ticker));
              }}
            >
              <td>
                <a className="vx-co" href={tradingviewUrl(r.ticker, r.market)} target="_blank" rel="noopener noreferrer">
                  {r.name}
                </a>
                <span className="vx-sub">
                  {r.ticker} · {r.market}
                  <a className="np-chip" href={napkinUrl(r.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                    NP
                  </a>
                  {web ? (
                    <a className="np-chip" href={web} target="_blank" rel="noopener noreferrer" title={r.web ?? ""}>
                      Web
                    </a>
                  ) : null}
                </span>
              </td>
              <td className="pa-sector">
                {r.industry ?? "—"}
                {r.sector ? <small className="ind-sector">{r.sector}</small> : null}
              </td>
              <td className="num cm-vr">
                <VRank r={r} />
              </td>
              {basket ? (
                <td className="pa-sector">
                  {r.basket ?? "—"}
                  {r.entering ? <small className="ind-sector">Entering upcycle</small> : null}
                </td>
              ) : null}
              <td className="num">{cr(r.mcap)}</td>
              <td className="num">
                {r.above50 == null ? (
                  "—"
                ) : (
                  <span className={`cm-ma cm-ma--${r.above50 ? "up" : "down"}`}>{r.above50 ? "Above" : "Below"}</span>
                )}
              </td>
              <td className={`num ${r.ret3m == null ? "" : r.ret3m >= 0 ? "cm-pos" : "cm-neg"}`}>{pct(r.ret3m)}</td>
            </tr>
            {openT === r.ticker ? (
              <tr className="vx-rank-open">
                <td colSpan={basket ? 7 : 6}>
                  <PortfolioScoreLine ticker={r.ticker} />
                </td>
              </tr>
            ) : null}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

type Tone = "up" | "down" | "neu";
function Tag({ tone, children, title }: { tone: Tone; children: React.ReactNode; title?: string }) {
  return (
    <span className={`napkin-cyc-tag napkin-cyc-tag--${tone}`} title={title}>
      <i aria-hidden />
      {children}
    </span>
  );
}
const STATUS_LABEL: Partial<Record<Status, string>> = Object.fromEntries(STATUS_ROWS.map((r) => [r.id, r.label]));
const statusTone = (st: Status | null): Tone => (st === "deep_out" || st === "out" ? "down" : st === "hot" || st === "extreme_hot" ? "up" : "neu");
type Group = "leading" | "improving" | "weakening" | "lagging";
const GROUP_LABEL: Record<Group, string> = { leading: "Leading", improving: "Improving", weakening: "Weakening", lagging: "Lagging" };
const groupTone = (g: Group): Tone => (g === "leading" || g === "improving" ? "up" : "down");
type AllStock = Stock & { basket_id: string | null; basket: string | null };
const PAGE = 200;

/** Every stock with its three readings: industry now, industry 3–5Y, Sector Trend group. */
function AllStocks({
  pick,
  onClearPick,
  inds,
  baskets,
  bench,
  band,
}: {
  /** What was clicked above (an industry, a count, a Sector Trend group): narrows this table. */
  pick: Pick | null;
  onClearPick: () => void;
  inds: Ind[];
  baskets: Basket[];
  bench: { r3m: number | null; r1y: number | null } | null;
  band: number;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<AllStock[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [now, setNow] = useState<string[]>([]);
  const [lt, setLt] = useState<string[]>([]);
  const [grp, setGrp] = useState<string[]>([]);
  const [ma, setMa] = useState<"" | "up" | "down">("");
  const [capMin, setCapMin] = useState("");
  const [capMax, setCapMax] = useState("");
  const [vr, setVr] = useState<"" | "1" | "3" | "5" | "10" | "ranked">("");
  const [openT, setOpenT] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  // A click above opens the table on just those stocks, other filters cleared.
  const [seen, setSeen] = useState<Pick | null>(null);
  if (pick !== seen) {
    setSeen(pick);
    if (pick) {
      setOpen(true);
      setQ("");
      setNow([]);
      setLt([]);
      setGrp([]);
      setMa("");
      setCapMin("");
      setCapMax("");
      setVr("");
      setShown(PAGE);
    }
  }
  /** Change a filter and go back to the first page of rows. */
  const set = <T,>(f: (v: T) => void) => (v: T) => {
    f(v);
    setShown(PAGE);
  };
  // Out of favour or deep out of favour (3–5Y), upcycle or neutral now, basket rising vs the Nifty.
  const best = () => {
    setLt(["deep_out", "out"]);
    setNow(["up", "neu"]);
    setGrp(["leading", "improving"]);
    setShown(PAGE);
  };
  const isBest =
    [...lt].sort().join() === "deep_out,out" && [...now].sort().join() === "neu,up" && [...grp].sort().join() === "improving,leading";
  const clear = () => {
    setQ("");
    setNow([]);
    setLt([]);
    setGrp([]);
    setMa("");
    setCapMin("");
    setCapMax("");
    setVr("");
    setShown(PAGE);
    onClearPick();
  };

  useEffect(() => {
    if (!open || rows) return;
    let alive = true;
    void fetch("/api/cycle-map/stocks?all=1", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok: boolean; stocks?: AllStock[]; error?: string }) => {
        if (!alive) return;
        if (j.stocks) setRows(j.stocks);
        else setErr(j.error ?? "no data");
      })
      .catch((e) => alive && setErr(String(e)));
    return () => {
      alive = false;
    };
  }, [open, rows]);

  const byInd = useMemo(() => new Map(inds.map((r) => [r.industry, r])), [inds]);
  const groupOf = useMemo(() => {
    const m = new Map<string, Group>();
    if (bench?.r3m == null || bench.r1y == null) return m;
    for (const b of baskets) {
      const a3 = b.r3m! > bench.r3m;
      const a1 = b.r1y! >= bench.r1y;
      m.set(b.id, a3 && a1 ? "leading" : a3 ? "improving" : a1 ? "weakening" : "lagging");
    }
    return m;
  }, [baskets, bench]);
  const sigOf = (r: Ind | undefined): Signal | null => (!r || r.n < 3 ? null : r.score >= band ? "up" : r.score <= -band ? "down" : "neu");

  const list = useMemo(() => {
    if (!rows) return [];
    const needle = q.trim().toLowerCase();
    const lo = capMin.trim() ? Number(capMin) : null;
    const hi = capMax.trim() ? Number(capMax) : null;
    const pInd = pick?.industries?.length ? new Set(pick.industries) : null;
    const pBsk = pick?.baskets?.length ? new Set(pick.baskets) : null;
    const vMax = vr && vr !== "ranked" ? Number(vr) : null;
    return rows.filter((r) => {
      if (pInd && !(r.industry && pInd.has(r.industry))) return false;
      if (pBsk && !(r.basket_id && pBsk.has(r.basket_id))) return false;
      if (vr && !r.vrank) return false;
      if (vMax != null && r.vrank!.rank > vMax) return false;
      const ind = r.industry ? byInd.get(r.industry) : undefined;
      if (needle && !`${r.name} ${r.ticker} ${r.industry ?? ""} ${r.basket ?? ""}`.toLowerCase().includes(needle)) return false;
      if (now.length && !now.includes(sigOf(ind) ?? "")) return false;
      if (lt.length && !lt.includes(ind?.status ?? "")) return false;
      if (grp.length && !(r.basket_id && grp.includes(groupOf.get(r.basket_id) ?? ""))) return false;
      if (ma && r.above50 !== (ma === "up")) return false;
      if ((lo != null && Number.isFinite(lo)) || (hi != null && Number.isFinite(hi))) {
        if (r.mcap == null) return false;
        if (lo != null && Number.isFinite(lo) && r.mcap < lo) return false;
        if (hi != null && Number.isFinite(hi) && r.mcap > hi) return false;
      }
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, now, lt, grp, ma, capMin, capMax, vr, pick, byInd, groupOf]);

  return (
    <div className="vx-card mc-table-card cm-all" id="cm-all">
      <div className="vx-table-head">
        <span className="vx-label vx-label--title">All stocks</span>
        <span className="vx-hint">
          {open ? (rows ? `${list.length.toLocaleString("en-IN")} of ${rows.length.toLocaleString("en-IN")} · biggest first` : err ? `Could not load: ${err}` : "Loading…") : null}
          {!open ? (
            <button type="button" className="cm-count" onClick={() => setOpen(true)}>
              Show every stock with its three readings
            </button>
          ) : null}
        </span>
      </div>
      {open && rows ? (
        <>
          <div className="cm-all-filters">
            <button
              type="button"
              className={`cm-best${isBest ? " on" : ""}`}
              onClick={best}
              title="Industry 3–5Y: Out of favour + Deep out of favour · Industry now: Upcycle + Neutral · Sector Trend: Leading + Improving"
            >
              Best filter
            </button>
            <input
              type="search"
              className="cm-all-search"
              placeholder="Search stock, industry or basket"
              value={q}
              onChange={(e) => set(setQ)(e.target.value)}
            />
            <MultiPick
              label="Industry 3–5Y"
              allLabel="All"
              values={lt}
              options={STATUS_ROWS.map((r) => ({ id: r.id, label: r.label, title: r.rule }))}
              onChange={set(setLt)}
            />
            <MultiPick
              label="Industry now"
              allLabel="All"
              values={now}
              options={[
                { id: "up", label: "Upcycle" },
                { id: "neu", label: "Neutral" },
                { id: "down", label: "Downcycle" },
              ]}
              onChange={set(setNow)}
            />
            <MultiPick
              label="Sector Trend"
              allLabel="All"
              values={grp}
              options={(Object.keys(GROUP_LABEL) as Group[]).map((g) => ({ id: g, label: GROUP_LABEL[g] }))}
              onChange={set(setGrp)}
            />
            <label className="cm-cap" title="Market cap range, ₹ Cr">
              <span>Mcap ₹ Cr</span>
              <input inputMode="numeric" placeholder="Min" value={capMin} onChange={(e) => set(setCapMin)(e.target.value.replace(/[^\d.]/g, ""))} />
              <span>–</span>
              <input inputMode="numeric" placeholder="Max" value={capMax} onChange={(e) => set(setCapMax)(e.target.value.replace(/[^\d.]/g, ""))} />
            </label>
            <select
              value={vr}
              onChange={(e) => set(setVr)(e.target.value as typeof vr)}
              title="Value Ranking rank inside the stock's industry"
            >
              <option value="">Value rank: all</option>
              <option value="1">#1 in industry</option>
              <option value="3">Top 3</option>
              <option value="5">Top 5</option>
              <option value="10">Top 10</option>
              <option value="ranked">Ranked only</option>
            </select>
            <select value={ma} onChange={(e) => set(setMa)(e.target.value as "" | "up" | "down")} title="Stock's close vs its 50-day average">
              <option value="">50-day: all</option>
              <option value="up">Above</option>
              <option value="down">Below</option>
            </select>
            <button type="button" className="cm-clear" onClick={clear}>
              Clear
            </button>
            {pick ? (
              <span className="cm-pickchip" title={pick.industries?.length ? pick.industries.join("\n") : undefined}>
                {pick.title}
                <button type="button" className="cm-close" onClick={onClearPick} aria-label="Show all stocks">
                  ✕
                </button>
              </span>
            ) : null}
          </div>
          <table className="vx-table mc-table cm-stocks">
            <thead>
              <tr>
                <th>Stock</th>
                <th>Industry</th>
                <th className="num cm-vr" title="Value Ranking rank inside the stock's industry (Sales 3Y, ROCE 3Y, P/B)">Value rank</th>
                <th title="Industry breadth today">Industry now</th>
                <th title="Industry cycle: median 3Y / 5Y return">Industry 3–5Y</th>
                <th title="The stock's Sector Trend basket vs the Nifty 500">Sector Trend</th>
                <th className="num">Market cap</th>
                <th className="num" title="Latest close vs its 50-day average">vs 50-day</th>
                <th className="num">3M</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, shown).map((r) => {
                const ind = r.industry ? byInd.get(r.industry) : undefined;
                const sg = sigOf(ind);
                const g = r.basket_id ? groupOf.get(r.basket_id) : undefined;
                const web = websiteUrl(r.web);
                return (
                  <Fragment key={r.ticker}>
                  <tr
                    className={`vx-rank-row${openT === r.ticker ? " open" : ""}`}
                    title="Click for the Portfolio score"
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest("a,button")) return;
                      setOpenT((t) => (t === r.ticker ? null : r.ticker));
                    }}
                  >
                    <td>
                      <a className="vx-co" href={tradingviewUrl(r.ticker, r.market)} target="_blank" rel="noopener noreferrer">
                        {r.name}
                      </a>
                      <span className="vx-sub">
                        {r.ticker} · {r.market}
                        <a className="np-chip" href={napkinUrl(r.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                          NP
                        </a>
                        {web ? (
                          <a className="np-chip" href={web} target="_blank" rel="noopener noreferrer" title={r.web ?? ""}>
                            Web
                          </a>
                        ) : null}
                      </span>
                    </td>
                    <td className="pa-sector">
                      {r.industry ?? "—"}
                      {r.sector ? <small className="ind-sector">{r.sector}</small> : null}
                    </td>
                    <td className="num cm-vr">
                      <VRank r={r} />
                    </td>
                    <td>
                      {sg && ind ? (
                        <Tag tone={sg} title={`${ind.above} of ${ind.n} stocks above their 50-day average · score ${sc(ind.score)}`}>
                          {SIGNAL[sg].replace(/^[▲▼●] /, "")}
                        </Tag>
                      ) : (
                        <span className="vx-hint">—</span>
                      )}
                    </td>
                    <td>
                      {ind?.status && STATUS_LABEL[ind.status] ? (
                        <Tag tone={statusTone(ind.status)} title={`Median return a year: 3Y ${pct(ind.ret3y)} · 5Y ${pct(ind.ret5y)}`}>
                          {STATUS_LABEL[ind.status]}
                        </Tag>
                      ) : (
                        <span className="vx-hint">—</span>
                      )}
                    </td>
                    <td className="pa-sector">
                      {g ? <Tag tone={groupTone(g)}>{GROUP_LABEL[g]}</Tag> : <span className="vx-hint">—</span>}
                      {r.basket ? <small className="ind-sector">{r.basket}</small> : null}
                    </td>
                    <td className="num">{cr(r.mcap)}</td>
                    <td className="num">
                      {r.above50 == null ? "—" : <span className={`cm-ma cm-ma--${r.above50 ? "up" : "down"}`}>{r.above50 ? "Above" : "Below"}</span>}
                    </td>
                    <td className={`num ${r.ret3m == null ? "" : r.ret3m >= 0 ? "cm-pos" : "cm-neg"}`}>{pct(r.ret3m)}</td>
                  </tr>
                  {openT === r.ticker ? (
                    <tr className="vx-rank-open">
                      <td colSpan={9}>
                        <PortfolioScoreLine ticker={r.ticker} />
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {list.length > shown ? (
            <button type="button" className="cm-more" onClick={() => setShown((n) => n + PAGE)}>
              Show {Math.min(PAGE, list.length - shown)} more of {(list.length - shown).toLocaleString("en-IN")}
            </button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function IndList({ title, hint, rows, onPick }: { title: string; hint: string; rows: Ind[]; onPick: (p: Pick) => void }) {
  return (
    <div className="vx-card mc-table-card">
      <div className="vx-table-head" title={hint}>
            <span className="vx-label vx-label--title">{title}</span>
            <span className="vx-hint">{rows.length}</span>
          </div>
      {rows.length ? (
        <table className="vx-table mc-table">
          <thead>
            <tr>
              <th>Industry</th>
              <th className="num">Stocks</th>
              <th className="num" title="Breadth score now">Score</th>
              <th className="num" title="Median company return a year">3Y</th>
              <th className="num" title="Median company return a year">5Y</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.industry}>
                <td className="pa-sector">
                  <button type="button" className="vx-co cm-link" onClick={() => onPick({ title: r.industry, industries: [r.industry] })} title="Show its stocks below">
                    {r.industry}
                  </button>
                  <a className="cm-rank" href={rankUrl(r.industry)} target="_blank" rel="noopener noreferrer" title="Open in the ranking tool">
                    ↗
                  </a>
                  {r.sector ? <small className="ind-sector">{r.sector}</small> : null}
                </td>
                <td className="num" title={`${r.above} above, ${r.below} below their 50-day average`}>
                  {r.n}
                </td>
                <td className="num">{sc(r.score)}</td>
                <td className="num">{pct(r.ret3y)}</td>
                <td className="num">{pct(r.ret5y)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="vx-hint cm-none">None today</p>
      )}
    </div>
  );
}

export function CycleMapPanel() {
  const [data, setData] = useState<Resp | null>(null);
  const [pick, setPickState] = useState<Pick | null>(null);
  const setPick = (p: Pick) => {
    setPickState(p);
    window.setTimeout(() => document.getElementById("cm-all")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  useEffect(() => {
    let alive = true;
    void fetch("/api/cycle-map", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: Resp) => alive && setData(j))
      .catch((e) => alive && setData({ ok: false, error: String(e) }));
    return () => {
      alive = false;
    };
  }, []);

  const view = useMemo(() => {
    if (!data || !data.ok) return null;
    const { favour, minStocks } = data.rules.wind;
    const inds = data.industries.filter((r) => r.n >= minStocks);
    const sig = (r: Ind): Signal => (r.score >= favour ? "up" : r.score <= -favour ? "down" : "neu");
    // Short term (breadth) × long term (3Y / 5Y status).
    const cell = (st: Status, s: Signal) => inds.filter((r) => r.status === st && sig(r) === s);
    const unrated = inds.filter((r) => !STATUS_ROWS.some((x) => x.id === r.status));
    // Sector Trend quadrants vs the Nifty 500.
    const t = data.trend;
    const quad = t
      ? (() => {
          const b3 = t.bench.r3m ?? 0;
          const b1 = t.bench.r1y ?? 0;
          const q = (f: (x: Basket) => boolean) => t.baskets.filter(f);
          const improving = q((x) => x.r1y! < b1 && x.r3m! > b3);
          return [
            { id: "leading", label: "Leading", rule: "3M and 1Y above the Nifty", items: q((x) => x.r1y! >= b1 && x.r3m! > b3) },
            { id: "improving", label: "Improving", rule: "1Y below the Nifty, 3M above it", items: improving, entering: improving.filter((x) => (x.r1m ?? 0) > 0) },
            { id: "weakening", label: "Weakening", rule: "1Y above the Nifty, 3M below it", items: q((x) => x.r1y! >= b1 && x.r3m! <= b3) },
            { id: "lagging", label: "Lagging", rule: "3M and 1Y below the Nifty", items: q((x) => x.r1y! < b1 && x.r3m! <= b3) },
          ];
        })()
      : null;
    const bySize = (a: Ind, b: Ind) => b.score - a.score || b.n - a.n;
    return {
      inds,
      sig,
      cell,
      unrated,
      quad,
      turning: inds.filter((r) => (r.status === "deep_out" || r.status === "out") && sig(r) === "up").sort(bySize),
      rolling: inds.filter((r) => (r.status === "hot" || r.status === "extreme_hot") && sig(r) === "down").sort((a, b) => a.score - b.score),
      counts: { up: inds.filter((r) => sig(r) === "up").length, neu: inds.filter((r) => sig(r) === "neu").length, down: inds.filter((r) => sig(r) === "down").length },
    };
  }, [data]);

  const head = (
    <header className="vx-head">
      <div>
        <span className="vx-eyebrow">Market cycle · industry cycle · sector trend</span>
        <h2 className="vx-title">
          Cycle <span>Distribution</span>
        </h2>
      </div>
    </header>
  );
  if (!data)
    return (
      <section className="vx mc">
        {head}
        <div className="vx-card vx-empty">Building the cycle map…</div>
      </section>
    );
  if (!data.ok || !view)
    return (
      <section className="vx mc">
        {head}
        <div className="vx-card vx-empty vx-msg--err">Could not load: {data.ok ? "" : data.error}</div>
      </section>
    );

  const band = data.rules.wind.favour;
  const m = data.market;
  const mScore = m ? 1 + m.score : null;
  const mSig = m ? (m.score >= band ? "up" : m.score <= -band ? "down" : "neu") : null;
  const t = data.trend;
  const cols: Signal[] = ["down", "neu", "up"];

  return (
    <section className="vx mc">
      {head}
      <div className="vx-card mc-card">
        <BreadthChart inds={view.inds} market={mScore} band={band} />
        <p className="vx-hint mc-foot">
          <b>Market</b>:{" "}
          {m && mSig ? (
            <span className={`vx-pill vx-pill--signal-${mSig}`}>
              {SIGNAL[mSig as Signal]} {mScore!.toFixed(2)}
            </span>
          ) : (
            "—"
          )}{" "}
          {m ? `${m.above.toLocaleString("en-IN")} of ${m.n.toLocaleString("en-IN")} stocks above their 50-day average` : ""} ·{" "}
          <b>Industries</b> (3+ stocks): {view.counts.up} upcycle · {view.counts.neu} neutral · {view.counts.down} downcycle
          {data.as_of ? ` · as of ${data.as_of}` : ""}
        </p>
      </div>

      <div className="mc-tables">
        <div className="vx-card mc-table-card">
          <div className="vx-table-head" title="Rows: Industry Cycle (median 3Y / 5Y return a year). Columns: Market Cycle breadth today. Hover a count for its industries.">
            <span className="vx-label vx-label--title">Short term × long term</span>
            <span className="vx-hint">industries</span>
          </div>
          <table className="vx-table mc-table cm-matrix">
            <thead>
              <tr>
                <th>Industry cycle (3Y / 5Y)</th>
                {cols.map((c) => (
                  <th key={c} className="num">
                    {SIGNAL[c]}
                  </th>
                ))}
                <th className="num">All</th>
              </tr>
            </thead>
            <tbody>
              {STATUS_ROWS.map((st) => {
                const row = cols.map((c) => view.cell(st.id, c));
                const all = row.flat();
                return (
                  <tr key={st.id}>
                    <td title={st.rule}>
                      <span className={`vx-cyc vx-cyc--${st.id}`}>{st.label}</span>
                    </td>
                    {row.map((items, k) => (
                      <td
                        key={cols[k]}
                        className="num"
                        title={items.length ? `${st.label} · ${SIGNAL[cols[k]!]}:\n${names(items.map((r) => `${r.industry} (${r.n}) ${sc(r.score)}`))}\n\nClick for the stocks` : undefined}
                      >
                        {items.length ? (
                          <button
                            type="button"
                            className="cm-count"
                            onClick={() => setPick({ title: `${st.label} · ${SIGNAL[cols[k]!]}`, industries: items.map((r) => r.industry) })}
                          >
                            {items.length}
                          </button>
                        ) : (
                          "·"
                        )}
                      </td>
                    ))}
                    <td className="num">
                      {all.length ? (
                        <button type="button" className="cm-count" onClick={() => setPick({ title: st.label, industries: all.map((r) => r.industry) })}>
                          <b>{all.length}</b>
                        </button>
                      ) : (
                        <b>0</b>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {view.unrated.length ? (
            <p className="vx-hint cm-none" title={names(view.unrated.map((r) => r.industry))}>
              {view.unrated.length} industries without 3Y history not in the table
            </p>
          ) : null}
        </div>

        <div className="vx-card mc-table-card">
          <div className="vx-table-head"
            title={t ? `Sector Trend baskets with 3+ stocks, equal weight, vs Nifty 500 (3M ${pct(t.bench.r3m)}, 1Y ${pct(t.bench.r1y)})${t.as_of ? `, to ${t.as_of}` : ""}. Hover a count for its baskets.` : undefined}
          >
            <span className="vx-label vx-label--title">Sector Trend vs Nifty 500</span>
            <span className="vx-hint">baskets</span>
          </div>
          {view.quad ? (
            <table className="vx-table mc-table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Rule</th>
                  <th className="num">Baskets</th>
                  <th className="num">Stocks</th>
                </tr>
              </thead>
              <tbody>
                {view.quad.map((q) => (
                  <tr key={q.id}>
                    <td>
                      <b>{q.label}</b>
                      {q.entering ? (
                        <small className="ind-sector" title={`Also up over 1M (Sector Trend's "Entering an upcycle"):\n${names(q.entering.map((x) => x.label))}`}>
                          {q.entering.length ? (
                            <button
                              type="button"
                              className="cm-count"
                              onClick={() => setPick({ title: "Sector Trend · Entering upcycle", baskets: q.entering!.map((x) => x.id) })}
                            >
                              {q.entering.length} entering an upcycle (1M up)
                            </button>
                          ) : (
                            "0 entering an upcycle (1M up)"
                          )}
                        </small>
                      ) : null}
                    </td>
                    <td className="vx-hint">{q.rule}</td>
                    <td
                      className="num"
                      title={names(
                        [...q.items].sort((a, b) => (b.r3m ?? 0) - (a.r3m ?? 0)).map((x) => `${x.label} (${x.n}) 3M ${pct(x.r3m)} · 1Y ${pct(x.r1y)}`),
                      )}
                    >
                      {q.items.length ? (
                        <button type="button" className="cm-count" onClick={() => setPick({ title: `Sector Trend · ${q.label}`, baskets: q.items.map((x) => x.id) })}>
                          {q.items.length}
                        </button>
                      ) : (
                        0
                      )}
                    </td>
                    <td className="num">{q.items.reduce((a, x) => a + x.n, 0).toLocaleString("en-IN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="vx-hint cm-none">Sector Trend returns not ready yet</p>
          )}
        </div>
      </div>

      <div className="mc-tables cm-lists">
        <IndList
          title="Out of favour, now in an upcycle"
          hint="Industry Cycle Deep out of favour or Out of favour (3Y / 5Y), and Market Cycle breadth at Upcycle today. Click an industry for its stocks."
          rows={view.turning}
          onPick={setPick}
        />
        <IndList
          title="Hot, now in a downcycle"
          hint="Industry Cycle Hot or Extremely hot (3Y / 5Y), and Market Cycle breadth at Downcycle today. Click an industry for its stocks."
          rows={view.rolling}
          onPick={setPick}
        />
      </div>

      <div className="vx-card mc-table-card cm-common">
        <div
          className="vx-table-head"
          title="Stocks whose industry is Out of favour or Deep out of favour (3Y / 5Y) but in an Upcycle now, and whose Sector Trend basket is Improving (1Y below the Nifty 500, 3M above it). Entering upcycle: the basket is also up over 1M."
        >
          <span className="vx-label vx-label--title">Common stocks · out of favour, turning up, in an improving basket</span>
          <span className="vx-hint">
            {data.common.length} stock{data.common.length === 1 ? "" : "s"}
          </span>
        </div>
        {data.common.length ? <StockTable rows={data.common} basket /> : <p className="vx-hint cm-none">None today</p>}
      </div>

      <AllStocks
        pick={pick}
        onClearPick={() => setPickState(null)}
        inds={data.industries}
        baskets={t?.baskets ?? []}
        bench={t ? { r3m: t.bench.r3m, r1y: t.bench.r1y } : null}
        band={band}
      />
    </section>
  );
}
