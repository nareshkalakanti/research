import { inflateRawSync } from "node:zlib";
import { lastCloseMs } from "./rotation-bars";
import { runConcurrent } from "./scrape-pool";
import { openSqliteNamed } from "./sqlite-utils";

/**
 * Official NSE / BSE daily price files (data/exchange_bars.db, git-ignored).
 * Raw, unadjusted closes of names that actually traded — used to check the
 * adjusted series Micro Monopolies measures returns on.
 */

export type Exchange = "NSE" | "BSE";
export type Trade = { date: string; close: number };

const DB = "exchange_bars.db";
/** 12M, the start tolerance and a calculation date a few weeks old. */
const HISTORY_DAYS = 420;
/** A missing file this recent may simply not be published yet. */
const SETTLED_DAYS = 5;
const EXCHANGES: Exchange[] = ["NSE", "BSE"];
const NSE_SERIES = new Set(["EQ", "BE", "BZ", "SM", "ST", "SZ"]);
const IST_MS = 5.5 * 3_600_000;

function withDb<T>(fn: (db: ReturnType<typeof openSqliteNamed>) => T): T {
  const db = openSqliteNamed(DB, { readonly: false, wal: true });
  try {
    db.pragma("busy_timeout = 5000");
    db.exec(`CREATE TABLE IF NOT EXISTS days (
        ex TEXT NOT NULL, day TEXT NOT NULL, traded INTEGER NOT NULL,
        PRIMARY KEY (ex, day)
      );
      CREATE TABLE IF NOT EXISTS trades (
        ex TEXT NOT NULL, symbol TEXT NOT NULL, day TEXT NOT NULL,
        code TEXT NOT NULL, isin TEXT NOT NULL, close REAL NOT NULL,
        PRIMARY KEY (ex, symbol, day)
      ) WITHOUT ROWID`);
    return fn(db);
  } finally {
    db.close();
  }
}

/* ---------- download ---------- */

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const isWeekday = (day: string) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

const lastSession = (now = Date.now()) => new Date(lastCloseMs(now) + IST_MS).toISOString().slice(0, 10);

/**
 * Calendar days still to be asked for (weekends too: some sessions fall on them).
 * A recent day with no file is asked again until it settles.
 */
export function missingExchangeDays(now = Date.now()): string[] {
  const have = new Map<string, { n: number; traded: number }>();
  withDb((db) => {
    for (const r of db.prepare(`SELECT day, COUNT(*) AS n, SUM(traded) AS traded FROM days GROUP BY day`).all() as Array<{
      day: string;
      n: number;
      traded: number;
    }>)
      have.set(r.day, r);
  });
  const end = lastSession(now);
  const settledBefore = addDays(end, -SETTLED_DAYS);
  const out: string[] = [];
  for (let d = addDays(end, -HISTORY_DAYS); d <= end; d = addDays(d, 1)) {
    const h = have.get(d);
    // A weekend before the latest session has had time to publish any special-session file.
    const settled = d < (isWeekday(d) ? settledBefore : end);
    if (!h || h.n < EXCHANGES.length || (!h.traded && !settled)) out.push(d);
  }
  return out;
}

/** First file of a zip archive (NSE ships one CSV per zip). */
function unzipFirst(buf: Buffer): Buffer {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("not a zip");
  const dir = buf.readUInt32LE(eocd + 16);
  const method = buf.readUInt16LE(dir + 10);
  const size = buf.readUInt32LE(dir + 20);
  const local = buf.readUInt32LE(dir + 42);
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const data = buf.subarray(start, start + size);
  return method === 8 ? inflateRawSync(data) : data;
}

/** One CSV line; company names can hold quoted commas. */
function splitCsv(line: string): string[] {
  if (!line.includes('"')) return line.split(",");
  return [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1]!.replace(/^"|"$/g, ""));
}

export type DayRow = { symbol: string; code: string; isin: string; close: number };

