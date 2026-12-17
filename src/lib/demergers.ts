/**
 * Demergers page store (data/demergers.db): Screener announcements that mention a demerger,
 * kept as fetched. Each one is sorted into a stage when the page is read (so rule changes
 * apply to saved data without refetching), then every company gets its latest demerger:
 * Board approval → NCLT approval → Record date → Listing.
 * Written only by the running app (API route), never by side scripts.
 */
import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "demergers.db");

export type DemergerAnn = {
  url: string;
  slug: string;
  name: string;
  title: string;
  text: string;
  /** YYYY-MM-DD (announcement date). */
  date: string;
};

/** The demerger flow: scheme (board) → shareholders' and creditors' approval → NCLT → record date → listing. */
export type DemergerStage = "board" | "holders" | "creditors" | "nclt" | "record" | "listing";
export const DEMERGER_STAGES: DemergerStage[] = ["board", "holders", "creditors", "nclt", "record", "listing"];

/** date: the step's date (for the record date, the record date itself when the filing gives it); filed: the filing day. */
export type DemergerStep = { date: string; filed: string; url: string; title: string } | null;

export type DemergerRow = {
  slug: string;
  name: string;
  board: DemergerStep;
  /** Equity shareholders approve the scheme (NCLT-convened meeting / postal ballot result). */
  holders: DemergerStep;
  /** Creditors approve the scheme (NCLT-convened meeting result). */
  creditors: DemergerStep;
  nclt: DemergerStep;
  record: DemergerStep;
  listing: DemergerStep;
  /** Newest announcement of any kind for this company (YYYY-MM-DD). */
  last: string;
};

