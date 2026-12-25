"use client";
// The last resort: the page around every page failed, so this one brings its own <html>.
import { ErrorCard } from "@/components/error-card";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body><ErrorCard error={error} retry={reset} /></body>
    </html>
  );
}
