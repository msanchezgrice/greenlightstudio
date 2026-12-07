"use client";

import { track } from "@vercel/analytics";
import posthog from "posthog-js";

export type ClientEventProps = Record<string, string | number | boolean | null | undefined>;

function sanitizeProps(
  props?: ClientEventProps,
): Record<string, string | number | boolean> | undefined {
  if (!props) return undefined;
  const sanitized: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      sanitized[key] = value;
    }
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function isDoNotTrackEnabled(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { msDoNotTrack?: string };
  const win = window as Window & { doNotTrack?: string };
  return (
    nav?.doNotTrack === "1" ||
    nav?.doNotTrack === "yes" ||
    nav?.msDoNotTrack === "1" ||
    win?.doNotTrack === "1"
  );
}

export function trackClientEvent(eventName: string, eventProps?: ClientEventProps): void {
  const cleanProps = sanitizeProps(eventProps);

  try {
    track(eventName, cleanProps);
  } catch {
    // Telemetry should never interrupt UI flows.
  }

  if (typeof window === "undefined" || isDoNotTrackEnabled()) {
    return;
  }

  try {
    const ph = posthog as typeof posthog & { __loaded?: boolean };
    if (typeof ph?.capture === "function" && ph.__loaded) {
      ph.capture(eventName, cleanProps);
    }
  } catch {
    // Telemetry should never interrupt UI flows.
  }

  try {
    const gtag = (window as Window & { gtag?: (...args: unknown[]) => void }).gtag;
    if (typeof gtag === "function") {
      gtag("event", eventName, cleanProps ?? {});
    }
  } catch {
    // Telemetry should never interrupt UI flows.
  }
}
