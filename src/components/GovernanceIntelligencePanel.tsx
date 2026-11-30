"use client";

import { useEffect, useMemo, useState } from "react";
import { MultiPick } from "@/components/FilterBar";
import {
  MarketCapRangeBar,
  MCAP_RANGE_STEPS,
  mcapBoundsNarrowed,
  mcapCrToIndex,
  resolveMcapBounds,
  type McapExactBounds,
} from "@/components/MarketCapRangeBar";
import { napkinUrl } from "@/lib/links";
import { formatMcap } from "@/lib/types";

type Row = {
  ticker: string;
  market: string;
  name: string;
  sector: string | null;
  industry: string | null;
  market_cap_cr: number | null;
  total_directors: number;
  externally_connected_directors: number;
  connected_companies: number;
  larger_connected_companies: number;
  larger_connected_directors: number;
  largest_connected_mcap: number | null;
  external_share_pct: number | null;
  board_score: number | null;
  revenue_cagr: number | null;
  roce: number | null;
  eps_cagr: number | null;
  score: number | null;
  rank: number | null;
  scored: boolean;
  sc: string;
  tv: string;
  web: string | null;
};

type Stats = {
  total: number;
  ranked: number;
  with_board_score: number;
  with_financials: number;
  missing_revenue: number;
  missing_roce: number;
  missing_eps: number;
};

type ApiResponse = {
  ok?: boolean;
  error?: string;
  rows: Row[];
  stats: Stats;
};

const MCAP_DEFAULT_MAX = MCAP_RANGE_STEPS.findIndex((s) => s.value === 1000);

function pct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const s = `${Math.abs(v).toFixed(1)}%`;
  return v < 0 ? `-${s}` : s;
}

function scoreNum(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function csvCell(v: string | number | null | undefined): string {
  if (v == null) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, "\"\"")}"` : s;
}

