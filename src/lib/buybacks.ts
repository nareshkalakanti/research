/**
 * Buybacks page store (data/buybacks.db): one row per buyback you are tracking,
 * Active or Past — the user's buyback sheet. Returns are worked out from these
 * inputs by `buybackCalc` (src/lib/buyback-calc.ts); nothing is fetched.
 * Written only by the running app (API route), never by side scripts.
 */
import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "buybacks.db");

export type BuybackStatus = "active" | "past";

export type BuybackRow = {
  id: number;
  stock: string;
  status: BuybackStatus;
  type: string;
  buyback_pct: number | null;
  small_pct: number | null;
  participation_pct: number | null;
  pre_price: number | null;
  buyback_price: number | null;
  record_date: string | null;
  post_price: number | null;
  updated_at: string;
};

/** Editable fields and their kind (numbers are stored as REAL, text as TEXT). */
export const BUYBACK_FIELDS = {
  stock: "text",
  status: "status",
  type: "text",
  buyback_pct: "num",
  small_pct: "num",
  participation_pct: "num",
  pre_price: "num",
  buyback_price: "num",
  record_date: "text",
  post_price: "num",
} as const;
export type BuybackField = keyof typeof BUYBACK_FIELDS;

/** The sheet's Active row when the page was built (2026-12-17); its Past rows were only for checking the formulas. */
const SEED: Array<Omit<BuybackRow, "id" | "updated_at">> = [
  { stock: "Prime Securities", status: "active", type: "Tender", buyback_pct: 1.79, small_pct: 7, participation_pct: 50, pre_price: 240, buyback_price: 350, record_date: null, post_price: 240 },
];

function openWrite(): Database.Database {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS buybacks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stock TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      type TEXT NOT NULL DEFAULT 'Tender',
      buyback_pct REAL,
      small_pct REAL,
      participation_pct REAL,
      pre_price REAL,
      buyback_price REAL,
      record_date TEXT,
      post_price REAL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS buybacks_meta (k TEXT PRIMARY KEY, v TEXT);
  `);
  // Seed once (not again after the user deletes rows).
  const seeded = db.prepare("SELECT v FROM buybacks_meta WHERE k = 'seeded'").get();
  if (!seeded) {
    const now = new Date().toISOString();
    const ins = db.prepare(
      `INSERT INTO buybacks (stock, status, type, buyback_pct, small_pct, participation_pct, pre_price, buyback_price, record_date, post_price, updated_at)
       VALUES (@stock, @status, @type, @buyback_pct, @small_pct, @participation_pct, @pre_price, @buyback_price, @record_date, @post_price, @updated_at)`,
    );
    db.transaction(() => {
      for (const r of SEED) ins.run({ ...r, updated_at: now });
      db.prepare("INSERT INTO buybacks_meta (k, v) VALUES ('seeded', ?)").run(now);
    })();
  }
  return db;
}

function withDb<T>(fn: (db: Database.Database) => T): T {
  const db = openWrite();
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

export function listBuybacks(): BuybackRow[] {
  return withDb((db) => db.prepare("SELECT * FROM buybacks ORDER BY id").all() as BuybackRow[]);
}

export function addBuyback(stock: string, status: BuybackStatus = "active"): BuybackRow {
  return withDb((db) => {
    const now = new Date().toISOString();
    const info = db
      .prepare("INSERT INTO buybacks (stock, status, type, updated_at) VALUES (?, ?, 'Tender', ?)")
      .run(stock.trim() || "New buyback", status, now);
    return db.prepare("SELECT * FROM buybacks WHERE id = ?").get(info.lastInsertRowid) as BuybackRow;
  });
}

/** Set one field; numbers accept null (blank cell). Returns the saved row. */
export function updateBuyback(id: number, field: BuybackField, value: unknown): BuybackRow {
  const kind = BUYBACK_FIELDS[field];
  let v: string | number | null;
  if (kind === "num") {
    if (value === null || value === "") v = null;
    else {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`${field} must be a number`);
      v = n;
    }
  } else if (kind === "status") {
    if (value !== "active" && value !== "past") throw new Error("status must be active or past");
    v = value;
  } else {
    const t = String(value ?? "").trim();
    if (field === "stock" && !t) throw new Error("Stock name is needed");
    v = t || null;
  }
  return withDb((db) => {
    const res = db
      .prepare(`UPDATE buybacks SET ${field} = ?, updated_at = ? WHERE id = ?`)
      .run(v, new Date().toISOString(), id);
    if (!res.changes) throw new Error("Buyback not found");
    return db.prepare("SELECT * FROM buybacks WHERE id = ?").get(id) as BuybackRow;
  });
}

export function deleteBuyback(id: number): void {
  withDb((db) => db.prepare("DELETE FROM buybacks WHERE id = ?").run(id));
}

/** A buyback found by "Fetch latest" (NSE filings): saved as an Active row. */
export function insertFetchedBuyback(r: Omit<BuybackRow, "id" | "updated_at" | "status">): BuybackRow {
  return withDb((db) => {
    const info = db
      .prepare(
        `INSERT INTO buybacks (stock, status, type, buyback_pct, small_pct, participation_pct, pre_price, buyback_price, record_date, post_price, updated_at)
         VALUES (@stock, 'active', @type, @buyback_pct, @small_pct, @participation_pct, @pre_price, @buyback_price, @record_date, @post_price, @updated_at)`,
      )
      .run({ ...r, updated_at: new Date().toISOString() });
    return db.prepare("SELECT * FROM buybacks WHERE id = ?").get(info.lastInsertRowid) as BuybackRow;
  });
}

/** NSE symbols "Fetch latest" already read and passed over (open market, no price …), so they are not read again. */
export function fetchSkipList(): Set<string> {
  return withDb((db) => {
    // 'skip:' rows came from a too-wide open-market filter (tender filings say "stock exchange mechanism" too).
    db.prepare("DELETE FROM buybacks_meta WHERE k LIKE 'skip:%'").run();
    const rows = db.prepare("SELECT k FROM buybacks_meta WHERE k LIKE 'bbskip:%'").all() as Array<{ k: string }>;
    return new Set(rows.map((r) => r.k.slice(7)));
  });
}

export function addFetchSkip(symbol: string, why: string): void {
  withDb((db) => db.prepare("INSERT OR REPLACE INTO buybacks_meta (k, v) VALUES (?, ?)").run(`bbskip:${symbol}`, why));
}
