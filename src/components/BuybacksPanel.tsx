"use client";

import { useEffect, useState } from "react";
import { PageHead } from "@/components/FilterBar";
import { BUYBACK_APPLY_PCT, buybackCalc } from "@/lib/buyback-calc";
import type { BuybackField, BuybackRow, BuybackStatus } from "@/lib/buybacks";

/**
 * Buybacks — the user's buyback sheet as a page: type the inputs, the page works out
 * acceptance ratios and expected returns for General and Small shareholders.
 */

const INPUTS: Array<{ f: BuybackField; head: string; tip: string; suffix?: string; w: string }> = [
  { f: "buyback_pct", head: "Buyback %", tip: "Buyback size as % of the company's shares", suffix: "%", w: "3.6em" },
  { f: "small_pct", head: "Small holding", tip: "Approx. % of shares held by small shareholders (holding up to ₹2 lakh)", suffix: "%", w: "3.6em" },
  { f: "participation_pct", head: "Participation", tip: "Share of eligible holders expected to tender", suffix: "%", w: "3.2em" },
  { f: "type", head: "Type", tip: "Tender or Market", w: "4.6em" },
  { f: "pre_price", head: "Pre record date price", tip: "Price when the buyback was announced (before the record date)", w: "4.6em" },
  { f: "buyback_price", head: "Buyback price", tip: "Price the company pays per share", w: "4.6em" },
  { f: "record_date", head: "Record date", tip: "Hold shares on this date to be eligible", w: "6.4em" },
  { f: "post_price", head: "Price post buyback", tip: "Expected price for the shares not accepted", w: "4.6em" },
];

const STEPS = [
  "Search buyback",
  "Market / Tender offer",
  "Buyback size, Buyback price",
  "Small shareholding",
  "Record date",
  "Calculate returns",
  `If return > ${BUYBACK_APPLY_PCT}%, find offer dates and apply`,
];

const pct = (v: number | null, sign = false) =>
  v == null || !Number.isFinite(v) ? "—" : `${sign && v > 0 ? "+" : ""}${v.toFixed(2)}%`;

type FetchResult = {
  ok: boolean;
  blocked?: boolean;
  error?: string;
  added?: BuybackRow[];
  skipped?: Array<{ symbol: string; why: string }>;
  left?: number;
  sourceErrors?: string[];
};
type FetchJob = { running: boolean; startedAt: string; step: string; result: FetchResult | null };

