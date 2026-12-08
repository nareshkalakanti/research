/** Match an extracted issuer label to a listing ticker/name. No issuer lists. */

function collapseSingleLetterRuns(tokens: string[]): string[] {
  const out: string[] = [];
  let run = "";
  for (const t of tokens) {
    if (t.length === 1) {
      run += t;
      continue;
    }
    if (run) {
      out.push(run);
      run = "";
    }
    out.push(t);
  }
  if (run) out.push(run);
  return out;
}

export function companyLabelKey(name: string): string {
  const raw = name
    .toLowerCase()
    .replace(/&amp;/g, " and ")
    .replace(/&/g, " and ")
    .replace(/[\uFF06\uFE60+＋]/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(
      /\b(limited|ltd|pvt|private|plc|llc|inc|corp|corporation|company|co)\b/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
  return collapseSingleLetterRuns(raw.split(" ").filter(Boolean)).join(" ");
}

/** Compact form for OCR noise: drop spaces/punct, fold common glyph swaps. */
export function ocrCompactKey(name: string): string {
  return companyLabelKey(name)
    .replace(/ /g, "")
    .replace(/0/g, "o")
    .replace(/1/g, "l")
    .replace(/rn/g, "m")
    .replace(/nn/g, "m");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (cur[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j] ?? 0;
  }
  return prev[b.length] ?? 0;
}

/** Character similarity on OCR-folded compact keys (fuzz.ratio-style). */
export function ocrCompactRatio(a: string, b: string): number {
  const x = ocrCompactKey(a);
  const y = ocrCompactKey(b);
  if (!x || !y) return 0;
  if (x === y) return 100;
  const dist = levenshtein(x, y);
  const denom = Math.max(x.length, y.length);
  if (!denom) return 0;
  return Math.round((1 - dist / denom) * 100);
}

/** Alternate search strings: dotted initials become a compact token. */
export function listingQueryVariants(query: string): string[] {
  const raw = query.trim();
  if (!raw) return [];
  const key = companyLabelKey(raw);
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (t: string) => {
    const s = t.trim();
    if (!s) return;
    const k = s.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(s);
  };
  push(raw);
  push(raw.replace(/\((?:[^)]|\n)*\)?/g, " ").replace(/\s+/g, " "));
  push(key);
  const words = key.split(" ").filter((w) => w.length >= 3);
  if (words.length >= 2) push(words.slice(0, 2).join(" "));
  if (words.length >= 3) push(words.slice(0, 3).join(" "));
  // OCR n↔m on trailing letters (Aagan → Aagam) — try each long token once.
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w.length < 4) continue;
    if (w.endsWith("n")) {
      const flip = [...words];
      flip[i] = `${w.slice(0, -1)}m`;
      push(flip.join(" "));
    } else if (w.endsWith("m")) {
      const flip = [...words];
      flip[i] = `${w.slice(0, -1)}n`;
      push(flip.join(" "));
    }
  }
  return out;
}

function oneEditApart(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (Math.min(a.length, b.length) < 5) return false;
  if (a.length === b.length) {
    let diffs = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) diffs += 1;
      if (diffs > 1) return false;
    }
    return diffs === 1;
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let skipped = 0;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
      continue;
    }
    skipped += 1;
    if (skipped > 1) return false;
    j += 1;
  }
  return i === shorter.length;
}

function adjacentTranspose(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 4) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  if (i >= a.length - 1) return false;
  if (a[i] !== b[i + 1] || a[i + 1] !== b[i]) return false;
  return a.slice(i + 2) === b.slice(i + 2);
}

function tokensMatch(a: string, b: string): boolean {
  return a === b || oneEditApart(a, b) || adjacentTranspose(a, b);
}

function sharedPrefixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i += 1;
  return i;
}

/** Geographic / legal glue — not product identity. */
const LABEL_STOP = new Set([
  "india",
  "indian",
  "bharat",
  "global",
  "international",
  "worldwide",
  "group",
  "holdings",
  "holding",
  "industries",
  "industrial",
  "industry",
  "enterprises",
  "enterprise",
  "services",
  "service",
  "solutions",
  "solution",
  "technologies",
  "technology",
  "tech",
  "systems",
  "system",
  "products",
  "product",
  "corporation",
  "corp",
  "company",
  "limited",
  "ltd",
  "private",
  "pvt",
]);

