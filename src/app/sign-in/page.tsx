import type { Metadata } from "next";
import { stationInsightUrl } from "@/lib/env";
import { ReportProblem } from "@/components/report-problem";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in — Leave Selection" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ ended?: string }> }) {
  const { ended } = await searchParams;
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
        {ended ? <p role="status" className="notice">Your sign-in ended. Sign in again.</p> : null}
        <SignInForm stationInsight={stationInsightUrl()} />
        <ReportProblem />
      </div>
    </main>
  );
}
