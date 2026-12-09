"use client";

import { StockLinks } from "@/components/StockLinks";
import { applyStockFilter, StockFilterBar, useStockFilter } from "@/components/StockFilterBar";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { PageScanButton } from "@/components/PageScanButton";
import { tradingviewSymbol, tradingviewUrl, websiteUrl } from "@/lib/links";

type Screen = "multi" | "ipo" | "vcp" | "blue" | "cup" | "flat" | "dbl" | "htf" | "ihs" | "asc" | "bob" | "none";

type Row = {
  ticker: string;
  name: string;
  market: string;
  industry: string | null;
  sector: string | null;
  website: string | null;
  mcap_cr: number | null;
  price: number;
  day_pct: number | null;
  rel_vol: number | null;
  pivot: number | null;
  above_pct: number | null;
  base_weeks: number | null;
  rs: number | null;
  /** null: not breaking out, listed for its lockout rally. */
  screen: Screen | null;
  also: Screen[];
  /** Session the breakout printed (may be within the last 3 days). */
  breakout_date: string | null;
  lockout: { green: number; gain_pct: number; start: string; from_price: number; weeks: number; base_weeks: number } | null;
  chart: number[];
  base_from: number;
  /** Pattern turning points as [chart index, price]. */
  shapes?: Array<{ kind: Screen; pts: Array<[number, number]> }>;
};

type Data = {
  ok: boolean;
  error?: string;
  date: string | null;
  rows: Row[];
  universe: number;
  refreshing: number;
};

type Group = Screen | "lockout";
const SCREENS: { id: Group; label: string; hint?: string }[] = [
  {
    id: "multi",
    label: "Multi-year breakout",
  },
  {
    id: "ipo",
    label: "IPO base",
  },
  {
    id: "vcp",
    label: "VCP",
  },
  {
    id: "blue",
    label: "Blue sky",
  },
  {
    id: "cup",
    label: "Cup with handle",
    hint: "U-shaped base 12–35% deep, 7–65 weeks; the right side climbs back within 10% of the left high, then a 1–5 week handle pulls back ≤ 12% in the cup's upper half. Breakout: close above the handle high.",
  },
  {
    id: "flat",
    label: "Flat base",
    hint: "Sideways base of 5+ weeks, no more than 15% deep, after a 20%+ advance into it. Breakout: close above the base high.",
  },
  {
    id: "dbl",
    label: "Double bottom",
    hint: "W: two lows 2+ weeks apart, the second from 5% under to 2% over the first, with a middle peak 8%+ above them; 7–65 weeks. Breakout: first close above the middle peak.",
  },
  {
    id: "htf",
    label: "High tight flag",
    hint: "Price up 90%+ in 8 weeks or less, then a 3–5 week flag 10–25% deep. Breakout: close above the flag high.",
  },
  {
    id: "ihs",
    label: "Inverse H&S",
    hint: "Inverse head and shoulders: three lows, the middle (head) 3%+ under the two shoulders, which are within 8% of each other; the highs between them are 5%+ above the shoulders. Breakout: first close above the neckline through those highs. Rare.",
  },
  {
    id: "asc",
    label: "Ascending base",
    hint: "Three pullbacks of 8–22% over 8–18 weeks, each high and each low above the one before. Breakout: close above the third high. Rare.",
  },
  {
    id: "bob",
    label: "Base on base",
    hint: "A 5+ week base (≤ 25% deep) sitting on an earlier base: the earlier base (5+ weeks, 8–35% deep) broke out but advanced only 3–25% within 8 weeks, and the new base holds within 7% of its high. Breakout: close above the upper base.",
  },
  {
    id: "none",
    label: "No named screen",
  },
  {
    id: "lockout",
    label: "Lockout rallies",
  },
];
const inGroup = (r: Row, g: Group) =>
  g === "lockout" ? r.lockout != null : r.screen === g || (g !== "none" && r.also.includes(g));
