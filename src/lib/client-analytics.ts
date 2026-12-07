"use client";

import { track } from "@vercel/analytics";
import posthog from "posthog-js";
import {
  captureAttributionFromLocation,
  normalizePaidSource,
  readClientAttributionEnvelope,
} from "@/lib/analytics/attribution";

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

export function isDoNotTrackEnabled(): boolean {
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

function readAttributionProps(): Record<string, string> {
  if (typeof window === "undefined") return {};
  captureAttributionFromLocation();
  const envelope = readClientAttributionEnvelope();
  if (!envelope) return {};

  const out: Record<string, string> = {};
  if (envelope.last?.utmSource) out.utm_source = envelope.last.utmSource;
  if (envelope.last?.utmMedium) out.utm_medium = envelope.last.utmMedium;
  if (envelope.last?.utmCampaign) out.utm_campaign = envelope.last.utmCampaign;
  if (envelope.first?.utmSource) out.first_utm_source = envelope.first.utmSource;
  if (envelope.first?.utmMedium) out.first_utm_medium = envelope.first.utmMedium;
  if (envelope.first?.utmCampaign) out.first_utm_campaign = envelope.first.utmCampaign;
  const paidSource = normalizePaidSource(envelope);
  if (paidSource !== "unknown") out.paid_source = paidSource;
  return out;
}

export function getClientDistinctId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const ph = posthog as typeof posthog & {
      __loaded?: boolean;
      get_distinct_id?: () => string;
    };
    if (ph.__loaded && typeof ph.get_distinct_id === "function") {
      const id = ph.get_distinct_id()?.trim();
      if (id) return id.slice(0, 200);
    }
  } catch {
    // Ignore analytics lookup failures.
  }
  return null;
}

/**
 * Returns browser analytics & attribution context to attach to lead capture API requests.
 */
export function buildAnalyticsRequestContext() {
  if (typeof window === "undefined") {
    return {
      analytics_distinct_id: null,
      attribution: null,
      page_url: null,
      path: null,
      referrer: null,
    };
  }
  captureAttributionFromLocation();
  return {
    analytics_distinct_id: isDoNotTrackEnabled() ? null : getClientDistinctId(),
    attribution: isDoNotTrackEnabled() ? null : readClientAttributionEnvelope(),
    page_url: window.location.href,
    path: window.location.pathname,
    referrer: document.referrer || null,
  };
}

export function trackClientEvent(eventName: string, eventProps?: ClientEventProps): void {
  const attributionProps = readAttributionProps();
  const merged =
    Object.keys(attributionProps).length > 0
      ? { ...attributionProps, ...(eventProps ?? {}) }
      : eventProps;
  const cleanProps = sanitizeProps(merged);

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
      if (eventName === "lead_capture_succeeded") {
        gtag("event", "generate_lead", {
          currency: "USD",
          value: 0,
          ...(cleanProps ?? {}),
        });
      }
    }
  } catch {
    // Telemetry should never interrupt UI flows.
  }

  try {
    const fbq = (window as Window & { fbq?: (...args: unknown[]) => void }).fbq;
    if (typeof fbq === "function" && eventName === "lead_capture_succeeded") {
      fbq("track", "Lead", cleanProps ?? {});
    }
  } catch {
    // Telemetry should never interrupt UI flows.
  }
}
