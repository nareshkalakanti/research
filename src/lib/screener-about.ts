/**
 * Screener.in About + Key Points (community-written company notes).
 *
 * Company page: short About + first Key Points block + link to the full notes
 * (/wiki/company/{id}/commentary/v2/, loaded by XHR with the login cookie).
 * Saved to company_about.db: screener_about, screener_key_points, screener_about_at.
 * Key Points text keeps one item per line; "## Heading" lines mark sections.
 */
import { updateCompanyWebsite } from "./company-about-write";
import { invalidateCompanyCache } from "./db";
import { ensureLlmAboutSchema } from "./llm-about-schema";
import { fetchScreenerCompanyHtml, fetchScreenerXhrHtml } from "./screener-fetch";
import { openSqliteNamed } from "./sqlite-utils";

export type ScreenerAbout = {
  about: string | null;
  key_points: string | null;
  website: string | null;
};

function decode(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)));
}

/** Screener note HTML → plain lines; bold-only lines become "## Heading". */
export function screenerNoteText(html: string): string {
  const body = html.replace(/<sup>[\s\S]*?<\/sup>/gi, "").replace(/\r/g, "");
  const out: string[] = [];
  for (const para of body.split(/<\/p>/i)) {
    const lines = para.split(/<br\s*\/?>/i);
    const block: string[] = [];
    for (const raw of lines) {
      const bold = /^\s*(?:<p[^>]*>)?\s*<strong>([^<]+)<\/strong>\s*$/i.exec(raw);
      const text = decode((bold ? bold[1]! : raw).replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
      if (!text) continue;
      block.push(bold ? `## ${text.replace(/[:\s]+$/, "")}` : text);
    }
    if (block.length) out.push(block.join("\n"));
  }
  return out.join("\n\n").trim();
}

/** The `<div class="sub ...">` that follows a given title on Screener. */
function sectionAfter(html: string, title: RegExp): string | null {
  const t = title.exec(html);
  if (!t) return null;
  const rest = html.slice(t.index + t[0].length);
  const open = /<div class="sub[^"]*"[^>]*>/i.exec(rest);
  if (!open) return null;
  // Content ends at the first closing div that balances the opening one.
  let depth = 1;
  const re = /<div\b[^>]*>|<\/div>/gi;
  re.lastIndex = open.index + open[0].length;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest))) {
    depth += m[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return rest.slice(open.index + open[0].length, m.index);
  }
  return null;
}

/** Parse a Screener company page: About, short Key Points, full-notes URL, website. */
export function parseScreenerCompanyProfile(html: string): ScreenerAbout & { notes_url: string | null } {
  const aboutHtml = sectionAfter(html, /<div class="title">\s*About\s*<\/div>/i);
  const kpHtml = sectionAfter(html, /<div class="title">\s*Key Points\s*<\/div>/i);
  const notes = /data-url="(\/wiki\/company\/\d+\/commentary\/v2\/)"/i.exec(html);
  const site = /<a href="(https?:\/\/[^"]+)"[^>]*>\s*<i class="icon-link"><\/i>\s*<span[^>]*>\s*Website/i.exec(html);
  return {
    about: aboutHtml ? screenerNoteText(aboutHtml) || null : null,
    key_points: kpHtml ? screenerNoteText(kpHtml.replace(/<div class="show-more-button"[\s\S]*$/i, "")) || null : null,
    notes_url: notes ? `https://www.screener.in${notes[1]}` : null,
    website: site ? site[1]! : null,
  };
}

/** Parse the full notes fragment (About + Key Points). */
export function parseScreenerNotes(html: string): { about: string | null; key_points: string | null } {
  const about = sectionAfter(html, />\s*About\s*<span/i);
  const kp = sectionAfter(html, />\s*Key Points\s*<span/i);
  return {
    about: about ? screenerNoteText(about) || null : null,
    key_points: kp ? screenerNoteText(kp) || null : null,
  };
}

/** Fetch About + full Key Points for one ticker (2 Screener requests at most, paced). */
export async function fetchScreenerAbout(ticker: string): Promise<ScreenerAbout> {
  const t = ticker.trim().toUpperCase();
  const page = await fetchScreenerCompanyHtml(t, { consolidated: true });
  const p = parseScreenerCompanyProfile(page);
  let { about, key_points } = p;
  if (p.notes_url) {
    const notes = await fetchScreenerXhrHtml(p.notes_url, `https://www.screener.in/company/${encodeURIComponent(t)}/`);
    if (notes) {
      const full = parseScreenerNotes(notes);
      about = full.about || about;
      // Without a login the fragment is not served: keep the page's short block.
      key_points = full.key_points || key_points;
    }
  }
  return { about, key_points, website: p.website };
}

/** Save (and mark tried, even when Screener has no notes). Fills website only when empty. */
export function saveScreenerAbout(ticker: string, s: ScreenerAbout): void {
  ensureLlmAboutSchema();
  const key = ticker.trim().toUpperCase();
  const db = openSqliteNamed("company_about.db", { readonly: false, wal: true });
  let hasWebsite = true;
  try {
    db.pragma("busy_timeout = 5000");
    db.prepare(
      `UPDATE company_about SET
         screener_about = COALESCE(@about, screener_about),
         screener_key_points = COALESCE(@kp, screener_key_points),
         screener_about_at = @at
       WHERE UPPER(ticker) = @ticker`,
    ).run({ ticker: key, about: s.about, kp: s.key_points, at: new Date().toISOString() });
    const row = db.prepare(`SELECT website FROM company_about WHERE UPPER(ticker) = ?`).get(key) as
      | { website: string | null }
      | undefined;
    hasWebsite = !!(row?.website || "").trim();
  } finally {
    db.close();
  }
  if (!hasWebsite && s.website) updateCompanyWebsite(key, s.website);
  invalidateCompanyCache();
}
