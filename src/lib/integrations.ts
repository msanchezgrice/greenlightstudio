import { withRetry } from "@/lib/retry";
import { capturePosthogServerEvent } from "@/lib/analytics/posthog-server";
import { recordEmailDelivery, type EmailDeliveryTrackingInput } from "@/lib/email-delivery";
import { getProjectEmailIdentity, resolveIntegration } from "@/lib/project-integrations";

function normalizeEnvSecret(rawValue: string | undefined): string | null {
  if (!rawValue) return null;
  let value = rawValue.trim();
  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  value = value.replace(/\\r/g, "").replace(/\\n/g, "").replace(/\r/g, "").replace(/\n/g, "").trim();
  return value || null;
}

function requireRuntimeEnv(name: string) {
  const value = normalizeEnvSecret(process.env[name]);
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function formatResendFromAddress(rawFrom: string | null | undefined, brandName = "Startup Machine"): string {
  const normalized = normalizeEnvSecret(rawFrom ?? undefined) || "onboarding@resend.dev";
  if (normalized.includes("<") && normalized.includes(">")) {
    return normalized;
  }
  return `${brandName} <${normalized}>`;
}

export function isResendSandboxError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("you can only send testing emails to your own email address") ||
    lower.includes("domain is not verified") ||
    lower.includes("verify a domain at resend.com/domains")
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 20000,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function getConfig(projectId: string | undefined, provider: "resend" | "meta" | "github" | "vercel") {
  if (!projectId) return { source: "global" as const, config: {} as Record<string, unknown> };
  return resolveIntegration(projectId, provider);
}

export async function triggerVercelDeployHook(payload: Record<string, unknown>, projectId?: string) {
  const resolved = await getConfig(projectId, "vercel");
  const deployHook =
    (resolved.config.deploy_hook_url as string | undefined)?.trim() ||
    requireRuntimeEnv("VERCEL_DEPLOY_HOOK_URL");

  const res = await withRetry(() =>
    fetchWithTimeout(deployHook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }, 15000),
  );

  if (!res.ok) {
    throw new Error(`Vercel deploy hook failed (HTTP ${res.status})`);
  }

  return { ok: true, configSource: resolved.source };
}

export async function sendResendEmail(input: {
  to: string;
  subject: string;
  html: string;
  projectId?: string;
  replyTo?: string | null;
  tracking?: EmailDeliveryTrackingInput | null;
}) {
  const resolved = await getConfig(input.projectId, "resend");
  const apiKey =
    normalizeEnvSecret(resolved.config.api_key as string | undefined) ||
    requireRuntimeEnv("RESEND_API_KEY");
  const from = formatResendFromAddress(
    (resolved.config.from_email as string | undefined) ||
      process.env.RESEND_FROM_EMAIL ||
      process.env.RESEND_FALLBACK_FROM_EMAIL,
  );

  const identity = input.projectId ? await getProjectEmailIdentity(input.projectId).catch(() => null) : null;
  const replyTo = input.replyTo?.trim() || identity?.reply_address || undefined;

  const res = await withRetry(() =>
    fetchWithTimeout("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: input.subject,
        html: input.html,
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
    }, 15000),
  );

  const json = (await res.json().catch(() => null)) as { id?: string; message?: string } | null;
  if (!res.ok) {
    const errMsg = json?.message ?? `Resend request failed (HTTP ${res.status})`;
    if (input.tracking) {
      await recordEmailDelivery({
        tracking: {
          ...input.tracking,
          projectId: input.tracking.projectId ?? input.projectId ?? null,
          payload: {
            ...(input.tracking.payload ?? {}),
            error: errMsg,
            from,
          },
        },
        recipientEmail: input.to,
        subject: input.subject,
        provider: "resend",
        providerMessageId: null,
        status: "failed",
        sentAt: null,
      }).catch((err) => {
        console.error("[integrations] Failed to record failed email delivery:", err);
        return null;
      });
    }
    throw new Error(errMsg);
  }
  if (!json?.id) {
    throw new Error("Resend did not return a message id");
  }

  if (input.tracking) {
    const delivery = await recordEmailDelivery({
      tracking: {
        ...input.tracking,
        projectId: input.tracking.projectId ?? input.projectId ?? null,
      },
      recipientEmail: input.to,
      subject: input.subject,
      provider: "resend",
      providerMessageId: json.id,
      status: "sent",
      sentAt: new Date().toISOString(),
    }).catch((err) => {
      console.error("[integrations] Failed to record sent email delivery:", err);
      return null;
    });

    await capturePosthogServerEvent({
      event: "email_sent",
      distinctId:
        (typeof input.tracking.payload?.analytics_distinct_id === "string"
          ? input.tracking.payload.analytics_distinct_id
          : null) ??
        delivery?.clerk_user_id ??
        input.to.trim().toLowerCase(),
      properties: {
        project_id: delivery?.project_id ?? input.tracking.projectId ?? null,
        user_id: delivery?.user_id ?? input.tracking.userId ?? null,
        clerk_user_id: delivery?.clerk_user_id ?? input.tracking.clerkUserId ?? null,
        delivery_kind: delivery?.delivery_kind ?? input.tracking.deliveryKind,
        lifecycle_campaign_key: delivery?.campaign_key ?? input.tracking.campaignKey,
        email_provider: "resend",
        provider_message_id: json.id,
        from_address: from,
        recipient_email: input.to.trim().toLowerCase(),
        cohort_source: delivery?.cohort_source ?? input.tracking.cohortSource ?? "unknown",
        cohort_medium: delivery?.cohort_medium ?? input.tracking.cohortMedium ?? "unknown",
        cohort_campaign: delivery?.cohort_campaign ?? input.tracking.cohortCampaign ?? "unknown",
        cohort_paid_source: delivery?.cohort_paid_source ?? input.tracking.cohortPaidSource ?? "unknown",
      },
    }).catch(() => {});
  }

  return { id: json.id, configSource: resolved.source, replyTo: replyTo ?? null, from };
}

