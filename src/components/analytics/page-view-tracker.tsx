"use client";

import { useEffect, useRef } from "react";
import { trackClientEvent, type ClientEventProps } from "@/lib/client-analytics";

export function PageViewTracker({
  eventName,
  eventProps,
}: {
  eventName: string;
  eventProps?: ClientEventProps;
}) {
  const firedRef = useRef(false);

  useEffect(() => {
    if (firedRef.current) return;
    firedRef.current = true;
    trackClientEvent(eventName, eventProps);
  }, [eventName, eventProps]);

  return null;
}
