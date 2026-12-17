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
type Period = (typeof PERIODS)[number];
const WEIGHTS: Record<Period, number> = { "1Y": 20, "6M": 50, "3M": 30, "1M": 0 };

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

type Data = { as_of: string; eligible: number; minN: number; periods: Record<Period, Sub[]>; leaders: Leader[] };

function pct(n: number | null | undefined, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const r = Number(n.toFixed(digits));
  return `${r > 0 ? "+" : ""}${r === 0 ? 0 : r.toFixed(digits)}%`;
}

const tone = (n: number | null | undefined) => (n == null ? "" : Math.round(n) > 0 ? "pos" : Math.round(n) < 0 ? "neg" : "");

function subTitle(s: Sub, r: Period, of: number): string {
  return [
    `${s.label} · ${s.sector}`,
    `${r}: median stock ${pct(s.med[r], 1)}, #${s.rank[r]} of ${of}`,
    `Basket return ${pct(s.pct[r], 1)} · ${s.up[r]} of ${s.n[r]} stocks up`,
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
}: {
  weight: string;
  minN: number;
  capQs: string;
  filterWords: string;
  source?: "screener" | "stockscans" | "groups";
  /** Ticker → business group names, for the stock rows' group tags. */
  groupsOf?: Record<string, string[]>;
}) {
  const grp = source === "groups";
  const sub = source === "stockscans" ? "industry" : source === "groups" ? "business group" : "sub-sector";
  const subs = source === "stockscans" ? "industries" : source === "groups" ? "business groups" : "sub-sectors";
  const [data, setData] = useState<Data | null>(null);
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
  const how = [
    grp
      ? `Business groups (Governance map) ranked on all their companies, with ${data.minN}+ stocks priced over all four periods (${data.eligible} groups). Stocks shown: ${filterWords}.`
      : `${source === "stockscans" ? "Stocks Scan industries" : "Screener sub-sectors"} ${filterWords}, with ${data.minN}+ stocks priced over all four periods (${data.eligible} ${subs}).`,
    "Ranked on the median stock's return, so one runaway stock can't carry a small basket.",
    "Leaders also need their median stock up over 1Y.",
    `Leader score: percentile rank on each period, weighted ${(["6M", "3M", "1Y"] as const).map((r) => `${r} ${WEIGHTS[r]}%`).join(" · ")}; 1M not scored (100 = first on all three).`,
    `Stocks: Value › Ranking inside the ${sub} (Sales 3Y, ROCE 3Y and P/B ranked, the three ranks added; lower is better).`,
  ].join("\n");

  return (
    <div className="sl">
      <p className="rot-muted sl-head" title={how}>
        As of {data.as_of} · {data.eligible} {subs} with {data.minN}+ stocks{grp ? " (all market caps)" : ""} · {grp ? `stocks shown ${filterWords}` : filterWords} · ranked on median stock return
      </p>

      <div className="sl-periods">
        {PERIODS.map((r) => (
          <div key={r} className="sl-col">
            <h3 className="sl-col-h">{r}</h3>
            <ol className="sl-list">
              {data.periods[r].map((s) => (
                <li key={s.id} className={leaderIds.has(s.id) ? "is-leader" : ""} title={subTitle(s, r, data.eligible)}>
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

      <h3 className="sl-sec" title={how}>
        Leaders across 6M, 3M and 1Y
      </h3>
      {!data.leaders.length ? (
        <p className="rot-muted">
          {grp
            ? `No leading business group has a company ${filterWords}. Widen the market cap range.`
            : `No leader ${filterWords}: ${data.eligible ? `of the ${data.eligible} ${subs} with ${data.minN}+ stocks, none has its median stock up over 1Y` : `no ${sub} has ${data.minN}+ stocks`}. Widen the market cap range or the board.`}
        </p>
      ) : (
      <div className="vx-scroll">
        <table className="vx-table sl-table">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>{source === "stockscans" ? "Industry" : source === "groups" ? "Business group" : "Sub-sector"} / stock</th>
              {PERIODS.map((r) => (
                <th key={r} className="num" title={`Median stock return, ${r} (stock rows: the stock's own return)`}>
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
            {data.leaders.map((l, i) => (
              <Fragment key={l.id}>
                <tr className="sl-lead">
                  <td className="num">{i + 1}</td>
                  <td title={`${l.sector}\n${l.n["1Y"]} stocks priced over 1Y · ${l.ranked} of ${l.members} have Sales 3Y, ROCE 3Y and P/B`}>
                    <strong>{l.label}</strong> <span className="sl-sector">{l.sector}</span>
                  </td>
                  {PERIODS.map((r) => (
                    <td key={r} className={`num ${tone(l.med[r])}`} title={subTitle(l, r, data.eligible)}>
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
                        <BusinessGroupTags names={groupsOf?.[s.t]} skip={grp ? l.label : undefined} />
                        {s.market && s.market !== "NSE" ? <span className="sl-sector"> {s.market}</span> : null}
                      </td>
                      {PERIODS.map((r) => (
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
                        <a className="np-chip" href={napkinUrl(s.t)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                          NP
                        </a>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr className="sl-stock">
                    <td />
                    <td colSpan={11} className="rot-muted">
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