function openDb(): Database.Database {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS demerger_ann (
      url TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      date TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS demerger_ann_slug ON demerger_ann (slug, date);
    CREATE TABLE IF NOT EXISTS demerger_meta (k TEXT PRIMARY KEY, v TEXT);
  `);
  return db;
}

function withDb<T>(fn: (db: Database.Database) => T): T {
  const db = openDb();
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Save fetched announcements; returns how many were new. */
export function saveDemergerAnns(list: DemergerAnn[]): number {
  if (!list.length) return 0;
  return withDb((db) => {
    const ins = db.prepare(
      "INSERT OR IGNORE INTO demerger_ann (url, slug, name, title, text, date) VALUES (@url, @slug, @name, @title, @text, @date)",
    );
    let n = 0;
    db.transaction(() => {
      for (const a of list) n += ins.run(a).changes;
    })();
    return n;
  });
}

/** Newest filing date a Screener search has been read up to (each search keeps its own), or null. */
export function demergerQueryMark(query: string): string | null {
  return withDb(
    (db) => (db.prepare("SELECT v FROM demerger_meta WHERE k = ?").get(`q:${query}`) as { v: string } | undefined)?.v ?? null,
  );
}

export function setDemergerQueryMark(query: string, date: string): void {
  withDb((db) => db.prepare("INSERT OR REPLACE INTO demerger_meta (k, v) VALUES (?, ?)").run(`q:${query}`, date));
}

export function demergerAnnCount(): number {
  return withDb((db) => (db.prepare("SELECT COUNT(*) AS n FROM demerger_ann").get() as { n: number }).n);
}

/** A plan to list later, not a listing ("listing planned", "to list", "seek listing" …). */
const LISTING_PLANNED =
  /\bto (be )?list|listing (is )?(planned|targeted|pending|proposed|expected)|seek(ing)? listing|apply(ing)? for listing|for (separate |the )?listing|propos|plann|denies|delay|\bipo\b/i;

/** A meeting's result (not its notice): outcome, scrutinizer's report, voting results, "approved". */
const MEETING_RESULT =
  /outcome of (the )?(court|nclt|tribunal|hon'?ble nclt)[- ]*convened meeting|scrutini[sz]er["'’]*s?["'’]* report|voting results|requisite majority|outcome of (the )?egm|(share ?holders|members|creditors)[^.;|]{0,30}(approved|passed)/i;
const MEETING_NOT_RESULT =
  /\bnotice\b|to be held|will be held|proposed to be held|to be convened|presentation|pending|discussed|\bdividend|reappoint/i;

/** Which approval meetings a filing reports the result of: equity shareholders, creditors, or both. */
export function demergerMeetings(title: string, text: string): Array<"holders" | "creditors"> {
  const t = `${title} ${text}`.replace(/\s+/g, " ");
  if (!/de-?merg|scheme of arrangement|scheme/i.test(t)) return [];
  if (!MEETING_RESULT.test(t) || MEETING_NOT_RESULT.test(t)) return [];
  const out: Array<"holders" | "creditors"> = [];
  // "Shareholder Meeting / Postal Ballot" is the exchange's category name, also used for creditors' results.
  const category = /shareholder meeting \/ postal ballot/i.test(t);
  const rest = t.replace(/shareholder meeting \/ postal ballot-?/gi, " ");
  const creditors = /creditors?|\b(un)?secured c\b/i.test(rest);
  if (/equity shar|share ?holders?|members|\begm\b|general meeting|postal ballot/i.test(rest) || (category && !creditors)) out.push("holders");
  if (creditors) out.push("creditors");
  return out;
}

/**
 * Which step of a demerger one announcement is (title + Screener's snippet), or null.
 * Checked from the last step back, so a record-date filing that also mentions the NCLT
 * order counts as the record date.
 */
export function demergerStage(title: string, text: string): DemergerStage | null {
  const t = `${title} ${text}`.replace(/\s+/g, " ");
  if (!/de-?merg/i.test(t)) return null;
  if (
    /listing (and|&) trading approval|received listing approvals?|trading approval|commencement of trading|admitted (to|for) (dealings|trading)|listed and admitted|\blists on\b|debuts? on|consequent listing|got listed|\blisted (on|with|post|after|\d|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d)|listing of (the )?(equity )?shares [^.;|]{0,80}(with|on) (the )?(bse|nse|stock exchanges)/i.test(
      t,
    ) &&
    !LISTING_PLANNED.test(t)
  )
    return "listing";
  if (/record date/i.test(t) && !/dividend/i.test(t)) return "record";
  if (
    /(nclt|tribunal)[^.;|]{0,80}(sanction|approv)|sanction(ed|ing)[^.;|]{0,80}(nclt|tribunal|scheme|demerger)|certified (true )?copy of [^.;|]{0,30}order|approv\w*[^.;|]{0,80}by (the )?(hon'?ble )?(nclt|national company law tribunal)/i.test(
      t,
    ) &&
    !/convened|convening|convene|meetings? of (the )?(equity )?(share|stake)holders|\bnotice\b|to be held|directions|application|admitted|observation letter|no adverse|no objection/i.test(t)
  )
    return "nclt";
  if (
    /board[^.;]{0,60}(approv|consider)[^.;]{0,80}de-?merg|(approv|consider)[^.;]{0,40}scheme of (arrangement|demerger)|in-principle[^.;]{0,30}de-?merg|board meeting outcome for scheme of arrangement|board meeting outcome[^|]{0,200}(approv|consider)[^|.;]{0,120}(scheme|de-?merg)|board meeting outcome[^|]{0,200}scheme of arrangement[^|]{0,80}approv/i.test(
      t,
    ) &&
    !/post-?\s*de-?merg|after (the )?de-?merg|pursuant to (the )?de-?merg|\bnotice\b|requisite approval|convened/i.test(t)
  )
    return "board";
  return null;
}

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** Every date written in a piece of text, as YYYY-MM-DD (d-m-y numbers; "7 Sept 2026"; "April 7, 2025"). */
function datesIn(t: string): string[] {
  const out: string[] = [];
  const add = (y: string, m: string | undefined, d: string) => {
    const yy = y.length === 2 ? `20${y}` : y;
    const dd = Number(d);
    if (!m || !(dd >= 1 && dd <= 31) || !/^20\d\d$/.test(yy)) return;
    out.push(`${yy}-${m}-${String(dd).padStart(2, "0")}`);
  };
  for (const m of t.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/g)) {
    const mm = Number(m[2]);
    if (mm >= 1 && mm <= 12) add(m[3]!, String(mm).padStart(2, "0"), m[1]!);
  }
  for (const m of t.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3})[a-z]*\.?,?[\s-]+(\d{4})\b/gi))
    add(m[3]!, MONTHS[m[2]!.toLowerCase()], m[1]!);
  for (const m of t.matchAll(/\b([a-z]{3})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})\b/gi))
    add(m[3]!, MONTHS[m[1]!.toLowerCase()], m[2]!);
  return out;
}

/**
 * The record date itself when the filing states it (a date from the filing day up to 90 days
 * after, written near "record date"); otherwise null and the filing date is shown.
 */
export function recordDateIn(title: string, text: string, filed: string): string | null {
  const t = `${title} ${text}`.replace(/\s+/g, " ");
  const latest = new Date(Date.parse(filed) + 90 * 86_400_000).toISOString().slice(0, 10);
  for (const m of t.matchAll(/record date/gi)) {
    const near = t.slice(Math.max(0, m.index! - 60), m.index! + 90);
    const hit = datesIn(near).find((d) => d >= filed && d <= latest);
    if (hit) return hit;
  }
  return null;
}

/** Every company with at least one demerger step, newest activity first. */
export function listDemergers(): DemergerRow[] {
  const anns = withDb(
    (db) => db.prepare("SELECT url, slug, name, title, text, date FROM demerger_ann ORDER BY date").all() as DemergerAnn[],
  );
  const by = new Map<string, DemergerAnn[]>();
  for (const a of anns) by.set(a.slug, [...(by.get(a.slug) ?? []), a]);

  const rows: DemergerRow[] = [];
  for (const [slug, list] of by) {
    const steps = list.flatMap((a) => {
      const meet = demergerMeetings(a.title, a.text);
      if (meet.length) return meet.map((stage) => ({ a, stage: stage as DemergerStage }));
      const stage = demergerStage(a.title, a.text);
      return stage ? [{ a, stage }] : [];
    });
    if (!steps.length) continue;
    const step = (a: DemergerAnn): DemergerStep => ({ date: a.date, filed: a.date, url: a.url, title: a.title });
    // Latest board approval starts the current demerger; later steps are the first of each after it.
    const boards = steps.filter((x) => x.stage === "board");
    const board = boards.length ? boards[boards.length - 1]!.a : null;
    const from = board?.date ?? "";
    const firstAfter = (stage: DemergerStage, after: string) =>
      steps.find((x) => x.stage === stage && x.a.date >= after)?.a ?? null;
    const holders = firstAfter("holders", from);
    const creditors = firstAfter("creditors", from);
    // The NCLT sanctions the scheme after the shareholders' and creditors' votes.
    const voted = [from, holders?.date ?? "", creditors?.date ?? ""].reduce((a, b) => (b > a ? b : a), "");
    const nclt = firstAfter("nclt", voted);
    const record = firstAfter("record", nclt?.date ?? from);
    const listing = firstAfter("listing", record?.date ?? nclt?.date ?? from);
    if (!board && !holders && !creditors && !nclt && !record && !listing) continue;
    rows.push({
      slug,
      name: list[list.length - 1]!.name || slug,
      board: board ? step(board) : null,
      holders: holders ? step(holders) : null,
      creditors: creditors ? step(creditors) : null,
      nclt: nclt ? step(nclt) : null,
      record: record
        ? { ...step(record)!, date: recordDateIn(record.title, record.text, record.date) ?? record.date }
        : null,
      listing: listing ? step(listing) : null,
      last: list[list.length - 1]!.date,
    });
  }
  rows.sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : a.name.localeCompare(b.name)));
  return rows;
}
