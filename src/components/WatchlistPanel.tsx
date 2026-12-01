"use client";

import { ReviewPlusButton } from "@/components/ReviewPlusButton";
import {
  REVIEW_SCORE_HEADERS,
  ReviewScoreCells,
  ReviewScoreDrawer,
  type ReviewDrawerKind,
  type ReviewScoreRow,
} from "@/components/ReviewScores";
import { FundPagesBar } from "@/components/FundPagesBar";
import { ExchangeSeg, exchangeMatch, type ExchangeId } from "@/components/FilterBar";
import { Loading } from "@/components/Loading";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addWatch,
  listWatchedTickers,
  removeWatch,
  subscribeWatchlist,
} from "@/lib/user-watchlist";
import { TickerSuggest } from "@/components/TickerSuggest";
import { tradingviewUrl, napkinUrl } from "@/lib/links";
import { formatRsiM } from "@/lib/types";
import { GOV_BOARD_SCORE_TITLE } from "@/lib/gov-score";
import { useExpandQuarters } from "@/lib/use-expand-quarters";
import { useExpandBrief } from "@/lib/use-expand-brief";
import {
  cfProfitClass,
  fmtQVal,
  qCellClass,
  type QuarterPanel,
} from "@/lib/quarter-panel";
import {
  classifyQuarterTrend,
  describeQuarterTable,
  overallTrendLabel,
} from "@/lib/quarter-trend";
import { formatPeDisplay, forwardPeClass } from "@/lib/valuation";
import type { CompanyBrief, CompanyBriefContext, OfferingItem } from "@/lib/company-brief";
import { isPlaceholderWatch } from "@/lib/brief-placeholder";
import { useOptionalSetAppTab } from "@/lib/app-tab";
import { WatchlistDashboard } from "@/components/WatchlistDashboard";
import { QuoteTapeCard } from "@/components/QuoteTapeCard";
import { writeFocusTicker } from "@/lib/workspace-ticker";
import type { FundamentalsScanRow } from "@/lib/fundamentals-bands";
import { useUrlStringParam } from "@/lib/url-enum-param";

type ChipList =
  | "watch"
  | "holdings"
  | "named"
  | "common"
  | "dashboard";

function normalizeWlParam(raw: string): string | null {
  if (raw === "holdings") return raw;
  // Common and Dashboard were removed (they repeated Holdings and the named lists).
  if (raw === "common" || raw === "dashboard") return "holdings";
  if (raw.startsWith("n:") && raw.length > 2) return raw;
  return null; // → fallback "watch"
}

function listFromWl(wl: string): ChipList {
  if (wl.startsWith("n:")) return "named";
  if (wl === "holdings" || wl === "common" || wl === "dashboard") return wl;
  return "watch";
}

/** Distinct hues for named-list chips (not tied to any list label). */
const NAMED_LIST_HUES = [
  32, 262, 338, 195, 48, 285, 12, 220, 168, 300, 75, 250,
];

function namedListChipHue(index: number): number {
  return NAMED_LIST_HUES[index % NAMED_LIST_HUES.length]!;
}

/**
 * Nano-tab basket lists the app fills itself (Listed Ventures, LV historical,
 * Nanocap Champs, Fallen Angels, Hidden Gems). Holdings are bought out of these,
 * so counting them would make nearly every holding "common" — left out.
 * Keys match LV_CURRENT_KEY / LV_HISTORY_KEY / NANO_LIST_KEY / FA_LIST_KEY / HG_LIST_KEY.
 */
const BASKET_LIST_KEYS = new Set(["others", "lvhistorical", "nanocapchamps", "fallenangels", "hiddengems"]);

function sharedAcrossLists(lists: string[][], min = 2): string[] {
  const counts = new Map<string, number>();
  for (const xs of lists) {
    const seen = new Set(
      xs.map((t) => t.trim().toUpperCase()).filter(Boolean),
    );
    if (!seen.size) continue;
    for (const t of seen) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= min)
    .map(([t]) => t)
    .sort((a, b) => a.localeCompare(b));
}

type WatchRow = {
  ticker: string;
  company: string;
  market: string | null;
  price: number | null;
  change_pct?: number | null;
  board_score?: number | null;
  market_cap_cr: number | null;
  sector: string | null;
  sub_sector?: string | null;
  about?: string | null;
  headquarters?: string | null;
  momentum_pct?: number | null;
  rsi_m?: number | null;
  crossed_200dma_recently?: boolean;
  has_bb_w?: boolean;
  has_bb_m?: boolean;
  has_tq?: boolean;
  has_ema?: boolean;
  has_ath?: boolean;
  has_high52?: boolean;
  has_mrsi?: boolean;
  has_mrsi85?: boolean;
  tq_score?: number | null;
  has_concall?: boolean;
  fundamentals?: FundamentalsScanRow | null;
};

function industryLine(sector?: string | null, sub?: string | null): string | null {
  const line = (sub || sector || "").trim();
  return line || null;
}

function fmtCr(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 1 })} Cr`;
}

function fmtPrice(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function ChangeCell({ value }: { value: number | null | undefined }) {
  if (value == null || Number.isNaN(value)) {
    return <span className="chg-empty">—</span>;
  }
  const tone = value > 0 ? "pos" : value < 0 ? "neg" : "flat";
  const label = `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
  return (
    <span className={`chg-1d chg-1d--${tone}`} title="Today vs previous close">
      {label}
    </span>
  );
}

function RsiCell({
  value,
  crossed,
  great,
}: {
  value: number | null | undefined;
  crossed?: boolean;
  great?: boolean;
}) {
  const label = formatRsiM(value);
  if (value == null || Number.isNaN(value)) {
    return <span className="mom-tag mom-tag--empty">—</span>;
  }
  const tone =
    value >= 90
      ? "rsi-hot"
      : value >= 85 || great
        ? "rsi-great"
        : value >= 70
          ? "rsi-ok"
          : "flat";
  const titleParts = [
    "Monthly RSI(14)",
    value >= 90
      ? "extended / overbought"
      : value >= 85
        ? "excellent momentum window"
        : value >= 70
          ? "constructive"
          : "below 70",
  ];
  if (crossed) titleParts.push("new cross above 70");
  return (
    <span className={`mom-tag mom-tag--${tone}`} title={titleParts.join(" · ")}>
      {label}
    </span>
  );
}

function Dma200Badge({ crossed }: { crossed: boolean }) {
  if (!crossed) return null;
  return (
    <span className="result-tag tag-dma200" title="Crossed above 200 DMA today">
      200 DMA ↑
    </span>
  );
}

