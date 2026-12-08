# Research

India equities research app (Next.js). Runs locally at [http://localhost:3000](http://localhost:3000) — **demo login:** any email, password `demo`.

Code lives in git. **Databases (`data/*.db`) do not**: they live only on this machine and are not backed up. A new machine starts with empty databases that the app fills as you use it.

## Set up a new machine

You need Node, `git` and `sqlite3` (macOS has `sqlite3`). [Ollama](https://ollama.com) is optional, for the LLM features.

1. **Clone and install**

   ```bash
   git clone https://github.com/nareshkalakanti/research.git
   cd research
   npm install
   ```

2. **Create `.env.local`**: copy it from your other machine (AirDrop / password manager, never git), or start from the template and fill in the secrets:

   ```bash
   cp .env.example .env.local
   ```

3. **Run**

   ```bash
   npm run dev:bg      # app in the background (recommended)
   # or: npm run dev   # foreground
   ```

4. Optional, for LLM features: `ollama pull qwen3:8b`, then create the 16k-context model the app uses (`qwen3:8b-16k`):

   ```bash
   printf 'FROM qwen3:8b\nPARAMETER num_ctx 16384\n' > /tmp/Modelfile && ollama create qwen3:8b-16k -f /tmp/Modelfile
   ```

   For OCR, also `ollama pull glm-ocr`.

## `.env.local`

[`.env.example`](.env.example) is the template and lists every setting with comments. Never commit `.env.local`.

| Setting | Needed for |
|---|---|
| `LLM_PROVIDER`, `LLM_MODEL*`, `QIANFAN_OCR_*` | Concall / OCR / Napkin LLM features (default: local Ollama) |
| `SCREENER_SESSIONID` | Screener data: fund watchlists, peer table (your logged-in Screener cookie) |
| `FIRECRAWL_API_KEY` | Optional: scanned PDF/DOCX parsing |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | Optional: cloud LLMs (`LLM_PROVIDER=openai\|anthropic`) |

## Everyday commands

| Command | What it does |
|---|---|
| `npm run dev:bg` | Start the app in the background (`logs/dev.log`) |
| `npm run dev:stop` | Stop it |
| `npm run dev:restart` | Stop, clear `.next`, start again |
| `npm run dev:logs` | Follow the app log |
| `git pull` | Get the latest code (databases are untouched) |

## Databases

The databases tabs need (among others):

- `metrics.db`: market caps, price helpers, Tickertape ratios / dividend-yield cache
- `classifications.db`: sector / industry / sub_sector fallback
- `governance.db`: board seats, company network / Board column links
- `adjusted_bars.db` + `exchange_bars.db`: Micro Monopolies 12M returns and their exchange check (rebuild with `npx tsx scripts/fill-adjusted-bars.ts`, or **Update prices** on the tab)
- `company_about.db`: hydrated from `data/seeds/company_about.db` in git if missing

`data/seeds/company_about.db` is the one database kept in git; `npm run dev` copies it to `data/company_about.db` when missing.

There are no backups. If a database is found corrupt, `npm run db:fix` strips its WAL files and repairs what it can; a database it cannot repair is rebuilt empty and refills as the app is used. Do not copy `*.db-wal` / `*.db-shm` between machines.

## BoardRoom / DIN intake

Background scan, separate from the app (resumes by skipping PDFs already screened):

```bash
npm run scan:boardroom-bg                              # daily (--days 2 --limit 40)
npm run scan:boardroom-bg -- --days 7 --limit 80       # catch up a week
npm run scan:boardroom-bg -- --days 30 --limit 200     # catch up a month
npm run scan:boardroom-bg -- --pending-only --limit 80 # drain the queue

npm run push:boardroom-gov                 # push extracted DINs into governance.db (additive)
npm run push:boardroom-gov -- --limit 200
```

Then refresh **Dashboard → Business groups / People**: new joins show as teal nodes (click **New join** in the legend). Lookback: `GOV_RECENT_JOIN_DAYS` (default 30).
