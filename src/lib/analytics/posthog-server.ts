type ServerCaptureProps = Record<string, unknown>;

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

function cleanText(value: string | null | undefined, max = 500) {
  if (typeof value !== "string") return null;
  let normalized = value.trim();
  if (
    (normalized.startsWith("\"") && normalized.endsWith("\"")) ||
    (normalized.startsWith("'") && normalized.endsWith("'"))
  ) {
    normalized = normalized.slice(1, -1);
  }
  normalized = normalized.replace(/\\r/g, "").replace(/\\n/g, "").trim();
  return normalized ? normalized.slice(0, max) : null;
}

function posthogApiKey() {
  return (
    cleanText(process.env.POSTHOG_PROJECT_API_KEY ?? null, 200) ||
    cleanText(process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN ?? null, 200) ||
    cleanText(process.env.NEXT_PUBLIC_POSTHOG_KEY ?? null, 200)
  );
}

function posthogHost() {
  return cleanText(process.env.NEXT_PUBLIC_POSTHOG_HOST ?? null, 300) || DEFAULT_POSTHOG_HOST;
}

export function isPosthogServerConfigured(): boolean {
  return Boolean(posthogApiKey());
}

/**
 * Captures a server-side event directly to PostHog with a short request timeout.
 */
export async function capturePosthogServerEvent(input: {
  event: string;
  distinctId: string;
  properties?: ServerCaptureProps;
  timestamp?: string;
}) {
  const apiKey = posthogApiKey();
  if (!apiKey) {
    return { ok: false, skipped: "missing_config" as const };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const response = await fetch(`${posthogHost().replace(/\/+$/, "")}/capture/`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        api_key: apiKey,
        event: input.event,
        distinct_id: input.distinctId,
        properties: {
          site_id: "startupmachine.ai",
          site_name: "Startup Machine",
          distinct_id: input.distinctId,
          ...(input.properties ?? {}),
        },
        timestamp: input.timestamp,
      }),
    });

    return {
      ok: response.ok,
      status: response.status,
      detail: response.ok ? null : (await response.text().catch(() => "")).slice(0, 200),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      detail: err instanceof Error ? err.message : "PostHog server capture failed",
    };
  } finally {
    clearTimeout(timer);
  }
}
