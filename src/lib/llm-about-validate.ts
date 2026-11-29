/**
 * Field-level validation for llm-about extraction.
 * Deterministic role / evidence checks — not a second LLM pass.
 */

export type LlmAboutFields = {
  about: string | null;
  confidence: "high" | "low" | "reject";
  who_buys: string;
  who_uses: string;
  where_used: string;
  problem_solved: string;
};

export type LlmAboutValidationIssue = {
  field: "who_buys" | "who_uses" | "where_used" | "problem_solved";
  code:
    | "buyer_user_collision"
    | "buyer_application_collision"
    | "user_application_collision"
    | "unsupported_by_source"
    | "geography_as_application"
    | "brands_as_buyers"
    | "activity_as_problem";
  detail: string;
};

export type LlmAboutValidation = {
  status: "valid" | "ambiguous";
  issues: LlmAboutValidationIssue[];
  fields: LlmAboutFields;
};

const NOT_SPECIFIED = "Not specified";

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function isBlank(s: string): boolean {
  return !s || /^not specified\.?$/i.test(s.trim());
}

/** Content tokens for evidence checks (drop ultra-short noise). */
function tokens(s: string): string[] {
  return norm(s)
    .split(" ")
    .filter((t) => t.length >= 4);
}

function tokenSet(s: string): Set<string> {
  return new Set(tokens(s));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  return inter / new Set([...a, ...b]).size;
}

/** True when almost every field token appears in the source blob. */
function supportedBySource(field: string, sourceNorm: string): boolean {
  const ts = tokens(field);
  if (!ts.length) return false;
  const hit = ts.filter((t) => sourceNorm.includes(t)).length;
  return hit / ts.length >= 0.6;
}

const GEO_HINT =
  /\b(india|internationally|nepal|indonesia|dubai|singapore|usa|united states|global|worldwide|asia|europe|africa|thrissur|mumbai|pune|bengaluru|headquartered)\b/i;

function looksLikeGeographyOnly(s: string): boolean {
  const t = tokens(s);
  if (!t.length) return false;
  const geoish = t.filter((w) =>
    GEO_HINT.test(w) ||
    /^(domestic|export|exports|abroad|overseas|countries)$/i.test(w),
  );
  return geoish.length / t.length >= 0.6;
}

/**
 * Yahoo-style "serves X industries" / "for various industries including Y"
 * describes applications, not purchasing channels.
 */
function applicationClauseTokens(sourceText: string): Set<string> {
  const out = new Set<string>();
  const patterns = [
    /serves?\s+([^.]+?)\s+industries/gi,
    /for\s+various\s+industries(?:\s*,?\s*including)?\s+([^.]+)/gi,
    /used\s+in\s+(?:applications\s+such\s+as\s+)?([^.]+)/gi,
  ];
  for (const re of patterns) {
    for (const m of sourceText.matchAll(re)) {
      for (const t of tokens(m[1] || "")) out.add(t);
    }
  }
  return out;
}

function overlapsApplicationClause(whoBuys: string, sourceText: string): boolean {
  const app = applicationClauseTokens(sourceText);
  if (app.size < 3) return false;
  return jaccard(tokenSet(whoBuys), app) >= 0.35;
}

/** "under Sleepwell, X brand names" — own brands, not purchasing parties. */
function brandNameClauseTokens(sourceText: string): Set<string> {
  const out = new Set<string>();
  const patterns = [
    /under\s+(?:the\s+)?(.+?)\s+brand\s+names?\b/gi,
    /under\s+(?:its|their|our)\s+(?:brand\s+names?|brands)\s+(.+?)(?:\.|;|$)/gi,
    /distributes?\s+its\s+products\s+through\s+[^.]+?\s+under\s+(.+?)\s+brand\s+names?\b/gi,
  ];
  for (const re of patterns) {
    for (const m of sourceText.matchAll(re)) {
      for (const t of tokens(m[1] || "")) out.add(t);
    }
  }
  return out;
}

function overlapsOwnBrandNames(whoBuys: string, sourceText: string): boolean {
  const brands = brandNameClauseTokens(sourceText);
  if (brands.size < 2) return false;
  return jaccard(tokenSet(whoBuys), brands) >= 0.45;
}