function SignalChips({
  row,
  hideEmpty,
}: {
  row: WatchRow;
  hideEmpty?: boolean;
}) {
  const setTab = useOptionalSetAppTab();
  const chips: Array<{ key: string; label: string; title: string; className: string }> =
    [];
  if (row.has_bb_w) {
    chips.push({
      key: "bbw",
      label: "BB W",
      title: "BB NEW weekly",
      className: "tag-scan-bb-w",
    });
  }
  if (row.has_bb_m) {
    chips.push({
      key: "bbm",
      label: "BB M",
      title: "BB NEW monthly",
      className: "tag-scan-bb-m",
    });
  }
  if (row.has_tq) {
    chips.push({
      key: "tq",
      label: row.tq_score != null ? `TQ ${Math.round(row.tq_score)}` : "TQ",
      title: "TQ weekly crossover",
      className: "tag-scan-tq",
    });
  }
  if (row.has_ema) {
    chips.push({
      key: "ema",
      label: "EMA",
      title: "Daily close above 10/20/50/200 EMA",
      className: "tag-scan-ema",
    });
  }
  if (row.has_ath) {
    chips.push({
      key: "ath",
      label: "ATH",
      title: "NEW all-time high",
      className: "tag-scan-ath",
    });
  }
  if (row.has_high52) {
    chips.push({
      key: "52w",
      label: "52W",
      title: "NEW 52-week high",
      className: "tag-scan-high52",
    });
  }
  if (row.has_mrsi) {
    chips.push({
      key: "mrsi",
      label: "RSI↑",
      title: "New monthly RSI cross above 70",
      className: "tag-scan-mrsi",
    });
  }
  if (row.has_concall) {
    chips.push({
      key: "cc",
      label: "CC",
      title: "Research concall PASS",
      className: "tag-scan-cc",
    });
  }
  if (!chips.length) {
    return hideEmpty ? null : <span className="mom-tag mom-tag--empty">—</span>;
  }
  return (
    <div className="wl-signal-chips">
      {chips.map((c) =>
        c.key === "cc" ? (
          <button
            key={c.key}
            type="button"
            className={`result-tag ${c.className}`}
            title={c.title}
            onClick={(e) => {
              e.stopPropagation();
              writeFocusTicker(row.ticker);
              setTab?.("research", { ticker: row.ticker });
            }}
          >
            {c.label}
          </button>
        ) : (
          <span
            key={c.key}
            className={`result-tag ${c.className}`}
            title={c.title}
          >
            {c.label}
          </span>
        ),
      )}
    </div>
  );
}

