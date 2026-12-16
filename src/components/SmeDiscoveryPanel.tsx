"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { PageHead, Seg } from "@/components/FilterBar";
import { applyStockFilter, StockFilterBar, useStockFilter } from "@/components/StockFilterBar";
import { napkinUrl, tradingviewUrl, websiteUrl } from "@/lib/links";
import type { SmeRow, SmeTickId } from "@/lib/sme-discovery";

/**
 * SME Discovery (slide "SME Discovery Framework": Filters > Fit > Final Picks).
 * Each step lists the stocks that came through the steps before it, passing ones first.
 */

type Rules = {
  maxMcapCr: number;
  price3yCagrPct: number;
  revenue3yCagrPct: number;
  ebitdaMarginPct: number;
  rocePct: number;
  maxDebtEquity: number;
  minIndependentShare: number;
};

type Step = "universe" | "financial" | "governance" | "moat" | "final";

const PAGE = 200;
const pct = (v: number | null) => (v == null ? "—" : `${v.toFixed(0)}%`);
const cr = (v: number | null) => (v == null ? "—" : `₹${Math.round(v).toLocaleString("en-IN")} Cr`);
const has = (r: SmeRow, t: SmeTickId) => r.ticks.includes(t);

/** How far a stock gets: 0 = not in the universe, 5 = final pick. */
function reach(r: SmeRow): number {
  if (!r.universe) return 0;
  if (!r.financial) return 1;
  if (!(r.governance_auto && has(r, "audit"))) return 2;
  if (!(has(r, "exports") && has(r, "certs") && has(r, "vendor"))) return 3;
  return 5;
}
const STEP_AT: Record<Step, number> = { universe: 0, financial: 1, governance: 2, moat: 3, final: 5 };
const passes = (r: SmeRow, s: Step) => reach(r) > STEP_AT[s] || (s === "final" && reach(r) === 5);

