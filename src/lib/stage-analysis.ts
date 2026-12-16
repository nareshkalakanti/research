/**
 * Stage analysis (Stan Weinstein): weekly closes against their 30-week moving average.
 *   Stage 2 (advancing): the average rising and the price above it.
 *   Stage 4 (declining): the average falling and the price below it.
 *   Otherwise the average is flat (or the price is fighting it): a base.
 *     After stage 2 or 3 that base is stage 3 (top); after stage 4 or 1, or at the start, stage 1 (bottom).
 * A new stage counts once it has held `confirmWeeks` weeks in a row, so one odd week doesn't flip it;
 * the weeks it waited are given the new stage too.
 */

export const STAGE_RULES = {
  maWeeks: 30,
  /** The average's direction: its change over this many weeks. */
  slopeWeeks: 4,
  /** Rising above +flatPct, falling below −flatPct over slopeWeeks; flat between. */
  flatPct: 1,
  confirmWeeks: 2,
  /** Stage 2 with the price more than this % above the average: extended, late Stage 2 (don't chase). */
  extendedPct: 25,
} as const;

export type Stage = 1 | 2 | 3 | 4;

export type StageWeek = {
  /** Last trading day of the week. */
  date: string;
  close: number;
  /** 30-week average; null for the first weeks. */
  ma: number | null;
  /** null until the average exists. */
  stage: Stage | null;
};

export type StageResult = {
  weeks: StageWeek[];
  current: {
    stage: Stage;
    /** First week of the current stage. */
    since: string;
    weeks: number;
    /** Average's change over slopeWeeks, %. */
    slope_pct: number;
    /** Latest close vs the average, %. */
    vs_ma_pct: number;
    /** Stage 2 but the price is over extendedPct above the average. */
    extended: boolean;
  } | null;
};

type Bar = { date: string; close: number };

/** Monday of the ISO date's week. */
function weekKey(iso: string): string {
  const t = Date.parse(`${iso}T00:00:00Z`);
  const dow = (new Date(t).getUTCDay() + 6) % 7;
  return new Date(t - dow * 86_400_000).toISOString().slice(0, 10);
}

/** Weekly closes: the last close of each Monday–Sunday week, dated that day. */
export function weeklyCloses(daily: Bar[]): Bar[] {
  const out: Bar[] = [];
  let wk = "";
  for (const b of daily) {
    if (!(b.close > 0)) continue;
    const k = weekKey(b.date);
    if (k !== wk) {
      out.push({ date: b.date, close: b.close });
      wk = k;
    } else {
      out[out.length - 1] = { date: b.date, close: b.close };
    }
  }
  return out;
}

/** The stage a week's figures point to, before confirmation. */
function rawStage(close: number, ma: number, slopePct: number, prev: Stage | null, R: typeof STAGE_RULES): Stage {
  if (slopePct > R.flatPct && close > ma) return 2;
  if (slopePct < -R.flatPct && close < ma) return 4;
  return prev === 2 || prev === 3 ? 3 : 1;
}

export function stageAnalysis(daily: Bar[], R = STAGE_RULES): StageResult {
  const w = weeklyCloses(daily);
  const ma: Array<number | null> = w.map((_, i) => {
    if (i + 1 < R.maWeeks) return null;
    let s = 0;
    for (let k = i - R.maWeeks + 1; k <= i; k++) s += w[k]!.close;
    return s / R.maWeeks;
  });
  const slope = (i: number) => {
    const a = ma[i];
    const b = i - R.slopeWeeks >= 0 ? ma[i - R.slopeWeeks] : null;
    return a != null && b != null && b > 0 ? (a / b - 1) * 100 : null;
  };

  const stages: Array<Stage | null> = w.map(() => null);
  let cur: Stage | null = null;
  let cand: Stage | null = null;
  let candFrom = -1;
  for (let i = 0; i < w.length; i++) {
    const m = ma[i];
    const s = slope(i);
    if (m == null || s == null) continue;
    const raw = rawStage(w[i]!.close, m, s, cur, R);
    if (cur == null) {
      cur = raw;
    } else if (raw === cur) {
      cand = null;
    } else {
      if (raw !== cand) {
        cand = raw;
        candFrom = i;
      }
      if (i - candFrom + 1 >= R.confirmWeeks) {
        cur = raw;
        for (let k = candFrom; k < i; k++) stages[k] = raw;
        cand = null;
      }
    }
    stages[i] = cur;
  }

  const weeks: StageWeek[] = w.map((b, i) => ({ date: b.date, close: b.close, ma: ma[i] ?? null, stage: stages[i] ?? null }));
  const n = weeks.length - 1;
  const last = weeks[n];
  if (!last || last.stage == null || last.ma == null) return { weeks, current: null };
  let from = n;
  while (from > 0 && weeks[from - 1]!.stage === last.stage) from--;
  const vsMa = Math.round((last.close / last.ma - 1) * 1000) / 10;
  return {
    weeks,
    current: {
      stage: last.stage,
      since: weeks[from]!.date,
      weeks: n - from + 1,
      slope_pct: Math.round(slope(n)! * 10) / 10,
      vs_ma_pct: vsMa,
      extended: last.stage === 2 && vsMa > R.extendedPct,
    },
  };
}
