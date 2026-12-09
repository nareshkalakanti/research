"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { applyStockFilter, capNum, StockFilterBar, useStockFilter } from "@/components/StockFilterBar";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import { napkinUrl, tradingviewUrl } from "@/lib/links";
import { formatMcap } from "@/lib/types";

type Row = {
  ticker: string;
  market: string;
  name: string;
  sector: string | null;
  industry: string | null;
  market_cap_cr: number | null;
  ltp: number | null;
  total_directors: number;
  independent_directors: number;
  unclassified_directors: number;
  independent_chair: boolean;
  outside_listed_seats: number;
  outside_score: number | null;
  structure_score: number | null;
  board_score_4: number | null;
  resigned_independent: { name: string; detected_at: string }[];
  data_status: "Complete" | "Incomplete";
  data_note: string | null;
  board_as_of: string | null;
};

type ApiResponse = {
  ok?: boolean;
  error?: string;
  rows: Row[];
  tracking_since: string | null;
  window_days: number;
};

type SortKey = "company" | "mcap" | "ltp" | "score" | "independent" | "seats" | "warning";

/** Hover text for one score: its two halves in words. */
function scoreTitle(r: Row): string {
  const seats = `${r.outside_listed_seats} seat${r.outside_listed_seats === 1 ? "" : "s"} on other listed boards`;
  const indep = `${r.independent_directors} of ${r.total_directors} independent${r.independent_chair ? ", independent chair" : ""}`;
  return `Outside experience ${r.outside_score}/2 (${seats}) + board structure ${r.structure_score}/2 (${indep})`;
}

/** Industry with sector under it — same pattern as Price Action / Micro Monopolies. */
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

const DEFAULT_MIN_CAP = 0;
const DEFAULT_MAX_CAP = 1000;
/** Blank max = no upper bound (the API's own default is ₹1,000 Cr). */
const NO_MAX = 1e9;

