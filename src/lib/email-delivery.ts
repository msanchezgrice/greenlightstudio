import { URL } from "node:url";
import { createServiceSupabase } from "@/lib/supabase";
import { withRetry } from "@/lib/retry";

export const LIFECYCLE_EMAIL_UTM_SOURCE = "lifecycle_email";
export const LIFECYCLE_EMAIL_UTM_MEDIUM = "email";

export type EmailDeliveryTrackingInput = {
  projectId?: string | null;
  userId?: string | null;
  clerkUserId?: string | null;
  emailJobId?: string | null;
  deliveryKind: string;
  campaignKey: string;
  emailSource?: string | null;
  emailMedium?: string | null;
  emailCampaign?: string | null;
  cohortSource?: string | null;
  cohortMedium?: string | null;
  cohortCampaign?: string | null;
  cohortPaidSource?: string | null;
  payload?: Record<string, unknown> | null;
};

export type EmailDeliveryRow = {
  id: string;
  project_id: string | null;
  user_id: string | null;
  clerk_user_id: string | null;
  delivery_kind: string;
  campaign_key: string;
  recipient_email: string;
  subject: string | null;
  provider: string;
  provider_message_id: string | null;
  status: string;
  email_source: string | null;
  email_medium: string | null;
  email_campaign: string | null;
  cohort_source: string | null;
  cohort_medium: string | null;
  cohort_campaign: string | null;
  cohort_paid_source: string | null;
};

type IdentityResolution = {
  userId: string | null;
  clerkUserId: string | null;
};

function cleanText(value: string | null | undefined, max = 500) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, max) : null;
}

function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

function safeObject(input: Record<string, unknown> | null | undefined) {
  return input ? Object.fromEntries(Object.entries(input).slice(0, 40)) : {};
}

async function resolveIdentity(input: EmailDeliveryTrackingInput): Promise<IdentityResolution> {
  const db = createServiceSupabase();
  let userId = cleanText(input.userId ?? null, 100);
  let clerkUserId = cleanText(input.clerkUserId ?? null, 200);

  if (userId && !clerkUserId) {
    const { data } = await withRetry(() =>
      db.from("users").select("clerk_id").eq("id", userId).maybeSingle(),
    );
    clerkUserId = cleanText(data?.clerk_id ?? null, 200);
  }

  if (!userId && clerkUserId) {
    const { data } = await withRetry(() =>
      db.from("users").select("id").eq("clerk_id", clerkUserId).maybeSingle(),
    );
    userId = cleanText(data?.id ?? null, 100);
  }

  if ((!userId || !clerkUserId) && input.projectId) {
    const { data } = await withRetry(() =>
      db.from("projects").select("user_id,owner_clerk_id").eq("id", input.projectId).maybeSingle(),
    );
    if (!userId) userId = cleanText(data?.user_id ?? null, 100);
    if (!clerkUserId) clerkUserId = cleanText(data?.owner_clerk_id ?? null, 200);
  }

  return { userId, clerkUserId };
}

/**
 * Persists an email send attempt (sent or failed) to `email_deliveries`.
 */
