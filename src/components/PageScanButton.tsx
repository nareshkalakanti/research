"use client";

import { useState } from "react";

/**
 * On-page Scan: clear server list caches (same as top-bar Refresh), then reload this panel.
 * Signal keeps its own Scan bar — do not use this there.
 */
export function PageScanButton({
  busy,
  onStart,
  onScanned,
  title = "Rebuild this page from saved prices (clears the screen cache)",
}: {
  busy?: boolean;
  /** Called on click, before the cache clear — lets the panel show progress right away. */
  onStart?: () => void;
  onScanned: () => void | Promise<void>;
  title?: string;
}) {
  // Covers the cache-clear request, before the panel's own `busy` turns on.
  const [pending, setPending] = useState(false);
  const running = busy || pending;
  return (
    <button
      type="button"
      className="vx-btn vx-btn--scan"
      disabled={running}
      title={title}
      onClick={async () => {
        setPending(true);
        onStart?.();
        try {
          await fetch("/api/refresh", { method: "POST" });
        } catch {
          /* still reload */
        }
        try {
          await onScanned();
        } finally {
          setPending(false);
        }
      }}
    >
      {running ? "Scanning…" : "Scan"}
    </button>
  );
}
