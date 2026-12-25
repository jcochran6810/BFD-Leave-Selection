"use client";
import { ErrorCard } from "@/components/error-card";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorCard error={error} retry={reset} />;
}
