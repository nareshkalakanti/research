/**
 * Writable governance.db helpers — upsert only (never wipe the DB).
 * Per-ticker seat replace is intentional; other companies stay intact.
 */
import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { isPlaceholderDirectorName } from "./gov-director-name";
import { inferDirectorCategory, isPlaceholderDin, normDin, type BoardSeat } from "./nse-governance";
import {
  isSqliteWalDamage,
  removeWalSidecars,
  stripEmptyWalSidecars,
} from "./sqlite-utils";

const DATA_DIR = path.join(process.cwd(), "data");
const GOV_PATH = path.join(DATA_DIR, "governance.db");

/**
 * The one write connection, kept on globalThis: a dev reload of this module must reuse
 * it, not open a second connection on governance.db while the first is still open.
 */
const govGlobal = globalThis as unknown as { __govWriteDb?: Database.Database | null };
/** Stored names tidied once per module load (on the shared connection). */
let namesCleaned = false;

function utcNow(): string {
  return new Date().toISOString();
}

function safeStr(v: unknown): string {
  if (v == null) return "";
  return String(v).trim();
}

export { isPlaceholderDirectorName } from "./gov-director-name";
import { cleanDirectorName } from "./gov-director-name";

function nameKey(name: string): string {
  let text = safeStr(name).toLowerCase();
  text = text.replace(/\b(mr|mrs|ms|dr|shri|smt)\.?\b/g, " ");
  text = text.replace(/[^a-z0-9]+/g, " ");
  return text.split(/\s+/).filter(Boolean).join(" ");
}

export function personIdFor(opts: {
  din?: string | null;
  name?: string | null;
}): string {
  const din = normDin(opts.din);
  if (din && din.length === 8) return din;
  const key = nameKey(opts.name || "");
  if (!key) throw new Error("Director needs a DIN or a name");
  return `n:${key}`;
}

function requireMarket(market: string | null | undefined): string {
  const m = safeStr(market).toUpperCase() || "NSE";
  if (m === "NSE" || m === "NSE SME" || m === "BSE" || m === "BSE SME") return m;
  throw new Error(`Unsupported governance market: ${m}`);
}

function inferCategory(designation: string): string {
  return inferDirectorCategory(designation);
}

/**
 * The shared writer for code written as open → use → close: close() is a no-op,
 * so callers never open a second write connection on governance.db.
 */
