"use client";

import { Loading } from "@/components/Loading";
import type { ReactNode } from "react";
import { QuarterPanel } from "@/components/QuarterPanel";
import type { ExpandQuarterData } from "@/lib/use-expand-quarters";

type Props = {
  data: ExpandQuarterData;
  price?: number | null;
  compact?: boolean;
  headExtra?: ReactNode;
  richQoq?: boolean;
};

export function ExpandQuarters({
  data,
  price,
  compact = false,
  headExtra,
  richQoq = false,
}: Props) {
  const { panel, yoy, loading, error } = data;

  if (loading) {
    return <Loading label="Loading quarterly" variant="inline" />;
  }
  if (error) {
    return <p className="q-empty">{error}</p>;
  }
  if (!panel?.labels?.length) {
    return <p className="q-empty">No quarterly data available.</p>;
  }

  return (
    <div className="about-quarters">
      <QuarterPanel
        panel={panel}
        yoy={yoy}
        price={price}
        compact={compact}
        headExtra={headExtra}
        richQoq={richQoq}
      />
    </div>
  );
}
