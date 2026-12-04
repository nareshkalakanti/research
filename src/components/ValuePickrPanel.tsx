"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

type Topic = { id: number; title: string; slug: string; posts_2026: number; last_post: string | null; analyzed: boolean };
type Job = {
  running: boolean;
  phase: string;
  pages: number;
  topics_found: number;
  topics_done: number;
  topics_changed: number;
  topics_failed?: number;
  posts_added: number;
  current: string | null;
  error: string | null;
};
type Point = { text: string; posts: number[] };
type Month = { month: string; posts: number; score: number | null; keywords: string[]; evidence: number[]; note?: string };
type Win = { key: "1W" | "1M" | "3M" | "6M"; days: number; posts: number; scored: number; score: number | null; keywords: string[]; evidence: number[] };
type Analysis = {
  topic: { id: number; title: string; slug: string; url: string };
  posts_2026: number;
  windows: Win[];
  months: Month[];
  strengths: Point[];
  weaknesses: Point[];
  summary: Point[];
  generated_at: string;
  model: string;
  post_numbers: Record<string, number>;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—");

/** ValuePickr · Stock Opportunities — 2026 discussions, analysed by the local LLM with post citations. */
export function ValuePickrPanel() {
  const [topics, setTopics] = useState<Topic[] | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [totalPosts, setTotalPosts] = useState(0);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Topic | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const selRef = useRef<number | null>(null);

  const loadTopics = useCallback(async () => {
    const j = await (await fetch("/api/valuepickr", { cache: "no-store" })).json();
    if (!j.ok) return setErr(j.error || "Could not load");
    setTopics(j.topics);
    setJob(j.job);
    setLastSync(j.last_sync);
    setTotalPosts(j.posts);
  }, []);

  useEffect(() => {
    void loadTopics();
  }, [loadTopics]);

  // Poll while the forum sync runs.
  useEffect(() => {
    if (!job?.running) return;
    const t = window.setInterval(() => void loadTopics(), 3000);
    return () => window.clearInterval(t);
  }, [job?.running, loadTopics]);

  // While the local AI runs, show where it is (scoring posts → writing points).
  useEffect(() => {
    if (!busy || !sel) return;
    const id = sel.id;
    const t = window.setInterval(async () => {
      const j = await (await fetch(`/api/valuepickr?topic=${id}`, { cache: "no-store" })).json().catch(() => null);
      if (selRef.current === id) setProg(j?.progress ?? null);
    }, 2500);
    return () => window.clearInterval(t);
  }, [busy, sel]);

  const open = async (t: Topic) => {
    setSel(t);
    selRef.current = t.id;
    setAnalysis(null);
    setErr(null);
    const j = await (await fetch(`/api/valuepickr?topic=${t.id}`, { cache: "no-store" })).json();
    if (selRef.current !== t.id) return;
    setCounts(j.counts ?? {});
    setAnalysis(j.analysis ?? null);
    setBusy(!!j.analyzing);
  };

  const analyze = async () => {
    if (!sel) return;
    const id = sel.id;
    setBusy(true);
    setErr(null);
    try {
      const j = await (
        await fetch("/api/valuepickr", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "analyze", topic: id }),
        })
      ).json();
      if (selRef.current !== id) return;
      if (!j.ok) setErr(j.error || "Analysis failed");
      else {
        setAnalysis(j.analysis);
        setCounts(j.counts ?? {});
        setTopics((cur) => cur?.map((x) => (x.id === id ? { ...x, analyzed: true } : x)) ?? cur);
      }
    } finally {
      if (selRef.current === id) setBusy(false);
    }
  };

  const sync = async (action: "sync" | "stop") => {
    const j = await (
      await fetch("/api/valuepickr", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) })
    ).json();
    if (j.job) setJob(j.job);
  };

  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (topics ?? []).filter((t) => !n || t.title.toLowerCase().includes(n));
  }, [topics, q]);

  const postUrl = (id: number) =>
    analysis ? `${analysis.topic.url}/${analysis.post_numbers[String(id)] ?? ""}` : "#";

  const cites = (ids: number[]) => (
    <span className="vp-cites">
      {ids.slice(0, 4).map((id) => (
        <a key={id} href={postUrl(id)} target="_blank" rel="noopener noreferrer" title="Open the post on ValuePickr">
          #{analysis?.post_numbers[String(id)] ?? id}
        </a>
      ))}
    </span>
  );

  const pct = job && job.topics_changed ? Math.round((job.topics_done / job.topics_changed) * 100) : 0;
  const progNum = /(\d+)\s*\/\s*(\d+)/.exec(prog || "");
  const progPct = progNum ? Math.round((Number(progNum[1]) / Math.max(1, Number(progNum[2]))) * 100) : null;
  const selName = sel ? splitTitle(sel.title) : null;

  return (
    <div className="vp-page">
      <header className="vp-head">
        <div className="vp-head-main">
          <h2>ValuePickr 2026</h2>
          <span className="vp-muted">
            {totalPosts.toLocaleString("en-IN")} posts · {topics?.length ?? 0} companies
            {lastSync ? ` · synced ${fmtDate(lastSync)}` : ""}
          </span>
        </div>
        <div className="vp-head-sync">
          {job?.running ? (
            <span
              className="vp-sync"
              aria-live="polite"
              title={
                job.phase === "topics"
                  ? `Finding 2026 topics… ${job.topics_found} so far (page ${job.pages})`
                  : `${job.topics_done}/${job.topics_changed} topics · ${job.posts_added.toLocaleString("en-IN")} new posts${job.topics_failed ? ` · ${job.topics_failed} skipped` : ""}${job.current ? `\nNow: ${job.current}` : ""}`
              }
            >
              <span className="vp-muted">Syncing {job.phase === "topics" ? "topics" : `${pct}%`}</span>
              <span className="vp-bar">
                <span style={{ width: `${job.phase === "topics" ? 4 : Math.max(4, pct)}%` }} />
              </span>
            </span>
          ) : job?.phase === "error" ? (
            <span className="vp-err" title={job.error || ""}>
              Sync failed
            </span>
          ) : job?.topics_failed ? (
            <span className="vp-muted" title="Forum timeouts; Sync again to retry them">
              {job.topics_failed} skipped
            </span>
          ) : null}
          <button type="button" className="vp-btn" onClick={() => void sync(job?.running ? "stop" : "sync")}>
            {job?.running ? "Stop" : "Sync"}
          </button>
        </div>
      </header>

      <div className="vp-grid">
        <aside className="vp-list">
          <input className="vp-search" placeholder="Search company…" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul>
            {shown.map((t) => {
              const n = splitTitle(t.title);
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    className={`vp-topic${sel?.id === t.id ? " on" : ""}`}
                    onClick={() => void open(t)}
                    title={`${t.title}\n${t.posts_2026} posts in 2026 · last ${fmtDate(t.last_post)}${t.analyzed ? " · analysed" : ""}`}
                  >
                    <span className="vp-topic-title">
                      {t.analyzed ? <span className="vp-topic-done" aria-label="analysed" /> : null}
                      {n.name}
                    </span>
                    <span className="vp-topic-meta">{t.posts_2026}</span>
                  </button>
                </li>
              );
            })}
            {topics && !shown.length ? <li className="vp-muted vp-empty">{topics.length ? "No match" : "Sync the forum to start"}</li> : null}
          </ul>
        </aside>

        <section className="vp-detail">
          {!sel || !selName ? (
            <div className="vp-blank">
              <p>Pick a company to see what the forum said about it in 2026.</p>
            </div>
          ) : (
            <>
              <div className="vp-detail-head">
                <div className="vp-detail-id">
                  <h3>{selName.name}</h3>
                  {selName.tag ? <p className="vp-tagline">{selName.tag}</p> : null}
                  <p className="vp-muted">
                    {sel.posts_2026} posts in 2026 · last {fmtDate(sel.last_post)} ·{" "}
                    <a href={`https://forum.valuepickr.com/t/${sel.slug}/${sel.id}`} target="_blank" rel="noopener noreferrer">
                      Open thread ↗
                    </a>
                  </p>
                </div>
                <div className="vp-analyse">
                  <button
                    type="button"
                    className="vp-btn"
                    disabled={busy}
                    onClick={() => void analyze()}
                    title={analysis ? `Analysed ${fmtDate(analysis.generated_at)} with ${analysis.model}` : "Score the 2026 posts with the local AI"}
                  >
                    {busy ? "Analysing…" : analysis ? "Re-analyse" : "Analyse"}
                  </button>
                  {busy ? (
                    <span className="vp-analyse-prog" aria-live="polite">
                      <span className="vp-bar">
                        <span style={{ width: `${progPct ?? 4}%` }} />
                      </span>
                      <span className="vp-muted">{prog || "Starting…"}</span>
                    </span>
                  ) : null}
                </div>
              </div>
              {err ? <p className="vp-err">{err}</p> : null}

              {analysis ? (
                <div className="vp-wins">
                  {analysis.windows.map((w) => (
                    <div
                      key={w.key}
                      className="vp-win"
                      title={`Last ${w.days} days · ${w.posts} posts, ${w.scored} with a view${w.keywords.length ? `\n${w.keywords.join("\n")}` : ""}`}
                    >
                      <span className="vp-win-k">{WIN_LABEL[w.key]}</span>
                      <strong className={`vp-win-v${w.score == null ? " na" : ""}`}>{w.score ?? "N/A"}</strong>
                      <span className="vp-meter" aria-hidden>
                        <span style={{ width: `${w.score ?? 0}%` }} />
                        <i />
                      </span>
                      <span className="vp-muted">{w.posts ? `${w.posts} posts` : "no posts"}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              <MonthChart months={analysis?.months ?? null} counts={counts} />

              {analysis ? (
                <>
                  <div className="vp-two">
                    <PointList title="Strengths" points={analysis.strengths} cites={cites} />
                    <PointList title="Weaknesses" points={analysis.weaknesses} cites={cites} />
                  </div>
                  <PointList title="What the 2026 discussion says" points={analysis.summary} cites={cites} />

                  <div className="vp-card">
                    <h4>Month by month</h4>
                    <table className="vp-table">
                      <thead>
                        <tr>
                          <th>Month</th>
                          <th className="vp-r">Posts</th>
                          <th className="vp-r" title="1–100 · 100 = most positive · N/A when the month has too little evidence">
                            Score
                          </th>
                          <th>From the posts</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analysis.months.map((m) => (
                          <tr key={m.month}>
                            <td className="vp-nowrap">{MONTHS[Number(m.month.slice(5, 7)) - 1]}</td>
                            <td className="vp-num vp-r">{m.posts}</td>
                            <td className="vp-num vp-r" title={m.note || undefined}>
                              {m.score ?? <span className="vp-muted">N/A</span>}
                            </td>
                            <td>
                              {m.keywords.length ? m.keywords.join(" · ") : <span className="vp-muted">{m.note || "—"}</span>}{" "}
                              {m.evidence.length ? cites(m.evidence) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="vp-muted vp-foot">
                    2026 posts only. Each post is scored once by the local AI; periods are like-weighted averages. Points link to
                    their posts; uncited points are dropped. Fewer than 2 scored posts → N/A.
                  </p>
                </>
              ) : busy ? null : (
                <p className="vp-muted">Not analysed yet. Analyse scores each 2026 post with the local AI (a few minutes).</p>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

const WIN_LABEL: Record<Win["key"], string> = { "1W": "Last week", "1M": "Last month", "3M": "Last 3 months", "6M": "Last 6 months" };

/** Forum titles are "Company - pitch": split into the name and the tagline. */
function splitTitle(title: string): { name: string; tag: string | null } {
  const m = /^(.{3,}?)(?:\s*[-–—|:]\s+|\s+[-–—|]\s*|_)(.+)$/.exec(title.trim());
  return m ? { name: m[1]!.trim(), tag: m[2]!.trim() } : { name: title.trim(), tag: null };
}

function PointList({ title, points, cites }: { title: string; points: Point[]; cites: (ids: number[]) => ReactNode }) {
  return (
    <div className="vp-card">
      <h4>{title}</h4>
      {points.length ? (
        <ol className="vp-points">
          {points.map((p, i) => (
            <li key={i}>
              {p.text} {cites(p.posts)}
            </li>
          ))}
        </ol>
      ) : (
        <p className="vp-muted">N/A</p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ chart

const W = 760;
const PAD = { l: 34, r: 12 };

function useMonthsAxis() {
  const last = Number(new Date().toISOString().slice(5, 7));
  return Array.from({ length: last }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`);
}

/**
 * One card, two stacked plots on the same months: sentiment (1–100, line, gaps at N/A)
 * and posts per month (bars). Separate y-scales, never a dual axis. Hover a month for detail.
 */
function MonthChart({ months, counts }: { months: Month[] | null; counts: Record<string, number> }) {
  const axis = useMonthsAxis();
  const [hi, setHi] = useState<number | null>(null);
  const S = months ? { t: 10, h: 150 } : null; // sentiment plot
  const V = { t: S ? S.t + S.h + 22 : 10, h: 46 }; // volume plot
  const H = V.t + V.h + 22;
  const iw = W - PAD.l - PAD.r;
  const step = iw / Math.max(1, axis.length);
  const x = (i: number) => PAD.l + step * (i + 0.5);
  const y = (v: number) => (S ? S.t + S.h - (v / 100) * S.h : 0);
  const by = new Map((months ?? []).map((m) => [m.month, m]));
  const pts = axis.map((m, i) => ({ m, i, row: by.get(m), v: by.get(m)?.score ?? null, n: counts[m] ?? 0 }));
  const max = Math.max(1, ...pts.map((p) => p.n));
  const bw = Math.min(22, step * 0.42);

  const segs: string[] = [];
  let cur: string[] = [];
  for (const p of pts) {
    if (p.v == null) {
      if (cur.length) segs.push(cur.join(" "));
      cur = [];
    } else cur.push(`${cur.length ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`);
  }
  if (cur.length) segs.push(cur.join(" "));
  const h = hi == null ? null : pts[hi];

  return (
    <figure className="vp-card vp-chart">
      <div className="vp-chart-head">
        <span>{months ? "Sentiment and posts by month" : "Posts by month"}</span>
        <span className="vp-muted">{months ? "score 1–100 · 50 = neutral" : "analyse to add the sentiment line"}</span>
      </div>
      <div className="vp-chart-wrap" onMouseLeave={() => setHi(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="2026 sentiment score and posts by month">
          {S ? (
            <>
              {[0, 50, 100].map((v) => (
                <g key={v}>
                  <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className={v === 50 ? "vp-mid" : "vp-grid-line"} />
                  <text x={PAD.l - 6} y={y(v) + 4} className="vp-tick" textAnchor="end">
                    {v}
                  </text>
                </g>
              ))}
              <text x={PAD.l} y={V.t - 7} className="vp-tick vp-tick-sub">
                Posts
              </text>
            </>
          ) : null}
          {h ? <line x1={x(h.i)} x2={x(h.i)} y1={S ? S.t : V.t} y2={V.t + V.h} className="vp-cross" /> : null}
          {segs.map((d, i) => (
            <path key={i} d={d} className="vp-line" />
          ))}
          {S
            ? pts.map((p) =>
                p.v == null ? (
                  <text key={p.m} x={x(p.i)} y={y(50) - 7} className="vp-na" textAnchor="middle">
                    N/A
                  </text>
                ) : (
                  <circle key={p.m} cx={x(p.i)} cy={y(p.v)} r={hi === p.i ? 5.5 : 4} className="vp-dot" />
                ),
              )
            : null}
          <line x1={PAD.l} x2={W - PAD.r} y1={V.t + V.h} y2={V.t + V.h} className="vp-grid-line" />
          {pts.map((p) => {
            const hg = p.n ? Math.max(2, (p.n / max) * V.h) : 0;
            return hg ? (
              <rect key={p.m} x={x(p.i) - bw / 2} y={V.t + V.h - hg} width={bw} height={hg} rx={3} className={`vp-bar-mark${hi === p.i ? " on" : ""}`} />
            ) : null;
          })}
          {pts.map((p) => (
            <text key={p.m} x={x(p.i)} y={H - 6} className={`vp-tick${hi === p.i ? " on" : ""}`} textAnchor="middle">
              {MONTHS[p.i]}
            </text>
          ))}
          {pts.map((p) => (
            <rect key={p.m} x={x(p.i) - step / 2} y={0} width={step} height={H} fill="transparent" onMouseEnter={() => setHi(p.i)} />
          ))}
        </svg>
        {h ? (
          <div className={`vp-tip${h.i > axis.length / 2 ? " left" : ""}`} style={{ left: `${(x(h.i) / W) * 100}%` }}>
            <strong>{monthLabel(h.m)}</strong>
            {months ? <span>{h.v != null ? `Score ${h.v}` : `N/A · ${h.row?.note || "too few posts"}`}</span> : null}
            <span className="vp-muted">{h.n} posts</span>
            {h.row?.keywords.length ? <span className="vp-tip-q">{h.row.keywords.slice(0, 3).join(" · ")}</span> : null}
          </div>
        ) : null}
      </div>
    </figure>
  );
}
