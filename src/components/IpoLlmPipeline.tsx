"use client";

/**
 * IPO › LLM strategy: the offline pipeline's status (download → match → read → model)
 * and buttons to run the next step. One step runs at a time; the card polls while one runs.
 */
import { useCallback, useEffect, useState } from "react";

type Step = { id: string; label: string; cmd: string };
type Status =
  | { ok: false; error: string }
  | {
      ok: true;
      cutoff: string;
      download: { listed: number; downloaded: number; missing: string[] };
      match: { matched: number; with_pdf: number; at: string | null };
      read: { read: number; to_read: number; extras_due: number; of: number };
      financials: { full: number; partial: number; none: number; refinable: number; problems: Array<{ problem: string; n: number }> };
      model: { built_at: string; with_signals: number | null; labelled: number | null; auc: number | null; stale: boolean } | null;
      running: Array<{ pid: number; step: string; label: string }>;
      log: { file: string; at: string; lines: string[] } | null;
      todo: Array<{ step: string; label: string; why: string }>;
      steps: Step[];
    };

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

export function IpoLlmPipeline() {
  const [s, setS] = useState<Status | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);

  const load = useCallback(() => {
    fetch("/api/ipo-llm/pipeline", { cache: "no-store" })
      .then((r) => r.json() as Promise<Status>)
      .then(setS)
      .catch((e: unknown) => setS({ ok: false, error: e instanceof Error ? e.message : String(e) }));
  }, []);
  useEffect(load, [load]);
  const busy = s?.ok ? s.running.length > 0 : false;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [busy, load]);

  const run = (step: string) => {
    setErr(null);
    fetch("/api/ipo-llm/pipeline", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ step }) })
      .then((r) => r.json() as Promise<{ ok: boolean; error?: string }>)
      .then((j) => {
        if (!j.ok) setErr(j.error ?? "could not start");
        setLogOpen(true);
        load();
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  };

  if (!s) return <div className="vx-card ipo-pipe"><span className="vx-hint">Pipeline status…</span></div>;
  if (!s.ok) return <div className="vx-card ipo-pipe"><span className="vx-hint">Pipeline status: {s.error}</span></div>;

  const next = s.todo[0];
  const f = s.financials;
  const stepOf = new Map(s.steps.map((x) => [x.id, x]));
  const todoOf = new Map(s.todo.map((t) => [t.step, t]));
  const rows: Array<{ id: string; name: string; value: string; title: string; also?: string[] }> = [
    {
      id: "collect",
      name: "1. Download",
      value: `${s.download.downloaded} / ${s.download.listed}`,
      title: [
        `Red Herring Prospectuses on SEBI dated up to ${s.cutoff} (companies trading 6+ months).`,
        s.download.missing.length ? `Not downloaded (first ${s.download.missing.length}):\n${s.download.missing.join("\n")}` : "All downloaded.",
      ].join("\n"),
    },
    {
      id: "match",
      name: "2. Match",
      value: `${s.match.with_pdf} matched`,
      title: `Prospectuses matched to a listed stock (with the PDF): ${s.match.with_pdf}. Last match ${when(s.match.at)}.`,
    },
    {
      id: "extract",
      name: "3. Read",
      value: `${s.read.read} / ${s.read.of}${s.read.extras_due ? ` · ${s.read.extras_due} need new fields` : ""}`,
      title: `Read by the local LLM and checked against the page. ${s.read.to_read} still to read; ${s.read.extras_due} read before the offer-for-sale and cash-flow fields were added.`,
      also: ["reparse"],
    },
    {
      id: "refin",
      name: "   Financials",
      value: `${f.full} full · ${f.partial} partial · ${f.none} none`,
      title: [
        "Summary financials per prospectus read (6 values: net worth, revenue, profit, EPS, NAV, borrowings). Full = 4 or more.",
        ...f.problems.map((p) => `${p.n} × ${p.problem}`),
        f.refinable ? `${f.refinable} had no summary page found: "Re-read missing financials" reads split summary chapters by code (no LLM).` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    },
    {
      id: "model",
      name: "4. Model",
      value: s.model ? `${when(s.model.built_at)} · AUC ${s.model.auc?.toFixed(2) ?? "—"}${s.model.stale ? " · out of date" : ""}` : "not trained",
      title: s.model
        ? `Trained on ${s.model.labelled} labelled IPOs out of ${s.model.with_signals} read. AUC 0.50 = no better than chance.${s.model.stale ? "\nProspectuses were read after this model was trained." : ""}`
        : "No model yet.",
    },
  ];

  return (
    <div className="vx-card vx-table-card ipo-pipe">
      <div className="vx-table-head">
        <span className="vx-label vx-label--title">Pipeline</span>
        <span className="vx-hint">
          {busy ? (
            <>Running: {s.running.map((r) => r.label).join(", ")}</>
          ) : next ? (
            <>Next: {next.label} ({next.why})</>
          ) : (
            "Up to date"
          )}
        </span>
      </div>
      <table className="vx-table">
        <tbody>
          {rows.map((r) => {
            const t = todoOf.get(r.id);
            const isRun = s.running.some((x) => x.step === r.id);
            const step = stepOf.get(r.id);
            return (
              <tr key={r.id}>
                <td title={r.title}>{r.name}</td>
                <td className="num" title={r.title}>
                  {r.value}
                </td>
                <td className="ipo-pipe-act">
                  {isRun ? (
                    <span className="ipo-pipe-run">Running…</span>
                  ) : step ? (
                    <button
                      type="button"
                      className={`ipo-pipe-btn${next?.step === r.id ? " ipo-pipe-btn--next" : ""}`}
                      disabled={busy || (!t && r.id !== "model")}
                      title={`${t ? t.why : "Nothing to do"}\n${step.cmd}`}
                      onClick={() => run(r.id)}
                    >
                      {step.label}
                    </button>
                  ) : null}
                  {r.also?.map((id) => {
                    const a = stepOf.get(id);
                    return a ? (
                      <button key={id} type="button" className="ipo-pipe-btn" disabled={busy} title={`Rerun the code checks on saved answers (no LLM)\n${a.cmd}`} onClick={() => run(id)}>
                        {a.label}
                      </button>
                    ) : null;
                  })}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {err ? <span className="vx-hint ipo-pipe-err">{err}</span> : null}
      {s.log ? (
        <div className="ipo-pipe-log">
          <button type="button" className="cm-close" onClick={() => setLogOpen((v) => !v)}>
            {logOpen ? "Hide log" : "Show log"} · {s.log.file} · {when(s.log.at)}
          </button>
          {logOpen ? <pre>{s.log.lines.join("\n")}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}