export function GovernanceIntelligencePanel() {
  const [f, setF] = useStockFilter("governance", { min: String(DEFAULT_MIN_CAP), max: String(DEFAULT_MAX_CAP) });
  /** Band actually sent to the API — committed after typing stops. */
  const [band, setBand] = useState<{ min: number; max: number }>(() => ({
    min: capNum(f.min) ?? 0,
    max: capNum(f.max) ?? NO_MAX,
  }));
  const [data, setData] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "score", dir: -1 });
  const [err, setErr] = useState<string | null>(null);

  const commitCaps = useCallback(() => {
    const max = Math.max(1, capNum(f.max) ?? NO_MAX);
    const min = Math.min(capNum(f.min) ?? 0, max);
    setBand((b) => (b.min === min && b.max === max ? b : { min, max }));
  }, [f.min, f.max]);

  useEffect(() => {
    const id = window.setTimeout(commitCaps, 700);
    return () => window.clearTimeout(id);
  }, [commitCaps]);

  useEffect(() => {
    let live = true;
    const sp = new URLSearchParams({ mcapMin: String(band.min), mcapMax: String(band.max) });
    void fetch(`/api/governance-intelligence?${sp}`, { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json()) as ApiResponse;
        if (!res.ok || json.ok === false) {
          throw new Error(json.error || `Governance intelligence failed (${res.status})`);
        }
        if (live) {
          setData(json);
          setErr(null);
        }
      })
      .catch((e) => {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [band]);

  const allRows = useMemo(() => data?.rows ?? [], [data]);
  /** Industry + exchange applied (market cap is applied by the API). */
  const exchRows = useMemo(
    () => applyStockFilter(allRows, { ...f, min: "", max: "" }, (r) => ({ mcap: r.market_cap_cr, industry: r.industry, market: r.market })),
    [allRows, f],
  );
  const rows = useMemo(() => {
    const list = exchRows;
    const val = (r: Row): number | string => {
      switch (sort.key) {
        case "company": return r.name.toLowerCase();
        case "mcap": return r.market_cap_cr ?? -1;
        case "ltp": return r.ltp ?? -1;
        case "seats": return r.outside_listed_seats;
        case "score": return r.board_score_4 ?? -1;
        case "independent": return r.total_directors ? r.independent_directors / r.total_directors : -1;
        case "warning": return r.resigned_independent.length;
      }
    };
    return [...list].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number);
      return c * sort.dir || (b.market_cap_cr ?? 0) - (a.market_cap_cr ?? 0);
    });
  }, [exchRows, sort]);
  const sortBy = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === "company" ? 1 : -1 }));
  const arrow = (key: SortKey) => (sort.key === key ? (sort.dir === 1 ? " ▲" : " ▼") : "");
  const since = data?.tracking_since ? new Date(data.tracking_since).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : null;

  return (
    <section className="vx govi">
      <header className="vx-head">
        <div>
          <span className="vx-eyebrow">
            Board score /4 ·{" "}
            {band.min > 0
              ? `₹${band.min.toLocaleString("en-IN")}–${band.max.toLocaleString("en-IN")} Cr`
              : `≤ ₹${band.max.toLocaleString("en-IN")} Cr`}{" "}
            · outside board experience + board structure
          </span>
          <h2 className="vx-title">
            Governance <span>Intelligence</span>
          </h2>
        </div>
      </header>

      <StockFilterBar
        value={f}
        onChange={setF}
        capServer
        rows={allRows.map((r) => ({ mcap: r.market_cap_cr, industry: r.industry, market: r.market }))}
      />

      {err ? (
        <div className="vx-card vx-empty vx-msg--err">Could not load: {err}</div>
      ) : loading && !data ? (
        <div className="vx-card vx-empty">Loading governance intelligence…</div>
      ) : (
        <div className="vx-card vx-table-card">
          <div className="vx-table-head">
            <span className="vx-label vx-label--title">
              Board score /4
              <span className="vx-hint">
                {" "}· {rows.length.toLocaleString("en-IN")} companies
                {" "}· ID exit tracked
                {since ? ` since ${since}` : ""}
              </span>
            </span>
          </div>
          {!rows.length ? (
            <p className="vx-empty">No companies match.</p>
          ) : (
            <div className="vx-scroll">
              <table className="vx-table govi-table">
                <thead>
                  <tr>
                    <th className="govi-sort" onClick={() => sortBy("company")}>Company{arrow("company")}</th>
                    <th>Industry</th>
                    <th className="num govi-sort" onClick={() => sortBy("mcap")} title="Market cap">Mcap{arrow("mcap")}</th>
                    <th className="num govi-sort" onClick={() => sortBy("ltp")} title="Last traded price">LTP{arrow("ltp")}</th>
                    <th className="num govi-sort" onClick={() => sortBy("score")} title="Outside board experience (0–2) + board structure (0–2)">Board /4{arrow("score")}</th>
                    <th className="num govi-sort" onClick={() => sortBy("independent")} title="Independent directors of total directors on record">
                      Independent{arrow("independent")}
                    </th>
                    <th className="num govi-sort" onClick={() => sortBy("seats")} title="Seats the current directors hold on other listed companies">
                      Outside seats{arrow("seats")}
                    </th>
                    <th className="govi-sort" onClick={() => sortBy("warning")} title="Independent director left the board in the last 12 months — reason unknown">
                      ID exit{arrow("warning")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.ticker}>
                      <td className="mcs-co-cell">
                        <a className="vx-co" href={tradingviewUrl(r.ticker, r.market)} target="_blank" rel="noopener noreferrer">
                          {r.name}
                        </a>
                        <span className="vx-sub">
                          {r.ticker}
                          {r.market && r.market !== "NSE" ? <em>{r.market}</em> : null}
                          <ReviewPlusButton ticker={r.ticker} />
                          <a className="np-chip" href={napkinUrl(r.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                            NP
                          </a>
                        </span>
                      </td>
                      <IndustryCell sector={r.sector} industry={r.industry} />
                      <td className="num">{r.market_cap_cr != null ? `₹${formatMcap(r.market_cap_cr)}` : "—"}</td>
                      <td className="num">{r.ltp != null ? `₹${r.ltp.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—"}</td>
                      <td className="num">
                        {r.board_score_4 != null ? (
                          <span title={scoreTitle(r)}>
                            <strong>{r.board_score_4}</strong>
                          </span>
                        ) : (
                          <span title={`No score yet, not zero${r.data_note ? ` — ${r.data_note}` : ""}`}>–</span>
                        )}
                      </td>
                      <td className="num" title={r.independent_chair ? "Chairperson is independent" : undefined}>
                        {r.independent_directors}/{r.total_directors}
                        {r.independent_chair ? " · chair" : ""}
                      </td>
                      <td className="num">{r.outside_listed_seats}</td>
                      <td
                        title={r.resigned_independent
                          .map((x) => `${x.name} — left board (detected ${x.detected_at.slice(0, 10)}); reason unknown`)
                          .join("\n") || undefined}
                      >
                        {r.resigned_independent.length ? `⚠ ${r.resigned_independent.length}` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
