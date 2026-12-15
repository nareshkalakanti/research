# Earnings Explosion: notes for a future page (not built)

Source: 4 slides the user shared on 15 Dec 2026 ("A strategy example – Earnings Explosion",
"Earnings Explosion – Buy / Hold / Sell"). Author and course not named on the slides.
Section 1 is what the slides say. Sections 2–4 are our working and are marked as such.

---

## 1. What the slides say

### The formula
- **Strategy = Timeframe + Structural Tendency.**
- **Timeframe:** 2–8 quarters.
- **Structural tendency**, three kinds:
  - catalyst based;
  - fundamental momentum or mean reversion;
  - price momentum.

  Earnings Explosion uses all three: the result is the catalyst, the growth is the
  fundamental momentum, and the gap-up is the price momentum.

### Buy: what we look for
1. **A big jump in revenue, operating profit or EPS** compared with the last several quarters.
2. **Better margins**:
   - the gap between the company's highest margin ever and today's should be reasonably high,
     so margins still have room to improve;
   - or, if margins are at their highest ever, there should be an explainable reason.
3. **Freshness:** all of the above should be the **1st or 2nd quarter** of the jump.
   "Anything beyond third quarter is stale."
4. **Price checks**, only after the checks above pass:
   - **bull market:** if the checks are right, the stock gaps up and never looks back;
   - **bear market:** it opens with a gap up, but the gap fades;
   - the type of market decides how to manage the position. In a bull market a fade means
     the thesis isn't working. In a bear market fades are normal, so decisions are harder.
5. **Volume:** a key indicator of success. Super-high volume improves the odds, but volume
   without price action means little. Volume is "good to have, if it is in sync with the price".
6. **Qualifiers that improve the odds:**
   - the improvement is happening **across the sector**, not in one company only;
   - **a smaller company**, because smaller companies make bigger moves;
   - **an IPO**, because there is less overhead supply, so the stock can move quicker;
   - **low float**, for the same reason: buyers can take control.

### Hold
- **When to buy:** immediately after the results. For overnight results, buy within the
  **first 30 minutes**, and at the latest within the first day: in a good market these stocks
  can run **20–30% before pausing**.
- **How much:** **3–5% of the portfolio** for each stock. The reason given is diversification
  plus optionality.
- **Keep holding** as long as no news between results threatens earnings. The slide's examples:
  - a sharp rise in raw-material prices for a chemical company;
  - an event that hits the whole sector.

  Either one means re-evaluate the holding.

### Sell
- The result momentum **weakens considerably**.
- It is the **4th or 5th quarter** of good results.
- Results and margins are **so high they are hard to beat**. The slide's examples are Fine
  Organics and Tata Elxsi.
- **Don't sell on market corrections** if there is no direct risk to the company's earnings.
- **Booking partial profits** after a big run is never a bad thing.
- These are **not buy-and-hold-forever** stocks. They are temporarily re-rated, the re-rating
  usually doesn't last, so take money off the table, especially as they become stale.

---

## 2. Each rule against the data we already have (our working)

| Slide rule | Data in the app | Notes |
|---|---|---|
| Big jump in revenue, op profit, EPS vs last several quarters | Quarterly results: `screener-quarters.ts`, `nse-quarters.ts`, `bse-quarters.ts`, `quarter-panel.ts`, `quarter-trend.ts`, `quarter-metrics-*` | The slides give no size for "big". We would compare the latest quarter with the average or highest of the previous 4–8 quarters, and with the same quarter last year. |
| Margin gap to highest ever | OPM by quarter in the quarter panel; `opm-math.ts` | Highest OPM over all saved quarters minus OPM now. "Reasonably high" has no number on the slides. |
| Highest ever margin needs a reason | none (needs reading) | Show a flag "margin at highest ever: check why"; the concall screen may help. |
| 1st or 2nd quarter of the jump; 3rd and later is stale | quarter panel | Count consecutive quarters that pass the jump test: 1–2 is fresh, 3 is late, 4–5 is a sell sign. |
| Gap up after results, holds or fades | Result dates: `result-dates.ts`; daily bars (Rotation cache); Concall Drift / PEAD page | Gap = open on the day after results vs the close before. Fade = close below that open, or below the pre-result close. |
| Bull vs bear market | Value › Market Cycle (market score), Nifty trend | Shows how to read a fade. |
| Volume in sync with price | Price Action S3/S4 (day %, volume ×, `price-action-rules.ts`) | Result-day volume vs the 20- or 50-day average, together with the gap. |
| Sector-wide improvement | Industry Cycle (Value / V-Stock), industry from Screener or StockScans | Share of companies in the same industry that also jumped this quarter. |
| Smaller company | market cap (metrics.db) | Use the existing market cap min/max filters. |
| IPO | IPO / IPO2 pages, listing dates | Listed in the last 1–3 years (window to decide). |
| Low float | promoter holding (shareholding cache); free float = 100 − promoter − locked-in | Approximate free float from promoter holding. |
| Sell: momentum weakens, 4th–5th quarter, margins too high to beat | quarter panel | Same counters as above, shown as "Sell watch" on held stocks. |
| Hold: news between results (raw materials, sector event) | announcements; concall screen | A manual check; the page can only link to news, not decide. |

---

## 3. Page sketch (proposal, not built)

**Place:** More › "Earnings Explosion". Close to Concall Drift (PEAD), which is about the
same event seen from the price side.

**Fixed in the header:**
- the market state from Market Cycle (bull, bear or neutral), with a hover on how to read
  a fade in each.

**Filters, one row:**
- Industry, market cap min/max, exchange (NSE / NSE SME / BSE / BSE SME).
- Result window: results in the last 7, 30 or 90 days.
- Show: All | Fresh (1st–2nd quarter) | Late (3rd quarter) | Sell watch (4th–5th quarter).

**Table, one row per stock with recent results:**
- Company: tag, +, NP, Web.
- Industry, with sector under it.
- Market cap.
- Result date.
- Jump: revenue, op profit and EPS against the last several quarters. One column, numbers
  in the hover.
- Margin: OPM now, the highest ever, and the room to improve. "Highest ever" is flagged.
- Quarter count: 1, 2, 3, 4, 5+.
- Price after results: gap %, held or faded, return since the result.
- Result-day volume ×.
- Qualifiers as small tags: Sector (other companies in the industry also jumped), Small, IPO,
  Low float.
- Click a row for the Portfolio score (same as the other lists).

**Hover only** (as on the other pages): the rule text from the slides, how each number is
worked out, and the Hold/Sell rules.

---

## 4. Open questions for the user (thresholds the slides don't give)

1. What counts as a "big jump"? For example, YoY growth ≥ X% and the highest of the last
   N quarters, on which of revenue, op profit and EPS (all, any, or two of three)?
2. What counts as "reasonably high" room in margins, e.g. highest-ever OPM minus OPM now ≥ X
   points?
3. Do we measure the gap from the previous close to the next day's open or close? What size
   counts as a gap-up?
4. Volume: result-day volume ≥ how many times the average (2×, like Price Action S3?)?
5. Sector-wide: what share of the industry also has to jump?
6. Smaller company: below what market cap?
7. IPO: listed within how many years?
8. Low float: below what free float %?
9. Standalone or consolidated results (we prefer consolidated elsewhere)?
10. Should the page also track the user's own Earnings Explosion buys for the Hold/Sell rules
    (3–5% sizing, 4th–5th quarter exit), or only screen?
