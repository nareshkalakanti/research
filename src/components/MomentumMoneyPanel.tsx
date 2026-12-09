"use client";

import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PageScanButton } from "@/components/PageScanButton";
import { applyStockFilter, StockFilterBar, useStockFilter } from "@/components/StockFilterBar";
import { napkinUrl, tradingviewUrl } from "@/lib/links";
import type { MmResult, MmRow } from "@/lib/momentum-money";

type Data = (MmResult & { ok: true }) | { ok: false; error: string };

const GAINS = [100, 150, 200, 300, 500];

const pct = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString("en-IN", { maximumFractionDigits: 2 }));
const cr = (v: number | null) => (v == null ? "—" : Math.round(v).toLocaleString("en-IN"));
const listed = (iso: string | null) =>
  iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).replace(/\//g, "-") : "—";

/** Winners table as CSV (opens in Excel). */
function exportCsv(year: number, rows: MmRow[]) {
  const head = ["Symbol", "Date of Listing", "YoY Change %", "Gains from 52wk Low %", "Industry", "Market Cap (Cr)"];
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = rows.map((r) =>
    [r.ticker, listed(r.listing_date), r.yoy_pct ?? "", r.gain_pct, r.industry ?? "", r.mcap_cr != null ? Math.round(r.mcap_cr) : ""]
      .map((v) => esc(String(v)))
      .join(","),
  );
  const blob = new Blob([[head.join(","), ...lines].join("\n") + "\n"], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `yearly-winners-${year}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function Sym({ r }: { r: MmRow }) {
  return (
    <span className="mm-sym">
      <a href={tradingviewUrl(r.ticker, r.market)} target="_blank" rel="noopener noreferrer">
        {r.ticker}
      </a>
      {r.market !== "NSE" ? <span className="mm-exch">{r.market}</span> : null}
      <ReviewPlusButton ticker={r.ticker} />
      <a className="np-chip" href={napkinUrl(r.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
        NP
      </a>
    </span>
  );
}

const NOW_YEAR = new Date().getFullYear();
/** Latest (current year) + prior two years only. */
const MM_YEAR_OPTS: Array<{ year: number; label: string }> = [
  { year: NOW_YEAR, label: "Latest" },
  { year: NOW_YEAR - 1, label: String(NOW_YEAR - 1) },
  { year: NOW_YEAR - 2, label: String(NOW_YEAR - 2) },
];

/** Money & Momentum: the year's winners (biggest gains from the 52-week low), nothing else. */
export function MomentumMoneyPanel() {
  const [year, setYear] = useState<number>(NOW_YEAR);
  const [data, setData] = useState<Data | null>(null);
  const [scanning, setScanning] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [f, setF] = useStockFilter("momentum-money", { min: "200", exch: "NSE" });
  const [minGain, setMinGain] = useState(200);

  const rescan = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let live = true;
    setScanning(true);
    void fetch(`/api/momentum-money?year=${year}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: Data) => {
        if (live) setData(j);
      })
      .catch((e) => {
        if (live) setData({ ok: false, error: String(e) });
      })
      .finally(() => {
        if (live) setScanning(false);
      });
    return () => {
      live = false;
    };
  }, [year, reloadKey]);

  const gainRows = useMemo(() => (data?.ok ? data.rows.filter((r) => r.gain_pct >= minGain) : []), [data, minGain]);
  const filterRows = useMemo(() => gainRows.map((r) => ({ mcap: r.mcap_cr, industry: r.industry, market: r.market })), [gainRows]);
  const rows = useMemo(
    () => applyStockFilter(gainRows, f, (r) => ({ mcap: r.mcap_cr, industry: r.industry, market: r.market })),
    [gainRows, f],
  );
  const loading = !data || (data.ok && data.year !== year) || scanning;

  return (
    <section className="vx mm">
      <header className="vx-head">
        <div>
          <span className="vx-eyebrow">The year&rsquo;s biggest gainers from their 52-week low</span>
          <h2 className="vx-title">
            Money <span>&amp; Momentum</span>
          </h2>
        </div>
        <div className="vx-actions">
          <PageScanButton
            busy={scanning}
            onScanned={rescan}
            title="Rebuild winners from saved daily bars"
          />
        </div>
      </header>
      <div className="mm-winners">
        <StockFilterBar value={f} onChange={setF} rows={filterRows} />
        <div className="mm-filters">
          <label className="vx-field">
            <span className="vx-label">Year</span>
            <select
              value={year}
              onChange={(e) => {
                setData(null);
                setYear(Number(e.target.value));
              }}
            >
              {MM_YEAR_OPTS.map((o) => (
                <option key={o.year} value={o.year}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="vx-field">
            <span className="vx-label">Min gain %</span>
            <select value={minGain} onChange={(e) => setMinGain(Number(e.target.value))}>
              {GAINS.map((v) => (
                <option key={v} value={v}>
                  {v}%
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="mm-export" disabled={!rows.length} onClick={() => exportCsv(year, rows)}>
            Export to Excel
          </button>
        </div>

        {loading ? (
          <div className="vx-card vx-empty">Finding the {year} winners…</div>
        ) : !data.ok ? (
          <div className="vx-card vx-empty vx-msg--err">Could not load: {data.error}</div>
        ) : (
          <>
            <h3 className="mm-h">
              Winners {year} <span>{rows.length} stocks with {minGain}%+ gains from the 52-week low</span>
            </h3>
            <div className="mm-wrap">
              <table className="vx-table mm-table">
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Date of Listing</th>
                    <th className="num">YoY Change</th>
                    <th className="num">Gains from 52wk Low</th>
                    <th>Industry</th>
                    <th className="num">Market Cap (₹ Cr)</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.ticker}>
                      <td>
                        <Sym r={r} />
                      </td>
                      <td>{listed(r.listing_date)}</td>
                      <td className={`num ${r.yoy_pct != null && r.yoy_pct < 0 ? "neg" : ""}`}>{pct(r.yoy_pct)}</td>
                      <td className="num pos">{pct(r.gain_pct)}</td>
                      <td>
                        {r.industry ?? "—"}
                        {r.sector && r.sector !== r.industry ? <small className="ind-sector">{r.sector}</small> : null}
                      </td>
                      <td className="num">{cr(r.mcap_cr)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
