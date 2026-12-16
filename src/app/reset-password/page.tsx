import type { Metadata } from "next";
import { stationInsightUrl } from "@/lib/env";
import { ResetForm } from "./reset-form";

export const metadata: Metadata = { title: "Choose a new password — Leave Selection" };

export default function ResetPasswordPage() {
  return (
    <main>
      <div className="card">
        <h1>Choose a new password</h1>
        <ResetForm stationInsight={stationInsightUrl()} />
      </div>
    </main>
  );
}
