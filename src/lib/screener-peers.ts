/**
 * Peer P/B and P/S medians straight from Screener's "Peer comparison" table:
 * Screener's own (narrow) industry and its Median row, so Portfolio review's
 * peer valuation follows Screener exactly instead of our broader industry
 * groups with mixed data sources.
 *
 * Needs SCREENER_SESSIONID and the account's peer columns to include
 * "Price to book value" (CMP / BV) and "Price to Sales" (CMP / Sales).
 * Read from the company page Portfolio review already fetches (the table is
 * part of that page). Saved per stock in metrics.db (screener_peers_cache),
 * re-read after 7 days; when the columns are missing, after a day.
 */
import { openSqliteNamed } from "./sqlite-utils";

export type ScreenerPeers = {
  /** Screener's industry, e.g. "Film Production, Distribution & Exhibition". */
  industry: string | null;
  /** Companies in Screener's median ("Median: 14 Co."). */
  n: number | null;
  pb_own: number | null;
  ps_own: number | null;
  pb_median: number | null;
  ps_median: number | null;
  /** Screener's own 3-year change in promoter holding (percentage points), when the account shows that column. */
  prom3y_own?: number | null;
  /** The stock's own Cash Equivalents and Debt (₹ Cr), when the account shows those columns. Missing on older saved tables. */
  cash_own?: number | null;
  debt_own?: number | null;
};

const CACHE_MS = 7 * 86_400_000;
const EMPTY_RETRY_MS = 86_400_000;

type Row = {
  ticker: string;
  warehouse_id: string | null;
  industry: string | null;
  peers_json: string | null;
  fetched_at: string;
  blocked_until: string | null;
};

function withDb<T>(fn: (db: ReturnType<typeof openSqliteNamed>) => T): T {
  const db = openSqliteNamed("metrics.db", { readonly: false, wal: true });
  try {
    db.pragma("busy_timeout = 5000");
    db.exec(`CREATE TABLE IF NOT EXISTS screener_peers_cache (
      ticker TEXT PRIMARY KEY,
      warehouse_id TEXT,
      industry TEXT,
      peers_json TEXT,
      fetched_at TEXT NOT NULL,
      blocked_until TEXT
    )`);
    return fn(db);
  } finally {
    db.close();
  }
}

function readRow(t: string): Row | null {
  return withDb((db) => (db.prepare(`SELECT * FROM screener_peers_cache WHERE ticker = ?`).get(t) as Row | undefined) ?? null);
}

function writeRow(r: Row): void {
  withDb((db) =>
    db
      .prepare(
        `INSERT INTO screener_peers_cache (ticker, warehouse_id, industry, peers_json, fetched_at, blocked_until)
         VALUES (@ticker, @warehouse_id, @industry, @peers_json, @fetched_at, @blocked_until)
         ON CONFLICT(ticker) DO UPDATE SET warehouse_id = excluded.warehouse_id, industry = excluded.industry,
           peers_json = excluded.peers_json, fetched_at = excluded.fetched_at, blocked_until = excluded.blocked_until`,
      )
      .run(r),
  );
}

/**
 * The peer table's columns come from the Screener account's settings. When
 * P/B and P/S are missing there, every stock's table lacks them: note it once
 * (this row) and skip peer requests for a day instead of re-asking per stock.
 */
const COLUMNS_MARK = "__NO_PB_PS_COLUMNS__";
const COLUMNS_RECHECK_MS = 86_400_000;

/** When set: Screener's peer table has no P/B / P/S columns (since this time). */
export function screenerPeerColumnsMissingSince(): string | null {
  const r = readRow(COLUMNS_MARK);
  return r && Date.now() - Date.parse(r.fetched_at) < COLUMNS_RECHECK_MS ? r.fetched_at : null;
}

/** Peer table HTML that has company rows but neither P/B nor P/S column. */
export function peersTableLacksColumns(html: string): boolean {
  if (!/data-row-company-id|\/company\//i.test(html)) return false;
  const heads = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => text(m[1]!).toLowerCase());
  return !heads.some((h) => ["cmp / bv", "price to book", "cmp / sales", "price to sales"].some((k) => h.includes(k)));
}

const text = (s: string) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
const num = (s: string | undefined) => {
  const v = Number((s ?? "").replace(/,/g, "").replace(/%$/, ""));
  return s && s.trim() !== "" && Number.isFinite(v) ? v : null;
};

/** Screener's company id and its narrowest industry, from the company page. */
export function parseCompanyMeta(html: string): { warehouseId: string | null; industry: string | null } {
  const warehouseId = html.match(/data-warehouse-id="(\d+)"/)?.[1] ?? null;
  const links = [...html.matchAll(/href="\/market\/[A-Z0-9/]+"[^>]*>([^<]+)</g)].map((m) => text(m[1]!));
  return { warehouseId, industry: links.at(-1) ?? null };
}

