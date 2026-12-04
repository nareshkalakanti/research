/**
 * Fill missing company websites (StockScans universe) from Yahoo's asset profile.
 * Only empty websites are written; existing links are never changed.
 *
 *   npm run fill:websites            # all missing
 *   npm run fill:websites -- --limit 50
 *   npm run fill:websites -- --skip-bse-only   # leave BSE-only main-board companies out
 */
import Database from "better-sqlite3";
import path from "path";
import YahooFinance from "yahoo-finance2";
import { updateCompanyWebsite } from "../src/lib/company-about-write";

const yf = new YahooFinance({ suppressNotices: ["yahooSurvey"] });
const DATA = path.join(process.cwd(), "data");
const ro = (f: string) => new Database(path.join(DATA, f), { readonly: true });

const limitAt = process.argv.indexOf("--limit");
const limit = limitAt > 0 ? Number(process.argv[limitAt + 1]) || Infinity : Infinity;
const skipBseOnly = process.argv.includes("--skip-bse-only");

function missing(): Array<{ ticker: string; exchange: string }> {
  const ss = ro("stockscans.db");
  const about = ro("company_about.db");
  const master = ro("stock_master.db");
  try {
    const inSs = new Set((ss.prepare(`SELECT DISTINCT ticker FROM ss_company WHERE ticker IS NOT NULL`).all() as Array<{ ticker: string }>).map((r) => r.ticker));
    const hasWeb = new Set(
      (about.prepare(`SELECT ticker FROM company_about WHERE TRIM(COALESCE(website, '')) <> ''`).all() as Array<{ ticker: string }>).map((r) =>
        r.ticker.toUpperCase(),
      ),
    );
    return (master.prepare(`SELECT ticker, exchange FROM stocks`).all() as Array<{ ticker: string; exchange: string | null }>)
      .filter((r) => inSs.has(r.ticker) && !hasWeb.has(r.ticker.toUpperCase()))
      .map((r) => ({ ticker: r.ticker.toUpperCase(), exchange: (r.exchange || "NSE").toUpperCase() }))
      // BSE main board with no NSE listing = "BSE only" (BSE SME is kept).
      .filter((r) => !(skipBseOnly && r.exchange === "BSE"))
      .slice(0, limit);
  } finally {
    ss.close();
    about.close();
    master.close();
  }
}

/** Yahoo symbols to try, listing exchange first. */
function symbols(t: string, ex: string): string[] {
  if (ex === "NSE SME") return [`${t}-SM.NS`, `${t}.NS`, `${t}.BO`];
  if (ex.startsWith("BSE")) return [`${t}.BO`, `${t}.NS`];
  return [`${t}.NS`, `${t}.BO`];
}

async function website(sym: string): Promise<string | null> {
  try {
    const q = await yf.quoteSummary(sym, { modules: ["assetProfile"] });
    const w = (q.assetProfile?.website || "").trim();
    return w || null;
  } catch {
    return null;
  }
}

async function main() {
  const todo = missing();
  console.log(`Missing websites: ${todo.length}${skipBseOnly ? " (BSE only skipped)" : ""}`);
  const found: Record<string, number> = {};
  const total: Record<string, number> = {};
  let next = 0;
  let done = 0;
  let saved = 0;
  async function worker() {
    while (next < todo.length) {
      const r = todo[next++]!;
      total[r.exchange] = (total[r.exchange] ?? 0) + 1;
      for (const sym of symbols(r.ticker, r.exchange)) {
        const w = await website(sym);
        if (w) {
          if (updateCompanyWebsite(r.ticker, w)) {
            saved += 1;
            found[r.exchange] = (found[r.exchange] ?? 0) + 1;
          }
          break;
        }
      }
      done += 1;
      if (done % 50 === 0 || done === todo.length) process.stdout.write(`  ${done}/${todo.length} · saved ${saved}\n`);
      await new Promise((res) => setTimeout(res, 150));
    }
  }
  await Promise.all(Array.from({ length: 4 }, () => worker()));
  console.log(`Saved ${saved} of ${todo.length}`);
  for (const ex of Object.keys(total)) console.log(`  ${ex}: ${found[ex] ?? 0} / ${total[ex]}`);
}

void main();
