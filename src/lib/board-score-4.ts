/**
 * Simple board score (0–4) from data already in governance.db — read only.
 *
 *   Outside board experience 0–2 : other listed-company seats held by current directors
 *                                  (0 seats → 0, 1–4 → 1, 5+ → 2)
 *   Board structure 0–2          : independent directors > 50% or an independent chairperson → 2,
 *                                  ≥ one-third → 1, below one-third → 0
 *
 * Missing data is Incomplete, never 0. The resignation warning only says that a director recorded as
 * independent left the board within the window — the app has no resignation reasons.
 * Deliberately separate from the 10-point historical study in data/board-history/.
 */
import { loadStockMaster } from "./stock-master";
import { openSqliteNamed } from "./sqlite-utils";

export type BoardScore4Row = {
  ticker: string;
  market: string;
  name: string;
  sector: string | null;
  industry: string | null;
  market_cap_cr: number | null;
  ltp: number | null;
  total_directors: number;
  independent_directors: number;
  unclassified_directors: number;
  independent_chair: boolean;
  outside_listed_seats: number;
  outside_score: number | null;
  structure_score: number | null;
  board_score_4: number | null;
  resigned_independent: { name: string; detected_at: string }[];
  data_status: "Complete" | "Incomplete";
  data_note: string | null;
  board_as_of: string | null;
};

export type BoardScore4Result = {
  rows: BoardScore4Row[];
  tracking_since: string | null;
  window_days: number;
};

const WINDOW_DAYS = 365;

/** independent / not independent / unknown, from the seat's category + designation text. */
function classify(category: string | null, designation: string | null): "independent" | "other" | "unknown" {
  const text = `${category ?? ""} ${designation ?? ""}`;
  if (/non[\s-]*independent/i.test(text)) return "other";
  if (/independent/i.test(text)) return "independent";
  if ((category ?? "").trim()) return "other"; // Executive / Non-Executive / Nominee / Promoter etc.
  if (/executive|managing|whole[\s-]*time|nominee|promoter|\bmd\b|\bceo\b/i.test(designation ?? "")) return "other";
  return "unknown";
}

const outsideBand = (seats: number) => (seats >= 5 ? 2 : seats >= 1 ? 1 : 0);

export function loadBoardScore4(opts?: { mcapMin?: number | null; mcapMax?: number | null }): BoardScore4Result {
  const mcapMin = opts?.mcapMin ?? 0;
  const mcapMax = opts?.mcapMax ?? null;
  const db = openSqliteNamed("governance.db", { readonly: true, autoRecover: false });
  try {
    const companies = db
      .prepare(
        `SELECT c.ticker, c.market, c.name, c.sector,
                COALESCE(NULLIF(c.sub_sector, ''), NULLIF(c.industry, '')) AS industry,
                cm.market_cap AS market_cap_cr, cm.current_price AS ltp
           FROM companies c
           LEFT JOIN company_metrics cm ON cm.ticker = c.ticker
          WHERE EXISTS (SELECT 1 FROM board_seats b WHERE b.ticker = c.ticker)`,
      )
      .all() as { ticker: string; market: string; name: string; sector: string | null; industry: string | null; market_cap_cr: number | null; ltp: number | null }[];

    const seats = db
      .prepare(
        `SELECT bs.ticker, bs.person_id, bs.designation, bs.category, bs.as_of, dn.company_count
           FROM board_seats bs
           JOIN director_network dn ON dn.person_id = bs.person_id`,
      )
      .all() as { ticker: string; person_id: string; designation: string | null; category: string | null; as_of: string | null; company_count: number }[];

    const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString();
    const exits = db
      .prepare(
        `SELECT e.ticker, e.director_name, e.detected_at
           FROM board_seat_events e
          WHERE e.event_type = 'resigned'
            AND e.detected_at >= ?
            AND (e.old_category LIKE '%Independent%' OR e.old_designation LIKE '%Independent%')
            AND (COALESCE(e.old_category, '') || ' ' || COALESCE(e.old_designation, '')) NOT LIKE '%Non%Independent%'
            AND NOT EXISTS (SELECT 1 FROM board_seats b WHERE b.ticker = e.ticker AND b.person_id = e.person_id)`,
      )
      .all(since) as { ticker: string; director_name: string; detected_at: string }[];
    const trackingSince =
      (db.prepare("SELECT MIN(detected_at) AS d FROM board_seat_events").get() as { d: string | null } | undefined)?.d ?? null;

    const byTicker = new Map<string, typeof seats>();
    for (const s of seats) {
      const k = s.ticker.toUpperCase();
      (byTicker.get(k) ?? byTicker.set(k, []).get(k)!).push(s);
    }
    const exitsBy = new Map<string, { name: string; detected_at: string }[]>();
    for (const e of exits) {
      const k = e.ticker.toUpperCase();
      (exitsBy.get(k) ?? exitsBy.set(k, []).get(k)!).push({ name: e.director_name, detected_at: e.detected_at });
    }

    const master = loadStockMaster();
    const rows: BoardScore4Row[] = [];
    for (const c of companies) {
      if (c.market_cap_cr == null) continue;
      if (mcapMin > 0 && c.market_cap_cr < mcapMin) continue;
      if (mcapMax != null && c.market_cap_cr > mcapMax) continue;
      const board = byTicker.get(c.ticker.toUpperCase()) ?? [];
      const people = new Map<string, (typeof board)[number]>();
      for (const s of board) if (!people.has(s.person_id)) people.set(s.person_id, s);
      const list = [...people.values()];
      const total = list.length;
      let independent = 0;
      let unknown = 0;
      let independentChair = false;
      let outside = 0;
      let asOf: string | null = null;
      for (const s of list) {
        const k = classify(s.category, s.designation);
        if (k === "independent") independent += 1;
        if (k === "unknown") unknown += 1;
        if (k === "independent" && /chair/i.test(s.designation ?? "")) independentChair = true;
        outside += Math.max(0, (s.company_count ?? 1) - 1);
        if (s.as_of && (!asOf || s.as_of > asOf)) asOf = s.as_of;
      }
      const outsideScore = total > 0 ? outsideBand(outside) : null;
      let structureScore: number | null = null;
      let note: string | null = null;
      if (total === 0) note = "No directors on record";
      else if (unknown > 0) note = `${unknown} of ${total} directors have no independent / executive category`;
      else structureScore = independent * 2 > total || independentChair ? 2 : independent * 3 >= total ? 1 : 0;
      const complete = outsideScore != null && structureScore != null;
      const sm = master.get(c.ticker.toUpperCase());
      rows.push({
        ticker: c.ticker,
        market: c.market,
        name: c.name,
        sector: sm?.sector ?? c.sector,
        industry: sm?.industry ?? c.industry,
        market_cap_cr: c.market_cap_cr,
        ltp: c.ltp,
        total_directors: total,
        independent_directors: independent,
        unclassified_directors: unknown,
        independent_chair: independentChair,
        outside_listed_seats: outside,
        outside_score: outsideScore,
        structure_score: structureScore,
        board_score_4: complete ? outsideScore! + structureScore! : null,
        resigned_independent: exitsBy.get(c.ticker.toUpperCase()) ?? [],
        data_status: complete ? "Complete" : "Incomplete",
        data_note: note,
        board_as_of: asOf,
      });
    }
    rows.sort(
      (a, b) =>
        (b.board_score_4 ?? -1) - (a.board_score_4 ?? -1) || (b.market_cap_cr ?? 0) - (a.market_cap_cr ?? 0),
    );
    return { rows, tracking_since: trackingSince, window_days: WINDOW_DAYS };
  } finally {
    db.close();
  }
}
