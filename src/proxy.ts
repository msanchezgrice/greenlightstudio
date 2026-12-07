import { NextResponse, type NextRequest, type NextFetchEvent } from "next/server";
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

const isPublicRoute = createRouteMatcher([
  "/",
  "/resources",
  "/resources/(.*)",
  "/about",
  "/contact",
  "/privacy",
  "/terms",
  "/launch/(.*)",
  "/packet/share/(.*)",
  "/plan-review",
  "/plan-review/(.*)",
  "/onboarding",
  "/onboarding/(.*)",
  "/api/onboarding/scan",
  "/api/onboarding/brief",
  "/api/waitlist",
  "/api/nightshift/run",
  "/api/scheduler/run",
  "/api/worker/health",
  "/api/email/inbound",
  "/api/email/resend/webhook",
  "/api/cron/drip-emails",
  "/api/projects/(.*)/launch",
  // These APIs enforce auth/ownership in-route; keep middleware from rewriting signed-out calls to /404.
  "/api/projects/(.*)/chat",
  "/api/projects/(.*)/events",
  "/api/projects/(.*)/agents/live",
  "/api/projects/(.*)/brain",
  "/api/projects/(.*)/analytics/events",
  "/api/projects/(.*)/payments/events",
  "/api/projects/(.*)/integrations/(.*)",
  "/api/projects/(.*)/assets/(.*)/preview",
  "/api/projects/(.*)/tech-news/refresh",
  "/api/inbox/(.*)/decision",
  "/sign-in(.*)",
  "/sign-up(.*)",
]);

const clerkHandler = clerkMiddleware(async (auth, req) => {
  if (!isPublicRoute(req)) {
    await auth.protect();
  }
});

export default function proxy(req: NextRequest, event: NextFetchEvent) {
  const clerkEnabled = Boolean(
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim() &&
      process.env.CLERK_SECRET_KEY?.trim(),
  );
  if (!clerkEnabled) {
    if (isPublicRoute(req)) {
      return NextResponse.next();
    }
    return new NextResponse(null, { status: 404 });
  }
  return clerkHandler(req, event);
}

export const config = {
  matcher: ["/((?!_next|.*\\..*).*)", "/(api|trpc)(.*)"],
};
