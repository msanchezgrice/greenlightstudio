import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

describe("baseline SEO, trust links, and telemetry parity", () => {
  it("links all public trust pages from the homepage footer and includes SoftwareApplication schema", async () => {
    const homeSource = await readFile(
      resolve(__dirname, "../../src/app/page.tsx"),
      "utf8",
    );
    for (const route of ["/resources", "/about", "/contact", "/privacy", "/terms", "/llms.txt", "/agents.md"]) {
      expect(homeSource).toContain(`href="${route}"`);
    }
    expect(homeSource).toContain('"@type": "SoftwareApplication"');
  });

  it("gives /onboarding a dedicated canonical URL and semantic h1", async () => {
    const onboardingSource = await readFile(
      resolve(__dirname, "../../src/app/onboarding/page.tsx"),
      "utf8",
    );
    expect(onboardingSource).toContain('canonical: "/onboarding"');
    expect(onboardingSource).toContain("<h1 ");
  });

  it("routes all funnel client events through trackClientEvent", async () => {
    const files = [
      "../../src/components/tracked-link-button.tsx",
      "../../src/components/waitlist-form.tsx",
      "../../src/components/landing-proof-section.tsx",
      "../../src/components/onboarding-wizard.tsx",
      "../../src/components/posthog-identity.tsx",
    ];
    for (const rel of files) {
      const source = await readFile(resolve(__dirname, rel), "utf8");
      expect(source).toContain("trackClientEvent");
      expect(source).not.toMatch(/from\s+"@vercel\/analytics"/);
    }
  });
});