/** Traded equity rows of a UDiFF bhavcopy; null when the text isn't one. */
export function parseBhavcopy(ex: Exchange, text: string): DayRow[] | null {
  const [head, ...lines] = text.replace(/^﻿/, "").split(/\r?\n/);
  const cols = splitCsv(head ?? "");
  const at = (name: string) => cols.indexOf(name);
  const [sym, code, isin, series, close, vol] = [
    "TckrSymb",
    "FinInstrmId",
    "ISIN",
    "SctySrs",
    "ClsPric",
    "TtlTradgVol",
  ].map(at) as [number, number, number, number, number, number];
  if ([sym, code, isin, series, close, vol].some((i) => i < 0)) return null;
  const out: DayRow[] = [];
  for (const line of lines) {
    const c = splitCsv(line);
    const px = Number(c[close]);
    if (!(px > 0) || !(Number(c[vol]) > 0) || !/^IN[E9]/.test(c[isin] ?? "")) continue;
    if (ex === "NSE" && !NSE_SERIES.has(c[series]!.trim())) continue;
    out.push({ symbol: c[sym]!.trim().toUpperCase(), code: c[code]!, isin: c[isin]!, close: px });
  }
  return out;
}

/** Rows for one exchange day; null when no file exists for it. */
async function fetchDay(ex: Exchange, day: string): Promise<DayRow[] | null> {
  const ymd = day.replaceAll("-", "");
  const url =
    ex === "NSE"
      ? `https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_${ymd}_F_0000.csv.zip`
      : `https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_${ymd}_F_0000.CSV`;
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Referer: `https://www.${ex.toLowerCase()}india.com/`, Accept: "*/*" },
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${ex} ${day}: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (ex === "NSE") return parseBhavcopy(ex, unzipFirst(buf).toString("utf8"));
  // BSE answers a missing day with a web page.
  return parseBhavcopy(ex, buf.toString("utf8"));
}

/** Download and store both exchanges' files for each day. */
export async function refreshExchangeDays(
  days: string[],
): Promise<{ tried: number; updated: number; failed: number }> {
  let updated = 0;
  let failed = 0;
  await runConcurrent(days, 4, async (day) => {
    try {
      const got = await Promise.all(EXCHANGES.map((ex) => fetchDay(ex, day)));
      // On a weekday one exchange without the other is more likely a failed download than a holiday.
      const lopsided = isWeekday(day) && got.some(Boolean) && !got.every(Boolean);
      withDb((db) => {
        const insDay = db.prepare(`INSERT OR REPLACE INTO days (ex, day, traded) VALUES (?, ?, ?)`);
        const insRow = db.prepare(
          `INSERT OR REPLACE INTO trades (ex, symbol, day, code, isin, close) VALUES (?, ?, ?, ?, ?, ?)`,
        );
        db.transaction(() => {
          EXCHANGES.forEach((ex, i) => {
            const rows = got[i];
            // Neither exchange has a file (holiday, or not published yet): record that.
            if (!rows && lopsided) return;
            for (const r of rows ?? []) insRow.run(ex, r.symbol, day, r.code, r.isin, r.close);
            insDay.run(ex, day, rows ? 1 : 0);
          });
        })();
      });
      if (got.some(Boolean) && !lopsided) updated += 1;
      else if (lopsided) failed += 1;
    } catch {
      failed += 1;
    }
  });
  return { tried: days.length, updated, failed };
}

/* ---------- read ---------- */

export type ExchangeHistory = {
  /** Latest day with a file; "" when none is stored. */
  lastDay: string;
  /** First calendar day from `from` to `to` never downloaded; null when none is missing. */
  firstGap(from: string, to: string): string | null;
  /** Trades of a symbol, oldest first, following renames (BSE code, NSE ISIN). */
  trades(symbol: string): Trade[];
  /** Days with a trading file in (from, to]. */
  openDays(from: string, to: string): number;
};

type Loaded = { stamp: string; history: ExchangeHistory };
const cache = new Map<Exchange, Loaded>();

