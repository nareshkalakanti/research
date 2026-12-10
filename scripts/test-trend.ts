/**
 * Consistency checks for Sector Trend and Breakouts, against the running app
 * (read only: it calls the same API the pages do; no database is opened here).
 *
 *   npm run test:trend                 # app on http://localhost:3000
 *   BASE=http://host:port npm run test:trend
 *
 * Each check recomputes a number a second way and fails on a mismatch:
 *   Sector Trend
 *     1. The Nifty 500 and the stocks end on the same session (as_of).
 *     2. Every industry has its returns (ranking not empty).
 *     3. Card (hydrate) = ranking = drawer, per industry.
 *     4. Equal-weight sector return = average of its stocks' returns
 *        (stocks inside the ₹200 Cr+ range, covering the period, prices current).
 *   Breakouts
 *     5. Breakouts are as of the same session as Sector Trend.
 *     6. No breakout from an earlier session has fallen back under its pivot.
 *     7. "x% above it" is today's close vs the pivot.
 *     8. Pattern outlines belong to the stock's own screens and sit on its chart.
 */

const BASE = (process.env.BASE || "http://localhost:3000").replace(/\/$/, "");
const BAND = "&minCap=200&maxCap=0"; // Trend's fixed range (≥ ₹200 Cr)
const MIN_CAP = 200;
const STALE_DAYS = 10;
const TOL = 0.05; // percentage points

type Returns = Record<string, Record<string, number | null>>;
type Card = { id: string; label: string; n: number; tickers: string[]; mcaps: Array<number | null>; sector_pct?: number | null; sector?: Array<{ date: string }> };
type Member = {
  ticker: string;
  name: string;
  mcap_cr: number | null;
  window_pct: number | null;
  listed_since?: string | null;
  spark_full?: Array<{ date: string; value: number }>;
};
type BoRow = {
  ticker: string;
  price: number;
  pivot: number | null;
  above_pct: number | null;
  screen: string | null;
  also: string[];
  breakout_date: string | null;
  chart: number[];
  shapes?: Array<{ kind: string; pts: Array<[number, number]> }>;
};

let failures = 0;
const pass = (name: string, detail = "") => console.log(`ok    ${name}${detail ? ` · ${detail}` : ""}`);
const fail = (name: string, lines: string[]) => {
  failures += 1;
  console.error(`FAIL  ${name}`);
  for (const l of lines.slice(0, 12)) console.error(`        ${l}`);
  if (lines.length > 12) console.error(`        … and ${lines.length - 12} more`);
};

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { cache: "no-store", signal: AbortSignal.timeout(300_000) });
  const j = (await res.json()) as T & { ok?: boolean; error?: string };
  if (!res.ok || j.ok === false) throw new Error(`${path}: ${j.error || `HTTP ${res.status}`}`);
  return j;
}

