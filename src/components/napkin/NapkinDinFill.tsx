"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { notifyGovMapChanged } from "@/lib/gov-map-sync";

type Seat = { din: string; name: string; designation: string };

const titleCase = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

/**
 * Napkin › Board map: fill this stock's directors from a Zaubacorp "Current Directors"
 * screenshot (same reader and save as Research › Fill DIN), always saved on this ticker.
 */
export function NapkinDinFill({
  ticker,
  name,
  zaubaHref,
  startOpen,
}: {
  ticker: string;
  name?: string | null;
  zaubaHref?: string | null;
  /** Open when the stock has no board on file. */
  startOpen: boolean;
}) {
  const t = ticker.trim().toUpperCase();
  const [open, setOpen] = useState(startOpen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [company, setCompany] = useState("");
  const [matched, setMatched] = useState<{ ticker: string | null; name: string | null } | null>(null);
  const [seats, setSeats] = useState<Seat[]>([]);
  const [saved, setSaved] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<File | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => setOpen(startOpen), [startOpen, t]);
  useEffect(() => {
    // New stock: clear the last one's screenshot.
    setSeats([]);
    setPreview(null);
    setCompany("");
    setMatched(null);
    setSaved(null);
    setError(null);
    fileRef.current = null;
  }, [t]);
  useEffect(() => () => void (urlRef.current && URL.revokeObjectURL(urlRef.current)), []);

  const read = useCallback(
    async (file: File) => {
      fileRef.current = file;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(file);
      setPreview(urlRef.current);
      setBusy(true);
      setError(null);
      setSaved(null);
      try {
        const form = new FormData();
        form.set("file", file);
        form.set("action", "preview");
        form.set("ticker", t);
        form.set("company", name ?? "");
        const res = await fetch("/api/din-fill", { method: "POST", body: form });
        const j = (await res.json()) as {
          ok?: boolean;
          error?: string;
          ticker?: string | null;
          listing_name?: string | null;
          company_extracted?: string | null;
          seats?: Seat[];
        };
        if (!res.ok || !j.ok) throw new Error(j.error || "Could not read the screenshot");
        setSeats(j.seats ?? []);
        setCompany(j.company_extracted ?? "");
        setMatched({ ticker: j.ticker ? j.ticker.toUpperCase() : null, name: j.listing_name ?? null });
        if (!j.seats?.length) setError("No DIN rows found in this image.");
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not read the screenshot");
      } finally {
        setBusy(false);
      }
    },
    [t, name],
  );

  const save = useCallback(async () => {
    if (!seats.length) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/din-fill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", ticker: t, company: company || name || t, seats }),
      });
      const j = (await res.json()) as { ok?: boolean; error?: string; why?: string };
      if (!res.ok || !j.ok) throw new Error(j.error || "Save failed");
      setSaved(j.why || `Saved ${seats.length} directors on ${t}`);
      notifyGovMapChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }, [seats, t, company, name]);

  const onPaste = (e: React.ClipboardEvent) => {
    const f = [...e.clipboardData.items].find((i) => i.type.startsWith("image/"))?.getAsFile();
    if (!f) return;
    e.preventDefault();
    void read(f);
  };

  // The image's company resolved to another listing: say so before saving here.
  const otherListing = matched?.ticker && matched.ticker !== t ? matched : null;

  if (!open) {
    return (
      <button type="button" className="ndf-reopen" onClick={() => setOpen(true)}>
        Update directors from a Zaubacorp screenshot
      </button>
    );
  }

  return (
    <section className="ndf" aria-label="Fill directors">
      <header className="ndf-head">
        <div>
          <h3 className="ndf-title">Fill directors</h3>
          <p className="ndf-sub">
            From Zaubacorp&apos;s Current Directors table · saved on <b>{t}</b>
          </p>
        </div>
        {zaubaHref ? (
          <a className="ndf-zauba" href={zaubaHref} target="_blank" rel="noopener noreferrer">
            Open Zaubacorp ↗
          </a>
        ) : null}
      </header>

      <div className="ndf-body">
        <div
          className={`ndf-well${drag ? " is-drag" : ""}${busy ? " is-busy" : ""}${preview ? " has-img" : ""}`}
          tabIndex={0}
          role="button"
          aria-label="Paste or drop the directors screenshot"
          onPaste={onPaste}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            const f = e.dataTransfer.files[0];
            if (f?.type.startsWith("image/")) void read(f);
          }}
        >
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview} alt="Directors screenshot" />
          ) : (
            <ol className="ndf-steps">
              <li>Open the company on Zaubacorp</li>
              <li>Screenshot the Current Directors table</li>
              <li>
                Click here and paste <kbd>⌘V</kbd>, or drop the image
              </li>
            </ol>
          )}
          {busy ? <span className="ndf-busy">Reading…</span> : null}
          <label className="ndf-file">
            {preview ? "Another image" : "Choose file"}
            <input
              type="file"
              accept="image/*"
              hidden
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void read(f);
                e.target.value = "";
              }}
            />
          </label>
        </div>

        <div className="ndf-review">
          {seats.length ? (
            <>
              {company ? (
                <p className="ndf-company">
                  {titleCase(company)} · {seats.length} director{seats.length === 1 ? "" : "s"}
                </p>
              ) : null}
              {otherListing ? (
                <p className="ndf-warn">
                  This image matches {otherListing.name ?? otherListing.ticker} ({otherListing.ticker}), not {t}. Check before saving.
                </p>
              ) : null}
              <table className="ndf-table">
                <thead>
                  <tr>
                    <th>DIN</th>
                    <th>Director</th>
                    <th>Role</th>
                  </tr>
                </thead>
                <tbody>
                  {seats.map((s) => (
                    <tr key={s.din}>
                      <td className="ndf-din">{s.din}</td>
                      <td>{titleCase(s.name)}</td>
                      <td className="ndf-role">{s.designation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="ndf-actions">
                {saved ? <span className="ndf-saved">✓ {saved}</span> : null}
                <button
                  type="button"
                  className="ndf-btn ndf-btn--quiet"
                  disabled={busy || !fileRef.current}
                  onClick={() => fileRef.current && void read(fileRef.current)}
                >
                  Rescan
                </button>
                <button type="button" className="ndf-btn" disabled={busy || !!saved} onClick={() => void save()}>
                  {saved ? "Saved" : `Save ${seats.length} on ${t}`}
                </button>
              </div>
            </>
          ) : (
            <p className="ndf-empty">{error ?? "The directors read from the screenshot show here for a check before saving."}</p>
          )}
          {seats.length && error ? <p className="ndf-warn">{error}</p> : null}
        </div>
      </div>
    </section>
  );
}
