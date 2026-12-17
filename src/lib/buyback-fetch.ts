/**
 * Buybacks page "Fetch latest": NSE corporate announcements and Screener's announcement
 * search (BSE filings too) of the last 90 days that mention a buyback → one filing per company → read by the buyback PDF screener
 * (screenBuybackPdf) → tender buybacks become Active rows. Open-market buybacks are
 * skipped, as are companies already on the page or whose buyback has closed.
 * Runs only from the API route (the app is the single writer of data/buybacks.db).
 */
import { screenBuybackPdf } from "./buyback-screen";
import { addFetchSkip, fetchSkipList, insertFetchedBuyback, listBuybacks, type BuybackRow } from "./buybacks";
import { createNseBuybackSession } from "./nse-buybacks";
import { nseHttp1Fetch } from "./nse-http";
import { formatNseApiDateFromInstant } from "./nse-time";
import { fetchScreenerHtml } from "./screener-fetch";
import { fetchQuoteDetailed } from "./yfinance";

const ANN_URL = "https://www.nseindia.in/api/corporate-announcements";
const ANN_REF = "https://www.nseindia.in/companies-listing/corporate-filings-announcements";
const LOOKBACK_DAYS = 90;
/** Filings read per click (each is a PDF download + read); click again for the rest. */
const MAX_READS = 6;

type Ann = { symbol: string; name: string; desc: string; text: string; url: string; at: number; market: "NSE" | "BSE" };
const SCREENER_SEARCH = "https://www.screener.in/full-text-search/?q=buyback&type=announcements";
/** Screener shows 20 results a page, newest first; stop at the 90-day mark or this many pages. */
const SCREENER_MAX_PAGES = 12;

export type BuybackFetchResult = {
  ok: boolean;
  blocked?: boolean;
  error?: string;
  added: BuybackRow[];
  skipped: Array<{ symbol: string; why: string }>;
  /** A source that failed while the other worked (e.g. "NSE: blocked"). */
  sourceErrors?: string[];
  /** Companies with a live buyback filing still unread (over MAX_READS). */
  left: number;
  seen: number;
};

const s = (v: unknown) => (v == null ? "" : String(v).trim());
const BB = /buy\s*-?\s*back/i;
/** Filings that mean the buyback is over. */
const DONE = /closure of buy\s*-?\s*back|post[\s-]*buy\s*-?\s*back|extinguish|completion of buy\s*-?\s*back/i;
/** Only the plain words — "stock exchange mechanism" is used by tender offers too. */
const OPEN_MARKET = /open\s*market|daily\s+buy\s*-?\s*back/i;
const TENDER = /tender/i;

/** Best filing to read: letter of offer > public announcement > board outcome > anything else. */
function rank(a: Ann): number {
  const b = `${a.desc} ${a.text} ${a.url}`.toLowerCase();
  if (/letter[\s_]*of[\s_]*offer|\blof\b/.test(b)) return 4;
  if (/public[\s_]*announcement/.test(b)) return 3;
  if (/outcome|approved|board/.test(b)) return 2;
  return 1;
}

async function fetchAnnouncements(): Promise<Ann[]> {
  const jar = await createNseBuybackSession();
  const to = new Date();
  const from = new Date(to.getTime() - LOOKBACK_DAYS * 86_400_000);
  const out: Ann[] = [];
  for (const index of ["equities", "sme"]) {
    const u = new URL(ANN_URL);
    u.searchParams.set("index", index);
    u.searchParams.set("from_date", formatNseApiDateFromInstant(from));
    u.searchParams.set("to_date", formatNseApiDateFromInstant(to));
    const res = await nseHttp1Fetch(u.toString(), {
      jar,
      headers: { Accept: "application/json", Referer: ANN_REF },
      signal: AbortSignal.timeout(90_000),
    });
    const body = await res.text();
    if (res.status === 403 || /access denied|akamaighost/i.test(body)) throw new Error("NSE blocked the request (403)");
    let rows: unknown;
    try {
      rows = JSON.parse(body);
    } catch {
      continue;
    }
    if (!Array.isArray(rows)) continue;
    for (const r of rows as Array<Record<string, unknown>>) {
      const desc = s(r.desc);
      const text = s(r.attchmntText);
      if (!BB.test(`${desc} ${text}`)) continue;
      const url = s(r.attchmntFile);
      const at = Date.parse(s(r.sort_date) || s(r.an_dt)) || 0;
      out.push({ symbol: s(r.symbol).toUpperCase(), name: s(r.sm_name), desc, text, url, at, market: "NSE" });
    }
  }
  return out;
}

/** "2026-12-08" → "8 Dec 2026", the sheet's style; anything else as given. */
function sheetDate(v: string | null): string | null {
  const m = v?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return v;
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1];
  return mon ? `${Number(m[3])} ${mon} ${m[1]}` : v;
}

