/**
 * Browser only: identical GET /api/ requests already in flight share one response.
 * Napkin's sections each load what they need, and React runs effects twice in dev,
 * so one stock page sent quote-tape six times and intrinsic four times; the server
 * did that work in full each time. Each caller still gets its own Response (a clone).
 * A caller's AbortSignal (often AbortSignal.timeout) still ends that caller's wait;
 * the shared request runs on for the others. Requests with a body, a Request object
 * or another method go straight through.
 *
 * prefetchApi starts requests a page knows it will make (Napkin's sections, as soon
 * as the ticker is known) and keeps their responses for a short while, so the
 * sections pick them up when they mount instead of asking again.
 */
type Fetch = typeof fetch;
type Entry = { p: Promise<Response>; keepUntil: number };

// On window, so a dev reload of this module keeps the one patch and its requests.
type State = { orig: Fetch; inflight: Map<string, Entry> };
const w = (typeof window === "undefined" ? null : window) as (Window & { __fetchDedupe?: State }) | null;
if (w && typeof w.__fetchDedupe !== "object") w.__fetchDedupe = { orig: w.fetch.bind(w), inflight: new Map() };
const state = w?.__fetchDedupe ?? null;
const inflight = state?.inflight ?? new Map<string, Entry>();
const orig: Fetch | null = state?.orig ?? null;
let patched = !!w && (w as unknown as { __fetchDedupePatched?: boolean }).__fetchDedupePatched === true;

const keyOf = (raw: string): string | null => {
  if (!w || !raw.includes("/api/")) return null;
  return new URL(raw, w.location.href).href;
};

function start(key: string, input: RequestInfo | URL, init: RequestInit | undefined, holdMs: number): Entry {
  const rest: RequestInit = { ...init };
  delete rest.signal;
  const entry: Entry = { p: orig!(input, rest), keepUntil: 0 };
  inflight.set(key, entry);
  const done = () => {
    // Kept a short while when prefetched; dropped at once otherwise.
    const drop = () => {
      if (inflight.get(key) === entry) inflight.delete(key);
    };
    if (holdMs > 0) {
      entry.keepUntil = Date.now() + holdMs;
      setTimeout(drop, holdMs);
    } else drop();
  };
  entry.p.then(done, () => {
    if (inflight.get(key) === entry) inflight.delete(key);
  });
  return entry;
}

/** Hold prefetched responses this long for the sections that will ask for them. */
const PREFETCH_HOLD_MS = 30_000;

/** Start GET /api/ requests now; a later identical fetch gets the same response. */
export function prefetchApi(urls: string[]): void {
  if (!w || !orig) return;
  for (const url of urls) {
    const key = keyOf(url);
    if (!key || inflight.has(key)) continue;
    start(key, url, undefined, PREFETCH_HOLD_MS);
  }
}

if (w && !patched) {
  patched = true;
  (w as unknown as { __fetchDedupePatched?: boolean }).__fetchDedupePatched = true;
  w.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    const method = (init?.method || req?.method || "GET").toUpperCase();
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const key = method === "GET" && init?.body == null && !req ? keyOf(raw) : null;
    if (!key) return orig!(input, init);
    const sig = init?.signal ?? null;
    const entry = inflight.get(key) ?? start(key, input, init, 0);
    const shared = entry.p.then((r) => r.clone());
    if (!sig) return shared;
    const aborted = () => sig.reason ?? new DOMException("The operation was aborted.", "AbortError");
    if (sig.aborted) return Promise.reject(aborted());
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => reject(aborted());
      sig.addEventListener("abort", onAbort, { once: true });
      shared.then(
        (r) => {
          sig.removeEventListener("abort", onAbort);
          resolve(r);
        },
        (e: unknown) => {
          sig.removeEventListener("abort", onAbort);
          reject(e);
        },
      );
    });
  }) as Fetch;
}
