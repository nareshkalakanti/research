"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ExchangeSeg, exchangeMatch, HoldingsIndustryCheck, MultiPick, Seg, type ExchangeId } from "@/components/FilterBar";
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

type SortKey = "company" | "ltp" | "score" | "independent" | "seats" | "warning";
type MinScore = "any" | "1" | "2" | "3" | "4";
const MIN_SCORE_OPTS: { id: MinScore; label: string; title?: string }[] = [
  { id: "any", label: "Any", title: "Show all companies, including incomplete scores" },
  { id: "1", label: "1+" },
  { id: "2", label: "2+" },
  { id: "3", label: "3+" },
  { id: "4", label: "4" },
];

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

const DEFAULT_MIN_CAP = 200;
const DEFAULT_MAX_CAP = 1000;

function parseCap(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

export function GovernanceIntelligencePanel() {
  const [minCap, setMinCap] = useState(String(DEFAULT_MIN_CAP));
  const [maxCap, setMaxCap] = useState(String(DEFAULT_MAX_CAP));
  /** Band actually sent to the API — committed on blur / Enter / idle. */
  const [band, setBand] = useState<{ min: number; max: number }>({ min: DEFAULT_MIN_CAP, max: DEFAULT_MAX_CAP });
  const [industries, setIndustries] = useState<string[]>([]);
  const [exch, setExch] = useState<ExchangeId>("all");
  const [data, setData] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "score", dir: -1 });
  const [minScore, setMinScore] = useState<MinScore>("any");
  const [err, setErr] = useState<string | null>(null);

  const commitCaps = useCallback(() => {
    const max = Math.max(1, parseCap(maxCap) ?? DEFAULT_MAX_CAP);
    const min = Math.min(parseCap(minCap) ?? 0, max);
    setBand((b) => (b.min === min && b.max === max ? b : { min, max }));
  }, [minCap, maxCap]);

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
  const industryRows = useMemo(
    () =>
      !industries.length
        ? allRows
        : allRows.filter((row) => row.industry && industries.includes(row.industry)),
    [allRows, industries],
  );
  const rows = useMemo(() => {
    const min = minScore === "any" ? null : Number(minScore);
    const list = industryRows.filter(
      (row) =>
        (exch === "all" || exchangeMatch(row.market, exch)) &&
        (min == null || (row.board_score_4 != null && row.board_score_4 >= min)),
    );
    const val = (r: Row): number | string => {
      switch (sort.key) {
        case "company": return r.name.toLowerCase();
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
  }, [industryRows, exch, sort, minScore]);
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

      <div className="govi-toolbar">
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
          />
        </label>
        <MultiPick
          label="Industry"
          allLabel="All industries"
          values={industries}
          onChange={setIndustries}
          options={industryOptions}
          searchable
        />
        <HoldingsIndustryCheck
          values={industries}
          onChange={setIndustries}
          available={industryOptions.map((o) => o.id)}
        />
        <ExchangeSeg value={exch} onChange={setExch} markets={industryRows.map((r) => r.market)} />
        <Seg label="Min score" value={minScore} options={MIN_SCORE_OPTS} onChange={setMinScore} />
      </div>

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
                {" "}· {rows.length.toLocaleString("en-IN")} companies · ID exit tracked
                {since ? ` since ${since}` : ""}, reason unknown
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
                    <th className="num govi-sort" onClick={() => sortBy("ltp")} title="Last traded price">LTP{arrow("ltp")}</th>
                    <th className="num govi-sort" onClick={() => sortBy("score")} title="Board structure (0–2) + outside listed-board seats (0–2)">Board /4{arrow("score")}</th>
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
                        <a className="vx-co" href={napkinUrl(r.ticker)} target="_blank" rel="noopener noreferrer">
                          {r.name}
                        </a>
                        <span className="vx-sub">
                          {r.ticker}
                          {r.market && r.market !== "NSE" ? <em>{r.market}</em> : null}
                          {r.market_cap_cr != null ? <span>₹{formatMcap(r.market_cap_cr)}</span> : null}
                          <ReviewPlusButton ticker={r.ticker} />
                          <a className="np-chip" href={napkinUrl(r.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                            NP
                          </a>
                          <a className="np-chip" href={tradingviewUrl(r.ticker, r.market)} target="_blank" rel="noopener noreferrer" title="Open in TradingView">
                            TV
                          </a>
                        </span>
                      </td>
                      <IndustryCell sector={r.sector} industry={r.industry} />
                      <td className="num">{r.ltp != null ? `₹${r.ltp.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—"}</td>
                      <td className="num">
                        {r.board_score_4 != null ? (
                          <strong title={`Structure ${r.structure_score}/2 + Outside ${r.outside_score}/2`}>{r.board_score_4}</strong>
                        ) : (
                          <span title={`Incomplete, not zero${r.data_note ? ` — ${r.data_note}` : ""}`}>–</span>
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