export function sharedGovernanceDb(): Database.Database {
  const db = getGovernanceWriteDb();
  return new Proxy(db, {
    get(target, key) {
      if (key === "close") return () => undefined;
      const v = Reflect.get(target, key, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

/**
 * Names saved before cleanDirectorName existed ("= Yugandhar Meka"): tidied once per
 * open. A DIN holder's match key follows the clean name; a no-DIN person keeps its
 * key (it is their person id).
 */
function cleanStoredDirectorNames(db: Database.Database): void {
  try {
    const rows = db
      .prepare(`SELECT person_id, din, name FROM directors WHERE name GLOB '[^A-Za-z]*' OR name GLOB '*[^A-Za-z)]' OR name GLOB '[a-z]*'`)
      .all() as Array<{ person_id: string; din: string | null; name: string }>;
    const upd = db.prepare(`UPDATE directors SET name = ?, name_key = CASE WHEN ? = 1 THEN ? ELSE name_key END WHERE person_id = ?`);
    db.transaction(() => {
      for (const r of rows) {
        const clean = cleanDirectorName(r.name);
        if (!clean || clean === r.name || clean.length < 3) continue;
        const hasDin = !!r.din && r.din.length === 8;
        upd.run(clean, hasDin ? 1 : 0, nameKey(clean), r.person_id);
      }
    })();
  } catch (err) {
    console.warn("[governance] director name cleanup skipped:", err);
  }
}

export function getGovernanceWriteDb(): Database.Database {
  const open = govGlobal.__govWriteDb;
  if (open) {
    if (!namesCleaned) {
      namesCleaned = true;
      cleanStoredDirectorNames(open);
    }
    return open;
  }
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  stripEmptyWalSidecars(GOV_PATH);
  let db: Database.Database;
  try {
    db = new Database(GOV_PATH);
    db.pragma("journal_mode = WAL");
  } catch (err) {
    if (!isSqliteWalDamage(err)) throw err;
    recoverGovernanceWal();
    db = new Database(GOV_PATH);
    db.pragma("journal_mode = WAL");
  }
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS companies (
      ticker TEXT PRIMARY KEY,
      market TEXT NOT NULL DEFAULT 'NSE'
        CHECK (market IN ('NSE', 'NSE SME', 'BSE', 'BSE SME')),
      name TEXT NOT NULL,
      cin TEXT,
      isin TEXT,
      notes TEXT,
      sector TEXT,
      industry TEXT,
      sub_sector TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS directors (
      person_id TEXT PRIMARY KEY,
      din TEXT UNIQUE,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS board_seats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticker TEXT NOT NULL REFERENCES companies(ticker) ON DELETE CASCADE,
      person_id TEXT NOT NULL REFERENCES directors(person_id) ON DELETE CASCADE,
      designation TEXT NOT NULL,
      category TEXT,
      source TEXT NOT NULL,
      as_of TEXT,
      fetched_at TEXT NOT NULL,
      UNIQUE (ticker, person_id)
    );
    CREATE TABLE IF NOT EXISTS scan_log (
      ticker TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      detail TEXT,
      fetched_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS board_seat_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticker TEXT NOT NULL,
      person_id TEXT NOT NULL,
      director_name TEXT NOT NULL,
      din TEXT,
      event_type TEXT NOT NULL
        CHECK (event_type IN ('joined', 'resigned', 'role_changed')),
      old_designation TEXT,
      new_designation TEXT,
      old_category TEXT,
      new_category TEXT,
      source TEXT,
      as_of TEXT,
      detected_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_gov_seats_person ON board_seats(person_id);
    CREATE INDEX IF NOT EXISTS idx_gov_seats_ticker ON board_seats(ticker);
    CREATE INDEX IF NOT EXISTS idx_seat_events_detected
      ON board_seat_events(detected_at DESC);
    CREATE INDEX IF NOT EXISTS idx_seat_events_person
      ON board_seat_events(person_id);
    CREATE INDEX IF NOT EXISTS idx_seat_events_ticker
      ON board_seat_events(ticker);
  `);
  migrateCompaniesMarketCheck(db);
  syncListedSmeFromAbout(db);
  cleanStoredDirectorNames(db);
  namesCleaned = true;
  govGlobal.__govWriteDb = db;
  return db;
}

function syncListedSmeFromAbout(db: Database.Database): void {
  const aboutPath = path.join(DATA_DIR, "company_about.db");
  if (!fs.existsSync(aboutPath)) return;
  let about: Database.Database | null = null;
  try {
    about = new Database(aboutPath, { readonly: true, fileMustExist: true });
    about.pragma("query_only = ON");
    const rows = about
      .prepare(
        `SELECT ticker, name, market FROM company_about
         WHERE UPPER(TRIM(COALESCE(market, ''))) IN ('NSE SME', 'BSE SME')`,
      )
      .all() as Array<{ ticker: string; name: string | null; market: string }>;
    if (!rows.length) return;
    const now = utcNow();
    const ins = db.prepare(
      `
      INSERT INTO companies (
        ticker, market, name, cin, isin, notes,
        sector, industry, sub_sector, updated_at
      )
      VALUES (?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?)
      ON CONFLICT(ticker) DO UPDATE SET
        market = CASE
          WHEN excluded.market LIKE '%SME%'
            AND companies.market NOT LIKE '%SME%'
          THEN excluded.market
          ELSE companies.market
        END,
        name = CASE
          WHEN excluded.name != '' AND excluded.name != excluded.ticker
          THEN excluded.name
          ELSE companies.name
        END
      `,
    );
    const tx = db.transaction(() => {
      for (const r of rows) {
        const ticker = safeStr(r.ticker).toUpperCase();
        if (!ticker) continue;
        let market: string;
        try {
          market = requireMarket(r.market);
        } catch {
          continue;
        }
        ins.run(ticker, market, safeStr(r.name) || ticker, now);
      }
    });
    tx();
  } catch {
    /* about snapshot optional */
  } finally {
    try {
      about?.close();
    } catch {
      /* ignore */
    }
  }
}

function migrateCompaniesMarketCheck(db: Database.Database): void {
  const row = db
    .prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'companies'`,
    )
    .get() as { sql?: string } | undefined;
  const sql = row?.sql || "";
  if (sql.includes("'BSE SME'")) return;
  db.exec(`PRAGMA foreign_keys = OFF`);
  db.exec(`
    CREATE TABLE companies_mkt (
      ticker TEXT PRIMARY KEY,
      market TEXT NOT NULL DEFAULT 'NSE'
        CHECK (market IN ('NSE', 'NSE SME', 'BSE', 'BSE SME')),
      name TEXT NOT NULL,
      cin TEXT,
      isin TEXT,
      notes TEXT,
      sector TEXT,
      industry TEXT,
      sub_sector TEXT,
      updated_at TEXT NOT NULL
    );
    INSERT INTO companies_mkt (
      ticker, market, name, cin, isin, notes,
      sector, industry, sub_sector, updated_at
    )
    SELECT ticker, market, name, cin, isin, notes,
      sector, industry, sub_sector, updated_at
    FROM companies;
    DROP TABLE companies;
    ALTER TABLE companies_mkt RENAME TO companies;
  `);
  db.exec(`PRAGMA foreign_keys = ON`);
}

/** Push WAL frames into the main DB so a later sidecar heal cannot drop seats. */
export function flushGovernanceWrites(db?: Database.Database): void {
  const handle = db ?? govGlobal.__govWriteDb;
  if (!handle) return;
  try {
    handle.pragma("wal_checkpoint(FULL)");
  } catch {
    /* busy / already truncated */
  }
  try {
    handle.pragma("wal_checkpoint(TRUNCATE)");
  } catch {
    /* busy / already truncated */
  }
}

/**
 * Prefer checkpointing WAL into the main file. Only quarantine sidecars when
 * a fresh open+checkpoint still fails — never discard a live WAL first.
 */
export function recoverGovernanceWal(): void {
  closeGovernanceWriteDb();
  try {
    const db = new Database(GOV_PATH);
    try {
      db.pragma("journal_mode = WAL");
      flushGovernanceWrites(db);
    } finally {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
    return;
  } catch {
    /* fall through to sidecar strip */
  }
  removeWalSidecars(GOV_PATH);
}

export function closeGovernanceWriteDb(): void {
  const db = govGlobal.__govWriteDb;
  if (!db) return;
  flushGovernanceWrites(db);
  try {
    db.close();
  } catch {
    /* ignore */
  }
  govGlobal.__govWriteDb = null;
}

function healGovernanceWriteDb(): void {
  recoverGovernanceWal();
}

/** Reopen after SHORT_READ / stale handle when another process rewrote the DB. */
export function withGovWriteRetry<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    if (!isSqliteWalDamage(err)) throw err;
    healGovernanceWriteDb();
    return run();
  }
}

/** Listing row so family-map can show a ticker with no board seats yet. */
export function ensureGovernanceCompanyStub(opts: {
  ticker: string;
  name?: string | null;
  market?: string | null;
  isin?: string | null;
}): boolean {
  const ticker = safeStr(opts.ticker).toUpperCase();
  if (!ticker) return false;
  let market: string;
  try {
    market = requireMarket(opts.market);
  } catch {
    market = "NSE";
  }
  const name = safeStr(opts.name) || ticker;
  const isin = safeStr(opts.isin).toUpperCase() || null;
  const now = utcNow();
  const db = getGovernanceWriteDb();
  db.prepare(
    `
    INSERT INTO companies (
      ticker, market, name, cin, isin, notes,
      sector, industry, sub_sector, updated_at
    )
    VALUES (?, ?, ?, NULL, ?, NULL, NULL, NULL, NULL, ?)
    ON CONFLICT(ticker) DO UPDATE SET
      name=CASE
        WHEN excluded.name != '' AND excluded.name != excluded.ticker
          THEN excluded.name
        ELSE companies.name
      END,
      market=excluded.market,
      isin=COALESCE(NULLIF(excluded.isin, ''), companies.isin),
      updated_at=excluded.updated_at
    `,
  ).run(ticker, market, name, isin, now);
  return true;
}

export function tickerHasDinBoard(ticker: string): boolean {
  const key = safeStr(ticker).toUpperCase();
  const row = getGovernanceWriteDb()
    .prepare(
      `
      SELECT 1
      FROM board_seats s
      JOIN directors d ON d.person_id = s.person_id
      WHERE s.ticker = ? AND d.din IS NOT NULL AND TRIM(d.din) != ''
      LIMIT 1
      `,
    )
    .get(key);
  return Boolean(row);
}

export type IdentitySnapshot = {
  personIds: Set<string>;
  dins: Set<string>;
  seats: Set<string>; // ticker|person_id
};

export function snapshotIdentities(): IdentitySnapshot {
  const db = getGovernanceWriteDb();
  const personIds = new Set<string>();
  const dins = new Set<string>();
  const seats = new Set<string>();

  for (const r of db
    .prepare(`SELECT person_id, din FROM directors`)
    .all() as Array<{ person_id: string; din: string | null }>) {
    personIds.add(r.person_id);
    if (r.din?.trim()) dins.add(r.din.trim());
  }
  for (const r of db
    .prepare(`SELECT ticker, person_id FROM board_seats`)
    .all() as Array<{ ticker: string; person_id: string }>) {
    seats.add(`${r.ticker.toUpperCase()}|${r.person_id}`);
  }
  return { personIds, dins, seats };
}

export type NewIdentity = {
  person_id: string;
  din: string | null;
  name: string;
};

export function diffIdentities(before: IdentitySnapshot): {
  newDins: string[];
  newDirectors: NewIdentity[];
  newSeats: number;
} {
  const db = getGovernanceWriteDb();
  const newDins: string[] = [];
  const newDirectors: NewIdentity[] = [];

  for (const r of db
    .prepare(`SELECT person_id, din, name FROM directors`)
    .all() as Array<{ person_id: string; din: string | null; name: string }>) {
    const din = r.din?.trim() || null;
    const isNewPerson = !before.personIds.has(r.person_id);
    const isNewDin = Boolean(din && !before.dins.has(din));
    if (isNewDin && din) newDins.push(din);
    if (isNewPerson || isNewDin) {
      newDirectors.push({
        person_id: r.person_id,
        din,
        name: r.name,
      });
    }
  }

  let newSeats = 0;
  for (const r of db
    .prepare(`SELECT ticker, person_id FROM board_seats`)
    .all() as Array<{ ticker: string; person_id: string }>) {
    const key = `${r.ticker.toUpperCase()}|${r.person_id}`;
    if (!before.seats.has(key)) newSeats += 1;
  }

  // Deduplicate directors by person_id
  const seen = new Set<string>();
  const uniqueDirectors = newDirectors.filter((d) => {
    if (seen.has(d.person_id)) return false;
    seen.add(d.person_id);
    return true;
  });

  return {
    newDins: [...new Set(newDins)],
    newDirectors: uniqueDirectors,
    newSeats,
  };
}

export type SaveBoardResult = {
  ticker: string;
  seats: number;
  skipped: boolean;
  reason?: string;
  events_recorded?: number;
};

export type SeatEventType = "joined" | "resigned" | "role_changed";

type OldSeatRow = {
  person_id: string;
  name: string;
  din: string | null;
  designation: string;
  category: string | null;
};

function loadOldSeats(db: Database.Database, ticker: string): OldSeatRow[] {
  return db
    .prepare(
      `
      SELECT
        s.person_id,
        d.name,
        d.din,
        s.designation,
        s.category
      FROM board_seats s
      JOIN directors d ON d.person_id = s.person_id
      WHERE s.ticker = ?
      `,
    )
    .all(ticker) as OldSeatRow[];
}

function normRole(designation: string, category: string): string {
  return `${designation.trim()}|${category.trim()}`.toLowerCase();
}

function recordSeatDiffs(opts: {
  db: Database.Database;
  ticker: string;
  oldSeats: OldSeatRow[];
  newSeats: Array<{
    person_id: string;
    din: string;
    name: string;
    designation: string;
    category: string;
    source: string;
    as_of: string;
  }>;
  detectedAt: string;
  /** When true, emit "joined" for new DINs even if the company had no prior seats (PDF additive). */
  emitSeedJoins?: boolean;
}): number {
  if (!opts.oldSeats.length && !opts.emitSeedJoins) return 0;

  const oldByPerson = new Map(opts.oldSeats.map((s) => [s.person_id, s]));
  const newByPerson = new Map(opts.newSeats.map((s) => [s.person_id, s]));
  const insert = opts.db.prepare(
    `
    INSERT INTO board_seat_events (
      ticker, person_id, director_name, din, event_type,
      old_designation, new_designation, old_category, new_category,
      source, as_of, detected_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  );

  let n = 0;
  for (const [personId, oldSeat] of oldByPerson) {
    const next = newByPerson.get(personId);
    if (!next) {
      // Additive PDF pushes must not invent resignations for seats they didn't send.
      if (opts.emitSeedJoins) continue;
      insert.run(
        opts.ticker,
        personId,
        oldSeat.name,
        oldSeat.din,
        "resigned",
        oldSeat.designation,
        null,
        oldSeat.category,
        null,
        null,
        null,
        opts.detectedAt,
      );
      n += 1;
      continue;
    }
    const oldRole = normRole(oldSeat.designation, oldSeat.category || "");
    const newRole = normRole(next.designation, next.category || "");
    if (oldRole !== newRole) {
      insert.run(
        opts.ticker,
        personId,
        next.name,
        next.din || oldSeat.din,
        "role_changed",
        oldSeat.designation,
        next.designation,
        oldSeat.category,
        next.category || null,
        next.source,
        next.as_of || null,
        opts.detectedAt,
      );
      n += 1;
    }
  }

  for (const [personId, next] of newByPerson) {
    if (oldByPerson.has(personId)) continue;
    insert.run(
      opts.ticker,
      personId,
      next.name,
      next.din || null,
      "joined",
      null,
      next.designation,
      null,
      next.category || null,
      next.source,
      next.as_of || null,
      opts.detectedAt,
    );
    n += 1;
  }

  return n;
}

export function saveCompanyBoard(opts: {
  ticker: string;
  name: string;
  seats: BoardSeat[];
  market?: string;
  notes?: string | null;
  replaceSeats?: boolean;
  protectDinBoard?: boolean;
}): SaveBoardResult {
  const tickerKey = safeStr(opts.ticker).toUpperCase();
  if (!tickerKey) throw new Error("ticker required");
  const companyName = safeStr(opts.name);
  if (!companyName) throw new Error("company name required");
  const market = requireMarket(opts.market);

  const cleanSeats: Array<{
    person_id: string;
    din: string;
    name: string;
    designation: string;
    category: string;
    source: string;
    as_of: string;
  }> = [];

  for (const raw of opts.seats) {
    const person = cleanDirectorName(raw.name);
    const designation = safeStr(raw.designation) || "Director";
    const din = isPlaceholderDin(raw.din) ? "" : normDin(raw.din);
    if (!person) throw new Error("Director name required");
    if (isPlaceholderDirectorName(person)) continue;
    if (din && din.length !== 8) {
      throw new Error(`Invalid DIN for ${person}: ${raw.din}`);
    }
    const pid = personIdFor({ din: din || null, name: person });
    const category =
      safeStr(raw.category) || inferCategory(designation);
    cleanSeats.push({
      person_id: pid,
      din,
      name: person,
      designation,
      category,
      source: safeStr(raw.source) || "nse_governance",
      as_of: safeStr(raw.as_of),
    });
  }

  if (!cleanSeats.length) throw new Error("At least one director seat required");

  const newHasDin = cleanSeats.some((s) => s.din);
  const protect = opts.protectDinBoard !== false;
  if (protect && !newHasDin && tickerHasDinBoard(tickerKey)) {
    return {
      ticker: tickerKey,
      seats: 0,
      skipped: true,
      reason: "Kept curated DIN board (scan had no DINs)",
    };
  }

  const now = utcNow();
  const db = getGovernanceWriteDb();
  const replaceSeats = opts.replaceSeats !== false;
  // Always load prior seats for event diffs; DELETE only when replaceSeats.
  const oldSeats = loadOldSeats(db, tickerKey);
  let eventsRecorded = 0;

  const tx = db.transaction(() => {
    db.prepare(
      `
      INSERT INTO companies (
        ticker, market, name, cin, isin, notes,
        sector, industry, sub_sector, updated_at
      )
      VALUES (?, ?, ?, NULL, NULL, ?, NULL, NULL, NULL, ?)
      ON CONFLICT(ticker) DO UPDATE SET
        market=excluded.market,
        name=excluded.name,
        notes=COALESCE(NULLIF(excluded.notes, ''), companies.notes),
        updated_at=excluded.updated_at
      `,
    ).run(tickerKey, market, companyName, safeStr(opts.notes) || null, now);

    eventsRecorded = recordSeatDiffs({
      db,
      ticker: tickerKey,
      oldSeats,
      newSeats: cleanSeats,
      detectedAt: now,
      emitSeedJoins: !replaceSeats,
    });

    if (replaceSeats) {
      db.prepare(`DELETE FROM board_seats WHERE ticker = ?`).run(tickerKey);
    }

    const upsertDir = db.prepare(
      `
      INSERT INTO directors (person_id, din, name, name_key, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(person_id) DO UPDATE SET
        din=COALESCE(NULLIF(excluded.din, ''), directors.din),
        name=CASE
          WHEN lower(excluded.name_key) LIKE 'din %'
            AND lower(directors.name_key) NOT LIKE 'din %'
          THEN directors.name
          ELSE excluded.name
        END,
        name_key=CASE
          WHEN lower(excluded.name_key) LIKE 'din %'
            AND lower(directors.name_key) NOT LIKE 'din %'
          THEN directors.name_key
          ELSE excluded.name_key
        END,
        updated_at=excluded.updated_at
      `,
    );
    const upsertSeat = db.prepare(
      `
      INSERT INTO board_seats (
        ticker, person_id, designation, category, source, as_of, fetched_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ticker, person_id) DO UPDATE SET
        designation=excluded.designation,
        category=excluded.category,
        source=excluded.source,
        as_of=excluded.as_of,
        fetched_at=excluded.fetched_at
      `,
    );

    for (const seat of cleanSeats) {
      upsertDir.run(
        seat.person_id,
        seat.din || null,
        seat.name,
        nameKey(seat.name),
        now,
      );
      upsertSeat.run(
        tickerKey,
        seat.person_id,
        seat.designation,
        seat.category || null,
        seat.source,
        seat.as_of || null,
        now,
      );
    }
  });

  tx();
  // Merge into main .db before any reader heal can quarantine the WAL.
  flushGovernanceWrites(db);
  return {
    ticker: tickerKey,
    seats: cleanSeats.length,
    skipped: false,
    events_recorded: eventsRecorded,
  };
}

export function recordScanAttempt(
  ticker: string,
  status: string,
  detail?: string | null,
): void {
  const key = safeStr(ticker).toUpperCase();
  if (!key) return;
  getGovernanceWriteDb()
    .prepare(
      `
      INSERT INTO scan_log (ticker, status, detail, fetched_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(ticker) DO UPDATE SET
        status=excluded.status,
        detail=excluded.detail,
        fetched_at=excluded.fetched_at
      `,
    )
    .run(key, safeStr(status) || "failed", safeStr(detail) || null, utcNow());
}

export function scannedTickerSet(): Set<string> {
  return withGovWriteRetry(() => {
    const rows = getGovernanceWriteDb()
      .prepare(`SELECT ticker FROM scan_log`)
      .all() as Array<{ ticker: string }>;
    return new Set(rows.map((r) => r.ticker.toUpperCase()).filter(Boolean));
  });
}

export function dinBoardTickerSet(): Set<string> {
  return withGovWriteRetry(() => {
    const rows = getGovernanceWriteDb()
      .prepare(
        `
      SELECT DISTINCT s.ticker
      FROM board_seats s
      JOIN directors d ON d.person_id = s.person_id
      WHERE d.din IS NOT NULL AND TRIM(d.din) != ''
      `,
      )
      .all() as Array<{ ticker: string }>;
    return new Set(rows.map((r) => r.ticker.toUpperCase()));
  });
}

export function loadGovScanLogMap(): Map<
  string,
  { status: string; detail: string | null; fetched_at: string }
> {
  const map = new Map<
    string,
    { status: string; detail: string | null; fetched_at: string }
  >();
  const rows = getGovernanceWriteDb()
    .prepare(`SELECT ticker, status, detail, fetched_at FROM scan_log`)
    .all() as Array<{
    ticker: string;
    status: string;
    detail: string | null;
    fetched_at: string;
  }>;
  for (const r of rows) {
    const key = r.ticker.toUpperCase();
    if (key) map.set(key, r);
  }
  return map;
}

export function applyDinRegistryFill(opts: {
  din: string;
  name: string;
  source: string;
  seats: Array<{
    ticker: string;
    name: string;
    market?: string;
    designation?: string;
    as_of?: string;
  }>;
}): { name_updated: boolean; seats_written: number } {
  const din = normDin(opts.din);
  const person = cleanDirectorName(opts.name);
  if (!din || din.length !== 8) throw new Error("DIN required");
  if (!person || isPlaceholderDirectorName(person)) {
    throw new Error("Real director name required");
  }
  const pid = personIdFor({ din, name: person });
  const now = utcNow();
  const db = getGovernanceWriteDb();
  const source = safeStr(opts.source) || "mca_din_directory";
  let nameUpdated = false;
  let seatsWritten = 0;

  const tx = db.transaction(() => {
    const prior = db
      .prepare(`SELECT name FROM directors WHERE person_id = ?`)
      .get(pid) as { name?: string } | undefined;
    const priorName = safeStr(prior?.name);
    const shouldWriteName =
      !priorName || isPlaceholderDirectorName(priorName);

    db.prepare(
      `
      INSERT INTO directors (person_id, din, name, name_key, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(person_id) DO UPDATE SET
        din=COALESCE(NULLIF(excluded.din, ''), directors.din),
        name=CASE
          WHEN ? = 1 THEN excluded.name
          ELSE directors.name
        END,
        name_key=CASE
          WHEN ? = 1 THEN excluded.name_key
          ELSE directors.name_key
        END,
        updated_at=excluded.updated_at
      `,
    ).run(
      pid,
      din,
      person,
      nameKey(person),
      now,
      shouldWriteName ? 1 : 0,
      shouldWriteName ? 1 : 0,
    );
    nameUpdated = shouldWriteName;

    const upsertCo = db.prepare(
      `
      INSERT INTO companies (
        ticker, market, name, cin, isin, notes,
        sector, industry, sub_sector, updated_at
      )
      VALUES (?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?)
      ON CONFLICT(ticker) DO UPDATE SET
        updated_at=excluded.updated_at
      `,
    );
    const upsertSeat = db.prepare(
      `
      INSERT INTO board_seats (
        ticker, person_id, designation, category, source, as_of, fetched_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ticker, person_id) DO UPDATE SET
        designation=CASE
          WHEN excluded.designation != '' AND excluded.designation != 'Director'
            THEN excluded.designation
          ELSE board_seats.designation
        END,
        source=excluded.source,
        as_of=COALESCE(NULLIF(excluded.as_of, ''), board_seats.as_of),
        fetched_at=excluded.fetched_at
      `,
    );

    for (const raw of opts.seats) {
      const ticker = safeStr(raw.ticker).toUpperCase();
      const coName = safeStr(raw.name);
      if (!ticker || !coName) continue;
      let market: string;
      try {
        market = requireMarket(raw.market);
      } catch {
        continue;
      }
      const designation = safeStr(raw.designation) || "Director";
      upsertCo.run(ticker, market, coName, now);
      upsertSeat.run(
        ticker,
        pid,
        designation,
        inferCategory(designation) || null,
        source,
        safeStr(raw.as_of) || null,
        now,
      );
      seatsWritten += 1;
    }
  });
  tx();
  return { name_updated: nameUpdated, seats_written: seatsWritten };
}

export type ManualBoardSeat = {
  person_id: string;
  din: string | null;
  name: string;
  designation: string;
  category: string | null;
  source: string;
};

export function listCompanyBoardSeats(ticker: string): ManualBoardSeat[] {
  const key = safeStr(ticker).toUpperCase();
  if (!key) return [];
  const rows = getGovernanceWriteDb()
    .prepare(
      `
      SELECT
        s.person_id,
        d.din,
        d.name,
        s.designation,
        s.category,
        s.source
      FROM board_seats s
      JOIN directors d ON d.person_id = s.person_id
      WHERE s.ticker = ?
      ORDER BY d.name COLLATE NOCASE
      `,
    )
    .all(key) as ManualBoardSeat[];
  return rows;
}

function directorNameForDin(din: string): string | null {
  const row = getGovernanceWriteDb()
    .prepare(`SELECT name FROM directors WHERE din = ?`)
    .get(din) as { name?: string } | undefined;
  const name = safeStr(row?.name);
  if (!name || isPlaceholderDirectorName(name)) return null;
  return name;
}

export function addManualDinSeats(opts: {
  ticker: string;
  companyName: string;
  market?: string | null;
  seats: Array<{ din: string; name?: string | null; designation?: string | null }>;
}): SaveBoardResult {
  const payload: BoardSeat[] = [];
  for (const raw of opts.seats) {
    const din = normDin(raw.din);
    if (!din || din.length !== 8) {
      throw new Error(`Invalid DIN: ${raw.din || "(empty)"}`);
    }
    const name =
      safeStr(raw.name) || directorNameForDin(din) || "";
    if (!name || isPlaceholderDirectorName(name)) {
      throw new Error(`Director name required for DIN ${din}`);
    }
    payload.push({
      din,
      name,
      designation: safeStr(raw.designation) || "Director",
      category: inferCategory(safeStr(raw.designation) || "Director"),
      source: "manual",
      as_of: utcNow().slice(0, 10),
    });
  }
  return saveCompanyBoard({
    ticker: opts.ticker,
    name: opts.companyName,
    market: opts.market || undefined,
    seats: payload,
    replaceSeats: false,
    protectDinBoard: false,
  });
}

export function tickerMostSharingDins(dins: string[]): string | null {
  const uniq = [
    ...new Set(dins.map((d) => normDin(d)).filter((d) => d.length === 8)),
  ];
  if (uniq.length < 2) return null;
  if (!fs.existsSync(GOV_PATH)) return null;
  const db = new Database(GOV_PATH, { readonly: true, fileMustExist: true });
  try {
    db.pragma("query_only = ON");
    const ph = uniq.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT UPPER(s.ticker) AS ticker, COUNT(DISTINCT d.din) AS n
         FROM board_seats s
         JOIN directors d ON d.person_id = s.person_id
         WHERE d.din IN (${ph})
         GROUP BY UPPER(s.ticker)
         ORDER BY n DESC`,
      )
      .all(...uniq) as Array<{ ticker: string; n: number }>;
    const top = rows[0];
    if (!top) return null;
    const need = Math.min(3, uniq.length);
    if (top.n < need) return null;
    if (rows[1] && rows[1].n === top.n) return null;
    return top.ticker;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export function personNameTokens(name: string): string[] {
  return nameKey(name).split(" ").filter((t) => t.length >= 2);
}

function namesAlign(source: string, existing: string): boolean {
  const a = personNameTokens(source);
  const b = personNameTokens(existing);
  if (!a.length || !b.length) return false;
  const setA = new Set(a);
  const setB = new Set(b);
  const contained =
    b.every((t) => setA.has(t)) || a.every((t) => setB.has(t));
  if (!contained) return false;
  const lastA = a[a.length - 1];
  const lastB = b[b.length - 1];
  return Boolean(lastA && lastA === lastB);
}

/** Point an existing named seat at a source DIN (does not replace the board). */
export function relinkSeatToSourceDin(opts: {
  ticker: string;
  name: string;
  din: string;
  designation?: string;
  source?: string;
}): { ok: boolean; reason: string } {
  const ticker = safeStr(opts.ticker).toUpperCase();
  const din = normDin(opts.din);
  const sourceName = cleanDirectorName(opts.name);
  if (!ticker || din.length !== 8 || sourceName.length < 5) {
    return { ok: false, reason: "Need ticker, name, and DIN" };
  }
  const seats = listCompanyBoardSeats(ticker);
  const hits = seats.filter((s) => namesAlign(sourceName, s.name));
  if (hits.length !== 1) {
    return {
      ok: false,
      reason:
        hits.length === 0
          ? `No name match on ${ticker}`
          : `Ambiguous name on ${ticker}`,
    };
  }
  const hit = hits[0]!;
  const oldDin = normDin(hit.din || "");
  if (oldDin === din) {
    return { ok: true, reason: `Already ${din} on ${ticker}` };
  }
  const now = utcNow();
  const newPid = personIdFor({ din, name: sourceName });
  const db = getGovernanceWriteDb();
  const tx = db.transaction(() => {
    db.prepare(
      `
      INSERT INTO directors (person_id, din, name, name_key, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(person_id) DO UPDATE SET
        din=COALESCE(NULLIF(excluded.din, ''), directors.din),
        name=CASE
          WHEN length(excluded.name) > length(directors.name) THEN excluded.name
          ELSE directors.name
        END,
        name_key=CASE
          WHEN length(excluded.name) > length(directors.name) THEN excluded.name_key
          ELSE directors.name_key
        END,
        updated_at=excluded.updated_at
      `,
    ).run(newPid, din, sourceName, nameKey(sourceName), now);
    const hasNew = db
      .prepare(`SELECT 1 AS n FROM board_seats WHERE ticker = ? AND person_id = ?`)
      .get(ticker, newPid) as { n?: number } | undefined;
    if (hasNew) {
      db.prepare(`DELETE FROM board_seats WHERE ticker = ? AND person_id = ?`).run(
        ticker,
        hit.person_id,
      );
    } else {
      db.prepare(
        `UPDATE board_seats SET person_id = ?, source = ?, fetched_at = ?
         WHERE ticker = ? AND person_id = ?`,
      ).run(
        newPid,
        safeStr(opts.source) || "din_note",
        now,
        ticker,
        hit.person_id,
      );
    }
    db.prepare(
      `
      DELETE FROM directors
      WHERE person_id = ?
        AND NOT EXISTS (SELECT 1 FROM board_seats s WHERE s.person_id = directors.person_id)
      `,
    ).run(hit.person_id);
  });
  tx();
  return { ok: true, reason: `${ticker} ${hit.name} ${oldDin || "—"} → ${din}` };
}

export function removeBoardSeat(opts: {
  ticker: string;
  personId: string;
}): { ok: true; ticker: string; person_id: string } {
  const ticker = safeStr(opts.ticker).toUpperCase();
  const personId = safeStr(opts.personId);
  if (!ticker || !personId) throw new Error("ticker and personId required");
  const db = getGovernanceWriteDb();
  const info = db
    .prepare(`DELETE FROM board_seats WHERE ticker = ? AND person_id = ?`)
    .run(ticker, personId);
  if (!info.changes) throw new Error("Seat not found");
  return { ok: true, ticker, person_id: personId };
}

