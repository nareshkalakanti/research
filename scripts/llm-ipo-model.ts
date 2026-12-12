/**
 * LLM strategy, step 5: train the model on the extracted prospectus signals and
 * score today's candidates. Reads data/llm/matched.json, data/llm/signals/*.json,
 * rotation_bars.db (read-only) and Nifty 500 daily closes from Yahoo (^CRSLDX, cached
 * in data/llm/nifty500.json). Writes only data/llm/model.json.
 *
 *   npm run llm:model
 *
 * Label (user's choice "beat Nifty over 12 months"): from 6 months after listing to
 * 18 months after listing, did the stock return more than the Nifty 500? (Nifty 500, the user's choice, not the Nifty 50.)
 * Candidates: listed 6–18 months ago, so they have traded 6+ months and the model's
 * 12-month horizon starts about now.
 * Model: logistic regression on standardised features, L2 penalty. Tested on a time
 * split (train on older IPOs, test on the newest 30%), then refit on all labelled
 * IPOs to score the candidates.
 */
import Database from "better-sqlite3";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Matched } from "./llm-ipo-match";
import { PROMPT_VERSION, type Signals } from "./llm-rhp-extract";

const DIR = join(process.cwd(), "data", "llm");
const DAY = 864e5;
const TODAY = new Date().toISOString().slice(0, 10);
const addDays = (iso: string, d: number) => new Date(Date.parse(iso) + d * DAY).toISOString().slice(0, 10);
const START = 182; // 6 months after listing
const END = 547; // 18 months after listing

type Bar = { date: string; close: number };

/* ------------------------------------------------------------------ */
/* Prices                                                               */
/* ------------------------------------------------------------------ */

/** rotation_bars.db rows: int32 day number, float32 close, float32 volume (older rows: 8 bytes, no volume). */
function stockBars(db: Database.Database, ticker: string): Bar[] {
  const r = db.prepare(`SELECT n, blob FROM bars WHERE key = ?`).get(`${ticker}|NSE|6`) as { n: number; blob: Buffer | null } | undefined;
  if (!r?.blob) return [];
  const stride = r.n > 0 && r.blob.length === r.n * 12 ? 12 : 8;
  const out: Bar[] = [];
  for (let o = 0; o + stride <= r.blob.length; o += stride)
    out.push({ date: new Date(r.blob.readInt32LE(o) * DAY).toISOString().slice(0, 10), close: r.blob.readFloatLE(o + 4) });
  return out;
}

async function niftyBars(): Promise<Bar[]> {
  const file = join(DIR, "nifty500.json");
  if (existsSync(file)) {
    const c = JSON.parse(readFileSync(file, "utf8")) as { at: string; bars: Bar[] };
    if (c.at === TODAY) return c.bars;
  }
  const res = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/%5ECRSLDX?range=10y&interval=1d", { headers: { "User-Agent": "Mozilla/5.0" } });
  const j = (await res.json()) as { chart: { result: Array<{ timestamp: number[]; indicators: { quote: Array<{ close: Array<number | null> }> } }> } };
  const r = j.chart.result[0]!;
  const bars: Bar[] = [];
  r.timestamp.forEach((t, i) => {
    const c = r.indicators.quote[0]!.close[i];
    if (c != null) bars.push({ date: new Date((t + 19800) * 1000).toISOString().slice(0, 10), close: c });
  });
  writeFileSync(file, JSON.stringify({ at: TODAY, bars }));
  return bars;
}

/** Close on the first session on or after `iso` (within 10 days), else null. */
function closeOn(bars: Bar[], iso: string): Bar | null {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.date < iso) lo = mid + 1;
    else hi = mid;
  }
  const b = bars[lo];
  return b && (Date.parse(b.date) - Date.parse(iso)) / DAY <= 10 ? b : null;
}

/* ------------------------------------------------------------------ */
/* Features (from the prospectus and the issue price, plus one price     */
/* feature: momentum over the first 6 months)                           */
/* ------------------------------------------------------------------ */

export const FEATURES = [
  { id: "rev_cagr", label: "Revenue growth a year (prospectus years)" },
  { id: "pat_margin", label: "Profit margin, latest year" },
  { id: "roe", label: "Return on net worth, latest year" },
  { id: "debt_equity", label: "Borrowings ÷ net worth, latest year" },
  { id: "earnings_yield", label: "EPS ÷ issue price (inverse of issue P/E)" },
  { id: "book_yield", label: "NAV per share ÷ issue price (inverse of issue P/B)" },
  { id: "promoter_pre", label: "Promoters' pre-offer holding %" },
  { id: "top10_customers", label: "Top 10 customers' share of revenue %" },
  { id: "top10_missing", label: "Top 10 customer share not disclosed" },
  { id: "mom6", label: "Momentum: return from listing-day close to 6 months, minus the Nifty 500's" },
  { id: "ofs_share", label: "Offer for sale share of the issue (insiders selling)" },
  { id: "cash_conversion", label: "Operating cash flow ÷ profit after tax (prospectus years)" },
] as const;
type FeatureId = (typeof FEATURES)[number]["id"];
type Row = Record<FeatureId, number | null>;

