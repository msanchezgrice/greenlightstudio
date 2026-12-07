export type OnboardingIntentGoal =
  | "validate_idea"
  | "audit_site"
  | "founder_brief"
  | "ship_mvp";

export type OnboardingTimeline = "exploring" | "this_week" | "ready_now";

export type IntentOption = {
  id: OnboardingIntentGoal;
  label: string;
  detail: string;
};

export type TimelineOption = {
  id: OnboardingTimeline;
  label: string;
};

export const ONBOARDING_INTENT_OPTIONS: IntentOption[] = [
  {
    id: "validate_idea",
    label: "Validate this idea",
    detail: "Test demand, positioning, and key risks before building",
  },
  {
    id: "audit_site",
    label: "Audit live site & competitors",
    detail: "Inspect positioning, stack, and competitive differentiation",
  },
  {
    id: "founder_brief",
    label: "Full founder brief & pitch deck",
    detail: "Get market sizing, ICP, and a go/no-go recommendation",
  },
  {
    id: "ship_mvp",
    label: "Build & launch faster",
    detail: "Prioritize an MVP scope and get early execution access",
  },
];

export const ONBOARDING_TIMELINE_OPTIONS: TimelineOption[] = [
  { id: "exploring", label: "Just exploring" },
  { id: "this_week", label: "Validating this week" },
  { id: "ready_now", label: "Ready to build now" },
];

export function defaultIntentForIntakeMode(mode: "idea" | "domain" | "repo"): OnboardingIntentGoal {
  if (mode === "domain") return "audit_site";
  if (mode === "repo") return "ship_mvp";
  return "validate_idea";
}

export function getIntentLabel(goal: string | null | undefined): string {
  switch (goal) {
    case "validate_idea":
      return "Validate this idea";
    case "audit_site":
      return "Audit live site & competitors";
    case "founder_brief":
      return "Full founder brief & pitch deck";
    case "ship_mvp":
      return "Build & launch faster";
    case "sample_brief":
      return "Sample founder brief";
    default:
      return goal?.trim() || "Explore founder brief";
  }
}

export function getTimelineLabel(timeline: string | null | undefined): string | null {
  switch (timeline) {
    case "exploring":
      return "Just exploring";
    case "this_week":
      return "Validating this week";
    case "ready_now":
      return "Ready to build now";
    default:
      return timeline?.trim() || null;
  }
}
