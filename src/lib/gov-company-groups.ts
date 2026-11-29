/**
 * Governance business groups (`company_groups` in governance.db).
 * Used by Value / Complexity filters (checkbox MultiPick like industries).
 */
import { openSqliteNamed } from "@/lib/sqlite-utils";

export type GovGroupOpt = {
  key: string;
  name: string;
  /** Tickers in the group (governance table). */
  n: number;
};

export type GovGroupMembership = {
  key: string;
  name: string;
};

/** Ticker → primary group; groups list sorted by name. */
export type GovCompanyGroupIndex = {
  groups: GovGroupOpt[];
  byTicker: Map<string, GovGroupMembership>;
};

let cached: { at: number; index: GovCompanyGroupIndex } | null = null;
const CACHE_MS = 60_000;

export function loadGovCompanyGroupIndex(opts?: { force?: boolean }): GovCompanyGroupIndex {
  if (!opts?.force && cached && Date.now() - cached.at < CACHE_MS) return cached.index;

  const byTicker = new Map<string, GovGroupMembership>();
  const counts = new Map<string, { name: string; n: number }>();

  try {
    const db = openSqliteNamed("governance.db", { readonly: true, wal: true });
    try {
      const rows = db
        .prepare(
          `SELECT UPPER(TRIM(ticker)) AS t,
                  TRIM(group_key) AS k,
                  TRIM(COALESCE(NULLIF(group_name, ''), group_key)) AS name
           FROM company_groups
           WHERE ticker IS NOT NULL AND TRIM(ticker) <> ''
             AND group_key IS NOT NULL AND TRIM(group_key) <> ''`,
        )
        .all() as Array<{ t: string; k: string; name: string }>;

      for (const r of rows) {
        if (!r.t || !r.k) continue;
        const name = (r.name || r.k).trim() || r.k;
        const c = counts.get(r.k) ?? { name, n: 0 };
        c.n += 1;
        if (name && (!c.name || c.name === r.k)) c.name = name;
        counts.set(r.k, c);
        // One primary group per ticker (first seen; stable enough for filters).
        if (!byTicker.has(r.t)) byTicker.set(r.t, { key: r.k, name });
      }
    } finally {
      db.close();
    }
  } catch {
    /* missing db */
  }

  const groups = [...counts.entries()]
    .map(([key, v]) => ({ key, name: v.name, n: v.n }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));

  const index: GovCompanyGroupIndex = { groups, byTicker };
  cached = { at: Date.now(), index };
  return index;
}

/** Ranked counts for groups that intersect a ticker set (e.g. Value / Complexity universe). */
export function govGroupsForUniverse(
  tickers: Iterable<string>,
  isRanked?: (t: string) => boolean,
): Array<GovGroupOpt & { ranked: number }> {
  const index = loadGovCompanyGroupIndex();
  const want = new Set(
    [...tickers].map((t) => t.trim().toUpperCase()).filter(Boolean),
  );
  const agg = new Map<string, { name: string; n: number; ranked: number }>();

  for (const t of want) {
    const m = index.byTicker.get(t);
    if (!m) continue;
    const e = agg.get(m.key) ?? { name: m.name, n: 0, ranked: 0 };
    e.n += 1;
    if (isRanked?.(t)) e.ranked += 1;
    agg.set(m.key, e);
  }

  return [...agg.entries()]
    .map(([key, v]) => ({ key, name: v.name, n: v.n, ranked: v.ranked }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

export function govGroupForTicker(ticker: string): GovGroupMembership | null {
  const t = ticker.trim().toUpperCase();
  if (!t) return null;
  return loadGovCompanyGroupIndex().byTicker.get(t) ?? null;
}
