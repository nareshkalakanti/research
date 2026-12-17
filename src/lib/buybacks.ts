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

/** The rows on the user's sheet when the page was built (2026-12-17). */
const SEED: Array<Omit<BuybackRow, "id" | "updated_at">> = [
  { stock: "Prime Securities", status: "active", type: "Tender", buyback_pct: 1.79, small_pct: 7, participation_pct: 50, pre_price: 240, buyback_price: 350, record_date: null, post_price: 240 },
  { stock: "TCS", status: "past", type: "Tender", buyback_pct: 1.08, small_pct: 1.11, participation_pct: 60, pre_price: 3548, buyback_price: 4500, record_date: "23 Feb 2023", post_price: 3548 },
  { stock: "BAJAJ-AUTO", status: "past", type: "Tender", buyback_pct: 1.41, small_pct: 1, participation_pct: 50, pre_price: 6984, buyback_price: 10000, record_date: "29 Feb 2024", post_price: 6984 },
  { stock: "Matrimony", status: "past", type: "Tender", buyback_pct: 3.16, small_pct: 3, participation_pct: 50, pre_price: 760, buyback_price: 1025, record_date: null, post_price: 526.9 },
  { stock: "Elegant Marbles", status: "past", type: "Tender", buyback_pct: 19.04, small_pct: 10, participation_pct: 80, pre_price: 330, buyback_price: 385, record_date: null, post_price: 330 },
  { stock: "CHAMBLFERT", status: "past", type: "Tender", buyback_pct: 3.74, small_pct: 5.3, participation_pct: 50, pre_price: 378, buyback_price: 450, record_date: "18 Jan 2024", post_price: 378 },
  { stock: "DWARKESH", status: "past", type: "Tender", buyback_pct: 1.59, small_pct: 18, participation_pct: 50, pre_price: 83.4, buyback_price: 105, record_date: "20 Mar 2024", post_price: 83 },
  { stock: "TIPSINDLTD", status: "past", type: "Tender", buyback_pct: 0.46, small_pct: 5.9, participation_pct: 50, pre_price: 465, buyback_price: 625, record_date: null, post_price: 465 },
  { stock: "Anand Rathi", status: "past", type: "Tender", buyback_pct: 0.88, small_pct: 1.5, participation_pct: 50, pre_price: 3000, buyback_price: 4450, record_date: null, post_price: 3000 },
  { stock: "Wipro", status: "past", type: "Tender", buyback_pct: 4.91, small_pct: 1, participation_pct: 70, pre_price: 368, buyback_price: 445, record_date: null, post_price: 390 },
  { stock: "Jagran Prakashan", status: "past", type: "Tender", buyback_pct: 17.45, small_pct: 4, participation_pct: 50, pre_price: 73, buyback_price: 75, record_date: null, post_price: 73 },
  { stock: "Bajaj Auto (70% participation)", status: "past", type: "Tender", buyback_pct: 1.41, small_pct: 1, participation_pct: 70, pre_price: 6983, buyback_price: 10000, record_date: "29 Feb 2024", post_price: 6983 },
  { stock: "Freshtrop", status: "past", type: "Tender", buyback_pct: 19.45, small_pct: 2, participation_pct: 50, pre_price: 150, buyback_price: 175, record_date: null, post_price: 163 },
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
