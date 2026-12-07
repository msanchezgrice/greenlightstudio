import { NextResponse } from "next/server";
import { z } from "zod";
import { capturePosthogServerEvent } from "@/lib/analytics/posthog-server";
import {
  founderIntentAlertEmail,
  onboardingBriefEmail,
  sampleFounderBriefEmail,
} from "@/lib/email-templates";
import { isResendSandboxError, sendResendEmail } from "@/lib/integrations";
import { getIntentLabel, getTimelineLabel } from "@/lib/onboarding-intent";
import { syncResendContact } from "@/lib/resend-contacts";
import { withRetry } from "@/lib/retry";
import { createServiceSupabase } from "@/lib/supabase";
import { parsePhasePacket, type Phase1Packet } from "@/types/phase-packets";

export const runtime = "nodejs";
export const maxDuration = 30;

const bodySchema = z.object({
  project_id: z.string().uuid().optional().nullable(),
  email: z.string().email().max(254),
  source: z.string().min(1).max(64).optional(),
  intent_goal: z.string().trim().max(64).optional().nullable(),
  timeline: z.string().trim().max(64).optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional().nullable(),
  analytics_distinct_id: z.string().trim().max(200).optional().nullable(),
  attribution: z.record(z.string(), z.unknown()).optional().nullable(),
  page_url: z.string().trim().max(2000).optional().nullable(),
  path: z.string().trim().max(500).optional().nullable(),
  referrer: z.string().trim().max(2000).optional().nullable(),
});

function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

function normalizeMetadata(value: Record<string, unknown> | undefined | null) {
  if (!value) return {};
  return Object.fromEntries(Object.entries(value).slice(0, 30));
}

function asRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asText(value: unknown, max = 500) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, max) : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function parseDayOffset(day: string) {
  const match = day.match(/(\d+)/);
  return match ? Number(match[1]) : 0;
}

