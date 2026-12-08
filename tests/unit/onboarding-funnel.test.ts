import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  founderIntentAlertEmail,
  onboardingBriefEmail,
  sampleFounderBriefEmail,
} from "@/lib/email-templates";
import { formatResendFromAddress, isResendSandboxError } from "@/lib/integrations";

const mockUpsert = vi.fn();
const mockUpdateEq = vi.fn();
const mockMaybeSingle = vi.fn();
const mockEmailDeliveriesSingle = vi.fn();
const mockEmailDeliveriesUpdateSingle = vi.fn();

vi.mock("@/lib/supabase", () => ({
  createServiceSupabase: () => ({
    from: (table: string) => {
      if (table === "waitlist_signups") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: mockMaybeSingle,
            }),
          }),
          upsert: mockUpsert,
          update: () => ({
            eq: mockUpdateEq,
          }),
        };
      }
      if (table === "email_deliveries") {
        return {
          insert: () => ({ select: () => ({ single: mockEmailDeliveriesSingle }) }),
          update: () => ({
            eq: () => ({
              eq: () => ({ select: () => ({ single: mockEmailDeliveriesUpdateSingle }) }),
            }),
          }),
        };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) }) }),
      };
    },
  }),
}));

describe("Startup Machine funnel emails", () => {
  it("renders Startup Machine branded sample and onboarding brief emails with UTM links", () => {
    const sample = sampleFounderBriefEmail({ baseUrl: "https://startupmachine.ai" });
    expect(sample.subject).toContain("Sample Founder Brief");
    expect(sample.html).toContain("Startup Machine");
    expect(sample.html).not.toContain("Greenlight Studio");
    expect(sample.html).toContain("utm_campaign=sample_brief");

    const brief = onboardingBriefEmail({
      baseUrl: "https://startupmachine.ai",
      projectTitle: "PawSchedule",
      intentLabel: "Validate this idea",
      timelineLabel: "Validating this week",
      intakeMode: "idea",
      ideaSummary: "No-show protection for independent dog groomers.",
      recommendation: "Revise",
      confidence: 72,
      summary: "Strong niche pain point.",
      keyRisk: "Need tighter ICP.",
      topOpportunity: "SMS deposit reminders.",
      nextStep: "Interview 5 local groomers.",
      competitors: [{ name: "MoeGo", url: "https://moego.pet", snippet: "Grooming SaaS" }],
    });
    expect(brief.subject).toContain("PawSchedule");
    expect(brief.html).toContain("Validate this idea");
    expect(brief.html).toContain("MoeGo");
    expect(brief.html).toContain("utm_campaign=onboarding_brief");

    const alert = founderIntentAlertEmail({
      leadEmail: "founder@example.com",
      source: "onboarding_preview",
      intentLabel: "Validate this idea",
      timelineLabel: "Ready to build now",
      intakeMode: "idea",
      projectTitle: "PawSchedule",
      userEmailStatus: "queued_domain_verification",
    });
    expect(alert.subject).toContain("founder@example.com");
    expect(alert.html).toContain("queued_domain_verification");
  });

  it("normalizes Resend sender addresses and classifies sandbox restrictions", () => {
    expect(formatResendFromAddress("onboarding@resend.dev")).toBe("Startup Machine <onboarding@resend.dev>");
    expect(formatResendFromAddress("Startup Machine <briefs@startupmachine.ai>")).toBe(
      "Startup Machine <briefs@startupmachine.ai>",
    );
    expect(
      isResendSandboxError(
        "You can only send testing emails to your own email address (msanchezgrice@gmail.com).",
      ),
    ).toBe(true);
    expect(isResendSandboxError("Network timeout")).toBe(false);
  });
});

describe("POST /api/onboarding/brief", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    delete process.env.GEMINI_API_KEY;
    delete process.env.POSTHOG_PROJECT_API_KEY;
    delete process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns an intent-tailored deterministic brief when Gemini is not configured", async () => {
    const { POST } = await import("@/app/api/onboarding/brief/route");
    const req = new Request("https://startupmachine.ai/api/onboarding/brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        intake_mode: "idea",
        intent_goal: "validate_idea",
        idea_description: "Scheduling app for independent dog groomers with automatic no-show deposit protection.",
        target_demo: "Independent mobile dog groomers",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      ai_powered: boolean;
      brief: { signals: Array<{ label: string; value: string }>; nextStep: string };
    };
    expect(json.ok).toBe(true);
    expect(json.ai_powered).toBe(false);
    expect(json.brief.signals.find((s) => s.label === "Primary goal")?.value).toBe("Validate this idea");
    expect(json.brief.nextStep).toContain("5 target buyers");
  });
});

