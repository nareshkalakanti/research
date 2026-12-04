/** Napkin About "chain" rows (prompt fields): Who buys · Where used · Problems they solve · Products. */
export type AboutChainInput = {
  who_buys?: string | null;
  where_used?: string | null;
  problem_solved?: string | null;
  products?: string[] | null;
};

export type AboutChainRow = { label: string; text: string };

function splitChainItems(raw: string): string[] {
  return raw
    .replace(/\s+industries\.?$/i, "")
    .split(/\s*[,;·|/]\s*/)
    .map((x) =>
      x
        .trim()
        .replace(/^and\s+/i, "")
        .replace(/\s+industries$/i, "")
        .replace(/\.$/, ""),
    )
    .filter((x) => x.length >= 2);
}

function chainText(raw: string | null | undefined): string | null {
  const t = (raw || "").trim();
  if (!t) return null;
  const items = splitChainItems(t);
  if (!items.length) return t.replace(/\.$/, "");
  // Flowing prose — long where-used lists must not stack as bullets.
  return items.join(" · ");
}

export function aboutChainRows(a: AboutChainInput | null | undefined): AboutChainRow[] {
  if (!a) return [];
  const rows: AboutChainRow[] = [];
  const buys = chainText(a.who_buys);
  if (buys) rows.push({ label: "Who buys", text: buys });
  const used = chainText(a.where_used);
  if (used) rows.push({ label: "Where used", text: used });
  // Keep problem prose intact (don't comma-split a sentence).
  const prob = (a.problem_solved || "").trim().replace(/\.$/, "");
  if (prob.length >= 2) rows.push({ label: "Problems they solve", text: prob });
  const products = (a.products ?? []).map((p) => p.trim()).filter((p) => p.length >= 2);
  if (products.length) rows.push({ label: "Products", text: products.join(" · ") });
  return rows;
}
