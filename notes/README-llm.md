# LLM

**IPO momentum picks (4–6 stocks):** LLM model extracts key signals from IPO Red Herring Prospectuses of companies that have been trading for at least 6 months. A machine learning model trained on this data identifies high-potential stocks, further filtered by balance sheet quality and valuation metrics.

---

## Proposed design (our working, not from the notes)

Everything below is a suggested way to build the idea above. It does not use any data the app already has. Nothing here is built yet.

### 1. Universe and what "success" means

The sentence above can be read two ways, and the choice decides what the model learns:

- **A:** score companies that listed at least 6 months ago, and predict how they do from here (for example, the next 12 months).
- **B:** use the first 6 months after listing as the outcome, and score new IPOs from their prospectus before they list.

Suggested: **A**, because it matches the wording.

### 2. Collect the prospectuses

- A Red Herring Prospectus is a PDF filed with SEBI and listed on the NSE / BSE IPO pages. Download each one once and keep the file.
- Store it with: company, filing date, listing date, issue price, issue size.
- Keep this in its own database, separate from the app's other data.

### 3. LLM extraction

- Split each prospectus into its standard sections: Objects of the Issue, Risk Factors, Capital Structure, Promoters, Financial Information, Basis for Issue Price, Outstanding Litigation.
- Send each section to Claude with a fixed JSON schema, one call per section.
- **Rule against invented answers:** every field must come with the page number and the exact quote it was taken from, or be null. A script then checks that the quote really appears on that page, and rejects the field if it doesn't.
- Use the Batch API: it costs less, and the extraction doesn't need to be instant.

Possible signals:

| Group | Signals |
|---|---|
| Issue | fresh issue vs offer for sale %, use of proceeds (debt repayment / expansion / general corporate) |
| Promoters | holding before and after the issue, pledged shares, related-party transactions as % of revenue |
| Business | customer concentration (top 1 / top 10 %), supplier concentration, export share |
| Risk | number of risk factors, litigation amount vs net worth, regulatory risks named |
| Financials | 3-year revenue and profit growth, margins, debt, working capital days, cash from operations vs profit |
| Price | issue P/E vs the peers the prospectus itself lists |

### 4. Machine learning model

- **Data:** each row is one IPO, with the extracted signals as inputs and the outcome from step 1 as the label (for example, beat Nifty or not).
- **Model:** gradient-boosted trees or logistic regression. There will only be a few hundred IPOs, so keep it simple.
- **Testing:** split by time: train on older IPOs and test on newer ones, so the model never learns from the future. Show which signals matter most.

### 5. Final filter

The note says "balance sheet quality and valuation metrics" but gives no rules. The thresholds are still to be decided (for example debt / equity, cash from operations vs profit, P/E or P/B limits).

### 6. Output

A page listing each IPO with:

- its model score;
- pass / fail for each filter;
- each signal, with its page number and quote, so it can be checked against the prospectus.

### Local LLM extraction (our working)

Step 3 done on this machine instead of a cloud model. Ollama already runs here with `qwen3:8b-16k` and `qwen3:4b-16k`, and the app already calls it for concall extraction (`src/lib/llm-config.ts`).

**What shapes the design:** a prospectus is hundreds of pages, while the 8B model reads about 16k tokens at a time and is weaker than a cloud model. So code does the finding and checking, and the LLM only answers narrow questions about small pieces of text.

1. **PDF to text, page by page (no LLM).** Use `pdftotext -layout` locally and keep page numbers, because every answer cites a page. Scanned pages with no text layer go to the local OCR model the app already has configured (`qwen2.5vl:3b`).
2. **Find the sections with code (no LLM).** Prospectuses follow SEBI's fixed layout, with headings such as Objects of the Issue, Risk Factors, Capital Structure, Our Promoters and Promoter Group, Basis for Issue Price, and Outstanding Litigation. Find them from the table of contents and the headings themselves.
3. **Pull out the numbers that follow a set wording with code (no LLM).** Fresh issue and offer-for-sale amounts, promoter holding before and after the issue, and issue price usually use standard phrases, which regex reads more reliably than an 8B model.
4. **Use the LLM only for text that varies:** customer concentration (a sentence somewhere in Risk Factors), splitting the use of proceeds into categories, sorting risk factors and litigation by type. For each question, code first finds the 2–5 pages that matter by keyword (e.g. "top ten customers", "pledge"), so each prompt is a few thousand tokens.
5. **Prompt settings:** Ollama's structured output (`format` set to a JSON schema), so the reply is always valid JSON; temperature 0; Qwen3's thinking turned off for speed. The schema requires the value, the page number and the exact quote, or null.
6. **Checks in code that reject invented answers:**
   - The quote must appear word for word (ignoring extra spaces) on the cited page.
   - Every number in the value must appear in that quote.
   - Ask twice, or ask both the 8B and 4B models, and keep only answers that agree. Disagreements are marked for review.
   - Anything that fails a check is stored as null, never as a guess.
7. **Batch processing:** a resumable queue, for example overnight. Cache results by file hash, section and prompt version, so changing one prompt re-runs only that question. Store everything in a separate database.
8. **Measure accuracy before trusting it.** Check 10–20 prospectuses by hand and score accuracy for each field. Fields the local model gets wrong move to rules in code, or stay manual.

**Limits:**

- The 16k context limits how much text one prompt can hold. A bigger model or longer context needs more memory than this 24 GB Mac has to spare.
- A full prospectus takes minutes on the 8B model, not seconds: fine for an overnight batch.
- Financial tables (restated statements) are hard for small models. Read them with code (text layout or a table extractor), and use the LLM only to name the rows.

### Proof of concept: `scripts/llm-rhp-poc.ts`

A small standalone run of the local flow above. It reads only the PDF given and uses no app data.

