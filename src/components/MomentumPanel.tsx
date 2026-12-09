"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { applyStockFilter, StockFilterBar, useStockFilter } from "@/components/StockFilterBar";
import { napkinUrl, tradingviewUrl } from "@/lib/links";

/**
 * Momentum: industries ranked by the share of their stocks up more than 50%
 * over the period (3M / 6M / 1Y). Stocks come from the Trend baskets with their
 * period return; the shared stock filter (≥ ₹200 Cr to start) picks which count.
 */

const RANGES = ["3M", "6M", "1Y"] as const;
type Range = (typeof RANGES)[number];
const UP = 50;
/** Industries with fewer stocks than this (after the filter) are left out: one runner in two is no theme. */
const MIN_STOCKS = 3;

type StockRow = {
  ticker: string;
  name: string;
  market: string;
  sector: string | null;
  industry: string | null;
  mcap_cr: number | null;
  price: number | null;
  window_pct: number | null;
  sector_label: string;
};

type Group = {
  name: string;
  sector: string | null;
  n: number;
  up: StockRow[];
  share: number;
  median: number | null;
};

const pct = (v: number | null, d = 1) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`);
const cr = (v: number | null) => (v == null ? "—" : `₹${Math.round(v).toLocaleString("en-IN")} Cr`);

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function MomentumPanel() {
  const [range, setRange] = useState<Range>("6M");
  const [data, setData] = useState<Partial<Record<Range, { asOf: string | null; rows: StockRow[] }>>>({});
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [f, setF] = useStockFilter("momentum", { min: "200" });

  useEffect(() => {
    if (data[range]) return;
    let live = true;
    void (async () => {
      try {
        const res = await fetch(`/api/sector-rotation?top=1&range=${range}`, { cache: "no-store" });
        const j = (await res.json()) as { ok?: boolean; error?: string; as_of?: string | null; rows?: StockRow[] };
        if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
        if (!live) return;
        setErr(null);
        setData((cur) => ({ ...cur, [range]: { asOf: j.as_of ?? null, rows: j.rows ?? [] } }));
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [range, data]);

  const cur = data[range];
  const all = cur?.rows ?? null;
  const filterRows = useMemo(
    () => (all ?? []).map((r) => ({ mcap: r.mcap_cr, industry: r.sector_label, market: r.market })),
    [all],
  );
  const rows = useMemo(
    () => (all ? applyStockFilter(all, f, (r) => ({ mcap: r.mcap_cr, industry: r.sector_label, market: r.market })) : null),
    [all, f],
  );

  const { groups, counted, upTotal } = useMemo(() => {
    const by = new Map<string, StockRow[]>();
    let counted = 0;
    for (const r of rows ?? []) {
      if (r.window_pct == null) continue;
      counted += 1;
      by.set(r.sector_label, [...(by.get(r.sector_label) ?? []), r]);
    }
    const groups: Group[] = [];
    let upTotal = 0;
    for (const [name, list] of by) {
      if (list.length < MIN_STOCKS) continue;
      const up = list.filter((r) => r.window_pct! > UP).sort((a, b) => b.window_pct! - a.window_pct!);
      if (!up.length) continue;
      upTotal += up.length;
      const sectors = new Map<string, number>();
      for (const r of list) if (r.sector) sectors.set(r.sector, (sectors.get(r.sector) ?? 0) + 1);
      groups.push({
        name,
        sector: [...sectors.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
        n: list.length,
        up,
        share: up.length / list.length,
        median: median(list.map((r) => r.window_pct!)),
      });
    }
    groups.sort((a, b) => b.share - a.share || b.up.length - a.up.length || (b.median ?? -999) - (a.median ?? -999));
    return { groups, counted, upTotal };
  }, [rows]);

  const toggle = (name: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  return (
    <section className="vx mo">
      <header className="vx-head">
        <div>
          <span className="vx-eyebrow">Industries where stocks have run more than {UP}%</span>
          <h2 className="vx-title">
            Momentum <span>Leaders</span>
          </h2>
          {cur ? (
            <p className="vx-hint">
              {upTotal.toLocaleString("en-IN")} stocks up {UP}%+ in {groups.length} industries · of {counted.toLocaleString("en-IN")} with a {range} return
              {cur.asOf ? ` · as of ${cur.asOf}` : ""}
            </p>
          ) : null}
        </div>
        <div className="vx-actions">
          <div className="vx-tabs" role="tablist" aria-label="Period">
            {RANGES.map((r) => (
              <button key={r} type="button" role="tab" aria-selected={range === r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>
                {r}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="vx-card vx-filters">
        <StockFilterBar value={f} onChange={setF} rows={filterRows} />
      </div>

      <div className="vx-card vx-table-card">
        <div className="vx-scroll">
          <table className="vx-table mo-table">
            <thead>
              <tr>
                <th className="num mo-rank">#</th>
                <th>Industry</th>
                <th title={`Share of the industry's stocks (in the filter, with a ${range} return) up more than ${UP}%`}>Up {UP}%+</th>
                <th className="num" title={`Median ${range} return of all the industry's stocks in the filter`}>
                  Median
                </th>
                <th>Biggest movers</th>
              </tr>
            </thead>
            <tbody>
              {err ? (
                <tr>
                  <td colSpan={5} className="vx-empty vx-msg--err">
                    Could not load: {err}
                  </td>
                </tr>
              ) : !cur ? (
                <tr>
                  <td colSpan={5} className="vx-empty">
                    Loading {range} returns…
                  </td>
                </tr>
              ) : !groups.length ? (
                <tr>
                  <td colSpan={5} className="vx-empty">
                    No industry with {MIN_STOCKS}+ stocks has a stock up {UP}%+ in these filters.
                  </td>
                </tr>
              ) : (
                groups.map((g, i) => {
                  const isOpen = open.has(g.name);
                  return (
                    <Fragment key={g.name}>
                      <tr className={isOpen ? "mo-row open" : "mo-row"} onClick={() => toggle(g.name)} aria-expanded={isOpen}>
                        <td className="num mo-rank">{i + 1}</td>
                        <td>
                          <span className="mo-ind">
                            <svg className="mo-caret" viewBox="0 0 12 12" aria-hidden="true">
                              <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            {g.name}
                          </span>
                          {g.sector && g.sector !== g.name ? <small className="mo-sec">{g.sector}</small> : null}
                        </td>
                        <td>
                          <span className="mo-share" title={`${g.up.length} of ${g.n} stocks up more than ${UP}% over ${range}`}>
                            <span className="mo-bar">
                              <span style={{ width: `${Math.round(g.share * 100)}%` }} />
                            </span>
                            <b>{Math.round(g.share * 100)}%</b>
                            <small>
                              {g.up.length} of {g.n}
                            </small>
                          </span>
                        </td>
                        <td className={`num mo-med ${g.median == null ? "" : g.median >= 0 ? "pos" : "neg"}`}>{pct(g.median)}</td>
                        <td>
                          <span className="mo-movers">
                            {g.up.slice(0, 3).map((r) => (
                              <span key={r.ticker} className="mo-chip" title={`${r.name} · ${pct(r.window_pct)} over ${range}`}>
                                {r.ticker} <b>{pct(r.window_pct, 0)}</b>
                              </span>
                            ))}
                            {g.up.length > 3 ? <span className="mo-more">+{g.up.length - 3}</span> : null}
                          </span>
                        </td>
                      </tr>
                      {isOpen ? (
                        <tr className="mo-detail">
                          <td />
                          <td colSpan={4}>
                            <ul className="mo-stocks">
                              {g.up.map((r) => (
                                <li key={r.ticker}>
                                  <span className="mo-st-name">
                                    <a href={tradingviewUrl(r.ticker, r.market)} target="_blank" rel="noopener noreferrer" title="Open chart in TradingView">
                                      {r.name}
                                    </a>
                                    <small>
                                      {r.ticker}
                                      {r.market !== "NSE" ? <em>{r.market}</em> : null}
                                      <a className="np-chip" href={napkinUrl(r.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                                        NP
                                      </a>
                                    </small>
                                  </span>
                                  <span className="mo-st-cap">{cr(r.mcap_cr)}</span>
                                  <b className="mo-st-ret pos">{pct(r.window_pct)}</b>
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
