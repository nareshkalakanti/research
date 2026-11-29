"use client";

import { useEffect, useMemo, useState } from "react";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import { WatchButton } from "@/components/WatchButton";
import { NapkinPeStrip } from "@/components/napkin/NapkinPeStrip";
import { listingDisplaySymbol, tradingviewUrl, websiteUrl } from "@/lib/links";
import { formatNapkinRupee } from "@/lib/napkin/format";
import type { ExpandQuarterData } from "@/lib/use-expand-quarters";

type AboutPayload = {
  ok?: boolean;
  about?: string | null;
  headline?: string | null;
  sector?: string | null;
  sub_sector?: string | null;
  headquarters?: string | null;
  market?: string | null;
  products?: string[];
  who_buys?: string | null;
  who_uses?: string | null;
  where_used?: string | null;
  problem_solved?: string | null;
};

type TapeBits = {
  price: number | null;
  prev_close: number | null;
  week52_low: number | null;
  week52_high: number | null;
};

function initials(name: string, ticker: string): string {
  const stop = /^(ltd|limited|the|and|&|of|india|bank|banks|private|public)$/i;
  const parts = name
    .replace(/\([^)]*\)/g, " ")
    .split(/[\s./]+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0 && !stop.test(w));
  if (parts.length >= 2) return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  if (parts[0] && parts[0].length >= 2) return parts[0].slice(0, 2).toUpperCase();
  return ticker.slice(0, 2).toUpperCase();
}

function fmtPx(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return formatNapkinRupee(n);
}

function fmtPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(1)}%`;
}

function asOfLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** Napkin top card: identity · price · 52-week range · about (theme colours, not a brand copy). */
export function NapkinStockHero({
  ticker,
  name,
  exchange,
  yfSymbol,
  sector,
  industry,
  mcapLabel,
  priceFallback,
  fetchedAt,
  website,
  pe,
  ttmEps,
  qtr,
}: {
  ticker: string;
  name: string;
  exchange?: string | null;
  yfSymbol?: string | null;
  sector?: string | null;
  industry?: string | null;
  mcapLabel?: string | null;
  priceFallback?: number | null;
  fetchedAt?: string | null;
  website?: string | null;
  pe?: string | null;
  ttmEps?: number | null;
  qtr?: ExpandQuarterData | null;
}) {
  const [tape, setTape] = useState<TapeBits | null>(null);
  const [about, setAbout] = useState<AboutPayload | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);

  const listing = (exchange || "").trim();
  const yf = (yfSymbol || "").toUpperCase();
  const tvMarket = yf.endsWith(".BO")
    ? /^BSE\b/i.test(listing)
      ? listing
      : listing && /SME|EMERGE/i.test(listing)
        ? listing
        : "BSE"
    : listing || "NSE";
  const exchLabel = (tvMarket || "NSE").replace(/\s+/g, " ");
  const tvLabel = listingDisplaySymbol(ticker, tvMarket) || ticker;
  const site = websiteUrl(website ?? null);

  useEffect(() => {
    let live = true;
    const t = ticker.trim().toUpperCase();
    if (!t) return;
    const q = new URLSearchParams({ ticker: t });
    if (listing) q.set("market", listing);
    void fetch(`/api/quote-tape?${q}`, { signal: AbortSignal.timeout(60_000) })
      .then((r) => r.json())
      .then((j: { ok?: boolean; tape?: TapeBits }) => {
        if (!live || !j.ok || !j.tape) return;
        setTape({
          price: j.tape.price ?? null,
          prev_close: j.tape.prev_close ?? null,
          week52_low: j.tape.week52_low ?? null,
          week52_high: j.tape.week52_high ?? null,
        });
      })
      .catch(() => {
        /* keep priceFallback */
      });
    return () => {
      live = false;
    };
  }, [ticker, listing]);

  useEffect(() => {
    let live = true;
    setAboutOpen(false);
    const t = ticker.trim().toUpperCase();
    if (!t) return;
    const q = new URLSearchParams({ ticker: t });
    if (listing) q.set("market", listing);
    if (name.trim()) q.set("name", name.trim());
    void fetch(`/api/napkin/about?${q}`, { cache: "no-store", signal: AbortSignal.timeout(90_000) })
      .then((r) => r.json())
      .then((j: AboutPayload) => {
        if (!live || j.ok === false) return;
        // Old Napkin About: headline · sector meta · short body · products (not a Yahoo dump).
        setAbout({
          ok: true,
          headline: (j.headline || "").trim() || null,
          about: (j.about || "").trim() || null,
          who_buys: (j.who_buys || "").trim() || null,
          who_uses: (j.who_uses || "").trim() || null,
          where_used: (j.where_used || "").trim() || null,
          problem_solved: (j.problem_solved || "").trim() || null,
          sector: (j.sector || "").trim() || null,
          sub_sector: (j.sub_sector || "").trim() || null,
          headquarters: (j.headquarters || "").trim() || null,
          market: (j.market || "").trim() || null,
          products: Array.isArray(j.products) ? j.products.map((p) => p.trim()).filter(Boolean) : [],
        });
      })
      .catch(() => {
        if (live) setAbout(null);
      });
    return () => {
      live = false;
    };
  }, [ticker, listing, name]);

  const price = tape?.price ?? priceFallback ?? null;
  const changePct = useMemo(() => {
    const px = tape?.price;
    const prev = tape?.prev_close;
    if (px == null || prev == null || !(prev > 0)) return null;
    return ((px - prev) / prev) * 100;
  }, [tape]);

  const low = tape?.week52_low ?? null;
  const high = tape?.week52_high ?? null;
  const range = useMemo(() => {
    if (price == null || low == null || high == null || !(high > low)) return null;
    const pct = Math.min(1, Math.max(0, (price - low) / (high - low)));
    const fromHigh = ((price - high) / high) * 100;
    const fromLow = ((price - low) / low) * 100;
    return { pct, fromHigh, fromLow };
  }, [price, low, high]);

  const asOf = asOfLabel(fetchedAt);
  const mark = initials(name, ticker);
  // Sector meta = StockScans (hero props), never Yahoo company_sector.
  const aboutSectorBits = [industry?.trim() || sector?.trim() || about?.sub_sector || about?.sector]
    .map((x) => (x || "").trim())
    .filter(Boolean);
  const aboutRest = [about?.headquarters, about?.market].map((x) => (x || "").trim()).filter(Boolean);
  const aboutMeta = aboutSectorBits.length
    ? [...aboutSectorBits, ...aboutRest].join(" · ")
    : aboutRest.length
      ? aboutRest.join(" · ")
      : null;
  const aboutBody = about?.about || null;
  const splitChainItems = (raw: string) =>
    raw
      .replace(/\s+industries\.?$/i, "")
      .split(/\s*[,;·|/]\s*/)
      .map((x) =>
        x
          .trim()
          .replace(/^and\s+/i, "")
          .replace(/\s+industries$/i, "")
          .replace(/\.$/, ""),
      )
      .filter((x) => x.length >= 2);
  const chainText = (raw: string | null | undefined) => {
    const t = (raw || "").trim();
    if (!t) return null;
    const items = splitChainItems(t);
    if (!items.length) return t.replace(/\.$/, "");
    // Join as flowing prose — long where-used lists must not stack as bullets.
    return items.join(" · ");
  };
  const productText = (() => {
    const items = (about?.products ?? [])
      .map((p) => p.trim())
      .filter((p) => p.length >= 2);
    return items.length ? items.join(" · ") : null;
  })();
  const chainRows: Array<{ label: string; text: string }> = [
    (() => {
      const text = chainText(about?.who_buys);
      return text ? { label: "Who buys", text } : null;
    })(),
    (() => {
      const text = chainText(about?.where_used);
      return text ? { label: "Where used", text } : null;
    })(),
    (() => {
      // Keep problem prose intact (don't comma-split a sentence).
      const t = (about?.problem_solved || "").trim().replace(/\.$/, "");
      return t.length >= 2 ? { label: "Problems they solve", text: t } : null;
    })(),
    productText ? { label: "Products", text: productText } : null,
  ].filter((r): r is { label: string; text: string } => !!r);
  const bodyLong = !!(aboutBody && aboutBody.length > 180);
  const hasChain = chainRows.length > 0;
  const needsMore = bodyLong || hasChain;
  const hasAbout = !!(about?.headline || aboutBody || hasChain);

  const pills = [
    sector?.trim() || null,
    industry?.trim() && industry.trim() !== sector?.trim() ? industry.trim() : null,
    mcapLabel && mcapLabel !== "N/A" ? `${mcapLabel.replace(/\s*market cap$/i, "")} market cap` : null,
  ].filter(Boolean) as string[];

  const chgUp = changePct != null && changePct >= 0;
  const chgDown = changePct != null && changePct < 0;

  return (
    <section className="napkin-hero" aria-label={`${name} overview`}>
      <div className="napkin-hero-top">
        <div className="napkin-hero-id">
          <div className="napkin-hero-mark" aria-hidden>
            {mark}
          </div>
          <div className="napkin-hero-id-main">
            <div className="napkin-hero-exch">
              {exchLabel} · {ticker}
            </div>
            <div className="napkin-hero-name-row">
              <h1 className="napkin-hero-name">{name}</h1>
              {qtr ? <NapkinPeStrip data={qtr} pe={pe} ttmEps={ttmEps} /> : null}
            </div>
            {pills.length ? (
              <div className="napkin-hero-pills">
                {pills.map((p) => (
                  <span key={p} className="napkin-hero-pill">
                    {p}
                  </span>
                ))}
              </div>
            ) : null}
            <div className="napkin-hero-actions">
              <ReviewPlusButton ticker={ticker} />
              <WatchButton ticker={ticker} />
              <a
                className="napkin-tv-link"
                href={tradingviewUrl(ticker, tvMarket)}
                target="_blank"
                rel="noopener noreferrer"
                title={`TradingView ${tvLabel}`}
              >
                <span className="napkin-tv-chip">TV</span>
              </a>
              {site ? (
                <a className="napkin-tv-link" href={site} target="_blank" rel="noopener noreferrer" title={site}>
                  <span className="napkin-tv-chip">Web</span>
                </a>
              ) : null}
            </div>
          </div>
        </div>

        <div className="napkin-hero-price">
          <div className="napkin-hero-px">{fmtPx(price)}</div>
          {changePct != null ? (
            <span
              className={`napkin-hero-chg${chgUp ? " napkin-hero-chg--up" : ""}${chgDown ? " napkin-hero-chg--down" : ""}`}
            >
              {chgDown ? "▼" : "▲"} {fmtPct(changePct)} today
            </span>
          ) : null}
          {asOf ? <div className="napkin-hero-asof">As of {asOf}</div> : null}
        </div>
      </div>

      {range && low != null && high != null ? (
        <div className="napkin-hero-range">
          <div className="napkin-hero-range-labs">
            <span>52-week low {fmtPx(low)}</span>
            <span>52-week high {fmtPx(high)}</span>
          </div>
          <div
            className="napkin-hero-range-track"
            role="img"
            aria-label={`Price ${fmtPx(price)} between 52-week low ${fmtPx(low)} and high ${fmtPx(high)}`}
          >
            <span className="napkin-hero-range-fill" />
            <span className="napkin-hero-range-thumb" style={{ left: `${range.pct * 100}%` }} />
          </div>
          <div className="napkin-hero-range-note">
            {fmtPct(range.fromHigh)} from the 52-week high · {fmtPct(range.fromLow)} above the low
          </div>
        </div>
      ) : null}

      {hasAbout ? (
        <div className="napkin-hero-about napkin-about-rich">
          {about?.headline ? <p className="napkin-about-headline">{about.headline}</p> : null}
          {aboutMeta ? <p className="napkin-about-meta">{aboutMeta}</p> : null}
          {aboutBody ? (
            <p
              className={`napkin-about-body${needsMore && !aboutOpen ? " napkin-hero-about-clamp" : ""}`}
            >
              {aboutBody}
            </p>
          ) : null}
          {aboutOpen || !needsMore ? (
            hasChain ? (
              <div className="napkin-about-chain">
                {chainRows.map((row) => (
                  <div key={row.label} className="napkin-about-chain-row">
                    <span className="napkin-about-chain-label">{row.label}</span>
                    <p className="napkin-about-chain-text">{row.text}</p>
                  </div>
                ))}
              </div>
            ) : null
          ) : null}
          {needsMore ? (
            <button
              type="button"
              className="napkin-hero-more"
              onClick={() => setAboutOpen((v) => !v)}
              aria-expanded={aboutOpen}
            >
              <span>{aboutOpen ? "Show less" : "Show more"}</span>
              <span className="napkin-hero-more-chev" aria-hidden>
                {aboutOpen ? "▴" : "▾"}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
