import type { Metadata } from "next";
import { stationInsightUrl } from "@/lib/env";
import { ForgotForm } from "./forgot-form";

// One page, two ways in: "Forgot your password?" (/forgot-password) and
// "First time signing in?" (/forgot-password?first=1), which asks only for the
// email the department has on file. Both email a link to /reset-password.
type Search = Promise<{ first?: string | string[] }>;

const isFirst = (first: string | string[] | undefined) => first === "1";

export async function generateMetadata({ searchParams }: { searchParams: Search }): Promise<Metadata> {
  const { first } = await searchParams;
  return { title: isFirst(first) ? "First time signing in? — Leave Selection" : "Reset your password — Leave Selection" };
}

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Search }) {
  const first = isFirst((await searchParams).first);
  return (
    <main>
      <div className="card">
        {first ? (
          <>
            <h1>First time signing in?</h1>
            <p className="muted">
              Enter the email address your department has on file for you. We&apos;ll email you a link to choose your
              password. No temporary password needed.
            </p>
          </>
        ) : (
          <>
            <h1>Reset your password</h1>
            <p className="muted">
              Enter your email address, or your department code and identifier. We&apos;ll email you a link that opens
              Leave Selection, where you choose a new password. It is your Station Insight password, so it changes
              everywhere you sign in.
            </p>
          </>
        )}
        {/* keyed: switching between the two starts the form afresh */}
        <ForgotForm key={first ? "first" : "reset"} stationInsight={stationInsightUrl()} first={first} />
      </div>
    </main>
  );
}
