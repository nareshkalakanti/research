import { cachedAnnualPlBs } from "./screener-annual";
import { loadScreenerRatiosMap } from "./screener-ratios";
import { cachedRotationCloses, refreshRotationCloses } from "./rotation-bars";
import { rotationFetchYears } from "./sector-rotation-series";
import { openSqliteNamed } from "./sqlite-utils";
import { zaubaUrl } from "./links";

/**
 * SME Discovery (slide "SME Discovery Framework": Filters > Fit > Final Picks).
 *  1. Initial universe: NSE SME stocks and SME IPOs since moved to the main board,
 *     market cap under ₹2,000 Cr, share price 3Y CAGR over 25%.
 *  2. Financial filters: revenue 3Y CAGR > 20%, EBITDA margin > 15%, ROCE > 18%, debt / equity < 0.5.
 *  3. Governance check: no promoter pledge, independent board (1/3+ of directors), clean audits (ticked by hand).
 *  4. Moat & execution: exports, certifications, vendor reliability (ticked by hand).
 *  5. Final picks: through every step.
 * Saved data only (no Screener fetch); a stock with a missing figure does not pass that check.
 */

export const SME_RULES = {
  maxMcapCr: 2000,
  price3yCagrPct: 25,
  revenue3yCagrPct: 20,
  ebitdaMarginPct: 15,
  rocePct: 18,
  maxDebtEquity: 0.5,
  /** Independent directors as a share of the board (Companies Act s.149: one third for listed companies). */
  minIndependentShare: 1 / 3,
} as const;

/** Hand-ticked checks (no data in the app). */
export const SME_TICKS = [
  { id: "audit", label: "Clean audits", step: "governance" },
  { id: "exports", label: "Exports", step: "moat" },
  { id: "certs", label: "Certifications", step: "moat" },
  { id: "vendor", label: "Vendor reliability", step: "moat" },
] as const;
export type SmeTickId = (typeof SME_TICKS)[number]["id"];
export const isSmeTickId = (v: string): v is SmeTickId => SME_TICKS.some((t) => t.id === v);

export type SmeRow = {
  ticker: string;
  name: string;
  market: string;
  /** Listed as an SME IPO, now on the main board. */
  migrated: boolean;
  industry: string | null;
  sector: string | null;
  website: string | null;
  mcap: number | null;
  price3y: number | null;
  /** Why price3y is missing. */
  price3y_note: string | null;
  rev3y: number | null;
  ebitda: number | null;
  roce: number | null;
  de: number | null;
  /** Latest financial year of the figures above. */
  fy: string | null;
  pledge: number | null;
  board_n: number;
  indep_n: number;
  /** Zaubacorp lookup when no board is saved. */
  zauba_url: string | null;
  /** Step 1. */
  universe: boolean;
  /** Step 2 (on its own; the page chains the steps). */
  financial: boolean;
  /** Step 3 without the hand tick. */
  governance_auto: boolean;
  ticks: SmeTickId[];
};

function read<T>(db: string, fn: (d: ReturnType<typeof openSqliteNamed>) => T, fallback: T): T {
  try {
    const d = openSqliteNamed(db, { readonly: true, wal: true });
    try {
      return fn(d);
    } finally {
      d.close();
    }
  } catch {
    return fallback;
  }
}

// ---- Hand ticks (data/sme_discovery.db; written only through the page's API) ----------

function ticksDb() {
  const db = openSqliteNamed("sme_discovery.db", { readonly: false, wal: true });
  db.pragma("busy_timeout = 5000");
  db.exec(`CREATE TABLE IF NOT EXISTS sme_ticks (
    ticker TEXT NOT NULL,
    check_id TEXT NOT NULL,
    ticked_at TEXT NOT NULL,
    PRIMARY KEY (ticker, check_id)
  )`);
  return db;
}

export function loadSmeTicks(): Map<string, SmeTickId[]> {
  const db = ticksDb();
  try {
    const out = new Map<string, SmeTickId[]>();
    for (const r of db.prepare(`SELECT ticker, check_id FROM sme_ticks`).all() as Array<{ ticker: string; check_id: string }>) {
      if (!isSmeTickId(r.check_id)) continue;
      out.set(r.ticker, [...(out.get(r.ticker) ?? []), r.check_id]);
    }
    return out;
  } finally {
    db.close();
  }
}