function MiniQtr({ panel }: { panel: QuarterPanel }) {
  const labels = panel.labels;
  const offset = panel.labels.length - labels.length;
  const rows = panel.rows.filter((r) =>
    /sales|operating profit|^opm|net profit/i.test(r.label),
  );
  return (
    <table className="wl-mini-q wl-qtr-table">
      <thead>
        <tr>
          <th></th>
          {labels.map((l) => (
            <th key={l}>{l.replace(/ 20/, " '")}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.label}>
            <th>{row.label.replace("Operating Profit", "OP")}</th>
            {labels.map((_, i) => {
              const idx = offset + i;
              const cls = qCellClass(row, idx);
              return (
                <td key={`${row.label}-${idx}`} className={cls || undefined}>
                  {fmtQVal(row.values[idx] ?? null, row.decimals)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function isUsable(text: string | null | undefined): boolean {
  const t = (text || "").trim();
  if (t.replace(/\s/g, "").length < 8) return false;
  if (/^not disclosed$/i.test(t)) return false;
  if (/business summary unavailable/i.test(t)) return false;
  if (/not specified|unclear from sources|₹X\b|not explicitly stated/i.test(t)) {
    return false;
  }
  if (isPlaceholderWatch(t)) return false;
  return true;
}

function splitTriggers(text: string): string[] {
  const t = (text || "").trim();
  if (!t) return [];
  const parts =
    /[·\n]/.test(t)
      ? t.split(/\s*·\s*|\n+/)
      : t.split(/\s*;\s*|\s*,\s+(?=[A-Z0-9])/);
  return parts.map((p) => p.trim()).filter((p) => isUsable(p));
}

function parseLabeledFields(raw: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const text = (raw ?? "").trim();
  if (!text) return out;
  for (const line of text.split(/\n+/)) {
    const m = line.match(/^([A-Za-z][A-Za-z0-9 /&'_-]{1,48}):\s*(.+)$/);
    if (!m) continue;
    const val = m[2]!.trim();
    if (!val || val === "—" || /^[—\-–]+$/.test(val) || /^n\/?a$/i.test(val)) {
      continue;
    }
    out[m[1]!.trim().toLowerCase()] = val;
  }
  return out;
}

function collectTriggers(
  brief: CompanyBrief | null,
  context: CompanyBriefContext | null,
  fallbackAbout: string | null,
): string[] {
  const blobs: string[] = [];
  if (brief?.growth_triggers) blobs.push(brief.growth_triggers);
  if (brief?.capex && !/unclear from sources|not disclosed|unavailable/i.test(brief.capex)) {
    blobs.push(brief.capex);
  }
  if (context?.recent_moves) blobs.push(context.recent_moves);
  const fields = {
    ...parseLabeledFields(fallbackAbout),
    ...parseLabeledFields(context?.scraped_about_clean),
  };
  for (const key of [
    "growth triggers",
    "growth trigger",
    "catalysts",
    "catalyst",
    "capex",
    "expansion",
    "recent moves",
  ]) {
    if (fields[key]) blobs.push(fields[key]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const blob of blobs) {
    for (const part of splitTriggers(blob)) {
      const key = part.toLowerCase().slice(0, 48);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(part);
    }
  }
  return out.slice(0, 6);
}

function firstAboutLine(about: string | null | undefined): string {
  const t = (about || "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  const sentence = t.match(/^.{12,180}?(?:[.!?](?=\s|$)|$)/);
  return (sentence ? sentence[0] : t.slice(0, 180)).trim();
}

function storyFromBrief(
  brief: CompanyBrief | null,
  context: CompanyBriefContext | null,
  fallbackAbout: string | null,
) {
  const aboutLine = firstAboutLine(fallbackAbout);
  const headline =
    (brief?.headline && isUsable(brief.headline) ? brief.headline.trim() : "") ||
    (brief?.niche && isUsable(brief.niche) ? brief.niche.trim() : "") ||
    aboutLine;
  const model =
    (brief?.model && isUsable(brief.model) ? brief.model.trim() : "") ||
    (brief?.capabilities && isUsable(brief.capabilities)
      ? brief.capabilities.trim()
      : "") ||
    (context?.business_model && isUsable(context.business_model)
      ? context.business_model.trim()
      : "");
  const offerings: OfferingItem[] = brief
    ? brief.offerings?.length
      ? brief.offerings.slice(0, 4).filter((o) => isUsable(o.name))
      : (brief.products ?? [])
        .slice(0, 4)
        .filter((n) => isUsable(n))
        .map((name) => ({ name, line: "" }))
    : [];
  if (!offerings.length && context?.products) {
    for (const name of context.products.split(/\s*[;|]\s*|\s*,\s+/).slice(0, 4)) {
      if (isUsable(name)) offerings.push({ name: name.trim(), line: "" });
    }
  }
  const triggers = collectTriggers(brief, context, fallbackAbout);
  const meta = [brief?.sector, brief?.sub_sector]
    .map((s) => (s || "").trim())
    .filter((s) => s && !/not explicitly stated/i.test(s));
  const fallback =
    headline && headline === aboutLine
      ? ""
      : !headline && !model
        ? (fallbackAbout || "").trim()
        : !headline
          ? (fallbackAbout || "").trim()
          : "";
  return {
    headline,
    model,
    offerings,
    triggers,
    meta,
    fallback,
  };
}

function WlKpis({
  qtr,
  row,
}: {
  qtr: ReturnType<typeof useExpandQuarters>;
  row: WatchRow;
}) {
  if (qtr.loading) {
    return <p className="wl-card-muted">Reading quarters…</p>;
  }
  const overall = qtr.panel
    ? classifyQuarterTrend(qtr.panel, qtr.yoy)
    : null;
  const story =
    (qtr.panel ? describeQuarterTable(qtr.panel, qtr.yoy) : null) ||
    overall?.reason ||
    null;
  const cf = qtr.extras?.cf_profit ?? null;
  const gov =
    row.board_score != null && Number.isFinite(row.board_score)
      ? row.board_score.toFixed(1)
      : "—";
  return (
    <div className="wl-kpis">
      <div className="wl-kpi">
        <span>Fwd PE</span>
        <strong className={forwardPeClass(qtr.forward_pe)}>
          {qtr.forward_pe != null ? formatPeDisplay(qtr.forward_pe) : "—"}
        </strong>
      </div>
      <div className="wl-kpi" title="Operating cash flow ÷ net profit">
        <span>CF/P</span>
        <strong className={cfProfitClass(cf)}>
          {cf != null ? cf.toFixed(2) : "—"}
        </strong>
      </div>
      <div className="wl-kpi" title={GOV_BOARD_SCORE_TITLE}>
        <span>Gov</span>
        <strong>{gov}</strong>
      </div>
      <div className="wl-kpi" title="Monthly RSI(14)">
        <span>RSI M</span>
        <RsiCell
          value={row.rsi_m}
          crossed={row.has_mrsi}
          great={row.has_mrsi85}
        />
      </div>
      {overall ? (
        <div
          className={`wl-kpi-signal wl-kpi-signal--${overall.signal.toLowerCase()}`}
          title={overall.reason}
        >
          {overallTrendLabel(overall.signal)}
        </div>
      ) : null}
      <SignalChips row={row} hideEmpty />
      {story ? <p className="wl-kpi-story">{story}</p> : null}
    </div>
  );
}

function WatchlistRow({
  r,
  canRemove,
  onRemoveHold,
  showMomentumColumn,
  score,
  showScores,
  scoreQueued,
  onOpenScore,
}: {
  r: WatchRow;
  canRemove: boolean;
  onRemoveHold?: (ticker: string) => void;
  showMomentumColumn: boolean;
  score?: ReviewScoreRow;
  showScores?: boolean;
  scoreQueued?: boolean;
  onOpenScore?: (row: ReviewScoreRow, kind: ReviewDrawerKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const qtr = useExpandQuarters(r.ticker, r.market, r.price, open);
  const brief = useExpandBrief(r.ticker, r.market, r.price, qtr, open);
  const tv = tradingviewUrl(r.ticker, r.market);

  return (
    <>
      <tr className={open ? "wl-row-open" : undefined}>
        <td className="col-name">
          <div className="company-watch-cell">
            <button
              type="button"
              className={`wl-expand-btn${open ? " on" : ""}`}
              aria-expanded={open}
              aria-label={open ? "Hide about and quarters" : "Show about and quarters"}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? "−" : "+"}
            </button>
            <Dma200Badge crossed={!!r.crossed_200dma_recently} />
            <div className="company-watch-name">
              <a
                className="company-name wl-tv-name"
                href={tv}
                target="_blank"
                rel="noreferrer"
                title={`Open ${r.ticker} on TradingView`}
              >
                {r.company}
              </a>
              {industryLine(r.sector, r.sub_sector) ? (
                <span className="wl-industry">
                  {industryLine(r.sector, r.sub_sector)}
                </span>
              ) : null}
              <span className="company-meta">
                <span className="ticker">{r.ticker}</span>
                <ReviewPlusButton ticker={r.ticker} />
                <a
                  className="np-chip"
                  href={napkinUrl(r.ticker)}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`Open ${r.ticker} in Napkin`}
                >
                  NP
                </a>
                {/\bSME\b/i.test(r.market || "") ? (
                  <span
                    className="result-tag tag-mkt-sme"
                    title={`${r.market} listing`}
                  >
                    SME
                  </span>
                ) : null}
              </span>
            </div>
          </div>
        </td>
        <td className="num col-mcap_cr">{fmtCr(r.market_cap_cr)}</td>
        <td className="num col-price">{fmtPrice(r.price)}</td>
        <td className="num col-chg">
          <ChangeCell value={r.change_pct} />
        </td>
        {showMomentumColumn ? (
          <td className="num col-mom" title="12-1 momentum">
            {r.momentum_pct != null ? (
              <span
                className={`mom-tag mom-tag--${Math.round(r.momentum_pct) > 0
                    ? "pos"
                    : Math.round(r.momentum_pct) < 0
                      ? "neg"
                      : "flat"
                  }`}
              >
                {`${Math.round(r.momentum_pct) > 0 ? "+" : ""}${Math.round(
                  r.momentum_pct,
                )}%`}
              </span>
            ) : (
              <span className="mom-tag mom-tag--empty">—</span>
            )}
          </td>
        ) : null}
        {showScores ? (
          <ReviewScoreCells
            r={score}
            pending={scoreQueued ? "Scoring slowly…" : "Not scored yet"}
            onOpen={(row, kind) => onOpenScore?.(row, kind)}
          />
        ) : null}
        <td className="col-remove">
          {canRemove ? (
            <button
              type="button"
              className="wl-remove-chip"
              title={`Remove ${r.ticker}`}
              onClick={() => removeWatch(r.ticker)}
            >
              {showScores ? "✕" : "Remove"}
            </button>
          ) : onRemoveHold ? (
            <button
              type="button"
              className="wl-remove-chip"
              title={`Remove ${r.ticker} from this list`}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onRemoveHold(r.ticker);
              }}
            >
              {showScores ? "✕" : "Remove"}
            </button>
          ) : null}
        </td>
      </tr>
      {open ? (
        <tr className="wl-expand-row">
          <td colSpan={(showMomentumColumn ? 11 : 10) + (showScores ? 6 : 0)}>
            <div className="wl-card">
              <WlKpis qtr={qtr} row={r} />
              <div className="wl-card-body">
                <section className="wl-story">
                  {brief.loading && !brief.brief ? (
                    <p className="wl-card-muted">
                      {brief.waitingForQuarters
                        ? "Reading quarters…"
                        : "Building brief…"}
                    </p>
                  ) : null}
                  {(() => {
                    const s = storyFromBrief(
                      brief.brief,
                      brief.context,
                      r.about ?? null,
                    );
                    return (
                      <>
                        {s.headline ? (
                          <h4 className="wl-story-title">{s.headline}</h4>
                        ) : null}
                        {s.meta.length ? (
                          <p className="wl-story-meta">{s.meta.join(" · ")}</p>
                        ) : r.sector || r.sub_sector ? (
                          <p className="wl-story-meta">
                            {r.sub_sector || r.sector}
                          </p>
                        ) : null}
                        {s.model ? (
                          <p className="wl-story-model">{s.model}</p>
                        ) : null}
                        {s.offerings.length ? (
                          <ul className="wl-sells">
                            {s.offerings.map((o) => (
                              <li key={o.name}>
                                <strong>{o.name}</strong>
                                {o.line ? <span>{o.line}</span> : null}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {s.triggers.length ? (
                          <div className="wl-triggers">
                            {s.triggers.map((t) => (
                              <span key={t}>{t}</span>
                            ))}
                          </div>
                        ) : null}
                        {s.fallback ? (
                          <p className="wl-card-fallback">{s.fallback}</p>
                        ) : null}
                      </>
                    );
                  })()}
                </section>
                <div className="wl-side-stack">
                  <QuoteTapeCard
                    ticker={r.ticker}
                    market={r.market}
                    active={open}
                  />
                  <section className="wl-card-qtr">
                    <h3>Quarters</h3>
                    {qtr.loading ? (
                      <Loading variant="inline" />
                    ) : qtr.error ? (
                      <p className="wl-card-muted">{qtr.error}</p>
                    ) : qtr.panel?.labels?.length ? (
                      <MiniQtr panel={qtr.panel} />
                    ) : (
                      <p className="wl-card-muted">No quarterly data.</p>
                    )}
                  </section>
                </div>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function WatchlistPanel() {
  const [wl, setWl] = useUrlStringParam("wl", "watch", normalizeWlParam);
  const list = listFromWl(wl);
  const [namedKey, setNamedKey] = useState(() =>
    wl.startsWith("n:") ? wl.slice(2) : "alpha",
  );
  // Keep namedKey aligned when browser Back/Forward changes ?wl=n:…
  useEffect(() => {
    if (wl.startsWith("n:")) setNamedKey(wl.slice(2));
  }, [wl]);
  const [tickers, setTickers] = useState<string[]>([]);
  const [holdTickers, setHoldTickers] = useState<string[]>([]);
  const [namedLists, setNamedLists] = useState<
    Array<{ key: string; label: string; tickers: string[]; count: number }>
  >([]);
  const [newListOpen, setNewListOpen] = useState(false);
  const [newListName, setNewListName] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameName, setRenameName] = useState("");
  const [rows, setRows] = useState<WatchRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Short confirmation after adding a holding ("Added X" / "X is already in Holdings").
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(id);
  }, [notice]);
  const [q, setQ] = useState("");
  const [exch, setExch] = useState<ExchangeId>("all");
  const [addQ, setAddQ] = useState("");
  const [listEpoch, setListEpoch] = useState(0);
  const loadSeqRef = useRef(0);
  const prevWlRef = useRef(wl);
  // Soft-reset rows when the URL list chip changes (incl. Back/Forward).
  useEffect(() => {
    if (prevWlRef.current === wl) return;
    prevWlRef.current = wl;
    loadSeqRef.current += 1;
    setRows([]);
    setBusy(false);
    setListEpoch((n) => n + 1);
    setRenameOpen(false);
  }, [wl]);

  const namedTickers =
    namedLists.find((l) => l.key === namedKey)?.tickers ?? [];
  const namedLabel =
    namedLists.find((l) => l.key === namedKey)?.label ?? "List";

  const refreshTickers = useCallback(() => {
    setTickers(listWatchedTickers());
  }, []);

  const applyHoldTickers = useCallback((next: string[]) => {
    setHoldTickers(
      next.map((t) => t.trim().toUpperCase()).filter(Boolean),
    );
  }, []);

  const refreshHoldings = useCallback(async () => {
    try {
      const res = await fetch("/api/holdings", {
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json()) as { tickers?: string[] };
      applyHoldTickers(json.tickers ?? []);
    } catch {
      setHoldTickers([]);
    }
  }, [applyHoldTickers]);

  const applyNamedLists = useCallback(
    (
      lists: Array<{
        key: string;
        label: string;
        tickers: string[];
        count?: number;
      }>,
    ) => {
      setNamedLists(
        lists.map((l) => ({
          key: l.key,
          label: l.label,
          tickers: (l.tickers ?? []).map((t) => t.trim().toUpperCase()).filter(Boolean),
          count: l.count ?? (l.tickers ?? []).length,
        })),
      );
    },
    [],
  );

  const refreshNamed = useCallback(async () => {
    try {
      const res = await fetch("/api/named-watchlists", {
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json()) as {
        lists?: Array<{
          key: string;
          label: string;
          tickers: string[];
          count: number;
        }>;
      };
      applyNamedLists(json.lists ?? []);
    } catch {
      setNamedLists([]);
    }
  }, [applyNamedLists]);

  const selectWatch = () => {
    setRenameOpen(false);
    setWl("watch");
  };

  const selectHoldings = () => {
    setRenameOpen(false);
    setWl("holdings");
  };

  const selectNamed = (key: string) => {
    setNamedKey(key);
    setRenameOpen(false);
    setRenameName(
      namedLists.find((l) => l.key === key)?.label ?? "",
    );
    setWl(`n:${key}`);
  };

  const addNamedTicker = useCallback(
    async (hit: {
      ticker: string;
      name?: string | null;
      market?: string | null;
      sector?: string | null;
    }) => {
      const ticker = hit.ticker.trim().toUpperCase();
      if (!ticker || !namedKey) return;
      try {
        const res = await fetch("/api/named-watchlists", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            list: namedKey,
            ticker,
            name: hit.name || null,
            market: hit.market || null,
            sector: hit.sector || null,
          }),
        });
        const json = (await res.json()) as {
          ok?: boolean;
          tickers?: string[];
          lists?: Array<{
            key: string;
            label: string;
            tickers: string[];
            count: number;
          }>;
          error?: string;
        };
        if (!res.ok || json.ok === false) {
          setError(json.error || "Could not add to list");
          return;
        }
        if (json.lists) applyNamedLists(json.lists);
        setAddQ("");
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not add to list");
      }
    },
    [namedKey, applyNamedLists],
  );

  const removeNamedTicker = useCallback(
    async (ticker: string) => {
      const t = ticker.trim().toUpperCase();
      if (!t || !namedKey) return;
      try {
        const res = await fetch(
          `/api/named-watchlists?list=${encodeURIComponent(namedKey)}&ticker=${encodeURIComponent(t)}`,
          { method: "DELETE" },
        );
        const json = (await res.json()) as {
          lists?: Array<{
            key: string;
            label: string;
            tickers: string[];
            count: number;
          }>;
        };
        if (json.lists) applyNamedLists(json.lists);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not remove from list");
      }
    },
    [namedKey, applyNamedLists],
  );

  const createList = useCallback(async () => {
    const label = newListName.trim();
    if (!label) return;
    try {
      const res = await fetch("/api/named-watchlists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ create: true, label }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        list?: { key: string; label: string; tickers: string[] };
        lists?: Array<{
          key: string;
          label: string;
          tickers: string[];
          count: number;
        }>;
        error?: string;
      };
      if (!res.ok || json.ok === false || !json.list) {
        setError(json.error || "Could not create list");
        return;
      }
      if (json.lists) applyNamedLists(json.lists);
      setNewListName("");
      setNewListOpen(false);
      selectNamed(json.list.key);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create list");
    }
  }, [newListName, applyNamedLists]);

  const renameList = useCallback(async () => {
    const label = renameName.trim();
    if (!label || !namedKey) return;
    try {
      const res = await fetch("/api/named-watchlists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rename: true, list: namedKey, label }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        list?: { key: string; label: string };
        lists?: Array<{
          key: string;
          label: string;
          tickers: string[];
          count: number;
        }>;
        error?: string;
      };
      if (!res.ok || json.ok === false) {
        setError(json.error || "Could not rename list");
        return;
      }
      if (json.lists) applyNamedLists(json.lists);
      setRenameOpen(false);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not rename list");
    }
  }, [renameName, namedKey, applyNamedLists]);

  const deleteList = useCallback(async () => {
    if (!namedKey) return;
    const n = namedLists.find((l) => l.key === namedKey)?.count ?? 0;
    if (!window.confirm(`Delete the list “${namedLabel}”${n ? ` and its ${n} stock${n === 1 ? "" : "s"}` : ""}? This cannot be undone.`)) return;
    try {
      const res = await fetch(`/api/named-watchlists?list=${encodeURIComponent(namedKey)}&all=1`, { method: "DELETE" });
      const json = (await res.json()) as {
        ok?: boolean;
        lists?: Array<{ key: string; label: string; tickers: string[]; count: number }>;
        error?: string;
      };
      if (!res.ok || json.ok === false) {
        setError(json.error || "Could not delete list");
        return;
      }
      if (json.lists) applyNamedLists(json.lists);
      setRenameOpen(false);
      setError(null);
      setWl("holdings");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete list");
    }
  }, [namedKey, namedLabel, namedLists, applyNamedLists]);

  const addHolding = useCallback(
    async (hit: {
      ticker: string;
      name?: string | null;
      market?: string | null;
      sector?: string | null;
    }) => {
      const ticker = hit.ticker.trim().toUpperCase();
      if (!ticker) return;
      const already = holdTickers.includes(ticker);
      try {
        const res = await fetch("/api/holdings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ticker,
            name: hit.name || null,
            market: hit.market || null,
            sector: hit.sector || null,
          }),
        });
        const json = (await res.json()) as {
          ok?: boolean;
          tickers?: string[];
          error?: string;
        };
        if (!res.ok || json.ok === false) {
          setError(json.error || "Could not add holding");
          return;
        }
        applyHoldTickers(json.tickers ?? [ticker]);
        selectHoldings();
        setAddQ("");
        setError(null);
        setNotice(already ? `${ticker} is already in Holdings` : `Added ${ticker} to Holdings`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not add holding");
      }
    },
    [applyHoldTickers, holdTickers],
  );

  const removeHolding = useCallback(
    async (ticker: string) => {
      const t = ticker.trim().toUpperCase();
      if (!t) return;
      try {
        const res = await fetch(
          `/api/holdings?ticker=${encodeURIComponent(t)}`,
          { method: "DELETE" },
        );
        const json = (await res.json()) as { tickers?: string[] };
        applyHoldTickers(json.tickers ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not remove holding");
      }
    },
    [applyHoldTickers],
  );

  const loadRows = useCallback(async (syms: string[], live = false) => {
    const loadSeq = ++loadSeqRef.current;
    if (!syms.length) {
      setRows([]);
      setBusy(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const collected: WatchRow[] = [];
      const CHUNK = 80;
      for (let i = 0; i < syms.length; i += CHUNK) {
        if (loadSeq !== loadSeqRef.current) return;
        const chunk = syms.slice(i, i + CHUNK);
        const qs = new URLSearchParams({
          tickers: chunk.join(","),
        });
        if (live) qs.set("live", "1");
        const res = await fetch(`/api/iq-master?${qs}`);
        if (loadSeq !== loadSeqRef.current) return;
        const json = (await res.json()) as {
          ok?: boolean;
          rows?: WatchRow[];
          error?: string;
        };
        if (loadSeq !== loadSeqRef.current) return;
        if (!res.ok || json.ok === false) {
          setError(json.error || "Failed to load watchlist");
          setRows([]);
          return;
        }
        collected.push(...(json.rows ?? []));
      }
      if (loadSeq !== loadSeqRef.current) return;
      const byTicker = new Map(
        collected.map((r) => [r.ticker.toUpperCase(), r]),
      );
      const nextRows = syms.map((t) => {
        const hit = byTicker.get(t.toUpperCase());
        return (
          hit ?? {
            ticker: t,
            company: t,
            market: null,
            price: null,
            change_pct: null,
            board_score: null,
            market_cap_cr: null,
            sector: null,
            sub_sector: null,
            about: null,
            headquarters: null,
            momentum_pct: null,
            rsi_m: null,
            crossed_200dma_recently: false,
            has_bb_w: false,
            has_bb_m: false,
            has_tq: false,
            has_ema: false,
            has_ath: false,
            has_high52: false,
            has_mrsi: false,
            has_mrsi85: false,
            tq_score: null,
            has_concall: false,
            fundamentals: null,
          }
        );
      });
      if (loadSeq !== loadSeqRef.current) return;
      setRows(nextRows);
    } catch (e) {
      if (loadSeq !== loadSeqRef.current) return;
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      if (loadSeq === loadSeqRef.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    refreshTickers();
    void refreshHoldings();
    void refreshNamed();
    return subscribeWatchlist(refreshTickers);
  }, [refreshTickers, refreshHoldings, refreshNamed]);

  const dashEntries = useMemo(() => {
    const map = new Map<string, string[]>();
    const add = (raw: string, label: string) => {
      const u = raw.trim().toUpperCase();
      if (!u) return;
      const cur = map.get(u) ?? [];
      if (!cur.includes(label)) cur.push(label);
      map.set(u, cur);
    };
    for (const t of holdTickers) add(t, "Holdings");
    for (const nl of namedLists) {
      for (const t of nl.tickers) add(t, nl.label);
    }
    return [...map.entries()]
      .map(([ticker, sources]) => ({ ticker, sources }))
      .sort((a, b) => a.ticker.localeCompare(b.ticker));
  }, [holdTickers, namedLists]);

  const commonTickers = useMemo(
    () =>
      sharedAcrossLists([
        holdTickers,
        ...namedLists.filter((l) => !BASKET_LIST_KEYS.has(l.key)).map((l) => l.tickers),
      ]),
    [holdTickers, namedLists],
  );

  const activeTickers =
    list === "dashboard"
      ? []
      : list === "holdings"
      ? holdTickers
      : list === "named"
        ? namedTickers
        : list === "common"
          ? commonTickers
          : tickers;
  const activeTickerKey = `${listEpoch}:${list}:${namedKey}:${activeTickers.join(",")}`;

  const rankedList =
    list === "named" || list === "holdings" || list === "common";

  // Every watchlist view: Portfolio-review scores. Saved ones show at once; the
  // rest are scored slowly in the background (one a minute), so poll while that runs.
  const showScores = list !== "dashboard";
  const holdKey = showScores ? [...activeTickers].map((t) => t.toUpperCase()).sort().join(",") : "";
  /** Every stock on every Watchlist list: all of them get scored in the background. */
  const allWatchKey = useMemo(
    () =>
      [...new Set([...tickers, ...holdTickers, ...namedLists.flatMap((l) => l.tickers)].map((t) => t.toUpperCase()))]
        .sort()
        .join(","),
    [tickers, holdTickers, namedLists],
  );
  const [holdScores, setHoldScores] = useState<{
    key: string;
    scores: Record<string, ReviewScoreRow>;
    /** Whole Watchlist: stocks, scored so far, still missing. */
    total: number;
    scored: number;
    missing: number;
    job: { running: boolean; total: number; done: number; failed: number } | null;
    paused: string | null;
  } | null>(null);
  const [scorePoll, setScorePoll] = useState(0);
  /** Final-rating tick boxes; none ticked = show every rating. */
  const [ratingFilter, setRatingFilter] = useState<string[]>([]);
  const [scoreDrawer, setScoreDrawer] = useState<{ row: ReviewScoreRow; kind: ReviewDrawerKind } | null>(null);
  const closeScoreDrawer = useCallback(() => setScoreDrawer(null), []);
  useEffect(() => {
    if (!holdKey) return;
    let live = true;
    void fetch("/api/watchlist/scores", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tickers: holdKey.split(","), all: allWatchKey ? allWatchKey.split(",") : [] }),
    })
      .then((res) => res.json())
      .then(
        (j: {
          ok?: boolean;
          scores?: Record<string, ReviewScoreRow>;
          total?: number;
          scored?: number;
          missing?: number;
          job?: { running: boolean; total: number; done: number; failed: number } | null;
          screener_paused_until?: string | null;
        }) => {
          if (!live || !j.ok) return;
          setHoldScores({
            key: holdKey,
            scores: j.scores ?? {},
            total: j.total ?? 0,
            scored: j.scored ?? 0,
            missing: j.missing ?? 0,
            job: j.job ?? null,
            paused: j.screener_paused_until ?? null,
          });
        },
      )
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [holdKey, allWatchKey, scorePoll]);
  const scoreJobRunning = !!holdScores?.job?.running && holdScores.key === holdKey;
  /** "Score now": queue stocks without a current score (this list first) in the slow background job. */
  const [scoreStarting, setScoreStarting] = useState(false);
  const scoreNow = useCallback(async () => {
    if (!holdKey) return;
    setScoreStarting(true);
    try {
      await fetch("/api/watchlist/scores", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tickers: holdKey.split(","), all: allWatchKey ? allWatchKey.split(",") : [], score: true }),
      });
    } finally {
      setScoreStarting(false);
      setScorePoll((n) => n + 1);
    }
  }, [holdKey, allWatchKey]);
  useEffect(() => {
    if (!scoreJobRunning) return;
    const t = setTimeout(() => setScorePoll((n) => n + 1), 60_000);
    return () => clearTimeout(t);
  }, [scoreJobRunning, scorePoll]);
  // Mom column removed from the table (rows are still ordered by momentum).
  const showMomentumColumn = false;

  const sortedRows = useMemo(() => {
    const base = [...rows];
    return base.sort((a, b) => {
      if (rankedList) {
        const ac = a.crossed_200dma_recently ? 1 : 0;
        const bc = b.crossed_200dma_recently ? 1 : 0;
        if (bc !== ac) return bc - ac;
        const am = a.momentum_pct ?? Number.NEGATIVE_INFINITY;
        const bm = b.momentum_pct ?? Number.NEGATIVE_INFINITY;
        if (bm !== am) return bm - am;
        return a.ticker.localeCompare(b.ticker);
      }
      const ac = a.crossed_200dma_recently ? 1 : 0;
      const bc = b.crossed_200dma_recently ? 1 : 0;
      if (bc !== ac) return bc - ac;
      return 0;
    });
  }, [rows, rankedList]);

  useEffect(() => {
    const parts = activeTickerKey.split(":");
    const joined = parts.slice(3).join(":");
    void loadRows(joined ? joined.split(",") : []);
  }, [activeTickerKey, loadRows]);

  const refreshPrices = useCallback(() => {
    if (!activeTickers.length) return;
    void loadRows(activeTickers, true);
  }, [activeTickers, loadRows]);

  const [fillQtrBusy, setFillQtrBusy] = useState(false);
  const [fillQtrLabel, setFillQtrLabel] = useState<string | null>(null);

  const fillMissingQuarters = useCallback(async () => {
    const tickers = activeTickers.map((t) => t.trim().toUpperCase()).filter(Boolean);
    if (!tickers.length) return;
    setFillQtrBusy(true);
    setFillQtrLabel("Fill Quarters · missing-only…");
    let remaining = 1;
    let saved = 0;
    let failed = 0;
    const postBatch = async () => {
      const maxAttempts = 4;
      let lastErr: Error | null = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          const res = await fetch("/api/quarters-fill", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              market: "All",
              tickers,
              limit: 8,
              concurrency: 2,
              missingOnly: true,
            }),
            cache: "no-store",
          });
          const json = (await res.json()) as {
            ok?: boolean;
            saved?: number;
            failed?: number;
            remaining?: number;
            error?: string;
            message?: string;
          };
          if (!res.ok || json.ok === false) {
            throw new Error(json.error || json.message || "Quarters fill failed");
          }
          return json;
        } catch (e) {
          lastErr = e instanceof Error ? e : new Error(String(e));
          const msg = lastErr.message || "";
          const retryable =
            /failed to fetch|networkerror|load failed|aborted|timeout|timed out/i.test(
              msg,
            ) ||
            lastErr.name === "TimeoutError" ||
            lastErr.name === "AbortError";
          if (!retryable || attempt === maxAttempts) break;
          setFillQtrLabel(`Fill Quarters · reconnect ${attempt}/${maxAttempts - 1}…`);
          await new Promise((r) => setTimeout(r, 700 * attempt));
        }
      }
      throw lastErr ?? new Error("Quarters fill failed");
    };

    try {
      for (let round = 1; round <= 80; round += 1) {
        const json = await postBatch();
        saved += json.saved ?? 0;
        failed += json.failed ?? 0;
        remaining = json.remaining ?? 0;
        setFillQtrLabel(
          remaining <= 0
            ? `Quarters done · +${saved} cached`
            : `Fill Quarters · +${saved} · ${failed} miss · ${remaining} left`,
        );
        if (remaining <= 0) break;
      }
      setListEpoch((n) => n + 1);
    } catch (e) {
      setFillQtrLabel(e instanceof Error ? e.message : "Quarters fill failed");
    } finally {
      setFillQtrBusy(false);
    }
  }, [activeTickers]);

  const needle = q.trim().toLowerCase();
  const ratingCounts = new Map<string, number>();
  if (showScores)
    for (const r of sortedRows) {
      if (!exchangeMatch(r.market, exch)) continue;
      const sc = holdScores?.scores[r.ticker.toUpperCase()];
      const k = sc && sc.scored >= 0 ? sc.rating : "Not scored";
      ratingCounts.set(k, (ratingCounts.get(k) ?? 0) + 1);
    }
  const visible = sortedRows.filter((r) => {
    if (!exchangeMatch(r.market, exch)) return false;
    if (showScores && ratingFilter.length) {
      const sc = holdScores?.scores[r.ticker.toUpperCase()];
      const rating = sc && sc.scored >= 0 ? sc.rating : "Not scored";
      if (!ratingFilter.includes(rating)) return false;
    }
    if (!needle) return true;
    return (
      r.ticker.toLowerCase().includes(needle) ||
      r.company.toLowerCase().includes(needle) ||
      (r.sector || "").toLowerCase().includes(needle) ||
      (r.sub_sector || "").toLowerCase().includes(needle)
    );
  });

  return (
    <section className="panel wl-panel wl-panel--simple">
      <header className="wl-simple-head">
        <div>
          <h1 className="wl-simple-title">Watchlist</h1>
          <p className="wl-simple-sub">
            {list === "dashboard"
              ? "200 DMA ↑, BB W, and TQ W on Holdings and named lists. From shows which list. Name opens TradingView."
              : "Search a ticker to add it. Industry sits under the name. Expand (+) for tape and quarters."}
          </p>
        </div>
        <span className="wl-simple-count" role="status">
          {list === "dashboard"
            ? "Dashboard"
            : error
              ? error
              : notice
                ? notice
                : busy
                ? "Loading…"
                : activeTickers.length === 0
                  ? "Empty"
                  : `${visible.length} of ${activeTickers.length}`}
        </span>
      </header>
      <FundPagesBar />

      <div className="wl-list-chips" role="tablist" aria-label="List">
        <button
          type="button"
          role="tab"
          aria-selected={list === "watch"}
          className={`chip tag-chip${list === "watch" ? " on" : ""}`}
          onClick={selectWatch}
        >
          Watchlist
          <span className="chip-count">{tickers.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={list === "holdings"}
          className={`chip tag-chip tag-hold${list === "holdings" ? " on" : ""}`}
          onClick={() => selectHoldings()}
        >
          Holdings
          <span className="chip-count">{holdTickers.length}</span>
        </button>
        {namedLists.map((nl, i) => (
          <button
            key={nl.key}
            type="button"
            role="tab"
            aria-selected={list === "named" && namedKey === nl.key}
            className={`chip tag-chip wl-named-chip${list === "named" && namedKey === nl.key ? " on" : ""
              }`}
            style={{
              ["--wl-named-h" as string]: String(namedListChipHue(i)),
            }}
            onClick={() => selectNamed(nl.key)}
          >
            {nl.label}
            <span className="chip-count">{nl.count}</span>
          </button>
        ))}

        {list === "named" && renameOpen ? (
          <span className="wl-new-list">
            <input
              className="miq-search"
              type="text"
              placeholder="Rename list"
              value={renameName}
              onChange={(e) => setRenameName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void renameList();
                if (e.key === "Escape") setRenameOpen(false);
              }}
              autoFocus
            />
            <button type="button" className="btn-ghost" onClick={() => void renameList()}>
              Save
            </button>
          </span>
        ) : list === "named" ? (
          <button
            type="button"
            className="chip tag-chip"
            onClick={() => {
              setNewListOpen(false);
              setRenameName(namedLabel);
              setRenameOpen(true);
            }}
            title={`Rename ${namedLabel}`}
          >
            Rename
          </button>
        ) : null}
        {list === "named" && !renameOpen ? (
          <button type="button" className="chip tag-chip wl-del-list" onClick={() => void deleteList()} title={`Delete ${namedLabel}`}>
            Delete list
          </button>
        ) : null}
        {newListOpen ? (
          <span className="wl-new-list">
            <input
              className="miq-search"
              type="text"
              placeholder="List name"
              value={newListName}
              onChange={(e) => setNewListName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void createList();
                if (e.key === "Escape") {
                  setNewListOpen(false);
                  setNewListName("");
                }
              }}
              autoFocus
            />
            <button type="button" className="btn-ghost" onClick={() => void createList()}>
              Create
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="chip tag-chip"
            onClick={() => {
              setRenameOpen(false);
              setNewListOpen(true);
            }}
            title="Create a named list with momentum ranks and 200 DMA, like Alpha"
          >
            + List
          </button>
        )}
      </div>

      {list === "dashboard" ? (
        <WatchlistDashboard entries={dashEntries} />
      ) : (
        <>
      <div className="wl-simple-toolbar">
        <div className="theme-stock-search theme-stock-search--inline wl-add-search">
          <TickerSuggest
            value={addQ}
            onChange={setAddQ}
            placeholder={
              list === "common"
                ? "Common is read-only — names on two or more lists"
                : list === "holdings"
                  ? "Search ticker or company to add to holdings…"
                  : list === "named"
                    ? `Search ticker or company to add to ${namedLabel}…`
                    : "Search ticker or company to add…"
            }
            className="theme-stock-suggest-input"
            disabled={list === "common"}
            onSelect={(hit) => {
              if (list === "common") return;
              if (list === "holdings") {
                void addHolding(hit);
                return;
              }
              if (list === "named") {
                void addNamedTicker(hit);
                return;
              }
              addWatch(hit.ticker);
              setAddQ("");
            }}
            onSubmit={(t) => {
              if (list === "common") return;
              const sym = t.trim().toUpperCase();
              if (!sym) return;
              if (list === "holdings") {
                void addHolding({ ticker: sym });
                return;
              }
              if (list === "named") {
                void addNamedTicker({ ticker: sym });
                return;
              }
              addWatch(sym);
              setAddQ("");
            }}
          />
        </div>
        <ExchangeSeg value={exch} onChange={setExch} markets={sortedRows.map((r) => r.market)} />
        <input
          className="miq-search"
          type="search"
          placeholder="Filter this list…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          disabled={!activeTickers.length}
        />
        <button
          type="button"
          className="btn-ghost"
          disabled={busy || !activeTickers.length}
          onClick={refreshPrices}
          title="Refresh prices and tape for the visible list"
        >
          {busy ? "Refreshing…" : "Refresh prices"}
        </button>
        <button
          type="button"
          className={`chip chip-scan tag-chip${fillQtrBusy ? " busy on" : ""}`}
          disabled={fillQtrBusy || !activeTickers.length}
          onClick={() => void fillMissingQuarters()}
          title="Fill missing quarterly Sales/OP for this list"
        >
          {fillQtrBusy ? "…" : "Fill Quarters"}
        </button>
      </div>
      {fillQtrLabel ? (
        <p className="hint tight wl-qtr-fill-status" role="status">
          {fillQtrLabel}
        </p>
      ) : null}

      {activeTickers.length === 0 ? (
        <p className="miq-empty-hint">
          {list === "holdings"
            ? "No holdings on file — search a ticker to add one."
            : list === "named"
              ? `No names in ${namedLabel} yet — search a ticker to add one.`
              : list === "common"
                ? "No names sit on two or more of Holdings and named lists yet."
                : "Click + Watch next to any stock on Scan."}
        </p>
      ) : (
        <div className="table-wrap">
          {showScores && holdScores && !holdScores.job?.running ? (
            <div className="wl-score-now">
              <span className="vx-hint">
                {holdScores.missing ? `${holdScores.missing} of ${holdScores.total} Watchlist stocks not scored` : "Scores saved"} · scoring runs only when
                you ask, in the background
              </span>
              <button type="button" className="btn-ghost" disabled={scoreStarting} onClick={() => void scoreNow()}>
                {scoreStarting ? "Starting…" : "Score now"}
              </button>
            </div>
          ) : null}
          {showScores && holdScores && holdScores.total && holdScores.missing > 0 && (holdScores.job?.running || holdScores.paused) ? (
            (() => {
              // Whole Watchlist (every list); hidden once everything is scored.
              const { scored, total, missing: left } = holdScores;
              const pct = Math.round((scored / total) * 100);
              const running = !!holdScores.job?.running;
              const here = activeTickers.filter((t) => !holdScores.scores[t.toUpperCase()]).length;
              return (
                <div className="wl-score-progress" role="status">
                  <div className="wl-score-progress-head">
                    <span>
                      <b>Scoring all Watchlist stocks</b> {scored} of {total}
                      {here ? ` · ${here} left in this list (first in line)` : " · this list is done"}
                    </span>
                    <span className="wl-score-progress-note">
                      {holdScores.paused
                        ? `Screener paused until ${new Date(holdScores.paused).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}: resumes after`
                        : running
                          ? `${left} left · about 2 a minute (~${left >= 120 ? `${Math.round(left / 120)} h` : `${Math.max(1, Math.round(left / 2))} min`})`
                          : `${left} not scored yet`}
                    </span>
                  </div>
                  <div
                    className={`wl-score-bar${running ? " wl-score-bar--run" : ""}`}
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    role="progressbar"
                  >
                    <span style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })()
          ) : null}
          {showScores ? (
            <div className="wl-rating-boxes" role="group" aria-label="Filter by final rating">
              <span className="wl-rating-boxes-label">Final rating</span>
              {["Excellent", "Good", "Average", "Poor", "Incomplete", "No data", "Not scored"]
                .filter((o) => (ratingCounts.get(o) ?? 0) > 0 || ratingFilter.includes(o))
                .map((o) => (
                  <label key={o} className={`wl-rating-box${ratingFilter.includes(o) ? " on" : ""}`}>
                    <input
                      type="checkbox"
                      checked={ratingFilter.includes(o)}
                      onChange={(e) =>
                        setRatingFilter((cur) => (e.target.checked ? [...cur, o] : cur.filter((x) => x !== o)))
                      }
                    />
                    {o} <em>{ratingCounts.get(o) ?? 0}</em>
                  </label>
                ))}
              {ratingFilter.length ? (
                <button type="button" className="link-btn" onClick={() => setRatingFilter([])}>
                  Clear
                </button>
              ) : null}
            </div>
          ) : null}
          <table className={`data-table wl-simple-table${showScores ? " napkin-vx wl-scores" : ""}`}>
            <colgroup>
              <col className="col-name" />
              <col className="col-mcap_cr" />
              <col className="col-price" />
              <col className="col-chg" />
              {showMomentumColumn ? <col className="col-mom" /> : null}
              {showScores ? REVIEW_SCORE_HEADERS.map((h) => <col key={h.label} className="col-rs" />) : null}
              <col className="col-remove" />
            </colgroup>
            <thead>
              <tr>
                <th className="col-name">Company</th>
                <th className="num col-mcap_cr">MCap</th>
                <th className="num col-price">Price</th>
                <th className="num col-chg" title="Today vs previous close">
                  1D
                </th>
                {showMomentumColumn ? (
                  <th className="num col-mom" title="12-1 momentum">
                    Mom
                  </th>
                ) : null}
                {showScores
                  ? REVIEW_SCORE_HEADERS.map((h) => (
                      <th key={h.label} className={h.num ? "num col-rs" : "col-rs"} title={h.title}>
                        {h.label}
                      </th>
                    ))
                  : null}
                <th className="col-remove" />
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <WatchlistRow
                  key={r.ticker}
                  r={r}
                  canRemove={list === "watch"}
                  showMomentumColumn={showMomentumColumn}
                  showScores={showScores}
                  score={holdScores?.scores[r.ticker.toUpperCase()]}
                  scoreQueued={!!holdScores?.job?.running}
                  onOpenScore={(row, kind) => setScoreDrawer({ row, kind })}
                  onRemoveHold={
                    list === "holdings"
                      ? removeHolding
                      : list === "named"
                        ? removeNamedTicker
                        : undefined
                  }
                />
              ))}
            </tbody>
          </table>
          <ReviewScoreDrawer drawer={scoreDrawer} onClose={closeScoreDrawer} />
        </div>
      )}
        </>
      )}
    </section>
  );
}