describe("POST /api/waitlist intent + Resend + PostHog pipeline", () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.resetModules();
    mockUpsert.mockReset().mockResolvedValue({ error: null });
    mockUpdateEq.mockReset().mockResolvedValue({ error: null });
    mockMaybeSingle.mockReset().mockResolvedValue({
      data: {
        metadata: {
          submissions: [{ recorded_at: "2026-12-07T00:00:00.000Z", source: "landing_sample_brief" }],
        },
      },
      error: null,
    });
    mockEmailDeliveriesSingle.mockReset().mockResolvedValue({
      data: {
        id: "deliv-1",
        project_id: null,
        user_id: null,
        clerk_user_id: null,
        delivery_kind: "funnel_lead",
        campaign_key: "onboarding_brief_delivery",
        recipient_email: "founder@example.com",
        subject: "Brief",
        provider: "resend",
        provider_message_id: "msg-1",
        status: "sent",
        email_source: "lifecycle_email",
        email_medium: "email",
        email_campaign: "onboarding_brief_delivery",
        cohort_source: "linkedin",
        cohort_medium: "social",
        cohort_campaign: "launch",
        cohort_paid_source: "linkedin",
      },
      error: null,
    });

    process.env = {
      ...originalEnv,
      RESEND_API_KEY: "re_test_key",
      RESEND_FROM_EMAIL: "onboarding@resend.dev",
      POSTHOG_PROJECT_API_KEY: "phc_test_key",
      NEXT_PUBLIC_APP_URL: "https://startupmachine.ai",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it("handles Resend sandbox restriction cleanly while syncing contact, notifying founder, and capturing PostHog intent", async () => {
    const fetchCalls: Array<{ url: string; method: string; body?: string }> = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      fetchCalls.push({ url, method, body });

      if (url.endsWith("/contact-properties?limit=100")) {
        return new Response(
          JSON.stringify({ data: [{ key: "site_id" }, { key: "intent_goal" }, { key: "signup_surface" }] }),
          { status: 200 },
        );
      }
      if (url.includes("/contacts/founder%40example.com")) {
        return new Response(JSON.stringify({ message: "Not found" }), { status: 404 });
      }
      if (url.endsWith("/contacts")) {
        return new Response(JSON.stringify({ id: "contact-123" }), { status: 201 });
      }
      if (url.includes("/segments/")) {
        return new Response(JSON.stringify({ id: "contact-123" }), { status: 201 });
      }
      if (url.endsWith("/emails")) {
        const parsed = body ? (JSON.parse(body) as { to?: string[] }) : {};
        if (parsed.to?.[0] === "founder@example.com") {
          return new Response(
            JSON.stringify({
              message: "You can only send testing emails to your own email address (msanchezgrice@gmail.com).",
            }),
            { status: 403 },
          );
        }
        return new Response(JSON.stringify({ id: "email-founder-1" }), { status: 200 });
      }
      if (url.endsWith("/capture/")) {
        return new Response(JSON.stringify({ status: 1 }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const { POST } = await import("@/app/api/waitlist/route");
    const req = new Request("https://startupmachine.ai/api/waitlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "founder@example.com",
        source: "onboarding_preview",
        intent_goal: "validate_idea",
        timeline: "this_week",
        analytics_distinct_id: "ph-anon-123",
        attribution: {
          last: { utmSource: "linkedin", utmMedium: "social", utmCampaign: "launch" },
        },
        metadata: {
          intake_mode: "idea",
          preview_title: "PawSchedule",
          recommendation: "Revise",
          confidence: 72,
          brief_summary: "Strong niche wedge.",
        },
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      email_status: string;
      contact_synced: boolean;
      founder_notified: boolean;
    };

    expect(json.ok).toBe(true);
    expect(json.email_status).toBe("queued_domain_verification");
    expect(json.contact_synced).toBe(true);
    expect(json.founder_notified).toBe(true);

    // Preserved previous submission history
    const upsertArg = mockUpsert.mock.calls[0]?.[0] as { metadata: { submissions_count: number } };
    expect(upsertArg.metadata.submissions_count).toBe(2);

    // Fired PostHog server events
    const posthogEvents = fetchCalls
      .filter((c) => c.url.endsWith("/capture/"))
      .map((c) => JSON.parse(c.body ?? "{}").event);
    expect(posthogEvents).toContain("lead_capture_completed");
    expect(posthogEvents).toContain("onboarding_intent_captured");
    expect(posthogEvents).toContain("lead_email_queued_domain_verification");
  });

  it("inserts email_deliveries rows and falls back to update on 23505 duplicate provider_message_id", async () => {
    mockEmailDeliveriesUpdateSingle.mockReset().mockResolvedValue({
      data: {
        id: "deliv-updated",
        project_id: null,
        user_id: null,
        clerk_user_id: null,
        delivery_kind: "funnel_lead",
        campaign_key: "sample_brief_delivery",
        recipient_email: "founder@example.com",
        subject: "Your Sample Founder Brief",
        provider: "resend",
        provider_message_id: "msg-dup-1",
        status: "sent",
        email_source: "lifecycle_email",
        email_medium: "email",
        email_campaign: "sample_brief_delivery",
        cohort_source: "direct",
        cohort_medium: "none",
        cohort_campaign: "sample",
        cohort_paid_source: "unknown",
      },
      error: null,
    });

    const { recordEmailDelivery } = await import("@/lib/email-delivery");

    const inserted = await recordEmailDelivery({
      tracking: { deliveryKind: "funnel_lead", campaignKey: "sample_brief_delivery" },
      recipientEmail: "Founder@Example.com ",
      subject: "Your Sample Founder Brief",
      provider: "resend",
      providerMessageId: "msg-fresh-1",
      status: "sent",
    });
    expect(inserted.id).toBe("deliv-1");

    mockEmailDeliveriesSingle.mockResolvedValueOnce({
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    });

    const updated = await recordEmailDelivery({
      tracking: { deliveryKind: "funnel_lead", campaignKey: "sample_brief_delivery" },
      recipientEmail: "founder@example.com",
      subject: "Your Sample Founder Brief",
      provider: "resend",
      providerMessageId: "msg-dup-1",
      status: "sent",
    });
    expect(updated.id).toBe("deliv-updated");
    expect(mockEmailDeliveriesUpdateSingle).toHaveBeenCalledTimes(1);
  });
});
