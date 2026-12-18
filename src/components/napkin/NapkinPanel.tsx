"use client";

import { MmChart } from "@/components/MmChart";
import { NapkinFold } from "@/components/napkin/NapkinFold";
import { NapkinAnnouncements } from "@/components/napkin/NapkinAnnouncements";
import { NapkinDinFill } from "@/components/napkin/NapkinDinFill";
import { FormEvent, useEffect, useRef, useState } from "react";
import { TickerSuggest, type TickerSuggestHit } from "@/components/TickerSuggest";
import {
  pickUniqueListing,
  rankListingQuery,
} from "@/lib/listing-name-match";
import { loadNapkinResearch } from "@/lib/napkin/client";
import {
  napkinMetric,
  napkinPeDisplay,
  parseDisplayedPct,
} from "@/lib/napkin/format";
import type { NapkinResearch } from "@/lib/napkin/types";
import { NapkinCompanyContext } from "@/components/napkin/NapkinCompanyContext";
import { NapkinStockHero } from "@/components/napkin/NapkinStockHero";
import { RevenueEarningsChart } from "@/components/RevenueEarningsChart";
import { earnAnnualFromNapkin } from "@/lib/earn-annual";
import { useExpandQuarters } from "@/lib/use-expand-quarters";
import { NapkinValuation } from "@/components/napkin/NapkinValuation";
import { NapkinIntrinsic } from "@/components/napkin/NapkinIntrinsic";
import { NapkinReverseDcf } from "@/components/napkin/NapkinReverseDcf";
import { NapkinCycle } from "@/components/napkin/NapkinCycle";
import { NapkinPeriodChart } from "@/components/napkin/NapkinPeriodChart";
import { parseDisplayedMoney } from "@/lib/napkin/format";
import { StockNetworkSearch } from "@/components/StockNetworkSearch";
import { governancePersonUrl } from "@/lib/links";
import { prefetchApi } from "@/lib/fetch-dedupe";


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
/**
 * Napkin's section requests, spelled exactly as each section builds them, so the
 * prefetched responses are the ones they get (fetch-dedupe matches on the URL).
 */
function prefetchNapkinSections(ticker: string, market: string | null): void {
  const t = ticker.trim().toUpperCase();
  if (!t) return;
  const e = encodeURIComponent(t);
  const urls = [
    `/api/napkin/cycle?ticker=${e}`,
    `/api/fund-holders?ticker=${e}`,
    `/api/portfolio-review?score=${e}`,
    `/api/napkin/about?ticker=${e}&cached=1`,
    `/api/napkin/sector?ticker=${e}`,
    `/api/governance-map?view=network&ticker=${e}`,
  ];
  const m = (market || "").trim();
  if (m) {
    const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();
    urls.push(
      `/api/quote-tape?${qs({ ticker: t, market: m })}`,
      `/api/quote-tape?${qs({ ticker: t, series: "1", market: m })}`,
      `/api/momentum-money?${qs({ ticker: t, market: m })}`,
      `/api/napkin/intrinsic?${qs({ ticker: t, exchange: m })}`,
    );
  }
  prefetchApi(urls);
}