export async function createMetaCampaign(input: {
  name: string;
  dailyBudgetUsd: number;
  objective?: string;
  projectId?: string;
}) {
  const resolved = await getConfig(input.projectId, "meta");
  const accessToken =
    (resolved.config.access_token as string | undefined)?.trim() ||
    requireRuntimeEnv("META_ACCESS_TOKEN");
  const accountId =
    (resolved.config.ad_account_id as string | undefined)?.trim() ||
    requireRuntimeEnv("META_AD_ACCOUNT_ID");
  const dailyBudget = Math.max(0, Math.round(input.dailyBudgetUsd * 100));
  const body = new URLSearchParams({
    name: input.name,
    objective: input.objective ?? "OUTCOME_TRAFFIC",
    status: "PAUSED",
    buying_type: "AUCTION",
    special_ad_categories: "[]",
    daily_budget: String(dailyBudget),
    access_token: accessToken,
  });

  const res = await withRetry(() =>
    fetchWithTimeout(`https://graph.facebook.com/v21.0/act_${accountId}/campaigns`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    }, 20000),
  );

  const json = (await res.json().catch(() => null)) as { id?: string; error?: { message?: string } } | null;
  if (!res.ok) {
    throw new Error(json?.error?.message ?? `Meta campaign request failed (HTTP ${res.status})`);
  }
  if (!json?.id) {
    throw new Error("Meta campaign API did not return campaign id");
  }

  return { campaignId: json.id, configSource: resolved.source };
}

export async function triggerGitHubRepositoryDispatch(input: {
  repoUrl: string;
  eventType: string;
  clientPayload: Record<string, unknown>;
  projectId?: string;
}) {
  const resolved = await getConfig(input.projectId, "github");
  const token =
    (resolved.config.token as string | undefined)?.trim() ||
    requireRuntimeEnv("GITHUB_TOKEN");

  const parsed = input.repoUrl
    .replace(/\.git$/i, "")
    .match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/?$/i);
  if (!parsed) {
    throw new Error("Repository URL must be a valid GitHub repository URL.");
  }
  const owner = parsed[1];
  const repo = parsed[2];

  const res = await withRetry(() =>
    fetchWithTimeout(`https://api.github.com/repos/${owner}/${repo}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "greenlight-studio/1.0",
      },
      body: JSON.stringify({
        event_type: input.eventType,
        client_payload: input.clientPayload,
      }),
    }, 20000),
  );

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GitHub dispatch failed (HTTP ${res.status})${body ? `: ${body}` : ""}`);
  }

  return { ok: true, owner, repo, configSource: resolved.source };
}