export function setSmeTick(ticker: string, check: SmeTickId, on: boolean): SmeTickId[] {
  const t = ticker.trim().toUpperCase();
  const db = ticksDb();
  try {
    if (on) {
      db.prepare(`INSERT INTO sme_ticks (ticker, check_id, ticked_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(t, check, new Date().toISOString());
    } else {
      db.prepare(`DELETE FROM sme_ticks WHERE ticker = ? AND check_id = ?`).run(t, check);
    }
    return (db.prepare(`SELECT check_id FROM sme_ticks WHERE ticker = ?`).all(t) as Array<{ check_id: string }>)
      .map((r) => r.check_id)
      .filter(isSmeTickId);
  } finally {
    db.close();
  }
}

// ---- Figures ---------------------------------------------------------------------------

const DAY = 86_400_000;
/** SME stocks trade thinly: the close 3 years back is the last trade up to this many days before it. */
const START_SLACK_DAYS = 31;

const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Share price CAGR over 3 years, from the saved daily closes (Trend's price store). */
export function price3yCagr(bars: Array<{ date: string; close: number }>): { pct: number | null; note: string | null } {
  if (bars.length < 2) return { pct: null, note: "No saved prices yet" };
  const last = bars[bars.length - 1]!;
  const target = dayMs(last.date) - 3 * 365.25 * DAY;
  if (dayMs(bars[0]!.date) > target) {
    return { pct: null, note: `Prices start ${bars[0]!.date}: under 3 years on this board` };
  }
  let start = bars[0]!;
  for (const b of bars) {
    if (dayMs(b.date) > target) break;
    start = b;
  }
  if (target - dayMs(start.date) > START_SLACK_DAYS * DAY) {
    return { pct: null, note: `No trade in the month before ${new Date(target).toISOString().slice(0, 10)}` };
  }
  if (!(start.close > 0) || !(last.close > 0)) return { pct: null, note: "Bad price" };
  const years = (dayMs(last.date) - dayMs(start.date)) / (365.25 * DAY);
  return { pct: (Math.pow(last.close / start.close, 1 / years) - 1) * 100, note: null };
}

/** Index of the latest year with a value. */
function lastIdx(xs: Array<number | null>): number {
  for (let i = xs.length - 1; i >= 0; i--) if (xs[i] != null) return i;
  return -1;
}

/** Revenue 3Y CAGR, EBITDA margin and debt / equity from the saved yearly results. */
export function smeFinancials(
  pl: { dates: string[]; revenue: Array<number | null>; operating_profit: Array<number | null> } | null,
  bs: { dates: string[]; borrowings: Array<number | null>; equity_capital: Array<number | null>; reserves: Array<number | null> } | null,
): { rev3y: number | null; ebitda: number | null; de: number | null; fy: string | null } {
  let rev3y: number | null = null;
  let ebitda: number | null = null;
  let de: number | null = null;
  let fy: string | null = null;
  if (pl) {
    const i = lastIdx(pl.revenue);
    if (i >= 0) {
      fy = pl.dates[i] ?? null;
      const now = pl.revenue[i]!;
      const then = i >= 3 ? pl.revenue[i - 3] : null;
      if (then != null && then > 0 && now > 0) rev3y = (Math.pow(now / then, 1 / 3) - 1) * 100;
      const op = pl.operating_profit[i];
      if (op != null && now > 0) ebitda = (op / now) * 100;
    }
  }
  if (bs) {
    const i = lastIdx(bs.borrowings);
    const eq = i >= 0 ? bs.equity_capital[i] : null;
    const res = i >= 0 ? bs.reserves[i] : null;
    if (i >= 0 && eq != null && res != null && eq + res > 0) de = bs.borrowings[i]! / (eq + res);
  }
  return { rev3y, ebitda, de, fy };
}

/** Yearly ROCE (%) for the same financial year as the P&L figures; null when that year has none. */
export function yearlyRoce(a: { dates: string[]; roce: Array<number | null> } | undefined, fy: string | null): number | null {
  if (!a || !fy) return null;
  const i = a.dates.indexOf(fy);
  const v = i >= 0 ? a.roce[i] : null;
  return v != null && Number.isFinite(v) ? v : null;
}

// ---- The list --------------------------------------------------------------------------

export function buildSmeDiscovery(): { rows: SmeRow[]; rules: typeof SME_RULES; queued: number } {
  const stocks = read(
    "stock_master.db",
    (d) =>
      d
        .prepare(`SELECT UPPER(ticker) AS t, name, exchange, sector, industry FROM stocks WHERE tracked = 1 AND active = 1`)
        .all() as Array<{ t: string; name: string; exchange: string | null; sector: string | null; industry: string | null }>,
    [],
  );
  const smeIpo = read(
    "strategy.db",
    (d) => new Set((d.prepare(`SELECT UPPER(symbol) AS t FROM ipo_issue_prices WHERE board = 'SME'`).all() as Array<{ t: string }>).map((r) => r.t)),
    new Set<string>(),
  );
  const mcap = read(
    "metrics.db",
    (d) =>
      new Map(
        (d.prepare(`SELECT UPPER(ticker) AS t, market_cap_cr AS m FROM stock_metrics WHERE market_cap_cr > 0`).all() as Array<{ t: string; m: number }>).map((r) => [
          r.t,
          r.m,
        ]),
      ),
    new Map<string, number>(),
  );
  const pledge = read(
    "metrics.db",
    (d) => {
      const out = new Map<string, number | null>();
      for (const r of d.prepare(`SELECT UPPER(ticker) AS t, sh_json FROM screener_shareholding_cache`).all() as Array<{ t: string; sh_json: string }>) {
        try {
          const p = (JSON.parse(r.sh_json) as { pledged_pct?: number | null }).pledged_pct;
          out.set(r.t, typeof p === "number" ? p : null);
        } catch {
          /* skip */
        }
      }
      return out;
    },
    new Map<string, number | null>(),
  );
  const board = read(
    "governance.db",
    (d) => {
      const out = new Map<string, { n: number; indep: number }>();
      for (const r of d.prepare(`SELECT UPPER(ticker) AS t, designation, category FROM board_seats`).all() as Array<{
        t: string;
        designation: string | null;
        category: string | null;
      }>) {
        const e = out.get(r.t) ?? { n: 0, indep: 0 };
        e.n++;
        // Same test as the Governance pages: "Independent", not "Non Independent".
        const text = `${r.designation || ""} ${r.category || ""}`;
        if (!/non[-\s]?independent/i.test(text) && /\bindependent\b/i.test(text)) e.indep++;
        out.set(r.t, e);
      }
      return out;
    },
    new Map<string, { n: number; indep: number }>(),
  );
  const web = read(
    "company_about.db",
    (d) =>
      new Map(
        (d.prepare(`SELECT UPPER(ticker) AS t, website FROM company_about WHERE TRIM(COALESCE(website, '')) != ''`).all() as Array<{ t: string; website: string }>).map(
          (r) => [r.t, r.website.trim()],
        ),
      ),
    new Map<string, string>(),
  );
  const cin = read(
    "governance.db",
    (d) =>
      new Map(
        (d.prepare(`SELECT UPPER(ticker) AS t, name, cin FROM companies`).all() as Array<{ t: string; name: string | null; cin: string | null }>).map((r) => [r.t, r]),
      ),
    new Map<string, { t: string; name: string | null; cin: string | null }>(),
  );
  const ratios = loadScreenerRatiosMap();
  // Yearly ROCE (Screener's Ratios table), for stocks whose ratio box is not saved.
  const roceYearly = read(
    "metrics.db",
    (d) => {
      const out = new Map<string, { dates: string[]; roce: Array<number | null> }>();
      for (const r of d.prepare(`SELECT UPPER(ticker) AS t, annual_json FROM screener_annual_cache`).all() as Array<{ t: string; annual_json: string }>) {
        try {
          const a = JSON.parse(r.annual_json) as { dates?: string[]; roce?: Array<number | null> };
          if (a.dates?.length && a.roce?.length) out.set(r.t, { dates: a.dates, roce: a.roce });
        } catch {
          /* skip */
        }
      }
      return out;
    },
    new Map<string, { dates: string[]; roce: Array<number | null> }>(),
  );
  const ticks = loadSmeTicks();
  const years = rotationFetchYears();
  let queued = 0;

  const rows: SmeRow[] = [];
  for (const s of stocks) {
    const market = s.exchange || "NSE";
    const migrated = smeIpo.has(s.t) && (market === "NSE" || market === "BSE");
    if (market !== "NSE SME" && !migrated) continue;

    const bars = cachedRotationCloses(s.t, market, years);
    // Missing prices: ask Trend's price store for them in the background (shown on the next load).
    if (!bars.length && refreshRotationCloses(s.t, market, years)) queued++;
    const px = price3yCagr(bars);
    const { pl, bs } = cachedAnnualPlBs(s.t);
    const fin = smeFinancials(pl, bs);
    const r = ratios.get(s.t)?.roce;
    const roce = r != null && Number.isFinite(r) ? r * 100 : yearlyRoce(roceYearly.get(s.t), fin.fy);
    const m = mcap.get(s.t) ?? null;
    const p = pledge.get(s.t) ?? null;
    const b = board.get(s.t) ?? { n: 0, indep: 0 };

    const universe = m != null && m < SME_RULES.maxMcapCr && px.pct != null && px.pct > SME_RULES.price3yCagrPct;
    const financial =
      fin.rev3y != null &&
      fin.rev3y > SME_RULES.revenue3yCagrPct &&
      fin.ebitda != null &&
      fin.ebitda > SME_RULES.ebitdaMarginPct &&
      roce != null &&
      roce > SME_RULES.rocePct &&
      fin.de != null &&
      fin.de < SME_RULES.maxDebtEquity;
    const governance_auto = p === 0 && b.n > 0 && b.indep / b.n >= SME_RULES.minIndependentShare;

    rows.push({
      ticker: s.t,
      name: s.name || s.t,
      market,
      migrated,
      industry: s.industry || null,
      sector: s.sector || null,
      website: web.get(s.t) ?? null,
      mcap: m,
      price3y: px.pct,
      price3y_note: px.note,
      rev3y: fin.rev3y,
      ebitda: fin.ebitda,
      roce,
      de: fin.de,
      fy: fin.fy,
      pledge: p,
      board_n: b.n,
      indep_n: b.indep,
      zauba_url: b.n ? null : zaubaUrl(cin.get(s.t)?.name || s.name || s.t, cin.get(s.t)?.cin),
      universe,
      financial,
      governance_auto,
      ticks: ticks.get(s.t) ?? [],
    });
  }
  rows.sort((a, b) => (b.mcap ?? -1) - (a.mcap ?? -1) || a.ticker.localeCompare(b.ticker));
  return { rows, rules: SME_RULES, queued };
}
