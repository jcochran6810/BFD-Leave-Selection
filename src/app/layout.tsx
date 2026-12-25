import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ErrorWatch } from "@/components/error-watch";
import { PageAnalytics } from "@/components/page-analytics";

export const metadata: Metadata = {
  title: "Leave Selection · Station Insight",
  description: "Annual leave selection for Baytown Fire Department.",
  robots: { index: false, follow: false },
  icons: { icon: "/logo.png" },
};

// Styles: the sign-in and no-access pages use ./globals.css (their own layouts); the
// Awards & changes and My leave pages use the original site's public/style.css ((site)/layout.tsx).
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        {/* Vercel Web Analytics: page views only, no cookies, nothing about who is signed in. */}
        <ErrorWatch />
        <PageAnalytics />
      </body>
    </html>
  );
}