const days = (a: string, b: string) => (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
const pct = (v: number | null | undefined) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`);

/** Industries to open in the drawer: the 12 biggest plus 12 spread through the rest (same every run). */
function sample(cards: Card[]): Card[] {
  const inBand = (c: Card) => c.mcaps.filter((m) => (m ?? 0) >= MIN_CAP).length;
  const eligible = cards.filter((c) => inBand(c) >= 2).sort((a, b) => inBand(b) - inBand(a) || a.label.localeCompare(b.label));
  const big = eligible.slice(0, 12);
  const rest = eligible.slice(12);
  const step = Math.max(1, Math.floor(rest.length / 12));
  return [...big, ...rest.filter((_, i) => i % step === 0).slice(0, 12)];
}

async function main() {
  console.log(`Checking ${BASE}\n`);

  // ---------------- Sector Trend ----------------
  const [rank, lite] = await Promise.all([
    get<{ as_of: string | null; bench: Record<string, number | null>; returns: Returns }>(`/api/sector-rotation?rank=1&weight=equal${BAND}`),
    get<{ sectors: Card[] }>(`/api/sector-rotation?lite=1`),
  ]);
  const asOf = rank.as_of ?? "";
  const cards = lite.sectors;
  const picks = sample(cards);

  // Drawers for the sample (also gives the stocks' latest sessions).
  const drawers: Array<{ card: Card; d: { card: { sector_pct: number | null; sector: Array<{ date: string }> }; members: Member[] } }> = [];
  for (const c of picks) {
    drawers.push({ card: c, d: await get(`/api/sector-rotation?id=${encodeURIComponent(c.id)}&range=6M&weight=equal${BAND}`) });
  }

  // 1. Same end date.
  {
    const lastDays = new Map<string, number>();
    for (const { d } of drawers)
      for (const m of d.members) {
        const day = m.spark_full?.at(-1)?.date;
        if (day) lastDays.set(day, (lastDays.get(day) ?? 0) + 1);
      }
    const stockDay = [...lastDays.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    const newest = [...lastDays.keys()].sort().at(-1) ?? "";
    const lines: string[] = [];
    if (!asOf) lines.push("ranking has no as_of date");
    if (stockDay && asOf !== stockDay) lines.push(`Nifty 500 / board as of ${asOf}, most stocks' latest session ${stockDay}`);
    if (newest > asOf) lines.push(`some stocks already have ${newest}: the board is behind (index close missing?)`);
    for (const { card, d } of drawers) {
      const end = d.card.sector.at(-1)?.date;
      if (end && end !== asOf) lines.push(`${card.label}: line ends ${end}, board as of ${asOf}`);
    }
    if (lines.length) fail("1. Nifty 500 and stocks end on the same session", lines);
    else pass("1. Nifty 500 and stocks end on the same session", `as of ${asOf}`);
  }

  // 2. Ranking covers the board.
  {
    const withStocks = cards.filter((c) => c.mcaps.filter((m) => (m ?? 0) >= MIN_CAP).length >= 2);
    const missing = withStocks.filter((c) => rank.returns[c.id]?.["6M"] == null);
    const lines = missing.length > withStocks.length * 0.1 ? missing.map((c) => `${c.label}: no 6M return`) : [];
    const benchBad = ["1D", "6M"].filter((k) => rank.bench[k] == null);
    if (benchBad.length) lines.unshift(`Nifty 500 has no ${benchBad.join(", ")} return`);
    if (lines.length) fail("2. Every industry has its returns", lines);
    else pass("2. Every industry has its returns", `${withStocks.length - missing.length} of ${withStocks.length} industries (2+ stocks ≥ ₹${MIN_CAP} Cr)`);
  }

  // 3. Card = ranking = drawer.
  {
    const ids = picks.map((c) => c.id);
    const hyd: Card[] = [];
    for (let i = 0; i < ids.length; i += 24) {
      const h = await get<{ sectors: Card[] }>(`/api/sector-rotation?hydrate=${encodeURIComponent(ids.slice(i, i + 24).join(","))}&range=6M&weight=equal${BAND}`);
      hyd.push(...h.sectors);
    }
    const hById = new Map(hyd.map((c) => [c.id, c] as const));
    const lines: string[] = [];
    for (const { card, d } of drawers) {
      const r = rank.returns[card.id]?.["6M"] ?? null;
      const h = hById.get(card.id)?.sector_pct ?? null;
      const dr = d.card.sector_pct;
      const same = (a: number | null, b: number | null) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= TOL);
      if (!same(r, h) || !same(r, dr)) lines.push(`${card.label}: ranking ${pct(r)} · card ${pct(h)} · drawer ${pct(dr)}`);
    }
    if (lines.length) fail("3. Card = ranking = drawer (6M)", lines);
    else pass("3. Card = ranking = drawer (6M)", `${drawers.length} industries`);
  }

  // 4. Sector return = average of its stocks.
  {
    const lines: string[] = [];
    let checked = 0;
    let staleSeen = 0;
    for (const { card, d } of drawers) {
      if (d.card.sector_pct == null) continue;
      const use = d.members.filter((m) => {
        if ((m.mcap_cr ?? 0) < MIN_CAP || m.window_pct == null || m.listed_since) return false;
        const last = m.spark_full?.at(-1)?.date;
        if (!last || days(asOf, last) > STALE_DAYS) {
          staleSeen += 1;
          return false;
        }
        return true;
      });
      if (!use.length) continue;
      // Rights / partly-paid lines are left out of baskets.
      const core = use.filter((m) => !/\b(RE|PP)\d*$|-RE$|-PP$|PARTLY PAID|RIGHTS/i.test(`${m.ticker} ${m.name}`));
      const list = core.length ? core : use;
      const avg = list.reduce((a, m) => a + m.window_pct!, 0) / list.length;
      checked += 1;
      if (Math.abs(avg - d.card.sector_pct) > 0.1) lines.push(`${card.label}: sector ${pct(d.card.sector_pct)} vs average of ${list.length} stocks ${pct(avg)}`);
    }
    if (lines.length) fail("4. Sector return = average of its stocks (equal weight)", lines);
    else pass("4. Sector return = average of its stocks (equal weight)", `${checked} industries · ${staleSeen} stale-priced stocks left out`);
  }

  // ---------------- Breakouts ----------------
  const bo = await get<{ date: string | null; rows: BoRow[] }>(`/api/breakouts`);
  const breakouts = bo.rows.filter((r) => r.screen != null && r.pivot != null);

  // 5. Same session as Sector Trend.
  if (bo.date !== asOf) fail("5. Breakouts as of the same session as Sector Trend", [`Breakouts ${bo.date} · Sector Trend ${asOf}`]);
  else pass("5. Breakouts as of the same session as Sector Trend", `${bo.date}`);

  // 6. Earlier-session breakouts still hold the pivot.
  {
    const lines = breakouts
      .filter((r) => r.breakout_date !== bo.date && r.price < r.pivot! * 0.99)
      .map((r) => `${r.ticker}: broke ${r.breakout_date}, now ${((r.price / r.pivot! - 1) * 100).toFixed(1)}% vs pivot`);
    if (lines.length) fail("6. No failed breakouts on the board", lines);
    else pass("6. No failed breakouts on the board", `${breakouts.length} breakouts, ${breakouts.filter((r) => r.breakout_date !== bo.date).length} from earlier sessions`);
  }

  // 7. Position vs pivot is today's.
  {
    const lines = breakouts
      .filter((r) => r.above_pct == null || Math.abs(r.above_pct - (r.price / r.pivot! - 1) * 100) > TOL)
      .map((r) => `${r.ticker}: shows ${r.above_pct?.toFixed(1)}%, today ${((r.price / r.pivot! - 1) * 100).toFixed(1)}%`);
    if (lines.length) fail("7. Position vs pivot uses today's close", lines);
    else pass("7. Position vs pivot uses today's close");
  }

  // 8. Outlines match the stock's screens and fit its chart.
  {
    const lines: string[] = [];
    let drawn = 0;
    for (const r of breakouts) {
      const tags = new Set([r.screen!, ...r.also]);
      for (const sh of r.shapes ?? []) {
        drawn += 1;
        if (!tags.has(sh.kind)) lines.push(`${r.ticker}: ${sh.kind} outline but screens are ${[...tags].join(", ")}`);
        const last = r.chart.length - 1;
        if (sh.pts.some(([x]) => x < 0 || x > last + 1e-6)) lines.push(`${r.ticker}: ${sh.kind} outline outside its chart`);
        const lo = Math.min(...r.chart);
        const hi = Math.max(...r.chart);
        if (sh.pts.some(([, v]) => v < lo * 0.8 || v > hi * 1.2)) lines.push(`${r.ticker}: ${sh.kind} outline far off its prices`);
      }
    }
    if (lines.length) fail("8. Pattern outlines match the stock and its chart", lines);
    else pass("8. Pattern outlines match the stock and its chart", `${drawn} outlines`);
  }

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(`Could not run the checks: ${e instanceof Error ? e.message : String(e)}`);
  console.error(`Is the app running at ${BASE}?`);
  process.exit(2);
});
