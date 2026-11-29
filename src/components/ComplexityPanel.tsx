"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { MultiPick } from "@/components/FilterBar";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import { napkinUrl, tradingviewUrl } from "@/lib/links";
import { NAPKIN_PERF } from "@/lib/napkin/performance";

type Board = "all" | "main" | "sme" | "group";

type Row = {
  t: string;
  name: string;
  market: string;
  board?: "main" | "sme";
  sector: string | null;
  industry: string | null;
  group_key?: string | null;
  group_name?: string | null;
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
type GovGroup = { key: string; name: string; n: number; ranked: number };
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
  const [groups, setGroups] = useState<GovGroup[]>([]);
  const [sector, setSector] = useState("");
  const [pickedIndustries, setPickedIndustries] = useState<string[]>([]);
  const [pickedGroups, setPickedGroups] = useState<string[]>([]);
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
  const [bgPaused, setBgPaused] = useState(false);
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
    for (const ind of pickedIndustries) params.append("industry", ind);
    for (const g of pickedGroups) params.append("group", g);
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
        groups?: GovGroup[];
        opm_min?: number;
        coverage?: Coverage;
        job?: Job;
      };
      if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
      setRows(j.rows ?? []);
      setSectors(j.sectors ?? []);
      setIndustries(j.industries ?? []);
      setGroups(j.groups ?? []);
      if (j.opm_min != null) setOpmMin(j.opm_min);
      setCoverage(j.coverage ?? null);
      setJob(j.job ?? null);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [sector, pickedIndustries, pickedGroups, board, qApplied, highOnly, minCapApplied, maxCapApplied]);

  useEffect(() => {
    void load();
  }, [load, tick]);

  const mine = !!job?.running && job.kind === "cx";
  const fetchable = coverage?.fetchable ?? 0;
  const missing = coverage?.missing ?? 0;
  const rankedN = rows?.filter((r) => r.rank != null).length ?? 0;

  const postScan = useCallback(async (body: object) => {
    const j = (await (
      await fetch("/api/complexity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json()) as { job?: Job; error?: string };
    if (j.job) setJob(j.job);
    return j.job ?? null;
  }, []);

  const startBgFill = useCallback(() => {
    return postScan({
      scan: true,
      sector: sector || null,
      industries: pickedIndustries,
      groups: pickedGroups,
      board,
      high: highOnly,
      q: qApplied || null,
      minCap: Number(minCapApplied) || null,
      maxCap: Number(maxCapApplied) || null,
      limit: 40,
    });
  }, [
    postScan,
    sector,
    pickedIndustries,
    pickedGroups,
    board,
    highOnly,
    qApplied,
    minCapApplied,
    maxCapApplied,
  ]);

  // Resume auto-fill when filters change.
  useEffect(() => {
    setBgPaused(false);
  }, [sector, pickedIndustries, pickedGroups, board, qApplied, highOnly, minCapApplied, maxCapApplied]);

  /** Quiet background fill while the panel is open — no manual Fetch bar. */
  useEffect(() => {
    if (bgPaused || mine || loading || fetchable <= 0) return;
    const id = window.setTimeout(() => {
      void startBgFill();
    }, 800);
    return () => window.clearTimeout(id);
  }, [bgPaused, mine, loading, fetchable, startBgFill]);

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

  /** Most common latest-sales FY among ranked rows — drives Revenue (FYxx) header. */
  const revenueFyLabel = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows ?? []) {
      const fy = (r.revenue_fy || "").trim();
      if (!fy) continue;
      counts.set(fy, (counts.get(fy) ?? 0) + 1);
    }
    let best: string | null = null;
    let n = 0;
    for (const [fy, c] of counts) {
      if (c > n) {
        best = fy;
        n = c;
      }
    }
    return best;
  }, [rows]);

  return (
    <div className="pcd panel strategy-panel cx-page vx">
      <header className="pcd-hero">
        <div className="pcd-hero-copy">
          <h1 className="pcd-title">
            Complexity <em>rank</em>
          </h1>
          <p className="pcd-sub">
            StockScans · OPM then Mcap/Sales · high bar ≥ {(opmMin * 100).toFixed(0)}% · incomplete not scored
          </p>
        </div>
        <div className="pcd-hero-actions">
          <button
            type="button"
            className="pcd-ghost-btn"
            disabled={loading || mine}
            title="Reload ranks from Screener caches"
            onClick={() => setTick((n) => n + 1)}
          >
            {loading ? "Scanning…" : "Scan"}
          </button>
        </div>
      </header>

      <div className="vx-card vx-filters cx-filters">
        <div className="vx-filters-one cx-filters-one">
          <div className="vx-field cx-field--board">
            <span className="vx-label">Board</span>
            <div className="pcd-sort" role="group" aria-label="Main board, SME, or governance groups">
              {(
                [
                  ["all", "All"],
                  ["main", "Main"],
                  ["sme", "SME"],
                  ["group", "Group"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={board === id ? "on" : ""}
                  aria-pressed={board === id}
                  title={
                    id === "group"
                      ? "Only stocks in a governance business group, ranked"
                      : undefined
                  }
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
                setPickedIndustries([]);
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
          <div className="vx-field cx-field--pick">
            <span className="vx-label">Industry</span>
            <MultiPick
              label="Industry"
              allLabel="All industries"
              values={pickedIndustries}
              onChange={setPickedIndustries}
              options={industryOpts.map((i) => ({
                id: i.name,
                label: i.name,
                count: i.n,
                title: `${i.ranked} of ${i.n} ranked`,
              }))}
              searchable
            />
          </div>
          <div className="vx-field cx-field--pick">
            <span className="vx-label">Group</span>
            <MultiPick
              label="Group"
              allLabel="All groups"
              values={pickedGroups}
              onChange={setPickedGroups}
              options={groups.map((g) => ({
                id: g.key,
                label: g.name,
                count: g.n,
                title: `${g.ranked} of ${g.n} ranked · ${g.name}`,
              }))}
              searchable
            />
          </div>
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
            <span className="vx-label">Min cap</span>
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
            <span className="vx-label">Max cap</span>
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
            <div className="pcd-sort" role="group" aria-label={`OPM at least ${(opmMin * 100).toFixed(0)} percent`}>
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
      </div>

      {err ? <div className="pcd-empty is-error">{err}</div> : null}

      <p className="vx-hint vx-auto cx-auto">
        <span className={`vx-auto-dot${mine ? " on" : bgPaused ? " paused" : ""}`} aria-hidden />
        {loading ? "Loading…" : `${rankedN.toLocaleString("en-IN")} ranked`}
        {missing > 0
          ? ` · ${missing.toLocaleString("en-IN")} incomplete (not scored)`
          : null}
        {mine ? (
          <>
            {" "}
            · filling in background · {job!.done.toLocaleString("en-IN")} of{" "}
            {job!.total.toLocaleString("en-IN")}
            {job!.filled ? ` · ${job!.filled.toLocaleString("en-IN")} found` : ""}
            <button
              type="button"
              className="cx-auto-stop"
              onClick={() => {
                setBgPaused(true);
                void postScan({ stop: true });
              }}
            >
              Stop
            </button>
          </>
        ) : bgPaused && fetchable > 0 ? (
          <>
            {" "}
            · fill paused
            <button
              type="button"
              className="cx-auto-stop"
              onClick={() => {
                setBgPaused(false);
                void startBgFill();
              }}
            >
              Resume
            </button>
          </>
        ) : fetchable > 0 ? (
          <> · gaps fill automatically while this tab is open</>
        ) : missing > 0 ? (
          <> · remaining have no usable data</>
        ) : null}
      </p>

      <div className="pcd-table-wrap">
        <table className="pcd-table cx-pcd-table">
          <colgroup>
            <col className="cx-col-rank" />
            <col className="cx-col-co" />
            <col className="cx-col-ind" />
            <col className="cx-col-rev" />
            <col className="cx-col-mcap" />
            <col className="cx-col-opm" />
            <col className="cx-col-ms" />
          </colgroup>
          <thead>
            <tr>
              <th className="num">#</th>
              <th>Company</th>
              <th>Industry</th>
              <th
                className="num"
                title={
                  revenueFyLabel
                    ? `Latest annual sales (${revenueFyLabel})`
                    : "Latest annual sales"
                }
              >
                {revenueFyLabel ? `Revenue (${revenueFyLabel})` : "Revenue"}
              </th>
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
                <td colSpan={7} className="pcd-empty">
                  Loading…
                </td>
              </tr>
            ) : !rows?.length ? (
              <tr>
                <td colSpan={7} className="pcd-empty">
                  No ranked companies match.
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.t} className={r.rank === 1 ? "is-best" : undefined}>
                  <td className="num vx-rank cx-td-rank">
                    <span
                      className={`cx-rank-pill${r.rank != null && r.rank <= 3 ? " cx-rank-pill--top" : ""}`}
                    >
                      {r.rank ?? "—"}
                    </span>
                  </td>
                  <td>
                    <a
                      className="vx-co"
                      href={tradingviewUrl(r.t, r.market)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {r.name}
                    </a>
                    <span className="vx-sub">
                      {r.t}
                      {r.market !== "NSE" ? <em>{r.market}</em> : null}
                      <ReviewPlusButton ticker={r.t} />
                      <a
                        className="np-chip"
                        href={napkinUrl(r.t)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open in Napkin"
                      >
                        NP
                      </a>
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="vx-link"
                      onClick={() => {
                        if (r.industry) setPickedIndustries([r.industry]);
                        if (r.sector) setSector(r.sector);
                      }}
                      title="Rank this industry only"
                    >
                      {r.industry ?? "—"}
                    </button>
                  </td>
                  <td
                    className="num cx-td-num"
                    title={
                      r.revenue_fy && r.revenue_fy !== revenueFyLabel
                        ? r.revenue_fy
                        : undefined
                    }
                  >
                    {cr(r.revenue_cr)}
                  </td>
                  <td className="num cx-td-num">{cr(r.mcap_cr)}</td>
                  <td className={`num cx-td-num${r.opm_high ? " cx-opm-high" : ""}`}>
                    <b>{pct(r.opm)}</b>
                  </td>
                  <td className="num cx-td-num">{multiple(r.mcap_sales)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