function roughlySameProductToken(a: string, b: string): boolean {
  if (tokensMatch(a, b)) return true;
  if (a.length >= 6 && b.length >= 6 && (a.includes(b) || b.includes(a))) {
    return true;
  }
  // OCR/typo near-misses (condusctrs ≈ conductors) — not ENERGY vs CARBON.
  if (
    sharedPrefixLen(a, b) >= 5 &&
    Math.abs(a.length - b.length) <= 3
  ) {
    return true;
  }
  return false;
}

/**
 * True when query and listing each have a long unmatched product token
 * (e.g. ENERGY vs CARBON under a shared brand). Soft prefix scores must not
 * treat those as the same issuer.
 */
export function conflictingProductTokens(query: string, name: string): boolean {
  const all = (s: string) =>
    companyLabelKey(s)
      .split(" ")
      .filter((w) => w.length >= 5);
  const product = (s: string) => all(s).filter((w) => !LABEL_STOP.has(w));
  const qTok = product(query);
  const nTok = product(name);
  if (qTok.length && nTok.length) {
    const qOnly = qTok.filter(
      (w) => !nTok.some((x) => roughlySameProductToken(w, x)),
    );
    const nOnly = nTok.filter(
      (w) => !qTok.some((x) => roughlySameProductToken(w, x)),
    );
    if (qOnly.length > 0 && nOnly.length > 0) return true;
  }
  // "Rajputana Industries" must not soft-match "Rajputana Biodiesel" just
  // because industries is treated as glue — require query tokens to land.
  const qAll = all(query);
  const nAll = all(name);
  if (qAll.length >= 2 && nAll.length >= 2) {
    const missing = qAll.filter(
      (w) => !nAll.some((x) => roughlySameProductToken(w, x)),
    );
    const nameExtraProduct = nAll.filter(
      (w) =>
        !LABEL_STOP.has(w) &&
        !qAll.some((x) => roughlySameProductToken(w, x)),
    );
    if (missing.length > 0 && nameExtraProduct.length > 0) return true;
  }
  return false;
}

export function scoreListingName(
  query: string,
  ticker: string,
  name: string,
): number {
  const q = companyLabelKey(query);
  if (q.length < 4) return 0;
  const t = ticker.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const n = companyLabelKey(name);
  const qCompact = q.replace(/ /g, "");
  const nCompact = n.replace(/ /g, "");
  if (qCompact.length >= 3 && t === qCompact) return 100;
  if (n === q) return 100;
  if (qCompact.length >= 8 && nCompact === qCompact) return 100;
  // Shared brand + different product word must not soft-match.
  if (conflictingProductTokens(query, name)) return 0;
  const qTokEarly = q.split(" ").filter((w) => w.length > 1);
  const tKey = t.toLowerCase();
  const nTokEarly = n.split(" ").filter((w) => w.length > 1);
  if (tKey.length >= 4 && qTokEarly[0] === tKey) {
    const extra = qTokEarly.slice(1);
    if (extra.length === 0) return 96;
    const nSetEarly = new Set(nTokEarly);
    if (
      extra.every((w) => nSetEarly.has(w) || nCompact.includes(w))
    ) {
      return 96;
    }
  }
  const q0 = qTokEarly[0] || "";
  const n0 = nTokEarly[0] || "";
  if (
    qTokEarly.length === 1 &&
    q0.length >= 5 &&
    (tokensMatch(q0, tKey) || (n0.length >= 5 && tokensMatch(q0, n0)))
  ) {
    return 88;
  }
  if (n && (n.startsWith(q) || q.startsWith(n)) && Math.min(n.length, q.length) >= 8) {
    return 92;
  }
  if (n.includes(q) || (q.includes(n) && n.length >= 8)) {
    const ratio =
      Math.min(n.length, q.length) / Math.max(n.length, q.length || 1);
    return 70 + Math.round(ratio * 22);
  }
  // OCR noise on short issuers: compare punctuation-stripped compact keys.
  const ocrRatio = ocrCompactRatio(query, name);
  if (qCompact.length >= 8 && nCompact.length >= 8 && ocrRatio >= 82) {
    return 78;
  }
  if (qCompact.length >= 10 && nCompact.length >= 10 && ocrRatio >= 76) {
    return 74;
  }
  const qTok = q.split(" ").filter((w) => w.length > 1);
  const nTok = n.split(" ").filter((w) => w.length > 1);
  const nSet = new Set(nTok);
  if (qTok.length < 2) {
    if (
      q0.length >= 5 &&
      (tokensMatch(q0, tKey) || (n0.length >= 5 && tokensMatch(q0, n0)))
    ) {
      return 88;
    }
    return 0;
  }
  const exact = qTok.filter((w) => nSet.has(w)).length;
  if (exact === qTok.length) return 88;
  if (exact / qTok.length >= 0.8) return 75;
  const fuzzy = qTok.filter((w) => nTok.some((x) => tokensMatch(w, x))).length;
  if (fuzzy === qTok.length && qTok[0] && nTok[0] && qTok[0] === nTok[0]) return 82;
  if (fuzzy / qTok.length >= 0.8 && qTok[0] && nTok[0] && qTok[0] === nTok[0]) {
    return 72;
  }
  let prefix = 0;
  while (
    prefix < qTok.length &&
    prefix < nTok.length &&
    tokensMatch(qTok[prefix]!, nTok[prefix]!)
  ) {
    prefix += 1;
  }
  if (prefix >= 2 && qTok.slice(0, prefix).some((w) => w.length >= 5)) {
    return 80;
  }
  const restFuzzy = qTok
    .slice(1)
    .filter((w) => nTok.slice(1).some((x) => tokensMatch(w, x))).length;
  const restLong = qTok.slice(1).some((w) => w.length >= 5);
  if (
    restFuzzy >= 1 &&
    restLong &&
    sharedPrefixLen(qTok[0] || "", nTok[0] || "") >= 4 &&
    (qTok[0] || "").length >= 5 &&
    (nTok[0] || "").length >= 5
  ) {
    return 76;
  }
  return 0;
}

