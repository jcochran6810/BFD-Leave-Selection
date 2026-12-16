import type { Metadata } from "next";
import { stationInsightUrl } from "@/lib/env";
import { ForgotForm } from "./forgot-form";

export const metadata: Metadata = { title: "Reset your password — Leave Selection" };

export default function ForgotPasswordPage() {
  return (
    <main>
      <div className="card">
        <h1>Reset your password</h1>
        <p className="muted">
          Enter your department code and your identifier or email. We&apos;ll email you a link that opens Leave
          Selection, where you choose a new password. It is your Station Insight password, so it changes everywhere
          you sign in.
        </p>
        <ForgotForm stationInsight={stationInsightUrl()} />
      </div>
    </main>
  );
}
