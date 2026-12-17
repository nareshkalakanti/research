/** PDF/fallback labels like "DIN 00023046", Groww "NA", or a role with no person name. */
export function isPlaceholderDirectorName(name: string | null | undefined): boolean {
  const t = (name ?? "").trim();
  if (!t) return true;
  if (/^din\s+\d{8}$/i.test(t)) return true;
  // Groww / scrapers often put NA / N/A / None when CEO is unknown.
  if (/^(n\/?a|n\.?\s*a\.?|none|null|nil|-|—|–|\.+)$/i.test(t)) return true;
  const n = t.replace(/[^a-z]+/gi, " ").replace(/\s+/g, " ").trim();
  if (!n) return true;
  if (/^(na|none|null|nil)$/i.test(n)) return true;
  return /^(managing director|whole time director|executive director|non executive director|independent director|additional director|nominee director|woman director|director|chairperson|chairman|ceo|cfo|company secretary|kmp)$/i.test(
    n,
  );
}

/** Role words OCR / scrapers leave after a name ("… AKKINENI Managing", "… Suryam. Cfo(kmp) - 30"). */
const TRAILING_ROLE =
  /\s+(?:managing|whole[\s-]*time|executive|non[\s-]*executive|independent|additional|nominee|director|chairman|chairperson|ceo|cfo|kmp|company\s+secretary)\b.*$/i;

/**
 * A director's name without screenshot / OCR debris: leading symbols ("= Yugandhar Meka",
 * ". Kalyanaraman", "© Moolchandr", "~~ VENKATA", "Â K C John"), a role or number tail,
 * trailing punctuation, and a lowercase first letter ("_jallepalli" → "Jallepalli").
 */
export function cleanDirectorName(name: string | null | undefined): string {
  let t = (name ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  t = t.replace(/^[^A-Za-z]+/, "");
  // Keep a role tail only when nothing else is left (placeholder names are filtered elsewhere).
  const cut = t.replace(TRAILING_ROLE, "");
  if (cut.trim().split(" ").length >= 2 || (cut.trim() && !TRAILING_ROLE.test(t))) t = cut;
  t = t.replace(/[^A-Za-z)]+$/, "").trim();
  if (/^[a-z]/.test(t)) t = t[0]!.toUpperCase() + t.slice(1);
  return t;
}
