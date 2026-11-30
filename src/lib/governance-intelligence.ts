import { researchLinks } from "./links";
import { companyBoardScoresForTickers } from "./governance-map";
import { ensureCompanyMetricsFresh } from "./company-metrics";
import { loadStockMaster } from "./stock-master";
import { openSqliteNamed } from "./sqlite-utils";

export type GovernanceIntelligenceRow = {
  ticker: string;
  market: string;
  name: string;
  sector: string | null;
  industry: string | null;
  market_cap_cr: number | null;
  total_directors: number;
  externally_connected_directors: number;
  connected_companies: number;
  larger_connected_companies: number;
  larger_connected_directors: number;
  largest_connected_mcap: number | null;
  external_share_pct: number | null;
  board_score: number | null;
  revenue_cagr: number | null;
  roce: number | null;
  eps_cagr: number | null;
  revenue_cagr_3y: number | null;
  revenue_cagr_5y: number | null;
  eps_cagr_3y: number | null;
  eps_cagr_5y: number | null;
  score: number | null;
  rank: number | null;
  scored: boolean;
  sc: string;
  tv: string;
  web: string | null;
};

export type GovernanceIntelligenceStats = {
  total: number;
  ranked: number;
  with_board_score: number;
  with_financials: number;
  missing_revenue: number;
  missing_roce: number;
  missing_eps: number;
};

type BaseRow = Omit<GovernanceIntelligenceRow, "score" | "rank" | "scored" | "board_score" | "sc" | "tv" | "web">;

type QueryOpts = {
  q?: string;
  mcapMin?: number | null;
  mcapMax?: number | null;
};

function rankBy<T>(rows: T[], get: (row: T) => number): Map<T, number> {
  const sorted = [...rows].sort((a, b) => get(b) - get(a));
  const out = new Map<T, number>();
  for (let i = 0; i < sorted.length; i += 1) {
    const cur = sorted[i]!;
    const prev = i > 0 ? sorted[i - 1] : null;
    if (prev && get(cur) === get(prev)) out.set(cur, out.get(prev)!);
    else out.set(cur, i + 1);
  }
  return out;
}

function norm(s: string): string {
  return s.trim().toLowerCase();
}

function matchesQuery(row: BaseRow, q: string): boolean {
  const n = norm(q);
  if (!n) return true;
  return (
    row.ticker.toLowerCase().includes(n) ||
    row.name.toLowerCase().includes(n) ||
    (row.sector || "").toLowerCase().includes(n) ||
    (row.industry || "").toLowerCase().includes(n)
  );
}

function loadBaseRows(): BaseRow[] {
  const db = openSqliteNamed("governance.db", { readonly: false, wal: true });
  try {
    ensureCompanyMetricsFresh(db);
    const master = loadStockMaster();
    const rows = db
      .prepare(
        `
        WITH larger AS (
          SELECT
            dc.target_ticker AS ticker,
            COUNT(DISTINCT dc.connected_ticker) AS connected_companies,
            COUNT(DISTINCT CASE
              WHEN cm2.market_cap IS NOT NULL
               AND cm1.market_cap IS NOT NULL
               AND cm2.market_cap > cm1.market_cap
              THEN dc.connected_ticker
            END) AS larger_connected_companies,
            COUNT(DISTINCT CASE
              WHEN cm2.market_cap IS NOT NULL
               AND cm1.market_cap IS NOT NULL
               AND cm2.market_cap > cm1.market_cap
              THEN dc.person_id
            END) AS larger_connected_directors,
            MAX(CASE
              WHEN cm2.market_cap IS NOT NULL
               AND cm1.market_cap IS NOT NULL
               AND cm2.market_cap > cm1.market_cap
              THEN cm2.market_cap
            END) AS largest_connected_mcap
          FROM director_connections dc
          LEFT JOIN company_metrics cm1 ON cm1.ticker = dc.target_ticker
          LEFT JOIN company_metrics cm2 ON cm2.ticker = dc.connected_ticker
          GROUP BY dc.target_ticker
        )
        SELECT
          c.ticker,
          c.market,
          c.name,
          c.sector,
          COALESCE(NULLIF(c.sub_sector, ''), NULLIF(c.industry, ''), NULL) AS industry,
          cm.market_cap AS market_cap_cr,
          COALESCE(cc.total_directors, 0) AS total_directors,
          COALESCE(cc.externally_connected_directors, 0) AS externally_connected_directors,
          COALESCE(l.connected_companies, 0) AS connected_companies,
          COALESCE(l.larger_connected_companies, 0) AS larger_connected_companies,
          COALESCE(l.larger_connected_directors, 0) AS larger_connected_directors,
          l.largest_connected_mcap,
          cm.revenue_cagr_3y,
          cm.revenue_cagr_5y,
          cm.roce,
          cm.eps_cagr_3y,
          cm.eps_cagr_5y
        FROM companies c
        LEFT JOIN company_metrics cm ON cm.ticker = c.ticker
        LEFT JOIN company_connectivity cc ON cc.ticker = c.ticker
        LEFT JOIN larger l ON l.ticker = c.ticker
      `,
      )
      .all() as Array<{
      ticker: string;
      market: string;
      name: string;
      sector: string | null;
      industry: string | null;
      market_cap_cr: number | null;
      total_directors: number;
      externally_connected_directors: number;
      connected_companies: number;
      larger_connected_companies: number;
      larger_connected_directors: number;
      largest_connected_mcap: number | null;
      revenue_cagr_3y: number | null;
      revenue_cagr_5y: number | null;
      roce: number | null;
      eps_cagr_3y: number | null;
      eps_cagr_5y: number | null;
    }>;

    return rows.map((row) => {
      const sm = master.get(row.ticker.toUpperCase());
      return {
        ...row,
        sector: sm?.sector ?? row.sector,
        industry: sm?.industry ?? row.industry,
        external_share_pct:
          row.total_directors > 0
            ? Math.round((row.externally_connected_directors / row.total_directors) * 1000) / 10
            : null,
        revenue_cagr: row.revenue_cagr_3y ?? row.revenue_cagr_5y ?? null,
        eps_cagr: row.eps_cagr_3y ?? row.eps_cagr_5y ?? null,
      };
    });
  } finally {
    db.close();
  }
}

