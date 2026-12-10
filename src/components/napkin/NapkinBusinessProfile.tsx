"use client";

import { useState } from "react";

/**
 * Napkin › Business profile (inside the top card). Shows only what the About API
 * already returns: nothing is generated or inferred here. "Where used" items that
 * are places (India, Gujarat, Globally…) are shown apart from the applications.
 */
export type BusinessProfileData = {
  headline?: string | null;
  about?: string | null;
  sector?: string | null;
  sub_sector?: string | null;
  headquarters?: string | null;
  market?: string | null;
  products?: string[];
  who_buys?: string | null;
  who_uses?: string | null;
  where_used?: string | null;
  problem_solved?: string | null;
  screener_about?: string | null;
  screener_key_points?: string | null;
  screener_at?: string | null;
};

const PLACE_WORDS = [
  // Scope words
  "india", "indian", "domestic", "global", "globally", "worldwide", "international", "internationally", "overseas",
  "export", "exports", "export markets", "pan india", "pan-india", "abroad",
  // Regions
  "asia", "europe", "africa", "middle east", "gulf", "gcc", "north america", "south america", "latin america",
  "americas", "america", "australia", "southeast asia", "south east asia", "saarc", "cis", "mena", "apac", "emea",
  // Countries (common in Indian filings)
  "usa", "us", "united states", "uk", "united kingdom", "uae", "germany", "france", "italy", "spain", "netherlands",
  "japan", "china", "bangladesh", "nepal", "sri lanka", "bhutan", "myanmar", "singapore", "malaysia", "indonesia",
  "thailand", "vietnam", "saudi arabia", "qatar", "oman", "kuwait", "bahrain", "kenya", "nigeria", "south africa",
  "egypt", "brazil", "mexico", "canada", "russia", "turkey", "israel",
  // Indian states and union territories
  "andhra pradesh", "arunachal pradesh", "assam", "bihar", "chhattisgarh", "goa", "gujarat", "haryana",
  "himachal pradesh", "jharkhand", "karnataka", "kerala", "madhya pradesh", "maharashtra", "manipur", "meghalaya",
  "mizoram", "nagaland", "odisha", "orissa", "punjab", "rajasthan", "sikkim", "tamil nadu", "telangana", "tripura",
  "uttar pradesh", "uttarakhand", "west bengal", "delhi", "new delhi", "jammu and kashmir", "ladakh", "puducherry",
  "chandigarh", "north india", "south india", "east india", "west india", "northeast india",
  // Major Indian cities
  "mumbai", "pune", "bengaluru", "bangalore", "chennai", "hyderabad", "kolkata", "ahmedabad", "surat", "vadodara",
  "rajkot", "jaipur", "lucknow", "kanpur", "noida", "gurugram", "gurgaon", "indore", "bhopal", "nagpur", "coimbatore",
  "kochi", "visakhapatnam", "ludhiana", "nashik", "aurangabad", "thane", "navi mumbai", "faridabad", "ghaziabad",
];
const PLACES = new Set(PLACE_WORDS);

function splitItems(raw: string | null | undefined): string[] {
  const t = (raw || "").trim();
  if (!t) return [];
  return t
    .split(/\s*[,;·|]\s*/)
    // "Oil and Gas" stays one item; only a list's last "and" is dropped.
    .map((x) => x.trim().replace(/^and\s+/i, "").replace(/\.$/, ""))
    .filter((x) => x.length >= 2);
}

/** A place: listed above, or the company's own headquarters city / state. */
function isPlace(item: string, hq: string[]): boolean {
  const k = item.toLowerCase().replace(/^(across|in|throughout)\s+/, "").trim();
  return PLACES.has(k) || hq.includes(k);
}

/**
 * Screener Key Points: `## Heading` lines, and text whose lines are hard-wrapped
 * mid-sentence. Lines are joined back into one paragraph until a heading or a blank line.
 */
function KeyPoints({ text }: { text: string }) {
  const blocks: Array<{ h: boolean; t: string }> = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ h: false, t: para.join(" ") });
    para = [];
  };
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (!l) flush();
    else if (/^#+\s/.test(l)) {
      flush();
      blocks.push({ h: true, t: l.replace(/^#+\s*/, "") });
    } else para.push(l);
  }
  flush();
  return (
    <div className="nab-kp">
      {blocks.map((b, i) =>
        b.h ? (
          <h5 key={i} className="nab-kp-h">
            {b.t}
          </h5>
        ) : (
          <p key={i} className="nab-kp-p">
            {b.t}
          </p>
        ),
      )}
    </div>
  );
}

export function NapkinBusinessProfile({
  data,
  industry,
  exchange,
}: {
  data: BusinessProfileData;
  /** The app's industry label (StockScans), shown first in the meta line. */
  industry?: string | null;
  exchange?: string | null;
}) {
  const [open, setOpen] = useState(false);

  const hqBits = (data.headquarters || "")
    .split(/\s*,\s*/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const whereItems = splitItems(data.where_used);
  const places = whereItems.filter((x) => isPlace(x, hqBits));
  const uses = whereItems.filter((x) => !isPlace(x, hqBits));
  const cells = [
    { label: "Who buys", items: splitItems(data.who_buys) },
    { label: "Who uses", items: splitItems(data.who_uses) },
    { label: "Where used", items: uses },
    { label: "Markets", items: places },
    // A sentence: kept whole, not split into items.
    { label: "Problem solved", items: data.problem_solved ? [data.problem_solved.trim().replace(/\.$/, "")] : [] },
  ].filter((c) => c.items.length);

  const meta = [industry?.trim() || data.sub_sector || data.sector, data.headquarters, exchange?.trim() || data.market]
    .map((x) => (x || "").trim())
    .filter(Boolean);
  const products = (data.products ?? []).map((p) => p.trim()).filter((p) => p.length >= 2);
  const body = (data.about || "").trim();
  const screenerAbout = (data.screener_about || "").trim();
  const keyPoints = (data.screener_key_points || "").trim();
  const hasMore = body.length > 220 || !!screenerAbout || !!keyPoints;
  return (
    <div className="nab">
      {data.headline || meta.length ? (
        <div className="nab-head">
          {data.headline ? <p className="nab-title">{data.headline}</p> : null}
          {meta.length ? <p className="nab-meta">{meta.join(" · ")}</p> : null}
        </div>
      ) : null}

      {body ? <p className={open ? "nab-desc" : "nab-desc is-clamped"}>{body}</p> : null}

      {cells.length ? (
        <div className="nab-grid">
          {cells.map((c) => (
            <div key={c.label} className="nab-cell">
              <span className="nab-label">{c.label}</span>
              <p className="nab-value">{c.items.join(" · ")}</p>
            </div>
          ))}
        </div>
      ) : null}

      {products.length ? (
        <div className="nab-products">
          <span className="nab-label">Products &amp; services</span>
          <ul className="nab-chips">
            {products.map((p) => (
              <li key={p} className="nab-chip">
                {p}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {open && (screenerAbout || keyPoints) ? (
        <div className="nab-full">
          <span className="nab-label">Screener notes</span>
          {screenerAbout ? <p className="nab-full-p">{screenerAbout}</p> : null}
          {keyPoints ? <KeyPoints text={keyPoints} /> : null}
        </div>
      ) : null}

      {hasMore ? (
        <button type="button" className="nab-more" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? "Show less" : "Full profile"}
          <span aria-hidden>{open ? " ▴" : " ▾"}</span>
        </button>
      ) : null}
    </div>
  );
}
