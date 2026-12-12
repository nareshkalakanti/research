/**
 * LLM strategy, step 4: extract signals from each matched prospectus with the local
 * LLM (notes/README-llm.md › Local LLM extraction). Resumable: one JSON per prospectus in
 * data/llm/signals/<rhp_id>.json, redone only when PROMPT_VERSION changes.
 *
 *   npm run llm:extract                 # all matched prospectuses on disk
 *   npm run llm:extract -- --only 63721 # one prospectus (prints the result)
 *   npm run llm:extract -- --reparse    # redo the code checks on saved answers (no LLM)
 *
 * The LLM answers three narrow questions:
 *  1. Where are the rows of the summary financial table? (The model only points at
 *     the lines; code reads the numbers from them and the years from the page.)
 *  2. The promoters' pre-offer holding.
 *  3. The top-10 customer share.
 * Every answer must be found on the page it cites, or it is stored as null.
 * Not extracted: fresh issue vs offer for sale. The cover wording varies too much
 * for code, and the 8B model left the amounts empty in tests.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { askJson, numbers, pickPages, readPages, verifyQuote } from "./llm-rhp-lib";
import type { Matched } from "./llm-ipo-match";

export const PROMPT_VERSION = 3;
/** Fields added later (offer split, operating cash flow): filled into version-3 files without redoing the rest. */
export const EXTRAS_VERSION = 1;
const MODEL = "qwen3:8b-16k";
const DIR = join(process.cwd(), "data", "llm");
const OUT = join(DIR, "signals");

const SYSTEM =
  "You read pages of an Indian IPO Red Herring Prospectus and answer one question. " +
  "Use only the pages given. `page` is the PAGE number where the answer is. " +
  "`quote` is copied exactly, character for character, from that page. " +
  "If the pages do not contain the answer, return found=false and empty values.";

/* ------------------------------------------------------------------ */
/* 1. Summary of restated financial information                        */
/* ------------------------------------------------------------------ */

export const METRICS = ["net_worth", "revenue", "profit_after_tax", "eps_basic", "nav_per_share", "total_borrowings"] as const;
export type Metric = (typeof METRICS)[number];

const FIN_SCHEMA = {
  type: "object",
  properties: {
    found: { type: "boolean" },
    page: { type: "integer" },
    rows: {
      type: "array",
      items: {
        type: "object",
        properties: { metric: { type: "string", enum: [...METRICS] }, quote: { type: "string" } },
        required: ["metric", "quote"],
      },
    },
  },
  required: ["found", "page", "rows"],
};
type FinAnswer = { found: boolean; page: number; rows: Array<{ metric: Metric; quote: string }> };

const FIN_Q =
  "Find the summary table of restated financial information (rows such as Share capital, Net worth, Revenue, Profit after tax, Earnings per share, Net Asset Value per share, Total borrowings). " +
  "For each of net_worth, revenue (revenue from operations if both are shown), profit_after_tax, eps_basic (basic earnings per share), nav_per_share (net asset value per share) and total_borrowings, " +
  "copy that row's whole line from the page into `quote`: the label and every number on the line, exactly as printed.";

/** Words one of which must sit just before the row's numbers on the page. */
const LABEL: Record<Metric, RegExp> = {
  net_worth: /net\s*worth|total\s*equity/i,
  revenue: /revenue|income/i,
  profit_after_tax: /profit|loss/i,
  eps_basic: /earning|eps|basic/i,
  nav_per_share: /asset\s*value|nav/i,
  total_borrowings: /borrowing|debt/i,
};

const CELL = /^\(?-?[\d,]*\d(?:\.\d+)?\)?\*{0,2}$|^[-–—]$|^nil$/i;
/** The run of number cells at the end of a row line: "(1,234.5)" → −1234.5, "-" / "nil" → 0. */
function rowCells(quote: string): number[] {
  const toks = quote.trim().split(/\s+/);
  const out: number[] = [];
  for (let i = toks.length - 1; i >= 0 && CELL.test(toks[i]!); i--) {
    const t = toks[i]!.replace(/\*/g, "");
    if (/^[-–—]$|^nil$/i.test(t)) out.unshift(0);
    else {
      const n = Number(t.replace(/[(),]/g, ""));
      out.unshift(t.startsWith("(") || t.startsWith("-") ? -Math.abs(n) : n);
    }
  }
  return out;
}

/**
 * The row's non-zero cells must appear on the page as consecutive numbers (by
 * size), with the row's label within 120 characters before them; an all-zero row
 * needs a page line with the label and only dashes. Returns where the row starts.
 */
function rowOnPage(label: RegExp, cells: number[], page: string): { at: number } | string {
  const want = cells.filter((v) => v !== 0).map(Math.abs);
  if (!want.length) {
    let at = 0;
    for (const l of page.split("\n")) {
      if (label.test(l) && /[-–—]|nil/i.test(l.replace(label, "")) && !/\d/.test(l.replace(/\(\d\)/g, ""))) return { at };
      at += l.length + 1;
    }
    return "all zero, but no line with the label and only dashes";
  }
  const stream = [...page.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => ({ n: Number(m[0].replace(/,/g, "")), at: m.index! })).filter((f) => f.n !== 0);
  for (let i = 0; i + want.length <= stream.length; i++) {
    if (!want.every((w, k) => stream[i + k]!.n === w)) continue;
    if (label.test(page.slice(Math.max(0, stream[i]!.at - 120), stream[i]!.at))) return { at: stream[i]!.at };
  }
  return "row's numbers are not on the page in this order next to its label";
}

