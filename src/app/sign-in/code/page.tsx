import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentSession, secondFactorNeeded } from "@/lib/auth/session";
import { CodeForm } from "./code-form";

export const metadata: Metadata = { title: "Authenticator code — Leave Selection" };

export default async function CodePage() {
  const s = await currentSession();
  if (!s) redirect("/sign-in");
  if (!(await secondFactorNeeded(s))) redirect("/");
  return (
    <main>
      <div className="card">
        <h1>Authenticator code</h1>
        <p className="muted">Enter the 6-digit code from the authenticator app you use for Station Insight.</p>
        <CodeForm />
        <form action="/api/session/sign-out" method="post" className="inline">
          <button type="submit" className="secondary">Return to sign-in</button>
        </form>
        <p className="muted small">Lost your authenticator? Ask your department administrator to clear it in Station Insight.</p>
      </div>
    </main>
  );
}
