"use client";

import { MmChart } from "@/components/MmChart";
import { NapkinFold } from "@/components/napkin/NapkinFold";
import { FormEvent, useEffect, useRef, useState } from "react";
import { TickerSuggest, type TickerSuggestHit } from "@/components/TickerSuggest";
import {
  pickUniqueListing,
  rankListingQuery,
} from "@/lib/listing-name-match";
import { loadNapkinResearch, type NapkinLoadDebug } from "@/lib/napkin/client";
import {
  napkinMetric,
  napkinPeDisplay,
  parseDisplayedPct,
} from "@/lib/napkin/format";
import { listingDisplaySymbol, tradingviewUrl, websiteUrl } from "@/lib/links";
import type { NapkinResearch } from "@/lib/napkin/types";
import { NapkinCompanyContext } from "@/components/napkin/NapkinCompanyContext";
import { NapkinPeStrip } from "@/components/napkin/NapkinPeStrip";
import { RevenueEarningsChart } from "@/components/RevenueEarningsChart";
import { SalesGrowthMarginChart } from "@/components/SalesGrowthMarginChart";
import { useExpandQuarters } from "@/lib/use-expand-quarters";
import { NapkinValuation } from "@/components/napkin/NapkinValuation";
import { parseDisplayedMoney } from "@/lib/napkin/format";
import { WatchButton } from "@/components/WatchButton";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import { StockNetworkSearch } from "@/components/StockNetworkSearch";
import { governancePersonUrl } from "@/lib/links";


function fmtUpdated(iso: string | null | undefined): string {
  if (!iso) return "N/A";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "N/A";
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}


