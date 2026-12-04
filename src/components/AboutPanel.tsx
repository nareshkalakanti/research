"use client";

import { FormEvent, useRef, useState } from "react";
import { TickerSuggest, type TickerSuggestHit } from "@/components/TickerSuggest";
import { aboutChainRows } from "@/lib/about-chain";
import { pickUniqueListing, rankListingQuery } from "@/lib/listing-name-match";

type About = {
  ok?: boolean;
  error?: string;
  ticker?: string;
  name?: string | null;
  headline?: string | null;
  sector?: string | null;
  sub_sector?: string | null;
  about?: string | null;
  products?: string[];
  headquarters?: string | null;
  market?: string | null;
  who_buys?: string | null;
  who_uses?: string | null;
  where_used?: string | null;
  problem_solved?: string | null;
};

/**
 * About tool: search a stock (local DB suggestions, same box as Napkin) and read
 * its saved About. Reads only what is stored, so it works offline.
 */
export function AboutPanel() {
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<About | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gen, setGen] = useState(false);
  const [genMsg, setGenMsg] = useState<string | null>(null);
  const current = useRef("");

  // Local DB first; the outside listing search only if that finds nothing (and we are online).
  const resolve = async (raw: string): Promise<string> => {
    const typed = raw.trim();
    const compact = typed.toUpperCase().replace(/\.NS$/i, "").replace(/[^A-Z0-9]/g, "");
    const lookup = async (remote: boolean): Promise<string | null> => {
      const res = await fetch(`/api/tickers?q=${encodeURIComponent(typed)}&limit=14&remote=${remote ? 1 : 0}`, {
        signal: AbortSignal.timeout(remote ? 8_000 : 5_000),
      });
      const hits = (((await res.json()) as { hits?: TickerSuggestHit[] }).hits ?? []).filter((h) => h.ticker);
      const exact = hits.find((h) => h.ticker.trim().toUpperCase() === compact);
      if (exact) return exact.ticker.trim().toUpperCase();
      const unique = pickUniqueListing(typed, hits);
      if (unique?.ticker) return unique.ticker.trim().toUpperCase();
      const top = hits[0];
      return top && rankListingQuery(typed, top.ticker, top.name) <= 3 ? top.ticker.trim().toUpperCase() : null;
    };
    try {
      const local = await lookup(false);
      if (local) return local;
    } catch {
      /* fall through */
    }
    try {
      return (await lookup(true)) ?? compact;
    } catch {
      return compact;
    }
  };

  // Answer the About prompt questions with the local LLM (Ollama) and save them.
  const generate = async (t: string) => {
    setGen(true);
    setGenMsg(null);
    try {
      const res = await fetch(`/api/napkin/about?ticker=${encodeURIComponent(t)}&generate=1`, { cache: "no-store" });
      const j = (await res.json()) as About;
      if (current.current !== t) return; // user moved to another stock
      if (j.ok === false) setGenMsg(j.error || "Could not answer the questions");
      else setData({ ...j, ticker: j.ticker || t });
    } catch (e) {
      if (current.current === t) setGenMsg(e instanceof Error ? e.message : String(e));
    } finally {
      if (current.current === t) setGen(false);
    }
  };

  const show = async (raw: string) => {
    if (!raw.trim()) return;
    setLoading(true);
    setError(null);
    setGenMsg(null);
    try {
      const t = await resolve(raw);
      setQ(t);
      const res = await fetch(`/api/napkin/about?ticker=${encodeURIComponent(t)}&cached=1`, { cache: "no-store" });
      const j = (await res.json()) as About;
      current.current = t;
      setGen(false);
      setData({ ...j, ticker: j.ticker || t });
      // No prompt answers saved yet → answer them now with the local LLM.
      const answered = !!(j.who_buys || j.who_uses || j.where_used || j.problem_solved);
      if (j.ok !== false && !answered) void generate(t);
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  // Prompt answers (Who buys · Who uses · Where used · Problems they solve); products get their own list.
  const products = (data?.products ?? []).map((p) => p.trim()).filter((p) => p.length >= 2);
  const chain = aboutChainRows(data ? { ...data, products: [] } : null);
  const uses = (data?.who_uses || "").trim().replace(/\.$/, "");
  if (uses && !/^not specified$/i.test(uses)) {
    const at = chain.findIndex((c) => c.label === "Who buys") + 1;
    chain.splice(at, 0, { label: "Who uses", text: uses });
  }
  const has = !!(data && data.ok !== false && (data.headline || data.about || chain.length || products.length));
  const meta = [data?.sub_sector || data?.sector, data?.headquarters, data?.market]
    .map((x) => (x || "").trim())
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="napkin-dash napkin-simple">
      <div className="napkin-sheet">
        <div className="napkin-logo">About</div>
        <form
          className="napkin-bar"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void show(q);
          }}
        >
          <div className="napkin-search-row">
            <TickerSuggest
              value={q}
              onChange={setQ}
              onSelect={(hit) => {
                setQ(hit.ticker);
                void show(hit.ticker);
              }}
              onSubmit={(t) => void show(t)}
              disabled={loading}
              placeholder="Search ticker or company…"
              className="napkin-ticker"
              submitLabel="go"
            />
            <button type="submit" className="napkin-analyse" disabled={loading}>
              {loading ? "…" : "GO"}
            </button>
          </div>
        </form>

        {error ? <p className="napkin-error">{error}</p> : null}

        {data ? (
          <div className="napkin-sheet-section">
            <section className="napkin-hero about-tool" aria-label={`About ${data.ticker}`}>
              <div className="about-tool-id">
                <span className="about-tool-tk">{data.ticker}</span>
                <h2 className="about-tool-name">{data.name || data.ticker}</h2>
              </div>
              {has ? (
                <div className="napkin-hero-about napkin-about-rich">
                  {data.headline ? <p className="napkin-about-headline">{data.headline}</p> : null}
                  {meta ? <p className="napkin-about-meta">{meta}</p> : null}
                  {data.about ? <p className="napkin-about-body">{data.about}</p> : null}
                  {chain.length ? (
                    <div className="napkin-about-chain">
                      {chain.map((row) => (
                        <div key={row.label} className="napkin-about-chain-row">
                          <span className="napkin-about-chain-label">{row.label}</span>
                          <p className="napkin-about-chain-text">{row.text}</p>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {products.length ? (
                    <div className="napkin-about-chain">
                      <div className="napkin-about-chain-row">
                        <span className="napkin-about-chain-label">Products</span>
                        <ul className="about-tool-list">
                          {products.map((p) => (
                            <li key={p}>{p}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="about-tool-none">No About saved for {data.ticker} yet.</p>
              )}
              {gen || genMsg ? (
                <p className="about-tool-none" aria-live="polite">
                  {gen ? "Answering the questions with local AI…" : genMsg}
                </p>
              ) : null}
            </section>
          </div>
        ) : null}
      </div>
    </div>
  );
}
