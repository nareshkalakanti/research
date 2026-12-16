"use client";

import { useEffect, useRef, useState } from "react";
import type { Announcement } from "@/lib/screener-announcements";

type Data = { t: string; items: Announcement[]; important_loaded: boolean };

const SHOW = 8;
const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/**
 * Napkin: Screener announcements (exchange filings), each with Screener's one-line AI summary.
 * Recent 5 from the company page, plus Screener's Important list (needs the Screener login).
 */
export function NapkinAnnouncements({ ticker }: { ticker: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // Load only once the section is near the screen: its Screener calls queue behind (and
  // ahead of) the rest of Napkin's, so they wait until the reader scrolls down.
  const boxRef = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<string | null>(null);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || seen === ticker) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          setSeen(ticker);
          io.disconnect();
        }
      },
      { rootMargin: "300px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ticker, seen]);

  useEffect(() => {
    if (seen !== ticker) return;
    let live = true;
    setError(null);
    setAll(false);
    void fetch(`/api/napkin/announcements?ticker=${encodeURIComponent(ticker)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok: boolean; error?: string; items?: Announcement[]; important_loaded?: boolean }) => {
        if (!live) return;
        if (j.ok) setData({ t: ticker, items: j.items ?? [], important_loaded: !!j.important_loaded });
        else setError(j.error ?? "Could not load");
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [ticker, seen]);

  const ready = data && data.t === ticker;
  const list = ready ? (all ? data.items : data.items.slice(0, SHOW)) : [];

  return (
    <div ref={boxRef} className="napkin-sheet-section napkin-ann">
      <div className="napkin-holders-head">
        <h2 className="napkin-block-title">Announcements</h2>
        <span className="napkin-holders-note">
          Screener AI summaries{ready && !data.important_loaded ? " · Important list needs the Screener login" : ""}
        </span>
      </div>
      {error ? (
        <p className="napkin-holders-note">Could not load: {error}</p>
      ) : !ready ? (
        <p className="napkin-holders-note">Loading…</p>
      ) : !data.items.length ? (
        <p className="napkin-holders-note">No announcements on Screener.</p>
      ) : (
        <>
          <ul className="napkin-ann-list">
            {list.map((a) => (
              <li key={a.url}>
                <time dateTime={a.date}>{fmtDate(a.date)}</time>
                <div>
                  <a href={a.url} target="_blank" rel="noopener noreferrer" title="Open the filing">
                    {a.summary ?? a.title}
                  </a>
                  {a.summary ? <small>{a.title}</small> : null}
                </div>
                {a.important ? <span className="napkin-ann-tag" title="On Screener's Important list">Important</span> : <span />}
              </li>
            ))}
          </ul>
          {data.items.length > SHOW ? (
            <button type="button" className="napkin-ann-more" onClick={() => setAll((v) => !v)}>
              {all ? "Show fewer" : `Show all ${data.items.length}`}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
