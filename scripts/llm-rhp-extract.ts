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
function rowOnPage(metric: Metric, cells: number[], page: string): { at: number } | string {
  const want = cells.filter((v) => v !== 0).map(Math.abs);
  if (!want.length) {
    let at = 0;
    for (const l of page.split("\n")) {
      if (LABEL[metric].test(l) && /[-–—]|nil/i.test(l.replace(LABEL[metric], "")) && !/\d/.test(l.replace(/\(\d\)/g, ""))) return { at };
      at += l.length + 1;
    }
    return "all zero, but no line with the label and only dashes";
  }
  const stream = [...page.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => ({ n: Number(m[0].replace(/,/g, "")), at: m.index! })).filter((f) => f.n !== 0);
  for (let i = 0; i + want.length <= stream.length; i++) {
    if (!want.every((w, k) => stream[i + k]!.n === w)) continue;
    if (LABEL[metric].test(page.slice(Math.max(0, stream[i]!.at - 120), stream[i]!.at))) return { at: stream[i]!.at };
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
    if (UNITS_LINE.test(l) || /\.\s*$/.test(l) || l.split(/\s+/).length > 30) break;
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
  // Oldest first when the latest fiscal year is first seen after the one before it.
  const asc = ys.indexOf(top) > ys.indexOf(top - 1);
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
};

async function financials(pages: string[]): Promise<{ data: Financials | null; problem: string | null }> {
  // SEBI's "Summary of the offer document" sits near the front; it is the only
  // table with net worth, borrowings and per-share rows together.
  const picked = pickPages(pages, ["net worth", "earnings per", "net asset value per", "total borrowings", "restated", "summary"], 2, {
    require: [/net\s*worth/, /borrowing/, /per (equity )?share/],
    firstPages: 80,
  });
  if (!picked.length) return { data: null, problem: "no page with the summary table" };
  const a = await askJson<FinAnswer>(MODEL, SYSTEM, FIN_Q, pages, picked, FIN_SCHEMA);
  if (!a.found || !a.rows?.length) return { data: null, problem: "model found no table" };
  if (!picked.includes(a.page)) return { data: null, problem: `cited page ${a.page} was not given` };
  return readFinancials(a, pages);
}

/** Code's half: check the model's rows on its page and read the numbers and years. No LLM call. */
function readFinancials(a: FinAnswer, pages: string[]): { data: Financials | null; problem: string | null } {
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
    const hit = rowOnPage(r.metric, cells, page);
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
};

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
  };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (process.argv.includes("--reparse")) return reparse();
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
    if (!only && existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as Signals).version === PROMPT_VERSION) continue;
    const s = await extract(m, pdf);
    writeFileSync(file, JSON.stringify(s, null, 1));
    done++;
    const f = s.financials;
    console.log(
      `${m.listing_date} ${m.ticker}: ${s.seconds}s · fin ${Object.keys(f?.values ?? {}).length}/6${f?.years.length ? ` FY ${f.years.join(",")}` : ""}${s.financials_problem ? ` (${s.financials_problem})` : ""} · promoter ${s.promoter_pre.value ?? "—"} · top10 ${s.top10_customers.value ?? "—"}`,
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
  let fixed = 0;
  let still = 0;
  for (const f of readdirSync(OUT).filter((x) => x.endsWith(".json"))) {
    const file = join(OUT, f);
    const s = JSON.parse(readFileSync(file, "utf8")) as Signals;
    const a = s.financials?.raw;
    if (!s.financials_problem || !a?.found || !a.rows?.length) continue;
    const pdf = join(DIR, "rhp", `${s.rhp_id}.pdf`);
    if (!existsSync(pdf)) continue;
    const r = readFinancials(a, readPages(pdf));
    const got = Object.keys(r.data?.values ?? {}).length;
    if (r.problem || !got) {
      still++;
      console.log(`${s.ticker}: still ${r.problem ?? "no values"}`);
      continue;
    }
    writeFileSync(file, JSON.stringify({ ...s, financials: r.data, financials_problem: null }, null, 1));
    fixed++;
    console.log(`${s.ticker}: fin ${got}/6 FY ${r.data!.years.join(",")}`);
  }
  console.log(`reparsed: ${fixed} fixed, ${still} still failing`);
}

if (process.argv[1]?.endsWith("llm-rhp-extract.ts")) void main();
