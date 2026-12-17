"use client";

import { useEffect, useMemo, useState } from "react";
import { Loading } from "@/components/Loading";

/**
 * Sector divergence: each broad sector's return, then its worst and best
 * sub-sector over the same period. Same sector, very different results:
 * picking the sector is not enough, the sub-sector decides the outcome.
 */

export type Basket = { label: string; from?: string; pct: Record<string, number | null>; n: Record<string, number> };
export type Sector = Basket & { key: string; screener: string; subs: Basket[] };

/** A sector's sub-sectors with a return and minN+ stocks, best first (the order the cards use). */
export function rankSubs(s: Sector, range: string, minN: number): Basket[] {
  return s.subs.filter((b) => b.pct[range] != null && (b.n[range] ?? 0) >= minN).sort((a, b) => b.pct[range]! - a.pct[range]!);
}

/**
 * Notes §4: "the business model decides the pricing". Within financials, asset managers vs
 * holding companies (Screener files the latter as Holding Company and Investment Company).
 */
const BUSINESS_MODEL: Record<string, Array<{ sub: string; label: string }>> = {
  financials: [
    { sub: "Asset Management Company", label: "Asset managers" },
    { sub: "Holding Company", label: "Holding companies" },
    { sub: "Investment Company", label: "Investment companies" },
  ],
};

export const RANGE_WORDS_SHORT = (range: string) => RANGE_WORDS[range] ?? range;

const RANGE_WORDS: Record<string, string> = {
  "1D": "1 day",
  "1W": "1 week",
  "1M": "1 month",
  "3M": "3 month",
  "6M": "6 month",
  "1Y": "12 month",
  "5Y": "5 year",
  YTD: "Year to date",
};

function fmt(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const r = Math.round(v);
  return `${r > 0 ? "+" : ""}${r === 0 ? 0 : r}%`;
}

const SHOW = 3;

const tone = (v: number | null | undefined) => (v == null ? "" : Math.round(v) > 0 ? " is-up" : Math.round(v) < 0 ? " is-down" : "");

/** Line icons for the broad sectors (ink, like the rest of the page). */
function SectorIcon({ k }: { k: string }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg className="div-icon" viewBox="0 0 32 32" width="30" height="30" aria-hidden>
      {k === "industrials" ? (
        <g {...p}>
          <path d="M5 28V12h8v16M13 28V6h8v22M21 28V16h6v12M3 28h26" />
          <path d="M17 3v3M8 16h2M8 20h2M8 24h2M16 10h2M16 14h2M16 18h2M16 22h2M23.5 20h1M23.5 24h1" />
        </g>
      ) : k === "discretionary" ? (
        <g {...p}>
          <path d="M7 11h18l-1.5 17h-15z" />
          <path d="M12 11V8a4 4 0 0 1 8 0v3" />
        </g>
      ) : k === "materials" ? (
        <g {...p}>
          <path d="M6 7h20M6 25h20M16 7v18M11 7v3M21 7v3M11 22v3M21 22v3" />
        </g>
      ) : k === "staples" ? (
        <g {...p}>
          <path d="M3 6h4l3 15h15l3-10H8.5" />
          <circle cx="12" cy="26" r="1.8" />
          <circle cx="23" cy="26" r="1.8" />
        </g>
      ) : k === "energy" ? (
        <g {...p}>
          <path d="M18 3 7 18h8l-2 11 12-16h-8z" />
        </g>
      ) : k === "financials" ? (
        <g {...p}>
          <ellipse cx="13" cy="8" rx="8" ry="3" />
          <path d="M5 8v5c0 1.7 3.6 3 8 3s8-1.3 8-3V8M5 13v5c0 1.7 3.6 3 8 3M5 18v5c0 1.7 3.6 3 8 3" />
          <ellipse cx="22" cy="19" rx="6" ry="2.5" />
          <path d="M16 19v5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-5" />
        </g>
      ) : k === "services" ? (
        <g {...p}>
          <rect x="4" y="10" width="24" height="16" rx="2" />
          <path d="M12 10V7a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v3M4 17h24" />
        </g>
      ) : k === "it" ? (
        <g {...p}>
          <rect x="4" y="6" width="24" height="15" rx="1.5" />
          <path d="M12 27h8M16 21v6M12 12l-3 2.5 3 2.5M20 12l3 2.5-3 2.5" />
        </g>
      ) : k === "utilities" ? (
        <g {...p}>
          <path d="M16 4c-5 6-8 10.5-8 14a8 8 0 0 0 16 0c0-3.5-3-8-8-14z" />
        </g>
      ) : k === "telecom" ? (
        <g {...p}>
          <path d="M16 14v14M11 28h10M16 14l-5 14M16 14l5 14" />
          <circle cx="16" cy="12" r="2" />
          <path d="M10.5 6.5a8 8 0 0 0 0 11M21.5 6.5a8 8 0 0 1 0 11" />
        </g>
      ) : k === "diversified" ? (
        <g {...p}>
          <rect x="5" y="5" width="9" height="9" rx="1.5" />
          <rect x="18" y="5" width="9" height="9" rx="1.5" />
          <rect x="5" y="18" width="9" height="9" rx="1.5" />
          <rect x="18" y="18" width="9" height="9" rx="1.5" />
        </g>
      ) : (
        <g {...p}>
          <path d="M16 27S4 19.5 4 11.5A6 6 0 0 1 16 8a6 6 0 0 1 12 3.5C28 19.5 16 27 16 27z" />
          <path d="M16 12v7M12.5 15.5h7" />
        </g>
      )}
    </svg>
  );
}

