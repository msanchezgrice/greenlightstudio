type ContactPropertyValue = string | number | boolean;

type ResendContactResponse = {
  id: string;
  email?: string | null;
};

const STARTUP_MACHINE_SEGMENT_NAME = "Startup Machine";
const DEFAULT_STARTUP_MACHINE_SEGMENT_ID = "ac0ff3b5-5e9b-4cca-bde0-fbed628b2258";
const REGISTERED_PROPERTY_CACHE_TTL_MS = 5 * 60 * 1000;
const FALLBACK_REGISTERED_PROPERTIES = new Set([
  "site_id",
  "site_name",
  "site_domain",
  "signup_surface",
  "source_url",
  "source_host",
  "source_path",
  "source_bucket",
  "source_url_strategy",
  "referrer_url",
  "referrer_domain",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "intent_goal",
  "intake_mode",
  "preview_recommendation",
  "target_domain",
  "analytics_distinct_id",
]);

let cachedPropertyKeys: { keys: Set<string>; expiresAt: number } | null = null;
let cachedSegmentId: { id: string; expiresAt: number } | null = null;

function cleanText(value: string | null | undefined, max = 500) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, max) : null;
}

function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

function normalizeEnvValue(raw: string | undefined) {
  if (!raw) return null;
  let value = raw.trim();
  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  value = value.replace(/\\r/g, "").replace(/\\n/g, "").replace(/\r/g, "").replace(/\n/g, "").trim();
  return value || null;
}

function resendApiKey() {
  return normalizeEnvValue(process.env.RESEND_API_KEY);
}

function serializePropertyValue(value: unknown): ContactPropertyValue | null {
  if (typeof value === "string") {
    const normalized = cleanText(value, 500);
    return normalized ?? null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    const normalized = cleanText(JSON.stringify(value).slice(0, 500), 500);
    return normalized ?? null;
  }
  if (value && typeof value === "object") {
    const normalized = cleanText(JSON.stringify(value).slice(0, 500), 500);
    return normalized ?? null;
  }
  return null;
}

function normalizeProperties(
  input: Record<string, unknown> | null | undefined,
  allowedKeys?: Set<string> | null,
) {
  const out: Record<string, ContactPropertyValue> = {};
  if (!input) return out;

  for (const [rawKey, rawValue] of Object.entries(input)) {
    const key = rawKey.trim().replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 80);
    if (!key) continue;
    if (allowedKeys && !allowedKeys.has(key)) continue;
    const value = serializePropertyValue(rawValue);
    if (value === null) continue;
    out[key] = value;
  }

  return out;
}

