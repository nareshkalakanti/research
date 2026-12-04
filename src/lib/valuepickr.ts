/**
 * ValuePickr (forum.valuepickr.com, Discourse) — Stock Opportunities, 2026 posts only.
 *
 * Sync: category "latest" pages (newest activity first) until topics go quiet
 * before 2026; for each changed topic, walk its post stream from the END in
 * chunks of 20 and stop at the first post older than 2026. Posts are keyed by
 * Discourse post id (no duplicates); topics remember last_posted_at so an
 * unchanged topic is skipped next time.
 *
 * Analysis: local LLM over that topic's 2026 posts only. Every point must cite
 * real post ids from the topic (checked); keywords must appear in the posts;
 * a month with < MIN_MONTH_POSTS posts is N/A (no score is made up).
 */
import crypto from "crypto";
import { completeJson } from "./llm-client";
import { loadLlmConfig } from "./llm-config";
import { openSqliteNamed } from "./sqlite-utils";

const BASE = "https://forum.valuepickr.com";
const CATEGORY = "/c/stock-opportunities/11";
export const VP_YEAR_START = "2026-01-01T00:00:00.000Z";
const GAP_MS = 1_200;
export const MIN_MONTH_POSTS = 2;

// ---------------------------------------------------------------- storage

type DB = ReturnType<typeof openSqliteNamed>;

function db(): DB {
  const d = openSqliteNamed("valuepickr.db", { readonly: false, wal: true });
  d.pragma("busy_timeout = 5000");
  d.exec(`
    CREATE TABLE IF NOT EXISTS vp_topics (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      slug TEXT NOT NULL,
      created_at TEXT,
      last_posted_at TEXT,
      posts_count INTEGER,
      synced_last_posted_at TEXT,
      synced_at TEXT
    );
    CREATE TABLE IF NOT EXISTS vp_posts (
      id INTEGER PRIMARY KEY,
      topic_id INTEGER NOT NULL,
      post_number INTEGER NOT NULL,
      username TEXT,
      created_at TEXT NOT NULL,
      like_count INTEGER NOT NULL DEFAULT 0,
      cooked TEXT,
      text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS vp_posts_topic ON vp_posts(topic_id, created_at);
    CREATE TABLE IF NOT EXISTS vp_analysis (
      topic_id INTEGER PRIMARY KEY,
      posts_hash TEXT NOT NULL,
      model TEXT,
      generated_at TEXT NOT NULL,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vp_meta (k TEXT PRIMARY KEY, v TEXT);
  `);
  return d;
}

function withDb<T>(fn: (d: DB) => T): T {
  const d = db();
  try {
    return fn(d);
  } finally {
    d.close();
  }
}

// ---------------------------------------------------------------- fetch

let lastCall = 0;
async function getJson(path: string): Promise<unknown> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = GAP_MS - (Date.now() - lastCall);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, {
        headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (research app; personal use)" },
        signal: AbortSignal.timeout(45_000),
      });
    } catch {
      // Timeout / network blip: back off and retry (5s, 10s, 20s, 40s).
      await new Promise((r) => setTimeout(r, 5_000 * 2 ** attempt));
      continue;
    }
    if (res.status >= 500) {
      await new Promise((r) => setTimeout(r, 5_000 * 2 ** attempt));
      continue;
    }
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after")) || 30;
      await new Promise((r) => setTimeout(r, Math.min(ra, 120) * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`ValuePickr ${res.status} ${path}`);
    return res.json();
  }
  throw new Error(`ValuePickr unreachable after retries: ${path}`);
}

