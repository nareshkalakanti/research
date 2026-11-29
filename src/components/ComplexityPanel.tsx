"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { NapkinLink } from "@/components/NapkinLink";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import { napkinUrl, tradingviewUrl } from "@/lib/links";
import { NAPKIN_PERF } from "@/lib/napkin/performance";

type Board = "all" | "main" | "sme";

type Row = {
  t: string;
  name: string;
  market: string;
  board?: "main" | "sme";
  sector: string | null;
  industry: string | null;
  revenue_cr: number | null;
  revenue_fy: string | null;
  mcap_cr: number | null;
  opm: number | null;
  mcap_sales: number | null;
  opm_high: boolean;
  filled?: boolean;
  rank: number | null;
};

type Sector = { name: string; n: number; ranked: number };
type Industry = { name: string; sector: string | null; n: number; ranked: number };
type Coverage = { total: number; filled: number; missing: number; fetchable: number };
type Job = {
  kind: string;
  running: boolean;
  done: number;
  total: number;
  filled: number;
  error: string | null;
} | null;

function cr(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const digits = Math.abs(n) >= 100 ? 0 : 1;
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: digits })} Cr`;
}

function pct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${(n * 100).toFixed(1)}%`;
}

function multiple(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n.toFixed(1)}×`;
}

export function ComplexityPanel() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [sectors, setSectors] = useState<Sector[]>([]);
  const [industries, setIndustries] = useState<Industry[]>([]);
  const [sector, setSector] = useState("");
  const [industry, setIndustry] = useState("");
  const [board, setBoard] = useState<Board>("all");
  const [q, setQ] = useState("");
  const [qApplied, setQApplied] = useState("");
  const [minCap, setMinCap] = useState("");
  const [maxCap, setMaxCap] = useState("");
  const [minCapApplied, setMinCapApplied] = useState("");
  const [maxCapApplied, setMaxCapApplied] = useState("");
  const [highOnly, setHighOnly] = useState(false);
  const [opmMin, setOpmMin] = useState<number>(NAPKIN_PERF.ebitdaMarginMin);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [job, setJob] = useState<Job>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const t = window.setTimeout(() => setQApplied(q.trim()), 250);
    return () => window.clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setMinCapApplied(minCap.trim());
      setMaxCapApplied(maxCap.trim());
    }, 250);
    return () => window.clearTimeout(t);
  }, [minCap, maxCap]);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (sector) params.set("sector", sector);
    if (industry) params.set("industry", industry);
    if (board !== "all") params.set("board", board);
    if (qApplied) params.set("q", qApplied);
    if (highOnly) params.set("high", "1");
    if (minCapApplied) params.set("minCap", minCapApplied);
    if (maxCapApplied) params.set("maxCap", maxCapApplied);
    try {
      const res = await fetch(`/api/complexity?${params}`, { cache: "no-store" });
      const j = (await res.json()) as {
        ok?: boolean;
        error?: string;
        rows?: Row[];
        sectors?: Sector[];
        industries?: Industry[];
        opm_min?: number;
        coverage?: Coverage;
        job?: Job;
      };
      if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
      setRows(j.rows ?? []);
      setSectors(j.sectors ?? []);
      setIndustries(j.industries ?? []);
      if (j.opm_min != null) setOpmMin(j.opm_min);
      setCoverage(j.coverage ?? null);
      setJob(j.job ?? null);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [sector, industry, board, qApplied, highOnly, minCapApplied, maxCapApplied]);

  useEffect(() => {
    void load();
  }, [load, tick]);

  const mine = !!job?.running && job.kind === "cx";
  useEffect(() => {
    if (!mine) return;
    const id = window.setInterval(async () => {
      try {
        const j = (await (
          await fetch("/api/complexity?job=1", { cache: "no-store" })
        ).json()) as { job?: Job };
        setJob(j.job ?? null);
        if (!j.job?.running) setTick((n) => n + 1);
      } catch {
        /* ignore */
      }
    }, 2500);
    return () => window.clearInterval(id);
  }, [mine]);

  const industryOpts = useMemo(() => {
    const list = sector ? industries.filter((i) => i.sector === sector) : industries;
    return list;
  }, [industries, sector]);

  const rankedN = rows?.filter((r) => r.rank != null).length ?? 0;
  const fetchable = coverage?.fetchable ?? 0;
  const missing = coverage?.missing ?? 0;

  const postScan = async (body: object) => {
    const j = (await (
      await fetch("/api/complexity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json()) as { job?: Job; error?: string };
    if (j.job) setJob(j.job);
  };

  return (
    <div className="vx-page cx-page">
      <header className="vx-head cx-head">
        <div>
          <span className="vx-eyebrow">StockScans · Screener</span>
          <h1 className="vx-title">
            Complexity <span>rank</span>
          </h1>
          <p className="vx-subhead">
            Within a sector or industry — higher OPM, then higher Mcap/Sales. High bar ≥{" "}
            {(opmMin * 100).toFixed(0)}% OPM.
          </p>
        </div>
        <div className="vx-actions">
          <button
            type="button"
            className="vx-btn vx-btn--scan"
            disabled={loading || mine}
            title="Reload ranks from Screener caches"
            onClick={() => setTick((n) => n + 1)}
          >
            {loading ? "Scanning…" : "Scan"}
          </button>
        </div>
      </header>

      <div className="cx-filters vx-card">
        <div className="vx-field cx-field--board">
          <span className="vx-label">Board</span>
          <div className="vx-seg" role="group" aria-label="Main board or SME">
            {(
              [
                ["all", "All"],
                ["main", "Main"],
                ["sme", "SME"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={board === id ? "on" : ""}
                aria-pressed={board === id}
                onClick={() => setBoard(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <label className="vx-field cx-field--wide">
          <span className="vx-label">Sector</span>
          <select
            value={sector}
            onChange={(e) => {
              setSector(e.target.value);
              setIndustry("");
            }}
            title={sector || "All sectors"}
          >
            <option value="">All sectors</option>
            {sectors.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name} ({s.ranked}/{s.n})
              </option>
            ))}
          </select>
        </label>
        <label className="vx-field cx-field--wide">
          <span className="vx-label">Industry</span>
          <select
            value={industry}
            onChange={(e) => setIndustry(e.target.value)}
            title={industry || "All industries"}
          >
            <option value="">All industries</option>
            {industryOpts.map((i) => (
              <option key={i.name} value={i.name}>
                {i.name} ({i.ranked}/{i.n})
              </option>
            ))}
          </select>
        </label>
        <label className="vx-field cx-field--search">
          <span className="vx-label">Search</span>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Ticker or name"
            autoComplete="off"
          />
        </label>
        <label className="vx-field cx-field--cap">
          <span className="vx-label">Min market cap</span>
          <input
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={minCap}
            onChange={(e) => setMinCap(e.target.value.replace(/[^\d.]/g, ""))}
            placeholder="₹ Cr"
          />
        </label>
        <label className="vx-field cx-field--cap">
          <span className="vx-label">Max market cap</span>
          <input
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={maxCap}
            onChange={(e) => setMaxCap(e.target.value.replace(/[^\d.]/g, ""))}
            placeholder="₹ Cr"
          />
        </label>
        <div className="vx-field cx-field--opm">
          <span className="vx-label">High OPM</span>
          <div className="vx-seg" role="group" aria-label={`OPM at least ${(opmMin * 100).toFixed(0)} percent`}>
            <button
              type="button"
              className={!highOnly ? "on" : ""}
              aria-pressed={!highOnly}
              onClick={() => setHighOnly(false)}
            >
              All
            </button>
            <button
              type="button"
              className={highOnly ? "on" : ""}
              aria-pressed={highOnly}
              onClick={() => setHighOnly(true)}
              title={`Only OPM ≥ ${(opmMin * 100).toFixed(0)}%`}
            >
              ≥{(opmMin * 100).toFixed(0)}%
            </button>
          </div>
        </div>
      </div>

      {err ? <p className="vx-err">{err}</p> : null}

      <div className="cx-stats">
        <span className="cx-stat">
          <em>{loading ? "…" : rankedN.toLocaleString("en-IN")}</em> ranked
        </span>
        <span className="cx-stat">
          <em>{(coverage?.filled ?? 0).toLocaleString("en-IN")}</em> filled
        </span>
        <span className="cx-stat">
          <em>{missing.toLocaleString("en-IN")}</em> missing
        </span>
        <span className="cx-stat cx-stat--muted">
          {(rows?.length ?? 0).toLocaleString("en-IN")} in view
        </span>
      </div>

      {mine || missing > 0 ? (
        <div className="vx-fill cx-fill">
          {mine ? (
            <>
              <span className="vx-fill-dot" aria-hidden />
              <span>
                Fetching Screener P&amp;L · {job!.done.toLocaleString("en-IN")} of{" "}
                {job!.total.toLocaleString("en-IN")} · {job!.filled.toLocaleString("en-IN")} filled
              </span>
              <button type="button" className="vx-btn" onClick={() => void postScan({ stop: true })}>
                Stop
              </button>
            </>
          ) : (
            <>
              <span>
                {missing.toLocaleString("en-IN")} can&apos;t be ranked yet
                {fetchable > 0
                  ? ` · ${fetchable.toLocaleString("en-IN")} still fetchable`
                  : " · all checked recently"}
                .
              </span>
              {fetchable > 0 ? (
                <button
                  type="button"
                  className="vx-btn"
                  disabled={!!job?.running}
                  title="Fetch Screener annual P&L + market cap for the next batch"
                  onClick={() =>
                    void postScan({
                      scan: true,
                      sector: sector || null,
                      industry: industry || null,
                      board,
                      high: highOnly,
                      q: qApplied || null,
                      minCap: Number(minCapApplied) || null,
                      maxCap: Number(maxCapApplied) || null,
                      limit: 25,
                    })
                  }
                >
                  Fetch next {Math.min(25, fetchable)}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      <div className="vx-scroll cx-scroll">
        <table className="vx-table cx-table">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>Company</th>
              <th>Industry</th>
              <th className="num">Revenue</th>
              <th className="num">Market Cap</th>
              <th className="num" title="Screener operating profit ÷ sales">
                OPM
              </th>
              <th className="num" title="Market cap ÷ latest sales">
                Mcap / Sales
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && !rows ? (
              <tr>
                <td colSpan={7} className="vx-empty">
                  Loading…
                </td>
              </tr>
            ) : !rows?.length ? (
              <tr>
                <td colSpan={7} className="vx-empty">
                  No companies match.
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr
                  key={r.t}
                  className={[
                    r.rank === 1 ? "is-best" : "",
                    r.filled === false ? "cx-row--miss" : "",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined}
                >
                  <td className="num vx-rank">
                    {r.rank != null ? (
                      <span className={`cx-rank-pill${r.rank <= 3 ? " cx-rank-pill--top" : ""}`}>
                        {r.rank}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    <a
                      className="vx-co"
                      href={napkinUrl(r.t)}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`Open ${r.t} in Napkin`}
                    >
                      {r.name}
                    </a>
                    <span className="vx-sub cx-links">
                      <span className="cx-tk">
                        {r.t}
                        {r.board === "sme" || /SME|EMERGE/i.test(r.market) ? (
                          <em className="cx-sme">SME</em>
                        ) : r.market !== "NSE" ? (
                          <em>{r.market}</em>
                        ) : null}
                      </span>
                      <ReviewPlusButton ticker={r.t} />
                      <NapkinLink ticker={r.t} />
                      <a
                        className="np-chip cx-tv-chip"
                        href={tradingviewUrl(r.t, r.market)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`${r.t} — TradingView`}
                      >
                        TV
                      </a>
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="vx-link"
                      onClick={() => {
                        if (r.industry) setIndustry(r.industry);
                        if (r.sector) setSector(r.sector);
                      }}
                      title="Rank this industry"
                    >
                      {r.industry ?? "—"}
                    </button>
                  </td>
                  <td className="num">
                    {cr(r.revenue_cr)}
                    {r.revenue_fy ? <span className="vx-sub"> {r.revenue_fy}</span> : null}
                  </td>
                  <td className="num">{cr(r.mcap_cr)}</td>
                  <td className={`num${r.opm_high ? " napkin-eval-metric-cell--high" : ""}`}>
                    <b>{pct(r.opm)}</b>
                  </td>
                  <td className="num">{multiple(r.mcap_sales)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
