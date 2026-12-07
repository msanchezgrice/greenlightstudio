import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { OnboardingWizard } from "@/components/onboarding-wizard";

export const metadata: Metadata = {
  title: "Founder Preview",
  description:
    "Enter a one-line startup idea, domain, or repository to preview risks, discovery signals, and next steps with no account required.",
  alternates: { canonical: "/onboarding" },
  openGraph: {
    title: "Founder Preview | Startup Machine",
    description:
      "Preview risks, domain discovery signals, and your initial go/no-go read before signing up.",
    url: "/onboarding",
    images: ["/og-image.png"],
  },
};

export default async function OnboardingPage() {
  const authEnabled = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY);
  const userId = authEnabled ? (await auth()).userId : null;

  return (
    <>
      <nav className="nav">
        <div className="nav-left">
          <Link href={userId ? "/board" : "/"} className="logo">
            ▲ <span>Startup Machine</span>
          </Link>
          <div className="nav-tabs">
            <Link href="/" className="nav-tab">
              Home
            </Link>
            {userId ? (
              <>
                <Link href="/board" className="nav-tab">
                  Board
                </Link>
                <Link href="/chat" className="nav-tab">
                  Chat
                </Link>
                <Link href="/tasks" className="nav-tab">
                  Tasks
                </Link>
              </>
            ) : null}
            <Link href="/onboarding" className="nav-tab active">
              Preview
            </Link>
          </div>
        </div>
        <div className="nav-right">
          {userId ? (
            <Link href="/board" className="btn btn-approve" style={{ padding: "8px 14px", fontSize: 13 }}>
              Dashboard
            </Link>
          ) : authEnabled ? (
            <Link href="/sign-in?redirect_url=/onboarding" className="btn btn-ghost" style={{ padding: "8px 14px", fontSize: 13 }}>
              Sign In To Save
            </Link>
          ) : (
            <span className="nav-pending">Preview mode</span>
          )}
        </div>
      </nav>

      <main className="onboarding-page">
        <h1 className="sr-only">Startup Machine Founder Preview</h1>
        <header className="onboard-header">
          <div className="logo">▲ Startup Machine</div>
          <span className="badge">FOUNDER PREVIEW</span>
          <span className="header-note">
            {userId
              ? "Signed in. Save and launch whenever you're ready."
              : authEnabled
                ? "No account required. Get your instant brief and save it straight to your inbox."
                : "Preview mode only in this environment."}
          </span>
        </header>
        <Suspense fallback={null}>
          <OnboardingWizard authEnabled={authEnabled} initialSignedIn={Boolean(userId)} />
        </Suspense>
      </main>
    </>
  );
}