/**
 * Momentum over the first 6 months: listing-day close to the close 6 months later, less the
 * Nifty 500 over the same dates. Every candidate has traded 6 months, so it is known when the
 * model scores them, and it ends where the label's 12 months start (no overlap).
 */
function momentum(bars: Bar[], nifty: Bar[], listing: string): number | null {
  const s0 = closeOn(bars, listing);
  const s1 = closeOn(bars, addDays(listing, START));
  const n0 = s0 ? closeOn(nifty, s0.date) : null;
  const n1 = s1 ? closeOn(nifty, s1.date) : null;
  if (!s0 || !s1 || !n0 || !n1 || s1.date <= s0.date) return null;
  return s1.close / s0.close - 1 - (n1.close / n0.close - 1);
}

/**
 * Operating cash flow ÷ profit after tax, summed over the fiscal years both tables give.
 * The two tables can be in different units (lakh vs million): a ratio beyond ±5 is taken
 * as that and left out.
 */
function cashConversion(s: Signals): number | null {
  const cf = s.operating_cf?.values;
  const pat = s.financials?.values.profit_after_tax;
  if (!cf || !pat) return null;
  const ys = Object.keys(cf).filter((y) => pat[Number(y)] != null);
  if (!ys.length) return null;
  const p = ys.reduce((a, y) => a + pat[Number(y)]!, 0);
  const c = ys.reduce((a, y) => a + cf[Number(y)]!, 0);
  if (p <= 0) return null;
  const r = c / p;
  return Math.abs(r) <= 5 ? r : null;
}

function features(s: Signals, issuePrice: number, mom6: number | null): { row: Row; years: string | null } {
  const f = s.financials;
  const v = f?.values ?? {};
  const ys = (f?.years ?? []).filter((y) => v.revenue?.[y] != null);
  const last = ys.length ? Math.max(...ys) : null;
  const first = ys.length ? Math.min(...ys) : null;
  const at = (m: keyof typeof v, y: number | null) => (y != null ? (v[m]?.[y] ?? null) : null);
  const rev = at("revenue", last);
  const rev0 = at("revenue", first);
  const pat = at("profit_after_tax", last);
  const nw = at("net_worth", last);
  const debt = at("total_borrowings", last);
  const eps = at("eps_basic", last);
  const nav = at("nav_per_share", last);
  const row: Row = {
    rev_cagr: rev != null && rev0 != null && rev > 0 && rev0 > 0 && last! > first! ? (rev / rev0) ** (1 / (last! - first!)) - 1 : null,
    pat_margin: pat != null && rev != null && rev > 0 ? pat / rev : null,
    roe: pat != null && nw != null && nw > 0 ? pat / nw : null,
    debt_equity: debt != null && nw != null && nw > 0 ? debt / nw : null,
    earnings_yield: eps != null && issuePrice > 0 ? eps / issuePrice : null,
    book_yield: nav != null && issuePrice > 0 ? nav / issuePrice : null,
    promoter_pre: s.promoter_pre.value,
    top10_customers: s.top10_customers.value,
    top10_missing: s.top10_customers.value == null ? 1 : 0,
    mom6,
    ofs_share: s.offer?.ofs_share ?? null,
    cash_conversion: cashConversion(s),
  };
  return { row, years: last != null ? `FY${first}–FY${last}` : null };
}

/* ------------------------------------------------------------------ */
/* Logistic regression                                                  */
/* ------------------------------------------------------------------ */

type Prep = { lo: number[]; hi: number[]; fill: number[]; mean: number[]; sd: number[] };

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]! : 0;
};

