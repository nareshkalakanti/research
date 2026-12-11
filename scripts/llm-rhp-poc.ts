/**
 * Proof of concept: local-LLM extraction from an IPO Red Herring Prospectus
 * (notes/README-llm.md › "Local LLM extraction"). Standalone: reads only the PDF given,
 * uses no app data, writes nothing but its output file.
 *
 *   npm run poc:rhp -- path/to/rhp.pdf [--model qwen3:8b-16k] [--check qwen3:4b-16k] [--out .tmp/rhp-poc.json]
 *
 * Flow per question: PDF → text per page (pdftotext) → pick the few pages that
 * match the question's keywords → ask Ollama for JSON {found, value, page, quote}
 * → check in code that the quote is on that page and the value's numbers are in
 * the quote → optional second model must agree. Anything that fails is null.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type Question = {
  id: string;
  ask: string;
  /** Pages are ranked by how many of these appear (case-insensitive). */
  keywords: string[];
};

const QUESTIONS: Question[] = [
  {
    id: "fresh_issue_size",
    ask: "What is the size of the Fresh Issue (amount in ₹ million or ₹ crore, as written)?",
    keywords: ["fresh issue", "aggregating up to", "details of the offer"],
  },
  {
    id: "offer_for_sale_shares",
    ask: "How many equity shares are offered in the Offer for Sale in total?",
    keywords: ["offer for sale of up to", "offer for sale", "selling shareholder"],
  },
  {
    id: "top_customer_concentration",
    ask: "What share of revenue came from the company's top 10 customers? Put only the percentages in `value` and the years or periods in `period`.",
    keywords: ["top 10 customers", "top ten customers", "top five", "top 5 customers", "largest customer"],
  },
  {
    id: "promoter_pre_offer_holding",
    ask: "What percentage of the pre-Offer equity share capital do the Promoters hold?",
    keywords: ["pre-offer", "promoters", "shareholding", "% of the pre-offer"],
  },
];

const OLLAMA = process.env.OLLAMA_BASE_URL?.replace(/\/$/, "") || "http://localhost:11434";
/** Each prompt stays well inside the 16k-token context. */
const MAX_PAGES = 3;
const MAX_CHARS_PER_PAGE = 7000;

