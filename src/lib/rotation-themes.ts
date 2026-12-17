/**
 * Themes for the Trends board: baskets you build by hand (e.g. "Railways", "EMS", "China +1").
 * Stored in data/sector_rotation.db next to the industry baskets, in their own tables:
 * unlike an industry, a stock can sit in any number of themes.
 */
import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import type { RotationSector, SectorMember } from "@/lib/sector-rotation";

const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "sector_rotation.db");

/** Theme ids carry this prefix so the board and the API can tell them from industries. */
export const THEME_ID_PREFIX = "theme:";

export function isThemeId(id: string): boolean {
  return (id || "").startsWith(THEME_ID_PREFIX);
}

function openWrite(): Database.Database {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS themes (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      starred INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS themes_label_nocase ON themes(label COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS theme_members (
      theme_id TEXT NOT NULL,
      ticker TEXT NOT NULL,
      name TEXT,
      market TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (theme_id, ticker)
    );
  `);
  return db;
}

function openRead(): Database.Database | null {
  if (!fs.existsSync(DB_PATH)) return null;
  const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  db.pragma("query_only = ON");
  return db;
}

function hasThemeTables(db: Database.Database): boolean {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'themes'`)
    .get() as { name: string } | undefined;
  return Boolean(row);
}

function cleanLabel(label: string): string {
  return (label || "").replace(/\s+/g, " ").trim();
}

export function listThemes(): RotationSector[] {
  const db = openRead();
  if (!db) return [];
  try {
    if (!hasThemeTables(db)) return [];
    const heads = db
      .prepare(`SELECT id, label, starred, created_at FROM themes ORDER BY label COLLATE NOCASE`)
      .all() as Array<{ id: string; label: string; starred: number; created_at: string }>;
    const mems = db
      .prepare(`SELECT theme_id, ticker, name, market FROM theme_members ORDER BY updated_at, ticker COLLATE NOCASE`)
      .all() as Array<{ theme_id: string; ticker: string; name: string | null; market: string | null }>;
    const by = new Map<string, SectorMember[]>();
    for (const m of mems) {
      const t = (m.ticker || "").toUpperCase();
      if (!t) continue;
      const list = by.get(m.theme_id) ?? [];
      list.push({
        ticker: t,
        name: (m.name || t).trim() || t,
        market: (m.market || "NSE").trim() || "NSE",
      });
      by.set(m.theme_id, list);
    }
    return heads.map((h) => ({
      id: h.id,
      label: h.label,
      starred: Boolean(h.starred),
      created_at: h.created_at,
      members: by.get(h.id) ?? [],
    }));
  } finally {
    db.close();
  }
}

export function getTheme(id: string): RotationSector | null {
  return listThemes().find((t) => t.id === id) ?? null;
}

export function createTheme(label: string): RotationSector {
  const name = cleanLabel(label);
  if (name.length < 2) throw new Error("Name the theme (2+ characters)");
  const db = openWrite();
  try {
    const have = db.prepare(`SELECT id FROM themes WHERE label = ? COLLATE NOCASE`).get(name) as
      | { id: string }
      | undefined;
    if (have?.id) return getTheme(have.id)!;
    const id = `${THEME_ID_PREFIX}${Date.now().toString(36)}`;
    const createdAt = new Date().toISOString();
    db.prepare(`INSERT INTO themes (id, label, created_at) VALUES (?, ?, ?)`).run(id, name, createdAt);
    return { id, label: name, starred: false, created_at: createdAt, members: [] };
  } finally {
    db.close();
  }
}

export function renameTheme(id: string, label: string): string {
  const name = cleanLabel(label);
  if (name.length < 2) throw new Error("Name the theme (2+ characters)");
  const db = openWrite();
  try {
    const clash = db.prepare(`SELECT id FROM themes WHERE label = ? COLLATE NOCASE AND id != ?`).get(name, id) as
      | { id: string }
      | undefined;
    if (clash?.id) throw new Error(`A theme called “${name}” already exists`);
    const info = db.prepare(`UPDATE themes SET label = ? WHERE id = ?`).run(name, id);
    if (!info.changes) throw new Error("Theme not found");
    return id;
  } finally {
    db.close();
  }
}

export function setThemeStarred(id: string, starred: boolean): void {
  const db = openWrite();
  try {
    const info = db.prepare(`UPDATE themes SET starred = ? WHERE id = ?`).run(starred ? 1 : 0, id);
    if (!info.changes) throw new Error("Theme not found");
  } finally {
    db.close();
  }
}

export function deleteTheme(id: string): void {
  const db = openWrite();
  try {
    db.prepare(`DELETE FROM theme_members WHERE theme_id = ?`).run(id);
    db.prepare(`DELETE FROM themes WHERE id = ?`).run(id);
  } finally {
    db.close();
  }
}

/** Adds a stock to a theme; it stays in its industry and in any other theme. */
export function addThemeMember(themeId: string, member: SectorMember): void {
  const t = (member.ticker || "").trim().toUpperCase();
  if (!t) throw new Error("ticker required");
  const db = openWrite();
  try {
    const row = db.prepare(`SELECT id FROM themes WHERE id = ?`).get(themeId) as { id: string } | undefined;
    if (!row) throw new Error("Theme not found");
    db.prepare(
      `INSERT INTO theme_members (theme_id, ticker, name, market, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(theme_id, ticker) DO UPDATE SET
         name = excluded.name,
         market = excluded.market`,
    ).run(
      themeId,
      t,
      (member.name || t).trim() || t,
      (member.market || "NSE").trim() || "NSE",
      new Date().toISOString(),
    );
  } finally {
    db.close();
  }
}

export function removeThemeMember(themeId: string, ticker: string): void {
  const db = openWrite();
  try {
    db.prepare(`DELETE FROM theme_members WHERE theme_id = ? AND UPPER(ticker) = ?`).run(
      themeId,
      (ticker || "").trim().toUpperCase(),
    );
  } finally {
    db.close();
  }
}
