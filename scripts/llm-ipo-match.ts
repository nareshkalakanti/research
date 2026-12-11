/**
 * LLM strategy, step 3: match each SEBI prospectus (data/llm/rhp_index.json) to a
 * listed mainboard stock. Reads strategy.db (NSE past issues: symbol, issue price,
 * listing date) and stock_master.db (company names) read-only; writes only
 * data/llm/matched.json.
 *
 * A match needs the listing 0–45 days after the prospectus date and at least 60%
 * of the shorter name's words shared. Anything less is left out, not guessed.
 *
 *   npm run llm:match
 */
import Database from "better-sqlite3";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(process.cwd(), "data", "llm");
const FROM = "2022-10-01";

export type Matched = {
  rhp_id: string;
  rhp_date: string;
  rhp_company: string;
  ticker: string;
  name: string;
  listing_date: string;
  issue_price: number;
  file: string | null;
};

type RhpRow = { id: string; company: string; date: string; file: string | null };

const STOP = new Set(["limited", "ltd", "india", "the", "and", "of", "private", "pvt", "co", "company", "red", "herring", "prospectus", "abridged", "s"]);
const toks = (x: string) =>
  new Set(
    x
      .toLowerCase()
      .replace(/[’']/g, "")
      .replace(/[^a-z0-9 ]/g, " ")
      .split(/\s+/)
      .filter((w) => w && !STOP.has(w)),
  );
function sim(a: string, b: string): number {
  const A = toks(a);
  const B = toks(b);
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.max(1, Math.min(A.size, B.size));
}
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 864e5;

export function matchRhps(): { matched: Matched[]; unmatched: Array<{ ticker: string; name: string | null; listing_date: string }> } {
  const rhp = JSON.parse(readFileSync(join(DIR, "rhp_index.json"), "utf8")) as RhpRow[];
  const s = new Database(join(process.cwd(), "data", "strategy.db"), { readonly: true });
  const m = new Database(join(process.cwd(), "data", "stock_master.db"), { readonly: true });
  try {
    const ipos = s
      .prepare(`SELECT symbol, issue_price, listing_date FROM ipo_issue_prices WHERE board = 'Equity' AND listing_date >= ? ORDER BY listing_date`)
      .all(FROM) as Array<{ symbol: string; issue_price: number; listing_date: string }>;
    const nameOf = new Map((m.prepare(`SELECT ticker, name FROM stocks`).all() as Array<{ ticker: string; name: string }>).map((r) => [r.ticker.toUpperCase(), r.name]));
    const matched: Matched[] = [];
    const unmatched: Array<{ ticker: string; name: string | null; listing_date: string }> = [];
    const used = new Set<string>();
    for (const i of ipos) {
      const t = i.symbol.toUpperCase();
      const name = nameOf.get(t) ?? null;
      // Partly-paid lines (e.g. OLAPP) are not separate IPOs.
      if (!name || /partly paid/i.test(name)) {
        unmatched.push({ ticker: t, name, listing_date: i.listing_date });
        continue;
      }
      const best = rhp
        .filter((r) => !used.has(r.id) && days(r.date, i.listing_date) >= -2 && days(r.date, i.listing_date) <= 45)
        .map((r) => ({ r, s: sim(name, r.company) }))
        .sort((a, b) => b.s - a.s || b.r.date.localeCompare(a.r.date))[0];
      if (!best || best.s < 0.6) {
        unmatched.push({ ticker: t, name, listing_date: i.listing_date });
        continue;
      }
      used.add(best.r.id);
      matched.push({
        rhp_id: best.r.id,
        rhp_date: best.r.date,
        rhp_company: best.r.company,
        ticker: t,
        name,
        listing_date: i.listing_date,
        issue_price: i.issue_price,
        file: best.r.file,
      });
    }
    return { matched, unmatched };
  } finally {
    s.close();
    m.close();
  }
}

if (process.argv[1]?.endsWith("llm-ipo-match.ts")) {
  const { matched, unmatched } = matchRhps();
  writeFileSync(join(DIR, "matched.json"), JSON.stringify(matched, null, 1));
  console.log(`${matched.length} matched, ${unmatched.length} not matched → data/llm/matched.json`);
  for (const u of unmatched) console.log(`  not matched: ${u.listing_date} ${u.ticker} ${u.name ?? "(no name in stock master)"}`);
}
