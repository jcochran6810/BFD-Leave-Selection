import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Leave Selection · Station Insight",
  description: "Annual leave selection for Baytown Fire Department.",
  robots: { index: false, follow: false },
  icons: { icon: "/logo.png" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        {/* Vercel Web Analytics: page views only, no cookies, nothing about who is signed in. */}
        <Analytics />
      </body>
    </html>
  );
}
