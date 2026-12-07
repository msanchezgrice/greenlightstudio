"use client";

import { FormEvent, useState } from "react";
import { buildAnalyticsRequestContext, trackClientEvent } from "@/lib/client-analytics";

export type WaitlistSubmitResponse = {
  ok?: boolean;
  error?: string;
  email_status?: "sent" | "queued_domain_verification" | "failed" | "skipped" | "queued_project_drip";
  email_message_id?: string | null;
  contact_synced?: boolean;
  founder_notified?: boolean;
};

type WaitlistFormProps = {
  buttonLabel?: string;
  busyLabel?: string;
  successMessage?: string;
  queuedMessage?: string;
  placeholder?: string;
  source?: string;
  intentGoal?: string | null;
  timeline?: string | null;
  projectId?: string | null;
  metadata?: Record<string, unknown> | null;
  onSubmitted?: (email: string, response?: WaitlistSubmitResponse | null) => void;
};

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function parseResponseJson(response: Response) {
  const raw = await response.text();
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw) as WaitlistSubmitResponse;
  } catch {
    return null;
  }
}

export function WaitlistForm({
  buttonLabel = "Join Waitlist",
  busyLabel = "Sending...",
  successMessage = "Sent! Check your inbox for your brief.",
  queuedMessage = "Saved! Your brief & intent are recorded — inbox delivery activates once domain verification completes.",
  placeholder = "you@company.com",
  source = "landing_page",
  intentGoal = null,
  timeline = null,
  projectId = null,
  metadata = null,
  onSubmitted,
}: WaitlistFormProps) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!isValidEmail(trimmed)) {
      setError("Enter a valid email address.");
      return;
    }

    setBusy(true);
    setError(null);
    setSubmittedMessage(null);
    trackClientEvent("lead_capture_submitted", {
      source,
      has_project_id: Boolean(projectId),
      ...(intentGoal ? { intent_goal: intentGoal } : {}),
    });

    try {
      const context = buildAnalyticsRequestContext();
      const res = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: trimmed,
          source,
          intent_goal: intentGoal,
          timeline,
          project_id: projectId,
          metadata,
          ...context,
        }),
      });

      const json = await parseResponseJson(res);
      if (!res.ok) {
        throw new Error(json?.error ?? `Waitlist submit failed (HTTP ${res.status})`);
      }

      const message =
        json?.email_status === "sent"
          ? successMessage
          : json?.email_status === "queued_domain_verification"
            ? queuedMessage
            : successMessage;

      setSubmittedMessage(message);
      setEmail("");
      trackClientEvent("lead_capture_succeeded", {
        source,
        has_project_id: Boolean(projectId),
        ...(intentGoal ? { intent_goal: intentGoal } : {}),
        ...(json?.email_status ? { email_status: json.email_status } : {}),
      });
      onSubmitted?.(trimmed, json);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Waitlist submit failed.");
      trackClientEvent("lead_capture_failed", {
        source,
        has_project_id: Boolean(projectId),
        ...(intentGoal ? { intent_goal: intentGoal } : {}),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="waitlist-form" onSubmit={onSubmit} data-agent-form="waitlist" data-testid="waitlist-form">
      <input
        className="waitlist-input"
        type="email"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        placeholder={placeholder}
        autoComplete="email"
        aria-label="Email address"
        data-testid="waitlist-email-input"
        required
      />
      <button
        className="waitlist-btn"
        type="submit"
        disabled={busy}
        data-testid="waitlist-submit"
        data-agent-action="submit-waitlist"
      >
        {busy ? busyLabel : buttonLabel}
      </button>
      {submittedMessage && <p className="waitlist-success">{submittedMessage}</p>}
      {error && <p className="waitlist-error">{error}</p>}
    </form>
  );
}