function looksLikeManufacturingActivity(problem: string): boolean {
  return /^(manufactures?|manufacturing|sells?|selling|produces?|producing|trades?|trading)\b/i.test(
    problem.trim(),
  );
}

/**
 * Apply buyer ≠ user ≠ application ≠ geography checks against source text.
 * Clears colliding / unsupported role fields to "Not specified"; never rewrites about.
 */
export function validateLlmAboutFields(
  fields: LlmAboutFields,
  sourceText: string,
): LlmAboutValidation {
  const issues: LlmAboutValidationIssue[] = [];
  let who_buys = fields.who_buys;
  let who_uses = fields.who_uses;
  let where_used = fields.where_used;
  let problem_solved = fields.problem_solved;
  const sourceNorm = norm(sourceText);

  const nb = norm(who_buys);
  const nu = norm(who_uses);
  const nw = norm(where_used);

  if (!isBlank(who_buys) && !isBlank(who_uses) && nb === nu) {
    issues.push({
      field: "who_uses",
      code: "buyer_user_collision",
      detail: "who_uses matched who_buys",
    });
    who_uses = NOT_SPECIFIED;
  }

  if (!isBlank(who_buys) && !isBlank(where_used)) {
    const sim = jaccard(tokenSet(who_buys), tokenSet(where_used));
    if (nb === nw || sim >= 0.5) {
      issues.push({
        field: "who_buys",
        code: "buyer_application_collision",
        detail: "who_buys overlapped where_used (likely industries-as-buyers)",
      });
      who_buys = NOT_SPECIFIED;
    }
  }

  if (
    !isBlank(who_buys) &&
    who_buys !== NOT_SPECIFIED &&
    overlapsApplicationClause(who_buys, sourceText)
  ) {
    issues.push({
      field: "who_buys",
      code: "buyer_application_collision",
      detail: "who_buys matched serves/industries application clause in source",
    });
    who_buys = NOT_SPECIFIED;
  }

  if (
    !isBlank(who_buys) &&
    who_buys !== NOT_SPECIFIED &&
    overlapsOwnBrandNames(who_buys, sourceText)
  ) {
    issues.push({
      field: "who_buys",
      code: "brands_as_buyers",
      detail: "who_buys matched own brand-names clause in source",
    });
    who_buys = NOT_SPECIFIED;
  }

  if (!isBlank(who_uses) && !isBlank(where_used)) {
    const sim = jaccard(tokenSet(who_uses), tokenSet(where_used));
    if (norm(who_uses) === nw || sim >= 0.5) {
      issues.push({
        field: "who_uses",
        code: "user_application_collision",
        detail: "who_uses overlapped where_used (likely industries-as-users)",
      });
      who_uses = NOT_SPECIFIED;
    }
  }

  if (!isBlank(who_buys) && sourceNorm && !supportedBySource(who_buys, sourceNorm)) {
    issues.push({
      field: "who_buys",
      code: "unsupported_by_source",
      detail: "buyer wording not evidenced in source",
    });
    who_buys = NOT_SPECIFIED;
  }

  if (!isBlank(who_uses) && sourceNorm && !supportedBySource(who_uses, sourceNorm)) {
    issues.push({
      field: "who_uses",
      code: "unsupported_by_source",
      detail: "user wording not evidenced in source",
    });
    who_uses = NOT_SPECIFIED;
  }

  if (!isBlank(where_used) && looksLikeGeographyOnly(where_used)) {
    issues.push({
      field: "where_used",
      code: "geography_as_application",
      detail: "where_used looks like geography, not applications",
    });
    // Flag only — do not clear; where_used quality is a separate evaluation track.
  }


  if (!isBlank(problem_solved) && looksLikeManufacturingActivity(problem_solved)) {
    issues.push({
      field: "problem_solved",
      code: "activity_as_problem",
      detail: "problem_solved describes manufacturing/sales activity, not function",
    });
    problem_solved = NOT_SPECIFIED;
  }

  return {
    status: issues.length ? "ambiguous" : "valid",
    issues,
    fields: {
      about: fields.about,
      confidence: fields.confidence,
      who_buys,
      who_uses,
      where_used,
      problem_solved,
    },
  };
}
