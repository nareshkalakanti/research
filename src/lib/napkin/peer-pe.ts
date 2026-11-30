/**
 * Peer P/E bars for Napkin: Screener leaf industry (same as Screener peer table),
 * Screener Stock P/E, largest market-cap first. Falls back to StockScans industry
 * when Screener has no leaf for the ticker.
 */
import { loadMetricsMap } from "@/lib/metrics";
import {
  loadScreenerIndustryMap,
  resolveScreenerSectorIndustry,
} from "@/lib/screener-industries";
import { loadScreenerRatiosMap } from "@/lib/screener-ratios";
import { loadStockMaster } from "@/lib/stock-master";

export type PeerPeRow = {
  ticker: string;
  name: string;
  short_name: string;
  pe: number;
  mcap_cr: number | null;
  /** True for the Napkin subject stock. */
  subject: boolean;
};

export type PeerPeComparison = {
  ok: true;
  ticker: string;
  industry: string | null;
  peers: PeerPeRow[];
  /** How many industry names had a usable P/E. */
  industry_with_pe: number;
};

function shortName(name: string, ticker: string): string {
  const cleaned = name
    .replace(/\b(limited|ltd\.?|llp|pvt\.?|private|inc\.?|corp\.?|corporation)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return ticker;
  const parts = cleaned.split(" ").filter(Boolean);
  if (parts.length <= 2) return cleaned.slice(0, 18);
  return `${parts[0]} ${parts[1]}`.slice(0, 18);
}

type Cand = {
  ticker: string;
  name: string;
  pe: number;
  mcap_cr: number | null;
  subject: boolean;
};

function peOf(
  tok: string,
  subjectTicker: string,
  subjectPe: number | null,
  ratios: ReturnType<typeof loadScreenerRatiosMap>,
): number | null {
  if (tok === subjectTicker && subjectPe != null) return subjectPe;
  const pe = ratios.get(tok)?.stock_pe;
  if (pe == null || !Number.isFinite(pe) || !(pe > 0) || pe > 500) return null;
  return pe;
}

/**
 * Subject + up to `limit - 1` same-industry peers with Stock P/E, largest mcap first.
 */
export function buildPeerPeComparison(
  ticker: string,
  opts?: { pe?: number | null; limit?: number },
): PeerPeComparison {
  const t = ticker.trim().toUpperCase();
  const limit = Math.max(2, Math.min(12, opts?.limit ?? 6));
  const master = loadStockMaster();
  const ratios = loadScreenerRatiosMap();
  const metrics = loadMetricsMap();
  const screenerMap = loadScreenerIndustryMap();
  const self = master.get(t);
  const screenerLeaf = resolveScreenerSectorIndustry(t, screenerMap);
  const stockscansInd = (self?.industry || "").trim() || null;
  // Screener leaf matches Screener's peer comparison universe; StockScans is broader/different.
  const industry = screenerLeaf?.industry || stockscansInd;

  const subjectPe =
    opts?.pe != null && Number.isFinite(opts.pe) && opts.pe > 0
      ? opts.pe
      : ratios.get(t)?.stock_pe != null && ratios.get(t)!.stock_pe! > 0
        ? ratios.get(t)!.stock_pe!
        : null;

  const cands: Cand[] = [];
  let industryWithPe = 0;

  if (screenerLeaf) {
    for (const [tok, row] of screenerMap) {
      const leaf = (row.sub_sector || "").trim() || (row.industry || "").trim();
      if (leaf !== screenerLeaf.industry) continue;
      const pe = peOf(tok, t, subjectPe, ratios);
      if (pe == null) continue;
      industryWithPe += 1;
      const mcap = metrics.get(tok)?.market_cap_cr ?? ratios.get(tok)?.market_cap_cr ?? null;
      cands.push({
        ticker: tok,
        name: master.get(tok)?.name || tok,
        pe,
        mcap_cr: mcap != null && mcap > 0 ? mcap : null,
        subject: tok === t,
      });
    }
  } else if (stockscansInd) {
    for (const [tok, row] of master) {
      if ((row.industry || "").trim() !== stockscansInd) continue;
      const pe = peOf(tok, t, subjectPe, ratios);
      if (pe == null) continue;
      industryWithPe += 1;
      const mcap = metrics.get(tok)?.market_cap_cr ?? ratios.get(tok)?.market_cap_cr ?? null;
      cands.push({
        ticker: tok,
        name: row.name || tok,
        pe,
        mcap_cr: mcap != null && mcap > 0 ? mcap : null,
        subject: tok === t,
      });
    }
  }

  // Always surface the subject when it has a P/E, even if industry peers are thin.
  if (subjectPe != null && !cands.some((c) => c.subject)) {
    cands.push({
      ticker: t,
      name: self?.name || t,
      pe: subjectPe,
      mcap_cr: metrics.get(t)?.market_cap_cr ?? ratios.get(t)?.market_cap_cr ?? null,
      subject: true,
    });
  }

  cands.sort((a, b) => {
    if (a.subject !== b.subject) return a.subject ? -1 : 1;
    const am = a.mcap_cr ?? -1;
    const bm = b.mcap_cr ?? -1;
    if (bm !== am) return bm - am;
    return a.ticker.localeCompare(b.ticker);
  });

  const subject = cands.find((c) => c.subject) ?? null;
  const others = cands.filter((c) => !c.subject).slice(0, Math.max(0, limit - (subject ? 1 : 0)));
  const picked = subject ? [subject, ...others] : others.slice(0, limit);
  // Chart order: largest mcap left → right (subject stays in the set).
  picked.sort((a, b) => (b.mcap_cr ?? -1) - (a.mcap_cr ?? -1) || a.ticker.localeCompare(b.ticker));

  return {
    ok: true,
    ticker: t,
    industry,
    industry_with_pe: industryWithPe,
    peers: picked.map((c) => ({
      ticker: c.ticker,
      name: c.name,
      short_name: shortName(c.name, c.ticker),
      pe: Math.round(c.pe * 10) / 10,
      mcap_cr: c.mcap_cr,
      subject: c.subject,
    })),
  };
}
