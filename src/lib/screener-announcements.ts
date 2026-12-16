import * as cheerio from "cheerio";
import { fetchScreenerCompanyHtml, fetchScreenerXhrHtml } from "./screener-fetch";

/**
 * Screener announcements (exchange filings) with Screener's one-line AI summary.
 *  - Recent: the latest 5, on the company page itself (no login needed).
 *  - Important: up to 15 more, loaded by XHR; needs the login cookie (SCREENER_SESSIONID).
 * Kept in memory only: nothing is written to a database.
 */

export type Announcement = {
  title: string;
  /** The filing PDF on BSE / NSE. */
  url: string;
  /** ISO date-time of the filing. */
  date: string;
  /** Screener's AI summary; null when Screener has none for this filing. */
  summary: string | null;
  /** On Screener's "Important" list. */
  important: boolean;
};

const TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; data: { items: Announcement[]; important_loaded: boolean } }>();

/** Screener's company id for the announcement lists (not the peers warehouse id). */
export function announcementsCompanyId(html: string): string | null {
  return html.match(/\/announcements\/recent\/(\d+)\//)?.[1] ?? null;
}

/** Filings in a page or fragment: `li > a` with title, then `<time>` and " - summary". */
export function parseAnnouncements(html: string, scope?: string): Omit<Announcement, "important">[] {
  const $ = cheerio.load(html);
  const lis = scope ? $(scope).find("li") : $("li");
  const out: Omit<Announcement, "important">[] = [];
  lis.each((_, li) => {
    const a = $(li).find("a[href]").first();
    const url = a.attr("href")?.trim();
    const time = a.find("time").first();
    const date = time.attr("datetime")?.trim();
    if (!url || !date) return;
    const meta = time.parent();
    const summary =
      meta
        .text()
        .replace(time.text(), "")
        .replace(/^\s*-\s*/, "")
        .replace(/\s+/g, " ")
        .trim() || null;
    const title = a.clone().children().remove().end().text().replace(/\s+/g, " ").trim();
    out.push({ title, url, date, summary });
  });
  return out;
}

export async function screenerAnnouncements(ticker: string): Promise<{ items: Announcement[]; important_loaded: boolean }> {
  const key = ticker.trim().toUpperCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;

  // Same page (and cache entry) as every other Napkin read: no second download of it.
  const page = await fetchScreenerCompanyHtml(key, { consolidated: true });
  const recent = parseAnnouncements(page, "#company-announcements-tab");
  const id = announcementsCompanyId(page);
  let important: Omit<Announcement, "important">[] = [];
  let importantLoaded = false;
  if (id) {
    const frag = await fetchScreenerXhrHtml(`https://www.screener.in/announcements/important/${id}/`, "https://www.screener.in/");
    if (frag != null) {
      important = parseAnnouncements(frag);
      importantLoaded = true;
    }
  }

  const byUrl = new Map<string, Announcement>();
  for (const r of recent) byUrl.set(r.url, { ...r, important: false });
  for (const r of important) {
    const prev = byUrl.get(r.url);
    byUrl.set(r.url, { ...r, summary: r.summary ?? prev?.summary ?? null, important: true });
  }
  const items = [...byUrl.values()].sort((a, b) => b.date.localeCompare(a.date));
  const data = { items, important_loaded: importantLoaded };
  cache.set(key, { at: Date.now(), data });
  return data;
}
