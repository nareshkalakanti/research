"use client";

/**
 * IPO › LLM Strategy: IPO prospectus picks (4–6 stocks). The model is built offline
 * (notes/README-llm.md: npm run llm:collect → llm:match → llm:extract → llm:model);
 * /api/ipo-llm applies the Portfolio score filter. Explanations sit in hover text.
 */
import { useEffect, useState } from "react";
import { napkinUrl, tradingviewUrl, websiteUrl } from "@/lib/links";
import { IpoLlmPipeline } from "@/components/IpoLlmPipeline";

const NOTE =
  "IPO prospectus picks (4–6 stocks): LLM model extracts key signals from IPO Red Herring Prospectuses of companies that have been trading for at least 6 months. A machine learning model trained on this data identifies high-potential stocks, further filtered by balance sheet quality and valuation metrics.";

type Pick = {
  ticker: string;
  name: string;
  listing_date: string;
  issue_price: number;
  last_close: number | null;
  since_listing: number | null;
  score: number;
  years: string | null;
  features: Record<string, number | null>;
  sources: {
    financials_page: number | null;
    promoter: { page: number; quote: string } | null;
    customers: { page: number; quote: string } | null;
  };
  industry: string | null;
  sector: string | null;
  web: string | null;
  portfolio: { rating: string; total: number; total_max: number; quality: number; valuation: number };
};
type Resp =
  | { ok: false; error: string }
  | { ok: true; ready: false; progress?: { listed: number; downloaded: number; matched: number; read: number } }
  | {
      ok: true;
      ready: true;
      built_at: string;
      label: string;
      window: { from: string; to: string };
      counts: { matched: number; with_signals: number; labelled: number; candidates: number };
      test: {
        train_n: number;
        test_n: number;
        test_from: string;
        test_to: string;
        accuracy: number;
        base_rate: number;
        auc: number | null;
        top_n: number;
        top_hit_rate: number;
        top_avg_excess: number;
        all_avg_excess: number;
      };
      weights: Array<{ id: string; label: string; weight: number }>;
      rules: { max: number; min_score: number; rating: string };
      picks: Pick[];
      passed_over: Pick[];
    };