/** Clip each feature at its 5th / 95th percentile, fill gaps with the median, standardise. Fitted on training rows only. */
function fitPrep(rows: Row[]): Prep {
  const p: Prep = { lo: [], hi: [], fill: [], mean: [], sd: [] };
  FEATURES.forEach((f, k) => {
    const xs = rows.map((r) => r[f.id]).filter((x): x is number => x != null && Number.isFinite(x));
    p.lo[k] = quantile(xs, 0.05);
    p.hi[k] = quantile(xs, 0.95);
    p.fill[k] = quantile(xs, 0.5);
    const c = xs.map((x) => Math.min(p.hi[k]!, Math.max(p.lo[k]!, x)));
    p.mean[k] = c.reduce((a, b) => a + b, 0) / Math.max(1, c.length);
    p.sd[k] = Math.sqrt(c.reduce((a, b) => a + (b - p.mean[k]!) ** 2, 0) / Math.max(1, c.length)) || 1;
  });
  return p;
}
function vec(p: Prep, r: Row): number[] {
  return FEATURES.map((f, k) => {
    const x = r[f.id];
    const v = x == null || !Number.isFinite(x) ? p.fill[k]! : Math.min(p.hi[k]!, Math.max(p.lo[k]!, x));
    return (v - p.mean[k]!) / p.sd[k]!;
  });
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
/** Gradient descent on the mean log-loss plus lambda/2·|w|² (bias not penalised). */
function fitLogit(X: number[][], y: number[], lambda = 1): { w: number[]; b: number } {
  const d = X[0]?.length ?? 0;
  const w = new Array<number>(d).fill(0);
  let b = 0;
  const n = X.length;
  for (let it = 0; it < 3000; it++) {
    const gw = new Array<number>(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      const e = sigmoid(b + X[i]!.reduce((a, x, k) => a + x * w[k]!, 0)) - y[i]!;
      gb += e;
      for (let k = 0; k < d; k++) gw[k]! += e * X[i]![k]!;
    }
    for (let k = 0; k < d; k++) w[k]! -= 0.1 * (gw[k]! / n + (lambda * w[k]!) / n);
    b -= 0.1 * (gb / n);
  }
  return { w, b };
}
const predict = (m: { w: number[]; b: number }, x: number[]) => sigmoid(m.b + x.reduce((a, v, k) => a + v * m.w[k]!, 0));

/** Area under the ROC curve: chance a random winner scores above a random loser. */
function auc(scores: number[], y: number[]): number | null {
  const pos = scores.filter((_, i) => y[i] === 1);
  const neg = scores.filter((_, i) => y[i] === 0);
  if (!pos.length || !neg.length) return null;
  let s = 0;
  for (const p of pos) for (const q of neg) s += p > q ? 1 : p === q ? 0.5 : 0;
  return s / (pos.length * neg.length);
}

/* ------------------------------------------------------------------ */

async function main() {
  const matched = JSON.parse(readFileSync(join(DIR, "matched.json"), "utf8")) as Matched[];
  const signals = new Map<string, Signals>();
  for (const f of readdirSync(join(DIR, "signals")).filter((x) => x.endsWith(".json"))) {
    const s = JSON.parse(readFileSync(join(DIR, "signals", f), "utf8")) as Signals;
    if (s.version === PROMPT_VERSION) signals.set(s.rhp_id, s);
  }
  const nifty = await niftyBars();
  const lastNifty = nifty[nifty.length - 1]!.date;
  const db = new Database(join(process.cwd(), "data", "rotation_bars.db"), { readonly: true });

  type Item = {
    ticker: string;
    name: string;
    listing_date: string;
    issue_price: number;
    rhp_id: string;
    years: string | null;
    row: Row;
    signals: Signals;
    label: number | null;
    stock_ret: number | null;
    nifty_ret: number | null;
    since_listing: number | null;
    last_close: number | null;
  };
  const items: Item[] = [];
  for (const m of matched) {
    const s = signals.get(m.rhp_id);
    if (!s) continue;
    const bars = stockBars(db, m.ticker);
    const { row, years } = features(s, m.issue_price, momentum(bars, nifty, m.listing_date));
    let label: number | null = null;
    let stock_ret: number | null = null;
    let nifty_ret: number | null = null;
    const d0 = addDays(m.listing_date, START);
    const d1 = addDays(m.listing_date, END);
    if (d1 <= lastNifty && bars.length && bars[bars.length - 1]!.date >= d1) {
      const s0 = closeOn(bars, d0);
      const s1 = closeOn(bars, d1);
      const n0 = closeOn(nifty, d0);
      const n1 = closeOn(nifty, d1);
      if (s0 && s1 && n0 && n1) {
        stock_ret = s1.close / s0.close - 1;
        nifty_ret = n1.close / n0.close - 1;
        label = stock_ret > nifty_ret ? 1 : 0;
      }
    }
    const last = bars[bars.length - 1] ?? null;
    items.push({
      ticker: m.ticker,
      name: m.name,
      listing_date: m.listing_date,
      issue_price: m.issue_price,
      rhp_id: m.rhp_id,
      years,
      row,
      signals: s,
      label,
      stock_ret,
      nifty_ret,
      since_listing: last && m.issue_price > 0 ? last.close / m.issue_price - 1 : null,
      last_close: last?.close ?? null,
    });
  }
  db.close();

  const labelled = items.filter((i) => i.label != null).sort((a, b) => a.listing_date.localeCompare(b.listing_date));
  const cut = Math.floor(labelled.length * 0.7);
  const train = labelled.slice(0, cut);
  const test = labelled.slice(cut);
  if (train.length < 30 || test.length < 10) {
    console.log(`only ${labelled.length} labelled IPOs with signals: not enough to train yet`);
    return;
  }

  // Time-split test.
  const prep = fitPrep(train.map((i) => i.row));
  const m1 = fitLogit(
    train.map((i) => vec(prep, i.row)),
    train.map((i) => i.label!),
  );
  const ps = test.map((i) => predict(m1, vec(prep, i.row)));
  const yt = test.map((i) => i.label!);
  const acc = ps.filter((p, k) => (p >= 0.5 ? 1 : 0) === yt[k]).length / test.length;
  const base = yt.filter((y) => y === 1).length / test.length;
  // Top fifth of the test set by score: how often did they beat the Nifty, and by how much on average?
  const order = ps.map((p, k) => ({ p, k })).sort((a, b) => b.p - a.p);
  const top = order.slice(0, Math.max(5, Math.round(test.length / 5))).map((o) => test[o.k]!);
  const excess = (xs: Item[]) => xs.reduce((a, i) => a + (i.stock_ret! - i.nifty_ret!), 0) / Math.max(1, xs.length);
  const testReport = {
    train_n: train.length,
    train_from: train[0]!.listing_date,
    train_to: train[train.length - 1]!.listing_date,
    test_n: test.length,
    test_from: test[0]!.listing_date,
    test_to: test[test.length - 1]!.listing_date,
    accuracy: acc,
    base_rate: base,
    auc: auc(ps, yt),
    top_n: top.length,
    top_hit_rate: top.filter((i) => i.label === 1).length / top.length,
    top_avg_excess: excess(top),
    all_avg_excess: excess(test),
  };

  // Refit on every labelled IPO, then score the candidates.
  const prepAll = fitPrep(labelled.map((i) => i.row));
  const mAll = fitLogit(
    labelled.map((i) => vec(prepAll, i.row)),
    labelled.map((i) => i.label!),
  );
  const from = addDays(TODAY, -END);
  const to = addDays(TODAY, -START);
  const candidates = items
    .filter((i) => i.listing_date >= from && i.listing_date <= to)
    .map((i) => ({ ...i, score: predict(mAll, vec(prepAll, i.row)) }))
    .sort((a, b) => b.score - a.score);

  const out = {
    built_at: new Date().toISOString(),
    prompt_version: PROMPT_VERSION,
    label: "Stock return from 6 to 18 months after listing above the Nifty 500's over the same dates",
    candidate_window: { from, to },
    counts: { matched: matched.length, with_signals: items.length, labelled: labelled.length, candidates: candidates.length },
    test: testReport,
    weights: FEATURES.map((f, k) => ({ id: f.id, label: f.label, weight: mAll.w[k]! })).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)),
    candidates: candidates.map((c) => ({
      ticker: c.ticker,
      name: c.name,
      listing_date: c.listing_date,
      issue_price: c.issue_price,
      last_close: c.last_close,
      since_listing: c.since_listing,
      score: c.score,
      years: c.years,
      features: c.row,
      rhp_id: c.rhp_id,
      sources: {
        financials_page: c.signals.financials?.page ?? null,
        promoter: c.signals.promoter_pre.page != null ? { page: c.signals.promoter_pre.page, quote: c.signals.promoter_pre.quote } : null,
        customers: c.signals.top10_customers.page != null ? { page: c.signals.top10_customers.page, quote: c.signals.top10_customers.quote } : null,
      },
    })),
  };
  writeFileSync(join(DIR, "model.json"), JSON.stringify(out, null, 1));
  const pct = (x: number | null) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);
  console.log(`${items.length} IPOs with signals · ${labelled.length} labelled · ${candidates.length} candidates (listed ${from} … ${to})`);
  console.log(
    `test (${test.length} IPOs listed ${testReport.test_from} … ${testReport.test_to}): accuracy ${pct(acc)} vs ${pct(Math.max(base, 1 - base))} always-guess · AUC ${testReport.auc?.toFixed(3) ?? "—"} · top ${top.length}: ${pct(testReport.top_hit_rate)} beat Nifty 500, avg excess ${pct(testReport.top_avg_excess)} (all: ${pct(testReport.all_avg_excess)}, ${pct(base)} beat)`,
  );
  console.log("weights:", out.weights.map((w) => `${w.id} ${w.weight.toFixed(2)}`).join(" · "));
  console.log("top candidates:", candidates.slice(0, 10).map((c) => `${c.ticker} ${(c.score * 100).toFixed(0)}`).join(" · "));
}

void main();
