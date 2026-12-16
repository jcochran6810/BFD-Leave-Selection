"use client";
// Vercel Web Analytics: page views only, no cookies, nothing about who is
// signed in. The #fragment is dropped: a reset link's one-time token rides
// there (/reset-password#token=…) and must never be sent anywhere.
import { Analytics } from "@vercel/analytics/next";

export function PageAnalytics() {
  return <Analytics beforeSend={(event) => ({ ...event, url: event.url.split("#")[0] ?? event.url })} />;
}
