"use client";

import { useEffect, useMemo, useState } from "react";
import { PageHead } from "@/components/FilterBar";
import { applyStockFilter, StockFilterBar, useStockFilter } from "@/components/StockFilterBar";
import { napkinUrl, tradingviewUrl, websiteUrl } from "@/lib/links";

type Row = {
  ticker: string;
  name: string;
  market: string;
  industry: string | null;
  sector: string | null;
  mcap: number | null;
  website: string | null;
  zauba_url: string;
};

const PAGE = 200;
const cr = (v: number | null) => (v == null ? "—" : `₹${Math.round(v).toLocaleString("en-IN")} Cr`);

/** Gov · Missing boards: tracked stocks with no board of directors saved, each with a Zaubacorp link. */
export function MissingBoardsPanel() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [f, setF] = useStockFilter("missing-boards");

  useEffect(() => {
    let live = true;
    fetch("/api/governance-map?view=missing-boards")
      .then((r) => r.json())
      .then((j) => {
        if (!live) return;
        if (j.error) setError(String(j.error));
        else setRows(j.rows as Row[]);
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, []);

  const filterRows = useMemo(
    () => (rows ?? []).map((r) => ({ mcap: r.mcap, industry: r.industry, market: r.market })),
    [rows],
  );
  const list = useMemo(
    () => applyStockFilter(rows ?? [], f, (r) => ({ mcap: r.mcap, industry: r.industry, market: r.market })),
    [rows, f],
  );

  if (error) return <div className="vx-card vx-empty vx-msg--err">Could not load: {error}</div>;
  if (!rows) return <div className="vx-card vx-empty">Loading…</div>;

  return (
    <div>
      <PageHead
        title="Missing boards"
        sub={
          <>
            <b>{list.length.toLocaleString("en-IN")}</b> of {rows.length.toLocaleString("en-IN")} tracked stocks with no board of directors saved
          </>
        }
      />
      <StockFilterBar value={f} onChange={setF} rows={filterRows} />
      <table className="vx-table mc-table">
        <thead>
          <tr>
            <th>Stock</th>
            <th>Industry</th>
            <th className="num">Market cap</th>
            <th>Board</th>
          </tr>
        </thead>
        <tbody>
          {list.slice(0, shown).map((r) => {
            const web = websiteUrl(r.website);
            return (
              <tr key={r.ticker}>
                <td>
                  <a className="vx-co" href={tradingviewUrl(r.ticker, r.market)} target="_blank" rel="noopener noreferrer">
                    {r.name}
                  </a>
                  <span className="vx-sub">
                    {r.ticker} · {r.market}
                    <a className="np-chip" href={napkinUrl(r.ticker)} target="_blank" rel="noopener noreferrer" title="Open in Napkin">
                      NP
                    </a>
                    {web ? (
                      <a className="np-chip" href={web} target="_blank" rel="noopener noreferrer" title={r.website ?? ""}>
                        Web
                      </a>
                    ) : null}
                  </span>
                </td>
                <td>
                  {r.industry ?? "—"}
                  {r.sector && r.sector !== r.industry ? <small className="ind-sector">{r.sector}</small> : null}
                </td>
                <td className="num">{cr(r.mcap)}</td>
                <td>
                  <a href={r.zauba_url} target="_blank" rel="noopener noreferrer">
                    Zaubacorp ↗
                  </a>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {list.length > shown ? (
        <button type="button" className="cm-more" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, list.length - shown)} more of {(list.length - shown).toLocaleString("en-IN")}
        </button>
      ) : null}
    </div>
  );
}
