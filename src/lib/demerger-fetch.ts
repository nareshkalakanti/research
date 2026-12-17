/**
 * Demergers page "Fetch latest": Screener's full-text announcement search for "demerger"
 * (NSE and BSE filings, newest first), page by page, saved to data/demergers.db.
 * Each search's first run reads all its pages; later runs stop once a page is older than what it has seen.
 * Runs as one background job (kept on globalThis) that the page polls.
 */
import {
  demergerAnnCount,
  demergerQueryMark,
  saveDemergerAnns,
  setDemergerQueryMark,
  type DemergerAnn,
} from "./demergers";
import { fetchScreenerHtml } from "./screener-fetch";

const SEARCH = "https://www.screener.in/full-text-search/";
/**
 * Screener serves only the first ~625 results of a search (25 pages), then repeats the last
 * page — "demerger" alone reaches back ~15 months. Narrower searches each get their own
 * 625, so older steps (record dates, NCLT orders, listings) are found too.
 */
const QUERIES = [
  "demerger",
  'demerger "record date"',
  "demerger NCLT",
  "demerger listing",
  "demerger board",
  'demerger "convened meeting"',
  "demerger creditors",
];
/** Safety cap per search (Screener stops at ~25). */
const MAX_PAGES = 30;
/** Later runs re-read this many days before the newest filing a search has seen (late uploads). */
const OVERLAP_DAYS = 7;

export type DemergerFetchResult = { ok: boolean; error?: string; pages: number; added: number; total: number };
export type DemergerFetchJob = { running: boolean; startedAt: string; step: string; result: DemergerFetchResult | null };

const G = globalThis as unknown as { __demergerFetchJob?: DemergerFetchJob };

const unhtml = (v: string) =>
  v
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#8377;/g, "₹")
    .replace(/\s+/g, " ")
    .trim();

const MON: Record<string, string> = {
  Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
  Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
};

/** "9 Dec 2026" → "2026-12-09". */
function isoDay(raw: string): string | null {
  const m = raw.match(/(\d{1,2}) (\w{3}) (\d{4})/);
  const mm = m ? MON[m[2]!] : undefined;
  return m && mm ? `${m[3]}-${mm}-${m[1]!.padStart(2, "0")}` : null;
}

function parsePage(html: string): DemergerAnn[] {
  const out: DemergerAnn[] = [];
  for (const b of html.split('<div class="margin-top-20 margin-bottom-36">').slice(1)) {
    const slug = b.match(/href="\/company\/([^/"]+)\//)?.[1];
    const link = b.match(/<div class="font-size-17[^"]*">\s*<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    const date = isoDay(unhtml(b.match(/<div class="margin-top-4[^"]*">([\s\S]*?)<\/div>/)?.[1] ?? ""));
    if (!slug || !link || !date) continue;
    out.push({
      url: link[1]!.replace(/&amp;/g, "&"),
      slug: slug.toUpperCase(),
      name: unhtml(b.match(/<span class="hover-link[^"]*">([\s\S]*?)<\/span>/)?.[1] ?? ""),
      title: unhtml(link[2]!),
      text: unhtml(b.match(/<div class="ink-700 font-size-16">([\s\S]*?)<\/div>/)?.[1] ?? ""),
      date,
    });
  }
  return out;
}

async function run(job: DemergerFetchJob): Promise<DemergerFetchResult> {
  let added = 0;
  let pages = 0;
  for (const [qi, q] of QUERIES.entries()) {
    const base = `${SEARCH}?${new URLSearchParams({ q, type: "announcements" })}`;
    const mark = demergerQueryMark(q);
    const stopAt = mark ? new Date(Date.parse(mark) - OVERLAP_DAYS * 86_400_000).toISOString().slice(0, 10) : null;
    const seen = new Set<string>();
    let newest = mark ?? "";
    for (let page = 1; page <= MAX_PAGES; page++) {
      job.step = `Search ${qi + 1} of ${QUERIES.length} (${q}), page ${page}${stopAt ? "" : " — first pass"}… ${added} new`;
      const r = await fetchScreenerHtml(page === 1 ? base : `${base}&page=${page}`);
      if (!r.ok) throw new Error(`Screener search returned ${r.status}`);
      const list = parsePage(r.html);
      pages++;
      if (!list.length) break;
      // Past its last page Screener keeps serving the same results: stop there.
      if (list.every((a) => seen.has(a.url))) break;
      for (const a of list) {
        seen.add(a.url);
        if (a.date > newest) newest = a.date;
      }
      added += saveDemergerAnns(list);
      if (stopAt && list.every((a) => a.date < stopAt)) break;
    }
    if (newest) setDemergerQueryMark(q, newest);
  }
  return { ok: true, pages, added, total: demergerAnnCount() };
}

export function demergerFetchJob(): DemergerFetchJob | null {
  return G.__demergerFetchJob ?? null;
}

/** Start "Fetch latest" in the background (no-op while one is running). */
export function startDemergerFetch(): DemergerFetchJob {
  const cur = G.__demergerFetchJob;
  if (cur?.running) return cur;
  const job: DemergerFetchJob = { running: true, startedAt: new Date().toISOString(), step: "Starting…", result: null };
  G.__demergerFetchJob = job;
  void run(job)
    .then((r) => {
      job.result = r;
    })
    .catch((e) => {
      job.result = { ok: false, error: e instanceof Error ? e.message : String(e), pages: 0, added: 0, total: 0 };
    })
    .finally(() => {
      job.running = false;
      job.step = "Done";
    });
  return job;
}
