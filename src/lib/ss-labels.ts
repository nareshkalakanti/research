/**
 * StockScans sector / industry label clean-up. No imports on purpose: stock-master and
 * stockscans both use it, and pulling either module in here made an import cycle.
 */

/**
 * Match key for one sector/industry written several ways: "IT - Software" = "IT Software",
 * "Stock/ Commodity Brokers" = "Stock and Commodity Brokers", "Plastic products" = "Plastic Products".
 */
export function ssLabelKey(v: string): string {
  return v
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\band\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Old StockScans names carry a size tag ("Steel - Medium / Small", "Hotels - Medium"); it is not part of the industry. */
const SIZE_TAG = /\s*-\s*(?:Medium\s*\/\s*Small|Medium|Large|Small)\s*$/i;

/** House style: "Diamond Cutting / Jewellery" → "Diamond Cutting and Jewellery", "Computers - Software" → "Computers Software". */
function tidySsLabel(v: string): string {
  return v
    .replace(/\s*\/\s*/g, " and ")
    .replace(/\s+-\s+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Label → the spelling most companies use for the same name (ties: the one with less punctuation),
 * size tag removed and written in house style.
 * Built from every sector and industry label, so each name shows once across the app.
 */
export function ssLabelCanon(rows: Iterable<{ industry: string | null; sector: string | null }>): (v: string | null) => string | null {
  const counts = new Map<string, Map<string, number>>();
  const bump = (v: string | null) => {
    const t = v?.trim().replace(SIZE_TAG, "");
    if (!t) return;
    const k = ssLabelKey(t);
    const m = counts.get(k) ?? counts.set(k, new Map()).get(k)!;
    m.set(t, (m.get(t) ?? 0) + 1);
  };
  for (const r of rows) {
    bump(r.sector);
    bump(r.industry);
  }
  const punct = (v: string) => v.replace(/[a-z0-9 ]/gi, "").length;
  const best = new Map<string, string>();
  for (const [k, m] of counts) {
    best.set(k, tidySsLabel([...m].sort((a, b) => b[1] - a[1] || punct(a[0]) - punct(b[0]) || a[0].localeCompare(b[0]))[0]![0]));
  }
  return (v) => {
    const t = v?.trim().replace(SIZE_TAG, "");
    if (!t) return v ?? null;
    return best.get(ssLabelKey(t)) ?? tidySsLabel(t);
  };
}
