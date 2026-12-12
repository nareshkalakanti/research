/**
 * LLM strategy, step 2: list every Red Herring Prospectus SEBI has published since
 * FROM_DATE ("Red Herring Documents filed with ROC") and download each PDF once.
 * Mainboard only: SEBI's list does not carry SME prospectuses. Trusts (REIT / InvIT)
 * are skipped. Writes only under data/llm/ (git-ignored); touches no app database.
 *
 *   npm run llm:collect            # list + download what is missing
 *   npm run llm:collect -- --list  # list only
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const FROM_DATE = "2022-10-01";
/** Only companies trading 6+ months: prospectuses after this date are listed but not downloaded. */
const TO_DATE = "2026-06-11";
const DIR = join(process.cwd(), "data", "llm");
const PDF_DIR = join(DIR, "rhp");
const INDEX = join(DIR, "rhp_index.json");
const BASE = "https://www.sebi.gov.in";
const LIST = `${BASE}/sebiweb/home/HomeAction.do?doListing=yes&sid=3&ssid=15&smid=11`;
const AJAX = `${BASE}/sebiweb/ajax/home/getnewslistinfo.jsp`;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export type RhpItem = { id: string; company: string; date: string; page: string; pdf: string | null; file: string | null; error?: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MON: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
const isoDate = (s: string) => {
  const m = s.match(/([A-Z][a-z]{2}) (\d{2}), (\d{4})/);
  return m ? `${m[3]}-${MON[m[1]!]}-${m[2]}` : "";
};

let cookie = "";
async function session(): Promise<void> {
  const res = await fetch(LIST, { headers: { "User-Agent": UA } });
  cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  await res.text();
}

/** One listing page (0-based). Rows: date cell, then the link with the title. */
async function listPage(n: number): Promise<Array<Pick<RhpItem, "id" | "company" | "date" | "page">>> {
  const body = new URLSearchParams({
    nextValue: "1",
    next: "n",
    search: "",
    fromDate: "",
    toDate: "",
    fromYear: "",
    toYear: "",
    deptId: "",
    sid: "3",
    ssid: "15",
    smid: "11",
    ssidhidden: "15",
    intmid: "-1",
    sText: "Filings",
    ssText: "Public Issues",
    smText: "Red Herring Documents filed with ROC",
    doDirect: String(n),
  });
  const res = await fetch(AJAX, {
    method: "POST",
    headers: { "User-Agent": UA, Cookie: cookie, Referer: LIST, "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`list page ${n}: HTTP ${res.status}`);
  const html = await res.text();
  const out: Array<Pick<RhpItem, "id" | "company" | "date" | "page">> = [];
  // SEBI writes href in single quotes and title in double quotes.
  const row = /<td>([A-Z][a-z]{2} \d{2}, \d{4})<\/td>\s*<td>\s*<a href=['"]([^'"]+_(\d+)\.html)['"][^>]*title="([^"<]+)"/g;
  for (const m of html.matchAll(row)) {
    const title = m[4]!.replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").trim();
    // Corrigenda and addenda are not prospectuses.
    // ("Corigendum" is also how SEBI has spelled it.)
    if (/corr?igendum|addendum/i.test(title)) continue;
    const company = title.replace(/\s*[-–]\s*(?:the\s+)?RHP.*$/i, "").trim();
    out.push({ id: m[3]!, company, date: isoDate(m[1]!), page: m[2]! });
  }
  return out;
}

async function pdfLink(page: string): Promise<string | null> {
  const html = await (await fetch(page, { headers: { "User-Agent": UA } })).text();
  const m = html.match(/file=(https?:\/\/www\.sebi\.gov\.in\/sebi_data\/attachdocs\/[^"'&]+\.pdf)/i);
  return m ? m[1]! : null;
}


/**
 * A prospectus PDF. Node's fetch drops large SEBI files mid-download ("terminated"), so a
 * failed fetch is retried with curl, which resumes and retries on its own.
 */
async function downloadPdf(url: string): Promise<Buffer> {
  let why = "";
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    const buf = Buffer.from(await res.arrayBuffer());
    if (res.ok && buf.subarray(0, 5).toString() === "%PDF-") return buf;
    why = `not a PDF (HTTP ${res.status})`;
  } catch (e) {
    why = e instanceof Error ? e.message : String(e);
  }
  try {
    const buf = execFileSync("curl", ["-sfL", "-A", UA, "--retry", "3", "--max-time", "600", url], { maxBuffer: 300 * 1024 * 1024 });
    if (buf.subarray(0, 5).toString() === "%PDF-") return buf;
    throw new Error("not a PDF");
  } catch (e) {
    throw new Error(`${why}; curl: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
}

async function main() {
  mkdirSync(PDF_DIR, { recursive: true });
  const listOnly = process.argv.includes("--list");
  const old: RhpItem[] = existsSync(INDEX) ? (JSON.parse(readFileSync(INDEX, "utf8")) as RhpItem[]) : [];
  const byId = new Map(old.map((r) => [r.id, r]));

  await session();
  for (let n = 0; n < 200; n++) {
    const rows = await listPage(n);
    if (!rows.length) break;
    let older = 0;
    for (const r of rows) {
      if (r.date < FROM_DATE) {
        older++;
        continue;
      }
      // Equity companies only: REITs and InvITs are trusts.
      if (/\btrust\b|invit|reit\b/i.test(r.company)) continue;
      if (!byId.has(r.id)) byId.set(r.id, { ...r, pdf: null, file: null });
    }
    console.log(`list page ${n + 1}: ${rows.length} rows, ${rows[0]!.date} … ${rows[rows.length - 1]!.date}`);
    if (older === rows.length) break;
    await sleep(800);
  }
  const items = [...byId.values()].sort((a, b) => a.date.localeCompare(b.date));
  writeFileSync(INDEX, JSON.stringify(items, null, 1));
  console.log(`${items.length} prospectuses since ${FROM_DATE} → ${INDEX}`);
  if (listOnly) return;

  let got = 0;
  for (const it of items) {
    if (it.date > TO_DATE) continue;
    const file = join(PDF_DIR, `${it.id}.pdf`);
    if (existsSync(file) && statSync(file).size > 100_000) {
      it.file = file;
      continue;
    }
    try {
      it.pdf = it.pdf ?? (await pdfLink(it.page));
      if (!it.pdf) throw new Error("no PDF link on the page");
      const buf = await downloadPdf(it.pdf);
      writeFileSync(file, buf);
      it.file = file;
      delete it.error;
      got++;
      console.log(`${it.date} ${it.company}: ${(buf.length / 1e6).toFixed(1)} MB`);
    } catch (e) {
      it.error = e instanceof Error ? e.message : String(e);
      console.log(`${it.date} ${it.company}: ${it.error}`);
    }
    writeFileSync(INDEX, JSON.stringify(items, null, 1));
    await sleep(1500);
  }
  console.log(`downloaded ${got}; ${items.filter((i) => i.file).length} of ${items.length} on disk`);
}

void main();
