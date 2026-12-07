import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { capturePosthogServerEvent } from "@/lib/analytics/posthog-server";
import { createServiceSupabase } from "@/lib/supabase";
import { getEmailDeliveryByProviderMessageId, recordEmailEvent } from "@/lib/email-delivery";
import { recordProjectEvent } from "@/lib/project-events";

export const runtime = "nodejs";

const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

type LifecycleEmailEventType =
  | "delivered"
  | "opened"
  | "clicked"
  | "bounced"
  | "complained"
  | "unsubscribed";

function cleanText(value: string | null | undefined, max = 500) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, max) : null;
}

function objectRecord(input: unknown) {
  return input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null;
}

function normalizeWebhookEventType(raw: string | null | undefined): LifecycleEmailEventType | null {
  switch ((raw ?? "").toLowerCase()) {
    case "email.delivered":
      return "delivered";
    case "email.opened":
      return "opened";
    case "email.clicked":
      return "clicked";
    case "email.bounced":
      return "bounced";
    case "email.complained":
      return "complained";
    case "email.unsubscribed":
      return "unsubscribed";
    default:
      return null;
  }
}

function posthogEventName(eventType: LifecycleEmailEventType) {
  switch (eventType) {
    case "delivered":
      return "email_delivered";
    case "opened":
      return "email_opened";
    case "clicked":
      return "email_clicked";
    case "bounced":
      return "email_bounced";
    case "complained":
      return "email_complained";
    case "unsubscribed":
      return "email_unsubscribed";
  }
}

function decodeWebhookSecret(secret: string) {
  const normalized = secret.replace(/^whsec_/, "");
  return Buffer.from(normalized, "base64");
}

function safeCompareSignature(expected: string, candidate: string) {
  const expectedBuffer = Buffer.from(expected);
  const candidateBuffer = Buffer.from(candidate);
  if (expectedBuffer.length !== candidateBuffer.length) return false;
  return timingSafeEqual(expectedBuffer, candidateBuffer);
}

function verifyResendWebhookSignature(req: Request, payload: string, secret: string) {
  const messageId =
    cleanText(req.headers.get("svix-id")) ||
    cleanText(req.headers.get("webhook-id"));
  const timestampValue =
    cleanText(req.headers.get("svix-timestamp")) ||
    cleanText(req.headers.get("webhook-timestamp"));
  const signatureHeader =
    cleanText(req.headers.get("svix-signature")) ||
    cleanText(req.headers.get("webhook-signature"));

  if (!messageId || !timestampValue || !signatureHeader) {
    throw new Error("WEBHOOK_HEADERS_MISSING");
  }

  const timestamp = Number.parseInt(timestampValue, 10);
  if (!Number.isFinite(timestamp)) {
    throw new Error("WEBHOOK_TIMESTAMP_INVALID");
  }

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > WEBHOOK_TOLERANCE_SECONDS) {
    throw new Error("WEBHOOK_TIMESTAMP_OUT_OF_RANGE");
  }

  const computedSignature = createHmac("sha256", decodeWebhookSecret(secret))
    .update(`${messageId}.${timestamp}.${payload}`)
    .digest("base64");

  const signatures = signatureHeader
    .split(/\s+/)
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry && entry !== "v1");

  const valid = signatures.some((entry) => safeCompareSignature(computedSignature, entry));
  if (!valid) {
    throw new Error("WEBHOOK_SIGNATURE_INVALID");
  }

  return messageId;
}

function normalizeTimestamp(input: unknown) {
  const value = cleanText(typeof input === "string" ? input : null, 120);
  if (!value) return new Date().toISOString();
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return new Date().toISOString();
  return parsed.toISOString();
}

function extractProviderMessageId(data: Record<string, unknown> | null) {
  return cleanText(
    typeof data?.email_id === "string"
      ? data.email_id
      : typeof data?.id === "string"
        ? data.id
        : null,
    200,
  );
}

function extractClickUrl(data: Record<string, unknown> | null) {
  const click = objectRecord(data?.click);
  const link = objectRecord(data?.link);
  return (
    cleanText(typeof click?.url === "string" ? click.url : null, 2000) ||
    cleanText(typeof link?.url === "string" ? link.url : null, 2000) ||
    cleanText(typeof data?.url === "string" ? data.url : null, 2000) ||
    cleanText(typeof data?.link === "string" ? data.link : null, 2000)
  );
}

function readEmailClickTracking(linkUrl: string | null) {
  if (!linkUrl) {
    return {
      linkHost: null,
      linkPath: null,
      utmSource: null,
      utmMedium: null,
      utmCampaign: null,
      utmContent: null,
      emailDeliveryId: null,
    };
  }

  try {
    const parsed = new URL(linkUrl);
    return {
      linkHost: cleanText(parsed.host, 255),
      linkPath: cleanText(parsed.pathname, 500),
      utmSource: cleanText(parsed.searchParams.get("utm_source"), 200),
      utmMedium: cleanText(parsed.searchParams.get("utm_medium"), 200),
      utmCampaign: cleanText(parsed.searchParams.get("utm_campaign"), 200),
      utmContent: cleanText(parsed.searchParams.get("utm_content"), 200),
      emailDeliveryId: cleanText(parsed.searchParams.get("email_delivery_id"), 100),
    };
  } catch {
    return {
      linkHost: null,
      linkPath: null,
      utmSource: null,
      utmMedium: null,
      utmCampaign: null,
      utmContent: null,
      emailDeliveryId: null,
    };
  }
}

