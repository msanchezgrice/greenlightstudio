"use client";

export const ATTRIBUTION_STORAGE_KEY = "sm_attribution_v1";

export type AttributionTouch = {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  fbclid?: string;
  gclid?: string;
  msclkid?: string;
  twclid?: string;
  liFatId?: string;
  landingPath?: string;
  referrer?: string;
  capturedAt?: string;
};

export type AttributionEnvelope = {
  first?: AttributionTouch;
  last?: AttributionTouch;
};

function cleanText(value: string | null | undefined, max = 500) {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, max) : undefined;
}

function readEnvelope(): AttributionEnvelope | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(ATTRIBUTION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AttributionEnvelope;
  } catch {
    return null;
  }
}

function writeEnvelope(value: AttributionEnvelope) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
}

function hasSignal(input: AttributionTouch) {
  return Boolean(
    input.utmSource ||
      input.utmMedium ||
      input.utmCampaign ||
      input.utmContent ||
      input.utmTerm ||
      input.fbclid ||
      input.gclid ||
      input.msclkid ||
      input.twclid ||
      input.liFatId ||
      input.referrer,
  );
}

/**
 * Captures first-touch and last-touch UTM, click ID, landing path, and external referrer signals.
 */
export function captureAttributionFromLocation(): AttributionEnvelope | null {
  if (typeof window === "undefined") return null;

  const params = new URLSearchParams(window.location.search || "");
  const externalReferrer = (() => {
    const ref = cleanText(document.referrer, 500);
    if (!ref) return undefined;
    try {
      const refUrl = new URL(ref);
      if (refUrl.host === window.location.host) return undefined;
      return ref;
    } catch {
      return ref;
    }
  })();

  const current: AttributionTouch = {
    utmSource: cleanText(params.get("utm_source")),
    utmMedium: cleanText(params.get("utm_medium")),
    utmCampaign: cleanText(params.get("utm_campaign")),
    utmContent: cleanText(params.get("utm_content")),
    utmTerm: cleanText(params.get("utm_term")),
    fbclid: cleanText(params.get("fbclid"), 200),
    gclid: cleanText(params.get("gclid"), 200),
    msclkid: cleanText(params.get("msclkid"), 200),
    twclid: cleanText(params.get("twclid"), 200),
    liFatId: cleanText(params.get("li_fat_id"), 200),
    landingPath: cleanText(window.location.pathname, 300),
    referrer: externalReferrer,
    capturedAt: new Date().toISOString(),
  };

  if (!hasSignal(current)) {
    return readEnvelope();
  }

  const existing = readEnvelope() ?? {};
  const next: AttributionEnvelope = {
    first: existing.first ?? current,
    last: current,
  };

  writeEnvelope(next);
  return next;
}

export function readClientAttributionEnvelope(): AttributionEnvelope | null {
  return readEnvelope();
}

export function normalizePaidSource(attribution: AttributionEnvelope | null | undefined): string {
  const last = attribution?.last;
  const source = last?.utmSource?.toLowerCase() ?? "";
  if (source.includes("linkedin") || last?.liFatId) return "linkedin";
  if (source === "x" || source.includes("twitter") || last?.twclid) return "x";
  if (source === "fb" || source.includes("facebook") || source.includes("instagram") || source.includes("meta") || last?.fbclid) {
    return "facebook";
  }
  if (last?.gclid || source.includes("google")) return "google";
  if (last?.msclkid || source.includes("bing")) return "bing";
  return "unknown";
}