export function loadGovernanceIntelligence(
  opts?: QueryOpts,
): { rows: GovernanceIntelligenceRow[]; stats: GovernanceIntelligenceStats } {
  const q = (opts?.q || "").trim();
  const mcapMin = opts?.mcapMin ?? 0;
  const mcapMax = opts?.mcapMax ?? 1000;

  const base = loadBaseRows().filter((row) => {
    if (row.market_cap_cr == null) return false;
    if (mcapMin > 0 && row.market_cap_cr < mcapMin) return false;
    if (mcapMax != null && row.market_cap_cr > mcapMax) return false;
    return matchesQuery(row, q);
  });

  const boardScores = companyBoardScoresForTickers(base.map((row) => row.ticker));
  const rows0: GovernanceIntelligenceRow[] = base.map((row) => {
    const links = researchLinks(row.ticker, row.market, null);
    return {
      ...row,
      board_score: boardScores.get(row.ticker.toUpperCase()) ?? null,
      score: null,
      rank: null,
      scored: false,
      sc: links.sc,
      tv: links.tv,
      web: links.web,
    };
  });

  const scored = rows0.filter(
    (row) =>
      row.board_score != null &&
      row.revenue_cagr != null &&
      row.roce != null &&
      row.eps_cagr != null,
  );

  const largeConnRank = rankBy(scored, (row) => row.larger_connected_companies);
  const shareRank = rankBy(scored, (row) => row.external_share_pct ?? -1);
  const boardRank = rankBy(scored, (row) => row.board_score ?? -1);
  const revenueRank = rankBy(scored, (row) => row.revenue_cagr ?? -1);
  const roceRank = rankBy(scored, (row) => row.roce ?? -1);
  const epsRank = rankBy(scored, (row) => row.eps_cagr ?? -1);

  const ranked = scored
    .map((row) => ({
      ...row,
      scored: true,
      score:
        largeConnRank.get(row)! +
        shareRank.get(row)! +
        boardRank.get(row)! +
        revenueRank.get(row)! +
        roceRank.get(row)! +
        epsRank.get(row)!,
    }))
    .sort(
      (a, b) =>
        (a.score ?? 1e9) - (b.score ?? 1e9) ||
        (b.board_score ?? -1) - (a.board_score ?? -1) ||
        (b.market_cap_cr ?? -1) - (a.market_cap_cr ?? -1),
    )
    .map((row, i) => ({ ...row, rank: i + 1 }));

  const rankedByTicker = new Map(ranked.map((row) => [row.ticker, row]));
  const rows = rows0
    .map((row) => rankedByTicker.get(row.ticker) ?? row)
    .sort((a, b) => {
      if (a.rank != null && b.rank != null) return a.rank - b.rank;
      if (a.rank != null) return -1;
      if (b.rank != null) return 1;
      return (b.board_score ?? -1) - (a.board_score ?? -1) || (b.market_cap_cr ?? -1) - (a.market_cap_cr ?? -1);
    });

  return {
    rows,
    stats: {
      total: rows.length,
      ranked: ranked.length,
      with_board_score: rows.filter((row) => row.board_score != null).length,
      with_financials: rows.filter((row) => row.revenue_cagr != null && row.roce != null && row.eps_cagr != null).length,
      missing_revenue: rows.filter((row) => row.revenue_cagr == null).length,
      missing_roce: rows.filter((row) => row.roce == null).length,
      missing_eps: rows.filter((row) => row.eps_cagr == null).length,
    },
  };
}