export async function recordEmailDelivery(input: {
  tracking: EmailDeliveryTrackingInput;
  recipientEmail: string;
  subject: string;
  provider: string;
  providerMessageId: string | null;
  status: "sent" | "failed";
  sentAt?: string | null;
}) {
  const db = createServiceSupabase();
  const identity = await resolveIdentity(input.tracking);

  const row = {
    project_id: cleanText(input.tracking.projectId ?? null, 100),
    user_id: identity.userId,
    clerk_user_id: identity.clerkUserId,
    email_job_id: cleanText(input.tracking.emailJobId ?? null, 100),
    delivery_kind: cleanText(input.tracking.deliveryKind, 80) ?? "lifecycle",
    campaign_key: cleanText(input.tracking.campaignKey, 120) ?? "unknown",
    recipient_email: normalizeEmail(input.recipientEmail),
    subject: cleanText(input.subject, 500),
    provider: cleanText(input.provider, 50) ?? "resend",
    provider_message_id: cleanText(input.providerMessageId ?? null, 200),
    status: input.status,
    email_source: cleanText(input.tracking.emailSource ?? null, 80) ?? LIFECYCLE_EMAIL_UTM_SOURCE,
    email_medium: cleanText(input.tracking.emailMedium ?? null, 80) ?? LIFECYCLE_EMAIL_UTM_MEDIUM,
    email_campaign: cleanText(input.tracking.emailCampaign ?? null, 160) ?? cleanText(input.tracking.campaignKey, 120),
    cohort_source: cleanText(input.tracking.cohortSource ?? null, 120),
    cohort_medium: cleanText(input.tracking.cohortMedium ?? null, 120),
    cohort_campaign: cleanText(input.tracking.cohortCampaign ?? null, 160),
    cohort_paid_source: cleanText(input.tracking.cohortPaidSource ?? null, 80),
    payload: safeObject(input.tracking.payload),
    sent_at: input.sentAt ?? (input.status === "sent" ? new Date().toISOString() : null),
    updated_at: new Date().toISOString(),
  };

  const selectCols =
    "id,project_id,user_id,clerk_user_id,delivery_kind,campaign_key,recipient_email,subject,provider,provider_message_id,status,email_source,email_medium,email_campaign,cohort_source,cohort_medium,cohort_campaign,cohort_paid_source";

  const { data, error } = await withRetry(() =>
    db
      .from("email_deliveries")
      .insert(row)
      .select(selectCols)
      .single(),
  );
  if (!error) return data as EmailDeliveryRow;

  if (row.provider_message_id && error.code === "23505") {
    // `email_deliveries_provider_message_uidx` is a partial unique index
    // (`WHERE provider_message_id IS NOT NULL`), so PostgREST `upsert`
    // fails with `42P10`; fall back to updating on unique-violation instead.
    const { data: updated, error: updateError } = await withRetry(() =>
      db
        .from("email_deliveries")
        .update(row)
        .eq("provider", row.provider)
        .eq("provider_message_id", row.provider_message_id)
        .select(selectCols)
        .single(),
    );
    if (updateError) throw new Error(updateError.message);
    return updated as EmailDeliveryRow;
  }

  throw new Error(error.message);
}

export async function getEmailDeliveryByProviderMessageId(provider: string, providerMessageId: string) {
  const db = createServiceSupabase();
  const { data, error } = await withRetry(() =>
    db
      .from("email_deliveries")
      .select(
        "id,project_id,user_id,clerk_user_id,delivery_kind,campaign_key,recipient_email,subject,provider,provider_message_id,status,email_source,email_medium,email_campaign,cohort_source,cohort_medium,cohort_campaign,cohort_paid_source",
      )
      .eq("provider", provider)
      .eq("provider_message_id", providerMessageId)
      .maybeSingle(),
  );

  if (error) throw new Error(error.message);
  return (data as EmailDeliveryRow | null) ?? null;
}

export async function recordEmailEvent(input: {
  delivery: EmailDeliveryRow;
  provider: string;
  providerEventId: string;
  providerMessageId: string | null;
  eventType: "sent" | "delivered" | "opened" | "clicked" | "bounced" | "complained" | "unsubscribed";
  eventAt: string;
  linkUrl?: string | null;
  payload: Record<string, unknown>;
}) {
  const db = createServiceSupabase();
  let linkHost: string | null = null;
  let linkPath: string | null = null;

  if (input.linkUrl) {
    try {
      const parsed = new URL(input.linkUrl);
      linkHost = cleanText(parsed.host, 255);
      linkPath = cleanText(parsed.pathname, 500);
    } catch {
      linkHost = null;
      linkPath = null;
    }
  }

  const { error } = await withRetry(() =>
    db.from("email_events").insert({
      delivery_id: input.delivery.id,
      project_id: input.delivery.project_id,
      user_id: input.delivery.user_id,
      clerk_user_id: input.delivery.clerk_user_id,
      provider: cleanText(input.provider, 50) ?? "resend",
      provider_message_id: cleanText(input.providerMessageId ?? null, 200),
      provider_event_id: cleanText(input.providerEventId, 200),
      campaign_key: input.delivery.campaign_key,
      event_type: input.eventType,
      event_at: input.eventAt,
      email_source: input.delivery.email_source ?? LIFECYCLE_EMAIL_UTM_SOURCE,
      email_medium: input.delivery.email_medium ?? LIFECYCLE_EMAIL_UTM_MEDIUM,
      email_campaign: input.delivery.email_campaign ?? input.delivery.campaign_key,
      cohort_source: input.delivery.cohort_source ?? "unknown",
      cohort_medium: input.delivery.cohort_medium ?? "unknown",
      cohort_campaign: input.delivery.cohort_campaign ?? "unknown",
      cohort_paid_source: input.delivery.cohort_paid_source ?? "unknown",
      link_url: cleanText(input.linkUrl ?? null, 2000),
      link_host: linkHost,
      link_path: linkPath,
      payload: safeObject(input.payload),
      updated_at: new Date().toISOString(),
    }),
  );

  if (error) {
    if (error.code === "23505") return false;
    throw new Error(error.message);
  }

  return true;
}