export async function POST(req: Request) {
  try {
    const rawSecret = process.env.RESEND_WEBHOOK_SECRET;
    const secret = cleanText(
      rawSecret?.replace(/\\r/g, "").replace(/\\n/g, "").replace(/\r/g, "").replace(/\n/g, "") ?? null,
      500,
    );
    if (!secret) {
      return NextResponse.json({ error: "RESEND_WEBHOOK_SECRET_MISSING" }, { status: 503 });
    }

    const rawBody = await req.text();
    let providerEventId = "";
    try {
      providerEventId = verifyResendWebhookSignature(req, rawBody, secret);
    } catch (error) {
      return NextResponse.json(
        {
          error: "WEBHOOK_SIGNATURE_INVALID",
          reason: error instanceof Error ? error.message : "UNKNOWN",
        },
        { status: 400 },
      );
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
    }

    const envelope = objectRecord(parsedBody);
    const eventType = normalizeWebhookEventType(cleanText(typeof envelope?.type === "string" ? envelope.type : null));
    if (!eventType) {
      return NextResponse.json({ received: true, ignored: true, reason: "UNSUPPORTED_EVENT" });
    }

    const data = objectRecord(envelope?.data);
    const providerMessageId = extractProviderMessageId(data);
    if (!providerMessageId) {
      return NextResponse.json({ received: true, ignored: true, reason: "MISSING_PROVIDER_MESSAGE_ID" });
    }

    const delivery = await getEmailDeliveryByProviderMessageId("resend", providerMessageId);
    if (!delivery) {
      return NextResponse.json({ received: true, ignored: true, reason: "DELIVERY_NOT_FOUND" });
    }

    const eventAt = normalizeTimestamp(
      typeof data?.created_at === "string"
        ? data.created_at
        : typeof envelope?.created_at === "string"
          ? envelope.created_at
          : null,
    );
    const linkUrl = eventType === "clicked" ? extractClickUrl(data) : null;
    const clickTracking = readEmailClickTracking(linkUrl);
    const inserted = await recordEmailEvent({
      delivery,
      provider: "resend",
      providerEventId,
      providerMessageId,
      eventType,
      eventAt,
      linkUrl,
      payload: {
        resend_event_type: envelope?.type ?? null,
        webhook_received_at: new Date().toISOString(),
        webhook_payload: envelope ?? {},
      },
    });

    if (inserted) {
      await capturePosthogServerEvent({
        event: posthogEventName(eventType),
        distinctId: delivery.clerk_user_id ?? delivery.user_id ?? delivery.recipient_email,
        timestamp: eventAt,
        properties: {
          app: "email",
          channel: "email",
          event_source: "resend_webhook",
          project_id: delivery.project_id,
          user_id: delivery.user_id,
          clerk_user_id: delivery.clerk_user_id,
          lifecycle_delivery_id: delivery.id,
          delivery_kind: delivery.delivery_kind,
          lifecycle_campaign_key: delivery.campaign_key,
          recipient_email: delivery.recipient_email,
          email_provider: "resend",
          provider_event_id: providerEventId,
          provider_message_id: providerMessageId,
          utm_source: clickTracking.utmSource ?? delivery.email_source ?? null,
          utm_medium: clickTracking.utmMedium ?? delivery.email_medium ?? null,
          utm_campaign: clickTracking.utmCampaign ?? delivery.email_campaign ?? delivery.campaign_key,
          utm_content: clickTracking.utmContent ?? null,
          email_delivery_id: clickTracking.emailDeliveryId ?? delivery.id,
          cohort_source: delivery.cohort_source ?? "unknown",
          cohort_medium: delivery.cohort_medium ?? "unknown",
          cohort_campaign: delivery.cohort_campaign ?? "unknown",
          cohort_paid_source: delivery.cohort_paid_source ?? "unknown",
          link_url: linkUrl,
          link_host: clickTracking.linkHost,
          link_path: clickTracking.linkPath,
          resend_event_type: envelope?.type ?? null,
        },
      });

      if (delivery.project_id) {
        await recordProjectEvent(createServiceSupabase(), {
          projectId: delivery.project_id,
          eventType: `email.${eventType}`,
          message: `Resend ${eventType} event received`,
          data: {
            delivery_id: delivery.id,
            campaign_key: delivery.campaign_key,
            provider_message_id: providerMessageId,
            provider_event_id: providerEventId,
            recipient_email: delivery.recipient_email,
            link_url: linkUrl,
          },
          agentKey: "outreach",
        });
      }
    }

    return NextResponse.json({
      received: true,
      inserted,
      eventType,
      deliveryId: delivery.id,
      providerMessageId,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "RESEND_WEBHOOK_FAILED" },
      { status: 500 },
    );
  }
}