export function SmeDiscoveryPanel() {
  const [data, setData] = useState<{ rows: SmeRow[]; rules: Rules } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("universe");
  const [only, setOnly] = useState<"all" | "pass">("all");
  const [shown, setShown] = useState(PAGE);
  const [f, setF] = useStockFilter("sme-discovery");

  useEffect(() => {
    let live = true;
    fetch("/api/sme-discovery", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok: boolean; error?: string; rows?: SmeRow[]; rules?: Rules }) => {
        if (!live) return;
        if (j.ok && j.rows && j.rules) setData({ rows: j.rows, rules: j.rules });
        else setError(j.error ?? "Could not load");
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, []);

  const tick = (ticker: string, check: SmeTickId, on: boolean) => {
    const apply = (ticks: (r: SmeRow) => SmeTickId[]) =>
      setData((d) => (d ? { ...d, rows: d.rows.map((r) => (r.ticker === ticker ? { ...r, ticks: ticks(r) } : r)) } : d));
    apply((r) => (on ? [...r.ticks.filter((x) => x !== check), check] : r.ticks.filter((x) => x !== check)));
    fetch("/api/sme-discovery", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticker, check, on }),
    })
      .then((r) => r.json())
      .then((j: { ok: boolean; ticks?: SmeTickId[]; error?: string }) => {
        if (j.ok && j.ticks) apply(() => j.ticks!);
        else throw new Error(j.error ?? "Not saved");
      })
      .catch((e) => {
        apply((r) => (on ? r.ticks.filter((x) => x !== check) : [...r.ticks, check]));
        setError(`Tick not saved: ${String(e)}`);
      });
  };

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const filterRows = useMemo(() => rows.map((r) => ({ mcap: r.mcap, industry: r.industry, market: r.market })), [rows]);
  const filtered = useMemo(() => applyStockFilter(rows, f, (r) => ({ mcap: r.mcap, industry: r.industry, market: r.market })), [rows, f]);
  const count = (s: Step) => filtered.filter((r) => passes(r, s)).length;
  // A step's list: the stocks that came through the steps before it.
  const entering = useMemo(
    () =>
      filtered
        .filter((r) => reach(r) >= STEP_AT[step])
        .filter((r) => only === "all" || passes(r, step))
        .sort((a, b) => Number(passes(b, step)) - Number(passes(a, step)) || (b.mcap ?? -1) - (a.mcap ?? -1)),
    [filtered, step, only],
  );

  if (error && !data) return <div className="vx-card vx-empty vx-msg--err">Could not load: {error}</div>;
  if (!data) return <div className="vx-card vx-empty">Loading…</div>;
  const R = data.rules;

  const STEPS: Array<{ id: Step; label: string; rule: string }> = [
    {
      id: "universe",
      label: "Initial universe",
      rule: `NSE SME stocks and SME IPOs now on the main board · market cap under ₹${R.maxMcapCr.toLocaleString("en-IN")} Cr · share price 3Y CAGR over ${R.price3yCagrPct}%`,
    },
    {
      id: "financial",
      label: "Financial filters",
      rule: `Revenue 3Y CAGR over ${R.revenue3yCagrPct}% · EBITDA margin over ${R.ebitdaMarginPct}% · ROCE over ${R.rocePct}% · Debt / equity under ${R.maxDebtEquity} (latest financial year)`,
    },
    {
      id: "governance",
      label: "Governance check",
      rule: `No promoter pledge · independent directors at least one third of the board · clean audits (your tick)`,
    },
    { id: "moat", label: "Moat & execution", rule: "Exports · certifications · vendor reliability (your ticks)" },
    { id: "final", label: "Final picks", rule: "Through every step" },
  ];
  const cur = STEPS.find((s) => s.id === step)!;
  const fail = (bad: boolean) => (bad ? "num sme-fail" : "num");

  const box = (r: SmeRow, id: SmeTickId, label: string) => (
    <td className="sme-tick">
      <input type="checkbox" checked={has(r, id)} onChange={(e) => tick(r.ticker, id, e.target.checked)} aria-label={`${label}: ${r.name}`} title={label} />
    </td>
  );

  return (
    <div>
      <PageHead
        title="SME Discovery"
        sub={
          <>
            Filters &gt; Fit &gt; Final Picks · {rows.length.toLocaleString("en-IN")} NSE SME and migrated companies · saved data only; a missing figure does
            not pass
          </>
        }
      />
      <StockFilterBar value={f} onChange={setF} rows={filterRows} />

      <nav className="bo-tabs" aria-label="Steps">
        {STEPS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={step === s.id ? "on" : undefined}
            title={s.rule}
            onClick={() => {
              setStep(s.id);
              setShown(PAGE);
            }}
          >
            {s.label} <span>{count(s.id)}</span>
          </button>
        ))}
      </nav>

      <div className="sme-bar">
        <span className="vx-hint">{cur.rule}</span>
        {step !== "final" ? (
          <Seg
            label="Show"
            value={only}
            onChange={setOnly}
            options={[
              { id: "all", label: "All in this step", count: filtered.filter((r) => reach(r) >= STEP_AT[step]).length },
              { id: "pass", label: "Passing", count: count(step) },
            ]}
          />
        ) : null}
      </div>
      {error ? <p className="vx-hint vx-msg--err">{error}</p> : null}

      {!entering.length ? (
        <div className="vx-card vx-empty">No stocks in this step.</div>
      ) : (
        <table className="vx-table mc-table sme-table">
          <thead>
            <tr>
              <th>Stock</th>
              <th>Industry</th>
              <th className="num">Market cap</th>
              <th className="num" title="Share price CAGR over 3 years">Price 3Y</th>
              {step === "financial" || step === "final" ? (
                <>
                  <th className="num" title="Revenue CAGR over 3 years">Revenue 3Y</th>
                  <th className="num" title="Operating profit ÷ revenue, latest year">EBITDA</th>
                  <th className="num">ROCE</th>
                  <th className="num" title="Borrowings ÷ (equity capital + reserves), latest year">D/E</th>
                </>
              ) : null}
              {step === "governance" ? (
                <>
                  <th className="num" title="Promoter shares pledged, % of their holding">Pledge</th>
                  <th className="num" title="Independent directors of the board saved in Governance">Independent</th>
                  <th className="sme-tick">Clean audits</th>
                </>
              ) : null}
              {step === "moat" ? (
                <>
                  <th className="sme-tick">Exports</th>
                  <th className="sme-tick">Certifications</th>
                  <th className="sme-tick">Vendor reliability</th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {entering.slice(0, shown).map((r) => {
              const web = websiteUrl(r.website);
              const ok = passes(r, step);
              const indepOk = r.board_n > 0 && r.indep_n / r.board_n >= R.minIndependentShare;
              return (
                <tr key={r.ticker} className={ok ? undefined : "sme-out"}>
                  <td>
                    <a className="vx-co" href={tradingviewUrl(r.ticker, r.market)} target="_blank" rel="noopener noreferrer">
                      {r.name}
                    </a>
                    <span className="vx-sub">
                      {r.ticker}
                      {r.market !== "NSE" ? ` · ${r.market}` : ""}
                      {r.migrated ? <span title="Listed as an SME IPO, now on the main board"> · from SME</span> : null}
                      <a className="np-chip" href={napkinUrl(r.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                        NP
                      </a>
                      {web ? (
                        <a className="np-chip" href={web} target="_blank" rel="noopener noreferrer" title={r.website ?? ""}>
                          Web
                        </a>
                      ) : null}
                    </span>
                  </td>
                  <td>
                    {r.industry ?? "—"}
                    {r.sector && r.sector !== r.industry ? <small className="ind-sector">{r.sector}</small> : null}
                  </td>
                  <td className={fail(r.mcap == null || r.mcap >= R.maxMcapCr)}>{cr(r.mcap)}</td>
                  <td className={fail(r.price3y == null || r.price3y <= R.price3yCagrPct)} title={r.price3y_note ?? undefined}>
                    {pct(r.price3y)}
                  </td>
                  {step === "financial" || step === "final" ? (
                    <>
                      <td className={fail(r.rev3y == null || r.rev3y <= R.revenue3yCagrPct)} title={r.rev3y == null ? "Under 4 years of saved results" : undefined}>
                        {pct(r.rev3y)}
                      </td>
                      <td className={fail(r.ebitda == null || r.ebitda <= R.ebitdaMarginPct)} title={r.fy ? `FY ending ${r.fy}` : "No saved results"}>
                        {pct(r.ebitda)}
                      </td>
                      <td className={fail(r.roce == null || r.roce <= R.rocePct)} title={r.roce == null ? "No ROCE saved for the latest year" : undefined}>
                        {pct(r.roce)}
                      </td>
                      <td className={fail(r.de == null || r.de >= R.maxDebtEquity)} title={r.de == null ? "No balance sheet saved, or negative equity" : undefined}>
                        {r.de == null ? "—" : r.de.toFixed(2)}
                      </td>
                    </>
                  ) : null}
                  {step === "governance" ? (
                    <>
                      <td className={fail(r.pledge !== 0)} title={r.pledge == null ? "No shareholding saved" : undefined}>
                        {pct(r.pledge)}
                      </td>
                      <td className={fail(!indepOk)}>
                        {r.board_n ? (
                          `${r.indep_n} of ${r.board_n}`
                        ) : (
                          <Fragment>
                            No board saved
                            {r.zauba_url ? (
                              <>
                                {" "}
                                <a href={r.zauba_url} target="_blank" rel="noopener noreferrer" title="Look the board up on Zaubacorp">
                                  Zauba ↗
                                </a>
                              </>
                            ) : null}
                          </Fragment>
                        )}
                      </td>
                      {box(r, "audit", "Clean audits")}
                    </>
                  ) : null}
                  {step === "moat" ? (
                    <>
                      {box(r, "exports", "Exports")}
                      {box(r, "certs", "Certifications")}
                      {box(r, "vendor", "Vendor reliability")}
                    </>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {entering.length > shown ? (
        <button type="button" className="cm-more" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, entering.length - shown)} more of {(entering.length - shown).toLocaleString("en-IN")}
        </button>
      ) : null}
    </div>
  );
}
