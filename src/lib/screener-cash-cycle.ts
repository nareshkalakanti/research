/**
 * Screener's annual "Ratios" table (company page, #ratios): Debtor Days, Inventory Days,
 * Days Payable, Cash Conversion Cycle and Working Capital Days per financial year.
 * Saved in metrics.db (screener_cash_cycle_cache) whenever a company page is downloaded,
 * whichever feature asked for it. A consolidated page wins; a standalone page is saved
 * only when nothing with a cash cycle is saved yet. Read-only for everything else.
 */
import * as cheerio from "cheerio";
import { openSqliteNamed } from "./sqlite-utils";

export type ScreenerCashCycle = {
  dates: string[];
  debtor_days: Array<number | null>;
  inventory_days: Array<number | null>;
  payable_days: Array<number | null>;
  ccc: Array<number | null>;
  wc_days: Array<number | null>;
};

let schemaDone = false;
function ensureSchema(): void {
  if (schemaDone) return;
  const db = openSqliteNamed("metrics.db", { readonly: false, wal: true });
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS screener_cash_cycle_cache (
      ticker TEXT PRIMARY KEY,
      ccc_json TEXT NOT NULL,
      consolidated INTEGER NOT NULL,
      fetched_at TEXT NOT NULL
    )`);
    schemaDone = true;
  } finally {
    db.close();
  }
}

const hasCcc = (c: ScreenerCashCycle | null) => !!c && c.ccc.some((v) => v != null);

export async function parseScreenerCashCycleHtml(html: string): Promise<ScreenerCashCycle | null> {
  if (!html || /captcha|access denied|rate limit/i.test(html)) return null;
  // Lazy: screener-annual imports screener-fetch, which calls this module.
  const { parseScreenerSectionTable, pickScreenerRow } = await import("./screener-annual");
  const t = parseScreenerSectionTable(cheerio.load(html), "ratios");
  if (!t?.dates.length) return null;
  const n = t.dates.length;
  const row = (res: RegExp[]) => {
    const v = pickScreenerRow(t.rows, res);
    return v ? Array.from({ length: n }, (_, i) => v[i] ?? null) : Array<number | null>(n).fill(null);
  };
  const out: ScreenerCashCycle = {
    dates: t.dates,
    debtor_days: row([/^Debtor Days\b/i]),
    inventory_days: row([/^Inventory Days\b/i]),
    payable_days: row([/^Days Payable\b/i, /^Payable Days\b/i]),
    ccc: row([/^Cash Conversion Cycle\b/i]),
    wc_days: row([/^Working Capital Days\b/i]),
  };
  return hasCcc(out) || out.wc_days.some((v) => v != null) ? out : null;
}

export function readCashCycle(ticker: string): ScreenerCashCycle | null {
  try {
    ensureSchema();
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      const r = db.prepare(`SELECT ccc_json FROM screener_cash_cycle_cache WHERE ticker = ?`).get(ticker.toUpperCase()) as
        | { ccc_json: string }
        | undefined;
      return r ? (JSON.parse(r.ccc_json) as ScreenerCashCycle) : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Every saved cash cycle, keyed by ticker (one read for a whole list). */
export function readAllCashCycles(): Map<string, ScreenerCashCycle> {
  const out = new Map<string, ScreenerCashCycle>();
  try {
    ensureSchema();
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      for (const r of db.prepare(`SELECT ticker, ccc_json FROM screener_cash_cycle_cache`).all() as Array<{ ticker: string; ccc_json: string }>) {
        try {
          out.set(r.ticker.toUpperCase(), JSON.parse(r.ccc_json) as ScreenerCashCycle);
        } catch {
          /* skip */
        }
      }
    } finally {
      db.close();
    }
  } catch {
    /* none */
  }
  return out;
}

/** Parse a downloaded company page and save its Ratios table. Never throws. */
export async function saveCashCycleFromPage(ticker: string, html: string, consolidated: boolean): Promise<void> {
  try {
    const parsed = await parseScreenerCashCycleHtml(html);
    if (!parsed) return;
    ensureSchema();
    const key = ticker.trim().toUpperCase();
    const db = openSqliteNamed("metrics.db", { readonly: false, wal: true });
    try {
      // Standalone never replaces a saved cash cycle; neither does a page without one.
      if (!consolidated || !hasCcc(parsed)) {
        const prev = db.prepare(`SELECT ccc_json FROM screener_cash_cycle_cache WHERE ticker = ?`).get(key) as { ccc_json: string } | undefined;
        if (prev && hasCcc(JSON.parse(prev.ccc_json) as ScreenerCashCycle)) return;
      }
      db.prepare(
        `INSERT INTO screener_cash_cycle_cache (ticker, ccc_json, consolidated, fetched_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(ticker) DO UPDATE SET ccc_json = excluded.ccc_json, consolidated = excluded.consolidated, fetched_at = excluded.fetched_at`,
      ).run(key, JSON.stringify(parsed), consolidated ? 1 : 0, new Date().toISOString());
    } finally {
      db.close();
    }
  } catch {
    /* saving the cash cycle never breaks the page load */
  }
}