async function resendRequest<T>(path: string, init: RequestInit) {
  const apiKey = resendApiKey();
  if (!apiKey) {
    throw new Error("RESEND_API_KEY_MISSING");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`https://api.resend.com${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });

    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) {
      const message =
        cleanText(typeof body?.message === "string" ? body.message : null, 500) ??
        `Resend API request failed (${response.status})`;
      const error = new Error(message) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }

    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

async function getRegisteredPropertyKeys(): Promise<Set<string>> {
  const now = Date.now();
  if (cachedPropertyKeys && cachedPropertyKeys.expiresAt > now) {
    return cachedPropertyKeys.keys;
  }

  try {
    const res = await resendRequest<{ data?: Array<{ key?: string }> }>("/contact-properties?limit=100", {
      method: "GET",
    });
    const keys = new Set(
      (res.data ?? [])
        .map((item) => item.key?.trim())
        .filter((key): key is string => Boolean(key)),
    );
    if (keys.size > 0) {
      cachedPropertyKeys = { keys, expiresAt: now + REGISTERED_PROPERTY_CACHE_TTL_MS };
      return keys;
    }
  } catch {
    // Fall back to known registered keys if listing fails.
  }

  return FALLBACK_REGISTERED_PROPERTIES;
}

async function resolveStartupMachineSegmentId(): Promise<string | null> {
  const envSegmentId = normalizeEnvValue(process.env.RESEND_STARTUP_MACHINE_SEGMENT_ID);
  if (envSegmentId) return envSegmentId;

  const now = Date.now();
  if (cachedSegmentId && cachedSegmentId.expiresAt > now) {
    return cachedSegmentId.id;
  }

  try {
    const res = await resendRequest<{ data?: Array<{ id?: string; name?: string }> }>("/segments?limit=100", {
      method: "GET",
    });
    const match = (res.data ?? []).find(
      (seg) => seg.name?.trim().toLowerCase() === STARTUP_MACHINE_SEGMENT_NAME.toLowerCase(),
    );
    if (match?.id) {
      cachedSegmentId = { id: match.id, expiresAt: now + REGISTERED_PROPERTY_CACHE_TTL_MS };
      return match.id;
    }
  } catch {
    // Fall back to configured default segment id.
  }

  return DEFAULT_STARTUP_MACHINE_SEGMENT_ID;
}

async function getResendContactByEmail(email: string) {
  try {
    return await resendRequest<{ id: string; email?: string | null }>(
      `/contacts/${encodeURIComponent(normalizeEmail(email))}`,
      { method: "GET" },
    );
  } catch (error) {
    if (typeof error === "object" && error !== null && "status" in error && (error as { status?: number }).status === 404) {
      return null;
    }
    throw error;
  }
}

function isPropertyValidationError(error: unknown) {
  if (!(error instanceof Error)) return false;
  const status = (error as Error & { status?: number }).status;
  return status === 422 && error.message.toLowerCase().includes("properties");
}

async function writeContactWithPropertyFallback(
  executor: (properties: Record<string, ContactPropertyValue>) => Promise<ResendContactResponse>,
  rawProperties: Record<string, unknown> | null | undefined,
): Promise<ResendContactResponse> {
  const allowedKeys = await getRegisteredPropertyKeys();
  const filteredProps = normalizeProperties(rawProperties, allowedKeys);
  try {
    return await executor(filteredProps);
  } catch (err) {
    if (!isPropertyValidationError(err)) throw err;
    cachedPropertyKeys = null;
    // Retry without custom properties so contact sync never fails due to schema drift.
    return executor({});
  }
}

/**
 * Upserts a lead into Resend Contacts using registered contact properties and attaches them
 * to the Startup Machine segment.
 */
export async function syncResendContact(input: {
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  unsubscribed?: boolean;
  properties?: Record<string, unknown> | null;
  attachSegment?: boolean;
}) {
  const email = normalizeEmail(input.email);
  const existing = await getResendContactByEmail(email);

  let result: ResendContactResponse;
  let created = false;

  if (existing?.id) {
    result = await writeContactWithPropertyFallback(
      (properties) =>
        resendRequest<ResendContactResponse>(`/contacts/${encodeURIComponent(existing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            ...(cleanText(input.firstName ?? null, 120) ? { first_name: cleanText(input.firstName ?? null, 120) } : {}),
            ...(cleanText(input.lastName ?? null, 120) ? { last_name: cleanText(input.lastName ?? null, 120) } : {}),
            ...(typeof input.unsubscribed === "boolean" ? { unsubscribed: input.unsubscribed } : {}),
            ...(Object.keys(properties).length > 0 ? { properties } : {}),
          }),
        }),
      input.properties,
    );
  } else {
    created = true;
    result = await writeContactWithPropertyFallback(
      (properties) =>
        resendRequest<ResendContactResponse>("/contacts", {
          method: "POST",
          body: JSON.stringify({
            email,
            ...(cleanText(input.firstName ?? null, 120) ? { first_name: cleanText(input.firstName ?? null, 120) } : {}),
            ...(cleanText(input.lastName ?? null, 120) ? { last_name: cleanText(input.lastName ?? null, 120) } : {}),
            ...(typeof input.unsubscribed === "boolean" ? { unsubscribed: input.unsubscribed } : {}),
            ...(Object.keys(properties).length > 0 ? { properties } : {}),
          }),
        }),
      input.properties,
    );
  }

  let segmentId: string | null = null;
  if (input.attachSegment !== false && result.id) {
    segmentId = await resolveStartupMachineSegmentId().catch(() => null);
    if (segmentId) {
      await resendRequest(`/contacts/${encodeURIComponent(result.id)}/segments/${encodeURIComponent(segmentId)}`, {
        method: "POST",
      }).catch(() => {});
    }
  }

  return {
    id: result.id,
    email,
    created,
    segmentId,
  };
}