```
npm run poc:rhp -- path/to/rhp.pdf [--model qwen3:8b-16k] [--check qwen3:4b-16k] [--out .tmp/rhp-poc.json]
```

For each of 4 questions (fresh issue size, offer-for-sale shares, top 10 customer share, promoter pre-offer holding):

1. Text per page with `pdftotext -layout`.
2. The 3 pages with the most keyword hits are sent to Ollama, which returns JSON: `{found, value, period, page, quote}`.
3. Checks in code: the cited page was one of those sent; the quote's words appear on that page in order (within 3× the quote's length, because cover-page tables split rows across columns); every number in `value` appears in the quote.
4. With `--check`, a second model must give the same numbers.

Anything that fails a check is stored as null, with the reason. `period` is shown but not checked, because it often sits in a table header rather than in the quoted row.

First run (Ellenbarrie Industrial Gases RHP, June 2025, 418 pages, public on sebi.gov.in; `qwen3:8b-16k` with `--check qwen3:4b-16k`; about 7.5 minutes):

| Question | Result |
|---|---|
| Fresh issue size | verified: ₹ 4,000 million (page 1) |
| Offer for sale shares | verified: 11,313,130 (page 1) |
| Top 10 customer share | rejected: the 8B model read 47.09%, 40.95%, 37.56% from the right row (page 33), but the 4B check gave only 47.09%, so they disagree |
| Promoter pre-offer holding | verified: 86.96% (page 22, the Promoters' total: 61.66% + 25.30%) |

Earlier runs showed why the checks matter: one asked for customer concentration and the model answered with revenue growth figures, which the number check rejected.

### Decided

- Universe: companies listed at least 6 months ago (reading A); mainboard only.
- Success: beat the Nifty 50 over 12 months.
- Balance-sheet and valuation filter: the Portfolio score rules (rating Good or Excellent).
- Output: 4–6 picks on a simple page (IPO › LLM Strategy).

## Built pipeline (our working)

Scripts write only under `data/llm/` (git-ignored); app databases are read, never written.

| Step | Command | What it does |
|---|---|---|
| 1. Collect | `npm run llm:collect` | Lists SEBI's "Red Herring Documents filed with ROC" since Oct 2022 and downloads each PDF (prospectuses dated up to 6 months ago). Corrigenda and addenda, REITs and InvITs are skipped. |
| 2. Match | `npm run llm:match` | Matches each prospectus to an NSE mainboard listing (strategy.db `ipo_issue_prices`, stock_master names): listing 0–45 days after the prospectus, ≥ 60% of the name's words shared. Unmatched ones are listed, never guessed. |
| 3. Extract | `npm run llm:extract` | Local LLM (`qwen3:8b-16k`), about 1 minute per prospectus, resumable. See below. |
| 4. Model | `npm run llm:model` | Labels, time-split test, refit, candidate scores → `data/llm/model.json`. |
| 5. Filter + page | `/api/ipo-llm` | Candidates in model order (score ≥ 50%), kept if the Portfolio rating is Good or Excellent, up to 6. |

**Extraction.** The model only points at text; code reads and checks it:

- *Summary financial table* (SEBI's summary of the offer document, first 80 pages): the model copies the lines for net worth, revenue, profit after tax, basic EPS, NAV per share and total borrowings. Code reads the numbers from each line, checks they appear on the page in that order next to the row's label, and takes the column years from the page's own header (March columns = full fiscal years; part-year columns are dropped).
- *Promoters' pre-offer holding* and *top-10 customer share*: one percentage each, with a quote that must be on the cited page, contain the number, and name promoters / customers.
- *Offer for sale share* (code only, no LLM; first 12 pages): fresh issue and offer for sale sized from "… of up to N Equity Shares … aggregating up to ₹ X million" (shares × issue price when the amount is [●]). The largest size stated is the total; when the cover names each seller ("up to 754,417 shares by A, up to … by B"), their shares are added (RR Kabel: 17,236,808, not the first seller's 754,417). No fresh issue named → 100% offer for sale; "Offer for sale: not applicable" → 0%. Checked: Swiggy ₹4,499 cr fresh / ₹6,828 cr OFS, HDB Financial ₹2,500 / ₹10,000 cr, ACME Solar ₹2,395 / ₹505 cr.
- *Operating cash flow* (one LLM question): the row "net cash from operating activities" from the page where the operating, investing and financing lines sit closest together (the short cash flow summary), then the next page if that fails. Years from the header above the row, or the header block at the top of the page (or of the page before) for a full statement.
- Later fields are added to files read before without redoing the rest (`EXTRAS_VERSION`); `npm run llm:extract -- --reparse` reruns the code checks on saved answers, with no LLM.

**Features** (from the prospectus, plus the issue price): revenue growth a year, profit margin, return on net worth, borrowings ÷ net worth, EPS ÷ issue price, NAV ÷ issue price, promoters' pre-offer %, top-10 customer % and whether it was disclosed, offer for sale share of the issue, operating cash flow ÷ profit (left out beyond ±5, where the two tables likely differ in units). One price feature: momentum, the return from the listing-day close to 6 months later less the Nifty's. Clipped at the 5th / 95th percentile, gaps filled with the median.

**Label:** the stock's return from 6 to 18 months after listing beat the Nifty 50's over the same dates (rotation_bars.db closes; Nifty from Yahoo `^NSEI`).

**Model:** logistic regression with an L2 penalty. Tested by time: trained on the older 70% of labelled IPOs and tested on the newest 30%; the page's hover shows the test (accuracy vs always guessing, AUC, how often the top fifth beat the Nifty). Then refit on all labelled IPOs.

**Candidates:** listed 6–18 months ago, so they have traded 6+ months and the 12-month horizon starts about now.
