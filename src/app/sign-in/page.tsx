import type { Metadata } from "next";
import { stationInsightUrl } from "@/lib/env";
import { plainPath, viaStationInsight } from "@/lib/auth/paths";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in — Leave Selection" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ ended?: string; handoff?: string; next?: string }> }) {
  const { ended, handoff, next: asked } = await searchParams;
  const next = plainPath(asked);
  return (
    <main>
      <div className="card">
        <div className="signin-logos">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/station-insight-logo.png" alt="Station Insight" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Baytown Fire Department logo" />
        </div>
        <h1>Sign in to Leave Selection</h1>
        <p className="muted">Annual leave selection. Use your Station Insight department code, identifier or email, and password.</p>
        {handoff === "failed" ? <p role="alert" className="notice">Station Insight could not sign you in here. Sign in below.</p> : null}
        {ended && handoff !== "failed" ? <p role="status" className="notice">Your sign-in ended. Sign in again.</p> : null}
        {/* One tap when signed in to Station Insight on this device (with its fingerprint sign-in when signed out).
            A plain link: a full page load to Station Insight, which sends the person straight back here. */}
        <a className="button secondary wide" href={viaStationInsight(stationInsightUrl(), next)}>Sign in with Station Insight</a>
        <p className="or" aria-hidden="true">or</p>
        <SignInForm stationInsight={stationInsightUrl()} next={next} />
      </div>
    </main>
  );
}