/** Discourse "cooked" HTML → readable text (quotes marked, links kept as text). */
export function vpText(cooked: string): string {
  return cooked
    .replace(/<aside class="quote[\s\S]*?<\/aside>/gi, " [quote] ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|h\d|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

type RawTopic = { id: number; title: string; slug: string; created_at: string; last_posted_at: string | null; bumped_at: string; posts_count: number; pinned?: boolean };
type RawPost = { id: number; topic_id: number; post_number: number; username: string; created_at: string; like_count?: number; cooked: string; actions_summary?: Array<{ id: number; count?: number }> };

function likes(p: RawPost): number {
  if (typeof p.like_count === "number") return p.like_count;
  return p.actions_summary?.find((a) => a.id === 2)?.count ?? 0;
}

// ---------------------------------------------------------------- sync job

export type VpJob = {
  running: boolean;
  phase: "idle" | "topics" | "posts" | "done" | "stopped" | "error";
  pages: number;
  topics_found: number;
  topics_done: number;
  topics_changed: number;
  topics_failed: number;
  posts_added: number;
  current: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
};

const g = globalThis as unknown as { __vpJob?: VpJob; __vpStop?: boolean };
function job(): VpJob {
  g.__vpJob ??= {
    running: false,
    phase: "idle",
    pages: 0,
    topics_found: 0,
    topics_done: 0,
    topics_changed: 0,
    topics_failed: 0,
    posts_added: 0,
    current: null,
    error: null,
    started_at: null,
    finished_at: null,
  };
  return g.__vpJob;
}
export const vpJob = (): VpJob => ({ ...job() });
export function stopVpSync(): boolean {
  if (!job().running) return false;
  g.__vpStop = true;
  return true;
}

export function startVpSync(): VpJob {
  const j = job();
  if (j.running) return vpJob();
  Object.assign(j, {
    running: true,
    phase: "topics",
    pages: 0,
    topics_found: 0,
    topics_done: 0,
    topics_changed: 0,
    topics_failed: 0,
    posts_added: 0,
    current: null,
    error: null,
    started_at: new Date().toISOString(),
    finished_at: null,
  });
  g.__vpStop = false;
  void runSync().catch((e) => {
    j.phase = "error";
    j.error = e instanceof Error ? e.message : String(e);
  }).finally(() => {
    j.running = false;
    j.current = null;
    j.finished_at = new Date().toISOString();
    if (j.phase !== "error") j.phase = g.__vpStop ? "stopped" : "done";
    withDb((d) => d.prepare(`INSERT OR REPLACE INTO vp_meta (k, v) VALUES ('last_sync', ?)`).run(j.finished_at));
  });
  return vpJob();
}

async function runSync(): Promise<void> {
  const j = job();
  // 1) Topics active in 2026 (category is sorted by latest activity).
  const topics: RawTopic[] = [];
  for (let page = 0; page < 200 && !g.__vpStop; page++) {
    const data = (await getJson(`${CATEGORY}/l/latest.json?page=${page}`)) as { topic_list?: { topics?: RawTopic[]; more_topics_url?: string } };
    const list = data.topic_list?.topics ?? [];
    j.pages = page + 1;
    let fresh = 0;
    for (const t of list) {
      if (t.pinned) continue;
      if ((t.bumped_at || "") < VP_YEAR_START) continue;
      fresh += 1;
      if ((t.last_posted_at || t.bumped_at || "") >= VP_YEAR_START) topics.push(t);
    }
    j.topics_found = topics.length;
    if (!fresh || !data.topic_list?.more_topics_url) break;
  }

  // 2) Upsert topics; pick the ones whose activity changed since last sync.
  const todo = withDb((d) => {
    const up = d.prepare(`
      INSERT INTO vp_topics (id, title, slug, created_at, last_posted_at, posts_count)
      VALUES (@id, @title, @slug, @created_at, @last_posted_at, @posts_count)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, slug = excluded.slug,
        last_posted_at = excluded.last_posted_at, posts_count = excluded.posts_count`);
    const seen = d.prepare(`SELECT synced_last_posted_at AS s FROM vp_topics WHERE id = ?`);
    const out: RawTopic[] = [];
    for (const t of topics) {
      const prev = (seen.get(t.id) as { s: string | null } | undefined)?.s ?? null;
      up.run({ id: t.id, title: t.title, slug: t.slug, created_at: t.created_at, last_posted_at: t.last_posted_at, posts_count: t.posts_count });
      if (prev !== t.last_posted_at) out.push(t);
    }
    return out;
  });
  j.phase = "posts";
  j.topics_changed = todo.length;

  // 3) Posts per changed topic, newest first, stopping before 2026.
  for (const t of todo) {
    if (g.__vpStop) break;
    j.current = t.title;
    try {
      await syncTopicPosts(t);
    } catch (e) {
      // One bad topic must not end the run; it stays unsynced and is retried next sync.
      j.topics_failed += 1;
      j.error = `${t.title}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
    }
    j.topics_done += 1;
  }
}

async function syncTopicPosts(t: RawTopic): Promise<void> {
  const j = job();
  const first = (await getJson(`/t/${t.id}.json`)) as { post_stream?: { stream?: number[]; posts?: RawPost[] } };
  const stream = first.post_stream?.stream ?? [];
  const have = withDb((d) => new Set((d.prepare(`SELECT id FROM vp_posts WHERE topic_id = ?`).all(t.id) as Array<{ id: number }>).map((r) => r.id)));
  const pre = new Map((first.post_stream?.posts ?? []).map((p) => [p.id, p]));
  const save = (posts: RawPost[]) =>
    withDb((d) => {
      const ins = d.prepare(`
        INSERT OR IGNORE INTO vp_posts (id, topic_id, post_number, username, created_at, like_count, cooked, text)
        VALUES (@id, @topic_id, @post_number, @username, @created_at, @like_count, @cooked, @text)`);
      for (const p of posts) {
        if (p.created_at < VP_YEAR_START) continue;
        const r = ins.run({ id: p.id, topic_id: t.id, post_number: p.post_number, username: p.username, created_at: p.created_at, like_count: likes(p), cooked: p.cooked, text: vpText(p.cooked) });
        if (r.changes) j.posts_added += 1;
      }
    });

  let reachedOld = false;
  for (let end = stream.length; end > 0 && !reachedOld && !g.__vpStop; end -= 20) {
    const ids = stream.slice(Math.max(0, end - 20), end);
    const need = ids.filter((id) => !have.has(id) && !pre.has(id));
    let posts = ids.map((id) => pre.get(id)).filter((p): p is RawPost => !!p);
    if (need.length) {
      const q = need.map((id) => `post_ids[]=${id}`).join("&");
      const more = (await getJson(`/t/${t.id}/posts.json?${q}`)) as { post_stream?: { posts?: RawPost[] } };
      posts = posts.concat(more.post_stream?.posts ?? []);
    }
    save(posts);
    // Stream is chronological: once this chunk reaches before 2026 (or only known posts), stop.
    const oldest = posts.reduce((m, p) => (p.created_at < m ? p.created_at : m), "9999");
    if (oldest < VP_YEAR_START || (!need.length && ids.every((id) => have.has(id)))) reachedOld = true;
  }
  withDb((d) =>
    d.prepare(`UPDATE vp_topics SET synced_last_posted_at = ?, synced_at = ? WHERE id = ?`).run(t.last_posted_at, new Date().toISOString(), t.id),
  );
}

// ---------------------------------------------------------------- reads

export type VpTopicRow = { id: number; title: string; slug: string; posts_2026: number; last_post: string | null; analyzed: boolean };

export function vpTopics(): { topics: VpTopicRow[]; last_sync: string | null; posts: number } {
  return withDb((d) => {
    const topics = d
      .prepare(
        `SELECT t.id, t.title, t.slug, COUNT(p.id) AS posts_2026, MAX(p.created_at) AS last_post,
                (a.topic_id IS NOT NULL) AS analyzed
         FROM vp_topics t
         JOIN vp_posts p ON p.topic_id = t.id
         LEFT JOIN vp_analysis a ON a.topic_id = t.id
         GROUP BY t.id ORDER BY posts_2026 DESC, last_post DESC`,
      )
      .all() as Array<Omit<VpTopicRow, "analyzed"> & { analyzed: number }>;
    const last = d.prepare(`SELECT v FROM vp_meta WHERE k = 'last_sync'`).get() as { v: string } | undefined;
    const n = d.prepare(`SELECT COUNT(*) AS n FROM vp_posts`).get() as { n: number };
    return { topics: topics.map((t) => ({ ...t, analyzed: !!t.analyzed })), last_sync: last?.v ?? null, posts: n.n };
  });
}

type PostRow = { id: number; post_number: number; username: string; created_at: string; like_count: number; text: string };

function topicPosts(topicId: number): PostRow[] {
  return withDb(
    (d) =>
      d
        .prepare(`SELECT id, post_number, username, created_at, like_count, text FROM vp_posts WHERE topic_id = ? ORDER BY created_at`)
        .all(topicId) as PostRow[],
  );
}

// ---------------------------------------------------------------- analysis
//
// Sentiment is scored PER POST (saved in vp_post_scores, so re-analysis only
// scores new posts). Every month / window score is the like-weighted mean of
// its scored posts — 1W/1M/3M/6M and the monthly line all come from the same
// numbers. A period with fewer than MIN_MONTH_POSTS scored posts is N/A.

export type VpPoint = { text: string; posts: number[] };
export type VpMonth = { month: string; posts: number; score: number | null; keywords: string[]; evidence: number[]; note?: string };
export type VpWindow = { key: "1W" | "1M" | "3M" | "6M"; days: number; posts: number; scored: number; score: number | null; keywords: string[]; evidence: number[] };
export type VpAnalysis = {
  topic: { id: number; title: string; slug: string; url: string };
  posts_2026: number;
  windows: VpWindow[];
  months: VpMonth[];
  strengths: VpPoint[];
  weaknesses: VpPoint[];
  summary: VpPoint[];
  generated_at: string;
  model: string;
  /** post id → its post_number (for links /t/slug/id/post_number). */
  post_numbers: Record<string, number>;
};

const SYSTEM_POSTS = `You read ValuePickr forum posts about ONE company and score each post's view of the business/stock.
Use ONLY the post text.
Return ONLY compact JSON: {"s":[[<post id>,<score>], ...]} with one pair per post id given.
score: 85-100 strongly positive (growth, execution, upgrades, buying) · 65-84 mostly positive · 45-64 mixed
25-44 mostly negative (misses, governance or cash-flow worries, selling) · 1-24 strongly negative
0 = the post holds no view on the company (a question, a link, chit-chat, off-topic).`;

const SYSTEM_YEAR = `You analyse ValuePickr forum posts (2026 only) about ONE company for a long-term investor.
Use ONLY the posts given. Never invent company facts, numbers or opinions not present in the posts.
Return ONLY JSON:
{"strengths":[{"text":"...","post_ids":[..]}], "weaknesses":[{"text":"...","post_ids":[..]}], "summary":[{"text":"...","post_ids":[..]}]}
- strengths / weaknesses: business strengths and weaknesses from a long-term view, max 10 each, most important first.
- summary: 3-8 points summarising what the 2026 discussion covered, in time order.
- Every item must cite the ids (from the [id=...] tags) of posts that state it. Items you cannot cite must be left out.
- One short sentence per item.`;

function postLine(p: PostRow, max: number): string {
  const body = p.text.replace(/\s+/g, " ").slice(0, max);
  return `[id=${p.id} #${p.post_number} ${p.created_at.slice(0, 10)} @${p.username} likes=${p.like_count}] ${body}`;
}

/** Fit posts into a char budget: most-liked/longest first, then back in date order. */
function corpus(posts: PostRow[], budget: number, perPost: number): string {
  const ranked = [...posts].sort((a, b) => b.like_count - a.like_count || b.text.length - a.text.length);
  const keep = new Set<number>();
  let used = 0;
  for (const p of ranked) {
    const len = Math.min(p.text.length, perPost) + 60;
    if (used + len > budget) continue;
    keep.add(p.id);
    used += len;
  }
  return posts
    .filter((p) => keep.has(p.id))
    .map((p) => postLine(p, perPost))
    .join("\n\n");
}

function cleanIds(raw: unknown, allowed: Set<number>): number[] {
  return [...new Set((Array.isArray(raw) ? raw : []).map(Number).filter((n) => allowed.has(n)))];
}

function cleanPoints(raw: unknown, allowed: Set<number>, max: number): VpPoint[] {
  return (Array.isArray(raw) ? raw : [])
    .map((x) => {
      const r = (x ?? {}) as { text?: unknown; post_ids?: unknown };
      return { text: String(r.text ?? "").trim(), posts: cleanIds(r.post_ids, allowed) };
    })
    .filter((p) => p.text.length > 3 && p.posts.length > 0) // uncited = dropped
    .slice(0, max);
}

type PostScore = { post_id: number; score: number | null; phrase: string | null };

/** The post's own opening sentence (quoted, never AI-written), trimmed to ~90 chars. */
function quoteOf(text: string): string | null {
  const t = text
    .replace(/\[quote\]/g, " ")
    .replace(/\S+\s+\d+\s*[×x]\s*\d+\s+[\d.]+\s*[KM]B\b/gi, " ") // image attachment "IMG_1 1540×1198 216 KB"
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  const first = t.split(/(?<=[.!?])\s/)[0] || t;
  return first.length > 90 ? `${first.slice(0, 88).replace(/\s\S*$/, "")}…` : first;
}

function ensureScoreTable(d: DB): void {
  d.exec(`CREATE TABLE IF NOT EXISTS vp_post_scores (
    post_id INTEGER PRIMARY KEY,
    score INTEGER,
    phrase TEXT,
    model TEXT,
    scored_at TEXT NOT NULL
  )`);
}

function savedScores(ids: number[]): Map<number, PostScore> {
  return withDb((d) => {
    ensureScoreTable(d);
    const get = d.prepare(`SELECT post_id, score, phrase FROM vp_post_scores WHERE post_id = ?`);
    const out = new Map<number, PostScore>();
    for (const id of ids) {
      const r = get.get(id) as PostScore | undefined;
      if (r) out.set(id, r);
    }
    return out;
  });
}

/** Score posts not scored yet: ~30 per LLM call, compact [id, score] output (fast on a local 8B model). */
async function scorePosts(posts: PostRow[], title: string, onProgress?: (done: number, total: number) => void): Promise<Map<number, PostScore>> {
  const have = savedScores(posts.map((p) => p.id));
  const todo = posts.filter((p) => !have.has(p.id));
  const cfg = loadLlmConfig();
  const BATCH = 30;
  // A batch that fails (timeout / bad JSON) is split in half and retried, down to 4 posts.
  const queue: PostRow[][] = [];
  for (let i = 0; i < todo.length; i += BATCH) queue.push(todo.slice(i, i + BATCH));
  let done = 0;
  while (queue.length) {
    const batch = queue.shift()!;
    const ids = new Set(batch.map((p) => p.id));
    const text = batch.map((p) => `[id=${p.id} likes=${p.like_count}] ${p.text.replace(/\s+/g, " ").slice(0, 450)}`).join("\n\n");
    let pairs: unknown[] = [];
    try {
      const r = await completeJson(cfg, SYSTEM_POSTS, `Company topic: ${title}\n\nPosts:\n${text}`, {
        temperature: 0.1,
        think: false,
        numPredict: 40 + batch.length * 14,
      });
      pairs = Array.isArray(r.s) ? r.s : [];
    } catch {
      if (batch.length > 4) {
        const half = Math.ceil(batch.length / 2);
        queue.unshift(batch.slice(0, half), batch.slice(half));
      } else {
        done += batch.length; // left unscored; the next analysis retries it
        onProgress?.(Math.min(todo.length, done), todo.length);
      }
      continue;
    }
    const byId = new Map(batch.map((p) => [p.id, p]));
    withDb((d) => {
      ensureScoreTable(d);
      const ins = d.prepare(`INSERT OR REPLACE INTO vp_post_scores (post_id, score, phrase, model, scored_at) VALUES (?, ?, ?, ?, ?)`);
      const now = new Date().toISOString();
      for (const pair of pairs) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const id = Number(pair[0]);
        if (!ids.has(id)) continue;
        const raw = Number(pair[1]);
        const score = Number.isFinite(raw) && raw >= 1 && raw <= 100 ? Math.round(raw) : null; // 0 = no view
        const phrase = score == null ? null : quoteOf(byId.get(id)!.text);
        ins.run(id, score, phrase, cfg.llmModel, now);
        have.set(id, { post_id: id, score, phrase });
      }
    });
    done += batch.length;
    onProgress?.(Math.min(todo.length, done), todo.length);
  }
  return have;
}

/** Like-weighted mean of scored posts + the strongest posts as evidence. */
function aggregate(posts: PostRow[], scores: Map<number, PostScore>) {
  const scored = posts
    .map((p) => ({ p, s: scores.get(p.id) }))
    .filter((x): x is { p: PostRow; s: PostScore & { score: number } } => x.s?.score != null);
  if (scored.length < MIN_MONTH_POSTS) return { score: null, scored: scored.length, keywords: [] as string[], evidence: [] as number[] };
  let w = 0;
  let sum = 0;
  for (const { p, s } of scored) {
    const wt = 1 + Math.log1p(p.like_count);
    w += wt;
    sum += wt * s.score;
  }
  const strongest = [...scored].sort(
    (a, b) => Math.abs(b.s.score - 50) * (1 + Math.log1p(b.p.like_count)) - Math.abs(a.s.score - 50) * (1 + Math.log1p(a.p.like_count)),
  );
  return {
    score: Math.round(sum / w),
    scored: scored.length,
    keywords: strongest.map((x) => quoteOf(x.p.text)).filter((x): x is string => !!x).slice(0, 4),
    evidence: strongest.slice(0, 4).map((x) => x.p.id),
  };
}

export function vpCachedAnalysis(topicId: number): VpAnalysis | null {
  const row = withDb((d) => d.prepare(`SELECT json FROM vp_analysis WHERE topic_id = ?`).get(topicId) as { json: string } | undefined);
  if (!row) return null;
  const a = JSON.parse(row.json) as VpAnalysis;
  return Array.isArray(a.windows) ? a : null; // older format → re-analyse
}

const running = new Map<number, Promise<VpAnalysis>>();
const progress = new Map<number, string>();
export const vpAnalyzing = (topicId: number): boolean => running.has(topicId);
export const vpProgress = (topicId: number): string | null => progress.get(topicId) ?? null;

export function analyzeVpTopic(topicId: number): Promise<VpAnalysis> {
  const live = running.get(topicId);
  if (live) return live;
  const p = doAnalyze(topicId).finally(() => {
    running.delete(topicId);
    progress.delete(topicId);
  });
  running.set(topicId, p);
  return p;
}

const WINDOWS: Array<{ key: VpWindow["key"]; days: number }> = [
  { key: "1W", days: 7 },
  { key: "1M", days: 30 },
  { key: "3M", days: 91 },
  { key: "6M", days: 182 },
];

async function doAnalyze(topicId: number): Promise<VpAnalysis> {
  const topic = withDb((d) => d.prepare(`SELECT id, title, slug FROM vp_topics WHERE id = ?`).get(topicId) as { id: number; title: string; slug: string } | undefined);
  if (!topic) throw new Error("Topic not synced");
  const posts = topicPosts(topicId);
  if (!posts.length) throw new Error("No 2026 posts for this topic");
  // Unscored posts (a failed batch) change the hash, so the next run fills them in.
  const hashOf = (scored: Map<number, unknown>) =>
    crypto
      .createHash("sha1")
      .update(posts.map((p) => `${p.id}:${p.like_count}:${scored.has(p.id) ? 1 : 0}`).join(",") + "|v4")
      .digest("hex");
  const hash = hashOf(savedScores(posts.map((p) => p.id)));
  const cached = withDb((d) => d.prepare(`SELECT posts_hash, json FROM vp_analysis WHERE topic_id = ?`).get(topicId) as { posts_hash: string; json: string } | undefined);
  if (cached?.posts_hash === hash) return JSON.parse(cached.json) as VpAnalysis;

  const cfg = loadLlmConfig();
  progress.set(topicId, "Scoring posts…");
  const scores = await scorePosts(posts, topic.title, (n, total) => progress.set(topicId, `Scoring posts ${n}/${total}`));

  const now = Date.now();
  const windows: VpWindow[] = WINDOWS.map(({ key, days }) => {
    const since = new Date(now - days * 86_400_000).toISOString();
    const wp = posts.filter((p) => p.created_at >= since && p.created_at >= VP_YEAR_START);
    return { key, days, posts: wp.length, ...aggregate(wp, scores) };
  });

  const lastMonth = Number(new Date().toISOString().slice(5, 7));
  const months: VpMonth[] = [];
  for (let m = 1; m <= lastMonth; m++) {
    const key = `2026-${String(m).padStart(2, "0")}`;
    const mp = posts.filter((p) => p.created_at.startsWith(key));
    const a = aggregate(mp, scores);
    months.push({
      month: key,
      posts: mp.length,
      score: a.score,
      keywords: a.keywords,
      evidence: a.evidence,
      note: a.score == null ? (mp.length ? `Only ${a.scored} post(s) with a view` : "No posts") : undefined,
    });
  }

  progress.set(topicId, "Writing strengths, weaknesses and summary");
  const allIds = new Set(posts.map((p) => p.id));
  const yr = await completeJson(cfg, SYSTEM_YEAR, `Company topic: ${topic.title}\n\nPosts (2026):\n${corpus(posts, 14_000, 700)}`, {
    temperature: 0.1,
    think: false,
    numPredict: 1_400,
  });

  const out: VpAnalysis = {
    topic: { ...topic, url: `${BASE}/t/${topic.slug}/${topic.id}` },
    posts_2026: posts.length,
    windows,
    months,
    strengths: cleanPoints(yr.strengths, allIds, 10),
    weaknesses: cleanPoints(yr.weaknesses, allIds, 10),
    summary: cleanPoints(yr.summary, allIds, 10),
    generated_at: new Date().toISOString(),
    model: cfg.llmModel,
    post_numbers: Object.fromEntries(posts.map((p) => [String(p.id), p.post_number])),
  };
  withDb((d) =>
    d
      .prepare(`INSERT OR REPLACE INTO vp_analysis (topic_id, posts_hash, model, generated_at, json) VALUES (?, ?, ?, ?, ?)`)
      .run(topicId, hashOf(scores), cfg.llmModel, out.generated_at, JSON.stringify(out)),
  );
  return out;
}

/** Monthly post counts for one topic (chart volume strip) — from stored posts, no AI. */
export function vpMonthlyCounts(topicId: number): Record<string, number> {
  return withDb((d) =>
    Object.fromEntries(
      (
        d
          .prepare(`SELECT substr(created_at, 1, 7) AS m, COUNT(*) AS n FROM vp_posts WHERE topic_id = ? GROUP BY m`)
          .all(topicId) as Array<{ m: string; n: number }>
      ).map((r) => [r.m, r.n]),
    ),
  );
}
