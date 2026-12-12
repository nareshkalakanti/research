/**
 * Napkin › intrinsic value for a stock with too little history of its own: the industry's
 * P/B band. Each peer in the same Screener industry (sector › leaf) gets its own 5-year
 * lowest, median and highest P/B, the same way as the stock's own lines (month-end close ÷
 * the book value per share known that month; March results count from June). The band is
 * the median of those across peers (3 or more, each with 24+ months). Local data only:
 * Screener's saved P&L and balance sheet, and the Rotation daily price cache.
 */
import { cachedAnnualPlBs } from "@/lib/screener-annual";
import { cachedRotationCloses } from "@/lib/rotation-bars";
import { buildScannerData } from "@/lib/scanner";
import { loadScreenerIndustryMap } from "@/lib/screener-industries";
import { openSqliteNamed } from "@/lib/sqlite-utils";
import { rotationFetchYears } from "@/lib/sector-rotation-series";

export type IndustryPbBand = {
  industry: string;
  sector: string;
  /** Peers behind the band, and those tried. */
  n: number;
  tried: number;
  lo: number;
  mid: number;
  hi: number;
  /** The peers used, biggest first (for the hover). */
  peers: Array<{ t: string; lo: number; mid: number; hi: number }>;
};

const MIN_MONTHS = 24;
const WINDOW = 60;
const MIN_PEERS = 3;
const MAX_PEERS = 40;
const TTL = 6 * 3_600_000;
const memo = new Map<string, { at: number; v: IndustryPbBand | null }>();

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** "2025-03-31" → "2025-06": March results count from June. */
function knownFrom(date: string): string {
  const y = +date.slice(0, 4);
  const m = +date.slice(5, 7) + 3;
  return m > 12 ? `${y + 1}-${String(m - 12).padStart(2, "0")}` : `${y}-${String(m).padStart(2, "0")}`;
}

/** Shares now in crore (market cap ₹ Cr ÷ price), for the share count each year. */
function sharesNowCr(): Map<string, number> {
  const out = new Map<string, number>();
  try {
    const db = openSqliteNamed("metrics.db", { readonly: true, wal: true });
    try {
      for (const r of db.prepare(`SELECT UPPER(ticker) AS t, price, market_cap_cr FROM stock_metrics`).all() as Array<{
        t: string;
        price: number | null;
        market_cap_cr: number | null;
      }>)
        if (r.price && r.market_cap_cr && r.price > 0 && r.market_cap_cr > 0) out.set(r.t, r.market_cap_cr / r.price);
    } finally {
      db.close();
    }
  } catch {
    /* none */
  }
  return out;
}

/**
 * Year-end book value per share: Screener book value ÷ shares that year (PAT ÷ EPS, which
 * Screener restates for splits and bonuses; kept only near the equity-capital estimate).
 */
function bookSeries(t: string, nowCr: number | null): Array<{ from: string; b: number }> {
  const { pl, bs } = cachedAnnualPlBs(t);
  if (!pl || !bs) return [];
  const capNow = [...bs.equity_capital].reverse().find((x): x is number => x != null && x > 0) ?? null;
  const out: Array<{ from: string; b: number }> = [];
  pl.dates.forEach((d, i) => {
    const bi = bs.dates.indexOf(d);
    const book = bi >= 0 ? bs.book_value[bi] : null;
    if (book == null || !(book > 0)) return;
    const pat = pl.pat[i];
    const eps = pl.eps?.[i];
    const fromEps = pat != null && eps != null && eps !== 0 && pat !== 0 ? pat / eps : null;
    const cap = bs.equity_capital[bi];
    const fromCap = nowCr != null && capNow && cap != null && cap > 0 ? nowCr * (cap / capNow) : null;
    let shares: number | null;
    if (fromCap == null) shares = fromEps;
    else if (fromEps == null || !(fromEps > 0)) shares = fromCap;
    else {
      const lo = Math.min(fromCap, nowCr!) * 0.85;
      const hi = Math.max(fromCap, nowCr!) * 1.15;
      shares = fromEps >= lo && fromEps <= hi ? fromEps : fromCap;
    }
    if (shares && shares > 0) out.push({ from: knownFrom(d), b: book / shares });
  });
  return out.sort((a, b) => (a.from < b.from ? -1 : 1));
}

/** One peer's 5-year lowest, median and highest P/B, or null with under 24 months. */
function peerBand(t: string, market: string, nowCr: number | null): { lo: number; mid: number; hi: number } | null {
  const book = bookSeries(t, nowCr);
  if (book.length < 2) return null;
  // The Rotation cache is keyed by its own history length (5 years and the lead-in).
  const daily = cachedRotationCloses(t, market || "NSE", rotationFetchYears());
  if (daily.length < 200) return null;
  // Month-end closes.
  const monthly = new Map<string, number>();
  for (const d of daily) monthly.set(d.date.slice(0, 7), d.close);
  const months = [...monthly.entries()].slice(-WINDOW);
  const pbs: number[] = [];
  for (const [ym, close] of months) {
    let b: number | null = null;
    for (const s of book) if (s.from <= ym) b = s.b;
    if (b != null && b > 0 && close > 0) pbs.push(close / b);
  }
  if (pbs.length < MIN_MONTHS) return null;
  return { lo: Math.min(...pbs), mid: median(pbs), hi: Math.max(...pbs) };
}

export function industryPbBand(ticker: string): IndustryPbBand | null {
  const map = loadScreenerIndustryMap();
  const me = map.get(ticker.toUpperCase());
  const leaf = me ? (me.sub_sector || "").trim() || (me.industry || "").trim() : "";
  const sector = me ? (me.sector || "").trim() : "";
  if (!leaf) return null;
  const key = `${sector}›${leaf}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.v;

  const rows = buildScannerData().rows;
  const nowCr = sharesNowCr();
  const peers = rows
    .filter((r) => {
      if (r.t.toUpperCase() === ticker.toUpperCase()) return false;
      const x = map.get(r.t.toUpperCase());
      return x && (x.sector || "").trim() === sector && ((x.sub_sector || "").trim() || (x.industry || "").trim()) === leaf;
    })
    .sort((a, b) => (b.mcap ?? 0) - (a.mcap ?? 0))
    .slice(0, MAX_PEERS);
  const used: IndustryPbBand["peers"] = [];
  for (const r of peers) {
    const band = peerBand(r.t, r.market, nowCr.get(r.t.toUpperCase()) ?? null);
    if (band) used.push({ t: r.t, ...band });
  }
  const v: IndustryPbBand | null =
    used.length >= MIN_PEERS
      ? {
          industry: leaf,
          sector,
          n: used.length,
          tried: peers.length,
          lo: median(used.map((p) => p.lo)),
          mid: median(used.map((p) => p.mid)),
          hi: median(used.map((p) => p.hi)),
          peers: used,
        }
      : null;
  memo.set(key, { at: Date.now(), v });
  return v;
}