function arg(name: string, fallback: string | null = null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

/** pdftotext separates pages with a form feed; page numbers are 1-based. */
function readPages(pdf: string): string[] {
  const text = execFileSync("pdftotext", ["-layout", pdf, "-"], { maxBuffer: 512 * 1024 * 1024 }).toString("utf8");
  return text.split("\f").map((p) => p.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim());
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();

function pickPages(pages: string[], q: Question): number[] {
  const scored = pages.map((text, i) => {
    const t = text.toLowerCase();
    const hits = q.keywords.reduce((n, k) => n + (t.split(k).length - 1), 0);
    return { page: i + 1, hits };
  });
  return scored
    .filter((s) => s.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.page - b.page)
    .slice(0, MAX_PAGES)
    .map((s) => s.page)
    .sort((a, b) => a - b);
}

const SCHEMA = {
  type: "object",
  properties: {
    found: { type: "boolean" },
    value: { type: "string" },
    period: { type: "string" },
    page: { type: "integer" },
    quote: { type: "string" },
  },
  required: ["found", "value", "period", "page", "quote"],
};

/** `period` often sits in a table header, not in the quoted row: shown, not number-checked. */
type Answer = { found: boolean; value: string; period: string; page: number; quote: string };

async function ask(model: string, q: Question, pages: string[], picked: number[]): Promise<Answer> {
  const context = picked.map((p) => `=== PAGE ${p} ===\n${pages[p - 1]!.slice(0, MAX_CHARS_PER_PAGE)}`).join("\n\n");
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      format: SCHEMA,
      options: { temperature: 0, num_ctx: 16384 },
      messages: [
        {
          role: "system",
          content:
            "You read pages of an Indian IPO Red Herring Prospectus and answer one question. " +
            "Use only the pages given. `page` is the PAGE number where the answer is. " +
            "`quote` is copied exactly, character for character, from that page: the shortest sentence or table line that contains the answer. " +
            "`value` is the answer in a few words, with numbers exactly as written. " +
            "`period` is the date, year or period the answer is for, if the pages say (else empty). " +
            'If the pages do not contain the answer, return found=false, value="", period="", page=0, quote="".',
        },
        { role: "user", content: `Question: ${q.ask}\n\n${context}` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`);
  const j = (await res.json()) as { message?: { content?: string } };
  return JSON.parse(j.message?.content || "{}") as Answer;
}

const words = (s: string) => norm(s).match(/[a-z0-9.%₹]+/g) ?? [];
/** Numbers compared by value: "4,000.00" and "4,000" are the same. */
const numbers = (s: string) => (s.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((d) => Number(d.replace(/,/g, "")));

/**
 * The quote's words appear on the page in the same order, within a short stretch
 * (at most 3× the quote's length). Exact substrings fail on cover-page tables,
 * where pdftotext splits one row across columns; an invented quote still fails.
 */
function quoteOnPage(quote: string, page: string): boolean {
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

/** The checks that keep a guess out: quote on the cited page, value's numbers in the quote. */
function verify(a: Answer, pages: string[], picked: number[]): string | null {
  if (!a.found) return "model found no answer";
  if (!picked.includes(a.page)) return `cited page ${a.page} was not one of the pages given`;
  if (words(a.quote).length < 3) return "quote too short";
  if (!quoteOnPage(a.quote, pages[a.page - 1]!)) return `quote is not on page ${a.page}`;
  const inQuote = numbers(a.quote);
  const missing = numbers(a.value).filter((n) => !inQuote.includes(n));
  if (missing.length) return `value has numbers not in the quote: ${missing.join(", ")}`;
  return null;
}

const sameValue = (a: string, b: string) => {
  const x = numbers(a).sort((m, n) => m - n);
  const y = numbers(b).sort((m, n) => m - n);
  return x.length ? x.length === y.length && x.every((v, i) => v === y[i]) : norm(a) === norm(b);
};

async function main() {
  const pdf = process.argv[2];
  if (!pdf || pdf.startsWith("--")) {
    console.error("usage: npm run poc:rhp -- path/to/rhp.pdf [--model qwen3:8b-16k] [--check qwen3:4b-16k] [--out .tmp/rhp-poc.json]");
    process.exit(1);
  }
  const model = arg("model", "qwen3:8b-16k")!;
  const check = arg("check");
  const out = arg("out", ".tmp/rhp-poc.json")!;

  const t0 = Date.now();
  const pages = readPages(pdf);
  console.log(`${pdf}: ${pages.length} pages read in ${((Date.now() - t0) / 1000).toFixed(1)} s · model ${model}${check ? ` · check ${check}` : ""}\n`);

  const results = [];
  for (const q of QUESTIONS) {
    const picked = pickPages(pages, q);
    const t = Date.now();
    let answer: Answer | null = null;
    let problem: string | null = null;
    let second: Answer | null = null;
    if (!picked.length) problem = "no page matched the keywords";
    else {
      try {
        answer = await ask(model, q, pages, picked);
        problem = verify(answer, pages, picked);
        if (!problem && check) {
          second = await ask(check, q, pages, picked);
          if (!second.found || !sameValue(answer.value, second.value)) problem = `${check} disagrees: "${second.value || "not found"}"`;
        }
      } catch (e) {
        problem = e instanceof Error ? e.message : String(e);
      }
    }
    const r = {
      id: q.id,
      value: problem ? null : answer!.value,
      period: problem ? null : answer!.period || null,
      page: problem ? null : answer!.page,
      quote: problem ? null : answer!.quote,
      status: problem ? `rejected: ${problem}` : "verified",
      pages_given: picked,
      model_answer: answer,
      check_answer: second,
      seconds: Math.round((Date.now() - t) / 100) / 10,
    };
    results.push(r);
    console.log(`${q.id}  [${r.status}]  pages ${picked.join(", ") || "-"}  ${r.seconds}s`);
    if (r.value != null)
      console.log(`  value: ${r.value}${r.period ? `  (period, not checked: ${r.period})` : ""}\n  page ${r.page}: "${r.quote}"`);
    else if (answer?.found) console.log(`  model said: ${answer.value} (page ${answer.page}): "${answer.quote}"`);
    console.log();
  }

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ pdf, model, check, pages: pages.length, results }, null, 2));
  console.log(`${results.filter((r) => r.value != null).length} of ${results.length} verified · written to ${out}`);
}

void main();