const LABEL: Record<Screen, string> = {
  multi: "Multi-year",
  ipo: "IPO base",
  vcp: "VCP",
  blue: "Blue sky",
  cup: "Cup with handle",
  flat: "Flat base",
  dbl: "Double bottom",
  htf: "High tight flag",
  ihs: "Inverse H&S",
  asc: "Ascending base",
  bob: "Base on base",
  none: "Other",
};


const num = (v: number) => v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pivotFmt = (v: number) => Math.round(v).toLocaleString("en-IN");
const shortDay = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

function Spark({ r, group }: { r: Row; group: Group }) {
  const W = 300;
  const H = 90;
  const pts = r.chart;
  // The section's pattern, else the stock's first one (e.g. a VCP that is also a cup).
  const shape = r.shapes?.find((sh) => sh.kind === group) ?? r.shapes?.[0] ?? null;
  if (pts.length < 2) return <div className="bo-spark" />;
  const shapeVals = shape ? shape.pts.map((p) => p[1]) : [];
  const lo = Math.min(...pts, ...shapeVals, r.pivot ?? Infinity);
  const hi = Math.max(...pts, ...shapeVals, r.pivot ?? -Infinity);
  const span = hi - lo || 1;
  const x = (i: number) => 3 + (i / (pts.length - 1)) * (W - 6);
  const y = (v: number) => 5 + (1 - (v - lo) / span) * (H - 10);
  const d = pts.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const up = pts[pts.length - 1]! >= pts[0]!;
  const bx = x(r.base_from);
  // Base box: from the pivot down to the lowest close inside the base (lockout: the run's range).
  const baseLow = Math.min(...pts.slice(r.base_from));
  const py = y(r.pivot ?? Math.max(...pts.slice(r.base_from)));
  const by = y(baseLow);
  const ex = x(pts.length - 1);
  const ey = y(pts[pts.length - 1]!);
  return (
    <svg className={`bo-spark ${up ? "up" : "down"}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
      <rect className="bo-base" x={bx} y={py} width={W - 3 - bx} height={Math.max(2, by - py)} />
      {r.pivot != null ? <line className="bo-pivot" x1={0} x2={W} y1={py} y2={py} vectorEffect="non-scaling-stroke" /> : null}
      <path className="bo-line" d={d} vectorEffect="non-scaling-stroke" />
      {shape ? (
        <path
          className="bo-shape"
          d={shape.pts.map(([i, v], k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("")}
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      <circle className="bo-end" cx={ex} cy={ey} r={3.2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Card({ r, asOf, group }: { r: Row; asOf: string | null; group: Group }) {
  // The other screens this stock fits: never the section it is shown in (a VCP
  // in the Cup section reads "also VCP", not "also Cup with handle").
  const others = [...(r.screen && r.screen !== "none" ? [r.screen] : []), ...r.also].filter((x) => x !== group);
  const web = websiteUrl(r.website);
  const tv = tradingviewUrl(r.ticker, r.market);
  const up = (r.day_pct ?? 0) >= 0;
  // Today's close vs the pivot (an earlier-session breakout may have moved on since).
  const ap = r.above_pct;
  const where = ap == null ? null : Math.abs(ap) < 1 ? "at its pivot" : ap < 0 ? `${Math.round(-ap)}% under it` : `${Math.round(ap)}% above it`;
  const extended = ap != null && ap > 5;
  const lockout = r.lockout ? `${r.lockout.green}/8 green weeks · +${Math.round(r.lockout.gain_pct)}% since ${shortDay(r.lockout.start)} · out of a ${r.lockout.base_weeks}-week base` : null;
  const brokeEarlier = r.breakout_date && asOf && r.breakout_date !== asOf;
  return (
    <article className="bo-card">
      <div className="bo-l1">
        <a className="bo-tk" href={tv} target="_blank" rel="noopener noreferrer">
          {r.ticker}
        </a>
        <span className="bo-px">
          {num(r.price)}{" "}
          <span className={up ? "pos" : "neg"}>{r.day_pct == null ? "" : `${up ? "+" : ""}${r.day_pct.toFixed(2)}%`}</span>
        </span>
      </div>
      <div className="bo-l2">
        <a className="bo-name" title={r.name} href={tv} target="_blank" rel="noopener noreferrer">
          {r.name}
        </a>
        {r.rel_vol != null ? (
          <span className="bo-rv">Rel vol {r.rel_vol >= 10 ? Math.round(r.rel_vol) : r.rel_vol.toFixed(1)}× so far</span>
        ) : null}
      </div>
      <a className="bo-chart" href={tv} target="_blank" rel="noopener noreferrer" title="Open chart in TradingView">
        <Spark r={r} group={group} />
      </a>
      <div className="bo-facts">
        {r.pivot != null ? (
          <>
            <span>pivot {pivotFmt(r.pivot)}</span>
            <span>{r.base_weeks}-week base</span>
            <span title={extended ? "Extended: more than 5% above the pivot, past the usual buy range" : undefined}>
              {where}
              {extended ? " · extended" : ""}
            </span>
            {brokeEarlier ? <span>broke {shortDay(r.breakout_date!)}</span> : null}
          </>
        ) : (
          <span>Lockout rally: {lockout}</span>
        )}
        {r.rs != null ? <span>RS {r.rs}</span> : null}
        {others.map((a) => (
          <b key={a}>also {LABEL[a]}</b>
        ))}
        {r.pivot != null && r.lockout ? <b title={lockout ?? ""}>also Lockout {r.lockout.green}/8</b> : null}
      </div>
      <div className="bo-l4">
        <span className="bo-ind" title={[r.industry, r.sector].filter(Boolean).join(" · ")}>
          {r.industry ?? "—"}
          {/* Sector and exchange share the second line: every footer is two lines. */}
          <small className="ind-sector">
            {[r.sector && r.sector !== r.industry ? r.sector : null, r.market !== "NSE" ? r.market : null].filter(Boolean).join(" · ") || "\u00a0"}
          </small>
        </span>
        <StockLinks ticker={r.ticker} />
        {web ? (
          <a className="np-chip" href={web} target="_blank" rel="noopener noreferrer" title={r.website ?? ""}>
            Web
          </a>
        ) : null}
      </div>
    </article>
  );
}

/** TradingView watchlist import: one EXCHANGE:SYMBOL per line. */
function download(label: string, rows: Row[], date: string | null) {
  const lines = rows.map((r) => tradingviewSymbol(r.ticker, r.market)).filter(Boolean);
  const blob = new Blob([lines.join("\n") + "\n"], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${date ?? "today"}.txt`;
  a.click();
  // Revoking in the same tick can cancel the download in Safari/Firefox.
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Indeterminate scan bar: the API is one request with no progress events, so show motion + elapsed time. */
function ScanProgress({ label = "Scanning for breakouts…" }: { label?: string }) {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const id = setInterval(() => setSecs(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="vx-card bo-scan" role="status" aria-live="polite">
      <div className="bo-scan-meta">
        <span className="bo-scan-label">{label}</span>
        <span className="bo-scan-time">{secs}s</span>
      </div>
      <div className="bo-scan-track" role="progressbar" aria-label="Scanning for breakouts" aria-busy="true">
        <span />
      </div>
    </div>
  );
}

/**
 * Breakouts page: stocks closing today at or just above the top of a base,
 * grouped by screen (Multi-year breakout, VCP, Blue sky, No named screen).
 */
export function BreakoutsPanel() {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  /** Market cap (₹ Cr, "" = no limit), industry, exchange. No hard mcap floor in the scan. */
  const [f, setF] = useStockFilter("breakouts");
  const filterRows = useMemo(
    () => (data?.rows ?? []).map((r) => ({ mcap: r.mcap_cr, industry: r.industry, market: r.market })),
    [data],
  );
  const [only, setOnly] = useState<Group | "all">("all");

  /** A failed rescan: keep the last good results on screen and say so above them. */
  const [rescanError, setRescanError] = useState<string | null>(null);

  const startScan = useCallback(() => {
    setLoading(true);
    setRescanError(null);
  }, []);
  const rescan = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let live = true;
    void fetch("/api/breakouts", { cache: "no-store" })
      .then(async (r) => {
        const j = (await r.json().catch(() => null)) as Data | null;
        if (!j) throw new Error(`Server returned ${r.status}`);
        if (!j.ok) throw new Error(j.error || `Server returned ${r.status}`);
        return j;
      })
      .then((j) => {
        if (!live) return;
        setData(j);
        setRescanError(null);
      })
      .catch((e: unknown) => {
        if (!live) return;
        const msg = e instanceof Error ? e.message : String(e);
        // First load failed: show the error page. Rescan failed: keep what we had.
        setData((prev) => (prev?.ok ? prev : { ok: false, error: msg, date: null, rows: [], universe: 0, refreshing: 0 }));
        setRescanError(msg);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [reloadKey]);

  const rows = useMemo(
    () => applyStockFilter(data?.rows ?? [], f, (r) => ({ mcap: r.mcap_cr, industry: r.industry, market: r.market })),
    [data, f],
  );

  if (!data || (!data.ok && loading)) return <ScanProgress />;
  if (!data.ok)
    return (
      <div className="vx-card vx-empty vx-msg--err bo-err">
        <span>Could not load: {data.error}</span>
        <button type="button" className="vx-btn" onClick={rescan}>
          Try again
        </button>
      </div>
    );

  const date = data.date
    ? new Date(`${data.date}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    : "—";

  return (
    <div className="bo-page">
      <div className="bo-hero">
        <div>
          <h2 className="bo-title">Breakouts</h2>
          <p className="bo-lede">
            {date} · closing at or just above the top of a base · <b>{rows.filter((r) => r.screen != null).length}</b> of{" "}
            {data.rows.filter((r) => r.screen != null).length} breakouts and <b>{rows.filter((r) => r.lockout).length}</b> lockout rallies from{" "}
            {data.universe.toLocaleString("en-IN")} stocks
            {data.refreshing ? ` · ${data.refreshing} price series updating` : ""}
          </p>
        </div>
        <div className="bo-filters">
          <StockFilterBar value={f} onChange={setF} rows={filterRows}>
            <PageScanButton busy={loading} onStart={startScan} onScanned={rescan} title="Rescan" />
          </StockFilterBar>
        </div>
      </div>

      {loading ? <ScanProgress label="Rescanning for breakouts…" /> : null}
      {!loading && rescanError ? (
        <div className="vx-card vx-empty vx-msg--err">Rescan failed: {rescanError} · showing the previous results.</div>
      ) : null}

      <nav className="bo-tabs" aria-label="Screens">
        <button type="button" className={only === "all" ? "on" : undefined} onClick={() => setOnly("all")}>
          All <span>{rows.filter((r) => r.screen != null).length}</span>
        </button>
        {SCREENS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`bo-tab--${s.id}${only === s.id ? " on" : ""}`}
            title={s.hint}
            onClick={() => setOnly(s.id)}
          >
            {s.label} <span>{rows.filter((r) => inGroup(r, s.id)).length}</span>
          </button>
        ))}
      </nav>

      <div className="bo-groups">
      {SCREENS.filter((s) => only === "all" || only === s.id).map((s) => {
        const list = rows.filter((r) => inGroup(r, s.id));
        if (!list.length) return null;
        return (
          <section key={s.id} className="bo-group" style={{ "--n": Math.min(list.length, 6) } as CSSProperties}>
            <div className="bo-group-head">
              <span className="bo-group-title" title={s.hint}>
                {s.label}
              </span>
              <span className="bo-count">{list.length}</span>
              <button
                type="button"
                className="bo-dl"
                title="Download as a TradingView watchlist"
                aria-label={`Download ${s.label}`}
                onClick={() => download(s.label, list, data.date)}
              >
                <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
                  <path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
            <div className="bo-grid">
              {list.map((r) => (
                <Card key={r.ticker} r={r} asOf={data.date} group={s.id} />
              ))}
            </div>
          </section>
        );
      })}
      </div>
      {/* Also covers a selected tab whose group is empty (it used to render nothing). */}
      {!rows.some((r) => SCREENS.some((s) => (only === "all" || only === s.id) && inGroup(r, s.id))) ? (
        <div className="vx-card vx-empty">No breakouts today with these filters.</div>
      ) : null}
    </div>
  );
}