const YEAR = /\b(?:fy\s*'?|fiscal\s*)?(20\d\d)\b|\bfy\s*'?(\d\d)\b/gi;
const STUB = /month|period|quarter|half[ -]?year/i;
const MONTHS = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi;

/**
 * Column years from the page itself: the nearest line above the first row that
 * holds exactly `n` years. Columns for part of a year (three / six / nine months)
 * come first in these tables; the full fiscal years are the trailing run of
 * consecutive years. A leading column is only treated as part-year when the header
 * says so; otherwise the columns must all be consecutive years.
 */
function columnYears(page: string, firstRowAt: number, n: number): Array<number | null> | string {
  const head = page.slice(0, firstRowAt).split("\n");
  for (let i = head.length - 1; i >= Math.max(0, head.length - 15); i--) {
    const ys = [...head[i]!.matchAll(YEAR)].map((m) => (m[1] ? Number(m[1]) : 2000 + Number(m[2])));
    if (ys.length !== n) continue;
    // Months per column ("June 30, … March 31, …") on this line or the one above:
    // March is a full Indian fiscal year, any other month is part of a year.
    for (const line of [head[i]!, head[i - 1] ?? ""]) {
      const ms = [...line.matchAll(MONTHS)].map((m) => m[1]!.toLowerCase().slice(0, 3));
      if (ms.length !== n) continue;
      const cols = ys.map((y, k) => (ms[k] === "mar" ? y : null));
      const full = cols.filter((y): y is number => y != null);
      if (!full.length) return "no March (full-year) columns";
      if (full.some((y, k) => k > 0 && Math.abs(full[k - 1]! - y) !== 1)) return `full-year columns ${full.join(" ")} are not consecutive`;
      return cols;
    }
    // Trailing run of consecutive years, in either direction.
    let start = n - 1;
    const step = n > 1 ? ys[n - 2]! - ys[n - 1]! : 1;
    if (Math.abs(step) !== 1) return `header years ${ys.join(" ")} are not consecutive at the end`;
    while (start > 0 && ys[start - 1]! - ys[start]! === step) start--;
    if (start > 0 && !STUB.test(head.slice(Math.max(0, i - 6), i + 1).join(" "))) return `header years ${ys.join(" ")}: leading columns are not marked as part-year`;
    return ys.map((y, k) => (k >= start ? y : null));
  }
  return wrappedYears(head, n) ?? `no header line with ${n} years above the table`;
}

/** A line of table numbers (two or more decimals), not a header line. */
const DATA_LINE = /\d\.\d+\D+\d[\d,]*\.\d+/;
/** The units line ("(in ₹ million …)", "(₹ in lakhs)") sits just above the header. */
const UNITS_LINE = /\(\s*(?:in\s*)?(?:₹|rs\.?|inr)|in\s*(?:lakhs?|millions?|crores?)\b/i;

/**
 * Fallback for a header wrapped over several lines ("June 30, 2023 June 30, 2022 March 31,
 * March 31, March 31," over "2023 2022 2021"), where no single line holds `n` years and
 * the column order can't be read back. In these summary tables the part-year columns
 * come first (last if the years run oldest first) and the rest are consecutive fiscal
 * years ending with the latest year in the header. Part-year columns are counted from
 * the non-March month names; each fiscal year must appear in the header.
 */
function wrappedYears(head: string[], n: number): Array<number | null> | null {
  const lines: string[] = [];
  // The last piece is the first row's own label, cut where its numbers start.
  for (let i = head.length - 2; i >= Math.max(0, head.length - 12); i--) {
    const l = head[i]!;
    // A units line right above the row ("(₹ in millions)" under the header) is skipped.
    if (UNITS_LINE.test(l) && !lines.length) continue;
    // A sentence above the table ("… the Financial Years 2024, 2023 and 2022:") ends the header.
    const prose = /[.:]\s*$/.test(l);
    if (UNITS_LINE.test(l) || prose || l.split(/\s+/).length > 30) break;
    if (DATA_LINE.test(l)) {
      if (lines.length) break; // a data row above the header: the window has ended
      continue; // rows above the first row the model quoted
    }
    lines.unshift(l);
  }
  const text = lines.join(" ");
  const ys = [...text.matchAll(YEAR)].map((m) => (m[1] ? Number(m[1]) : 2000 + Number(m[2])));
  if (ys.length < 2) return null;
  const stubs = [...text.matchAll(MONTHS)].filter((m) => !/^mar/i.test(m[1]!)).length;
  const k = n - stubs;
  if (k < 2 || (stubs > 0 && !STUB.test(text) && ![...text.matchAll(MONTHS)].some((m) => /^mar/i.test(m[1]!)))) return null;
  const top = Math.max(...ys);
  const full = Array.from({ length: k }, (_, j) => top - j);
  if (!full.every((y) => ys.includes(y))) return null;
  // Oldest first only when the header's years only rise; wrapped headers that mix part-year
  // and full-year lines ("March 31, 2023" above "September 30, 2024 … March 31, 2024") are latest first.
  const asc = ys[0]! < ys[ys.length - 1]! && ys.every((y, i) => i === 0 || y >= ys[i - 1]!);
  const stub = Array<null>(stubs).fill(null);
  return asc ? [...[...full].reverse(), ...stub] : [...stub, ...full];
}

export type Financials = {
  page: number;
  years: number[];
  /** metric → { fiscal year → value } (units as in the table: only ratios are used). */
  values: Partial<Record<Metric, Record<number, number>>>;
  quotes: Partial<Record<Metric, string>>;
  rejected: Partial<Record<Metric, string>>;
  /** The model's own answer, kept for audits. */
  raw: FinAnswer;
  /** Read by code from a summary chapter split over these pages (no model answer). */
  split_pages?: number[];
};

/**
 * Newer prospectuses print the summary as its own chapter ("SUMMARY OF RESTATED FINANCIAL
 * INFORMATION", or "SUMMARY FINANCIAL INFORMATION") split over pages: assets and liabilities
 * on one, profit and loss on the next. The heading page (an upper-case line on its own,
 * so not the contents list) and the next pages that carry table numbers.
 */
const SUMMARY_HEAD = /^\s*SUMMARY\s+(?:OF\s+)?(?:THE\s+)?(?:RESTATED\s+|AUDITED\s+|SELECTED\s+)?(?:CONSOLIDATED\s+|STANDALONE\s+)?FINANCIAL\s+(?:INFORMATION|STATEMENTS?|DATA)\s*$/m;
function summaryChapter(pages: string[]): number[] {
  for (let i = 0; i < Math.min(pages.length, 250); i++) {
    if (!SUMMARY_HEAD.test(pages[i]!)) continue;
    const run: number[] = [];
    for (let p = i; p < Math.min(pages.length, i + 5); p++)
      if (DATA_LINE.test(pages[p]!) && /revenue|profit|equity|borrowing|net\s*worth/i.test(pages[p]!)) run.push(p + 1);
    if (run.length) return run;
  }
  return [];
}

/** Row labels in the split statements, matched on the text before the row's numbers. */
const SPLIT_LABEL: Partial<Record<Metric, RegExp>> = {
  net_worth: /^(?:total\s+equity|net\s*worth|total\s+shareholders?[’']?\s*funds?)$/i,
  revenue: /^revenue\s+from\s+operations?$/i,
  profit_after_tax:
    /^(?:restated\s+)?(?:net\s+)?profit\s*(?:\/\s*\(?loss\)?\s*)?(?:after\s+tax(?:\s+for\s+the\s+(?:year|period)(?:\s*\/\s*(?:year|period))?)?|for\s+the\s+(?:year|period)(?:\s*\/\s*(?:year|period))?)$/i,
};
/** Borrowing lines on the assets and liabilities page (not lease liabilities, not cash flow lines). */
const BORROW_LINE = /^(?:(?:long|short)[-\s]*term\s+|non[-\s]*current\s+|current\s+)?borrowings?$/i;

/** A table line's label (numbering and footnote markers dropped) and its cells. */
function splitRow(line: string): { label: string; cells: number[] } | null {
  if (!DATA_LINE.test(line)) return null;
  const cells = rowCells(line);
  if (cells.length < 2) return null;
  const toks = line.trim().split(/\s+/);
  const label = toks
    .slice(0, toks.length - cells.length)
    .join(" ")
    .replace(/^(?:\(?[a-z0-9]{1,4}[.)]\s*|[-–•]\s*|[IVX]{1,4}\s+(?=[A-Z]))+/i, "")
    // Footnote, sub-total ("(A)") and currency markers after the label.
    .replace(/\s*\(\d+\)\s*$|\s*\([A-Z]{1,2}\)\s*$|\s*\([^)]*=[^)]*\)\s*$|\s*\((?:₹|rs\.?|inr)[^)]*\)\s*$/g, "")
    .replace(/[:*]+$/, "")
    .trim();
  return { label, cells };
}

/**
 * Code reader for the split summary chapter: no model. Net worth = Total equity,
 * revenue from operations, profit after tax (or for the year), basic EPS (the
 * bonus / split adjusted line when there is one), total borrowings (the "Total
 * borrowings" line, else the sum of the long-term and short-term borrowing lines).
 * Each page's columns are read from its own header; pages must agree on the years.
 */
function readSplitSummary(pages: string[], run: number[]): { data: Financials | null; problem: string | null } {
  const raw: FinAnswer = { found: true, page: run[0]!, rows: [] };
  const out: Financials = { page: run[0]!, years: [], values: {}, quotes: {}, rejected: {}, raw };
  // One header per statement: the years above the page's first number line.
  const put = (metric: Metric, cells: number[], quote: string, page: string) => {
    if (out.values[metric]) return;
    const first = page.split("\n").findIndex((l) => DATA_LINE.test(l));
    const headAt = page.split("\n").slice(0, Math.max(0, first)).reduce((t, l) => t + l.length + 1, 0);
    const cols = columnYears(page, headAt, cells.length);
    if (typeof cols === "string") {
      out.rejected[metric] = cols;
      return;
    }
    const years = cols.filter((y): y is number => y != null).sort();
    if (out.years.length && years.join() !== out.years.join()) {
      out.rejected[metric] = `years ${years.join(",")} differ from ${out.years.join(",")}`;
      return;
    }
    out.years = years;
    const byYear: Record<number, number> = {};
    cols.forEach((y, k) => {
      if (y != null) byYear[y] = cells[k]!;
    });
    out.values[metric] = byYear;
    out.quotes[metric] = quote;
    raw.rows.push({ metric, quote });
  };
  for (const p of run) {
    const page = pages[p - 1]!;
    let at = 0;
    const eps: Array<{ cells: number[]; quote: string; at: number; adj: boolean }> = [];
    const borrow: Array<{ cells: number[]; quote: string; at: number }> = [];
    for (const line of page.split("\n")) {
      const r = splitRow(line);
      if (r) {
        const quote = line.trim().replace(/\s+/g, " ");
        for (const [m, re] of Object.entries(SPLIT_LABEL) as Array<[Metric, RegExp]>) if (re.test(r.label)) put(m, r.cells, quote, page);
        if (/^total\s+borrowings?$/i.test(r.label)) put("total_borrowings", r.cells, quote, page);
        else if (BORROW_LINE.test(r.label)) borrow.push({ cells: r.cells, quote, at });
        if (/\bbasic\b/i.test(r.label) && !/diluted/i.test(r.label)) eps.push({ cells: r.cells, quote, at, adj: /adjust|bonus|split/i.test(r.label) });
      }
      at += line.length + 1;
    }
    const e = eps.find((x) => x.adj) ?? eps[0];
    if (e) put("eps_basic", e.cells, e.quote, page);
    if (!out.values.total_borrowings && borrow.length && borrow.every((b) => b.cells.length === borrow[0]!.cells.length)) {
      const sum = borrow[0]!.cells.map((_, k) => Math.round(borrow.reduce((t, b) => t + b.cells[k]!, 0) * 100) / 100);
      put("total_borrowings", sum, `sum of ${borrow.map((b) => b.quote).join(" + ")}`, page);
    }
  }
  if (!Object.keys(out.values).length) return { data: out, problem: "split summary: no row read" };
  return { data: out, problem: null };
}

export async function financials(pages: string[]): Promise<{ data: Financials | null; problem: string | null }> {
  // SEBI's "Summary of the offer document" sits near the front; it is the only
  // table with net worth, borrowings and per-share rows together.
  const picked = pickPages(pages, ["net worth", "earnings per", "net asset value per", "total borrowings", "restated", "summary"], 2, {
    require: [/net\s*worth/, /borrowing/, /per (equity )?share/],
    firstPages: 80,
  });
  if (!picked.length) {
    const run = summaryChapter(pages);
    if (!run.length) return { data: null, problem: "no page with the summary table" };
    const r = readSplitSummary(pages, run);
    if (r.data) r.data.split_pages = run;
    return r;
  }
  const a = await askJson<FinAnswer>(MODEL, SYSTEM, FIN_Q, pages, picked, FIN_SCHEMA);
  if (!a.found || !a.rows?.length) return { data: null, problem: "model found no table" };
  if (!picked.includes(a.page)) return { data: null, problem: `cited page ${a.page} was not given` };
  return readFinancials(a, pages);
}

/** Code's half: check the model's rows on its page and read the numbers and years. No LLM call. */
export function readFinancials(a: FinAnswer, pages: string[]): { data: Financials | null; problem: string | null } {
  const page = pages[a.page - 1]!;
  const out: Financials = { page: a.page, years: [], values: {}, quotes: {}, rejected: {}, raw: a };

  // Rows that are really on the page, with their cells.
  const rows: Array<{ metric: Metric; cells: number[]; at: number; quote: string }> = [];
  for (const r of a.rows) {
    if (!METRICS.includes(r.metric) || out.quotes[r.metric] || rows.some((x) => x.metric === r.metric)) continue;
    let cells = rowCells(r.quote);
    // A footnote marker such as "(1)" right after the label reads as one extra cell.
    if (cells.length >= 3 && new RegExp(String.raw`\(\d\)(?:\s+\S+){${cells.length - 1}}\s*$`).test(r.quote.trim()))
      cells = cells.slice(1);
    if (cells.length < 2) {
      out.rejected[r.metric] = `fewer than 2 numbers at the end of "${r.quote}"`;
      continue;
    }
    const hit = rowOnPage(LABEL[r.metric], cells, page);
    if (typeof hit === "string") out.rejected[r.metric] = hit;
    else rows.push({ metric: r.metric, cells, at: hit.at, quote: r.quote });
  }
  if (!rows.length) return { data: out, problem: "no row found on the page" };
  // The column count most rows agree on.
  const counts = new Map<number, number>();
  for (const r of rows) counts.set(r.cells.length, (counts.get(r.cells.length) ?? 0) + 1);
  const n = [...counts.entries()].sort((x, y) => y[1] - x[1] || y[0] - x[0])[0]![0];
  const firstAt = Math.min(...rows.map((r) => r.at));
  const cols = columnYears(page, firstAt, n);
  if (typeof cols === "string") return { data: out, problem: cols };
  out.years = cols.filter((y): y is number => y != null).sort();
  for (const r of rows) {
    if (r.cells.length !== n) {
      out.rejected[r.metric] = `${r.cells.length} numbers, the table has ${n} columns`;
      continue;
    }
    const byYear: Record<number, number> = {};
    cols.forEach((y, i) => {
      if (y != null) byYear[y] = r.cells[i]!;
    });
    out.values[r.metric] = byYear;
    out.quotes[r.metric] = r.quote;
  }
  return { data: out, problem: null };
}

/* ------------------------------------------------------------------ */
/* 5. Offer for sale share of the issue: code only, no LLM              */
/* ------------------------------------------------------------------ */

export type OfferSplit = {
  /** Offer for sale ÷ (fresh issue + offer for sale), by rupee value at the final issue price. */
  ofs_share: number | null;
  fresh_rs: number | null;
  ofs_rs: number | null;
  quotes: { fresh: string | null; ofs: string | null };
  problem: string | null;
};

const RS_UNIT: Record<string, number> = { thousand: 1e3, lakh: 1e5, lakhs: 1e5, million: 1e6, crore: 1e7, crores: 1e7, billion: 1e9 };
const PLACEHOLDER = String.raw`\[\s*[●•]?\s*\]`;
/** "₹" is sometimes printed as "`" by the PDF's font. */
const RS = String.raw`(?:₹|rs\.?|inr|\x60)`;

/**
 * One part of the offer as stated on the cover / "The Offer" pages: "Fresh Issue of up to
 * 1,23,456 Equity Shares … aggregating up to ₹ 4,000.00 million". Shares, an amount, or
 * both; [●] (not fixed in the RHP) reads as unknown. The same words also size each selling
 * shareholder's part, so the largest share count and the largest amount are the totals.
 */
function offerPart(text: string, kind: RegExp): { shares: number | null; amount: number | null; quote: string } | null {
  // A defined term or the seller may sit between the words and the size: "offer for sale
  // (the “Offer for Sale”) of up to …", "offer for sale by A of up to …".
  const re = new RegExp(kind.source + String.raw`(?:\s*\([^()]{0,40}\))?(?:\s*by\s+[^,()“"]{1,60}?\s+(?=of\s))?\s*(?:of\s*)?(?:up\s*to\s*)?([\d,]*\d|${PLACEHOLDER})\*?\s*equity\s*shares`, "gi");
  let best: { shares: number | null; amount: number | null; quote: string } | null = null;
  for (const m of text.matchAll(re)) {
    const shares = /\d/.test(m[1]!) ? Number(m[1]!.replace(/,/g, "")) : null;
    // The amount follows within the same clause, before the next part is named.
    const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 300).split(/fresh\s*issue|offer\s*for\s*sale(?!\s*[”"])/i)[0]!;
    const a = after.match(new RegExp(String.raw`aggregat\w*\s*(?:up\s*)?(?:to\s*)?${RS}\s*([\d,]*\d(?:\.\d+)?|${PLACEHOLDER})\s*(thousand|lakhs?|million|crores?|billion)`, "i"));
    const amount = a && /\d/.test(a[1]!) ? Number(a[1]!.replace(/,/g, "")) * RS_UNIT[a[2]!.toLowerCase()]! : null;
    if (shares == null && amount == null) continue;
    const quote = (m[0] + (a ? after.slice(0, a.index! + a[0].length) : "")).replace(/\s+/g, " ").trim();
    if (!best) best = { shares, amount, quote };
    else {
      if (shares != null && shares > (best.shares ?? 0)) best = { ...best, shares, quote };
      if (amount != null && amount > (best.amount ?? 0)) best = { ...best, amount, quote };
    }
  }
  return best;
}

/**
 * Offer-for-sale shares named seller by seller in the cover sentence ("an offer for sale of
 * up to 754,417 equity shares … by A, up to 1,234,567 equity shares … by B (“Offer for
 * Sale”)"): their sum. When the first number is already the total of the rest, the first.
 */
function ofsSharesBySeller(text: string): number | null {
  const start = text.search(/an?\s*offer\s*for\s*sale\s*(?:of\s*)?up\s*to\s*[\d,]*\d\s*equity\s*shares/i);
  if (start < 0) return null;
  const rest = text.slice(start, start + 4000);
  const end = rest.search(/[“"]\s*offer\s*for\s*sale\s*[”"]|[“"]\s*offered\s*shares\s*[”"]/i);
  const span = end > 0 ? rest.slice(0, end) : rest.slice(0, 1500);
  const ns = [...span.matchAll(/up\s*to\s*([\d,]*\d)\s*equity\s*shares/gi)].map((m) => Number(m[1]!.replace(/,/g, "")));
  if (!ns.length) return null;
  const tail = ns.slice(1).reduce((a, b) => a + b, 0);
  return ns.length > 1 && Math.abs(ns[0]! - tail) <= ns[0]! * 0.01 ? ns[0]! : ns.reduce((a, b) => a + b, 0);
}

export function offerSplit(pages: string[], issuePrice: number): OfferSplit {
  // "OFFER FOR S ALE": a word split by the PDF's text layer.
  const text = pages.slice(0, 12).join(" ").replace(/\s+/g, " ").replace(/\bS ALE\b/g, "SALE").replace(/\bs ale\b/g, "sale");
  const fresh = offerPart(text, /fresh\s*issue/);
  let ofs = offerPart(text, /offer\s*for\s*sale/);
  const bySeller = ofsSharesBySeller(text);
  if (bySeller != null && bySeller > (ofs?.shares ?? 0) && !ofs?.amount)
    ofs = { shares: bySeller, amount: null, quote: `${ofs?.quote ?? ""} · sellers' shares added: ${bySeller.toLocaleString("en-IN")}`.replace(/^ · /, "") };
  // Pure offer for sale: no fresh issue named with a size. Pure fresh issue: offer for sale not applicable or never named.
  const pureOfs = !fresh && !new RegExp(String.raw`fresh\s*issue\s*(?:of\s*)?(?:up\s*to\s*)?(?:[\d,]*\d|${PLACEHOLDER})`, "i").test(text) && /offer\s*for\s*sale/i.test(text);
  const pureFresh = !ofs && (/offer\s*for\s*sale\s*:?\s*not\s*applicable/i.test(text) || !/offer\s*for\s*sale/i.test(text));
  // The cover sentence decides a pure offer even when the cover table's "Not applicable"
  // cell is scrambled in the text: a fresh issue only names no selling shareholder; an offer
  // for sale only is made "through an offer for sale" with no fresh issue sized.
  const sellers = (text.match(/selling\s*shareholder/gi) ?? []).length;
  const ofsSized = !!(ofs?.shares || ofs?.amount || bySeller);
  const freshSized = !!(fresh?.shares || fresh?.amount);
  const throughOfs = /through\s*an?\s*offer\s*for\s*sale/i.test(text) && !/fresh\s*issue\s*of\s*(?:up\s*to\s*)?(?:[\d,]*\d|\[)/i.test(text);
  if (!freshSized && sellers > 1 && (pureOfs || throughOfs))
    return { ofs_share: 1, fresh_rs: 0, ofs_rs: ofs ? (ofs.amount ?? null) : null, quotes: { fresh: null, ofs: ofs?.quote ?? null }, problem: null };
  if (!ofsSized && !throughOfs && (pureFresh || sellers <= 1))
    return { ofs_share: 0, fresh_rs: fresh ? (fresh.amount ?? null) : null, ofs_rs: 0, quotes: { fresh: fresh?.quote ?? null, ofs: null }, problem: null };
  const rs = (p: typeof fresh) => (p ? (p.amount ?? (p.shares != null && issuePrice > 0 ? p.shares * issuePrice : null)) : null);
  const fresh_rs = pureOfs ? 0 : rs(fresh);
  const ofs_rs = pureFresh ? 0 : rs(ofs);
  const quotes = { fresh: fresh?.quote ?? null, ofs: ofs?.quote ?? null };
  if (fresh_rs == null || ofs_rs == null || fresh_rs + ofs_rs <= 0)
    return { ofs_share: null, fresh_rs, ofs_rs, quotes, problem: `could not size the ${fresh_rs == null ? "fresh issue" : "offer for sale"}` };
  return { ofs_share: ofs_rs / (fresh_rs + ofs_rs), fresh_rs, ofs_rs, quotes, problem: null };
}

/* ------------------------------------------------------------------ */
/* 4. Operating cash flow: one row, years from the page                 */
/* ------------------------------------------------------------------ */

const OCF_SCHEMA = {
  type: "object",
  properties: { found: { type: "boolean" }, page: { type: "integer" }, quote: { type: "string" } },
  required: ["found", "page", "quote"],
};
type OcfAnswer = { found: boolean; page: number; quote: string };
const OCF_Q =
  "Find the row for net cash from (or used in) operating activities in a table of cash flows by year (a summary of cash flows, or the restated cash flow statement). " +
  "Copy that row's whole line from the page into `quote`: the label and every number on the line, exactly as printed.";
/** "Net cash from operating activities" / "Net cash generated from operations" (not the pre-tax "cash generated from operations"). */
const OCF_LABEL = /operating\s*activit|net\s*cash[^.\d]{0,40}(?:operations|operating)/i;

/**
 * Pages with all three "net cash … activities" lines, closest together first: a short
 * summary table beats the full statement, whose lines are pages apart.
 */
function cashPages(pages: string[]): number[] {
  const net = (k: string) => new RegExp(String.raw`net cash[^.]{0,60}${k} activit`);
  return pages
    .map((p, i) => {
      const t = p.toLowerCase().replace(/\s+/g, " ");
      const at = ["operating", "investing", "financing"].map((k) => t.search(net(k)));
      return { page: i + 1, span: at.some((x) => x < 0) ? Infinity : Math.max(...at) - Math.min(...at) };
    })
    .filter((x) => x.span < Infinity)
    .sort((x, y) => x.span - y.span)
    .map((x) => x.page);
}

export type CashFlow = {
  /** fiscal year → net cash from operating activities (units as in that table). */
  values: Record<number, number> | null;
  page: number | null;
  quote: string | null;
  problem: string | null;
  raw: OcfAnswer | null;
};
const noCf = (problem: string, raw: OcfAnswer | null = null): CashFlow => ({ values: null, page: raw?.page ?? null, quote: raw?.quote ?? null, problem, raw });

export async function operatingCashFlow(pages: string[]): Promise<CashFlow> {
  // A page with all three "net cash … activities" lines: a cash flow summary (MD&A or the
  // offer summary), whose column years sit on the same page.
  // Ranked by how close together the three lines are: a short summary table beats the
  // full statement, whose lines are pages apart.
  const net = (k: string) => new RegExp(String.raw`net cash[^.]{0,60}${k} activit`);
  const ranked = pages
    .map((p, i) => {
      const t = p.toLowerCase().replace(/\s+/g, " ");
      const at = ["operating", "investing", "financing"].map((k) => t.search(net(k)));
      return { page: i + 1, span: at.some((x) => x < 0) ? Infinity : Math.max(...at) - Math.min(...at) };
    })
    .filter((x) => x.span < Infinity)
    .sort((x, y) => x.span - y.span)
    .map((x) => [x.page]);
  // One page at a time, the closest first; the next only when the row can't be read.
  const tries = ranked.length
    ? ranked.slice(0, 2)
    : [pickPages(pages, ["operating activities", "net cash", "cash flow"], 2, { require: [/operating activit/, /investing activit/, /financing activit/] })];
  let last = noCf("no page with a cash flow table");
  for (const picked of tries) {
    if (!picked.length) continue;
    const a = await askJson<OcfAnswer>(MODEL, SYSTEM, OCF_Q, pages, picked, OCF_SCHEMA);
    if (!a.found || !a.quote) last = noCf("model found no row", a);
    else if (!picked.includes(a.page)) last = noCf(`cited page ${a.page} was not given`, a);
    else last = readCashFlow(a, pages);
    if (last.values) return last;
  }
  return last;
}

/**
 * Code's half for the cash flow row: on the page, by its label, years from the header.
 * When the model's quote can't be read (a sentence from the text, a line cut short), the
 * row is looked up by code on the cited page, the next, then the cash flow table pages:
 * the first table line whose label is net cash from operating activities.
 */
export function readCashFlow(a: OcfAnswer, pages: string[]): CashFlow {
  const first = readCashFlowQuote(a, pages);
  if (first.values) return first;
  // The cited page and the ones either side, then the cash flow table pages.
  const scan = [...new Set([a.page, a.page + 1, a.page - 1, ...cashPages(pages).slice(0, 6)])].filter((p) => p > 0);
  for (const p of scan) {
    for (const line of (pages[p - 1] ?? "").split("\n")) {
      const r = splitRow(line);
      if (!r || !OCF_LABEL.test(r.label) || !/net/i.test(r.label) || /before|adjust|investing|financing/i.test(r.label)) continue;
      const got = readCashFlowQuote({ found: true, page: p, quote: line.trim().replace(/\s+/g, " ") }, pages);
      if (got.values) return { ...got, raw: a, problem: null };
    }
  }
  return first;
}

function readCashFlowQuote(a: OcfAnswer, pages: string[]): CashFlow {
  const page = pages[a.page - 1];
  if (!page) return noCf(`no page ${a.page}`, a);
  if (!OCF_LABEL.test(a.quote)) return noCf(`row is not operating activities: "${a.quote}"`, a);
  let cells = rowCells(a.quote);
  if (cells.length >= 3 && new RegExp(String.raw`\(\d\)(?:\s+\S+){${cells.length - 1}}\s*$`).test(a.quote.trim())) cells = cells.slice(1);
  if (cells.length < 2) return noCf(`fewer than 2 numbers at the end of "${a.quote}"`, a);
  const hit = rowOnPage(OCF_LABEL, cells, page);
  if (typeof hit === "string") return noCf(hit, a);
  let cols = columnYears(page, hit.at, cells.length);
  // A full statement has its column years at the top of the page, or of the page before
  // when it runs over two pages.
  // The header block: the lines above the page's first row of numbers.
  const top = (p: string) => {
    const ls = p.split("\n");
    const i = ls.findIndex((l) => DATA_LINE.test(l));
    return i > 0 ? `${ls.slice(0, i).join("\n")}\n` : "";
  };
  for (const p of [top(page), top(pages[a.page - 2] ?? "")]) {
    if (typeof cols !== "string") break;
    if (!p) continue;
    const c = columnYears(p, p.length, cells.length);
    if (typeof c !== "string") cols = c;
  }
  if (typeof cols === "string") return noCf(cols, a);
  const values: Record<number, number> = {};
  cols.forEach((y, i) => {
    if (y != null) values[y] = cells[i]!;
  });
  return { values, page: a.page, quote: a.quote, problem: null, raw: a };
}

/* ------------------------------------------------------------------ */
/* 2 and 3: one percentage each                                         */
/* ------------------------------------------------------------------ */

const ONE_SCHEMA = {
  type: "object",
  properties: { found: { type: "boolean" }, value: { type: "string" }, period: { type: "string" }, page: { type: "integer" }, quote: { type: "string" } },
  required: ["found", "value", "period", "page", "quote"],
};
type One = { found: boolean; value: string; period: string; page: number; quote: string };
export type Percent = { value: number | null; period: string | null; page: number | null; quote: string | null; problem: string | null };

const none = (problem: string): Percent => ({ value: null, period: null, page: null, quote: null, problem });

async function onePercent(pages: string[], q: string, keywords: string[], mustSay: RegExp, max = 3): Promise<Percent> {
  const picked = pickPages(pages, keywords, max);
  if (!picked.length) return none("no page matched the keywords");
  const a = await askJson<One>(MODEL, SYSTEM + " `value` is the number only, exactly as written.", q, pages, picked, ONE_SCHEMA);
  if (!a.found) return none("model found no answer");
  const problem = verifyQuote(a.value, a.page, a.quote, pages, picked);
  if (problem) return none(problem);
  if (!mustSay.test(a.quote)) return none(`quote does not say ${mustSay.source}: "${a.quote}"`);
  const v = numbers(a.value)[0];
  if (v == null || v <= 0 || v > 100) return none(`not a percentage: ${a.value}`);
  return { value: v, period: a.period || null, page: a.page, quote: a.quote, problem: null };
}

const PROMOTER_Q =
  "What percentage of the pre-Offer equity share capital do the Promoters hold in total (the Promoters only, or the Promoters and Promoter Group if only that total is given)? `value` is the percentage only.";
const CUSTOMER_Q =
  "What share of revenue from operations came from the company's top 10 customers in the latest full fiscal year shown? `value` is that one percentage only; `period` is the fiscal year.";

/* ------------------------------------------------------------------ */

export type Signals = {
  rhp_id: string;
  ticker: string;
  version: number;
  pages: number;
  seconds: number;
  financials: Financials | null;
  financials_problem: string | null;
  promoter_pre: Percent;
  top10_customers: Percent;
  extras_version?: number;
  offer?: OfferSplit;
  operating_cf?: CashFlow;
};

/** The later fields: the offer split (code only) and operating cash flow (one LLM question). */
export async function extras(m: Matched, pages: string[]): Promise<Pick<Signals, "extras_version" | "offer" | "operating_cf">> {
  let operating_cf: CashFlow;
  try {
    operating_cf = await operatingCashFlow(pages);
  } catch (e) {
    operating_cf = noCf(e instanceof Error ? e.message : String(e));
  }
  return { extras_version: EXTRAS_VERSION, offer: offerSplit(pages, m.issue_price), operating_cf };
}

const extrasLog = (s: Signals) =>
  `OFS ${s.offer?.ofs_share != null ? `${Math.round(s.offer.ofs_share * 100)}%` : `— (${s.offer?.problem})`} · OCF ${
    s.operating_cf?.values ? Object.keys(s.operating_cf.values).join(",") : `— (${s.operating_cf?.problem})`
  }`;

async function extract(m: Matched, pdf: string): Promise<Signals> {
  const t0 = Date.now();
  const pages = readPages(pdf);
  let fin: Awaited<ReturnType<typeof financials>>;
  try {
    fin = await financials(pages);
  } catch (e) {
    fin = { data: null, problem: e instanceof Error ? e.message : String(e) };
  }
  const safe = async (f: () => Promise<Percent>) => {
    try {
      return await f();
    } catch (e) {
      return none(e instanceof Error ? e.message : String(e));
    }
  };
  const promoter_pre = await safe(() => onePercent(pages, PROMOTER_Q, ["pre-offer", "promoter", "% of the pre-offer", "shareholding of our promoter"], /promoter/i));
  // Not disclosed by most consumer-facing companies: no matching page is normal.
  const top10_customers = await safe(() =>
    onePercent(pages, CUSTOMER_Q, ["top 10 customers", "top ten customers", "top 10 clients", "top ten clients"], /customer|client/i),
  );
  return {
    rhp_id: m.rhp_id,
    ticker: m.ticker,
    version: PROMPT_VERSION,
    pages: pages.length,
    seconds: Math.round((Date.now() - t0) / 1000),
    financials: fin.data,
    financials_problem: fin.problem,
    promoter_pre,
    top10_customers,
    ...(await extras(m, pages)),
  };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (process.argv.includes("--reparse")) return reparse();
  if (process.argv.includes("--refin")) return refin();
  const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
  const matched = JSON.parse(readFileSync(join(DIR, "matched.json"), "utf8")) as Matched[];
  // Newest first: the candidates (listed 6–18 months ago) are ready soonest.
  const todo = matched.filter((m) => !only || m.rhp_id === only).sort((a, b) => b.listing_date.localeCompare(a.listing_date));
  let done = 0;
  let skipped = 0;
  for (const m of todo) {
    const pdf = join(DIR, "rhp", `${m.rhp_id}.pdf`);
    const file = join(OUT, `${m.rhp_id}.json`);
    if (!existsSync(pdf)) {
      skipped++;
      continue;
    }
    if (!only && existsSync(file)) {
      const old = JSON.parse(readFileSync(file, "utf8")) as Signals;
      if (old.version === PROMPT_VERSION) {
        if (old.extras_version === EXTRAS_VERSION) continue;
        // Read before: add only the later fields.
        const t0 = Date.now();
        const s = { ...old, ...(await extras(m, readPages(pdf))) };
        writeFileSync(file, JSON.stringify(s, null, 1));
        done++;
        console.log(`${m.listing_date} ${m.ticker}: +extras ${Math.round((Date.now() - t0) / 1000)}s · ${extrasLog(s)}`);
        continue;
      }
    }
    const s = await extract(m, pdf);
    writeFileSync(file, JSON.stringify(s, null, 1));
    done++;
    const f = s.financials;
    console.log(
      `${m.listing_date} ${m.ticker}: ${s.seconds}s · fin ${Object.keys(f?.values ?? {}).length}/6${f?.years.length ? ` FY ${f.years.join(",")}` : ""}${s.financials_problem ? ` (${s.financials_problem})` : ""} · promoter ${s.promoter_pre.value ?? "—"} · top10 ${s.top10_customers.value ?? "—"} · ${extrasLog(s)}`,
    );
    if (only) console.log(JSON.stringify(s, null, 1));
  }
  console.log(`extracted ${done}; ${skipped} not downloaded yet`);
}

/**
 * `--reparse`: rerun only the code checks (rows on the page, column years) on the
 * model's saved answers, for files whose financials failed after the model answered.
 * No LLM call, so a parser fix reaches old files in seconds.
 */
function reparse() {
  const n = { fin_changed: 0, fin_fixed: 0, fin_lost: 0, ocf_changed: 0, offer_changed: 0, files: 0 };
  const matched = new Map((JSON.parse(readFileSync(join(DIR, "matched.json"), "utf8")) as Matched[]).map((m) => [m.rhp_id, m]));
  const same = (x: unknown, y: unknown) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
  for (const f of readdirSync(OUT).filter((x) => x.endsWith(".json"))) {
    const file = join(OUT, f);
    const old = JSON.parse(readFileSync(file, "utf8")) as Signals;
    const pdf = join(DIR, "rhp", `${old.rhp_id}.pdf`);
    if (!existsSync(pdf)) continue;
    const pages = readPages(pdf);
    let s = old;
    const notes: string[] = [];
    // Code-only parts of the later fields: offer split, and the cash flow row's checks.
    const m = matched.get(s.rhp_id);
    if (s.extras_version === EXTRAS_VERSION && m) {
      const offer = offerSplit(pages, m.issue_price);
      const ocf = s.operating_cf?.raw?.found ? readCashFlow(s.operating_cf.raw, pages) : s.operating_cf;
      if (!same(offer.ofs_share, s.offer?.ofs_share)) {
        n.offer_changed++;
        notes.push(`OFS ${s.offer?.ofs_share == null ? "—" : Math.round(s.offer.ofs_share * 100) + "%"} → ${offer.ofs_share == null ? "—" : Math.round(offer.ofs_share * 100) + "%"}`);
      }
      if (!same(ocf?.values, s.operating_cf?.values)) {
        n.ocf_changed++;
        notes.push(`OCF ${s.operating_cf?.values ? "changed" : "read"}${ocf?.values ? "" : ` → none (${ocf?.problem})`}`);
      }
      s = { ...s, offer, operating_cf: ocf };
    }
    // Financials: every saved answer is re-checked (a parser fix can change years or values).
    const a = s.financials?.raw;
    if (a?.found && a.rows?.length) {
      const sp = s.financials?.split_pages;
      const r = sp?.length ? readSplitSummary(pages, sp) : readFinancials(a, pages);
      if (sp?.length && r.data) r.data.split_pages = sp;
      const before = s.financials_problem ? null : s.financials?.values;
      const after = r.problem ? null : r.data?.values;
      if (!same(before, after)) {
        if (!before) n.fin_fixed++;
        else if (!after) n.fin_lost++;
        else n.fin_changed++;
        notes.push(`fin ${!before ? "read" : !after ? `lost (${r.problem})` : "changed"}`);
      }
      s = { ...s, financials: r.data, financials_problem: r.problem };
    }
    if (notes.length) {
      writeFileSync(file, JSON.stringify(s, null, 1));
      n.files++;
      console.log(`${s.ticker}: ${notes.join(" · ")}`);
    }
  }
  console.log(`reparsed: ${JSON.stringify(n)}`);
}

/**
 * `--refin`: ask the model again for the financials only, in files where no summary page
 * was found (the split-chapter fallback came later). Other fields stay as they are.
 */
async function refin() {
  let fixed = 0;
  let still = 0;
  for (const f of readdirSync(OUT).filter((x) => x.endsWith(".json"))) {
    const file = join(OUT, f);
    const s = JSON.parse(readFileSync(file, "utf8")) as Signals;
    if (s.financials_problem !== "no page with the summary table") continue;
    const pdf = join(DIR, "rhp", `${s.rhp_id}.pdf`);
    if (!existsSync(pdf)) continue;
    const t0 = Date.now();
    const r = await financials(readPages(pdf));
    const got = Object.keys(r.data?.values ?? {}).length;
    if (r.problem === "no page with the summary table") {
      still++;
      console.log(`${s.ticker}: still no summary page`);
      continue;
    }
    writeFileSync(file, JSON.stringify({ ...s, financials: r.data, financials_problem: r.problem }, null, 1));
    if (got) fixed++;
    else still++;
    console.log(
      `${s.ticker}: ${Math.round((Date.now() - t0) / 1000)}s · fin ${got}/6${r.data?.years.length ? ` FY ${r.data.years.join(",")}` : ""}${r.problem ? ` (${r.problem})` : ""}`,
    );
  }
  console.log(`refin: ${fixed} fixed, ${still} still failing`);
}

if (process.argv[1]?.endsWith("llm-rhp-extract.ts")) void main();