const unhtml = (v: string) =>
  v
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#8377;/g, "₹")
    .replace(/\s+/g, " ")
    .trim();

/** Screener's full-text announcement search for "buyback" (NSE and BSE filings, newest first). */
async function fetchScreenerAnnouncements(): Promise<Ann[]> {
  const cutoff = Date.now() - LOOKBACK_DAYS * 86_400_000;
  const out: Ann[] = [];
  for (let page = 1; page <= SCREENER_MAX_PAGES; page++) {
    const r = await fetchScreenerHtml(page === 1 ? SCREENER_SEARCH : `${SCREENER_SEARCH}&page=${page}`);
    if (!r.ok) throw new Error(`Screener search returned ${r.status}`);
    const blocks = r.html.split('<div class="margin-top-20 margin-bottom-36">').slice(1);
    if (!blocks.length) break;
    let older = false;
    for (const b of blocks) {
      const slug = b.match(/href="\/company\/([^/"]+)\//)?.[1];
      const name = unhtml(b.match(/<span class="hover-link[^"]*">([\s\S]*?)<\/span>/)?.[1] ?? "");
      const link = b.match(/<div class="font-size-17[^"]*">\s*<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
      const text = unhtml(b.match(/<div class="ink-700 font-size-16">([\s\S]*?)<\/div>/)?.[1] ?? "");
      const date = unhtml(b.match(/<div class="margin-top-4[^"]*">([\s\S]*?)<\/div>/)?.[1] ?? "").match(/\d{1,2} \w{3} \d{4}/)?.[0];
      const at = date ? Date.parse(`${date} 12:00 GMT+0530`) || 0 : 0;
      if (at && at < cutoff) {
        older = true;
        continue;
      }
      if (!slug || !link) continue;
      out.push({
        symbol: slug.toUpperCase(),
        name,
        desc: unhtml(link[2]),
        text,
        url: link[1].replace(/&amp;/g, "&"),
        at,
        market: /^\d+$/.test(slug) ? "BSE" : "NSE",
      });
    }
    if (older) break;
  }
  return out;
}

const numIn = (v: string | undefined) => (v ? Number(v.replace(/,/g, "")) || null : null);

/** Price and market cap from the stock's Screener page — for BSE-only stocks Yahoo does not carry. */
async function screenerQuote(slug: string): Promise<{ price: number | null; mcapCr: number | null }> {
  const r = await fetchScreenerHtml(`https://www.screener.in/company/${encodeURIComponent(slug)}/`);
  if (!r.ok) return { price: null, mcapCr: null };
  const ratio = (name: string) =>
    numIn(r.html.match(new RegExp(`<span class="name">\\s*${name}\\s*</span>[\\s\\S]*?<span class="number">([\\d,.]+)</span>`))?.[1]);
  return { price: ratio("Current Price"), mcapCr: ratio("Market Cap") };
}

const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");

export async function fetchLatestBuybacks(onStep?: (step: string) => void): Promise<BuybackFetchResult> {
  const res: BuybackFetchResult = { ok: true, added: [], skipped: [], left: 0, seen: 0 };
  // Both sources; one failing is fine while the other answers.
  onStep?.("Reading NSE and Screener announcements…");
  const [nse, scr] = await Promise.allSettled([fetchAnnouncements(), fetchScreenerAnnouncements()]);
  const anns: Ann[] = [
    ...(nse.status === "fulfilled" ? nse.value : []),
    ...(scr.status === "fulfilled" ? scr.value : []),
  ];
  const fails = [
    nse.status === "rejected" ? `NSE: ${nse.reason instanceof Error ? nse.reason.message : nse.reason}` : null,
    scr.status === "rejected" ? `Screener: ${scr.reason instanceof Error ? scr.reason.message : scr.reason}` : null,
  ].filter((x): x is string => !!x);
  if (fails.length === 2) {
    const msg = fails.join(" · ");
    return { ...res, ok: false, blocked: /403|blocked|paused|fetch failed|ECONN|ETIMEDOUT|abort/i.test(msg), error: msg };
  }
  res.sourceErrors = fails;

  // Group by company.
  const by = new Map<string, Ann[]>();
  for (const a of anns) {
    if (!a.symbol) continue;
    by.set(a.symbol, [...(by.get(a.symbol) ?? []), a]);
  }
  res.seen = by.size;

  const have = new Set(listBuybacks().flatMap((r) => [norm(r.stock)]));
  const skipList = fetchSkipList();
  const todo: Array<{ symbol: string; name: string; pick: Ann }> = [];
  for (const [symbol, list] of by) {
    if (have.has(norm(symbol)) || (list[0].name && have.has(norm(list[0].name)))) continue;
    if (skipList.has(symbol)) continue;
    if (list.some((a) => DONE.test(`${a.desc} ${a.text}`))) continue; // over already
    if (list.some((a) => OPEN_MARKET.test(`${a.desc} ${a.text}`)) && !list.some((a) => TENDER.test(`${a.desc} ${a.text}`))) {
      addFetchSkip(symbol, "open market");
      res.skipped.push({ symbol, why: "Open market" });
      continue;
    }
    const pdfs = list.filter((a) => /\.pdf(\?|$)/i.test(a.url));
    if (!pdfs.length) continue;
    pdfs.sort((a, b) => rank(b) - rank(a) || b.at - a.at);
    todo.push({ symbol, name: list[0].name, pick: pdfs[0] });
  }
  // Newest filings first.
  todo.sort((a, b) => b.pick.at - a.pick.at);
  res.left = Math.max(0, todo.length - MAX_READS);

  const batch = todo.slice(0, MAX_READS);
  for (const [i, t] of batch.entries()) {
    onStep?.(`Reading ${t.symbol} filing (${i + 1} of ${batch.length})…`);
    let sc;
    try {
      sc = await screenBuybackPdf({ url: t.pick.url });
    } catch (e) {
      res.skipped.push({ symbol: t.symbol, why: `Could not read the filing: ${e instanceof Error ? e.message : e}` });
      continue;
    }
    const x = sc.extract;
    if (!sc.ok) {
      res.skipped.push({ symbol: t.symbol, why: sc.error ?? "Could not read the filing" });
      continue;
    }
    if (x.method === "open_market") {
      addFetchSkip(t.symbol, "open market");
      res.skipped.push({ symbol: t.symbol, why: "Open market" });
      continue;
    }
    const price = x.offer_price ?? x.max_buyback_price;
    if (price == null) {
      res.skipped.push({ symbol: t.symbol, why: "No buyback price in the filing yet" });
      continue;
    }
    if (x.method !== "tender") {
      res.skipped.push({ symbol: t.symbol, why: "Filing does not say tender or open market" });
      continue;
    }
    let cmp = sc.cmp;
    let mcapCr: number | null = null;
    try {
      const q = await fetchQuoteDetailed(t.symbol, t.pick.market, { skipSummary: true });
      cmp = q.price ?? cmp;
      mcapCr = q.mcap_cr;
    } catch {
      /* price stays from the screener */
    }
    if (cmp == null || mcapCr == null) {
      try {
        const sq = await screenerQuote(t.symbol);
        cmp = cmp ?? sq.price;
        mcapCr = mcapCr ?? sq.mcapCr;
      } catch {
        /* left blank for you to fill */
      }
    }
    // A buyback under the market price is no use; far above it usually means the filing is about someone else
    // (e.g. an unlisted subsidiary's buyback filed by its listed parent).
    if (cmp != null && (price <= cmp || price > cmp * 2.5)) {
      res.skipped.push({
        symbol: t.symbol,
        why: `Buyback price ₹${price} vs market ₹${cmp} — check the filing`,
      });
      continue;
    }
    const shares = cmp && mcapCr ? (mcapCr * 1e7) / cmp : null;
    const pct = x.issue_shares && shares ? Math.round((x.issue_shares / shares) * 10000) / 100 : null;
    const row = insertFetchedBuyback({
      // BSE-only stocks come as a scrip code; show the company name instead.
      stock: /^\d+$/.test(t.symbol) && t.name ? t.name : t.symbol,
      type: "Tender",
      buyback_pct: pct,
      small_pct: null,
      participation_pct: 50,
      pre_price: cmp,
      buyback_price: price,
      record_date: sheetDate(x.record_date),
      post_price: cmp,
    });
    res.added.push(row);
  }
  return res;
}

/** One background run at a time; kept on globalThis so a dev reload doesn't lose it. */
export type BuybackFetchJob = {
  running: boolean;
  startedAt: string;
  step: string;
  result: BuybackFetchResult | null;
};
const G = globalThis as unknown as { __buybackFetchJob?: BuybackFetchJob };

export function buybackFetchJob(): BuybackFetchJob | null {
  return G.__buybackFetchJob ?? null;
}

/** Start "Fetch latest" in the background (no-op while one is running). */
export function startBuybackFetch(): BuybackFetchJob {
  const cur = G.__buybackFetchJob;
  if (cur?.running) return cur;
  const job: BuybackFetchJob = { running: true, startedAt: new Date().toISOString(), step: "Reading NSE filings…", result: null };
  G.__buybackFetchJob = job;
  void fetchLatestBuybacks((step) => {
    job.step = step;
  })
    .then((r) => {
      job.result = r;
    })
    .catch((e) => {
      job.result = { ok: false, error: e instanceof Error ? e.message : String(e), added: [], skipped: [], left: 0, seen: 0 };
    })
    .finally(() => {
      job.running = false;
      job.step = "Done";
    });
  return job;
}
