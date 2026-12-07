import type { ScanResult } from "@/types/domain";
import { getIntentLabel, type OnboardingIntentGoal } from "@/lib/onboarding-intent";

export type PreviewRecommendation = "greenlight" | "revise" | "research";

export type PreviewBrief = {
  title: string;
  recommendation: PreviewRecommendation;
  confidence: number;
  confidenceLabel: string;
  summary: string;
  keyRisk: string;
  topOpportunity: string;
  nextStep: string;
  evidenceLabel: string;
  aiGenerated?: boolean;
  competitorSnapshot: Array<{
    name: string;
    snippet: string;
    url?: string;
  }>;
  signals: Array<{
    label: string;
    value: string;
    tone: "positive" | "caution" | "neutral";
  }>;
};

type PreviewInput = {
  primaryDomain: string;
  additionalDomains: string[];
  ideaDescription: string;
  appDescription: string;
  valueProp: string;
  mission: string;
  targetDemo: string;
  repoUrl: string;
  intentGoal?: OnboardingIntentGoal;
  scanResults: ScanResult | null;
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function daysSinceIso(date: string | null | undefined) {
  if (!date) return null;
  const parsed = Date.parse(date);
  if (!Number.isFinite(parsed)) return null;
  return Math.floor((Date.now() - parsed) / 86_400_000);
}

function confidenceLabel(confidence: number) {
  if (confidence >= 78) return "Strong early signal";
  if (confidence >= 62) return "Promising with gaps";
  return "Needs sharper positioning";
}

function recommendationForConfidence(confidence: number): PreviewRecommendation {
  if (confidence >= 78) return "greenlight";
  if (confidence >= 62) return "revise";
  return "research";
}

function recommendationHeadline(recommendation: PreviewRecommendation) {
  if (recommendation === "greenlight") return "Worth a full Phase 0 brief";
  if (recommendation === "revise") return "Promising, but refine the story";
  return "Gather more signal before committing";
}

function summarizeConcept(input: PreviewInput): string {
  const raw =
    input.appDescription.trim() ||
    input.ideaDescription.trim() ||
    input.valueProp.trim() ||
    input.primaryDomain ||
    input.repoUrl.trim();
  if (!raw) return "your startup concept";
  const cleaned = raw.replace(/\s+/g, " ").trim();
  return cleaned.length > 90 ? `${cleaned.slice(0, 87).trimEnd()}...` : cleaned;
}

function buildSummary(input: PreviewInput, recommendation: PreviewRecommendation) {
  const hasRepo = Boolean(input.repoUrl.trim());
  const hasLiveDomain = input.scanResults?.dns === "live";
  const hasCompetitors = (input.scanResults?.competitors_found.length ?? 0) > 0;
  const concept = summarizeConcept(input);

  if (recommendation === "greenlight") {
    if (hasLiveDomain) {
      return `There is enough real-world signal around ${input.primaryDomain} to justify a full founder brief and positioning sprint now.`;
    }
    if (hasRepo) {
      return `The connected repository gives concrete implementation signal to shape a focused brief and go-to-market wedge.`;
    }
    return `The concept ("${concept}") has enough specificity to move into a structured market and positioning brief.`;
  }

  if (recommendation === "revise") {
    if (hasCompetitors) {
      return `The space around "${concept}" shows active alternatives; narrowing the target customer and wedge will sharpen conversion.`;
    }
    return `There is a real problem angle here, and making the buyer and outcome explicit will lift validation confidence.`;
  }

  return `Right now the concept is early—nailing down the exact customer, painful workaround, and proof wedge is the fastest unlock.`;
}

function buildKeyRisk(input: PreviewInput) {
  const scan = input.scanResults;
  const repoAgeDays = daysSinceIso(scan?.repo_summary?.last_commit ?? null);
  const competitorCount = scan?.competitors_found.length ?? 0;
  const hasAudience = input.targetDemo.trim().length >= 12;
  const hasValueProp = input.valueProp.trim().length >= 15;

  if (!hasAudience) {
    return "The initial buyer persona is still broad, which makes messaging, pricing, and channel testing harder to focus.";
  }
  if (!hasValueProp && !input.primaryDomain && !input.repoUrl.trim()) {
    return "Without a sharp quantified promise or live proof asset, visitors may hesitate before committing.";
  }
  if (scan?.dns === "parked") {
    return "The domain resolves as parked, so there is no live product copy or funnel conversion data to evaluate yet.";
  }
  if (competitorCount >= 5) {
    return "The category already has established players, so differentiation must anchor on one clear wedge.";
  }
  if (repoAgeDays !== null && repoAgeDays > 365) {
    return "The repository has not been updated recently, so market assumptions should be re-validated before heavy build work.";
  }
  return "Early positioning could feel generic unless the first validation page speaks to a single urgent workflow.";
}

function buildOpportunity(input: PreviewInput) {
  const scan = input.scanResults;
  const repoFramework = scan?.repo_summary?.framework;
  const competitorCount = scan?.competitors_found.length ?? 0;

  if (scan?.dns === "live") {
    return `Existing site signals from ${input.primaryDomain} let you run a fast messaging teardown, competitor contrast, and funnel test right away.`;
  }
  if (repoFramework) {
    return `An active ${repoFramework} codebase shortens time-to-validation—focus the next sprint on positioning and demand capture.`;
  }
  if (competitorCount > 0) {
    return `Surfaced competitors validate budget in this category; position around the gap they leave for underserved buyers.`;
  }
  if (input.targetDemo.trim().length >= 12) {
    return `Targeting "${input.targetDemo.trim().slice(0, 60)}" gives you a crisp audience to test with a validation brief and landing hook.`;
  }
  return "Emailing and locking in this brief captures your baseline hypothesis so you can validate positioning before writing extra code.";
}

function buildNextStep(input: PreviewInput, recommendation: PreviewRecommendation): string {
  switch (input.intentGoal) {
    case "audit_site":
      return input.primaryDomain
        ? `Email yourself this teardown of ${input.primaryDomain} and tighten hero messaging around your clearest differentiator.`
        : "Save this brief by email and attach a live URL or competitor benchmark for a sharper teardown.";
    case "ship_mvp":
      return "Email this brief to lock in your wedge, then prioritize a single-page validation funnel before expanding MVP scope.";
    case "validate_idea":
      return "Save this brief by email and test the core value promise with 5 target buyers before building out full infrastructure.";
    default:
      if (recommendation === "greenlight") {
        return "Save this brief to your inbox and pressure-test positioning against the surfaced competitors.";
      }
      if (recommendation === "revise") {
        return "Tighten the target customer and wedge, then send this brief to your inbox to track next validation steps.";
      }
      return "Capture your brief + target audience by email so you can test the wedge before committing build cycles.";
  }
}

function buildSignals(input: PreviewInput): PreviewBrief["signals"] {
  const scan = input.scanResults;
  const strategicFields =
    [input.appDescription, input.valueProp, input.mission, input.targetDemo].filter((value) => value.trim().length >= 12).length;
  const competitors = scan?.competitors_found.length ?? 0;

  return [
    {
      label: "Primary goal",
      value: getIntentLabel(input.intentGoal ?? "founder_brief"),
      tone: "positive",
    },
    {
      label: "Discovery signal",
      value: scan?.dns === "live" ? "Live site found" : scan?.dns === "parked" ? "Parked domain" : scan?.repo_summary?.repo ? "Repo scanned" : "Concept intake",
      tone: scan?.dns === "live" || scan?.repo_summary?.repo ? "positive" : scan?.dns === "parked" ? "caution" : "neutral",
    },
    {
      label: "Competitive signal",
      value: competitors > 0 ? `${competitors} competitors surfaced` : "Ready for competitor lookup",
      tone: competitors > 0 ? "positive" : "neutral",
    },
    {
      label: "Context depth",
      value: strategicFields > 0 ? `${strategicFields}/4 context fields filled` : input.ideaDescription.trim().length >= 20 ? "Core idea captured" : "Needs more detail",
      tone: strategicFields >= 2 ? "positive" : strategicFields === 1 || input.ideaDescription.trim().length >= 20 ? "neutral" : "caution",
    },
  ];
}

export function buildPreviewBrief(input: PreviewInput): PreviewBrief {
  const scan = input.scanResults;
  const hasAudience = input.targetDemo.trim().length >= 12;
  const signalCount =
    (scan?.dns === "live" ? 24 : scan?.dns === "parked" ? 8 : 0) +
    (scan?.repo_summary && !scan.repo_summary.error ? 18 : 0) +
    Math.min(18, (scan?.competitors_found.length ?? 0) * 4) +
    (scan?.meta?.desc ? 8 : 0) +
    Math.min(24, [input.appDescription, input.valueProp, input.mission, input.targetDemo].filter((value) => value.trim().length >= 12).length * 6) +
    (input.ideaDescription.trim().length >= 20 ? 14 : 0) +
    (hasAudience ? 6 : 0);

  const confidence = clamp(38 + signalCount, 40, 92);
  const recommendation = recommendationForConfidence(confidence);
  const titleSeed =
    input.primaryDomain ||
    input.appDescription.trim() ||
    input.ideaDescription.trim() ||
    input.valueProp.trim() ||
    input.repoUrl.trim() ||
    "Your project";

  return {
    title: titleSeed.slice(0, 80),
    recommendation,
    confidence,
    confidenceLabel: confidenceLabel(confidence),
    summary: buildSummary(input, recommendation),
    keyRisk: buildKeyRisk(input),
    topOpportunity: buildOpportunity(input),
    nextStep: buildNextStep(input, recommendation),
    evidenceLabel:
      scan?.dns === "live" || (scan?.repo_summary && !scan.repo_summary.error)
        ? "High-evidence preview"
        : scan
          ? "Partial-evidence preview"
          : "Idea-stage preview",
    aiGenerated: false,
    competitorSnapshot: (scan?.competitors_found ?? []).slice(0, 3).map((competitor) => ({
      name: competitor.name,
      snippet: competitor.snippet ?? "No description captured yet.",
      url: competitor.url,
    })),
    signals: buildSignals(input),
  };
}

export function previewRecommendationLabel(recommendation: PreviewRecommendation) {
  if (recommendation === "greenlight") return "Greenlight";
  if (recommendation === "revise") return "Revise";
  return "Research First";
}

export function previewRecommendationHeadline(recommendation: PreviewRecommendation) {
  return recommendationHeadline(recommendation);
}