/** Own row (by ticker in the company link) and the Median row of the peers table. */
export function parsePeersTable(
  html: string,
  ticker: string,
  companyId?: string | null,
): Omit<ScreenerPeers, "industry"> | null {
  const heads = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => text(m[1]!).toLowerCase());
  // Headings carry a unit and a tooltip ("Rs. CMP / BV Price to book value").
  const pbCol = heads.findIndex((h) => h.includes("cmp / bv") || h.includes("price to book"));
  const psCol = heads.findIndex((h) => h.includes("cmp / sales") || h.includes("price to sales"));
  if (pbCol < 0 && psCol < 0) return null;
  const cashCol = heads.findIndex((h) => h.includes("cash equivalents"));
  const prom3yCol = heads.findIndex((h) => h.includes("change in promoter holding 3years"));
  // "Rs.Cr. Debt" — not "Debt to equity".
  const debtCol = heads.findIndex((h) => /(^|\s)debt$/.test(h));
  const t = ticker.toUpperCase();
  // The company link spells the ticker as-is, HTML-escaped (ARE&amp;M) or URL-encoded (ARE%26M).
  const spellings = [t, t.replace(/&/g, "&amp;"), encodeURIComponent(t)].map((x) => `/COMPANY/${x.toUpperCase()}/`);
  // The own row is not always linked (Petronet): match the page's company id too.
  const isOwn = (attrs: string, raw: string) => {
    if (companyId && attrs.includes(`data-row-company-id="${companyId}"`)) return true;
    const up = raw.toUpperCase();
    return spellings.some((x) => up.includes(x));
  };
  let own: string[] | null = null;
  let median: string[] | null = null;
  for (const tr of html.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)) {
    const raw = tr[2]!;
    const cells = [...raw.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => text(m[1]!));
    if (!cells.length) continue;
    if (cells.slice(0, 2).some((c) => /^median/i.test(c))) median = cells;
    else if (isOwn(tr[1]!, raw)) own = cells;
  }
  if (!median) return null;
  // Rows can have fewer cells than headings (merged name / note cells), but the
  // number columns always end the row: count them from the right.
  const at = (cells: string[] | null, col: number) =>
    cells && col >= 0 ? num(cells[cells.length - (heads.length - col)]) : null;
  return {
    n: num(median.slice(0, 2).join(" ").match(/(\d+)\s*Co/i)?.[1]),
    pb_own: at(own, pbCol),
    ps_own: at(own, psCol),
    pb_median: at(median, pbCol),
    ps_median: at(median, psCol),
    prom3y_own: at(own, prom3yCol),
    cash_own: at(own, cashCol),
    debt_own: at(own, debtCol),
  };
}

/** Save warehouse id / industry from a company page so peers can skip that fetch. */
export function rememberWarehouseFromHtml(ticker: string, html: string): string | null {
  const t = ticker.trim().toUpperCase();
  if (!t || !html) return null;
  const meta = parseCompanyMeta(html);
  if (!meta.warehouseId && !meta.industry) return null;
  const prev = readRow(t);
  writeRow({
    ticker: t,
    warehouse_id: meta.warehouseId ?? prev?.warehouse_id ?? null,
    industry: meta.industry ?? prev?.industry ?? null,
    peers_json: prev?.peers_json ?? null,
    fetched_at: prev?.fetched_at ?? new Date(0).toISOString(),
    blocked_until: prev?.blocked_until ?? null,
  });
  return meta.warehouseId;
}

/** The "Peer comparison" section of a company page; null when the page has none. */
export function peersSection(html: string): string | null {
  const at = html.indexOf('id="peers"');
  if (at < 0) return null;
  const end = html.indexOf("</section>", at);
  return html.slice(at, end < 0 ? undefined : end);
}

/**
 * Save the peer table from a company page already fetched (the table is part
 * of the page; Screener no longer serves it on its own). Notes when the
 * account's columns lack P/B and P/S, so later pages are not re-fetched for it.
 */
export function rememberPeersFromHtml(ticker: string, html: string): boolean {
  const t = ticker.trim().toUpperCase();
  if (!t || !html) return false;
  const section = peersSection(html);
  const prev = readRow(t);
  const meta = parseCompanyMeta(html);
  const industry = meta.industry ?? prev?.industry ?? null;
  const base = { ticker: t, warehouse_id: meta.warehouseId ?? prev?.warehouse_id ?? null, industry, blocked_until: null };
  // No peer table on Screener (Sylvan Ply): note it, so the page is not re-fetched for it before a day.
  if (!section) {
    writeRow({ ...base, peers_json: prev?.peers_json ?? null, fetched_at: new Date().toISOString() });
    return false;
  }
  if (peersTableLacksColumns(section)) {
    const now = new Date().toISOString();
    writeRow({ ticker: COLUMNS_MARK, warehouse_id: null, industry: null, peers_json: null, fetched_at: now, blocked_until: null });
    // Keep the last table that had the columns (its P/B, P/S, cash, debt): a page
    // without them must not wipe figures saved before (11 Dec 2026: the account's
    // peer columns changed to industry KPIs and 8 saved tables were lost).
    writeRow({ ...base, peers_json: prev?.peers_json ?? null, fetched_at: prev?.peers_json ? prev.fetched_at : now });
    return false;
  }
  const companyId = html.match(/data-company-id="(\d+)"/)?.[1] ?? null;
  const parsed = parsePeersTable(section, t, companyId);
  if (parsed) withDb((db) => db.prepare(`DELETE FROM screener_peers_cache WHERE ticker = ?`).run(COLUMNS_MARK));
  writeRow({
    ...base,
    peers_json: parsed ? JSON.stringify({ industry, ...parsed } satisfies ScreenerPeers) : null,
    fetched_at: new Date().toISOString(),
  });
  return !!parsed;
}

/** True when the saved peer table is recent enough, or the account has no P/B / P/S columns. */
export function screenerPeersFresh(ticker: string): boolean {
  if (screenerPeerColumnsMissingSince()) return true;
  const r = readRow(ticker.trim().toUpperCase());
  if (!r) return false;
  const age = Date.now() - Date.parse(r.fetched_at);
  return age < (r.peers_json ? CACHE_MS : EMPTY_RETRY_MS);
}

/**
 * Saved Screener peer medians for one stock (filled from the company page by
 * rememberPeersFromHtml). null when none is saved or the table lacks P/B / P/S.
 */
export async function fetchScreenerPeers(ticker: string): Promise<ScreenerPeers | null> {
  const r = readRow(ticker.trim().toUpperCase());
  return r?.peers_json ? (JSON.parse(r.peers_json) as ScreenerPeers) : null;
}
