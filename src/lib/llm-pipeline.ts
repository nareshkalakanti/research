/**
 * IPO › LLM strategy: where the offline pipeline stands (files under data/llm) and a
 * runner for its steps (notes/README-llm.md). One step at a time: a step started here
 * or in a terminal blocks the next until it exits. Steps write only under data/llm and
 * open the app databases read-only.
 */
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const DIR = join(ROOT, "data", "llm");
const JOB = join(DIR, "pipeline-job.json");
/** Same as PROMPT_VERSION / EXTRAS_VERSION in scripts/llm-rhp-extract.ts. */
const PROMPT_VERSION = 3;
const EXTRAS_VERSION = 1;

export const STEPS = {
  collect: { label: "Download prospectuses", script: "scripts/llm-rhp-collect.ts", args: [] as string[] },
  match: { label: "Match to listed stocks", script: "scripts/llm-ipo-match.ts", args: [] as string[] },
  extract: { label: "Read prospectuses (LLM)", script: "scripts/llm-rhp-extract.ts", args: [] as string[] },
  refin: { label: "Re-read missing financials", script: "scripts/llm-rhp-extract.ts", args: ["--refin"] },
  reparse: { label: "Re-check saved answers", script: "scripts/llm-rhp-extract.ts", args: ["--reparse"] },
  model: { label: "Train the model", script: "scripts/llm-ipo-model.ts", args: [] as string[] },
} as const;
export type StepId = keyof typeof STEPS;

type Job = { step: StepId; pid: number; started: string; log: string };

const readJson = <T>(f: string, d: T): T => {
  try {
    return JSON.parse(readFileSync(f, "utf8")) as T;
  } catch {
    return d;
  }
};
const mtime = (f: string) => (existsSync(f) ? statSync(f).mtimeMs : 0);

/** Pipeline scripts running now, from this page or a terminal. */
function running(): Array<{ pid: number; step: StepId }> {
  let out = "";
  try {
    out = execFileSync("pgrep", ["-fl", "llm-rhp-collect|llm-ipo-match|llm-rhp-extract|llm-ipo-model"], { encoding: "utf8" });
  } catch {
    return []; // pgrep exits 1 when nothing matches
  }
  const seen = new Set<StepId>();
  const rows: Array<{ pid: number; step: StepId }> = [];
  for (const line of out.split("\n")) {
    const m = line.match(/^(\d+)\s+(.*)$/);
    if (!m || /pgrep/.test(m[2]!) || !/\bnode\b|tsx/.test(m[2]!)) continue;
    const cmd = m[2]!;
    const step: StepId = cmd.includes("llm-rhp-collect")
      ? "collect"
      : cmd.includes("llm-ipo-match")
        ? "match"
        : cmd.includes("llm-ipo-model")
          ? "model"
          : cmd.includes("--refin")
            ? "refin"
            : cmd.includes("--reparse")
              ? "reparse"
              : "extract";
    if (seen.has(step)) continue;
    seen.add(step);
    rows.push({ pid: Number(m[1]), step });
  }
  return rows;
}

/** Last lines of the newest pipeline log. */
function lastLog(): { file: string; at: string; lines: string[] } | null {
  if (!existsSync(DIR)) return null;
  const logs = readdirSync(DIR)
    .filter((f) => f.endsWith(".log"))
    .map((f) => ({ f, t: mtime(join(DIR, f)) }))
    .sort((a, b) => b.t - a.t);
  if (!logs.length) return null;
  const text = readFileSync(join(DIR, logs[0]!.f), "utf8");
  return { file: logs[0]!.f, at: new Date(logs[0]!.t).toISOString(), lines: text.trimEnd().split("\n").slice(-8) };
}

type Sig = {
  rhp_id: string;
  version?: number;
  extras_version?: number;
  financials?: { values?: Record<string, unknown> } | null;
  financials_problem?: string | null;
};