function getAppBaseUrl() {
  if (process.env.NEXT_PUBLIC_APP_URL) return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  if (process.env.APP_BASE_URL) return process.env.APP_BASE_URL.replace(/\/$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return "https://startupmachine.ai";
}

function extractHost(url: string | null) {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

function normalizePaidSourceServer(attributionLast: Record<string, unknown> | null): string {
  const src = asText(attributionLast?.utmSource ?? attributionLast?.utm_source, 120)?.toLowerCase() ?? "";
  if (src.includes("linkedin") || attributionLast?.liFatId) return "linkedin";
  if (src === "x" || src.includes("twitter") || attributionLast?.twclid) return "x";
  if (src === "fb" || src.includes("facebook") || src.includes("instagram") || src.includes("meta") || attributionLast?.fbclid) {
    return "facebook";
  }
  if (attributionLast?.gclid || src.includes("google")) return "google";
  if (attributionLast?.msclkid || src.includes("bing")) return "bing";
  return "unknown";
}

function renderDripEmailHtml(input: { projectName: string; subject: string; goal: string; primary: string }) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"/></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f8fafc;color:#1e293b;">
<div style="max-width:560px;margin:0 auto;padding:40px 24px;">
<div style="background:#fff;border-radius:12px;padding:32px;border:1px solid #e2e8f0;">
<div style="font-size:13px;font-weight:600;color:${escapeHtml(input.primary)};text-transform:uppercase;letter-spacing:0.05em;margin-bottom:12px;">${escapeHtml(input.projectName)}</div>
<h1 style="font-size:22px;margin:0 0 16px;color:#0f172a;">${escapeHtml(input.subject)}</h1>
<p style="font-size:15px;line-height:1.6;color:#475569;margin:0 0 24px;">${escapeHtml(input.goal)}</p>
<p style="font-size:13px;color:#94a3b8;margin:0;">You received this because you signed up for the ${escapeHtml(input.projectName)} waitlist.</p>
</div>
</div>
</body></html>`;
}

async function queueWaitlistDripEmails(projectId: string, email: string) {
  const db = createServiceSupabase();

  const { data: project } = await db
    .from("projects")
    .select("name")
    .eq("id", projectId)
    .single();
  if (!project) return;

  const { data: packetRow } = await db
    .from("phase_packets")
    .select("packet")
    .eq("project_id", projectId)
    .eq("phase", 1)
    .maybeSingle();
  if (!packetRow) return;

  let packet: Phase1Packet;
  try {
    packet = parsePhasePacket(1, packetRow.packet) as Phase1Packet;
  } catch {
    return;
  }

  const primary = packet.brand_kit.color_palette[0] ?? "#6EE7B7";
  const now = Date.now();

  const rows = packet.email_sequence.emails.map((entry) => {
    const dayOffset = parseDayOffset(entry.day);
    return {
      project_id: projectId,
      to_email: email,
      subject: entry.subject,
      html_body: renderDripEmailHtml({
        projectName: project.name as string,
        subject: entry.subject,
        goal: entry.goal,
        primary,
      }),
      scheduled_for: new Date(now + dayOffset * 86400000).toISOString(),
      status: "queued",
    };
  });

  if (rows.length > 0) {
    await db.from("email_jobs").insert(rows);
  }
}

export async function POST(req: Request) {
  try {
    const body = bodySchema.parse(await req.json());
    const email = normalizeEmail(body.email);
    const source = body.source?.trim() || "landing_page";
    const projectId = body.project_id ?? null;
    const metadata = normalizeMetadata(body.metadata);
    const attribution = asRecord(body.attribution);
    const attributionFirst = asRecord(attribution?.first);
    const attributionLast = asRecord(attribution?.last);
    const analyticsDistinctId = body.analytics_distinct_id?.trim() || email;
    const recordedAt = new Date().toISOString();

    const intentGoal =
      asText(body.intent_goal, 64) ??
      asText(metadata.intent_goal, 64) ??
      (source === "landing_sample_brief" ? "sample_brief" : null);
    const timeline = asText(body.timeline, 64) ?? asText(metadata.timeline, 64);
    const intakeMode = asText(metadata.intake_mode, 32);
    const targetDomain = asText(metadata.domain, 255);
    const repoUrl = asText(metadata.repo_url, 500);
    const ideaSummary = asText(metadata.idea_description, 500) ?? asText(metadata.app_description, 500);
    const targetDemo = asText(metadata.target_demo, 300);
    const previewTitle = asText(metadata.preview_title, 120);
    const recommendation = asText(metadata.recommendation, 40);
    const confidence = asNumber(metadata.confidence);

    const db = createServiceSupabase();

    // Preserve prior submissions & first-touch attribution when the same email submits again.
    const { data: existingRow } = await withRetry(() =>
      db.from("waitlist_signups").select("metadata").eq("email", email).maybeSingle(),
    );
    const existingMeta = asRecord(existingRow?.metadata) ?? {};
    const existingSubmissions = Array.isArray(existingMeta.submissions)
      ? (existingMeta.submissions as unknown[])
      : [];

    const submissionRecord = {
      recorded_at: recordedAt,
      source,
      intent_goal: intentGoal,
      timeline,
      intake_mode: intakeMode,
      domain: targetDomain,
      repo_url: repoUrl,
      idea_summary: ideaSummary,
      target_demo: targetDemo,
      preview_title: previewTitle,
      recommendation,
      confidence,
      page_url: body.page_url ?? null,
      path: body.path ?? null,
    };

    const nextSubmissions = [submissionRecord, ...existingSubmissions].slice(0, 10);

    const mergedMetadata: Record<string, unknown> = {
      ...existingMeta,
      ...metadata,
      project_id: projectId,
      ip: req.headers.get("x-forwarded-for"),
      user_agent: req.headers.get("user-agent"),
      referer: req.headers.get("referer"),
      analytics_distinct_id: analyticsDistinctId,
      attribution: attribution ?? existingMeta.attribution ?? null,
      page_url: body.page_url ?? existingMeta.page_url ?? null,
      path: body.path ?? existingMeta.path ?? null,
      referrer: body.referrer ?? existingMeta.referrer ?? null,
      intent_goal: intentGoal,
      timeline,
      intake_mode: intakeMode,
      latest_intent: submissionRecord,
      submissions: nextSubmissions,
      submissions_count: nextSubmissions.length,
      last_captured_at: recordedAt,
    };

    const { error: upsertError } = await withRetry(() =>
      db.from("waitlist_signups").upsert(
        {
          email,
          source,
          metadata: mergedMetadata,
        },
        { onConflict: "email" },
      ),
    );

    if (upsertError) {
      return NextResponse.json({ error: upsertError.message }, { status: 400 });
    }

    if (projectId) {
      await queueWaitlistDripEmails(projectId, email).catch(() => {});
      return NextResponse.json({
        ok: true,
        email_status: "queued_project_drip",
        contact_synced: false,
        founder_notified: false,
      });
    }

    const baseUrl = getAppBaseUrl();
    const utmSource = asText(attributionLast?.utmSource ?? attributionLast?.utm_source, 200);
    const utmMedium = asText(attributionLast?.utmMedium ?? attributionLast?.utm_medium, 200);
    const utmCampaign = asText(attributionLast?.utmCampaign ?? attributionLast?.utm_campaign, 200);
    const utmContent = asText(attributionLast?.utmContent ?? attributionLast?.utm_content, 200);
    const utmTerm = asText(attributionLast?.utmTerm ?? attributionLast?.utm_term, 200);
    const firstUtmSource = asText(attributionFirst?.utmSource ?? attributionFirst?.utm_source, 200);
    const firstUtmMedium = asText(attributionFirst?.utmMedium ?? attributionFirst?.utm_medium, 200);
    const firstUtmCampaign = asText(attributionFirst?.utmCampaign ?? attributionFirst?.utm_campaign, 200);
    const paidSource = normalizePaidSourceServer(attributionLast);

    const pageUrl = body.page_url ?? `${baseUrl}${body.path || "/"}`;
    const referrerUrl = body.referrer ?? asText(attributionLast?.referrer, 500);
    const referrerHost = extractHost(referrerUrl);

    // Build user-facing Resend email
    const isOnboardingBrief = Boolean(
      source.startsWith("onboarding") || previewTitle || recommendation || ideaSummary || targetDomain || repoUrl,
    );

    const competitorsRaw = Array.isArray(metadata.competitors) ? metadata.competitors : [];
    const competitors = competitorsRaw
      .map((entry) => {
        const rec = asRecord(entry);
        const name = asText(rec?.name, 100);
        if (!name) return null;
        return {
          name,
          url: asText(rec?.url, 300) ?? undefined,
          snippet: asText(rec?.snippet, 220) ?? undefined,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    const userEmailPayload = isOnboardingBrief
      ? onboardingBriefEmail({
          baseUrl,
          projectTitle: previewTitle || targetDomain || ideaSummary?.slice(0, 60) || "Your Startup Concept",
          intentLabel: getIntentLabel(intentGoal),
          timelineLabel: getTimelineLabel(timeline),
          intakeMode: intakeMode || "idea",
          ideaSummary,
          domain: targetDomain,
          repoUrl,
          targetDemo,
          recommendation: recommendation || "Revise",
          confidence: confidence ?? 65,
          summary:
            asText(metadata.brief_summary, 500) ||
            "We captured your founder intake and generated an initial decision preview.",
          keyRisk:
            asText(metadata.key_risk, 400) ||
            "Clarify the narrowest target customer and urgent workflow before expanding scope.",
          topOpportunity:
            asText(metadata.top_opportunity, 400) ||
            "Use this baseline brief to validate demand directly with early target customers.",
          nextStep:
            asText(metadata.next_step, 400) ||
            "Review your key risk and test the promise with 5 target buyers.",
          competitors,
        })
      : sampleFounderBriefEmail({ baseUrl });

    const campaignKey = isOnboardingBrief ? "onboarding_brief_delivery" : "sample_brief_delivery";

    const trackingBase = {
      deliveryKind: "funnel_lead",
      campaignKey,
      cohortSource: utmSource ?? "direct",
      cohortMedium: utmMedium ?? "none",
      cohortCampaign: utmCampaign ?? source,
      cohortPaidSource: paidSource,
      payload: {
        analytics_distinct_id: analyticsDistinctId,
        source,
        intent_goal: intentGoal,
        timeline,
        intake_mode: intakeMode,
      },
    };

    const founderAlertRecipient =
      process.env.RESEND_FOUNDER_ALERT_EMAIL?.trim().toLowerCase() || "msanchezgrice@gmail.com";

    // Execute Resend contact sync, user brief email, and PostHog capture concurrently within the request.
    const [contactResult, userEmailResult] = await Promise.all([
      syncResendContact({
        email,
        properties: {
          site_id: "startupmachine.ai",
          site_name: "Startup Machine",
          site_domain: "startupmachine.ai",
          signup_surface: source,
          source_url: pageUrl,
          source_host: extractHost(pageUrl) ?? "startupmachine.ai",
          source_path: body.path ?? "/",
          source_bucket: referrerHost ?? utmSource ?? "direct",
          source_url_strategy: "canonical_app_url",
          referrer_url: referrerUrl,
          referrer_domain: referrerHost,
          utm_source: utmSource,
          utm_medium: utmMedium,
          utm_campaign: utmCampaign,
          utm_content: utmContent,
          utm_term: utmTerm,
          intent_goal: intentGoal,
          intake_mode: intakeMode,
          preview_recommendation: recommendation,
          target_domain: targetDomain,
          analytics_distinct_id: analyticsDistinctId,
        },
      })
        .then((res) => ({ ok: true as const, res }))
        .catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : "Contact sync failed" })),

      process.env.RESEND_API_KEY
        ? sendResendEmail({
            to: email,
            subject: userEmailPayload.subject,
            html: userEmailPayload.html,
            tracking: trackingBase,
          })
            .then((res) => ({ ok: true as const, res }))
            .catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : "Email send failed" }))
        : Promise.resolve({ ok: false as const, error: "RESEND_API_KEY_MISSING" }),
    ]);

    let emailStatus: "sent" | "queued_domain_verification" | "failed" | "skipped" = "skipped";
    let emailMessageId: string | null = null;
    let emailError: string | null = null;

    if (userEmailResult.ok) {
      emailStatus = "sent";
      emailMessageId = userEmailResult.res.id;
    } else if (userEmailResult.error === "RESEND_API_KEY_MISSING") {
      emailStatus = "skipped";
      emailError = userEmailResult.error;
    } else if (isResendSandboxError(userEmailResult.error)) {
      emailStatus = "queued_domain_verification";
      emailError = userEmailResult.error;
    } else {
      emailStatus = "failed";
      emailError = userEmailResult.error;
    }

    // Notify founder inbox via Resend (always permitted in Resend sandbox/verified mode, unless self-test already sent to founder).
    let founderNotified = false;
    if (process.env.RESEND_API_KEY && email !== founderAlertRecipient) {
      const alertEmail = founderIntentAlertEmail({
        leadEmail: email,
        source,
        intentLabel: getIntentLabel(intentGoal),
        timelineLabel: getTimelineLabel(timeline),
        intakeMode,
        projectTitle: previewTitle,
        ideaSummary,
        domain: targetDomain,
        repoUrl,
        targetDemo,
        recommendation,
        confidence,
        utmSource,
        utmCampaign,
        referrer: referrerUrl,
        userEmailStatus: emailStatus,
      });

      const founderRes = await sendResendEmail({
        to: founderAlertRecipient,
        subject: alertEmail.subject,
        html: alertEmail.html,
        replyTo: email,
        tracking: {
          ...trackingBase,
          deliveryKind: "founder_intent_alert",
          campaignKey: "founder_intent_alert",
        },
      }).catch(() => null);
      founderNotified = Boolean(founderRes?.id);
    }

    const commonEventProps = {
      source,
      intent_goal: intentGoal,
      timeline,
      intake_mode: intakeMode,
      recommendation,
      confidence,
      has_domain: Boolean(targetDomain),
      has_repo: Boolean(repoUrl),
      email_domain: email.split("@")[1] ?? null,
      email_status: emailStatus,
      contact_synced: contactResult.ok,
      founder_notified: founderNotified,
      page_url: pageUrl,
      path: body.path ?? null,
      referrer: referrerUrl,
      utm_source: utmSource,
      utm_medium: utmMedium,
      utm_campaign: utmCampaign,
      paid_source: paidSource,
      first_utm_source: firstUtmSource,
      first_utm_medium: firstUtmMedium,
      first_utm_campaign: firstUtmCampaign,
    };

    const telemetryPromises = [
      capturePosthogServerEvent({
        event: "lead_capture_completed",
        distinctId: analyticsDistinctId,
        properties: commonEventProps,
      }).catch(() => {}),
    ];

    if (intentGoal || intakeMode) {
      telemetryPromises.push(
        capturePosthogServerEvent({
          event: "onboarding_intent_captured",
          distinctId: analyticsDistinctId,
          properties: commonEventProps,
        }).catch(() => {}),
      );
    }

    if (emailStatus === "queued_domain_verification") {
      telemetryPromises.push(
        capturePosthogServerEvent({
          event: "lead_email_queued_domain_verification",
          distinctId: analyticsDistinctId,
          properties: {
            source,
            intent_goal: intentGoal,
            email_domain: email.split("@")[1] ?? null,
          },
        }).catch(() => {}),
      );
    }

    await Promise.all([
      ...telemetryPromises,
      withRetry(() =>
        db
          .from("waitlist_signups")
          .update({
            metadata: {
              ...mergedMetadata,
              resend_contact_id: contactResult.ok ? contactResult.res.id : null,
              resend_segment_id: contactResult.ok ? contactResult.res.segmentId : null,
              resend_contact_error: contactResult.ok ? null : contactResult.error,
              resend_contact_synced_at: contactResult.ok ? recordedAt : null,
              email_status: emailStatus,
              email_message_id: emailMessageId,
              email_error: emailError,
              founder_notified: founderNotified,
            },
          })
          .eq("email", email),
      ).catch(() => {}),
    ]);

    return NextResponse.json({
      ok: true,
      email_status: emailStatus,
      email_message_id: emailMessageId,
      contact_synced: contactResult.ok,
      founder_notified: founderNotified,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: error.issues[0]?.message ?? "Invalid waitlist payload." },
        { status: 400 },
      );
    }

    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to submit waitlist request." },
      { status: 500 },
    );
  }
}
