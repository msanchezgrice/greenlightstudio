import { NextResponse } from "next/server";
import { z } from "zod";
import { capturePosthogServerEvent } from "@/lib/analytics/posthog-server";
import { getIntentLabel, type OnboardingIntentGoal } from "@/lib/onboarding-intent";
import { buildPreviewBrief, type PreviewBrief } from "@/lib/onboarding-preview";
import { scanResultSchema } from "@/types/domain";

export const runtime = "nodejs";
export const maxDuration = 30;

const requestSchema = z.object({
  intake_mode: z.enum(["idea", "domain", "repo"]).default("idea"),
  intent_goal: z.enum(["validate_idea", "audit_site", "founder_brief", "ship_mvp"]).default("founder_brief"),
  domain: z.string().max(255).optional().nullable(),
  additional_domains: z.array(z.string().max(255)).max(10).optional().default([]),
  repo_url: z.string().max(500).optional().nullable(),
  idea_description: z.string().max(2000).optional().default(""),
  app_description: z.string().max(2000).optional().default(""),
  value_prop: z.string().max(1200).optional().default(""),
  mission: z.string().max(1200).optional().default(""),
  target_demo: z.string().max(1200).optional().default(""),
  scan_results: scanResultSchema.nullable().optional().default(null),
  analytics_distinct_id: z.string().max(200).optional().nullable(),
});

const aiBriefPatchSchema = z.object({
  title: z.string().min(3).max(80).optional(),
  recommendation: z.enum(["greenlight", "revise", "research"]),
  confidence: z.number().int().min(40).max(94),
  summary: z.string().min(20).max(400),
  keyRisk: z.string().min(15).max(320),
  topOpportunity: z.string().min(15).max(320),
  nextStep: z.string().min(15).max(320),
  competitorSnapshot: z
    .array(
      z.object({
        name: z.string().min(1).max(80),
        snippet: z.string().min(5).max(220),
        url: z.string().url().optional(),
      }),
    )
    .max(3)
    .optional(),
});

function normalizeGeminiKey() {
  const raw = process.env.GEMINI_API_KEY;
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

function confidenceLabelForScore(confidence: number) {
  if (confidence >= 78) return "Strong early signal";
  if (confidence >= 62) return "Promising with gaps";
  return "Needs sharper positioning";
}

async function synthesizeBriefWithGemini(
  input: z.infer<typeof requestSchema>,
  fallback: PreviewBrief,
): Promise<PreviewBrief | null> {
  const apiKey = normalizeGeminiKey();
  if (!apiKey) return null;

  const prompt = `You are a blunt, founder-first startup advisor (Startup Machine CEO agent).
Analyze this founder's intake and return a tailored, concrete instant brief in JSON only.

Intake Mode: ${input.intake_mode}
Primary Goal: ${getIntentLabel(input.intent_goal)}
Primary Domain: ${input.domain ?? "none"}
Repo URL: ${input.repo_url ?? "none"}
Idea / Description: ${input.app_description || input.idea_description || "none"}
Target Customer: ${input.target_demo || "not specified"}
Value Proposition: ${input.value_prop || "not specified"}
Live Domain Meta: ${input.scan_results?.meta ? JSON.stringify(input.scan_results.meta) : "none"}
Scraped Competitors: ${input.scan_results?.competitors_found?.length ? JSON.stringify(input.scan_results.competitors_found.slice(0, 5)) : "none"}

Return valid JSON matching this schema exactly:
{
  "title": "short 2-5 word product name or domain",
  "recommendation": "greenlight" | "revise" | "research",
  "confidence": 40..94 integer,
  "summary": "2 concise sentences evaluating the concept & fit for their goal",
  "keyRisk": "1 specific, non-generic risk for this exact idea/domain",
  "topOpportunity": "1 specific, actionable wedge or positioning advantage",
  "nextStep": "1 concrete validation action aligned to their goal",
  "competitorSnapshot": [{"name":"Real Competitor","url":"https://...","snippet":"why it competes and how to differentiate"}]
}

Rules:
- Mention specific product details from the intake; avoid vague boilerplate.
- If scraped competitors are empty, list 2-3 real real-world competitors or closest alternatives in this exact category.`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8500);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            maxOutputTokens: 700,
          },
        }),
      },
    );

    if (!response.ok) return null;
    const json = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    const parsedRaw = JSON.parse(text) as unknown;
    const patch = aiBriefPatchSchema.parse(parsedRaw);

    const competitors =
      fallback.competitorSnapshot.length > 0
        ? fallback.competitorSnapshot
        : (patch.competitorSnapshot ?? []);

    return {
      ...fallback,
      title: patch.title ?? fallback.title,
      recommendation: patch.recommendation,
      confidence: patch.confidence,
      confidenceLabel: confidenceLabelForScore(patch.confidence),
      summary: patch.summary,
      keyRisk: patch.keyRisk,
      topOpportunity: patch.topOpportunity,
      nextStep: patch.nextStep,
      aiGenerated: true,
      competitorSnapshot: competitors,
      signals: fallback.signals.map((signal) =>
        signal.label === "Competitive signal" && competitors.length > 0
          ? {
              label: "Competitive signal",
              value: `${competitors.length} competitors surfaced`,
              tone: "positive" as const,
            }
          : signal,
      ),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(req: Request) {
  try {
    const body = requestSchema.parse(await req.json());
    const fallback = buildPreviewBrief({
      primaryDomain: body.domain?.trim().toLowerCase() ?? "",
      additionalDomains: body.additional_domains,
      ideaDescription: body.idea_description,
      appDescription: body.app_description,
      valueProp: body.value_prop,
      mission: body.mission,
      targetDemo: body.target_demo,
      repoUrl: body.repo_url?.trim() ?? "",
      intentGoal: body.intent_goal as OnboardingIntentGoal,
      scanResults: body.scan_results,
    });

    const aiBrief = await synthesizeBriefWithGemini(body, fallback).catch(() => null);
    const brief = aiBrief ?? fallback;

    await capturePosthogServerEvent({
      event: "onboarding_brief_generated",
      distinctId: body.analytics_distinct_id?.trim() || "anonymous_onboarding",
      properties: {
        intake_mode: body.intake_mode,
        intent_goal: body.intent_goal,
        recommendation: brief.recommendation,
        confidence: brief.confidence,
        ai_powered: Boolean(aiBrief),
        has_domain: Boolean(body.domain?.trim()),
        has_repo: Boolean(body.repo_url?.trim()),
        competitor_count: brief.competitorSnapshot.length,
      },
    }).catch(() => {});

    return NextResponse.json({
      ok: true,
      ai_powered: Boolean(aiBrief),
      brief,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: error.issues[0]?.message ?? "Invalid brief request." },
        { status: 400 },
      );
    }

    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to generate brief." },
      { status: 500 },
    );
  }
}