export function pipelineStatus() {
  const cutoff = new Date(Date.now() - 182 * 86_400_000).toISOString().slice(0, 10);
  const index = readJson<Array<{ id: string; date: string; company: string }>>(join(DIR, "rhp_index.json"), []);
  const pdfs = existsSync(join(DIR, "rhp")) ? readdirSync(join(DIR, "rhp")).filter((f) => f.endsWith(".pdf")) : [];
  const have = new Set(pdfs.map((f) => f.replace(/\.pdf$/, "")));
  const listed = index.filter((r) => r.date <= cutoff);
  const missing = listed.filter((r) => !have.has(r.id));
  const newestPdf = Math.max(0, ...pdfs.map((f) => mtime(join(DIR, "rhp", f))));

  const matched = readJson<Array<{ rhp_id: string; ticker: string }>>(join(DIR, "matched.json"), []);
  const matchedAt = mtime(join(DIR, "matched.json"));
  const matchedWithPdf = matched.filter((m) => have.has(m.rhp_id));

  const sigDir = join(DIR, "signals");
  const sigs = new Map<string, Sig>();
  let newestSig = 0;
  if (existsSync(sigDir))
    for (const f of readdirSync(sigDir).filter((x) => x.endsWith(".json"))) {
      sigs.set(f.replace(/\.json$/, ""), readJson<Sig>(join(sigDir, f), { rhp_id: f }));
      newestSig = Math.max(newestSig, mtime(join(sigDir, f)));
    }
  let read = 0;
  let toRead = 0;
  let extrasDue = 0;
  const fin = { full: 0, partial: 0, none: 0 };
  const problems = new Map<string, number>();
  let refinable = 0;
  for (const m of matchedWithPdf) {
    const s = sigs.get(m.rhp_id);
    if (!s || s.version !== PROMPT_VERSION) {
      toRead++;
      continue;
    }
    read++;
    if (s.extras_version !== EXTRAS_VERSION) extrasDue++;
    const n = Object.keys(s.financials?.values ?? {}).length;
    if (n >= 4) fin.full++;
    else if (n > 0) fin.partial++;
    else fin.none++;
    if (s.financials_problem) {
      const k = s.financials_problem.replace(/\d[\d ,]*/g, "#").replace(/".*"/, "…").slice(0, 70);
      problems.set(k, (problems.get(k) ?? 0) + 1);
      if (s.financials_problem === "no page with the summary table") refinable++;
    }
  }

  const modelFile = join(DIR, "model.json");
  const model = readJson<{
    built_at?: string;
    counts?: Record<string, number>;
    test?: { auc?: number | null; accuracy?: number; test_n?: number };
  } | null>(modelFile, null);
  const modelAt = mtime(modelFile);

  const job = readJson<Job | null>(JOB, null);
  const run = running();

  // The next step that has work to do, in pipeline order.
  const todo: Array<{ step: StepId; why: string }> = [];
  if (missing.length) todo.push({ step: "collect", why: `${missing.length} prospectuses not downloaded` });
  if (!matchedAt || newestPdf > matchedAt) todo.push({ step: "match", why: "prospectuses downloaded since the last match" });
  if (toRead || extrasDue)
    todo.push({ step: "extract", why: [toRead ? `${toRead} to read` : "", extrasDue ? `${extrasDue} need the new fields` : ""].filter(Boolean).join(", ") });
  if (refinable) todo.push({ step: "refin", why: `${refinable} with no summary page found (split summary chapter)` });
  if (!modelAt || newestSig > modelAt) todo.push({ step: "model", why: model ? "prospectuses read since the model was trained" : "no model yet" });

  return {
    ok: true as const,
    cutoff,
    download: { listed: listed.length, downloaded: listed.length - missing.length, missing: missing.slice(0, 40).map((r) => `${r.date} ${r.company}`) },
    match: { matched: matched.length, with_pdf: matchedWithPdf.length, at: matchedAt ? new Date(matchedAt).toISOString() : null },
    read: { read, to_read: toRead, extras_due: extrasDue, of: matchedWithPdf.length },
    financials: { ...fin, refinable, problems: [...problems.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ problem: k, n })) },
    model: model
      ? {
          built_at: model.built_at ?? new Date(modelAt).toISOString(),
          with_signals: model.counts?.with_signals ?? null,
          labelled: model.counts?.labelled ?? null,
          auc: model.test?.auc ?? null,
          stale: newestSig > modelAt,
        }
      : null,
    running: run.map((r) => ({ ...r, label: STEPS[r.step].label })),
    last_job: job,
    log: lastLog(),
    todo: todo.map((t) => ({ ...t, label: STEPS[t.step].label })),
    steps: (Object.keys(STEPS) as StepId[]).map((id) => ({ id, label: STEPS[id].label, cmd: `npm run llm:${id === "refin" || id === "reparse" ? `extract -- --${id}` : id}` })),
  };
}

/** Start one step in the background; refused while any pipeline script runs. */
export function startStep(step: string): { ok: true; job: Job } | { ok: false; error: string } {
  if (!(step in STEPS)) return { ok: false, error: `unknown step ${step}` };
  const busy = running();
  if (busy.length) return { ok: false, error: `${STEPS[busy[0]!.step].label} is still running (pid ${busy[0]!.pid})` };
  const s = STEPS[step as StepId];
  const tsx = join(ROOT, "node_modules", ".bin", "tsx");
  const log = `${step}-ui.log`;
  const fd = openSync(join(DIR, log), "w");
  const child = spawn(tsx, [s.script, ...s.args], { cwd: ROOT, detached: true, stdio: ["ignore", fd, fd], env: process.env });
  child.unref();
  closeSync(fd);
  const job: Job = { step: step as StepId, pid: child.pid ?? 0, started: new Date().toISOString(), log };
  writeFileSync(JOB, JSON.stringify(job, null, 1));
  return { ok: true, job };
}