export function loadExchangeHistory(ex: Exchange): ExchangeHistory {
  return withDb((db) => {
    const stat = db
      .prepare(`SELECT COUNT(*) AS n, SUM(traded) AS traded, MAX(day) AS last FROM days WHERE ex = ?`)
      .get(ex) as { n: number; traded: number | null; last: string | null };
    const stamp = `${stat.n}|${stat.traded}|${stat.last}`;
    const hit = cache.get(ex);
    if (hit?.stamp === stamp) return hit.history;

    const known = new Map<string, number>();
    for (const r of db.prepare(`SELECT day, traded FROM days WHERE ex = ?`).all(ex) as Array<{
      day: string;
      traded: number;
    }>)
      known.set(r.day, r.traded);

    type Row = DayRow & { day: string };
    const bySymbol = new Map<string, Row[]>();
    const byId = new Map<string, Row[]>();
    const idOf = (r: Row) => (ex === "BSE" ? r.code : r.isin);
    for (const r of db
      .prepare(`SELECT symbol, day, code, isin, close FROM trades WHERE ex = ? ORDER BY day`)
      .all(ex) as Row[]) {
      (bySymbol.get(r.symbol) ?? bySymbol.set(r.symbol, []).get(r.symbol)!).push(r);
      (byId.get(idOf(r)) ?? byId.set(idOf(r), []).get(idOf(r))!).push(r);
    }

    const open = [...known].filter(([, traded]) => traded).map(([day]) => day).sort();
    const history: ExchangeHistory = {
      lastDay: [...known].reduce((m, [day, traded]) => (traded && day > m ? day : m), ""),
      firstGap(from, to) {
        for (let d = from; d <= to; d = addDays(d, 1)) if (!known.has(d)) return d;
        return null;
      },
      trades(symbol) {
        const own = bySymbol.get(symbol.toUpperCase().replace(/-SM$/, "")) ?? [];
        const byDay = new Map<string, number>();
        for (const id of new Set(own.map(idOf))) for (const r of byId.get(id)!) byDay.set(r.day, r.close);
        for (const r of own) byDay.set(r.day, r.close);
        return [...byDay].sort((a, b) => a[0].localeCompare(b[0])).map(([date, close]) => ({ date, close }));
      },
      openDays(from, to) {
        let n = 0;
        for (const d of open) if (d > from && d <= to) n++;
        return n;
      },
    };
    cache.set(ex, { stamp, history });
    return history;
  });
}

/**
 * The stock's other exchange symbols, oldest first, found by ISIN in the daily files:
 * a renamed BSE code (Singer India traded as SINGER until 17 Mar 2026, SINGERIND since)
 * or the BSE code of an NSE ticker. Yahoo keeps a renamed stock's long history under
 * the old symbol. Read-only; [] when the files have not been loaded.
 */
export function earlierExchangeSymbols(ticker: string): Array<{ ex: Exchange; symbol: string }> {
  const t = ticker.trim().toUpperCase();
  if (!t) return [];
  try {
    const db = openSqliteNamed(DB, { readonly: true, wal: true });
    try {
      return db
        .prepare(
          `SELECT ex, symbol, MIN(day) AS first FROM trades
           WHERE isin IN (SELECT DISTINCT isin FROM trades WHERE symbol = ? AND isin <> '')
             AND symbol <> ?
           GROUP BY ex, symbol ORDER BY first`,
        )
        .all(t, t) as Array<{ ex: Exchange; symbol: string }>;
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/** ISIN a symbol last traded under in the daily files (read-only); null when unknown. */
export function exchangeIsinOf(ticker: string): string | null {
  const t = ticker.trim().toUpperCase();
  if (!t) return null;
  try {
    const db = openSqliteNamed(DB, { readonly: true, wal: true });
    try {
      const r = db
        .prepare(`SELECT isin FROM trades WHERE symbol = ? AND isin <> '' ORDER BY day DESC LIMIT 1`)
        .get(t) as { isin: string } | undefined;
      return r?.isin ?? null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/**
 * Symbols with a trade on any exchange in the last `days` days of the daily files
 * (read-only). Empty when the files have not been loaded.
 */
export function recentlyTradedSymbols(days: number): Set<string> {
  try {
    const db = openSqliteNamed(DB, { readonly: true, wal: true });
    try {
      const last = (db.prepare(`SELECT MAX(day) AS d FROM trades`).get() as { d: string | null }).d;
      if (!last) return new Set();
      const from = new Date(Date.parse(`${last}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
      return new Set(
        (db.prepare(`SELECT DISTINCT symbol FROM trades WHERE day >= ?`).all(from) as Array<{ symbol: string }>).map((r) =>
          r.symbol.toUpperCase(),
        ),
      );
    } finally {
      db.close();
    }
  } catch {
    return new Set();
  }
}