export function NapkinPanel() {
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<NapkinResearch | null>(null);
  /** Board map result for the open stock: drives the Fill directors card. */
  const [boardInfo, setBoardInfo] = useState<{ t: string; has: boolean; zauba: string | null } | null>(null);
  const tickRef = useRef<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  /** Listing market of the stock the lookup matched (for prefetching market-specific sections). */
  const marketRef = useRef<string | null>(null);

  const resolveTicker = async (raw: string): Promise<string> => {
    marketRef.current = null;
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
      if (exact) {
        marketRef.current = exact.market || null;
        return exact.ticker.trim().toUpperCase();
      }
      const unique = pickUniqueListing(typed, hits);
      if (unique?.ticker) {
        marketRef.current = unique.market || null;
        return unique.ticker.trim().toUpperCase();
      }
      const top = hits[0];
      if (
        top?.ticker &&
        rankListingQuery(typed, top.ticker, top.name) <= 3
      ) {
        marketRef.current = top.market || null;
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
    // Sections that need only the ticker (and market) start now, beside the main load,
    // instead of after it; they pick up these responses when they mount.
    prefetchNapkinSections(ticker, marketRef.current);
    try {
      const { research } = await loadNapkinResearch(ticker);
      setData(research);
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

  // App sector + industry (Scan / Rotation labels); website for the hero Web chip.
  const [appSector, setAppSector] = useState<{
    ticker: string;
    sector: string | null;
    industry: string | null;
    website: string | null;
  } | null>(null);
  const sectorTicker = data?.ticker ?? "";
  useEffect(() => {
    if (!sectorTicker) return;
    let alive = true;
    void fetch(`/api/napkin/sector?ticker=${encodeURIComponent(sectorTicker)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok?: boolean; sector?: string | null; sub_sector?: string | null; website?: string | null }) => {
        if (!alive || !j.ok) return;
        setAppSector({
          ticker: sectorTicker,
          sector: j.sector ?? null,
          industry: j.sub_sector ?? null,
          website: j.website ?? null,
        });
      })
      .catch(() => {
        /* keep Yahoo sector */
      });
    return () => {
      alive = false;
    };
  }, [sectorTicker]);
  const heroSector =
    (appSector && appSector.ticker === sectorTicker ? appSector.sector : null) ?? data?.sector ?? null;
  const heroIndustry =
    appSector && appSector.ticker === sectorTicker ? appSector.industry : null;
  const siteUrl = appSector && appSector.ticker === sectorTicker ? appSector.website : null;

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
            Loading… {elapsed}s
          </p>
        ) : null}
        {error ? <p className="napkin-error">{error}</p> : null}

        {data ? (
          <>
            <div className="napkin-sheet-section napkin-header-block">
              <NapkinStockHero
                ticker={data.ticker}
                name={data.name}
                exchange={data.exchange}
                yfSymbol={data.yf_symbol}
                sector={heroSector}
                industry={heroIndustry}
                mcapLabel={napkinMetric(data.overview, "mcap")}
                priceFallback={napkinPrice}
                fetchedAt={data.fetched_at}
                website={siteUrl}
                pe={napkinPeDisplay(napkinMetric(data.overview, "pe"))}
                ttmEps={parseDisplayedMoney(napkinMetric(data.overview, "eps"))}
                qtr={qtr}
              />
              <NapkinCycle ticker={data.ticker} />
            </div>

            <NapkinCompanyContext
              ticker={data.ticker}
              exchange={data.exchange}
              qtr={qtr}
              roe={parseDisplayedPct(napkinMetric(data.overview, "roe"))}
              roce={parseDisplayedPct(napkinMetric(data.overview, "roce"))}
              growth={data.growth}
            />

            <NapkinFold id="rev-earn" title="Revenue vs. Earnings">
              <div className="napkin-sheet-section napkin-earn-block">
                <div className="napkin-earn-card">
                  <RevenueEarningsChart
                    panel={qtr.panel}
                    yoy={qtr.yoy}
                    annual={
                      qtr.annual ??
                      earnAnnualFromNapkin(data.annuals ?? [])
                    }
                    name={data.name}
                    ticker={data.ticker}
                    market={data.exchange}
                    loading={qtr.loading && !qtr.panel && !qtr.annual}
                    error={qtr.error}
                    warning={qtr.warning}
                  />
                </div>
              </div>
            </NapkinFold>

            {/* Price chart (candles, EMA, RS, CWA 2 Sigma) — under Revenue vs. Earnings. */}
            <div className="napkin-sheet-section">
              <NapkinPeriodChart ticker={data.ticker} market={(data.exchange || "").trim() || null} />
            </div>

            <NapkinFold id="intrinsic" title="Intrinsic value">
              <div className="napkin-sheet-section napkin-earn-block">
                <div className="napkin-earn-card">
                  <h3 className="napkin-mm-title">Intrinsic value</h3>
                  <NapkinIntrinsic key={data.ticker} ticker={data.ticker} exchange={data.exchange || null} />
                </div>
              </div>
            </NapkinFold>

            <NapkinFold id="reverse-dcf" title="What the price implies">
              <div className="napkin-sheet-section napkin-earn-block">
                <div className="napkin-earn-card">
                  <h3 className="napkin-mm-title">What the price implies</h3>
                  <NapkinReverseDcf key={data.ticker} data={data} />
                </div>
              </div>
            </NapkinFold>

            <NapkinFold id="bases" title="Bases & Entries">
            <div className="napkin-sheet-section napkin-earn-block">
              <div className="napkin-earn-card">
                <h3 className="napkin-mm-title">Bases &amp; Entries</h3>
                <MmChart key={data.ticker} ticker={data.ticker} market={data.exchange} mode="ipo2" />
              </div>
            </div>
            </NapkinFold>

            {/* Napkin valuation (Napkin Factor, entry price, composite verdict, sensitivity): hidden on request, code kept. */}
            {SHOW_VALUATION ? <NapkinValuation key={data.ticker} data={data} /> : null}

            <NapkinFold id="announcements" title="Announcements">
              <NapkinAnnouncements key={data.ticker} ticker={data.ticker} />
            </NapkinFold>

            <NapkinFold id="board" title="Board map">
            <div className="napkin-sheet-section napkin-board-map">
              <h2 className="napkin-block-title">Board map</h2>
              <StockNetworkSearch
                hideSearch
                initialTicker={data.ticker}
                onBoard={(t, has, z) => setBoardInfo({ t, has, zauba: z })}
                onOpenCompany={(t) => void run(t)}
                onPerson={(id) =>
                  window.open(
                    governancePersonUrl(id),
                    "_blank",
                    "noopener,noreferrer",
                  )
                }
              />
              {boardInfo && boardInfo.t === data.ticker.toUpperCase() ? (
                <NapkinDinFill
                  ticker={data.ticker}
                  name={data.name}
                  zaubaHref={boardInfo.zauba}
                  startOpen={!boardInfo.has}
                />
              ) : null}
            </div>
            </NapkinFold>

            <div className="napkin-sheet-section napkin-foot">
              <p className={`napkin-status-line napkin-status-line--${status}`}>
                {statusLine}
              </p>
              <p className="napkin-data-src">
                Updated: {fmtUpdated(data.fetched_at)}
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
