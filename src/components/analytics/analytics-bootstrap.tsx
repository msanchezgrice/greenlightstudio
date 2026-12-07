"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { captureAttributionFromLocation } from "@/lib/analytics/attribution";
import { isDoNotTrackEnabled } from "@/lib/client-analytics";

export function AnalyticsBootstrap() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryString = searchParams.toString();

  useEffect(() => {
    if (isDoNotTrackEnabled()) return;
    captureAttributionFromLocation();
  }, [pathname, queryString]);

  return null;
}
