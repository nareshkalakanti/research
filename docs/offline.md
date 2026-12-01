# Offline operation

Run the app locally with **no** Yahoo / Screener / NSE / BSE / Tickertape / Groww / Upstox / Firecrawl / R2. Auth stays local (`demo` password).

Live `data/*.db` files are **gitignored**. Git only ships seeds under `data/seeds/`. Cross-machine transfer = copy checkpointed DBs or `npm run db:restore` (R2) **plus** files R2 skips.

## What works offline (warm caches)

| Area | Needs on disk |
|---|---|
| Governance Map / Intelligence | `governance.db`, `metrics.db`, `company_about.db`, `stock_master.db` |
| Microcap Distribution | `metrics.db` (mcaps) |
| Value ranking / valuation | `metrics.db`, `stock_master.db`, `screener_industries.db` |
| Screener.in browse | `screener_industries.db` |
| Stocks scan | `metrics.db`, classifications / indexes |
| Picks | `picks_tracker.db` (+ master labels) |
| Watchlist lists + saved scores | watchlist DBs + `portfolio_review.db` |
| Trend lite (cards / mcap) | `sector_rotation.db`, `metrics.db` |
| Trend charts / Breakouts / IPO2 / M&M | warm `rotation_bars.db` (+ `strategy.db` for IPO/drift) |
| Micro Monopolies | `adjusted_bars.db` + `exchange_bars.db` (`npx tsx scripts/fill-adjusted-bars.ts`) |
| Price Action | stock bars in `rotation_bars.db` **and** `data/nifty500-daily-cache.json` |
| Concall Drift (read) | `strategy.db` |

## What still needs the network

- **Napkin Analyse** + quote tape (Yahoo / Screener)
- Strategy **rescans** and live price refresh
- Research scrapes / LLM / DIN fills
- Any **Fill / Refresh / crawl / rescore** button
- Price Action **first** calendar warm (Yahoo → writes `nifty500-daily-cache.json`)

## Required local artifacts

| Artifact | Path | Notes |
|---|---|---|
| Metrics + Screener caches | `data/metrics.db` | fill-metrics, fill:mcap-web, fill:value-legs, baskets |
| OHLC bars | `data/rotation_bars.db` | **not** in R2 backup — copy by hand |
| Adjusted closes | `data/adjusted_bars.db` | Micro Monopolies; rebuildable with the fill script |
| Exchange price files | `data/exchange_bars.db` | Micro Monopolies check; rebuildable with the same script |
| Nifty 500 calendar | `data/nifty500-daily-cache.json` | written when Price Action / Nifty 500 fetch succeeds |
| About (live) | `data/company_about.db` | hydrate from `data/seeds/company_about.db` |
| Stock master / StockScans | `stock_master.db`, `stockscans.db` | sectors / industries |
| Trend baskets | `sector_rotation.db` | |
| Screener industries | `screener_industries.db` | seed in git |
| Governance | `governance.db` | |
| Portfolio scores | `portfolio_review.db` | Value bag vs Trend `rotation` bag |
| Strategy / Drift / IPO dates | `strategy.db` | |
| Signals | `signals.db` | Strategy read |

Seeds in git: `data/seeds/company_about.db`, `data/seeds/screener_industries.db`.

## Disconnect playbook

1. Online on the machine you’ll use offline: `npm run db:checkpoint`
2. Refresh fundamentals (optional but recommended):
   - `npm run fill-metrics`
   - `npm run fill:mcap-web`
   - `npm run fill:value-legs`
3. Warm prices: open **Trend**, **Breakouts**, **Money & Momentum**, **IPO2**, **Value → winds/cycle**, and **Price Action** once (fills `rotation_bars.db` + `nifty500-daily-cache.json`)
4. Optional: `npm run scan:concall-drift`; run Strategy scans you care about
5. Transfer: copy checkpointed `data/*.db` **and** `data/nifty500-daily-cache.json` (and `rotation_bars.db` if using R2 restore)
6. Offline: `npm run predev && npm run dev` — login any email / `demo` — avoid Fill / Refresh / scan

## Gaps still open

1. Napkin Analyse has no cache-only mode
2. `rotation_bars.db` is not seeded and is skipped by `db:backup`
3. No seeds for metrics / governance / strategy / signals / master / sector_rotation
4. Live quote tape / rescores remain online

## Publish seeds (other clones)

```bash
npm run db:publish-seed -- company_about.db
npm run db:publish-seed -- screener_industries.db
```

Then commit `data/seeds/*` only — never live `data/*.db`.
