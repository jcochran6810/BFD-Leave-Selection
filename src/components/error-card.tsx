"use client";
// Shown when a page fails, instead of a blank or technical one. The error's own words are never shown or sent.
// Its styles are its own: the sign-in pages and the original site's pages have different stylesheets.
import { useEffect } from "react";
import { APP_VERSION, reportProblemHref } from "@/lib/version";
import { reportCrash } from "@/lib/monitoring/report-crash";

const BUTTON = { display: "inline-block", minHeight: "2.75rem", padding: "0.6rem 1rem", borderRadius: 8, border: "1px solid #ca0000", background: "#ca0000", color: "#fff", font: "inherit", fontWeight: 600, textDecoration: "none", cursor: "pointer" } as const;

export function ErrorCard({ error, retry }: { error: Error & { digest?: string }; retry?: () => void }) {
  // A failure on the server is already reported by the server; one on this device is not.
  useEffect(() => { if (!error.digest) reportCrash(error); }, [error]);
  return (
    <main style={{ maxWidth: "32rem", margin: "0 auto", padding: "3rem 1rem", fontFamily: "Calibri, Carlito, 'Segoe UI', system-ui, sans-serif", lineHeight: 1.5 }}>
      <div role="alert">
        <h1>Something went wrong</h1>
        <p>Leave Selection could not show this page. Choices you already sent are saved.</p>
        <p>
          {retry ? <button type="button" style={BUTTON} onClick={() => retry()}>Try again</button> : null}{" "}
          {/* A full page load on purpose: it also recovers from a page that is out of date. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a style={{ ...BUTTON, background: "#fff", color: "#111" }} href="/">Go to the start page</a>
        </p>
        <p><a href={reportProblemHref()} target="_blank" rel="noreferrer">Report a problem</a></p>
        <p style={{ color: "#55607a" }}>Version {APP_VERSION}{error.digest ? ` · Reference ${error.digest}` : ""}</p>
      </div>
    </main>
  );
}