/** The valuation section is hidden for now (not deleted): set true to show it again. */
const SHOW_VALUATION = false;
export function NapkinPanel() {
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<NapkinResearch | null>(null);
  const [debug, setDebug] = useState<NapkinLoadDebug | null>(null);
  const tickRef = useRef<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  const resolveTicker = async (raw: string): Promise<string> => {
    const typed = raw.trim();
    if (!typed) return "";
    const compact = typed
      .toUpperCase()
      .replace(/\.NS$/i, "")
      .replace(/[^A-Z0-9]/g, "");
    const lookup = async (remote: boolean): Promise<string | null> => {
      const res = await fetch(
        `/api/tickers?q=${encodeURIComponent(typed)}&limit=14${remote ? "" : "&remote=0"}`,
        { signal: AbortSignal.timeout(14_000) },
      );
      const json = (await res.json()) as { hits?: TickerSuggestHit[] };
      const hits = Array.isArray(json.hits) ? json.hits : [];
      const exact = hits.find(
        (h) => h.ticker.trim().toUpperCase() === compact,
      );
      if (exact) return exact.ticker.trim().toUpperCase();
      const unique = pickUniqueListing(typed, hits);
      if (unique?.ticker) return unique.ticker.trim().toUpperCase();
      const top = hits[0];
      if (
        top?.ticker &&
        rankListingQuery(typed, top.ticker, top.name) <= 3
      ) {
        return top.ticker.trim().toUpperCase();
      }
      return null;
    };
    try {
      // Local DB first (~25 ms); only go to the outside listing search when
      // the stock is not already known.
      return (await lookup(false)) ?? (await lookup(true)) ?? compact;
    } catch {
      /* fall through to compact ticker */
    }
    return compact;
  };

  const run = async (raw: string) => {
    const ticker = await resolveTicker(raw);
    if (!ticker) {
      setError("Enter a ticker or company name");
      return;
    }
    setQ(ticker);
    setLoading(true);
    setError(null);
    setDebug(null);
    setElapsed(0);
    const t0 = Date.now();
    if (tickRef.current) window.clearInterval(tickRef.current);
    tickRef.current = window.setInterval(() => {
      setElapsed(Math.round((Date.now() - t0) / 100) / 10);
    }, 200);
    // Keep shareable `/?ticker=` deep link; only drop legacy `?tab=napkin`.
    const url = new URL(window.location.href);
    if (url.searchParams.has("tab")) {
      url.searchParams.delete("tab");
      window.history.replaceState(window.history.state, "", url);
    } else if (url.searchParams.get("ticker")?.toUpperCase() !== ticker) {
      url.searchParams.set("ticker", ticker);
      window.history.replaceState(window.history.state, "", url);
    }
    try {
      const { research, debug: yahooDebug } = await loadNapkinResearch(ticker);
      setData(research);
      setDebug(yahooDebug);
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (tickRef.current) window.clearInterval(tickRef.current);
      tickRef.current = null;
      setElapsed(Math.round((Date.now() - t0) / 100) / 10);
      setLoading(false);
    }
  };

  useEffect(() => {
    const url = new URL(window.location.href);
    const initial = (url.searchParams.get("ticker") || "").trim();
    // Legacy napkin links used `?tab=napkin&ticker=` — strip the redundant tab.
    if (url.searchParams.get("tab") === "napkin") {
      url.searchParams.delete("tab");
      window.history.replaceState(window.history.state, "", url);
    }
    if (initial) void run(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // App's own sector › sub-sector (same label as Scan / Rotation), not Yahoo's broad bucket.
  const [appSector, setAppSector] = useState<{ ticker: string; label: string | null; website: string | null } | null>(null);
  const sectorTicker = data?.ticker ?? "";
  useEffect(() => {
    if (!sectorTicker) return;
    let alive = true;
    void fetch(`/api/napkin/sector?ticker=${encodeURIComponent(sectorTicker)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok?: boolean; sector?: string | null; sub_sector?: string | null; website?: string | null }) => {
        if (!alive || !j.ok) return;
        const label = j.sub_sector || j.sector || null;
        setAppSector({ ticker: sectorTicker, label, website: j.website ?? null });
      })
      .catch(() => {
        /* keep Yahoo sector */
      });
    return () => {
      alive = false;
    };
  }, [sectorTicker]);
  const sectorLabel =
    (appSector && appSector.ticker === sectorTicker ? appSector.label : null) ?? data?.sector ?? null;
  const siteUrl = websiteUrl(appSector && appSector.ticker === sectorTicker ? appSector.website : null);

  const napkinPrice = data
    ? parseDisplayedMoney(napkinMetric(data.overview, "price"))
    : null;
  const qtr = useExpandQuarters(
    data?.ticker ?? "",
    (data?.exchange || "").trim() || null,
    napkinPrice,
    !!data,
  );

  const status = data?.data_status ?? "insufficient";
  const dq = data?.data_quality;
  const statusLine =
    status === "complete"
      ? "✓ Data complete"
      : status === "partial"
        ? "○ Partial data"
        : "○ Insufficient data";

  return (
    <div className="napkin-dash napkin-simple">
      <div className="napkin-sheet">
        <div className="napkin-logo">Napkin Research</div>
        <form
          className="napkin-bar"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void run(q);
          }}
        >
          <div className="napkin-search-row">
            <TickerSuggest
              value={q}
              onChange={setQ}
              onSelect={(hit) => {
                setQ(hit.ticker);
                void run(hit.ticker);
              }}
              onSubmit={(ticker) => void run(ticker)}
              disabled={loading}
              placeholder="Search NSE ticker..."
              className="napkin-ticker"
              submitLabel="go"
            />
            <button type="submit" className="napkin-analyse" disabled={loading}>
              {loading ? "…" : "GO"}
            </button>
          </div>
        </form>

        {loading ? (
          <p className="napkin-debug" aria-live="polite">
            Fetching Yahoo Finance and Screener… {elapsed}s
          </p>
        ) : null}
        {error ? <p className="napkin-error">{error}</p> : null}

        {data ? (
          <>
            <div className="napkin-sheet-section napkin-header-block">
              <div className="napkin-stock-header">
                <div>
                  <div className="napkin-company">{data.name}</div>
                  <div className="napkin-ticker-lg">
                    <ReviewPlusButton ticker={data.ticker} />
                    <WatchButton ticker={data.ticker} />
                    {(() => {
                      const yf = (data.yf_symbol || "").toUpperCase();
                      // Prefer listing market (NSE SME / BSE SME). `.BO` only
                      // upgrades a stale plain NSE tag to BSE — never wipe SME.
                      const listing = (data.exchange || "").trim();
                      const tvMarket = yf.endsWith(".BO")
                        ? /^BSE\b/i.test(listing)
                          ? listing
                          : listing && /SME|EMERGE/i.test(listing)
                            ? listing
                            : "BSE"
                        : listing || "NSE";
                      const label =
                        listingDisplaySymbol(data.ticker, tvMarket) ||
                        data.ticker;
                      return (
                        <a
                          className="napkin-tv-link"
                          href={tradingviewUrl(data.ticker, tvMarket)}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`TradingView ${label}`}
                        >
                          {label}
                          <span className="napkin-tv-chip">TV</span>
                        </a>
                      );
                    })()}
                    {siteUrl ? (
                      <a className="napkin-tv-link" href={siteUrl} target="_blank" rel="noopener noreferrer" title={siteUrl}>
                        <span className="napkin-tv-chip">Web</span>
                      </a>
                    ) : null}
                  </div>
                </div>
                <div className="napkin-card-value">
                  {napkinMetric(data.overview, "price")}
                </div>
              </div>
              <div className="napkin-meta-row">
                Market Cap {napkinMetric(data.overview, "mcap")}
                {sectorLabel ? ` · ${sectorLabel}` : ""}
              </div>
              <NapkinPeStrip
                data={qtr}
                pe={napkinPeDisplay(napkinMetric(data.overview, "pe"))}
                ttmEps={parseDisplayedMoney(napkinMetric(data.overview, "eps"))}
              />
            </div>

            <NapkinCompanyContext
              ticker={data.ticker}
              exchange={data.exchange}
              companyName={data.name}
              price={napkinPrice}
              qtr={qtr}
              roe={parseDisplayedPct(napkinMetric(data.overview, "roe"))}
              roce={parseDisplayedPct(napkinMetric(data.overview, "roce"))}
            />

            <NapkinFold id="bases" title="Bases & entries">
            <div className="napkin-sheet-section napkin-earn-block">
              <div className="napkin-earn-card">
                <h3 className="napkin-mm-title">Bases &amp; entries</h3>
                <MmChart key={data.ticker} ticker={data.ticker} market={data.exchange} mode="ipo2" />
              </div>
            </div>
            </NapkinFold>

            <NapkinFold id="revenue" title="Revenue vs. Earnings">
            <div className="napkin-sheet-section napkin-earn-block">
              <div className="napkin-earn-card">
                <RevenueEarningsChart
                  panel={qtr.panel}
                  yoy={qtr.yoy}
                  name={data.name}
                  ticker={data.ticker}
                  market={data.exchange}
                  loading={qtr.loading && !qtr.panel}
                  error={qtr.error}
                  warning={qtr.warning}
                />
              </div>
            </div>
            </NapkinFold>

            <NapkinFold id="operating" title="Sales Growth vs. Margin Consistency">
            <div className="napkin-sheet-section napkin-earn-block">
              <div className="napkin-earn-card">
                <SalesGrowthMarginChart
                  panel={qtr.panel}
                  yoy={qtr.yoy}
                  name={data.name}
                  ticker={data.ticker}
                  market={data.exchange}
                  loading={qtr.loading && !qtr.panel}
                  error={qtr.error}
                  warning={qtr.warning}
                />
              </div>
            </div>
            </NapkinFold>

            {/* Napkin valuation (Napkin Factor, entry price, composite verdict, sensitivity): hidden on request, code kept. */}
            {SHOW_VALUATION ? <NapkinValuation key={data.ticker} data={data} /> : null}

            <NapkinFold id="board" title="Board map">
            <div className="napkin-sheet-section napkin-board-map">
              <h2 className="napkin-block-title">Board map</h2>
              <StockNetworkSearch
                hideSearch
                initialTicker={data.ticker}
                onOpenCompany={(t) => void run(t)}
                onPerson={(id) =>
                  window.open(
                    governancePersonUrl(id),
                    "_blank",
                    "noopener,noreferrer",
                  )
                }
              />
            </div>
            </NapkinFold>

            <div className="napkin-sheet-section napkin-foot">
              <p className={`napkin-status-line napkin-status-line--${status}`}>
                {statusLine}
              </p>
              <p className="napkin-data-src">
                Sources:{" "}
                {(data.sources || ["Yahoo Finance", "Screener"]).join(" · ")}
              </p>
              <p className="napkin-data-src">
                Updated: {fmtUpdated(data.fetched_at)}
                {debug?.yahoo_ms != null ? ` · ${debug.yahoo_ms}ms` : ""}
              </p>
              {!dq?.fiveYearCagrAvailable ? (
                <p className="napkin-missing">
                  EPS 5Y CAGR N/A
                  {dq?.reasons?.eps_5y || dq?.reason
                    ? ` — ${dq.reasons?.eps_5y || dq.reason}`
                    : ""}
                </p>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