export function GovernanceIntelligencePanel() {
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [industries, setIndustries] = useState<string[]>([]);
  const [mcapMinIndex, setMcapMinIndex] = useState(0);
  const [mcapMaxIndex, setMcapMaxIndex] = useState(MCAP_DEFAULT_MAX > 0 ? MCAP_DEFAULT_MAX : 3);
  const [mcapExact, setMcapExact] = useState<McapExactBounds | null>({ minCr: 0, maxCr: 1000 });
  const mcapBounds = useMemo(
    () => resolveMcapBounds(mcapMinIndex, mcapMaxIndex, mcapExact),
    [mcapMinIndex, mcapMaxIndex, mcapExact],
  );
  const [data, setData] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q), 250);
    return () => window.clearTimeout(t);
  }, [q]);

  async function load() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (debouncedQ.trim()) params.set("q", debouncedQ.trim());
      if (mcapBounds.minCr != null) params.set("mcapMin", String(mcapBounds.minCr));
      if (mcapBounds.maxCr != null) params.set("mcapMax", String(mcapBounds.maxCr));
      const res = await fetch(`/api/governance-intelligence?${params.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as ApiResponse;
      if (!res.ok || json.ok === false) {
        throw new Error(json.error || `Governance intelligence failed (${res.status})`);
      }
      setData(json);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setData(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [debouncedQ, mcapBounds.minCr, mcapBounds.maxCr]);

  const narrowed = mcapBoundsNarrowed(mcapBounds.minCr, mcapBounds.maxCr) &&
    ((mcapBounds.minCr ?? 0) > 0 || mcapBounds.maxCr !== 1000);

  const allRows = data?.rows ?? [];
  const industryOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of allRows) {
      const key = row.industry?.trim();
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([id, count]) => ({ id, label: id, count }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [allRows]);
  const rows = useMemo(
    () =>
      !industries.length
        ? allRows
        : allRows.filter((row) => row.industry && industries.includes(row.industry)),
    [allRows, industries],
  );
  const stats = data?.stats;
  const filteredStats = useMemo(
    () => ({
      with_board_score: rows.filter((row) => row.board_score != null).length,
      with_financials: rows.filter((row) => row.revenue_cagr != null && row.roce != null && row.eps_cagr != null).length,
      missing_revenue: rows.filter((row) => row.revenue_cagr == null).length,
      missing_roce: rows.filter((row) => row.roce == null).length,
      missing_eps: rows.filter((row) => row.eps_cagr == null).length,
      ranked: rows.filter((row) => row.scored).length,
    }),
    [rows],
  );

  function downloadCsv() {
    const header = [
      "rank",
      "ticker",
      "market",
      "name",
      "sector",
      "industry",
      "market_cap_cr",
      "larger_connected_companies",
      "connected_companies",
      "larger_connected_directors",
      "externally_connected_directors",
      "total_directors",
      "external_share_pct",
      "board_score",
      "revenue_cagr",
      "roce",
      "eps_cagr",
      "score",
      "scored",
      "sc",
      "tv",
      "web",
    ];
    const lines = [
      header.join(","),
      ...rows.map((row) =>
        [
          row.rank,
          row.ticker,
          row.market,
          row.name,
          row.sector,
          row.industry,
          row.market_cap_cr,
          row.larger_connected_companies,
          row.connected_companies,
          row.larger_connected_directors,
          row.externally_connected_directors,
          row.total_directors,
          row.external_share_pct,
          row.board_score,
          row.revenue_cagr,
          row.roce,
          row.eps_cagr,
          row.score,
          row.scored ? 1 : 0,
          row.sc,
          row.tv,
          row.web,
        ]
          .map(csvCell)
          .join(","),
      ),
    ];
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "governance-intelligence.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div className="panel govi-page">
      <div className="vx-card govi-hero">
        <div>
          <h2>Governance Intelligence</h2>
          <p className="vx-hint">
            Find smaller listed companies with unusually strong boards and decent financials. Final rank = summed ranks of
            larger-company links, external director share, board score, revenue CAGR, ROCE and EPS CAGR.
          </p>
        </div>
        {stats ? (
          <div className="govi-stats">
            <span>
              <strong>{rows.length.toLocaleString()}</strong> in universe
            </span>
            <span>
              <strong>{filteredStats.ranked.toLocaleString()}</strong> ranked
            </span>
            <span>
              <strong>{filteredStats.with_board_score.toLocaleString()}</strong> with board score
            </span>
            <span>
              <strong>{filteredStats.with_financials.toLocaleString()}</strong> with financial overlay
            </span>
          </div>
        ) : null}
      </div>

      <div className="vx-card govi-filters">
        <div className="govi-filter-top">
          <label className="field grow">
            <span>Search</span>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Company, ticker, sector, industry…"
              aria-label="Search governance intelligence companies"
            />
          </label>
          <button type="button" className="btn-ghost" disabled={loading} onClick={() => void load()}>
            {loading ? "…" : "Refresh"}
          </button>
          <button type="button" className="btn-ghost" disabled={!rows.length} onClick={downloadCsv}>
            Download CSV
          </button>
        </div>

        <div className="govi-mcap-row">
          <span className="scan-filter-label">Universe</span>
          <MarketCapRangeBar
            minIndex={mcapMinIndex}
            maxIndex={mcapMaxIndex}
            minCr={mcapBounds.minCr}
            maxCr={mcapBounds.maxCr}
            onChange={(lo, hi) => {
              setMcapMinIndex(lo);
              setMcapMaxIndex(hi);
              setMcapExact(null);
            }}
            onCrChange={(minCr, maxCr) => {
              setMcapExact({ minCr: minCr ?? 0, maxCr });
              setMcapMinIndex(mcapCrToIndex(minCr ?? 0));
              setMcapMaxIndex(mcapCrToIndex(maxCr));
            }}
            onClear={
              narrowed
                ? () => {
                    setMcapMinIndex(0);
                    setMcapMaxIndex(MCAP_DEFAULT_MAX > 0 ? MCAP_DEFAULT_MAX : 3);
                    setMcapExact({ minCr: 0, maxCr: 1000 });
                  }
                : undefined
            }
            onRefresh={() => void load()}
            refreshing={loading}
            valueOnly
          />
        </div>

        <MultiPick
          label="Industry"
          allLabel="All industries"
          values={industries}
          onChange={setIndustries}
          options={industryOptions}
          searchable
        />
      </div>

      <div className="table-meta">
        {err ? (
          <span className="gov-load-error" role="alert">
            {err}
          </span>
        ) : loading && !data ? (
          <span>Loading governance intelligence…</span>
        ) : (
          <span>
            Showing {rows.length.toLocaleString()} companies.
            {" "}
            Ranked companies need board score, revenue CAGR, ROCE and EPS CAGR. Missing in this universe:
            {" "}
            rev {filteredStats.missing_revenue.toLocaleString()},
            {" "}
            ROCE {filteredStats.missing_roce.toLocaleString()},
            {" "}
            EPS {filteredStats.missing_eps.toLocaleString()}.
            {" "}
            Company metrics auto-refresh from local caches; if coverage still looks thin, refresh the app’s quote/value caches and governance scan first.
          </span>
        )}
      </div>

      <div className="vx-card govi-table-wrap">
        <table className="govi-table">
          <thead>
            <tr>
              <th>Rank</th>
              <th>Company</th>
              <th>Industry</th>
              <th>Mcap</th>
              <th>Larger Cos</th>
              <th>Ext Dir Share</th>
              <th>Board</th>
              <th>Revenue CAGR</th>
              <th>ROCE</th>
              <th>EPS CAGR</th>
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.ticker} className={r.scored ? "" : "is-unranked"}>
                <td className="num">{r.rank ?? "—"}</td>
                <td>
                  <div className="govi-name">
                    <div className="govi-name-main">
                      {r.name} <span className="mono">({r.ticker})</span>
                    </div>
                    <div className="govi-sub">
                      {[r.market, r.sector].filter(Boolean).join(" · ")}
                    </div>
                    <div className="govi-links">
                      <a className="np-chip" href={napkinUrl(r.ticker)} target="_blank" rel="noreferrer" title="Open in Napkin">
                        NP
                      </a>
                      <a className="np-chip" href={r.tv} target="_blank" rel="noreferrer" title="Open in TradingView">
                        TV
                      </a>
                    </div>
                  </div>
                </td>
                <td>{r.industry || "—"}</td>
                <td className="num">{r.market_cap_cr != null ? `₹${formatMcap(r.market_cap_cr)}` : "—"}</td>
                <td className="num" title={`Connected companies: ${r.connected_companies} · Connected directors: ${r.larger_connected_directors}`}>
                  {r.larger_connected_companies}
                </td>
                <td className="num" title={`${r.externally_connected_directors}/${r.total_directors} directors externally connected`}>
                  {pct(r.external_share_pct)}
                </td>
                <td className="num">{scoreNum(r.board_score)}</td>
                <td className={`num ${(r.revenue_cagr ?? 0) < 0 ? "neg" : ""}`}>{pct(r.revenue_cagr)}</td>
                <td className={`num ${(r.roce ?? 0) < 0 ? "neg" : ""}`}>{pct(r.roce)}</td>
                <td className={`num ${(r.eps_cagr ?? 0) < 0 ? "neg" : ""}`}>{pct(r.eps_cagr)}</td>
                <td className="num">{r.score ?? "—"}</td>
              </tr>
            ))}
            {!loading && !rows.length ? (
              <tr>
                <td colSpan={11} className="govi-empty">
                  No companies match.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
