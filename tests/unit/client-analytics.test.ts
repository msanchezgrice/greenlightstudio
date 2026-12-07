// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const vercelTrackMock = vi.fn();
const posthogCaptureMock = vi.fn();
const posthogState = { __loaded: true, capture: posthogCaptureMock };

vi.mock("@vercel/analytics", () => ({
  track: vercelTrackMock,
}));

vi.mock("posthog-js", () => ({
  default: posthogState,
}));

describe("trackClientEvent", () => {
  beforeEach(() => {
    vercelTrackMock.mockReset();
    posthogCaptureMock.mockReset();
    posthogState.__loaded = true;
    Object.defineProperty(window.navigator, "doNotTrack", { value: "0", configurable: true });
    (window as Window & { doNotTrack?: string }).doNotTrack = undefined;
    (window as Window & { gtag?: (...args: unknown[]) => void }).gtag = vi.fn();
  });

  it("forwards sanitized funnel events to Vercel Analytics, PostHog, and GA4", async () => {
    const { trackClientEvent } = await import("@/lib/client-analytics");
    trackClientEvent("onboarding_preview_requested", {
      intake_mode: "domain",
      has_domain: true,
      count: 2,
      ignored_null: null,
      ignored_undef: undefined,
    });

    const expectedProps = { intake_mode: "domain", has_domain: true, count: 2 };
    expect(vercelTrackMock).toHaveBeenCalledWith("onboarding_preview_requested", expectedProps);
    expect(posthogCaptureMock).toHaveBeenCalledWith("onboarding_preview_requested", expectedProps);
    expect((window as Window & { gtag?: (...args: unknown[]) => void }).gtag).toHaveBeenCalledWith(
      "event",
      "onboarding_preview_requested",
      expectedProps,
    );
  });

  it("skips PostHog and GA4 when Do Not Track is enabled", async () => {
    Object.defineProperty(window.navigator, "doNotTrack", { value: "1", configurable: true });
    const { trackClientEvent } = await import("@/lib/client-analytics");

    trackClientEvent("lead_capture_succeeded", { source: "landing_sample_brief" });

    expect(vercelTrackMock).toHaveBeenCalledTimes(1);
    expect(posthogCaptureMock).not.toHaveBeenCalled();
    expect((window as Window & { gtag?: (...args: unknown[]) => void }).gtag).not.toHaveBeenCalled();
  });

  it("skips PostHog capture cleanly when posthog is not initialized", async () => {
    posthogState.__loaded = false;
    const { trackClientEvent } = await import("@/lib/client-analytics");

    trackClientEvent("landing_hero_cta_clicked", { placement: "hero" });

    expect(posthogCaptureMock).not.toHaveBeenCalled();
    expect((window as Window & { gtag?: (...args: unknown[]) => void }).gtag).toHaveBeenCalledTimes(1);
  });
});