export function BuybacksPanel() {
  const [rows, setRows] = useState<BuybackRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [fetching, setFetching] = useState(false);
  const [fetchNote, setFetchNote] = useState<{ text: string; tip: string } | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/buybacks", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok: boolean; rows?: BuybackRow[]; error?: string }) => {
        if (!live) return;
        if (j.ok && j.rows) setRows(j.rows);
        else setError(j.error ?? "Could not load buybacks");
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, []);

  const post = async (body: object): Promise<{ ok: boolean; row?: BuybackRow; error?: string }> => {
    const r = await fetch("/api/buybacks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return r.json();
  };

  const save = (id: number, field: BuybackField, value: string | null) => {
    void post({ id, field, value }).then((j) => {
      if (j.ok && j.row) {
        setRows((rs) => rs?.map((r) => (r.id === id ? j.row! : r)) ?? rs);
        setError(null);
      } else setError(`Not saved: ${j.error ?? "error"}`);
    });
  };

  /** Read the last 90 days of NSE buyback filings; new tender buybacks come back as Active rows. */
  const showResult = (r: FetchResult) => {
    if (!r.ok) {
      setFetchNote({
        text: r.blocked ? "NSE blocked the request — try again in a minute." : `Fetch failed: ${r.error ?? "error"}`,
        tip: r.error ?? "",
      });
      return;
    }
    const added = r.added ?? [];
    const skipped = r.skipped ?? [];
    const parts = [added.length ? `Added ${added.map((x) => x.stock).join(", ")}` : "No new tender buybacks"];
    if (skipped.length) parts.push(`${skipped.length} skipped`);
    if (r.left) parts.push(`${r.left} more to read — click again`);
    if (r.sourceErrors?.length) parts.push(r.sourceErrors.map((e) => e.split(":")[0]).join(", ") + " unavailable");
    setFetchNote({
      text: parts.join(" · "),
      tip: [...(r.sourceErrors ?? []), ...skipped.map((x) => `${x.symbol}: ${x.why}`)].join("\n"),
    });
  };

  /** Check the background job every 3 s until it is done; a dropped poll just tries again. */
  const poll = (startedAt: string) => {
    window.setTimeout(() => {
      void fetch("/api/buybacks", { cache: "no-store" })
        .then((r) => r.json())
        .then((j: { ok: boolean; rows?: BuybackRow[]; job?: FetchJob | null }) => {
          const job = j.job;
          if (!job || job.startedAt !== startedAt) {
            setFetching(false);
            return;
          }
          if (job.running) {
            setFetchNote({ text: job.step, tip: "" });
            poll(startedAt);
            return;
          }
          if (j.rows) setRows(j.rows);
          setFetching(false);
          if (job.result) showResult(job.result);
        })
        .catch(() => poll(startedAt));
    }, 3000);
  };

  /** Start reading the last 90 days of NSE buyback filings; new tender buybacks come back as Active rows. */
  const fetchLatest = () => {
    setFetching(true);
    setFetchNote({ text: "Reading NSE filings…", tip: "" });
    void fetch("/api/buybacks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fetchLatest: true }),
    })
      .then((r) => r.json())
      .then((j: { ok: boolean; error?: string; job?: FetchJob }) => {
        if (!j.ok || !j.job) {
          setFetching(false);
          setFetchNote({ text: `Fetch failed: ${j.error ?? "error"}`, tip: "" });
          return;
        }
        poll(j.job.startedAt);
      })
      .catch((e) => {
        setFetching(false);
        setFetchNote({ text: `Fetch failed: ${String(e)}`, tip: "" });
      });
  };

  const add = (status: BuybackStatus) => {
    const stock = newName.trim();
    if (!stock) return;
    void post({ add: true, stock, status }).then((j) => {
      if (j.ok && j.row) {
        setRows((rs) => [...(rs ?? []), j.row!]);
        setNewName("");
      } else setError(`Not added: ${j.error ?? "error"}`);
    });
  };

  const remove = (r: BuybackRow) => {
    if (!window.confirm(`Delete ${r.stock}?`)) return;
    void post({ id: r.id, delete: true }).then((j) => {
      if (j.ok) setRows((rs) => rs?.filter((x) => x.id !== r.id) ?? rs);
      else setError(`Not deleted: ${j.error ?? "error"}`);
    });
  };

  const section = (status: BuybackStatus, title: string) => {
    const list = (rows ?? []).filter((r) => r.status === status);
    return (
      <>
        <tr className="bb-sec">
          <th colSpan={INPUTS.length + 6}>
            {title} <small>{list.length}</small>
          </th>
        </tr>
        {list.length === 0 ? (
          <tr>
            <td colSpan={INPUTS.length + 6} className="bb-empty">
              None yet.
            </td>
          </tr>
        ) : null}
        {list.map((r) => {
          const c = buybackCalc(r);
          const apply = c.small_return_pct != null && c.small_return_pct > BUYBACK_APPLY_PCT;
          return (
            <tr key={r.id} className={apply ? "bb-row bb-row--apply" : "bb-row"}>
              <td>
                <input
                  key={`stock-${r.updated_at}`}
                  className="bb-in bb-in--stock"
                  defaultValue={r.stock}
                  aria-label="Stock"
                  onBlur={(e) => e.target.value.trim() !== r.stock && save(r.id, "stock", e.target.value)}
                />
              </td>
              {INPUTS.map((col) => {
                const cur = r[col.f];
                const isNum = col.f !== "type" && col.f !== "record_date";
                return (
                  <td key={col.f} className={isNum ? "num" : undefined}>
                    <span className="bb-cell">
                      <input
                        key={`${col.f}-${r.updated_at}`}
                        className="bb-in"
                        style={{ width: col.w }}
                        inputMode={isNum ? "decimal" : undefined}
                        defaultValue={cur == null ? "" : String(cur)}
                        aria-label={`${r.stock} ${col.head}`}
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          const before = cur == null ? "" : String(cur);
                          if (v === before) return;
                          if (isNum && v !== "" && !Number.isFinite(Number(v))) {
                            setError(`${col.head}: "${v}" is not a number`);
                            e.target.value = before;
                            return;
                          }
                          save(r.id, col.f, v === "" ? null : v);
                        }}
                      />
                      {col.suffix ? <small>{col.suffix}</small> : null}
                    </span>
                  </td>
                );
              })}
              <td className="num bb-out">{pct(c.general_accept_pct)}</td>
              <td className="num bb-out">{pct(c.small_accept_pct)}</td>
              <td className={`num bb-out ${tone(c.general_return_pct)}`}>{pct(c.general_return_pct, true)}</td>
              <td className={`num bb-out bb-out--key ${tone(c.small_return_pct)}`}>
                {pct(c.small_return_pct, true)}
                {apply ? (
                  <span className="bb-apply" title={`Small shareholder return above ${BUYBACK_APPLY_PCT}%: find the offer dates and apply`}>
                    Apply
                  </span>
                ) : null}
              </td>
              <td className="bb-act">
                <button
                  type="button"
                  onClick={() => save(r.id, "status", status === "active" ? "past" : "active")}
                  title={status === "active" ? "Move to Past" : "Move to Active"}
                >
                  {status === "active" ? "→ Past" : "→ Active"}
                </button>
                <button type="button" className="bb-del" onClick={() => remove(r)} aria-label={`Delete ${r.stock}`} title="Delete">
                  ✕
                </button>
              </td>
            </tr>
          );
        })}
      </>
    );
  };

  return (
    <div>
      <PageHead
        title="Buybacks"
        sub={
          <>
            Expected return from tendering in a buyback, for General and Small shareholders. Type the inputs; the last
            four columns are worked out. Small return above {BUYBACK_APPLY_PCT}% → Apply.
          </>
        }
      >
        <ol className="bb-steps">
          {STEPS.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <p>
          General acceptance = buyback % × (1 − small holding %) ÷ participation.
          <br />
          Small acceptance = 15% × buyback % ÷ (small holding % × participation) — 15% of a buyback is reserved for
          small shareholders.
          <br />
          Expected money = (acceptance × buyback price + (1 − acceptance) × post price − pre price) ÷ pre price.
        </p>
      </PageHead>

      <div className="bb-add">
        <input
          className="bb-in bb-in--stock"
          placeholder="Stock (e.g. Prime Securities)"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add("active")}
        />
        <button type="button" onClick={() => add("active")} disabled={!newName.trim()}>
          + Add buyback
        </button>
        <button
          type="button"
          onClick={fetchLatest}
          disabled={fetching}
          title="Read NSE buyback filings of the last 90 days and add new tender buybacks as Active rows (open market skipped). Small holding % is left for you to fill."
        >
          {fetching ? "Fetching…" : "Fetch latest"}
        </button>
        {fetchNote ? (
          <span className="bb-note" title={fetchNote.tip || undefined}>
            {fetchNote.text}
          </span>
        ) : null}
      </div>

      {error ? <p className="bb-error">{error}</p> : null}

      {rows == null ? (
        <p className="vx-hint">{error ? "" : "Loading…"}</p>
      ) : (
        <div className="vx-scroll">
          <table className="vx-table bb-table">
            <thead>
              <tr>
                <th>Stock</th>
                {INPUTS.map((c) => (
                  <th key={c.f} className={c.f === "type" || c.f === "record_date" ? undefined : "num"} title={c.tip}>
                    {c.head}
                  </th>
                ))}
                <th className="num bb-out" title="Share of tendered shares accepted, General category">
                  General acceptance
                </th>
                <th className="num bb-out" title="Share of tendered shares accepted, Small shareholder category">
                  Small acceptance
                </th>
                <th className="num bb-out" title="Expected return on the pre record date price, General category">
                  Expected money General
                </th>
                <th className="num bb-out" title="Expected return on the pre record date price, Small shareholder category">
                  Expected money Small
                </th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {section("active", "Active opportunities")}
              {section("past", "Past opportunities")}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function tone(v: number | null): string {
  if (v == null) return "";
  return v >= 0 ? "bb-up" : "bb-down";
}
