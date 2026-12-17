"use client";

import { useEffect, useState } from "react";
import { PageHead } from "@/components/FilterBar";
import { napkinUrl } from "@/lib/links";
import type { DemergerRow, DemergerStep } from "@/lib/demergers";

/**
 * Demergers — every company with a demerger in Screener's announcements, and how far it
 * has got: Board approval → NCLT approval → Record date → Listing. Each date opens the filing.
 */

type FetchResult = { ok: boolean; error?: string; pages: number; added: number; total: number };
type FetchJob = { running: boolean; startedAt: string; step: string; result: FetchResult | null };

/** The demerger flow: Scheme → Approvals (shareholders, creditors, NCLT) → Record date → Listing. */
const COLS: Array<{ k: "board" | "holders" | "creditors" | "nclt" | "record" | "listing"; head: string; tip: string; group?: true }> = [
  { k: "board", head: "Scheme", tip: "Board approves the scheme of arrangement (latest one if there were several)" },
  { k: "holders", head: "Shareholders", tip: "Equity shareholders approve the scheme (result of the NCLT-convened meeting / postal ballot)", group: true },
  { k: "creditors", head: "Creditors", tip: "Creditors approve the scheme (result of the NCLT-convened meeting). ✗ can also mean NCLT did not need this meeting", group: true },
  { k: "nclt", head: "NCLT", tip: "NCLT sanctions the scheme", group: true },
  { k: "record", head: "Record Date", tip: "Record date for allotting the new company's shares (the filing date when the filing does not state it)" },
  { k: "listing", head: "Listing", tip: "New company's shares listed / trading approval" },
];

/** "2026-12-09" → "09/12/2026". */
const dmy = (iso: string) => iso.split("-").reverse().join("/");

function Step({ s }: { s: DemergerStep }) {
  if (!s) return <span className="dm-no" aria-label="Not yet">✗</span>;
  return (
    <a
      className="dm-yes"
      href={s.url}
      target="_blank"
      rel="noopener noreferrer"
      title={s.filed !== s.date ? `${s.title}\nFiled ${dmy(s.filed)}` : s.title}
    >
      <span aria-hidden>✓</span> {dmy(s.date)}
    </a>
  );
}

export function DemergersPanel() {
  const [rows, setRows] = useState<DemergerRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = () =>
    fetch("/api/demergers", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok: boolean; rows?: DemergerRow[]; job?: FetchJob | null; error?: string }) => j);

  /** Check the background job every 3 s until it is done; a dropped poll just tries again. */
  const poll = (startedAt: string) => {
    window.setTimeout(() => {
      void load()
        .then((j) => {
          const job = j.job;
          if (j.rows) setRows(j.rows);
          if (!job || job.startedAt !== startedAt) {
            setFetching(false);
            return;
          }
          if (job.running) {
            setNote(job.step);
            poll(startedAt);
            return;
          }
          setFetching(false);
          const r = job.result;
          setNote(
            !r
              ? null
              : r.ok
                ? `${r.added} new filings from ${r.pages} page${r.pages === 1 ? "" : "s"} · ${r.total} saved`
                : `Fetch failed: ${r.error ?? "error"}`,
          );
        })
        .catch(() => poll(startedAt));
    }, 3000);
  };

  useEffect(() => {
    let live = true;
    void load()
      .then((j) => {
        if (!live) return;
        if (j.ok && j.rows) setRows(j.rows);
        else setError(j.error ?? "Could not load demergers");
        // A run started earlier (or in another tab) is still going: show it.
        if (j.job?.running) {
          setFetching(true);
          setNote(j.job.step);
          poll(j.job.startedAt);
        }
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchLatest = () => {
    setFetching(true);
    setNote("Starting…");
    void fetch("/api/demergers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fetchLatest: true }),
    })
      .then((r) => r.json())
      .then((j: { ok: boolean; error?: string; job?: FetchJob }) => {
        if (!j.ok || !j.job) {
          setFetching(false);
          setNote(`Fetch failed: ${j.error ?? "error"}`);
          return;
        }
        poll(j.job.startedAt);
      })
      .catch((e) => {
        setFetching(false);
        setNote(`Fetch failed: ${String(e)}`);
      });
  };

  return (
    <div className="dm-page">
      <PageHead
        title="Demergers"
        sub="Companies splitting off a business, and how far each demerger has got. Each date opens the filing."
      >
        <p>
          Source: Screener&apos;s announcement search for &quot;demerger&quot; (NSE and BSE filings). Each filing is
          sorted into a step from its title and summary:
        </p>
        <ol>
          <li>Scheme: the board approves the scheme of arrangement (the latest one starts the current demerger).</li>
          <li>
            Approvals: equity shareholders and creditors vote at NCLT-convened meetings, then the NCLT sanctions the
            scheme.
          </li>
          <li>Record Date: the date that decides who gets the new company&apos;s shares.</li>
          <li>Listing: the new company&apos;s shares get listing / trading approval.</li>
        </ol>
        <p>
          ✗ means no filing for that step yet. The first Fetch latest reads every page (a few minutes); later ones
          read only what is new.
        </p>
      </PageHead>

      <div className="bb-add">
        <button
          type="button"
          onClick={fetchLatest}
          disabled={fetching}
          title="Read Screener's demerger announcements (newest first) and save the new ones"
        >
          {fetching ? "Fetching…" : "Fetch latest"}
        </button>
        {note ? <span className="bb-note">{note}</span> : null}
      </div>

      {error ? <p className="bb-error">{error}</p> : null}

      {rows == null ? (
        <p className="vx-hint">{error ? "" : "Loading…"}</p>
      ) : rows.length === 0 ? (
        <p className="vx-hint">No demergers saved yet — click Fetch latest.</p>
      ) : (
        <div className="vx-scroll">
          <table className="vx-table dm-table">
            <thead>
              <tr className="dm-group">
                <th colSpan={3} />
                <th colSpan={COLS.filter((c) => c.group).length} title="Shareholders, creditors and NCLT">
                  Approvals
                </th>
                <th colSpan={2} />
              </tr>
              <tr>
                <th className="num">#</th>
                <th>Company</th>
                {COLS.map((c) => (
                  <th key={c.k} title={c.tip}>
                    {c.head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.slug}>
                  <td className="num dm-n">{i + 1}.</td>
                  <td>
                    <a className="dm-co" href={napkinUrl(r.slug)} target="_blank" rel="noopener noreferrer" title={`${r.slug} — open in Napkin`}>
                      {r.name}
                    </a>
                  </td>
                  {COLS.map((c) => (
                    <td key={c.k}>
                      <Step s={r[c.k]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
