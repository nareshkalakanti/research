import { openSqliteNamed } from "./sqlite-utils";

let schemaEnsured = false;

/** Add llm_about columns to company_about.db (idempotent). */
export function ensureLlmAboutSchema(): boolean {
  if (schemaEnsured) return false;
  let migrated = false;
  try {
  const db = openSqliteNamed("company_about.db", { readonly: false, wal: true });
  try {
    const cols = db
      .prepare(`PRAGMA table_info(company_about)`)
      .all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has("llm_about")) {
      db.exec(`ALTER TABLE company_about ADD COLUMN llm_about TEXT`);
      migrated = true;
    }
    if (!names.has("has_llm_about")) {
      db.exec(
        `ALTER TABLE company_about ADD COLUMN has_llm_about INTEGER NOT NULL DEFAULT 0`,
      );
      migrated = true;
    }
    if (!names.has("llm_about_at")) {
      db.exec(`ALTER TABLE company_about ADD COLUMN llm_about_at TEXT`);
      migrated = true;
    }
    for (const col of [
      "llm_who_buys",
      "llm_who_uses",
      "llm_where_used",
      "llm_problem_solved",
      "llm_confidence",
      // Screener.in About + Key Points (community notes) and when we last tried.
      "screener_about",
      "screener_key_points",
      "screener_about_at",
    ] as const) {
      if (!names.has(col)) {
        db.exec(`ALTER TABLE company_about ADD COLUMN ${col} TEXT`);
        migrated = true;
      }
    }
  } finally {
    db.close();
  }
  } catch (err) {
    console.warn(
      "[db] llm-about schema skipped:",
      err instanceof Error ? err.message : err,
    );
  }
  schemaEnsured = true;
  return migrated;
}

export function resetLlmAboutSchemaCache(): void {
  schemaEnsured = false;
}
