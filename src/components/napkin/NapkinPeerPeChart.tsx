"use client";

import { useEffect, useMemo, useState } from "react";
import { observePeerPe } from "@/lib/napkin/chart-grade";
import type { PeerPeComparison, PeerPeRow } from "@/lib/napkin/peer-pe";

function fmtPe(n: number): string {
  return `${n.toFixed(1)}x`;
}

function BarChart({ peers }: { peers: PeerPeRow[] }) {
  const chart = useMemo(() => {
    if (peers.length < 1) return null;
    const W = 520;
    const H = 170;
    const padL = 44;
    const padR = 12;
    const padT = 24;
    const padB = 36;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxPe = Math.max(...peers.map((p) => p.pe), 1);
    const yTop = Math.ceil(maxPe / 25) * 25 || 25;
    const gap = 8;
    const bw = Math.max(16, (plotW - gap * (peers.length + 1)) / peers.length);
    const yOf = (v: number) => padT + plotH * (1 - v / yTop);
    const ticks: number[] = [];
    const step = yTop <= 50 ? 10 : yTop <= 150 ? 25 : 50;
    for (let v = 0; v <= yTop; v += step) ticks.push(v);
    return { W, H, padL, padR, padT, padB, plotW, plotH, yTop, bw, gap, yOf, ticks };
  }, [peers]);

  if (!chart) return null;

  return (
    <svg
      className="vx-earn-svg"
      viewBox={`0 0 ${chart.W} ${chart.H}`}
      width="100%"
      role="img"
      aria-label="Peer comparison P/E"
    >
      {chart.ticks.map((v) => {
        const y = chart.yOf(v);
        return (
          <g key={v}>
            <line
              x1={chart.padL}
              y1={y}
              x2={chart.W - chart.padR}
              y2={y}
              className="vx-earn-guide"
            />
            <text x={chart.padL - 6} y={y + 3} textAnchor="end" className="vx-earn-axis">
              {v.toFixed(0)}x
            </text>
          </g>
        );
      })}
      {peers.map((p, i) => {
        const x = chart.padL + chart.gap + i * (chart.bw + chart.gap);
        const y = chart.yOf(p.pe);
        const h = Math.max(2, chart.padT + chart.plotH - y);
        return (
          <g key={p.ticker}>
            <rect
              x={x}
              y={y}
              width={chart.bw}
              height={h}
              rx={3}
              className={p.subject ? "vx-earn-bar--earn" : "vx-earn-bar--rev"}
            >
              <title>{`${p.name} · ${fmtPe(p.pe)}`}</title>
            </rect>
            <text x={x + chart.bw / 2} y={y - 5} textAnchor="middle" className="vx-earn-axis">
              {fmtPe(p.pe)}
            </text>
            <text
              x={x + chart.bw / 2}
              y={chart.padT + chart.plotH + 14}
              textAnchor="middle"
              className="vx-earn-axis"
            >
              {p.short_name}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Same-industry Stock P/E bars (subject + largest peers) — earn-card layout + grade. */
export function NapkinPeerPeChart({
  ticker,
  pe,
}: {
  ticker: string;
  /** Subject trailing P/E from Napkin overview when Screener is missing. */
  pe?: number | null;
}) {
  const [data, setData] = useState<PeerPeComparison | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setErr(null);
    const qs = new URLSearchParams({ ticker });
    if (pe != null && Number.isFinite(pe) && pe > 0) qs.set("pe", String(pe));
    void fetch(`/api/napkin/peers?${qs}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: PeerPeComparison | { ok: false; error?: string }) => {
        if (!live) return;
        if (!j || (j as { ok?: boolean }).ok === false) {
          setData(null);
          setErr((j as { error?: string }).error || "No peer P/E data");
          return;
        }
        setData(j as PeerPeComparison);
      })
      .catch((e) => {
        if (live) {
          setData(null);
          setErr(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [ticker, pe]);

  const { subject, others, obs, medianPe, vsPct } = useMemo(() => {
    const peers = data?.peers ?? [];
    const sub = peers.find((p) => p.subject) ?? null;
    const rest = peers.filter((p) => !p.subject);
    const observation = observePeerPe({
      ownPe: sub?.pe ?? null,
      peerPes: rest.map((p) => p.pe),
    });
    let med: number | null = null;
    if (rest.length) {
      const s = [...rest.map((p) => p.pe)].sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      med = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
    }
    const vs =
      sub && med && med > 0 ? Math.round((sub.pe / med - 1) * 100) : null;
    return { subject: sub, others: rest, obs: observation, medianPe: med, vsPct: vs };
  }, [data]);

  return (
    <div className="napkin-alpha-card napkin-alpha-card--earn">
      {loading ? (
        <p className="vx-empty">Loading peers…</p>
      ) : err ? (
        <p className="vx-msg vx-msg--err">{err}</p>
      ) : !data?.peers.length ? (
        <p className="vx-empty">No industry peers with Stock P/E yet.</p>
      ) : (
        <>
          <div className="vx-earn-head">
            <div>
              <h3 className="vx-earn-title">Peer Comparison (P/E)</h3>
              <p className="vx-earn-sub">
                {data.industry || "Screener industry"} · {ticker}
              </p>
              <div className="vx-earn-legend">
                <span className="vx-earn-leg vx-earn-leg--rev">
                  Peers {others.length}
                </span>
                <span className="vx-earn-leg vx-earn-leg--earn">
                  {subject ? `${subject.short_name} ${fmtPe(subject.pe)}` : ticker}
                </span>
              </div>
              {obs ? (
                <p
                  className={`vx-earn-grade vx-earn-grade--${obs.grade.toLowerCase()}`}
                  title={obs.summary}
                >
                  <strong>{obs.grade}</strong>
                  <span>
                    · score {obs.score.toFixed(1)}/10 · {obs.summary}
                  </span>
                </p>
              ) : null}
            </div>
            <span className="vx-earn-period">Stock P/E</span>
          </div>
          <div className="vx-earn-body">
            <BarChart peers={data.peers} />
            <aside className="vx-earn-metrics">
              <span className="vx-label vx-label--title">Observation</span>
              <div className="vx-earn-metric">
                <span>Own P/E</span>
                <strong>{subject ? fmtPe(subject.pe) : "—"}</strong>
              </div>
              <div className="vx-earn-metric">
                <span>Peer median</span>
                <strong>{medianPe != null ? fmtPe(medianPe) : "—"}</strong>
              </div>
              <div className="vx-earn-metric">
                <span>Vs peers</span>
                <strong
                  className={
                    vsPct == null ? undefined : vsPct <= 0 ? "pos-t" : "neg"
                  }
                >
                  {vsPct == null
                    ? "—"
                    : `${vsPct > 0 ? "+" : ""}${vsPct}%`}
                </strong>
              </div>
              <div className="vx-earn-metric">
                <span>Peers with P/E</span>
                <strong>{data.industry_with_pe}</strong>
              </div>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
