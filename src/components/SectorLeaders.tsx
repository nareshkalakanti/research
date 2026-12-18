"use client";

import { Fragment, useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import { napkinUrl, tradingviewUrl } from "@/lib/links";

/**
 * Micro Monopolies › Leaders: the top sub-sectors over 1Y, 6M, 3M and 1M, the
 * ones that rank high on 6M, 3M and 1Y, and their stocks by Value › Ranking.
 */

const PERIODS = ["1Y", "6M", "3M", "1M"] as const;
type CardPeriod = (typeof PERIODS)[number];
type Period = CardPeriod;
const WEIGHTS: Record<CardPeriod, number> = { "1Y": 20, "6M": 50, "3M": 30, "1M": 0 };

type Sub = {
  id: string;
  label: string;
  sector: string;
  med: Record<Period, number | null>;
  pct: Record<Period, number | null>;
  n: Record<Period, number>;
  up: Record<Period, number>;
  rank: Record<Period, number>;
  score: number;
  stage?: Stage | null;
};

type Stage = "emerging" | "established" | "fading";
const STAGES: Record<Stage, { label: string; title: string }> = {
  emerging: { label: "Emerging", title: "3M rank 20+ places ahead of its 6M rank, inside the 3M top 50: new money coming in, the early entry" },
  established: { label: "Established", title: "In the top 20 on both 6M and 3M: the move is on, a hold" },
  fading: { label: "Fading", title: "In the 6M top 20 but out of the 3M top 20: momentum slowing, careful adding" },
};

type Stock = {
  t: string;
  name: string;
  market: string;
  mcap: number | null;
  sales3y: number;
  roce3y: number;
  pb: number | null;
  rank: number;
  total: number;
  ret: Record<Period, number | null>;
};

type Leader = Sub & { stocks: Stock[]; ranked: number; members: number };

/** The leaders table: the combined score, or one period on its own. */
const LISTS = [
  { id: "all", label: "Combined", title: "Weighted 6M 50% · 3M 30% · 1Y 20%, up over 1Y" },
  { id: "1Y", label: "1Y", title: "Top on the 1Y return alone" },
  { id: "6M", label: "6M", title: "Top on the 6M return alone" },
  { id: "3M", label: "3M", title: "Top on the 3M return alone" },
  { id: "1M", label: "1M", title: "Top on the 1M return alone" },
] as const;
type ListId = (typeof LISTS)[number]["id"];

type Data = {
  as_of: string;
  eligible: number;
  minN: number;
  periods: Record<CardPeriod, Sub[]>;
  leaders: Leader[];
  byPeriod?: Partial<Record<Exclude<ListId, "all">, Leader[]>>;
  /** Trends: Nifty 500 return by period. */
  bench?: Partial<Record<Period, number | null>>;
};

function pct(n: number | null | undefined, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const r = Number(n.toFixed(digits));
  return `${r > 0 ? "+" : ""}${r === 0 ? 0 : r.toFixed(digits)}%`;
}

const tone = (n: number | null | undefined) => (n == null ? "" : Math.round(n) > 0 ? "pos" : Math.round(n) < 0 ? "neg" : "");

function subTitle(s: Sub, r: Period, of: number, trend = false, bench?: number | null): string {
  const lead = s.med[r] != null && bench != null ? ` · ${pct(s.med[r]! - bench, 1)} vs Nifty 500 (${pct(bench, 1)})` : "";
  return [
    `${s.label}${s.sector ? ` · ${s.sector}` : ""}`,
    trend
      ? `${r}: basket return ${pct(s.med[r], 1)}${lead}, #${s.rank[r]} of ${of} · ${s.up[r]} of ${s.n[r]} stocks up`
      : `${r}: median stock ${pct(s.med[r], 1)}, #${s.rank[r]} of ${of}`,
    ...(trend ? [] : [`Basket return ${pct(s.pct[r], 1)} · ${s.up[r]} of ${s.n[r]} stocks up`]),
  ].join("\n");
}

/** Business group tags (Governance map), as Signals tags a stock; `skip` leaves out the group the row is already under. */
export function BusinessGroupTags({ names, skip }: { names?: string[]; skip?: string }) {
  const list = (names ?? []).filter((n) => n !== skip);
  if (!list.length) return null;
  return (
    <>
      {list.map((n) => (
        <span key={n} className="result-tag tag-bgroup" title={`Business group: ${n}`}>
          {n}
        </span>
      ))}
    </>
  );
}

export default function SectorLeaders({
  weight,
  minN,
  capQs,
  filterWords,
  source = "screener",
  groupsOf,
  trend = false,
}: {
  weight: string;
  minN: number;
  capQs: string;
  filterWords: string;
  source?: "screener" | "stockscans" | "groups";
  /** Ticker → business group names, for the stock rows' group tags. */
  groupsOf?: Record<string, string[]>;
  /** Trends › Leaders: the Trends industry baskets, ranked on their card returns. */
  trend?: boolean;
}) {
  const grp = source === "groups";
  const sub = source === "stockscans" ? "industry" : source === "groups" ? "business group" : "sub-sector";
  const subs = source === "stockscans" ? "industries" : source === "groups" ? "business groups" : "sub-sectors";
  const [data, setData] = useState<Data | null>(null);
  const [list, setList] = useState<ListId>("all");
  const [err, setErr] = useState("");
  // The period set is in the key, so data loaded for other periods is never read with these.
  const key = `${PERIODS.join(",")}|${weight}|${minN}|${capQs}`;
  const [loadedKey, setLoadedKey] = useState("");
  useEffect(() => {
    let live = true;
    fetch(`/api/sector-rotation?leaders=1&weight=${weight}&minN=${minN}${capQs}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: Data & { ok?: boolean; error?: string }) => {
        if (!live) return;
        if (j.ok === false) throw new Error(j.error || "Could not load leaders");
        setErr("");
        setData(j);
        setLoadedKey(key);
      })
      .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [weight, minN, capQs, key]);

  if (err) return <p className="table-meta">{err}</p>;
  if (!data || loadedKey !== key || !PERIODS.every((r) => data.periods?.[r])) return <Loading label={`Ranking ${subs}`} variant="block" />;
  const leaderIds = new Set(data.leaders.map((l) => l.id));
  const cols: readonly Period[] = PERIODS;
  const rows = list === "all" ? data.leaders : (data.byPeriod?.[list] ?? []);
  const how = [
    grp
      ? `Business groups (Governance map) ranked on all their companies, with ${data.minN}+ stocks priced over all four periods (${data.eligible} groups). Stocks shown: ${filterWords}.`
      : trend
      ? `Trends industries ${filterWords}, with ${data.minN}+ stocks and a return over all four periods (${data.eligible} industries).`
      : `${source === "stockscans" ? "Stocks Scan industries" : "Screener sub-sectors"} ${filterWords}, with ${data.minN}+ stocks priced over all four periods (${data.eligible} ${subs}).`,
    trend
      ? "Ranked on the basket return, the same figure as the cards and their Top 20."
      : "Ranked on the median stock's return, so one runaway stock can't carry a small basket.",
    trend
      ? `Each period lists only baskets with ${data.minN}+ stocks priced over it and 60%+ of them up. Leaders need that on 6M, 3M and 1Y with 3+ stocks priced, the basket up over 1Y, and beating the Nifty 500 on 6M and 3M.\nStage: Established (top 20 on 6M and 3M) · Emerging (3M rank 20+ places ahead of 6M, in the 3M top 50) · Fading (6M top 20, out of the 3M top 20).`
      : "Leaders also need their median stock up over 1Y.",
    `Leader score: percentile rank on each period, weighted ${(["6M", "3M", "1Y"] as const).map((r) => `${r} ${WEIGHTS[r]}%`).join(" · ")}; 1M not scored (100 = first on all three).`,
    `Stocks: Value › Ranking inside the ${sub} (Sales 3Y, ROCE 3Y and P/B ranked, the three ranks added; lower is better).`,
  ].join("\n");

  return (
    <div className="sl">
      <p className="rot-muted sl-head" title={how}>
        As of {data.as_of} · {data.eligible} {subs} with {data.minN}+ stocks{grp ? " (all market caps)" : ""} · {grp ? `stocks shown ${filterWords}` : filterWords} · ranked on {trend ? "basket return, as the cards, 60%+ stocks up" : "median stock return"}
        {trend && data.bench ? ` · Nifty 500 ${PERIODS.map((r) => `${r} ${pct(data.bench?.[r])}`).join(", ")}` : ""}
      </p>

      <div className="sl-periods">
        {PERIODS.map((r) => (
          <div key={r} className="sl-col">
            <h3 className="sl-col-h">{r}</h3>
            <ol className="sl-list">
              {data.periods[r].map((s) => (
                <li key={s.id} className={leaderIds.has(s.id) ? "is-leader" : ""} title={subTitle(s, r, data.eligible, trend, data.bench?.[r])}>
                  <span className="sl-name">{s.label}</span>
                  <span className={`sl-pct ${tone(s.med[r])}`}>{pct(s.med[r])}</span>
                  <span className="sl-up">
                    {s.up[r]}/{s.n[r]}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>

      <div className="sl-list-head">
        <h3 className="sl-sec" title={how}>
          {list === "all" ? "Leaders across 6M, 3M and 1Y" : `Leaders on ${list}`}
        </h3>
        <div className="rot-seg rot-seg--quiet" role="group" aria-label="Leaders list">
          {LISTS.map((x) => (
            <button key={x.id} type="button" className={list === x.id ? "on" : ""} aria-pressed={list === x.id} onClick={() => setList(x.id)} title={x.title}>
              {x.label}
            </button>
          ))}
        </div>
      </div>
      {!rows.length ? (
        <p className="rot-muted">
          {list !== "all"
            ? `No ${sub} on ${list} ${filterWords}.`
            : grp
            ? `No leading business group has a company ${filterWords}. Widen the market cap range.`
            : `No leader ${filterWords}: ${data.eligible ? `of the ${data.eligible} ${subs} with ${data.minN}+ stocks, none is up over 1Y${trend ? " with 60%+ of its stocks up and beating the Nifty 500" : ""}` : `no ${sub} has ${data.minN}+ stocks`}. Widen the market cap range or the board.`}
        </p>
      ) : (
      <div className="vx-scroll">
        <table className="vx-table sl-table">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>{source === "stockscans" ? "Industry" : source === "groups" ? "Business group" : "Sub-sector"} / stock</th>
              {cols.map((r) => (
                <th key={r} className="num" title={`${trend ? "Basket return" : "Median stock return"}, ${r} (stock rows: the stock's own return)`}>
                  {r}
                </th>
              ))}
              <th className="num" title={`Leader score (${sub}) · Value rank in its ${sub} (stock)`}>
                Score / V
              </th>
              <th className="num">Mcap</th>
              <th className="num" title="Sales growth, 3-year">
                Sales 3Y
              </th>
              <th className="num" title="Return on capital employed, 3-year">
                ROCE 3Y
              </th>
              <th className="num">P/B</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((l, i) => (
              <Fragment key={l.id}>
                <tr className="sl-lead">
                  <td className="num">{i + 1}</td>
                  <td title={`${l.sector}\n${l.n["1Y"]} stocks priced over 1Y · ${l.ranked} of ${l.members} have Sales 3Y, ROCE 3Y and P/B`}>
                    <strong>{l.label}</strong> <span className="sl-sector">{l.sector}</span>
                    {l.stage ? (
                      <span className="result-tag sl-stage" title={STAGES[l.stage].title}>
                        {STAGES[l.stage].label}
                      </span>
                    ) : null}
                  </td>
                  {cols.map((r) => (
                    <td key={r} className={`num ${tone(l.med[r])}`} title={subTitle(l, r, data.eligible, trend, data.bench?.[r])}>
                      {pct(l.med[r])}
                      <small className="sl-rk">#{l.rank[r]}</small>
                    </td>
                  ))}
                  <td className="num">
                    <strong>{Math.round(l.score)}</strong>
                  </td>
                  <td colSpan={5} />
                </tr>
                {l.stocks.length ? (
                  l.stocks.map((s) => (
                    <tr key={s.t} className="sl-stock">
                      <td />
                      <td>
                        <a className="sl-stock-name" href={tradingviewUrl(s.t, s.market)} target="_blank" rel="noopener noreferrer" title={s.name}>
                          {s.name}
                        </a>{" "}
                        <a className="np-chip sl-np" href={napkinUrl(s.t)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                          NP
                        </a>
                        <BusinessGroupTags names={groupsOf?.[s.t]} skip={grp ? l.label : undefined} />
                        {s.market && s.market !== "NSE" ? <span className="sl-sector"> {s.market}</span> : null}
                      </td>
                      {cols.map((r) => (
                        <td key={r} className={`num ${tone(s.ret[r])}`}>
                          {pct(s.ret[r])}
                        </td>
                      ))}
                      <td
                        className="num"
                        title={`Value rank ${s.rank} of ${l.ranked} in ${l.label} (score ${s.total}, lower is better)`}
                      >
                        V{s.rank}/{l.ranked}
                      </td>
                      <td className="num">{s.mcap == null ? "—" : `₹${Math.round(s.mcap).toLocaleString("en-IN")} Cr`}</td>
                      <td className={`num ${tone(s.sales3y)}`}>{pct(s.sales3y)}</td>
                      <td className="num">{pct(s.roce3y)}</td>
                      <td className="num">{s.pb == null ? "neg." : s.pb.toFixed(2)}</td>
                      <td className="sl-acts">
                        <ReviewPlusButton ticker={s.t} />
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr className="sl-stock">
                    <td />
                    <td colSpan={7 + cols.length} className="rot-muted">
                      No stock here has Sales 3Y, ROCE 3Y and P/B yet
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}