/** One candidate row: picks and passed-over stocks share the columns. */
function row(p: Pick) {
  const web = websiteUrl(p.web);
  return (
    <tr key={p.ticker}>
      <td>
        <a className="vx-co" href={tradingviewUrl(p.ticker, "NSE")} target="_blank" rel="noopener noreferrer">
          {p.name}
        </a>
        <span className="vx-sub">
          {p.ticker}
          <a className="np-chip" href={napkinUrl(p.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
            NP
          </a>
          {web ? (
            <a className="np-chip" href={web} target="_blank" rel="noopener noreferrer" title={p.web ?? ""}>
              Web
            </a>
          ) : null}
        </span>
      </td>
      <td className="pa-sector">
        {p.industry || p.sector || "—"}
        {p.industry && p.sector && p.sector !== p.industry ? <small className="ind-sector">{p.sector}</small> : null}
      </td>
      <td title={`Issue price ₹${p.issue_price}`}>{date(p.listing_date)}</td>
      <td
        className={`num ${p.since_listing == null ? "" : p.since_listing >= 0 ? "pos-t" : "neg"}`}
        title={p.last_close != null ? `₹${p.issue_price} → ₹${p.last_close.toFixed(1)}` : undefined}
      >
        {pct(p.since_listing)}
      </td>
      <td className="num" title={signalsTitle(p)}>
        {pct(p.score)}
      </td>
      <td className="num" title={`Quality ${p.portfolio.quality} · valuation ${p.portfolio.valuation}`}>
        {p.portfolio.rating} {p.portfolio.total}/{p.portfolio.total_max}
      </td>
    </tr>
  );
}

const pct = (x: number | null | undefined, d = 0) => (x == null || !Number.isFinite(x) ? "—" : `${(x * 100).toFixed(d)}%`);
const date = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The prospectus signals behind a score, with the pages they came from. */
function signalsTitle(p: Pick): string {
  const f = p.features;
  const fin = p.sources.financials_page != null ? ` (p. ${p.sources.financials_page})` : "";
  const lines = [
    `From the prospectus${p.years ? `, ${p.years}` : ""}:`,
    `Revenue growth a year: ${pct(f.rev_cagr)}${fin}`,
    `Profit margin: ${pct(f.pat_margin, 1)}`,
    `Return on net worth: ${pct(f.roe)}`,
    `Borrowings ÷ net worth: ${f.debt_equity == null ? "—" : f.debt_equity.toFixed(2)}`,
    `Issue P/E: ${f.earnings_yield == null ? "—" : f.earnings_yield > 0 ? (1 / f.earnings_yield).toFixed(1) : "loss"}`,
    `Issue P/B: ${f.book_yield == null || f.book_yield <= 0 ? "—" : (1 / f.book_yield).toFixed(1)}`,
    `Promoters pre-offer: ${f.promoter_pre == null ? "—" : `${f.promoter_pre}%${p.sources.promoter ? ` (p. ${p.sources.promoter.page})` : ""}`}`,
    `Top 10 customers: ${f.top10_customers == null ? "not disclosed" : `${f.top10_customers}%${p.sources.customers ? ` (p. ${p.sources.customers.page})` : ""}`}`,
    `Offer for sale share: ${pct(f.ofs_share)}`,
    `Operating cash flow ÷ profit: ${f.cash_conversion == null ? "—" : f.cash_conversion.toFixed(2)}`,
    `Momentum, first 6 months vs Nifty 500: ${pct(f.mom6)}`,
  ];
  return lines.join("\n");
}

export function IpoLlmPanel() {
  const [data, setData] = useState<Resp | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/ipo-llm")
      .then((r) => r.json() as Promise<Resp>)
      .then((j) => live && setData(j))
      .catch((e: unknown) => live && setData({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, []);

  const ready = data?.ok && data.ready ? data : null;
  const method = ready
    ? [
        NOTE,
        "",
        `Candidates: mainboard IPOs listed ${date(ready.window.from)} – ${date(ready.window.to)} (6–18 months ago) whose prospectus was read.`,
        `Model: logistic regression on prospectus signals, trained on ${ready.counts.labelled} earlier IPOs. Label: ${ready.label}.`,
        `Filter: model score ≥ ${pct(ready.rules.min_score)}, then ${ready.rules.rating}. Up to ${ready.rules.max} picks, in model order.`,
        "",
        "Signal weights (standardised):",
        ...ready.weights.map((w) => `${w.weight >= 0 ? "+" : "−"}${Math.abs(w.weight).toFixed(2)}  ${w.label}`),
      ].join("\n")
    : NOTE;

  return (
    <section className="vx ipo-llm">
      <header className="vx-head">
        <div>
          <span className="vx-eyebrow">IPO · LLM strategy</span>
          <h2 className="vx-title" title={method}>
            IPO prospectus <span>picks</span>
          </h2>
        </div>
      </header>

      <IpoLlmPipeline />

      {!data ? (
        <div className="vx-card ipo-llm-card">
          <span className="vx-hint">Scoring candidates with the Portfolio rules…</span>
        </div>
      ) : !data.ok ? (
        <div className="vx-card ipo-llm-card">
          <span className="vx-hint">Error: {data.error}</span>
        </div>
      ) : !data.ready ? (
        <div className="vx-card vx-table-card" title={NOTE}>
          <div className="vx-table-head">
            <span className="vx-label vx-label--title">Building the model</span>
            <span className="vx-hint">Picks appear here once every prospectus is read and the model is trained</span>
          </div>
          <table className="vx-table">
            <tbody>
              <tr title="Red Herring Prospectuses on SEBI since Oct 2022, downloaded once (npm run llm:collect)">
                <td>1. Prospectuses downloaded</td>
                <td className="num">
                  {data.progress?.downloaded ?? 0} / {data.progress?.listed ?? 0}
                </td>
              </tr>
              <tr title="Read by the local LLM and checked against the page (npm run llm:extract)">
                <td>2. Prospectuses read</td>
                <td className="num">
                  {data.progress?.read ?? 0} / {data.progress?.matched ?? 0}
                </td>
              </tr>
              <tr title="Trained on older IPOs, tested on newer ones (npm run llm:model)">
                <td>3. Model trained</td>
                <td className="num">not yet</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="vx-card vx-table-card">
            <div className="vx-table-head">
              <span className="vx-label vx-label--title">
                {data.picks.length} pick{data.picks.length === 1 ? "" : "s"}
              </span>
              <span className="vx-hint">
                Model score, then Portfolio Good or Excellent
                {data.picks.length && data.picks.length < 4 ? ` · only ${data.picks.length} passed` : ""}
              </span>
            </div>
            {data.picks.length ? (
            <table className="vx-table">
              <thead>
                <tr>
                  <th>Stock</th>
                  <th>Industry</th>
                  <th>Listed</th>
                  <th className="num">Since issue</th>
                  <th className="num" title="Chance of beating the Nifty 500 over the next 12 months, by the model">
                    Model
                  </th>
                  <th className="num" title="Portfolio score: quality (fundamentals + management) and valuation">
                    Portfolio
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.picks.map(row)}
              </tbody>
            </table>
            ) : (
              <span className="vx-hint ipo-llm-none">No candidate passed the Portfolio filter: see passed over below</span>
            )}
          </div>

          {data.passed_over.length ? (
            <div className="vx-card vx-table-card">
              <div className="vx-table-head">
                <span className="vx-label vx-label--title">{data.passed_over.length} passed over</span>
                <span className="vx-hint" title={`Model score ≥ ${pct(data.rules.min_score)}, but the Portfolio score is below Good, so not a pick`}>
                  Model score, Portfolio below Good
                </span>
              </div>
              <table className="vx-table">
                <thead>
                  <tr>
                    <th>Stock</th>
                    <th>Industry</th>
                    <th>Listed</th>
                    <th className="num">Since issue</th>
                    <th className="num" title="Chance of beating the Nifty 500 over the next 12 months, by the model">
                      Model
                    </th>
                    <th className="num" title="Portfolio score: quality (fundamentals + management) and valuation">
                      Portfolio
                    </th>
                  </tr>
                </thead>
                <tbody>{data.passed_over.map(row)}</tbody>
              </table>
            </div>
          ) : null}

          <span
            className="vx-hint ipo-llm-test"
            title={[
              `Trained on ${data.test.train_n} IPOs, tested on the next ${data.test.test_n} (listed ${date(data.test.test_from)} – ${date(data.test.test_to)}), which it never saw.`,
              `Accuracy ${pct(data.test.accuracy)}; always guessing the more common outcome: ${pct(Math.max(data.test.base_rate, 1 - data.test.base_rate))}.`,
              `AUC ${data.test.auc?.toFixed(2) ?? "—"} (0.50 = no better than chance).`,
              `Top ${data.test.top_n} by score: ${pct(data.test.top_hit_rate)} beat the Nifty 500, average ${pct(data.test.top_avg_excess, 1)} vs the Nifty 500; all ${data.test.test_n}: ${pct(data.test.base_rate)} beat, average ${pct(data.test.all_avg_excess, 1)}.`,
            ].join("\n")}
          >
            Back-test on unseen IPOs: top {data.test.top_n} by score {pct(data.test.top_hit_rate)} beat the Nifty 500 vs {pct(data.test.base_rate)} for all · AUC{" "}
            {data.test.auc?.toFixed(2) ?? "—"}
          </span>
        </>
      )}
    </section>
  );
}