export default function SectorDivergence({
  range,
  weight,
  minN,
  capQs,
  source = "screener",
  capLabel,
  tick,
  openId,
  onOpen,
  onSectors,
}: {
  range: string;
  weight: "equal" | "cap";
  minN: number;
  /** Market-cap range as query params (`&minCap=…&maxCap=…`). */
  capQs: string;
  /** Screener's sector › sub-sector, Stocks Scan's sector › industry (VMono), or sector › business group (G-Mono). */
  source?: "screener" | "stockscans" | "groups";
  /** The range in words, e.g. "under ₹1,000 Cr". */
  capLabel: string;
  /** Bumped by the page's Refresh. */
  tick: number;
  /** Basket open in the page's drawer. */
  openId: string | null;
  onOpen: (id: string) => void;
  /** The loaded sectors, for the page's tailwind ranks and basket spread. */
  onSectors?: (sectors: Sector[]) => void;
}) {
  const ss = source === "stockscans";
  const grp = source === "groups";
  const subs = ss ? "industries" : grp ? "business groups" : "sub-sectors";
  const [sectors, setSectors] = useState<Sector[]>([]);
  const [asOf, setAsOf] = useState("");
  const [filled, setFilled] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    let live = true;
    setLoading(true);
    setErr("");
    fetch(`/api/sector-rotation?divergence=1&weight=${weight}${capQs}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok?: boolean; error?: string; as_of?: string; sectors?: Sector[]; filled?: number }) => {
        if (!live) return;
        if (!j.ok) throw new Error(j.error || "Could not load");
        setSectors(j.sectors ?? []);
        onSectors?.(j.sectors ?? []);
        setAsOf(j.as_of ?? "");
        setFilled(j.filled ?? 0);
      })
      .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [weight, capQs, tick]);

  const cols = useMemo(
    () =>
      // A sector with no stocks in the filters (e.g. outside the chosen theme) is left out.
      sectors.filter((s) => Object.values(s.n).some((v) => v > 0)).map((s) => {
        // Sub-sectors shown in the card's Business model block are left out of Top / Bottom.
        const shown = new Set((BUSINESS_MODEL[s.key] ?? []).map((x) => x.sub));
        const ranked = rankSubs(s, range, minN).filter((b) => !shown.has(b.label));
        // Best three on top, worst three below (fewer when a sector has under six).
        const nTop = Math.min(SHOW, Math.ceil(ranked.length / 2));
        const nBottom = Math.min(SHOW, ranked.length - nTop);
        return {
          s,
          top: ranked.slice(0, nTop),
          bottom: ranked.slice(ranked.length - nBottom).reverse(),
          counted: ranked.length,
        };
      }),
    [sectors, range, minN],
  );

  const weightWord = weight === "cap" ? "cap-weighted" : "equal-weighted";
  const idOf = (s: Sector, sub?: Basket) => `div:${s.key}${sub ? `|${sub.label}` : ""}`;

  const row = (s: Sector, b: Basket, name?: string) => {
    const id = idOf(s, b);
    return (
      <li key={b.label}>
        <button
          type="button"
          className={openId === id ? "div-row is-open" : "div-row"}
          onClick={() => onOpen(id)}
          title={`${b.label} · ${b.n[range]} stocks · open stocks`}
        >
          <span className="div-row-name">{name ?? b.label}</span>
          <span className={`div-row-pct${tone(b.pct[range])}`}>{fmt(b.pct[range])}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="div-wrap">
      <h3 className="div-title">
        Sector Divergence – {RANGE_WORDS[range] ?? range} Performance
      </h3>
      <p className="div-sub">
          <>
            {grp ? `Business groups with a company ${capLabel}, returns from all their companies.` : `Companies ${capLabel}.`} Each {ss ? "Stocks Scan" : "Screener"} sector&apos;s return, its best and worst {subs}
            {filled ? (
              <span title="Stocks Screener has no sub-sector for, placed by their Stocks Scan industry: each industry goes to the Screener sub-sector most of its Screener-labelled stocks share (3+ shared stocks, 60%+ on one sub-sector)">
                {`, ${filled} unlabelled stocks placed by their Stocks Scan industry`}
              </span>
            ) : null}
            , {weightWord}
          </>
        {minN > 1 ? `, ${subs} with ${minN}+ stocks` : ""}
        {asOf ? ` · as of ${asOf}` : ""} · click any line for its stocks
      </p>
      {err ? <p className="table-meta">{err}</p> : null}
      {loading && !sectors.length ? <Loading label="Building sector baskets" variant="block" /> : null}
      {sectors.length ? (
        <div className={loading ? "div-grid is-loading" : "div-grid"}>
          {!cols.length ? <p className="div-none">No stocks match these filters.</p> : null}
          {cols.map(({ s, top, bottom, counted }) => {
            const gap = top[0] && bottom[0] ? top[0].pct[range]! - bottom[0].pct[range]! : null;
            const id = idOf(s);
            return (
              <section key={s.key} className="div-col">
                <button
                  type="button"
                  className={openId === id ? "div-cell div-cell--sector is-open" : "div-cell div-cell--sector"}
                  onClick={() => onOpen(id)}
                  title={`${s.label} · ${s.n[range] ?? 0} stocks · ${counted} ${subs} counted${gap != null ? ` · best − worst ${gap.toFixed(0)} pts` : ""} · open stocks`}
                >
                  {ss ? null : <SectorIcon k={grp ? s.key.replace(/^grp-/, "") : s.key} />}
                  <span className={`div-pct div-pct--big${tone(s.pct[range])}`}>{fmt(s.pct[range])}</span>
                  <span className="div-name">{s.label}</span>
                </button>
                <div className="div-block">
                  <span className="div-tag">Top</span>
                  {top.length ? <ol className="div-list">{top.map((b) => row(s, b))}</ol> : <p className="div-none">—</p>}
                </div>
                <div className="div-block">
                  <span className="div-tag">Bottom</span>
                  {bottom.length ? (
                    <ol className="div-list">{bottom.map((b) => row(s, b))}</ol>
                  ) : (
                    <p className="div-none" title={`Not enough ${subs} with ${minN}+ stocks`}>—</p>
                  )}
                </div>
                {(() => {
                  const bm = (BUSINESS_MODEL[s.key] ?? [])
                    .map((x) => ({ ...x, b: s.subs.find((b) => b.label === x.sub && b.pct[range] != null) }))
                    .filter((x): x is { sub: string; label: string; b: Basket } => !!x.b);
                  return bm.length ? (
                    <div className="div-block">
                      <span
                        className="div-tag"
                        title="The business model decides the pricing: asset managers and holding companies both own stocks underneath, yet their returns differ (framework notes §4)"
                      >
                        Business model
                      </span>
                      <ol className="div-list">{bm.map((x) => row(s, x.b, x.label))}</ol>
                    </div>
                  ) : null;
                })()}
              </section>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
