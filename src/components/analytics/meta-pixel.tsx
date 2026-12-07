"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import Script from "next/script";
import { isDoNotTrackEnabled } from "@/lib/client-analytics";

declare global {
  interface Window {
    fbq?: (...args: unknown[]) => void;
  }
}

function shouldTrackPath(pathname: string) {
  return (
    pathname === "/" ||
    pathname.startsWith("/onboarding") ||
    pathname.startsWith("/resources") ||
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/sign-up")
  );
}

export function MetaPixel() {
  const pathname = usePathname();
  const pixelId = process.env.NEXT_PUBLIC_FB_PIXEL_ID?.trim();

  useEffect(() => {
    if (!pixelId || !shouldTrackPath(pathname) || isDoNotTrackEnabled()) return;
    if (typeof window.fbq === "function") {
      window.fbq("track", "PageView");
    }
  }, [pathname, pixelId]);

  if (!pixelId || !shouldTrackPath(pathname)) {
    return null;
  }

  return (
    <Script id="meta-pixel" strategy="afterInteractive">
      {`(function(){
var dnt = navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.doNotTrack === 'yes';
if (dnt) return;
!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,
'script','https://connect.facebook.net/en_US/fbevents.js');
fbq('init', '${pixelId}');
fbq('track', 'PageView');
})();`}
    </Script>
  );
}
