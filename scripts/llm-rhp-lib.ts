/**
 * Shared pieces of the local-LLM prospectus flow (notes/README-llm.md): PDF → pages,
 * keyword page picking, an Ollama call with a JSON schema, and the checks in code
 * that turn an unverifiable answer into null.
 */
import { execFileSync } from "node:child_process";

export const OLLAMA = process.env.OLLAMA_BASE_URL?.replace(/\/$/, "") || "http://localhost:11434";
export const MAX_CHARS_PER_PAGE = 7000;

/** pdftotext separates pages with a form feed; page numbers are 1-based. */
export function readPages(pdf: string): string[] {
  const text = execFileSync("pdftotext", ["-q", "-layout", pdf, "-"], { maxBuffer: 512 * 1024 * 1024 }).toString("utf8");
  return text.split("\f").map((p) => p.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim());
}

export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();

/** The `max` pages with the most keyword hits (case-insensitive), in page order; `require`: every pattern must match the page. */
export function pickPages(pages: string[], keywords: string[], max: number, opts?: { require?: RegExp[]; firstPages?: number }): number[] {
  const scored = pages.map((text, i) => {
    const t = text.toLowerCase().replace(/\s+/g, " ");
    if (opts?.firstPages && i >= opts.firstPages) return { page: i + 1, hits: 0 };
    if (opts?.require && !opts.require.every((k) => k.test(t))) return { page: i + 1, hits: 0 };
    const hits = keywords.reduce((n, k) => n + (t.split(k).length - 1), 0);
    return { page: i + 1, hits };
  });
  return scored
    .filter((s) => s.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.page - b.page)
    .slice(0, max)
    .map((s) => s.page)
    .sort((a, b) => a - b);
}

export async function askJson<T>(model: string, system: string, question: string, pages: string[], picked: number[], schema: object): Promise<T> {
  const context = picked.map((p) => `=== PAGE ${p} ===\n${pages[p - 1]!.slice(0, MAX_CHARS_PER_PAGE)}`).join("\n\n");
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      format: schema,
      options: { temperature: 0, num_ctx: 16384 },
      messages: [
        { role: "system", content: system },
        { role: "user", content: `Question: ${question}\n\n${context}` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`);
  const j = (await res.json()) as { message?: { content?: string } };
  return JSON.parse(j.message?.content || "{}") as T;
}

export const words = (s: string) => norm(s).match(/[a-z0-9.%₹()-]+/g)?.map((w) => w.replace(/[()]/g, "")).filter(Boolean) ?? [];
/** Numbers compared by value: "4,000.00" and "4,000" are the same; "(12.5)" is read as 12.5. */
export const numbers = (s: string) => (s.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((d) => Number(d.replace(/,/g, "")));

/**
 * The quote's words appear on the page in the same order, within a short stretch
 * (at most 3× the quote's length). Exact substrings fail on tables, where
 * pdftotext splits one row across columns; an invented quote still fails.
 */
export function quoteOnPage(quote: string, page: string): boolean {
  const q = words(quote);
  const p = words(page);
  if (!q.length) return false;
  for (let start = 0; start < p.length; start++) {
    if (p[start] !== q[0]) continue;
    let k = 1;
    let j = start + 1;
    const limit = Math.min(p.length, start + q.length * 3);
    for (; j < limit && k < q.length; j++) if (p[j] === q[k]) k++;
    if (k === q.length) return true;
  }
  return false;
}

/** Quote on a page that was given, and every number of `value` inside the quote. Null = passes. */
export function verifyQuote(value: string, page: number, quote: string, pages: string[], picked: number[]): string | null {
  if (!picked.includes(page)) return `cited page ${page} was not one of the pages given`;
  if (words(quote).length < 2) return "quote too short";
  if (!quoteOnPage(quote, pages[page - 1]!)) return `quote is not on page ${page}`;
  const inQuote = numbers(quote);
  const missing = numbers(value).filter((n) => !inQuote.includes(n));
  if (missing.length) return `value has numbers not in the quote: ${missing.join(", ")}`;
  return null;
}
