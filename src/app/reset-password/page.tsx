import type { Metadata } from "next";
import { stationInsightUrl } from "@/lib/env";
import { ResetForm } from "./reset-form";

export const metadata: Metadata = { title: "Choose your password — Leave Selection" };

// A reset link and a first-time set-up link both open here; the form draws the
// heading, which becomes "You're all set" after a first-time set-up.
export default function ResetPasswordPage() {
  return (
    <main>
      <div className="card">
        <ResetForm stationInsight={stationInsightUrl()} />
      </div>
    </main>
  );
}
