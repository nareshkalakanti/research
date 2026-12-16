import { zaubaUrl } from "./links";
import { openSqliteNamed } from "./sqlite-utils";

/**
 * Listed stocks (stock master: tracked and active) with no board seats in
 * governance.db, each with a Zaubacorp link to look the directors up by hand:
 * the company page when a CIN is on file, else a Google search that lands on it.
 */
export type MissingBoardRow = {
  ticker: string;
  name: string;
  market: string;
  industry: string | null;
  sector: string | null;
  mcap: number | null;
  website: string | null;
  zauba_url: string;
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

/** Registered name and CIN from governance.db (null when not saved). */
function governanceCompany(ticker: string): { name: string | null; cin: string | null } {
  return read(
    "governance.db",
    (d) =>
      (d.prepare(`SELECT name, cin FROM companies WHERE UPPER(ticker) = ?`).get(ticker.toUpperCase()) as
        | { name: string | null; cin: string | null }
        | undefined) ?? { name: null, cin: null },
    { name: null, cin: null },
  );
}

/** Zaubacorp link for one stock (Napkin's Board map when no board is on file). */
export function zaubaLinkFor(ticker: string, fallbackName?: string | null): string | null {
  const t = ticker.trim().toUpperCase();
  if (!t) return null;
  const gov = governanceCompany(t);
  const name =
    gov.name ||
    read(
      "stock_master.db",
      (d) => (d.prepare(`SELECT name FROM stocks WHERE UPPER(ticker) = ?`).get(t) as { name: string } | undefined)?.name ?? null,
      null as string | null,
    ) ||
    fallbackName ||
    null;
  return name ? zaubaUrl(name, gov.cin) : null;
}

export function loadMissingBoards(): MissingBoardRow[] {
  const withBoard = read(
    "governance.db",
    (d) => new Set((d.prepare(`SELECT DISTINCT UPPER(ticker) AS t FROM board_seats`).all() as Array<{ t: string }>).map((r) => r.t)),
    new Set<string>(),
  );
  const companies = read(
    "governance.db",
    (d) =>
      new Map(
        (d.prepare(`SELECT UPPER(ticker) AS t, name, cin FROM companies`).all() as Array<{ t: string; name: string | null; cin: string | null }>).map(
          (r) => [r.t, r],
        ),
      ),
    new Map<string, { t: string; name: string | null; cin: string | null }>(),
  );
  const mcap = read(
    "metrics.db",
    (d) =>
      new Map(
        (d.prepare(`SELECT UPPER(ticker) AS t, market_cap_cr AS m FROM stock_metrics WHERE market_cap_cr > 0`).all() as Array<{ t: string; m: number }>).map(
          (r) => [r.t, r.m],
        ),
      ),
    new Map<string, number>(),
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
  const stocks = read(
    "stock_master.db",
    (d) =>
      d
        .prepare(`SELECT UPPER(ticker) AS t, name, exchange, sector, industry FROM stocks WHERE tracked = 1 AND active = 1`)
        .all() as Array<{ t: string; name: string; exchange: string | null; sector: string | null; industry: string | null }>,
    [],
  );
  return stocks
    .filter((s) => !withBoard.has(s.t))
    .map((s) => {
      const gov = companies.get(s.t);
      const name = gov?.name || s.name || s.t;
      return {
        ticker: s.t,
        name: s.name || name,
        market: s.exchange || "NSE",
        industry: s.industry || null,
        sector: s.sector || null,
        mcap: mcap.get(s.t) ?? null,
        website: web.get(s.t) ?? null,
        zauba_url: zaubaUrl(name, gov?.cin),
      };
    })
    .sort((a, b) => (b.mcap ?? -1) - (a.mcap ?? -1) || a.ticker.localeCompare(b.ticker));
}