export function hintListingFitsQuery(
  query: string,
  hintTicker: string,
  hintName: string,
): boolean {
  if (!query.trim() || !hintTicker.trim()) return false;
  return scoreListingName(query, hintTicker, hintName) >= 70;
}

export function compactTicker(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Typed query vs listing ticker/name — includes a short extra suffix on a real ticker.
 * Pass `fuzzy: false` for typeahead (skip expensive scoreListingName on every row).
 */
export function listingQueryMatches(
  q: string,
  ticker: string,
  name: string,
  opts?: { fuzzy?: boolean },
): boolean {
  const Q = q.trim().toUpperCase();
  if (!Q) return false;
  const t = ticker.toUpperCase();
  const n = name.toUpperCase();
  if (t === Q || t.startsWith(Q) || t.includes(Q)) return true;
  if (`${t} ${n}`.includes(Q) || n.includes(Q)) return true;
  const cq = compactTicker(Q);
  if (cq.length < 2) return false;
  const ct = compactTicker(t);
  const cn = compactTicker(n);
  // Ticker-shaped queries (no spaces): match ticker compact form only.
  // Avoid "SELECTRIC" hitting "Evans Electric" via EVANS+ELECTRIC glue.
  const tickerShaped = !/\s/.test(Q) && /^[A-Z0-9.&-]{2,20}$/i.test(Q);
  if (ct === cq || ct.startsWith(cq) || ct.includes(cq)) return true;
  if (!tickerShaped && cn.includes(cq)) return true;
  if (ct.length >= 3 && cq.startsWith(ct) && cq.length - ct.length <= 2) return true;
  if (opts?.fuzzy === false) return false;
  return scoreListingName(q, ticker, name) >= 70;
}

/**
 * Former names / brands / about corpus (e.g. "barbeque" → United Foodbrands).
 * Single tokens must be long enough to avoid "nation"/"india" noise.
 */
export function listingCorpusMatches(
  q: string,
  corpus: string,
  opts?: { /** Typeahead: the last word may be a word still being typed ("cementa" → "cementation"). */ prefix?: boolean },
): boolean {
  const key = companyLabelKey(q);
  if (!key) return false;
  const blob = companyLabelKey(corpus);
  if (!blob) return false;
  const qTok = key.split(" ").filter((w) => w.length > 1);
  const blobTok = new Set(blob.split(" ").filter(Boolean));
  if (qTok.length === 0) return false;
  const has = (w: string, last: boolean) =>
    blobTok.has(w) || (!!opts?.prefix && last && w.length >= 5 && [...blobTok].some((t) => t.startsWith(w)));
  if (qTok.length === 1) {
    const w = qTok[0]!;
    if (w.length < (opts?.prefix ? 5 : 7)) return false;
    return has(w, true);
  }
  const strong = qTok.filter((w) => w.length >= 4);
  if (strong.length < 2) return false;
  return strong.every((w, i) => has(w, i === strong.length - 1 && w === qTok.at(-1)));
}

export function listingQualityPenalty(ticker: string, name: string): number {
  const t = (ticker || "").toUpperCase();
  const n = (name || "").toLowerCase();
  if (/-(?:RE|PP)$/.test(t) || /(?:-PP|PP)$/.test(t)) return 3;
  if (/\bpartly paid\b/.test(n) || /\bright[s]?\s+entitlement\b/.test(n)) return 3;
  return 0;
}

/** Rights / partly-paid lines — keep out of equal-weight sector baskets. */
export function isRightsOrPartlyPaid(
  ticker: string,
  name?: string | null,
): boolean {
  const sym = (ticker || "").trim().toUpperCase();
  if (/(?:-PP|PP)$/.test(sym) || /-RE$/i.test(sym)) return true;
  const n = (name || "").toLowerCase();
  return (
    /\bpartly\s+paid\b/.test(n) || /\bright[s]?\s+(issue|entitlement)\b/.test(n)
  );
}

export function rankListingQuery(
  q: string,
  ticker: string,
  name: string,
  corpus?: string | null,
): number {
  const Q = q.trim().toUpperCase();
  const t = ticker.toUpperCase();
  const n = name.toUpperCase();
  const cq = compactTicker(Q);
  const ct = compactTicker(t);
  if (t === Q || (cq.length >= 2 && ct === cq)) return listingQualityPenalty(ticker, name);
  const nameScore = scoreListingName(q, ticker, name);
  const pen = listingQualityPenalty(ticker, name);
  if (nameScore >= 96) return 0 + pen;
  if (t.startsWith(Q) || (cq.length >= 2 && ct.startsWith(cq))) return 1 + pen;
  if (nameScore >= 88) return 1 + pen;
  if (ct.length >= 3 && cq.startsWith(ct) && cq.length - ct.length <= 2) return 2 + pen;
  if (nameScore >= 80) return 2 + pen;
  if (n.startsWith(Q) || nameScore >= 70) return 3 + pen;
  if (t.includes(Q) || n.includes(Q)) return 4;
  if (cq.length >= 2 && (ct.includes(cq) || compactTicker(n).includes(cq))) return 5;
  if (corpus && listingCorpusMatches(q, corpus)) {
    const key = companyLabelKey(q);
    const blob = companyLabelKey(corpus);
    // Contiguous former-name / brand phrase beats scattered token hits.
    if (key.includes(" ") && blob.includes(key)) return 5 + pen;
    return 6 + pen;
  }
  return 9;
}

/**
 * Typeahead Groww fill-in. Prefer local — only hit the network when local is
 * empty or weak. Exact ticker alone used to always force Groww (slow); skip
 * when we already have prefix siblings (e.g. BSE + BSELINFRA).
 */
export function shouldAugmentListingSearch(
  q: string,
  hits: Array<{ ticker: string; name: string }>,
  limit: number,
): boolean {
  const Q = q.trim().toUpperCase();
  if (Q.length < 2) return false;
  if (hits.length >= limit) return false;
  if (!hits.length) return true;
  const exact = hits.some((h) => h.ticker.toUpperCase() === Q);
  const prefixSibling = hits.some((h) => {
    const t = h.ticker.toUpperCase();
    return t !== Q && t.startsWith(Q);
  });
  if (exact && (prefixSibling || hits.length >= 2)) return false;
  if (exact) return true;
  const best = hits.reduce(
    (m, h) => Math.min(m, rankListingQuery(q, h.ticker, h.name)),
    9,
  );
  return best > 2;
}

export function pickUniqueListing<T extends { ticker: string; name: string }>(
  query: string,
  rows: T[],
  preferTicker?: string | null,
): T | null {
  const scored = rows
    .map((r) => ({ r, s: scoreListingName(query, r.ticker, r.name) }))
    .filter((x) => x.s >= 70);
  if (!scored.length) return null;
  scored.sort(
    (a, b) => b.s - a.s || a.r.ticker.localeCompare(b.r.ticker),
  );
  const best = scored[0]!;
  const prefer = (preferTicker || "").trim().toUpperCase();
  if (prefer) {
    const p = scored.find((x) => x.r.ticker.toUpperCase() === prefer);
    if (p && p.s >= 70 && p.s + 5 >= best.s) return p.r;
  }
  const second = scored[1];
  if (
    second &&
    second.s >= best.s - 2 &&
    second.r.ticker.toUpperCase() !== best.r.ticker.toUpperCase()
  ) {
    return null;
  }
  return best.r;
}
