/**
 * Download Micro Monopolies prices: official exchange files (data/exchange_bars.db),
 * then adjusted closes (data/adjusted_bars.db) one board at a time. Only what is
 * missing or stale is fetched.
 *
 *   npx tsx scripts/fill-adjusted-bars.ts [max market cap in ₹ Cr, default 1000]
 */
import { refreshAdjusted, staleAdjusted } from "../src/lib/adjusted-bars";
import { missingExchangeDays, refreshExchangeDays } from "../src/lib/exchange-bars";
import { MICROCAP_BOARDS, MICROCAP_SECTOR_MAX_CR, microcapPriceTargets } from "../src/lib/microcap-sector-returns";

async function main() {
  const maxMcapCr = Number(process.argv[2]) || MICROCAP_SECTOR_MAX_CR;
  const days = missingExchangeDays();
  for (let i = 0; i < days.length; i += 60) {
    const r = await refreshExchangeDays(days.slice(i, i + 60));
    console.log(`exchange files: ${Math.min(i + 60, days.length)}/${days.length} days · stored ${r.updated} · failed ${r.failed}`);
  }
  for (const board of MICROCAP_BOARDS) {
    const stale = staleAdjusted(microcapPriceTargets({ board, maxMcapCr }));
    let updated = 0;
    let failed = 0;
    for (let i = 0; i < stale.length; i += 100) {
      const r = await refreshAdjusted(stale.slice(i, i + 100));
      updated += r.updated;
      failed += r.failed;
      console.log(`${board}: ${Math.min(i + 100, stale.length)}/${stale.length} · updated ${updated} · failed ${failed}`);
    }
    if (!stale.length) console.log(`${board}: nothing stale`);
  }
}

void main();
